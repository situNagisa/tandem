// 轮的服务端验收测试（product/features/turn-jump.md：CONV-26）。
// 只通过公开入口断言：REST（createApp + inject）、WS 事件（Host.hub 的订阅，与 /ws 路由同一入口）、
// SessionStore / Host 读回。上游是本地回环假上游（随机端口）。
//
// 待实现者提供（现在都不存在）：
// - 「轮」只由服务端的一个函数给出：摘要、纯工具结果、外部注入的系统提示、待送达或并入当前轮的
//   插队消息都不开轮；只有图片、只有引用没有正文的用户消息要开轮。轮的 id = 开头那条消息的 id，
//   轮号 = 它在所在线上的序号（从 1 起）。
// - Session.turns（当前线的完整大纲）与 Session.lines；大纲接口、快照、会话图给出的轮（id 与顺序）
//   一致，上下文统计（ContextBreakdown.topTurns，按 token 降序、最多 10 项）说的也是这些轮。
// - WS message_start：这条消息开一轮时带 turn: SessionTurnMark（turn 号 = 该线已有轮数 + 1，
//   preview 是首行）；助手消息、工具结果、插队消息不带 turn。
// - 历史被替换（压缩、撤销、回退）时下发的快照里 turns 与 lines 是替换后的。
import { DEFAULT_CONTEXT_SETTINGS, MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type {
  ContentBlock,
  ContextBreakdown,
  Message,
  Session,
  SessionGraphTree,
  SessionLine,
  SessionTurnMark,
  SessionTurns,
  ServerMsg,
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

function toolResultMessage(id: string, output: string): Message {
  return {
    id,
    role: 'user',
    createdAt: stamp(),
    content: [{ type: 'tool_result', toolUseId: `call-${id}`, content: output }],
  };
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
  isCompact: boolean;
  lastUserText: string;
  hasToolResult: boolean;
}

type FakeHandler = (request: FakeRequest, res: http.ServerResponse) => void | Promise<void>;

interface FakeUpstream {
  baseUrl: string;
  requests: FakeRequest[];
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
  const hasToolResult = (body.messages ?? []).some(
    (message: any) =>
      Array.isArray(message?.content) && message.content.some((block: any) => block?.type === 'tool_result'),
  );
  return {
    body,
    system,
    isTitle: system.includes('标题生成器'),
    isCompact: lastUserText.includes('压缩成一份可供后续继续工作的摘要'),
    lastUserText,
    hasToolResult,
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

function beginStep(res: http.ServerResponse, value: string): void {
  if (!res.headersSent) sseHead(res);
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

function replyText(res: http.ServerResponse, value: string): void {
  if (!sseHead(res)) return;
  beginStep(res, value);
  finishStep(res);
}

/** 在已开始的这一步后面追加一个 Read 工具调用并结束响应。 */
function finishWithRead(res: http.ServerResponse, toolUseId = 'toolu_read'): void {
  if (res.destroyed || res.writableEnded) return;
  sseEvent(res, 'content_block_start', {
    index: 1,
    content_block: { type: 'tool_use', id: toolUseId, name: 'Read', input: {} },
  });
  sseEvent(res, 'content_block_delta', {
    index: 1,
    delta: { type: 'input_json_delta', partial_json: JSON.stringify({ file_path: 'note.txt' }) },
  });
  sseEvent(res, 'content_block_stop', { index: 1 });
  sseEvent(res, 'message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 8 } });
  sseEvent(res, 'message_stop', {});
  res.end();
}

function closed(res: http.ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    if (res.destroyed || res.writableEnded) return resolve();
    res.once('close', () => resolve());
  });
}

const SUMMARY_TEXT = '压缩摘要：此前的对话已概括（摘要标记）';

// ---------- Host 夹具 ----------

interface Env {
  host: HostClass;
  app: Awaited<ReturnType<typeof createApp>>;
  sessionId: string;
  home: string;
  cwd: string;
}

const MODEL = 'claude-turns';

async function makeEnv(baseUrl: string): Promise<Env> {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-turns-'));
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'tandem-turns-cwd-'));
  writeFileSync(path.join(cwd, 'note.txt'), '这一步读取到的文件内容\n');
  writeFileSync(
    path.join(home, 'model-prices.json'),
    JSON.stringify({
      version: MODEL_PRICE_TABLE_VERSION,
      vendors: [
        {
          id: 'swr-vendor',
          label: '运行中发送验收',
          source: 'http://127.0.0.1:9/pricing',
          rules: [],
          // 夹具型号的数值都按模型名查（MODEL-12）：单价、最大输出、上下文长度写在官方模型表的条目里（MODEL-1/17/23）。
          models: [{ model: MODEL, input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 200_000 }],
        },
      ],
    }),
  );
  const host = new HostClass(undefined, home, { remote: true });
  const profile = host.profiles.create({
    name: '轮验收账号',
    kind: 'anthropic',
    baseUrl,
    apiKey: 'sk-turns',
    models: [MODEL],
    defaultModel: MODEL,
  });
  const session = await host.createSession({
    cwd,
    profileId: profile.id,
    model: MODEL,
    delegation: 'none',
    title: '轮与跳转',
  });
  const app = await createApp(host);
  return { host, app, sessionId: session.id, home, cwd };
}

async function dispose(env: Env): Promise<void> {
  env.host.interrupt(env.sessionId);
  await env.host.shutdown().catch(() => {});
  rmSync(env.home, { recursive: true, force: true });
  rmSync(env.cwd, { recursive: true, force: true });
}

async function getJson(env: Env, url: string): Promise<{ status: number; body: any; raw: string }> {
  const res = await env.app.inject({
    method: 'GET',
    url,
    headers: { authorization: `Bearer ${env.host.config.token}` },
  });
  return { status: res.statusCode, body: res.body ? res.json() : undefined, raw: res.body };
}

async function fetchSession(env: Env): Promise<Session> {
  const res = await getJson(env, `/api/sessions/${env.sessionId}`);
  assert.equal(res.status, 200, `读取会话失败：${res.raw}`);
  return res.body as Session;
}

function requireLines(session: Session, label = ''): SessionLine[] {
  assert.ok(Array.isArray(session.lines), `${label}待实现：Session.lines —— 快照应带原线列表`);
  return session.lines;
}

function requireTurns(session: Session, label = ''): SessionTurnMark[] {
  assert.ok(Array.isArray(session.turns), `${label}待实现：Session.turns —— 快照应带当前线的轮次大纲`);
  return session.turns;
}

/** 把历史写进会话（构造场景用；断言仍然全部走公开入口）。 */
function seed(env: Env, messages: Message[]): void {
  const rec = env.host.getSession(env.sessionId);
  assert.ok(rec, '会话不存在');
  env.host.replaceLine(rec!, messages);
}

function threeTurns(head: string): Message[] {
  const messages: Message[] = [];
  for (let i = 1; i <= 3; i += 1) {
    messages.push(userMessage(`${head}u${i}`, `第 ${i} 轮：继续`), assistantMessage(`${head}a${i}`, `第 ${i} 轮的回答`));
  }
  return messages;
}

interface Recording {
  events: ServerMsg[];
  close: () => void;
}

/** 订阅会话事件（与 /ws 的订阅同一个入口）。 */
function record(env: Env): Recording {
  const events: ServerMsg[] = [];
  const client = {
    readyState: 1,
    send: (data: string) => events.push(JSON.parse(data) as ServerMsg),
  };
  env.host.hub.add(client);
  env.host.hub.subscribe(client, env.sessionId);
  return {
    events,
    close: () => env.host.hub.remove(client),
  };
}

function snapshotsSince(recording: Recording, from: number): Session[] {
  return recording.events
    .slice(from)
    .filter((event): event is Extract<ServerMsg, { type: 'session_snapshot' }> => event.type === 'session_snapshot')
    .map((event) => event.session);
}

/** 这条消息开一轮时，message_start 里应带的 turn。 */
function turnEventOf(events: ServerMsg[], messageId: string): Extract<ServerMsg, { type: 'message_start' }> | undefined {
  return events.find(
    (event): event is Extract<ServerMsg, { type: 'message_start' }> =>
      event.type === 'message_start' && event.message.id === messageId,
  );
}

// ---------- CONV-26：四处给出的轮一致 ----------

test('[CONV-26] 同一线上四处给出的轮完全一致：摘要/工具结果/插队/注入不开轮，图片与只有引用的发言开轮；压缩后轮号从 1 起', { timeout: 90_000 }, async () => {
  const fake = await startFake((request, res) => {
    if (request.isTitle) return replyText(res, '标题');
    if (request.isCompact) return replyText(res, SUMMARY_TEXT);
    replyText(res, `回复：${request.lastUserText}`);
  });
  const env = await makeEnv(fake.baseUrl);
  try {
    // 先压缩一次：当前线以摘要开头，轮号要从 1 起。
    seed(env, threeTurns('c'));
    await env.host.send(env.sessionId, [text('/compact')]);
    const compacted = await fetchSession(env);
    const summary = compacted.messages[0]!;
    assert.equal(summary.summary, true, '夹具不对：压缩后当前线应以摘要开头');

    // 当前线里同时放入：纯工具结果、已送达并入当前轮的插队、待送达的插队、外部注入的系统提示、
    // 只有引用没有正文的发言（开第 1 轮）、只有图片的发言（开第 2 轮）。
    const quoted: Message = {
      id: 'q1',
      role: 'user',
      createdAt: stamp(),
      content: [],
      quotes: [{ text: '被引用的原文' }],
    };
    const imageOnly: Message = {
      id: 'im1',
      role: 'user',
      createdAt: stamp(),
      content: [{ type: 'image', mediaType: 'image/png', dataBase64: 'iVBORw0KGgo=' }],
    };
    seed(env, [
      summary,
      toolResultMessage('tr1', '工具的原始输出'),
      assistantMessage('a1', '工具结果之后的回答'),
      userMessage('steer1', '已送达并入当前轮的插队', { delivery: 'steered', inTurn: true }),
      userMessage('steer2', '待送达的插队', { delivery: 'pending-steer' }),
      userMessage('inj1', '<multi_agent_role>You are `/root`, the primary agent.'),
      quoted,
      assistantMessage('a2', '针对引用的回答'),
      imageOnly,
      assistantMessage('a3', '针对图片的回答'),
    ]);

    const expected = ['q1', 'im1'];
    const session = await fetchSession(env);

    // 1）大纲接口。
    const outline = await getJson(env, `/api/sessions/${env.sessionId}/turns`);
    assert.equal(outline.status, 200, outline.raw);
    const outlineTurns = (outline.body as SessionTurns).turns;
    assert.deepEqual(outlineTurns.map((mark) => mark.messageId), expected, '大纲接口给出的轮不对');
    assert.deepEqual(outlineTurns.map((mark) => mark.turn), [1, 2], '压缩后当前线的轮号应从 1 起连续');

    // 2）快照里的 turns。
    const snapshotTurns = requireTurns(session, '快照');
    assert.deepEqual(snapshotTurns.map((mark) => mark.messageId), expected, '快照里的轮与大纲不一致');
    assert.deepEqual(snapshotTurns.map((mark) => mark.turn), [1, 2]);

    // 3）会话图里该会话的非摘要节点。
    const graph = await getJson(env, `/api/sessions/${env.sessionId}/graph`);
    assert.equal(graph.status, 200, graph.raw);
    const tree = graph.body as SessionGraphTree;
    const own = tree.sessions.find((item) => item.sessionId === env.sessionId);
    assert.ok(own, '会话图里没有这个会话');
    assert.deepEqual(
      own!.turns.filter((turn) => turn.summary !== true).map((turn) => turn.id),
      expected,
      '会话图给出的轮与大纲不一致',
    );

    // 4）上下文统计里按轮的条目：它说的轮就是大纲里的轮（本身仍按 token 降序、最多 10 项）。
    const context = await getJson(env, `/api/sessions/${env.sessionId}/context`);
    assert.equal(context.status, 200, context.raw);
    const topTurns = (context.body as ContextBreakdown).topTurns ?? [];
    const turnNumberById = new Map(snapshotTurns.map((mark) => [mark.messageId, mark.turn]));
    assert.ok(topTurns.length > 0, '上下文统计没有按轮的条目');
    for (const item of topTurns) {
      assert.ok(turnNumberById.has(item.messageId), `上下文统计给出了大纲里不存在的轮：${item.messageId}`);
      assert.equal(
        item.turn,
        turnNumberById.get(item.messageId),
        `上下文统计的轮号与大纲不一致：${item.messageId}`,
      );
    }
    assert.deepEqual(
      topTurns.map((item) => item.messageId).sort(),
      [...expected].sort(),
      '上下文统计的轮集合与大纲不一致',
    );

    // 不开轮的那五条，在四处都不出现。
    const excluded = [summary.id, 'tr1', 'steer1', 'steer2', 'inj1'];
    const everywhere = [
      outlineTurns.map((mark) => mark.messageId),
      snapshotTurns.map((mark) => mark.messageId),
      own!.turns.filter((turn) => turn.summary !== true).map((turn) => turn.id),
      topTurns.map((item) => item.messageId),
    ];
    for (const id of excluded) {
      for (const list of everywhere) {
        assert.equal(list.includes(id), false, `${id} 不应开轮（它出现在 ${JSON.stringify(list)} 里）`);
      }
    }
  } finally {
    await fake.close();
    await dispose(env);
  }
});

// ---------- CONV-26：message_start ----------

test('[CONV-26] message_start：开一轮时带 turn（轮号 = 已有轮数 + 1、preview 是首行）；助手/工具结果/并入当前轮的插队不带；作为新一轮发出的插队带', { timeout: 90_000 }, async () => {
  const stepHeld = deferred();
  const stepGate = deferred();
  const endingHeld = deferred();
  const endingGate = deferred();
  const fake = await startFake(async (request, res) => {
    if (request.isTitle) return replyText(res, '标题');
    if (request.isCompact) return replyText(res, SUMMARY_TEXT);
    if (request.lastUserText.includes('第一轮的问题') && !request.hasToolResult) {
      beginStep(res, '我先读文件。');
      return finishWithRead(res);
    }
    // 慢步骤以一次工具调用结束：同一轮里还有下一次请求，插队消息并入当前轮（CONV-10）。
    if (request.lastUserText.includes('慢步骤带工具')) {
      beginStep(res, '正在处理。');
      stepHeld.resolve();
      await Promise.race([stepGate.promise, closed(res)]);
      if (res.destroyed || res.writableEnded) return;
      return finishWithRead(res, 'toolu_read_slow');
    }
    // 慢步骤之后本轮正好结束：插队消息作为新的一轮发出（CONV-14）。
    if (request.lastUserText.includes('慢步骤即结束')) {
      beginStep(res, '正在处理。');
      endingHeld.resolve();
      await Promise.race([endingGate.promise, closed(res)]);
      if (res.destroyed || res.writableEnded) return;
      return finishStep(res);
    }
    replyText(res, `回复：${request.lastUserText}`);
  });
  const env = await makeEnv(fake.baseUrl);
  const recording = record(env);
  try {
    // 第一轮：带一次工具调用（产生工具结果消息）。
    const mark1 = recording.events.length;
    await env.host.send(env.sessionId, [text('第一轮的问题')]);
    const session = await fetchSession(env);
    const firstUser = session.messages.find((message) => message.role === 'user' && textsOf(message).includes('第一轮的问题'));
    assert.ok(firstUser, '第一轮的用户消息不在历史里');
    const firstEvent = turnEventOf(recording.events.slice(mark1), firstUser!.id);
    assert.ok(firstEvent, '第一条用户消息的 message_start 没有下发');
    assert.deepEqual(
      { turn: firstEvent!.turn?.turn, messageId: firstEvent!.turn?.messageId, preview: firstEvent!.turn?.preview },
      { turn: 1, messageId: firstUser!.id, preview: '第一轮的问题' },
      '开一轮的 message_start 应带 turn（轮号 = 已有轮数 + 1，preview 是首行）',
    );

    // 第二轮：轮号加一。
    const mark2 = recording.events.length;
    await env.host.send(env.sessionId, [text('第二轮的问题')]);
    const afterSecond = await fetchSession(env);
    const secondUser = afterSecond.messages.find(
      (message) => message.role === 'user' && textsOf(message).includes('第二轮的问题'),
    );
    const secondEvent = turnEventOf(recording.events.slice(mark2), secondUser!.id);
    assert.ok(secondEvent, '第二条用户消息的 message_start 没有下发');
    assert.equal(secondEvent!.turn?.turn, 2, '第二条用户消息的轮号应为该线已有轮数 + 1');
    assert.equal(secondEvent!.turn?.messageId, secondUser!.id);

    // 第三轮：慢步骤以工具调用结束，运行中发的插队并入当前轮（CONV-10）：它的 message_start 不带 turn。
    const markMerged = recording.events.length;
    const third = env.host.send(env.sessionId, [text('慢步骤带工具')]);
    await stepHeld.promise;
    await env.host.send(env.sessionId, [text('并入当前轮的插队')]);
    stepGate.resolve();
    await third;

    const afterMerged = await fetchSession(env);
    const thirdUser = afterMerged.messages.find(
      (message) => message.role === 'user' && textsOf(message).includes('慢步骤带工具'),
    );
    assert.ok(thirdUser, '第三条用户消息不在历史里');
    const thirdEvent = turnEventOf(recording.events.slice(markMerged), thirdUser!.id);
    assert.ok(thirdEvent, '第三条用户消息的 message_start 没有下发');
    assert.equal(thirdEvent!.turn?.turn, 3, '第三条用户消息的轮号应为该线已有轮数 + 1');

    const merged = afterMerged.messages.find(
      (message) => message.role === 'user' && textsOf(message).includes('并入当前轮的插队'),
    );
    assert.ok(merged, '并入当前轮的插队消息没有进入历史');
    const mergedEvent = turnEventOf(recording.events.slice(markMerged), merged!.id);
    assert.ok(mergedEvent, '并入当前轮的插队消息的 message_start 没有下发');
    assert.equal(mergedEvent!.turn, undefined, '并入当前轮的插队消息的 message_start 不应带 turn');
    assert.equal(
      requireTurns(afterMerged, '并入当前轮').some((mark) => mark.messageId === merged!.id),
      false,
      '并入当前轮的插队消息不应出现在快照的 turns 里',
    );

    // 第四轮：慢步骤之后本轮正好结束，那条插队作为新的一轮发出（CONV-14）——开这一轮的消息带 turn。
    const markOpener = recording.events.length;
    const fourth = env.host.send(env.sessionId, [text('慢步骤即结束')]);
    await endingHeld.promise;
    await env.host.send(env.sessionId, [text('作为新一轮发出的插队')]);
    endingGate.resolve();
    await fourth;
    await until('插队作为新的一轮发出并结束', () => {
      const messages = env.host.getSession(env.sessionId)!.messages;
      const opener = messages.find(
        (message) => message.role === 'user' && textsOf(message).includes('作为新一轮发出的插队'),
      );
      return !!opener && opener.delivery !== 'pending-steer' && !env.host.isRunning(env.sessionId);
    });

    const finalSession = await fetchSession(env);
    const fourthUser = finalSession.messages.find(
      (message) => message.role === 'user' && textsOf(message).includes('慢步骤即结束'),
    );
    assert.ok(fourthUser, '第四条用户消息不在历史里');
    const fourthEvent = turnEventOf(recording.events.slice(markOpener), fourthUser!.id);
    assert.ok(fourthEvent, '第四条用户消息的 message_start 没有下发');
    assert.equal(fourthEvent!.turn?.turn, 4, '第四条用户消息的轮号应为该线已有轮数 + 1');

    const opener = finalSession.messages.find(
      (message) => message.role === 'user' && textsOf(message).includes('作为新一轮发出的插队'),
    );
    assert.ok(opener, '插队消息没有作为新的一轮发出');
    const openerEvent = turnEventOf(recording.events.slice(markOpener), opener!.id);
    assert.ok(openerEvent, '开这一轮的消息的 message_start 没有下发');
    const finalTurns = requireTurns(finalSession, '新一轮');
    assert.equal(openerEvent!.turn?.messageId, opener!.id, '开这一轮的消息的 messageId 应是它自己');
    assert.equal(openerEvent!.turn?.turn, finalTurns.length, '开这一轮的消息的轮号应为该线已有轮数 + 1');
    assert.equal(
      finalTurns[finalTurns.length - 1]!.messageId,
      opener!.id,
      '快照 turns 的最后一项应是这条消息',
    );
    assert.equal(
      openerEvent!.turn?.turn,
      finalTurns[finalTurns.length - 1]!.turn,
      '开这一轮的消息的轮号与快照不符',
    );

    // 助手消息与工具结果的 message_start 不带 turn。
    const assistantIds = finalSession.messages.filter((message) => message.role === 'assistant').map((message) => message.id);
    const toolResultIds = finalSession.messages
      .filter((message) => message.content.some((block) => block.type === 'tool_result'))
      .map((message) => message.id);
    assert.ok(assistantIds.length > 0, '历史里没有助手消息');
    assert.ok(toolResultIds.length > 0, '历史里没有工具结果消息');
    for (const id of [...assistantIds, ...toolResultIds, merged!.id]) {
      const event = turnEventOf(recording.events.slice(mark1), id);
      assert.ok(event, `消息 ${id} 的 message_start 没有下发`);
      assert.equal(event!.turn, undefined, `消息 ${id} 不该带 turn`);
    }
  } finally {
    stepGate.resolve();
    endingGate.resolve();
    recording.close();
    await fake.close();
    await dispose(env);
  }
});

test('[CONV-26] 历史被替换（压缩、撤销、回退）时下发的快照里 turns 与 lines 是替换后的', { timeout: 120_000 }, async () => {
  const fake = await startFake((request, res) => {
    if (request.isTitle) return replyText(res, '标题');
    if (request.isCompact) return replyText(res, SUMMARY_TEXT);
    replyText(res, `回复：${request.lastUserText}`);
  });
  const env = await makeEnv(fake.baseUrl);
  const recording = record(env);
  try {
    await env.host.send(env.sessionId, [text('第一条发言')]);
    await env.host.send(env.sessionId, [text('第二条发言')]);
    const before = await fetchSession(env);
    assert.deepEqual(
      requireTurns(before, '压缩前').map((turn) => turn.messageId),
      [before.messages.find((message) => textsOf(message).includes('第一条发言'))!.id,
       before.messages.find((message) => textsOf(message).includes('第二条发言'))!.id],
    );

    // 压缩。
    const mark = recording.events.length;
    await env.host.send(env.sessionId, [text('/compact')]);
    const compacted = await fetchSession(env);
    const compactSnapshot = snapshotsSince(recording, mark).at(-1);
    assert.ok(compactSnapshot, '压缩后没有下发快照');
    assert.equal(requireLines(compactSnapshot!, '压缩快照').length, 1, '压缩后的快照里 lines 不是替换后的');
    assert.deepEqual(
      requireTurns(compactSnapshot!, '压缩快照').map((turn) => turn.messageId),
      requireTurns(compacted, '压缩后').map((turn) => turn.messageId),
      '压缩后的快照里 turns 不是替换后的',
    );

    // 撤销。
    const markUndo = recording.events.length;
    const undo = await env.app.inject({
      method: 'POST',
      url: `/api/sessions/${env.sessionId}/compaction/${encodeURIComponent(compacted.messages[0]!.id)}/undo`,
      headers: { authorization: `Bearer ${env.host.config.token}` },
    });
    assert.equal(undo.statusCode, 200, undo.body);
    const undone = undo.json() as Session;
    const undoSnapshot = snapshotsSince(recording, markUndo).at(-1);
    assert.ok(undoSnapshot, '撤销后没有下发快照');
    assert.equal(requireLines(undoSnapshot!, '撤销快照').length, 0, '撤销后的快照里 lines 不是替换后的');
    assert.deepEqual(
      requireTurns(undoSnapshot!, '撤销快照').map((turn) => turn.messageId),
      requireTurns(undone, '撤销后').map((turn) => turn.messageId),
      '撤销后的快照里 turns 不是替换后的',
    );

    // 回退：把第二条发言之后的对话去掉。
    const secondTurnId = requireTurns(undone, '撤销后')[1]!.messageId;
    const markRewind = recording.events.length;
    const rewound = env.host.rewind(env.sessionId, {
      checkpointId: '',
      restoreFiles: false,
      restoreConversation: true,
      messageId: secondTurnId,
    });
    assert.ok(rewound, '回退失败');
    const rewindSnapshot = snapshotsSince(recording, markRewind).at(-1);
    assert.ok(rewindSnapshot, '回退后没有下发快照');
    assert.deepEqual(
      requireTurns(rewindSnapshot!, '回退快照').map((turn) => turn.messageId),
      [requireTurns(undone, '回退前')[0]!.messageId],
      '回退后的快照里 turns 不是替换后的',
    );
    assert.equal(requireLines(rewindSnapshot!, '回退快照').length, 0, '回退后的快照里 lines 不对');
  } finally {
    recording.close();
    await fake.close();
    await dispose(env);
  }
});
