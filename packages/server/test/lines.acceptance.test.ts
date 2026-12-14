// 压缩成线的服务端验收测试（product/features/compaction-line.md：TREE-30、TREE-31）。
// 只通过公开入口断言：SessionStore / Host 读回、REST（createApp + inject）、发给假上游的请求体、
// 会话目录里的文件名；不碰内部函数与文件头字段。
// 摘要由本地回环假上游返回固定文本（随机端口），不访问任何真实模型服务。
//
// 待实现者提供（现在都不存在）：
// - Session.lines: SessionLine[]（压缩过的会话：每条原线一项，按产生顺序，最后一项对应最近一次压缩；
//   没压缩过是空数组）与 Session.turns（当前线的完整大纲）。
// - 压缩 = 开新线：先把当前线完整写成 <会话id>.line-<线id>.jsonl，再把当前线日志原子地换成
//   摘要消息（role='user'、summary=true、带 compaction）+ 保留的轮；不生成另外的提示消息。
// - GET /api/sessions/:id/lines/:lineId -> SessionLineView；GET /api/sessions/:id/messages 与
//   /api/sessions/:id/turns 接受 line=<线id>；线 id 不存在 404（错误文字带会话 id 与线 id）。
// - 撤销压缩：POST /api/sessions/:id/compaction/:summaryId/undo（最近一次压缩 = lines 最后一项的
//   summaryId），当前线 = 原线里被压缩的那段 + 摘要之后的全部消息，原线文件删除。
// - 断电安全：任何落盘中间态重新加载后要么是压缩前、要么是压缩后；接替它的摘要不在当前线里的
//   原线文件加载时删除。
// - 四个压缩入口（自动阈值、手动 /compact、上下文超长、交接前）形状一致；压缩中追加的插队消息保留。
import assert from 'node:assert/strict';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_CONTEXT_SETTINGS, MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import type {
  ContentBlock,
  ContextBreakdown,
  Message,
  ProfileInput,
  Session,
  SessionGraphTree,
  SessionLine,
  SessionLineView,
  SessionTurnMark,
  SessionSummary,
} from '@tandem/protocol';
import { Host as HostClass } from '../src/host.js';
import { createApp } from '../src/server.js';

// ---------- 通用工具 ----------

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function until(label: string, check: () => boolean, timeout = 15_000): Promise<void> {
  const started = Date.now();
  for (;;) {
    if (check()) return;
    if (Date.now() - started > timeout) throw new Error(`等待超时：${label}`);
    await sleep(20);
  }
}

function text(value: string): ContentBlock {
  return { type: 'text', text: value };
}

let clock = 1_700_000_000_000;

function stamp(): number {
  clock += 1;
  return clock;
}

function userMessage(id: string, body: string, extra: Partial<Message> = {}): Message {
  return { id, role: 'user', createdAt: stamp(), content: [text(body)], ...extra };
}

function assistantMessage(id: string, body: string): Message {
  return { id, role: 'assistant', createdAt: stamp(), content: [text(body)] };
}

function textsOf(message: Message | undefined): string {
  return (message?.content ?? [])
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
}

// ---------- 假上游 ----------

interface FakeRequest {
  body: Record<string, unknown>;
  system: string;
  isTitle: boolean;
  /** 压缩请求：末条用户消息是 /compact 的压缩提示。 */
  isCompact: boolean;
  lastUserText: string;
}

type FakeHandler = (request: FakeRequest, res: http.ServerResponse) => void | Promise<void>;

interface FakeUpstream {
  baseUrl: string;
  requests: FakeRequest[];
  steps: () => FakeRequest[];
  close: () => Promise<void>;
}

function asFakeRequest(body: Record<string, any>): FakeRequest {
  const system =
    typeof body.system === 'string'
      ? body.system
      : (Array.isArray(body.system) ? body.system : [])
          .map((block: any) => block?.text ?? '')
          .join('\n');
  const users = (body.messages ?? []).filter((message: any) => {
    if (message?.role !== 'user') return false;
    if (!Array.isArray(message.content)) return !!String(message.content ?? '').trim();
    return message.content.some((block: any) => block?.type === 'text' && !!block.text?.trim());
  });
  const last = users[users.length - 1];
  const lastUserText = last
    ? (Array.isArray(last.content) ? last.content : [])
        .filter((block: any) => block?.type === 'text')
        .map((block: any) => block.text ?? '')
        .join('\n')
    : '';
  return {
    body,
    system,
    isTitle: system.includes('标题生成器'),
    isCompact: lastUserText.includes('压缩成一份可供后续继续工作的摘要'),
    lastUserText,
  };
}

async function startFake(handler: FakeHandler): Promise<FakeUpstream> {
  const requests: FakeRequest[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      let body: Record<string, any> = {};
      try {
        body = raw ? (JSON.parse(raw) as Record<string, any>) : {};
      } catch {
        body = {};
      }
      const request = asFakeRequest(body);
      requests.push(request);
      Promise.resolve()
        .then(() => handler(request, res))
        .catch(() => {
          try {
            res.destroy();
          } catch {
            /* 已断开 */
          }
        });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    steps: () => requests.filter((request) => !request.isTitle),
    async close() {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function sseHead(res: http.ServerResponse): boolean {
  if (res.destroyed || res.writableEnded) return false;
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  return true;
}

function sseEvent(res: http.ServerResponse, type: string, data: Record<string, unknown>): void {
  if (res.destroyed || res.writableEnded) return;
  res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
}

/** 一次性完整文本回复（Anthropic SSE）。 */
function replyText(res: http.ServerResponse, value: string): void {
  if (!sseHead(res)) return;
  beginStep(res, value);
  finishStep(res);
}

/** 文本已产生、响应还停在半空的一步（用来让会话保持运行中）。 */
function beginStep(res: http.ServerResponse, value: string): void {
  if (!res.destroyed && !res.writableEnded && !res.headersSent) sseHead(res);
  sseEvent(res, 'message_start', { message: { usage: { input_tokens: 5, output_tokens: 0 } } });
  sseEvent(res, 'content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  sseEvent(res, 'content_block_delta', { index: 0, delta: { type: 'text_delta', text: value } });
  sseEvent(res, 'content_block_stop', { index: 0 });
}

function finishStep(res: http.ServerResponse): void {
  if (res.destroyed || res.writableEnded) return;
  sseEvent(res, 'message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 8 } });
  sseEvent(res, 'message_stop', {});
  res.end();
}

/** 客户端中断（abort）时 res 会关闭；用它让停住不动的请求提前结束。 */
function closed(res: http.ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    if (res.destroyed || res.writableEnded) return resolve();
    res.once('close', () => resolve());
  });
}

const SUMMARY_TEXT = '压缩摘要：此前的对话已概括（摘要标记）';

/** 常规上游：标题、压缩摘要、普通回复；压缩与某一步可以拦住不放。 */
function standardHandler(options: {
  holdStepOn?: string;
  stepHeld?: ReturnType<typeof deferred>;
  stepGate?: Promise<void>;
  compactHeld?: ReturnType<typeof deferred>;
  compactGate?: Promise<void>;
} = {}): FakeHandler {
  return async (request, res) => {
    if (request.isTitle) return replyText(res, '标题');
    if (request.isCompact) {
      options.compactHeld?.resolve();
      if (options.compactGate) {
        await Promise.race([options.compactGate, closed(res)]);
        if (res.destroyed || res.writableEnded) return;
      }
      return replyText(res, SUMMARY_TEXT);
    }
    if (options.holdStepOn && request.lastUserText.includes(options.holdStepOn)) {
      beginStep(res, '第一步：正在处理。');
      options.stepHeld?.resolve();
      if (options.stepGate) {
        await Promise.race([options.stepGate, closed(res)]);
        if (res.destroyed || res.writableEnded) return;
      }
      return finishStep(res);
    }
    replyText(res, `回复：${request.lastUserText}`);
  };
}

// ---------- Host 夹具 ----------

interface Env {
  host: HostClass;
  app: Awaited<ReturnType<typeof createApp>>;
  sessionId: string;
  profileId: string;
  home: string;
  cwd: string;
}

const MODEL = 'claude-lines';
const BIG_TURN = '早前对话的细节需要压缩。'.repeat(6000);

async function makeEnv(
  baseUrl: string,
  options: { contextWindow?: number; autoCompact?: boolean; remote?: boolean } = {},
): Promise<Env> {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-lines-'));
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'tandem-lines-cwd-'));
  // 回退只在本地 Host 上开放（远端主机拒绝 rewind），需要它的用例显式传 remote: false。
  // 夹具型号要有单价才能发送（MODEL-35）：官方表里放一条只有单价的条目；
  // 单次输出上限与上下文长度仍由下面账号里的显式设置决定。
  writeFileSync(
    path.join(home, 'model-prices.json'),
    JSON.stringify({
      version: MODEL_PRICE_TABLE_VERSION,
      vendors: [
        { id: 'lines-vendor', label: '线验收', source: 'http://127.0.0.1:9/pricing', rules: [], models: [{ model: MODEL, input: 1, output: 2 }] },
      ],
    }),
  );
  const host = new HostClass(undefined, home, { remote: options.remote ?? true });
  if (options.autoCompact === false) {
    host.config.context = { ...DEFAULT_CONTEXT_SETTINGS, autoCompact: false };
  }
  const profile = host.profiles.create({
    name: '线验收账号',
    kind: 'anthropic',
    baseUrl,
    apiKey: 'sk-lines',
    models: [MODEL],
    defaultModel: MODEL,
    // 表外模型名：显式给出单次输出上限与上下文长度（MODEL-17、MODEL-23）。
    // 没有单独指定窗口的用例沿用 200000：五轮里第一轮很长，足以越过它的自动压缩阈值。
    modelCapabilities: {
      [MODEL]: {
        maxOutputTokens: 64_000,
        contextWindow: options.contextWindow ?? 200_000,
      },
    },
  } as ProfileInput);
  const session = await host.createSession({
    cwd,
    profileId: profile.id,
    model: MODEL,
    delegation: 'none',
    title: '线与轮',
  });
  const app = await createApp(host);
  return { host, app, sessionId: session.id, profileId: profile.id, home, cwd };
}

async function dispose(env: Env): Promise<void> {
  env.host.interrupt(env.sessionId);
  await env.host.shutdown().catch(() => {});
  rmSync(env.home, { recursive: true, force: true });
  rmSync(env.cwd, { recursive: true, force: true });
}

function authorise(env: Env): { authorization: string } {
  return { authorization: `Bearer ${env.host.config.token}` };
}

async function getJson(env: Env, url: string): Promise<{ status: number; body: any; raw: string }> {
  const res = await env.app.inject({ method: 'GET', url, headers: authorise(env) });
  return { status: res.statusCode, body: res.body ? res.json() : undefined, raw: res.body };
}

async function postJson(env: Env, url: string, body?: unknown): Promise<{ status: number; body: any; raw: string }> {
  const res = await env.app.inject({
    method: 'POST',
    url,
    headers: authorise(env),
    ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
  });
  return { status: res.statusCode, body: res.body ? res.json() : undefined, raw: res.body };
}

/** 把历史写进会话（构造场景用；断言仍然全部走公开入口）。 */
function seed(env: Env, messages: Message[]): void {
  const rec = env.host.getSession(env.sessionId);
  assert.ok(rec, '会话不存在');
  env.host.replaceLine(rec!, messages);
}

/** 五轮对话：第一轮很长（把上下文推过自动压缩阈值），其后四轮很短。 */
function turnsWithBigFirst(): Message[] {
  const messages: Message[] = [userMessage('t1u', BIG_TURN), assistantMessage('t1a', '第一轮处理完了。')];
  for (let i = 2; i <= 5; i += 1) {
    messages.push(userMessage(`t${i}u`, `第 ${i} 轮：继续`), assistantMessage(`t${i}a`, `第 ${i} 轮的回答`));
  }
  return messages;
}

/** 三轮很短的对话，前缀用给定标记。 */
function threeTurns(head: string): Message[] {
  const messages: Message[] = [];
  for (let i = 1; i <= 3; i += 1) {
    messages.push(userMessage(`${head}u${i}`, `第 ${i} 轮：继续`), assistantMessage(`${head}a${i}`, `第 ${i} 轮的回答`));
  }
  return messages;
}

async function fetchSession(env: Env, suffix = ''): Promise<Session> {
  const res = await getJson(env, `/api/sessions/${env.sessionId}${suffix}`);
  assert.equal(res.status, 200, `读取会话失败：${res.raw}`);
  return res.body as Session;
}

function requireLines(session: Session, label = ''): SessionLine[] {
  assert.ok(Array.isArray(session.lines), `${label}待实现：Session.lines —— 压缩后快照应带原线列表`);
  return session.lines;
}

function requireTurns(session: Session, label = ''): SessionTurnMark[] {
  assert.ok(Array.isArray(session.turns), `${label}待实现：Session.turns —— 快照应带当前线的轮次大纲`);
  return session.turns;
}

async function fetchLineView(env: Env, lineId: string): Promise<SessionLineView> {
  const res = await getJson(env, `/api/sessions/${env.sessionId}/lines/${encodeURIComponent(lineId)}`);
  assert.equal(res.status, 200, `读原线失败：${res.raw}`);
  return res.body as SessionLineView;
}

/** 最近一次压缩请求之后，发给上游的、体里带这段文字的对话请求（不含标题请求）。返回下标，没有则 -1。 */
function requestIndexAfterCompact(fake: FakeUpstream, needle: string): number {
  const compactAt = fake.requests.map((request) => request.isCompact).lastIndexOf(true);
  if (compactAt < 0) return -1;
  for (let index = compactAt + 1; index < fake.requests.length; index += 1) {
    const request = fake.requests[index]!;
    if (request.isTitle) continue;
    if (JSON.stringify(request.body).includes(needle)) return index;
  }
  return -1;
}

/** 等到「这段时间的对话请求已到上游、会话已空闲」：压缩后待送达的插队消息会作为新的一轮发出（CONV-14）。 */
async function untilIdleAfterRequest(fake: FakeUpstream, env: Env, needle: string, label: string): Promise<void> {
  await until(label, () => requestIndexAfterCompact(fake, needle) >= 0 && !env.host.isRunning(env.sessionId));
}

/** 把一条原线完整读出来：尾页 + 向前翻页拼齐。 */
async function readWholeLine(env: Env, lineId: string): Promise<Message[]> {
  const view = await fetchLineView(env, lineId);
  const collected: Message[] = [...view.messages];
  const pager: { before?: string; hasEarlier: boolean } = {
    before: view.firstMessageId,
    hasEarlier: view.hasEarlier,
  };
  while (pager.hasEarlier && pager.before) {
    const res = await getJson(
      env,
      `/api/sessions/${env.sessionId}/messages?line=${encodeURIComponent(lineId)}&before=${encodeURIComponent(
        pager.before,
      )}&limit=50`,
    );
    assert.equal(res.status, 200, res.raw);
    const page = res.body as { messages: Message[]; firstMessageId?: string; hasEarlier: boolean };
    assert.ok(page.messages.length > 0, '向前翻页返回了空页');
    collected.unshift(...page.messages);
    pager.before = page.firstMessageId;
    pager.hasEarlier = page.hasEarlier;
  }
  return collected;
}

/** 会话目录里的原线文件（<会话id>.line-<线id>.jsonl）。 */
function lineFiles(home: string, sessionId: string): string[] {
  const dir = path.join(home, 'sessions');
  return readdirSync(dir)
    .filter((name) => name.startsWith(`${sessionId}.line-`) && name.endsWith('.jsonl'))
    .sort();
}

/** 独立的压缩提示消息：带 compaction 却不是摘要消息（新规格里压缩不该生成这种消息）。 */
function compactionNotices(session: Session): Message[] {
  return session.messages.filter((message) => !!message.compaction && message.summary !== true);
}

/** 压缩后的形状：原线多一项、当前线以摘要消息开头、独立提示消息不存在。 */
function assertCompactedShape(session: Session, expectedLines: number, label: string): void {
  const lines = requireLines(session, label);
  assert.equal(lines.length, expectedLines, `${label}：压缩后 lines 应多一项`);
  const first = session.messages[0];
  assert.ok(first, `${label}：压缩后当前线为空`);
  assert.equal(first!.summary, true, `${label}：当前线应以摘要消息开头`);
  assert.equal(first!.role, 'user', `${label}：摘要消息应是 user 角色`);
  assert.ok(first!.compaction, `${label}：摘要消息应带 compaction`);
  assert.equal(first!.id, lines[lines.length - 1]!.summaryId, `${label}：摘要消息 id 应等于最后一条原线的 summaryId`);
  assert.deepEqual(compactionNotices(session), [], `${label}：压缩不应生成另外的提示消息`);
}

// ---------- TREE-30：压缩开新线 ----------

test('[TREE-30] 压缩开新线：原线完整、当前线 = 摘要 + 保留的轮，之后只进当前线；重启后原线还在', { timeout: 90_000 }, async () => {
  const fake = await startFake(standardHandler());
  const env = await makeEnv(fake.baseUrl, { contextWindow: 20_000 });
  try {
    const seeded = turnsWithBigFirst();
    seed(env, seeded);
    const preCompaction = structuredClone(seeded);

    await env.host.send(env.sessionId, [text('第六轮：触发自动压缩')]);
    assert.ok(fake.steps().some((step) => step.isCompact), '自动压缩没有触发：阈值没到');
    const afterTurn = await fetchSession(env);
    assert.ok(
      afterTurn.messages.some((message) => message.summary === true),
      '自动压缩没有发生：当前线里没有摘要消息',
    );
    assertCompactedShape(afterTurn, 1, '自动压缩后');

    const summary = afterTurn.messages[0]!;
    const newUser = afterTurn.messages.find(
      (message) => message.role === 'user' && textsOf(message).includes('第六轮：触发自动压缩'),
    );
    assert.ok(newUser, '触发压缩的用户消息不在当前线里');
    const expectedLine = [...preCompaction, newUser!];

    // 保留的轮沿用原来的消息 id：当前线（摘要之后、本轮回复之前）应是原线的后缀。
    const newUserIndex = afterTurn.messages.findIndex((message) => message.id === newUser!.id);
    const keptIds = afterTurn.messages.slice(1, newUserIndex + 1).map((message) => message.id);
    const expectedIds = expectedLine.map((message) => message.id);
    assert.ok(keptIds.length < expectedIds.length, '当前线没有压掉任何消息');
    assert.deepEqual(
      keptIds,
      expectedIds.slice(expectedIds.length - keptIds.length),
      '当前线应是原线的尾部（保留的轮，消息 id 不变）',
    );
    assert.ok(keptIds.includes('t5u'), '最近四轮应原样保留在摘要之后');

    // 读原线：逐条等于压缩前的全部消息。
    const lineId = requireLines(afterTurn)[0]!.id;
    const view = await fetchLineView(env, lineId);
    assert.equal(view.line.id, lineId);
    assert.deepEqual(view.messages, expectedLine, '原线内容应逐条等于压缩前的消息');
    assert.equal(view.totalMessages, expectedLine.length);

    // 之后的对话只进当前线，原线不变。
    await env.host.send(env.sessionId, [text('第七轮：压缩后的对话')]);
    const later = await fetchSession(env);
    assert.ok(
      later.messages.some((message) => message.role === 'user' && textsOf(message).includes('第七轮：压缩后的对话')),
      '压缩后的新消息没有进入当前线',
    );
    assert.equal(later.messages[0]!.id, summary.id, '压缩后的当前线不再是摘要开头');
    assert.deepEqual((await fetchLineView(env, lineId)).messages, expectedLine, '后续对话改动了原线');

    // 同一目录新建存储 / Host 后原线还在、内容一致。
    await env.host.shutdown();
    const reopened = new HostClass(undefined, env.home, { remote: true });
    const reopenedApp = await createApp(reopened);
    try {
      const rec = reopened.getSession(env.sessionId);
      assert.ok(rec, '重新加载后会话不见了');
      const session = reopened.toSession(rec!);
      const lines = requireLines(session, '重新加载后');
      assert.equal(lines.length, 1, '重新加载后原线列表丢了');
      assert.equal(lines[0]!.id, lineId);
      assert.deepEqual(session.messages.map((message) => message.id), later.messages.map((message) => message.id));
      const lineRes = await reopenedApp.inject({
        method: 'GET',
        url: `/api/sessions/${env.sessionId}/lines/${encodeURIComponent(lineId)}`,
        headers: { authorization: `Bearer ${reopened.config.token}` },
      });
      assert.equal(lineRes.statusCode, 200, lineRes.body);
      assert.deepEqual((lineRes.json() as SessionLineView).messages, expectedLine, '重新加载后原线内容不对');
    } finally {
      await reopened.shutdown();
    }
  } finally {
    await fake.close();
    await env.host.shutdown().catch(() => {});
    rmSync(env.home, { recursive: true, force: true });
    rmSync(env.cwd, { recursive: true, force: true });
  }
});

test('[TREE-30] 连续压缩两次：两条原线各自内容正确', { timeout: 90_000 }, async () => {
  const fake = await startFake(standardHandler());
  const env = await makeEnv(fake.baseUrl, { contextWindow: 20_000 });
  try {
    const seeded = turnsWithBigFirst();
    seed(env, seeded);

    await env.host.send(env.sessionId, [text('第六轮：触发第一次压缩')]);
    assert.equal(fake.steps().filter((step) => step.isCompact).length, 1, '第一次自动压缩没有触发');
    const first = await fetchSession(env);
    assertCompactedShape(first, 1, '第一次压缩后');
    const firstLineId = requireLines(first)[0]!.id;
    const firstLineMessages = await readWholeLine(env, firstLineId);

    // 第二次压缩会冻结当时的当前线：先整份取一次。
    const beforeSecond = (await fetchSession(env)).messages;

    // 当前线再放一条很长的发言，触发第二次自动压缩。
    await env.host.send(env.sessionId, [text(`第七轮：再压一次 ${BIG_TURN}`)]);
    assert.equal(fake.steps().filter((step) => step.isCompact).length, 2, '第二次自动压缩没有触发');
    const second = await fetchSession(env);
    assertCompactedShape(second, 2, '第二次压缩后');
    const lines = requireLines(second);
    assert.notEqual(lines[0]!.id, lines[1]!.id, '两次压缩应产生两条不同的原线');
    env.host.store.saveNow(env.sessionId);
    assert.equal(lineFiles(env.home, env.sessionId).length, 2, '每条原线应各有一个文件');

    const secondLine = await readWholeLine(env, lines[1]!.id);
    assert.equal(
      secondLine[0]?.id,
      lines[0]!.summaryId,
      '第二条原线应包含第一次压缩的摘要消息（前一个原线段汇入的摘要）',
    );
    const seventhUser = second.messages.find(
      (message) => message.role === 'user' && textsOf(message).includes('第七轮：再压一次'),
    );
    assert.ok(seventhUser, '第七轮的用户消息不在当前线里');
    assert.deepEqual(
      secondLine,
      [...beforeSecond, seventhUser!],
      '第二条原线应逐条等于第二次压缩前的当前线加上第七轮的用户消息',
    );

    // 第一条原线没有被第二次压缩改动。
    assert.deepEqual(await readWholeLine(env, firstLineId), firstLineMessages, '第二次压缩改动了第一条原线');
  } finally {
    await fake.close();
    await dispose(env);
  }
});

test('[TREE-30] 连续压缩两次后重启：两条原线都在、内容不变，可以连续撤销两次', { timeout: 120_000 }, async () => {
  const fake = await startFake(standardHandler());
  const env = await makeEnv(fake.baseUrl);
  let current = env;
  try {
    // 连续两次手动压缩（各压掉当时的全部历史），压缩之间各新增一段对话。
    const seeded = threeTurns('r');
    seed(env, seeded);
    await env.host.send(env.sessionId, [text('/compact')]);
    await env.host.send(env.sessionId, [text('第一次压缩后新增的对话')]);
    const afterFirst = await fetchSession(env);
    assertCompactedShape(afterFirst, 1, '第一次压缩后');
    const line1Before = await readWholeLine(env, requireLines(afterFirst)[0]!.id);
    const afterSummary1 = afterFirst.messages.slice(1);

    await env.host.send(env.sessionId, [text('/compact')]);
    await env.host.send(env.sessionId, [text('第二次压缩后新增的对话')]);
    const before = await fetchSession(env);
    assertCompactedShape(before, 2, '两次压缩后');
    const linesBefore = requireLines(before);
    const [line1, line2] = [linesBefore[0]!, linesBefore[1]!];
    const line2Before = await readWholeLine(env, line2.id);
    const afterSummary2 = before.messages.slice(1);
    env.host.store.saveNow(env.sessionId);
    env.host.store.flush();

    // 重启：同一目录新建 Host。两条原线都应还在（第一条的摘要 S1 在第二条原线里，不在当前线里）。
    current = await reopen(current);
    const restarted = await fetchSession(current);
    const restartedLines = requireLines(restarted, '重启后');
    assert.equal(
      restartedLines.length,
      2,
      `重启后原线项数不对（现有 ${restartedLines.length} 项：${restartedLines
        .map((line) => line.id)
        .join(', ')}；目录里的原线文件：${lineFiles(env.home, env.sessionId).join(', ') || '无'}）`,
    );
    assert.deepEqual(restartedLines.map((line) => line.id), [line1.id, line2.id], '重启后原线的顺序变了');
    assert.deepEqual(
      restartedLines.map((line) => line.summaryId),
      [line1.summaryId, line2.summaryId],
      '重启后原线的 summaryId 变了',
    );
    assert.deepEqual(restarted.messages, before.messages, '重启后当前线变了');
    assert.deepEqual(await readWholeLine(current, line1.id), line1Before, '重启后第一条原线的内容变了');
    assert.deepEqual(await readWholeLine(current, line2.id), line2Before, '重启后第二条原线的内容变了');
    assert.equal(lineFiles(env.home, env.sessionId).length, 2, '重启后两个原线文件都应还在');

    // 撤销一次：当前线 = 第二条原线里被压缩的那段 + 摘要之后的全部消息；重启后一致。
    const undo1 = await postJson(
      current,
      `/api/sessions/${current.sessionId}/compaction/${encodeURIComponent(line2.summaryId)}/undo`,
    );
    assert.equal(undo1.status, 200, undo1.raw);
    const undone1 = undo1.body as Session;
    assert.deepEqual(undone1.messages, [...line2Before, ...afterSummary2], '撤销一次后的当前线不对');
    assert.equal(requireLines(undone1, '撤销一次后').length, 1, '撤销一次后 lines 应剩一项');
    assert.deepEqual(requireLines(undone1, '撤销一次后').map((line) => line.id), [line1.id], '撤销一次后剩下的原线不对');

    current = await reopen(current);
    const afterUndo1 = await fetchSession(current);
    assert.deepEqual(afterUndo1.messages, undone1.messages, '撤销一次后重启，当前线不一致');
    assert.deepEqual(
      requireLines(afterUndo1, '撤销一次后重启').map((line) => line.id),
      [line1.id],
      '撤销一次后重启，原线不一致',
    );
    assert.equal(lineFiles(env.home, env.sessionId).length, 1, '撤销一次后应只剩一个原线文件');

    // 再撤销一次：回到最初那条线的内容 + 之后新增的消息；重启后一致。
    const undo2 = await postJson(
      current,
      `/api/sessions/${current.sessionId}/compaction/${encodeURIComponent(line1.summaryId)}/undo`,
    );
    assert.equal(undo2.status, 200, undo2.raw);
    const undone2 = undo2.body as Session;
    assert.deepEqual(
      undone2.messages,
      [...line1Before, ...afterSummary1, ...afterSummary2],
      '撤销两次后的当前线不对',
    );
    assert.equal(requireLines(undone2, '撤销两次后').length, 0, '撤销两次后不应还有原线');

    current = await reopen(current);
    const afterUndo2 = await fetchSession(current);
    assert.deepEqual(afterUndo2.messages, undone2.messages, '撤销两次后重启，当前线不一致');
    assert.equal(requireLines(afterUndo2, '撤销两次后重启').length, 0, '撤销两次后重启不应还有原线');
    assert.equal(lineFiles(env.home, env.sessionId).length, 0, '撤销两次后原线文件应都删掉');
  } finally {
    await fake.close();
    await current.host.shutdown().catch(() => {});
    rmSync(env.home, { recursive: true, force: true });
    rmSync(env.cwd, { recursive: true, force: true });
  }
});

// ---------- TREE-30：断电安全 ----------

/** 用给定目录重新加载一次，返回读回的会话。 */
async function reloadHome(
  stateHome: string,
  sessionId: string,
): Promise<{ session: Session; close: () => Promise<void> }> {
  const host = new HostClass(undefined, stateHome, { remote: true });
  const rec = host.getSession(sessionId);
  assert.ok(rec, '重新加载后会话不见了');
  const session = host.toSession(rec!);
  return {
    session,
    close: async () => {
      host.store.flush();
      await host.shutdown().catch(() => {});
    },
  };
}

/** 用同一目录重启一次，返回新的 Host 与它的 REST 入口（断言仍走公开入口）。 */
async function reopen(env: Env): Promise<Env> {
  await env.host.shutdown();
  const host = new HostClass(undefined, env.home, { remote: true });
  const app = await createApp(host);
  return { ...env, host, app };
}

/** 压缩一次，返回压缩前后的目录副本与消息。 */
async function compactAndCapture(
  env: Env,
  scratch: string,
): Promise<{ before: string; after: string; preMessages: Message[]; postMessages: Message[]; files: string[] }> {
  const seeded = threeTurns('p');
  seed(env, seeded);
  env.host.store.flush();
  const preMessages = structuredClone(seeded);
  const sessionsDir = path.join(env.home, 'sessions');
  const before = path.join(scratch, 'before');
  cpSync(sessionsDir, before, { recursive: true });

  await env.host.send(env.sessionId, [text('/compact')]);
  env.host.store.saveNow(env.sessionId);
  env.host.store.flush();
  const postMessages = structuredClone(env.host.getSession(env.sessionId)!.messages);
  const after = path.join(scratch, 'after');
  cpSync(sessionsDir, after, { recursive: true });
  const files = lineFiles(env.home, env.sessionId);
  assert.equal(files.length, 1, '待实现：压缩应写出原线文件 <会话id>.line-<线id>.jsonl');
  return { before, after, preMessages, postMessages, files };
}

test('[TREE-30] 断电安全（a）：原线文件已写出、当前线日志还是压缩前 → 加载回到压缩前，原线文件被删除', { timeout: 90_000 }, async () => {
  const fake = await startFake(standardHandler());
  const env = await makeEnv(fake.baseUrl);
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'tandem-lines-scratch-'));
  try {
    const captured = await compactAndCapture(env, scratch);
    const stateHome = path.join(scratch, 'state-a');
    const stateSessions = path.join(stateHome, 'sessions');
    mkdirSync(stateSessions, { recursive: true });
    cpSync(captured.before, stateSessions, { recursive: true });
    copyFileSync(path.join(captured.after, captured.files[0]!), path.join(stateSessions, captured.files[0]!));

    const reloaded = await reloadHome(stateHome, env.sessionId);
    try {
      assert.deepEqual(reloaded.session.messages, captured.preMessages, '加载结果应回到压缩前（消息齐全）');
      assert.equal(requireLines(reloaded.session, '压缩前').length, 0, '加载结果应只有一条线');
      assert.equal(lineFiles(stateHome, env.sessionId).length, 0, '接替它的摘要不在当前线里的原线文件应被删除');
    } finally {
      await reloaded.close();
    }
  } finally {
    await fake.close();
    await dispose(env);
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('[TREE-30] 断电安全（b）：目录里留有没写完的临时文件 → 不影响加载', { timeout: 90_000 }, async () => {
  const fake = await startFake(standardHandler());
  const env = await makeEnv(fake.baseUrl);
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'tandem-lines-scratch-'));
  try {
    const captured = await compactAndCapture(env, scratch);
    const stateHome = path.join(scratch, 'state-b');
    const stateSessions = path.join(stateHome, 'sessions');
    mkdirSync(stateSessions, { recursive: true });
    cpSync(captured.after, stateSessions, { recursive: true });
    // 没写完的临时文件：半行分布在不同命名上，都不应被当成原线或消息日志。
    writeFileSync(path.join(stateSessions, `${env.sessionId}.jsonl.1234.save.tmp`), '{"id":"half', 'utf8');
    writeFileSync(path.join(stateSessions, `${env.sessionId}.line-9999.jsonl.tmp`), '{"messages":[{"id":"half"', 'utf8');
    writeFileSync(path.join(stateSessions, `${env.sessionId}.line-9999.tmp`), '{"line":{"id":"9999"', 'utf8');

    const reloaded = await reloadHome(stateHome, env.sessionId);
    try {
      assert.deepEqual(reloaded.session.messages, captured.postMessages, '临时文件影响了消息日志的加载');
      assert.equal(requireLines(reloaded.session, '临时文件').length, 1, '临时文件影响了原线列表');
      assert.equal(lineFiles(stateHome, env.sessionId).length, 1, '临时文件被当成了原线或被误删');
    } finally {
      await reloaded.close();
    }
  } finally {
    await fake.close();
    await dispose(env);
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('[TREE-30] 断电安全（c）：当前线日志已是撤销后、原线文件还在 → 加载回到撤销后，原线文件被删除', { timeout: 90_000 }, async () => {
  const fake = await startFake(standardHandler());
  const env = await makeEnv(fake.baseUrl);
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'tandem-lines-scratch-'));
  try {
    const captured = await compactAndCapture(env, scratch);

    // 压缩后新增一段对话，再撤销（当前线日志换成撤销后的内容）。
    await env.host.send(env.sessionId, [text('压缩之后的对话')]);
    const compacted = await fetchSession(env);
    const undo = await postJson(
      env,
      `/api/sessions/${env.sessionId}/compaction/${encodeURIComponent(compacted.messages[0]!.id)}/undo`,
    );
    assert.equal(undo.status, 200, undo.raw);
    env.host.store.saveNow(env.sessionId);
    env.host.store.flush();
    const undoMessages = structuredClone(env.host.getSession(env.sessionId)!.messages);
    assert.ok(undoMessages.length > captured.preMessages.length, '撤销后应包含压缩前与压缩后新增的消息');

    const stateHome = path.join(scratch, 'state-c');
    const stateSessions = path.join(stateHome, 'sessions');
    mkdirSync(stateSessions, { recursive: true });
    cpSync(path.join(env.home, 'sessions'), stateSessions, { recursive: true });
    copyFileSync(path.join(captured.after, captured.files[0]!), path.join(stateSessions, captured.files[0]!));

    const reloaded = await reloadHome(stateHome, env.sessionId);
    try {
      assert.deepEqual(reloaded.session.messages, undoMessages, '加载结果应等于撤销后的状态');
      assert.equal(requireLines(reloaded.session, '撤销后').length, 0, '撤销后不应再有原线');
      assert.equal(lineFiles(stateHome, env.sessionId).length, 0, '撤销后残留的原线文件应被删除');
    } finally {
      await reloaded.close();
    }
  } finally {
    await fake.close();
    await dispose(env);
    rmSync(scratch, { recursive: true, force: true });
  }
});

// ---------- TREE-30：发给模型的上下文 = 当前线 ----------

test('[TREE-30] 压缩之后的下一次请求只带当前线（摘要 + 保留的轮 + 新消息），不含被压缩的轮', { timeout: 90_000 }, async () => {
  const fake = await startFake(standardHandler());
  const env = await makeEnv(fake.baseUrl, { contextWindow: 20_000 });
  try {
    const seeded: Message[] = [
      userMessage('o1u', `被压缩段的独特标记 OLD-MARKER-7Q ${BIG_TURN}`),
      assistantMessage('o1a', '被压缩段的回答'),
      userMessage('o2u', '第二轮：稍后会被压缩的标记 DROPPED-2'),
      assistantMessage('o2a', '第二轮的回答'),
      userMessage('o3u', '保留轮三的标记 KEEP-3'),
      assistantMessage('o3a', '保留轮三的回答'),
      userMessage('o4u', '保留轮四的标记 KEEP-4'),
      assistantMessage('o4a', '保留轮四的回答'),
      userMessage('o5u', '保留轮五的标记 KEEP-5'),
      assistantMessage('o5a', '保留轮五的回答'),
    ];
    seed(env, seeded);
    await env.host.send(env.sessionId, [text('压缩后的新消息 NEW-MARKER-3Z')]);
    assert.ok(fake.steps().some((step) => step.isCompact), '压缩没有触发');
    assert.ok(
      fake.steps().some((step) => step.isCompact && JSON.stringify(step.body).includes('OLD-MARKER-7Q')),
      '夹具不对：被压缩段没有进入压缩请求',
    );
    assert.ok(
      fake.steps().some((step) => step.isCompact && JSON.stringify(step.body).includes('DROPPED-2')),
      '夹具不对：第二轮的标记没有进入压缩请求',
    );
    const session = await fetchSession(env);
    assertCompactedShape(session, 1, '压缩后');

    const request = fake
      .steps()
      .filter((step) => step.lastUserText.includes('压缩后的新消息 NEW-MARKER-3Z'))
      .at(-1);
    assert.ok(request, '压缩后的下一次请求没有到上游');
    const raw = JSON.stringify(request!.body);
    assert.equal(raw.includes('OLD-MARKER-7Q'), false, '请求里带着被压缩的轮的内容');
    assert.ok(raw.includes(SUMMARY_TEXT), '请求里没有摘要消息');
    assert.ok(raw.includes('NEW-MARKER-3Z'), '请求里没有压缩后的新消息');
    for (const kept of ['KEEP-3', 'KEEP-4', 'KEEP-5']) {
      assert.ok(raw.includes(kept), `请求里缺少保留的轮 ${kept}`);
    }
    assert.equal(raw.includes('DROPPED-2'), false, '请求里带着被压缩的第二轮内容');

    // 请求里的用户消息与当前线一一对应（顺序一致；同角色相邻消息会被上游协议合并，逐块比较）。
    const blockTexts = (messages: Array<{ role?: string; content?: unknown }>): string[] =>
      messages
        .filter((message) => message?.role === 'user')
        .flatMap((message) =>
          (Array.isArray(message.content) ? message.content : [])
            .filter((block): block is { type: string; text?: string } => (block as { type?: string })?.type === 'text')
            .map((block) => block.text ?? ''),
        );
    assert.deepEqual(
      blockTexts(request!.body.messages as Array<{ role?: string; content?: unknown }>),
      blockTexts(session.messages),
      '请求里的用户消息与当前线不一致',
    );
  } finally {
    await fake.close();
    await dispose(env);
  }
});

// ---------- TREE-30：四个压缩入口 ----------

test('[TREE-30] 四个压缩入口之自动阈值：lines 多一项、当前线以摘要开头、无提示消息', { timeout: 90_000 }, async () => {
  const fake = await startFake(standardHandler());
  const env = await makeEnv(fake.baseUrl, { contextWindow: 20_000 });
  try {
    seed(env, turnsWithBigFirst());
    await env.host.send(env.sessionId, [text('第六轮：触发自动压缩')]);
    assert.ok(fake.steps().some((step) => step.isCompact), '自动压缩没有向模型要摘要');
    const session = await fetchSession(env);
    assertCompactedShape(session, 1, '自动阈值');
  } finally {
    await fake.close();
    await dispose(env);
  }
});

test('[TREE-30] 四个压缩入口之手动 /compact：lines 多一项、当前线以摘要开头、无提示消息', { timeout: 90_000 }, async () => {
  const fake = await startFake(standardHandler());
  const env = await makeEnv(fake.baseUrl);
  try {
    seed(env, threeTurns('m'));
    await env.host.send(env.sessionId, [text('/compact')]);
    assert.ok(fake.steps().some((step) => step.isCompact), '手动压缩没有向模型要摘要');
    const session = await fetchSession(env);
    assertCompactedShape(session, 1, '手动压缩');
    assert.equal(session.messages.length, 1, '手动压缩应压掉全部历史，当前线只剩摘要');
  } finally {
    await fake.close();
    await dispose(env);
  }
});

test('[TREE-30] 四个压缩入口之上下文超长：压缩后重试，lines 多一项、当前线以摘要开头、无提示消息', { timeout: 90_000 }, async () => {
  let turnRequests = 0;
  const fake = await startFake((request, res) => {
    if (request.isTitle) return replyText(res, '标题');
    if (request.isCompact) return replyText(res, SUMMARY_TEXT);
    turnRequests += 1;
    if (turnRequests === 1) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'prompt is too long: context_length_exceeded' } }));
      return;
    }
    replyText(res, `回复：${request.lastUserText}`);
  });
  const env = await makeEnv(fake.baseUrl, { autoCompact: false });
  try {
    seed(env, threeTurns('x'));
    await env.host.send(env.sessionId, [text('第一轮：请求会超长')]);
    assert.ok(turnRequests >= 2, '上下文超长后没有重试');
    assert.ok(fake.steps().some((step) => step.isCompact), '上下文超长后没有向模型要摘要');
    const session = await fetchSession(env);
    assertCompactedShape(session, 1, '上下文超长后压缩');
  } finally {
    await fake.close();
    await dispose(env);
  }
});

test('[TREE-30] 四个压缩入口之交接前：lines 多一项、当前线以摘要开头、无提示消息', { timeout: 90_000 }, async () => {
  const fake = await startFake(standardHandler());
  const env = await makeEnv(fake.baseUrl);
  try {
    const target = env.host.profiles.create({
      name: '线验收备用账号',
      kind: 'anthropic',
      baseUrl: fake.baseUrl,
      apiKey: 'sk-lines-2',
      models: [MODEL],
      defaultModel: MODEL,
      modelCapabilities: { [MODEL]: { contextWindow: 8000, maxOutputTokens: 64_000 } },
    } as ProfileInput);
    env.host.config.handoff = { policy: 'switch', target: { profileId: target.id } };
    seed(env, turnsWithBigFirst());

    const rec = env.host.getSession(env.sessionId)!;
    await env.host.triggerHandoff(rec, 'ratelimit');
    assert.ok(fake.steps().some((step) => step.isCompact), '交接前的压缩没有触发');
    const session = await fetchSession(env);
    assertCompactedShape(session, 1, '交接前');
  } finally {
    await fake.close();
    await dispose(env);
  }
});

test('[TREE-30] 压缩进行中追加的插队消息（手动）在压缩完成后仍在当前线里', { timeout: 90_000 }, async () => {
  const compactHeld = deferred();
  const compactGate = deferred();
  const fake = await startFake(standardHandler({ compactHeld, compactGate: compactGate.promise }));
  const env = await makeEnv(fake.baseUrl);
  try {
    seed(env, threeTurns('s'));
    const compacting = env.host.send(env.sessionId, [text('/compact')]);
    await until('压缩请求到达上游', () => fake.requests.some((request) => request.isCompact));
    await env.host.send(env.sessionId, [text('压缩中追加的插队')]);
    compactGate.resolve();
    await compacting;

    const session = await fetchSession(env);
    assertCompactedShape(session, 1, '压缩中的插队');
    assert.ok(
      session.messages.some(
        (message) => message.role === 'user' && textsOf(message).includes('压缩中追加的插队'),
      ),
      '压缩完成后插队消息丢了',
    );
    // 压缩结束时仍待送达的插队消息作为新的一轮发出（CONV-14），等它请求完、会话空闲。
    await untilIdleAfterRequest(fake, env, '压缩中追加的插队', '插队消息作为新的一轮发出');
    assert.ok(
      requestIndexAfterCompact(fake, '压缩中追加的插队') >= 0,
      '压缩请求之后的对话请求里没有那段插队文字',
    );
  } finally {
    compactGate.resolve();
    await fake.close();
    await dispose(env);
  }
});

test('[TREE-30] 压缩进行中追加的插队消息（交接前）在压缩完成后仍在当前线里', { timeout: 90_000 }, async () => {
  const stepHeld = deferred();
  const stepGate = deferred();
  const compactHeld = deferred();
  const compactGate = deferred();
  const fake = await startFake(
    standardHandler({ holdStepOn: '开始慢步骤', stepHeld, stepGate: stepGate.promise, compactHeld, compactGate: compactGate.promise }),
  );
  const env = await makeEnv(fake.baseUrl);
  try {
    const target = env.host.profiles.create({
      name: '线验收备用账号',
      kind: 'anthropic',
      baseUrl: fake.baseUrl,
      apiKey: 'sk-lines-2',
      models: [MODEL],
      defaultModel: MODEL,
      modelCapabilities: { [MODEL]: { contextWindow: 8000, maxOutputTokens: 64_000 } },
    } as ProfileInput);
    env.host.config.handoff = { policy: 'switch', target: { profileId: target.id } };
    seed(env, turnsWithBigFirst());

    const turn = env.host.send(env.sessionId, [text('开始慢步骤')]);
    await stepHeld.promise;
    const rec = env.host.getSession(env.sessionId)!;
    const handoff = env.host.triggerHandoff(rec, 'ratelimit');
    await until('交接前的压缩请求到达上游', () => fake.requests.some((request) => request.isCompact));
    await env.host.send(env.sessionId, [text('交接压缩中追加的插队')]);
    compactGate.resolve();
    await handoff;
    stepGate.resolve();
    await turn;

    const session = await fetchSession(env);
    assertCompactedShape(session, 1, '交接前的插队');
    assert.ok(
      session.messages.some(
        (message) => message.role === 'user' && textsOf(message).includes('交接压缩中追加的插队'),
      ),
      '交接前压缩完成后插队消息丢了',
    );
    // 这段文字之后会并入当前轮或成为新的一轮发出；两种情况都接受，等它到上游且会话空闲。
    await untilIdleAfterRequest(fake, env, '交接压缩中追加的插队', '交接中的插队进入对话请求');
    assert.ok(
      requestIndexAfterCompact(fake, '交接压缩中追加的插队') >= 0,
      '压缩请求之后的对话请求里没有那段插队文字',
    );
  } finally {
    compactGate.resolve();
    stepGate.resolve();
    await fake.close();
    await dispose(env);
  }
});

// ---------- TREE-30：撤销 ----------

test('[TREE-30] 撤销最近一次压缩：当前线 = 被压缩的那段 + 摘要之后的对话；原线文件删除；重启后一致', { timeout: 120_000 }, async () => {
  const fake = await startFake(standardHandler());
  const env = await makeEnv(fake.baseUrl);
  try {
    const seeded = threeTurns('u');
    seed(env, seeded);

    // 第一次压缩（手动，压掉全部）；再新增一段对话。
    await env.host.send(env.sessionId, [text('/compact')]);
    await env.host.send(env.sessionId, [text('第一次压缩后新增的对话')]);
    const afterFirst = await fetchSession(env);
    assertCompactedShape(afterFirst, 1, '第一次压缩后');
    const line1 = requireLines(afterFirst)[0]!;
    const line1View = await fetchLineView(env, line1.id);
    const afterSummary1 = afterFirst.messages.slice(1);

    // 第二次压缩；再新增一段对话。
    await env.host.send(env.sessionId, [text('/compact')]);
    await env.host.send(env.sessionId, [text('第二次压缩后新增的对话')]);
    const afterSecond = await fetchSession(env);
    assertCompactedShape(afterSecond, 2, '第二次压缩后');
    const lines = requireLines(afterSecond);
    const line2View = await fetchLineView(env, lines[1]!.id);
    const summary2 = afterSecond.messages[0]!;
    const afterSummary2 = afterSecond.messages.slice(1);

    // 撤销一次：当前线 = 第二条原线里被压缩的那段 + 摘要之后的全部消息。
    const undo1 = await postJson(
      env,
      `/api/sessions/${env.sessionId}/compaction/${encodeURIComponent(summary2.id)}/undo`,
    );
    assert.equal(undo1.status, 200, undo1.raw);
    const undone1 = undo1.body as Session;
    assert.deepEqual(undone1.messages, [...line2View.messages, ...afterSummary2], '撤销后的当前线不对');
    assert.equal(requireLines(undone1, '撤销一次后').length, 1, '撤销后 lines 应少一项');
    assert.equal(lineFiles(env.home, env.sessionId).length, 1, '撤销后原线文件应删除');

    // 剩下的那条原线仍然可读，并且可以再撤销一次。
    assert.deepEqual((await fetchLineView(env, line1.id)).messages, line1View.messages, '撤销一次后第一条原线被改动');

    const undo2 = await postJson(
      env,
      `/api/sessions/${env.sessionId}/compaction/${encodeURIComponent(line1.summaryId)}/undo`,
    );
    assert.equal(undo2.status, 200, undo2.raw);
    const undone2 = undo2.body as Session;
    assert.deepEqual(
      undone2.messages,
      [...line1View.messages, ...afterSummary1, ...afterSummary2],
      '再次撤销后的当前线不对',
    );
    assert.equal(requireLines(undone2, '撤销两次后').length, 0, '撤销两次后不应还有原线');
    assert.equal(lineFiles(env.home, env.sessionId).length, 0, '撤销两次后原线文件应删除');

    // 重启后一致。
    const expected = structuredClone(undone2.messages);
    await env.host.shutdown();
    const reopened = new HostClass(undefined, env.home, { remote: true });
    try {
      const rec = reopened.getSession(env.sessionId);
      assert.ok(rec, '重新加载后会话不见了');
      const session = reopened.toSession(rec!);
      assert.deepEqual(session.messages, expected, '重启后消息与撤销后不一致');
      assert.equal(requireLines(session, '重启后').length, 0, '重启后不应还有原线');
    } finally {
      await reopened.shutdown();
    }
  } finally {
    await fake.close();
    await env.host.shutdown().catch(() => {});
    rmSync(env.home, { recursive: true, force: true });
    rmSync(env.cwd, { recursive: true, force: true });
  }
});

// ---------- TREE-30：会话图 ----------

test('[TREE-30] 会话图：摘要节点在会话里、被压缩段是原线段、保留的轮只出现一次、分叉接在原线段上', { timeout: 120_000 }, async () => {
  const fake = await startFake(standardHandler());
  const env = await makeEnv(fake.baseUrl, { contextWindow: 20_000 });
  try {
    seed(env, turnsWithBigFirst());
    // 压缩前从被压缩的第一轮分叉出去。
    const fork = env.host.forkSession(env.sessionId, 't1u');
    assert.ok(fork, '分叉失败');

    await env.host.send(env.sessionId, [text('第六轮：触发第一次压缩')]);
    assert.equal(fake.steps().filter((step) => step.isCompact).length, 1, '第一次自动压缩没有触发');
    const first = await fetchSession(env);
    assertCompactedShape(first, 1, '第一次压缩后');
    const summary1Id = first.messages[0]!.id;
    const lines = requireLines(first);
    const segmentId = `${env.sessionId}#${lines[0]!.id}`;

    const graph1 = await getJson(env, `/api/sessions/${env.sessionId}/graph`);
    assert.equal(graph1.status, 200, graph1.raw);
    const tree = graph1.body as SessionGraphTree;
    const own = tree.sessions.find((item) => item.id === env.sessionId);
    assert.ok(own, '会话图里没有这个会话');
    assert.equal(own!.sessionId, env.sessionId, '会话那一项应带所属会话 id');
    assert.equal(own!.turns[0]?.id, summary1Id, '会话的 turns 应以摘要节点开头');
    assert.equal(own!.turns[0]?.summary, true, '摘要节点应带 summary: true');
    const ownTurnIds = own!.turns.filter((turn) => turn.summary !== true).map((turn) => turn.id);
    assert.deepEqual(ownTurnIds, requireTurns(first).map((turn) => turn.messageId), '会话的 turns 后面应是保留的轮');

    const segment = tree.sessions.find((item) => item.kind === 'line');
    assert.ok(segment, '被压缩的那段应是 kind=line 的一项');
    assert.equal(segment!.id, segmentId, '原线段的 id 应是 <会话id>#<线id>');
    assert.equal(segment!.sessionId, env.sessionId);
    assert.equal(segment!.lineId, lines[0]!.id);
    assert.equal(segment!.joinTurnId, summary1Id, '原线段应汇入摘要节点');
    const segmentTurnIds = segment!.turns.map((turn) => turn.id);
    assert.deepEqual(segmentTurnIds.slice(0, 2), ['t1u', 't2u'], '原线段的 turns 应是被压缩的那些轮');

    // 保留的轮在整张图里只出现一次。
    const allTurnIds = tree.sessions.flatMap((item) =>
      item.turns.filter((turn) => turn.summary !== true).map((turn) => turn.id),
    );
    for (const id of ownTurnIds) {
      assert.equal(allTurnIds.filter((value) => value === id).length, 1, `保留的轮 ${id} 在图里出现了多次`);
    }

    // 分叉接在原线段上。
    const forkItem = tree.sessions.find((item) => item.id === fork!.id);
    assert.ok(forkItem, '会话图里没有分叉');
    assert.equal(forkItem!.attachSessionId, segmentId, '分叉点在被压缩的轮上时应接在原线段');
    assert.equal(forkItem!.attachTurnId, 't1u', '分叉点的轮不对');

    // 连续压缩：第一个原线段汇入的摘要节点出现在第二个原线段的 turns 里。
    await env.host.send(env.sessionId, [text(`第七轮：再压一次 ${BIG_TURN}`)]);
    const second = await fetchSession(env);
    assertCompactedShape(second, 2, '第二次压缩后');
    const graph2 = await getJson(env, `/api/sessions/${env.sessionId}/graph`);
    const tree2 = graph2.body as SessionGraphTree;
    const segments = tree2.sessions.filter((item) => item.kind === 'line');
    assert.equal(segments.length, 2, '两条原线应各有一段');
    const later = segments.find((item) => item.lineId === requireLines(second)[1]!.id);
    assert.ok(later, '第二条原线段不在图里');
    assert.ok(
      later!.turns.some((turn) => turn.id === summary1Id),
      '第一个原线段汇入的摘要节点应出现在第二个原线段里',
    );
  } finally {
    await fake.close();
    await dispose(env);
  }
});

// ---------- TREE-31：读原线 ----------

test('[TREE-31] 读原线：尾页 / 向前翻页 / 按目标取段 / 大纲 / firstMessageTurnId / 404', { timeout: 120_000 }, async () => {
  const fake = await startFake(standardHandler());
  const env = await makeEnv(fake.baseUrl);
  try {
    // 原线开头有三条不是用户发言的注入消息（在第一轮之前）。
    const injected: Message[] = [
      userMessage('inj1', '<multi_agent_role>You are `/root`, the primary agent.'),
      userMessage('inj2', '# AGENTS.md instructions for /repo\n<INSTRUCTIONS>使用 pnpm。</INSTRUCTIONS>'),
      userMessage('inj3', 'You are Codex, an agent based on GPT-6.'),
    ];
    const turnMessages: Message[] = [];
    for (let i = 1; i <= 300; i += 1) {
      turnMessages.push(userMessage(`r${i}u`, `第 ${i} 轮：请继续`), assistantMessage(`r${i}a`, `第 ${i} 轮的回答`));
    }
    const wholeLine = [...injected, ...turnMessages];
    seed(env, wholeLine);
    await env.host.send(env.sessionId, [text('/compact')]);
    const compacted = await fetchSession(env);
    const lines = requireLines(compacted, '读原线');
    assert.equal(lines.length, 1);
    const line = lines[0]!;
    const view = await fetchLineView(env, line.id);

    // 线本身与尾页。
    assert.equal(typeof line.frozenAt, 'number', '原线登记缺少冻结时间');
    assert.equal(view.totalMessages, wholeLine.length, '原线的 totalMessages 不对');
    assert.equal(line.messageCount, wholeLine.length, '原线登记的 messageCount 不对');
    assert.equal(line.turnCount, 300, '原线登记的 turnCount 不对');
    assert.ok(view.messages.length < wholeLine.length, '尾页应只含末尾一页');
    assert.deepEqual(view.messages, wholeLine.slice(wholeLine.length - view.messages.length), '尾页内容不对');
    assert.equal(view.hasEarlier, true, '还有更早的消息时 hasEarlier 应为真');
    assert.equal(view.firstMessageId, view.messages[0]!.id);
    assert.equal(view.turns.length, 300, '原线的轮次大纲不完整');
    const turnStartIds = turnMessages.filter((_, index) => index % 2 === 0).map((message) => message.id);
    assert.deepEqual(view.turns.map((mark) => mark.messageId), turnStartIds, '原线的大纲与消息不对应');
    assert.deepEqual(view.turns.map((mark) => mark.turn), Array.from({ length: 300 }, (_, i) => i + 1));

    // 本页第一条消息所在的轮（轮开头那条消息的 id）。
    const indexOfId = (id: string): number => wholeLine.findIndex((message) => message.id === id);
    const turnOf = (messageId: string): string | undefined => {
      const at = indexOfId(messageId);
      let found: string | undefined;
      for (const mark of view.turns) {
        if (indexOfId(mark.messageId) <= at) found = mark.messageId;
      }
      return found;
    };
    assert.equal(view.firstMessageTurnId, turnOf(view.messages[0]!.id), '尾页的 firstMessageTurnId 不对');

    // 向前翻页拼起来等于整条线。
    const collected: Message[] = [...view.messages];
    const pager: { before?: string; hasEarlier: boolean } = {
      before: view.firstMessageId,
      hasEarlier: view.hasEarlier,
    };
    while (pager.hasEarlier && pager.before) {
      const res = await getJson(
        env,
        `/api/sessions/${env.sessionId}/messages?line=${encodeURIComponent(line.id)}&before=${encodeURIComponent(
          pager.before,
        )}&limit=50`,
      );
      assert.equal(res.status, 200, res.raw);
      const page = res.body as { messages: Message[]; firstMessageId?: string; hasEarlier: boolean };
      assert.ok(page.messages.length > 0, '向前翻页返回了空页');
      collected.unshift(...page.messages);
      pager.before = page.firstMessageId;
      pager.hasEarlier = page.hasEarlier;
    }
    assert.deepEqual(collected, wholeLine, '按线向前翻页拼起来不等于整条线');

    // 第一轮之前的那一页：firstMessageTurnId 不出现。
    const beforeFirstTurn = await getJson(
      env,
      `/api/sessions/${env.sessionId}/messages?line=${encodeURIComponent(line.id)}&before=r1u&limit=10`,
    );
    assert.equal(beforeFirstTurn.status, 200, beforeFirstTurn.raw);
    assert.deepEqual(
      (beforeFirstTurn.body.messages as Message[]).map((message) => message.id),
      injected.map((message) => message.id),
    );
    assert.equal(
      (beforeFirstTurn.body as { firstMessageTurnId?: string }).firstMessageTurnId,
      undefined,
      '第一条消息在第一轮之前时不应带 firstMessageTurnId',
    );

    // 按目标取段。
    const target = indexOfId('r60a');
    const around = await getJson(
      env,
      `/api/sessions/${env.sessionId}/messages?line=${encodeURIComponent(line.id)}&around=r60a&limit=9`,
    );
    assert.equal(around.status, 200, around.raw);
    const aroundIds = (around.body.messages as Message[]).map((message) => message.id);
    assert.deepEqual(
      aroundIds,
      wholeLine.slice(target - 4, target + 5).map((message) => message.id),
      '按目标取段的内容不对',
    );
    assert.equal(
      (around.body as { firstMessageTurnId?: string }).firstMessageTurnId,
      turnOf('r58a'),
      '按目标取段的 firstMessageTurnId 不对',
    );

    // 那条线的大纲。
    const lineTurns = await getJson(env, `/api/sessions/${env.sessionId}/turns?line=${encodeURIComponent(line.id)}`);
    assert.equal(lineTurns.status, 200, lineTurns.raw);
    assert.deepEqual(
      (lineTurns.body.turns as SessionTurnMark[]).map((mark) => mark.messageId),
      view.turns.map((mark) => mark.messageId),
      'GET /turns?line= 与读原线的大纲不一致',
    );
    assert.equal(lineTurns.body.totalMessages, wholeLine.length);

    // 线 id 不存在：404，错误里带会话 id 与线 id。
    const missing = await getJson(env, `/api/sessions/${env.sessionId}/lines/not-a-line`);
    assert.equal(missing.status, 404, missing.raw);
    assert.ok(missing.raw.includes(env.sessionId), `404 的错误文字里应有会话 id：${missing.raw}`);
    assert.ok(missing.raw.includes('not-a-line'), `404 的错误文字里应有线 id：${missing.raw}`);

    // 当前线的快照与分页同样带 firstMessageTurnId。
    seed(env, [...compacted.messages, ...threeTurns('p')]);
    const paged = await fetchSession(env, '?tail=4');
    assert.deepEqual(
      paged.messages.map((message) => message.id),
      ['pu2', 'pa2', 'pu3', 'pa3'],
      `分页快照的尾页不对：${paged.messages.map((m) => m.id).join(',')}`,
    );
    assert.equal(paged.firstMessageTurnId, 'pu2', '分页快照的 firstMessageTurnId 不对');
    const midTurn = await fetchSession(env, '?tail=5');
    assert.equal(midTurn.messages[0]!.id, 'pa1');
    assert.equal(midTurn.firstMessageTurnId, 'pu1', '分页快照从轮中间开始时 firstMessageTurnId 不对');
    const pageRes = await getJson(env, `/api/sessions/${env.sessionId}/messages?limit=4`);
    assert.equal(pageRes.status, 200, pageRes.raw);
    assert.equal((pageRes.body.messages as Message[])[0]!.id, 'pu2');
    assert.equal((pageRes.body as { firstMessageTurnId?: string }).firstMessageTurnId, 'pu2', '当前线分页的 firstMessageTurnId 不对');
  } finally {
    await fake.close();
    await dispose(env);
  }
});

// ---------- TREE-30：当前线被替换后的占用与更新时间 ----------

/** 上下文接口里用到的几个数：总占用、对话部分的占用、更新时间。 */
interface ContextSnapshot {
  usedTokens: number;
  updatedAt: number;
  messages: number;
}

/** 读 GET /api/sessions/:id/context，按分类取出占用。 */
async function fetchContext(env: Env): Promise<ContextSnapshot> {
  const res = await getJson(env, `/api/sessions/${env.sessionId}/context`);
  assert.equal(res.status, 200, `读上下文失败：${res.raw}`);
  const context = res.body as ContextBreakdown;
  const part = context.parts.find((item) => item.kind === 'messages');
  assert.ok(part, `上下文分类里没有对话（messages）：${JSON.stringify(context.parts)}`);
  return {
    usedTokens: context.usedTokens,
    updatedAt: context.updatedAt,
    messages: part!.tokens,
  };
}

/** 会话摘要（GET /api/sessions 里的这一项）：更新时间比的是它。 */
async function fetchSummaryOf(env: Env): Promise<SessionSummary> {
  const res = await getJson(env, '/api/sessions');
  assert.equal(res.status, 200, `读会话列表失败：${res.raw}`);
  const item = (res.body as SessionSummary[]).find((session) => session.id === env.sessionId);
  assert.ok(item, '会话列表里没有这个会话');
  return item!;
}

/** 假上游回报的 input tokens 按收到的请求规模算：校准后的占用与估算同量级，比较才可信。 */
function requestInputTokens(request: FakeRequest): number {
  const raw = JSON.stringify({
    system: request.system,
    tools: request.body.tools ?? [],
    messages: request.body.messages ?? [],
  });
  return Math.max(1, Math.ceil(raw.length / 3.5));
}

/** 带 input tokens 的完整文本回复（Anthropic SSE）。 */
function replyTextWithInput(res: http.ServerResponse, value: string, inputTokens: number): void {
  if (!sseHead(res)) return;
  sseEvent(res, 'message_start', { message: { usage: { input_tokens: inputTokens, output_tokens: 0 } } });
  sseEvent(res, 'content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  sseEvent(res, 'content_block_delta', { index: 0, delta: { type: 'text_delta', text: value } });
  sseEvent(res, 'content_block_stop', { index: 0 });
  finishStep(res);
}

/** 常规上游：按请求规模回报输入占用；压缩请求回固定摘要。 */
function usageHandler(inputTokensOf: (request: FakeRequest) => number = requestInputTokens): FakeHandler {
  return (request, res) => {
    if (request.isTitle) return replyText(res, '标题');
    if (request.isCompact) return replyText(res, SUMMARY_TEXT);
    return replyTextWithInput(res, `回复：${request.lastUserText}`, inputTokensOf(request));
  };
}

/** 三轮对话，首轮很长：压缩前后对话部分的差距足够大。 */
function threeTurnsWithBigFirst(head: string): Message[] {
  return [
    userMessage(`${head}u1`, `第一轮：${BIG_TURN}`),
    assistantMessage(`${head}a1`, `第一轮的回答：${BIG_TURN}`),
    userMessage(`${head}u2`, '第二轮：继续'),
    assistantMessage(`${head}a2`, '第二轮的回答'),
    userMessage(`${head}u3`, '第三轮：继续'),
    assistantMessage(`${head}a3`, '第三轮的回答'),
  ];
}

test('[TREE-30] 手动压缩后上下文接口按当前线重估：对话部分明显变小、总占用变小、更新时间不早于压缩', { timeout: 120_000 }, async () => {
  const fake = await startFake(usageHandler());
  const env = await makeEnv(fake.baseUrl);
  try {
    seed(env, threeTurnsWithBigFirst('cx'));
    // 先发一条真实请求，让会话上留下上一次请求校准后的占用。
    await env.host.send(env.sessionId, [text('压缩前的对话：先发一条')]);
    const before = await fetchContext(env);
    assert.ok(before.messages > 0, `夹具不对：压缩前对话部分的占用是 ${before.messages}`);

    const startedAt = Date.now();
    await env.host.send(env.sessionId, [text('/compact')]);
    const session = await fetchSession(env);
    assertCompactedShape(session, 1, '手动压缩后');
    assert.equal(requireTurns(session, '手动压缩后').length, 0, '手动压缩不保留轮，当前线应是 0 轮');

    const after = await fetchContext(env);
    assert.ok(
      after.usedTokens < before.usedTokens,
      `压缩后总占用没有按当前线变小（压缩前 ${before.usedTokens}，压缩后 ${after.usedTokens}）`,
    );
    assert.ok(
      after.messages * 2 < before.messages,
      `压缩后对话部分的占用没有明显变小：压缩前 ${before.messages}，压缩后 ${after.messages}`,
    );
    assert.ok(
      after.updatedAt >= startedAt,
      `上下文占用的更新时间早于压缩完成（${after.updatedAt} < ${startedAt}）`,
    );
    assert.ok(
      after.updatedAt > before.updatedAt,
      `压缩后上下文占用的更新时间没有变（${after.updatedAt} 不晚于 ${before.updatedAt}）`,
    );
  } finally {
    await fake.close();
    await dispose(env);
  }
});

test('[TREE-30] 撤销压缩后上下文接口回到压缩前的占用（压缩之后又发过一条）', { timeout: 120_000 }, async () => {
  const fake = await startFake(usageHandler());
  const env = await makeEnv(fake.baseUrl);
  try {
    seed(env, threeTurnsWithBigFirst('ux'));
    await env.host.send(env.sessionId, [text('压缩前先发一条')]);
    const before = await fetchContext(env);
    assert.ok(before.messages > 0, `夹具不对：压缩前对话部分的占用是 ${before.messages}`);

    await env.host.send(env.sessionId, [text('/compact')]);
    assertCompactedShape(await fetchSession(env), 1, '压缩后');
    // 压缩之后照常继续对话：会话上的占用按压缩后的线更新。
    await env.host.send(env.sessionId, [text('压缩后新增的一轮')]);
    const compacted = await fetchContext(env);

    const session = await fetchSession(env);
    const summaryId = requireLines(session, '撤销前')[0]!.summaryId;
    const undo = await postJson(
      env,
      `/api/sessions/${env.sessionId}/compaction/${encodeURIComponent(summaryId)}/undo`,
    );
    assert.equal(undo.status, 200, `撤销压缩失败：${undo.raw}`);

    const after = await fetchContext(env);
    assert.ok(
      after.messages > compacted.messages,
      `撤销后对话部分的占用仍是压缩后的数（压缩后 ${compacted.messages}，撤销后 ${after.messages}）`,
    );
    // 撤销后的线 = 压缩前的全部消息 + 压缩之后新增的一轮；与压缩前相比只差这一小段。
    const tolerance = Math.max(200, Math.round(before.messages * 0.3));
    assert.ok(
      Math.abs(after.messages - before.messages) <= tolerance,
      `撤销后对话部分的占用与压缩前相差超出估算误差：压缩前 ${before.messages}，撤销后 ${after.messages}（容差 ${tolerance}）`,
    );
  } finally {
    await fake.close();
    await dispose(env);
  }
});

test('[TREE-30] 清空后上下文接口的对话部分为 0', { timeout: 120_000 }, async () => {
  const fake = await startFake(usageHandler());
  const env = await makeEnv(fake.baseUrl);
  try {
    seed(env, threeTurnsWithBigFirst('qx'));
    await env.host.send(env.sessionId, [text('清空前先发一条')]);
    const before = await fetchContext(env);
    assert.ok(before.messages > 0, `夹具不对：清空前对话部分的占用是 ${before.messages}`);

    await env.host.send(env.sessionId, [text('/clear')]);
    const session = await fetchSession(env);
    assert.equal(session.messages.length, 0, '清空后当前线仍有消息');

    const after = await fetchContext(env);
    assert.equal(
      after.messages,
      0,
      `清空后对话部分的占用不是 0（${after.messages}，清空前 ${before.messages}）`,
    );
    assert.ok(
      after.usedTokens < before.usedTokens,
      `清空后总占用没有变小（清空前 ${before.usedTokens}，清空后 ${after.usedTokens}）`,
    );
  } finally {
    await fake.close();
    await dispose(env);
  }
});

test('[TREE-30] 回退后上下文接口按回退后的历史（小于回退前）', { timeout: 120_000 }, async () => {
  const fake = await startFake(usageHandler());
  const env = await makeEnv(fake.baseUrl, { remote: false });
  try {
    seed(env, turnsWithBigFirst());
    await env.host.send(env.sessionId, [text('回退前先发一条')]);
    const before = await fetchContext(env);
    assert.ok(before.messages > 0, `夹具不对：回退前对话部分的占用是 ${before.messages}`);

    const rewind = await postJson(env, `/api/sessions/${env.sessionId}/rewind`, {
      messageId: 't4u',
      restoreConversation: true,
      restoreFiles: false,
    });
    assert.equal(rewind.status, 200, `回退失败：${rewind.raw}`);
    const session = rewind.body as Session;
    assert.ok(
      !session.messages.some((message) => message.id === 't4u'),
      '回退后当前线里仍有回退目标那条消息',
    );

    const after = await fetchContext(env);
    assert.ok(
      after.messages < before.messages,
      `回退后对话部分的占用没有按回退后的历史变小（回退前 ${before.messages}，回退后 ${after.messages}）`,
    );
    assert.ok(
      after.usedTokens < before.usedTokens,
      `回退后总占用没有变小（回退前 ${before.usedTokens}，回退后 ${after.usedTokens}）`,
    );
  } finally {
    await fake.close();
    await dispose(env);
  }
});

test('[TREE-30] 压缩、撤销、清空、回退之后会话摘要的更新时间都变大', { timeout: 150_000 }, async () => {
  const fake = await startFake(usageHandler());
  const env = await makeEnv(fake.baseUrl, { remote: false });
  try {
    seed(env, threeTurns('wt'));

    const stampOf = async (label: string): Promise<number> => {
      const summary = await fetchSummaryOf(env);
      assert.equal(typeof summary.updatedAt, 'number', `${label}：会话摘要没有更新时间`);
      return summary.updatedAt;
    };
    const assertGrew = async (op: string, before: number): Promise<void> => {
      const after = await stampOf(`${op}后`);
      assert.ok(after > before, `${op}后会话摘要的更新时间没有变大（${before} → ${after}）`);
    };

    const beforeCompact = await stampOf('压缩前');
    await sleep(15);
    await env.host.send(env.sessionId, [text('/compact')]);
    await assertGrew('压缩', beforeCompact);
    const summaryId = requireLines(await fetchSession(env), '压缩后')[0]!.summaryId;

    await env.host.send(env.sessionId, [text('压缩之后新增的一轮')]);
    const beforeUndo = await stampOf('撤销前');
    await sleep(15);
    const undo = await postJson(
      env,
      `/api/sessions/${env.sessionId}/compaction/${encodeURIComponent(summaryId)}/undo`,
    );
    assert.equal(undo.status, 200, `撤销压缩失败：${undo.raw}`);
    await assertGrew('撤销', beforeUndo);

    const beforeClear = await stampOf('清空前');
    await sleep(15);
    await env.host.send(env.sessionId, [text('/clear')]);
    await assertGrew('清空', beforeClear);

    await env.host.send(env.sessionId, [text('清空之后新增的一轮')]);
    const cleared = await fetchSession(env);
    const newUser = cleared.messages.find(
      (message) => message.role === 'user' && textsOf(message).includes('清空之后新增的一轮'),
    );
    assert.ok(newUser, '清空后新增的用户消息不在当前线里');
    const beforeRewind = await stampOf('回退前');
    await sleep(15);
    const rewind = await postJson(env, `/api/sessions/${env.sessionId}/rewind`, {
      messageId: newUser!.id,
      restoreConversation: true,
      restoreFiles: false,
    });
    assert.equal(rewind.status, 200, `回退失败：${rewind.raw}`);
    await assertGrew('回退', beforeRewind);
  } finally {
    await fake.close();
    await dispose(env);
  }
});

test('[TREE-30] 上一次请求的旧占用不触发第二次压缩：手动压缩后再发一条，上游只收到一次对话请求、lines 仍是一条', { timeout: 150_000 }, async () => {
  // 压缩之后当前线又有了两轮（夹具直接接在摘要之后）：这样一旦旧占用参与判断，自动压缩就有可压的历史，
  // 真的会再向模型要一次摘要。手动压缩本身不产生请求，所以阈值以上的占用只能来自压缩前那一次请求。
  const ACTUAL_INPUT_TOKENS = 190_000;
  const fake = await startFake(usageHandler(() => ACTUAL_INPUT_TOKENS));
  const env = await makeEnv(fake.baseUrl, { contextWindow: 200_000 });
  env.host.config.context = { ...DEFAULT_CONTEXT_SETTINGS, autoCompactKeepTurns: 1 };
  try {
    seed(env, threeTurns('oc'));

    // 第一次请求把真实占用记到阈值以上（200k 的 85% = 170k）。
    await env.host.send(env.sessionId, [text('第一次发送：先把实际占用推过阈值')]);
    const occupied = await fetchContext(env);
    assert.ok(
      occupied.usedTokens >= 170_000,
      `夹具不对：上一次请求记录的占用没有超过自动压缩阈值（${occupied.usedTokens}）`,
    );
    assert.equal(requireLines(await fetchSession(env), '压缩前').length, 0, '夹具不对：压缩前已有原线');

    await env.host.send(env.sessionId, [text('/compact')]);
    const compacted = await fetchSession(env);
    assertCompactedShape(compacted, 1, '手动压缩后');

    seed(env, [
      ...compacted.messages,
      userMessage('ocN1u', '压缩后的第一轮：检查目录'),
      assistantMessage('ocN1a', '压缩后的第一轮回答'),
      userMessage('ocN2u', '压缩后的第二轮：跑测试'),
      assistantMessage('ocN2a', '压缩后的第二轮回答'),
    ]);

    const marker = fake.requests.length;
    await env.host.send(env.sessionId, [text('压缩后再发一条：不该再自动压缩')]);
    const during = fake.requests.slice(marker).filter((request) => !request.isTitle);
    assert.equal(
      during.filter((request) => request.isCompact).length,
      0,
      '压缩后的下一条又触发了自动压缩：上一次请求的旧占用仍参与判断',
    );
    assert.equal(
      during.filter((request) => !request.isCompact).length,
      1,
      `压缩后的下一条向上游发了 ${during.filter((request) => !request.isCompact).length} 次对话请求（期望 1 次）`,
    );
    const afterSend = await fetchSession(env);
    assert.equal(
      requireLines(afterSend, '压缩后再发一条').length,
      1,
      '压缩后再发一条后 lines 不是一条',
    );
  } finally {
    await fake.close();
    await dispose(env);
  }
});
