// 运行中发送验收测试（product/features/send-while-running.md，CONV-8…CONV-19）。
// 只通过公开入口断言：Host.send（带 mode）/ Host.pendingOf / Host.removePending / Host.sendPendingNow /
// Host.interrupt / SessionStore + 重建 Host / Session.turns（快照里的轮次大纲）。
// 上游一律是本地回环 HTTP 假上游（随机端口）：第一次请求写到一半停住不动，
// 测试就在「模型正在输出这一步」期间通过公开入口发送消息，再放行并收到后续请求。
//
// 待实现者提供（现在都不存在；标「对照」的断言现在就该通过，其余按编号失败）：
// - Host.send(sessionId, content, route?, quotes?, options?: { mode?: 'steer' | 'queue' })
//     · 会话空闲：行为不变，立即开始一轮（mode 缺省与 'steer' 都一样）。
//     · 会话运行中：mode 缺省 = 'steer'（界面 Enter）；'queue' = 排队（界面 Ctrl+Enter）。
//   协议侧：ClientMsg 的 send 增加 mode?: 'steer' | 'queue'（缺省 = 上述语义）。
// - Host.pendingOf(sessionId): { steer: PendingSend[]; queued: PendingSend[] }
//   PendingSend = { id: string; content: ContentBlock[]; quotes?: ConversationQuote[]; createdAt: number }。
//   插队条目的 id 与它作为待送达消息出现在 rec.messages 里的消息 id 相同。
// - Host.removePending(sessionId, pendingId): Promise<PendingSend | undefined>
//   取消一条待送达消息（取消并编辑 / 编辑 / 删除共用）：从对话与后续请求里移除，返回内容供回填。
// - Host.sendPendingNow(sessionId, pendingId): Promise<void>
//   立即插队 / 立即发送：中断当前这一步（模型输出或工具执行，已产生内容保留），随即送达该条
//   （插队时连同其它待送达插队一起、按发送顺序），模型在同一轮里继续（排队条目则作为新的一轮发出）。
// - Message.delivery?: 'pending-steer' | 'steered'
//   待送达的插队消息以普通用户消息出现在 rec.messages 末尾（对话末尾的气泡），delivery='pending-steer'；
//   送达后改成 'steered'。这两种取值都不开轮（CONV-11：不算新的一轮）。
//   Session（WS session_snapshot 与 GET /api/sessions/:id）增加
//   pending?: { steer: PendingSend[]; queued: PendingSend[] }（CONV-19：刷新后仍在）。
// - 会话运行中收到的排队消息在真正发出前不进 rec.messages（只出现在队列里）。
// - interrupt() 不再清空排队；中断后先发待送达插队、再发排队（CONV-18）。
//
// 回退 / 重试按轮：这两个入口（Host.rewind / retry）把插队消息算在所在轮里；它们依赖界面上的轮次
// 定义（isUserTurnMessage 对插队消息为 false 即自动满足），这里用快照里的 Session.turns 覆盖，
// 不重复验证入口本身。
import { DEFAULT_CONTEXT_SETTINGS, MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ContentBlock, ConversationQuote, Message } from '@tandem/protocol';
import { isUserTurnMessage } from '../src/conversation/index.js';
import { Host as HostClass } from '../src/host.js';
import { composeQuotedUserText } from '../src/host/quotes.js';

const IMAGE_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

type SendMode = 'steer' | 'queue';

interface PendingSend {
  id: string;
  content: ContentBlock[];
  quotes?: ConversationQuote[];
  createdAt: number;
}

// ---------- 缺陷提示用的入口包装：入口不存在时给出可读的失败原因 ----------

function send(
  host: HostClass,
  sessionId: string,
  content: ContentBlock[],
  options?: { mode?: SendMode },
  quotes?: ConversationQuote[],
): Promise<void> {
  return (host as any).send(sessionId, content, undefined, quotes, options);
}

function pendingOf(host: HostClass, sessionId: string): { steer: PendingSend[]; queued: PendingSend[] } {
  const fn = (host as any).pendingOf;
  assert.equal(typeof fn, 'function', '待实现：Host.pendingOf(sessionId) → { steer, queued }');
  const out = fn.call(host, sessionId);
  assert.ok(out && Array.isArray(out.steer) && Array.isArray(out.queued), 'pendingOf 应返回 { steer: [], queued: [] }');
  return out;
}

async function removePending(
  host: HostClass,
  sessionId: string,
  pendingId: string,
): Promise<PendingSend | undefined> {
  const fn = (host as any).removePending;
  assert.equal(
    typeof fn,
    'function',
    '待实现：Host.removePending(sessionId, pendingId) → Promise<PendingSend | undefined>',
  );
  return fn.call(host, sessionId, pendingId);
}

async function sendPendingNow(host: HostClass, sessionId: string, pendingId: string): Promise<void> {
  const fn = (host as any).sendPendingNow;
  assert.equal(typeof fn, 'function', '待实现：Host.sendPendingNow(sessionId, pendingId) → Promise<void>');
  return fn.call(host, sessionId, pendingId);
}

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

async function until(label: string, check: () => boolean | Promise<boolean>, timeout = 10_000): Promise<void> {
  const started = Date.now();
  for (;;) {
    if (await check()) return;
    if (Date.now() - started > timeout) throw new Error(`等待超时：${label}`);
    await sleep(25);
  }
}

function text(value: string): ContentBlock {
  return { type: 'text', text: value };
}

function textsOf(message: Message | undefined): string {
  return (message?.content ?? [])
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
}

function messagesOf(host: HostClass, sessionId: string): Message[] {
  const rec = host.store.get(sessionId);
  assert.ok(rec, '会话不存在');
  return rec!.messages;
}

function findUserMessage(messages: Message[], needle: string): Message | undefined {
  return messages.find((message) => message.role === 'user' && textsOf(message).includes(needle));
}

/** 服务端给出的轮：轮开头消息 id（按轮号）。CONV-26：轮只由服务端判定。 */
function turnIds(host: HostClass, sessionId: string): string[] {
  const rec = host.getSession(sessionId);
  assert.ok(rec, '会话不存在');
  const session = host.toSession(rec!);
  assert.ok(Array.isArray(session.turns), '待实现：Session.turns —— 快照应带当前线的轮次大纲');
  return session.turns.map((mark) => mark.messageId);
}

/** 这条消息所在的轮号（不是轮开头时是它前面最近的轮；第一轮之前没有轮）。 */
function turnNumberOf(host: HostClass, sessionId: string, messageId: string): number | undefined {
  const rec = host.getSession(sessionId);
  assert.ok(rec, '会话不存在');
  const session = host.toSession(rec!);
  assert.ok(Array.isArray(session.turns), '待实现：Session.turns —— 快照应带当前线的轮次大纲');
  const indexOf = (id: string): number => rec!.messages.findIndex((message) => message.id === id);
  const at = indexOf(messageId);
  if (at < 0) return undefined;
  let found: number | undefined;
  for (const mark of session.turns) {
    const startAt = indexOf(mark.messageId);
    if (startAt >= 0 && startAt <= at) found = mark.turn;
  }
  return found;
}

function stepTexts(body: any): string[] {
  return (body?.messages ?? [])
    .filter((message: any) => message?.role === 'user')
    .map((message: any) =>
      (Array.isArray(message.content) ? message.content : [])
        .filter((block: any) => block?.type === 'text')
        .map((block: any) => block.text ?? '')
        .join('\n'),
    )
    .filter((value: string) => value.trim().length > 0);
}

// ---------- 假上游 ----------

interface FakeRequest {
  body: any;
  system: string;
  isTitle: boolean;
  /** 最后一条带文字的用户消息（历史里较早的触发文本不参与判断）。 */
  lastUserText: string;
  hasToolResult: boolean;
}

type FakeHandler = (request: FakeRequest, res: http.ServerResponse, attempt: number) => void | Promise<void>;

interface FakeUpstream {
  baseUrl: string;
  requests: FakeRequest[];
  /** 去掉自动标题等旁路请求后的模型请求。 */
  steps: () => FakeRequest[];
  close: () => Promise<void>;
}

function asFakeRequest(body: any): FakeRequest {
  const system =
    typeof body?.system === 'string'
      ? body.system
      : (Array.isArray(body?.system) ? body.system : [])
          .map((block: any) => block?.text ?? '')
          .join('\n');
  const messageText = (message: any): string =>
    (Array.isArray(message?.content) ? message.content : [])
      .filter((block: any) => block?.type === 'text')
      .map((block: any) => block.text ?? '')
      .join('\n');
  const users = (body?.messages ?? []).filter((message: any) => {
    if (message?.role !== 'user') return false;
    if (!Array.isArray(message.content)) return !!String(message.content ?? '').trim();
    return message.content.some((block: any) => block?.type === 'text' && !!block.text?.trim());
  });
  const last = users[users.length - 1];
  const hasToolResult = (body?.messages ?? []).some(
    (message: any) =>
      Array.isArray(message?.content) && message.content.some((block: any) => block?.type === 'tool_result'),
  );
  return {
    body,
    system,
    isTitle: system.includes('标题生成器'),
    lastUserText: last ? messageText(last) : '',
    hasToolResult,
  };
}

async function startFake(handler: FakeHandler): Promise<FakeUpstream> {
  const requests: FakeRequest[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      let body: any = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = {};
      }
      const request = asFakeRequest(body);
      requests.push(request);
      Promise.resolve()
        .then(() => handler(request, res, requests.length))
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
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  return true;
}

function sseEvent(res: http.ServerResponse, type: string, data: Record<string, unknown>): void {
  if (res.destroyed || res.writableEnded) return;
  res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
}

/** 这一步的开头：一段文字已经产生（用来断言「已产生的内容保留」）。 */
function beginTextStep(res: http.ServerResponse, value: string): void {
  if (!sseHead(res)) return;
  sseEvent(res, 'message_start', { message: { usage: { input_tokens: 5, output_tokens: 0 } } });
  sseEvent(res, 'content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  sseEvent(res, 'content_block_delta', { index: 0, delta: { type: 'text_delta', text: value } });
  sseEvent(res, 'content_block_stop', { index: 0 });
}

/** 在已开始的这一步后面追加一个工具调用并结束响应。 */
function finishWithTool(
  res: http.ServerResponse,
  tool: { id: string; name: string; input: Record<string, unknown> },
): void {
  if (res.destroyed || res.writableEnded) return;
  sseEvent(res, 'content_block_start', { index: 1, content_block: { type: 'tool_use', id: tool.id, name: tool.name, input: {} } });
  sseEvent(res, 'content_block_delta', {
    index: 1,
    delta: { type: 'input_json_delta', partial_json: JSON.stringify(tool.input) },
  });
  sseEvent(res, 'content_block_stop', { index: 1 });
  sseEvent(res, 'message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 8 } });
  sseEvent(res, 'message_stop', {});
  res.end();
}

/** 在已开始的这一步后面结束响应（最终回答，不再调用工具）。 */
function finishText(res: http.ServerResponse): void {
  if (res.destroyed || res.writableEnded) return;
  sseEvent(res, 'message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 8 } });
  sseEvent(res, 'message_stop', {});
  res.end();
}

/** 一次性完整文本回复。 */
function replyText(res: http.ServerResponse, value: string): void {
  if (res.destroyed || res.writableEnded) return;
  beginTextStep(res, value);
  finishText(res);
}

/** 客户端中断（abort）时 res 会关闭；用它让停住不动的请求提前结束。 */
function closed(res: http.ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    if (res.destroyed || res.writableEnded) return resolve();
    res.once('close', () => resolve());
  });
}

// ---------- Host 夹具 ----------

interface Env {
  host: HostClass;
  sessionId: string;
  home: string;
  cwd: string;
}

async function makeEnv(baseUrl: string): Promise<Env> {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-swr-'));
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'tandem-swr-cwd-'));
  // Read 工具读这个文件：用于确认「这一步的工具照常执行」。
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
          models: [{ model: 'claude-swr', input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 200_000 }],
        },
      ],
    }),
  );
  const host = new HostClass(undefined, home, { remote: true });
  const profile = host.profiles.create({
    name: '运行中发送账号',
    kind: 'anthropic',
    baseUrl,
    apiKey: 'sk-swr',
    models: ['claude-swr'],
    defaultModel: 'claude-swr',
  });
  const session = await host.createSession({
    cwd,
    profileId: profile.id,
    model: 'claude-swr',
    // 关闭分工规划：避免多出提示行与路由请求，断言只针对本次会话消息。
    delegation: 'none',
    title: '运行中发送',
  });
  return { host, sessionId: session.id, home, cwd };
}

async function dispose(env: Env): Promise<void> {
  env.host.interrupt(env.sessionId);
  await env.host.shutdown().catch(() => {});
  rmSync(env.home, { recursive: true, force: true });
  rmSync(env.cwd, { recursive: true, force: true });
}

/** 等这一步已经产生的文字进到历史里（假上游写完到客户端解析之间有一小段延迟）。 */
async function waitForAssistantText(env: Env, needle: string): Promise<void> {
  await until(
    `这一步已经开始输出「${needle}」`,
    () =>
      messagesOf(env.host, env.sessionId).some(
        (message) => message.role === 'assistant' && textsOf(message).includes(needle),
      ),
  );
}

/** 第一次请求停住、放行后追加一个 Read 工具调用；后续请求按 lastUserText 给出回复。 */
function heldStepHandler(options: {
  trigger: string;
  held: { resolve: () => void };
  gate: Promise<void>;
  continuation: (request: FakeRequest) => string;
}): FakeHandler {
  return async (request, res) => {
    if (request.isTitle) return replyText(res, '标题');
    if (!request.hasToolResult && request.lastUserText.includes(options.trigger)) {
      beginTextStep(res, '第一步：先读文件。');
      options.held.resolve();
      await Promise.race([options.gate, closed(res)]);
      if (res.destroyed || res.writableEnded) return;
      finishWithTool(res, { id: 'toolu_read', name: 'Read', input: { file_path: 'note.txt' } });
      return;
    }
    replyText(res, options.continuation(request));
  };
}

// ---------- CONV-8 ----------

test(
  '[CONV-8] 运行中 Enter 发插队、Ctrl+Enter 发排队；空闲时 Enter 照常发送',
  { timeout: 30_000 },
  async () => {
    const gate = deferred();
    const held = deferred();
    const fake = await startFake(
      heldStepHandler({
        trigger: '开始慢步骤',
        held,
        gate: gate.promise,
        continuation: (request) => `继续：${request.lastUserText}`,
      }),
    );
    const env = await makeEnv(fake.baseUrl);
    try {
      // 对照（现状就该通过）：空闲时 mode 缺省立即开始一轮。
      await send(env.host, env.sessionId, [text('空闲发送')]);
      assert.equal(fake.steps().length, 1, '空闲发送没有发到模型');
      assert.equal(fake.steps()[0]?.lastUserText, '空闲发送');
      assert.ok(
        messagesOf(env.host, env.sessionId).some(
          (message) => message.role === 'assistant' && textsOf(message).includes('继续：空闲发送'),
        ),
        '空闲发送没有拿到回复',
      );

      // 运行中：这条消息会停在这一步（模型输出已产生、响应还未结束）。
      const run = send(env.host, env.sessionId, [text('开始慢步骤')]);
      await held.promise;
      await waitForAssistantText(env, '第一步：先读文件。');
      assert.equal(env.host.isRunning(env.sessionId), true, '假上游没有让会话进入运行中');

      // mode 缺省（界面 Enter）= 插队。
      await send(env.host, env.sessionId, [text('插队一')]);
      let pending = pendingOf(env.host, env.sessionId);
      assert.equal(pending.steer.length, 1, '运行中 Enter 的消息没有进入插队列表');
      assert.equal(pending.queued.length, 0, '运行中 Enter 的消息被当成了排队消息');
      assert.ok(
        textsOf(messagesOf(env.host, env.sessionId).at(-1)).includes('插队一'),
        '插队消息没有立刻出现在对话末尾（气泡）',
      );

      // mode='queue'（界面 Ctrl+Enter）= 排队。
      await send(env.host, env.sessionId, [text('排队一')], { mode: 'queue' });
      pending = pendingOf(env.host, env.sessionId);
      assert.equal(pending.queued.length, 1, '运行中 Ctrl+Enter 的消息没有进入排队列表');
      assert.equal(pending.steer.length, 1);
      assert.equal(
        messagesOf(env.host, env.sessionId).some((message) => textsOf(message).includes('排队一')),
        false,
        '排队消息在发出前就进入了对话（应只在队列里）',
      );

      gate.resolve();
      await run;
      await until('队列清空', () => {
        const now = pendingOf(env.host, env.sessionId);
        return now.steer.length === 0 && now.queued.length === 0;
      });
    } finally {
      gate.resolve();
      await fake.close();
      await dispose(env);
    }
  },
);

// ---------- CONV-9 ----------

test(
  '[CONV-9] 插队消息不打断模型当前这一步：输出继续、工具照常执行',
  { timeout: 30_000 },
  async () => {
    const gate = deferred();
    const held = deferred();
    const fake = await startFake(
      heldStepHandler({
        trigger: '开始慢步骤',
        held,
        gate: gate.promise,
        continuation: (request) => `调整后继续：${request.lastUserText}`,
      }),
    );
    const env = await makeEnv(fake.baseUrl);
    try {
      const run = send(env.host, env.sessionId, [text('开始慢步骤')]);
      await held.promise;
      await waitForAssistantText(env, '第一步：先读文件。');
      await send(env.host, env.sessionId, [text('别碰那个文件')]);

      // 插队不打断这一步：会话仍在运行，已经产生的输出还在。
      assert.equal(env.host.isRunning(env.sessionId), true, '发送插队消息打断了当前这一步');
      assert.ok(
        messagesOf(env.host, env.sessionId).some(
          (message) => message.role === 'assistant' && textsOf(message).includes('第一步：先读文件。'),
        ),
        '发送插队消息后已经产生的模型输出丢失了',
      );
      // 待送达的插队消息标记（界面据此显示气泡下的操作）。
      const pendingSteer = messagesOf(env.host, env.sessionId).at(-1);
      assert.equal(
        (pendingSteer as any)?.delivery,
        'pending-steer',
        '待送达的插队消息没有标记 delivery="pending-steer"',
      );

      gate.resolve();
      await run;
      await until('插队送达', () => pendingOf(env.host, env.sessionId).steer.length === 0);

      // 这一步继续走完：工具确实执行了（读到文件内容），而不是被插队打断。
      const toolResult = messagesOf(env.host, env.sessionId)
        .flatMap((message) => message.content)
        .find((block): block is Extract<ContentBlock, { type: 'tool_result' }> => block.type === 'tool_result');
      assert.ok(toolResult, '这一步的工具没有执行（缺少 tool_result）');
      assert.ok(toolResult!.content.includes('这一步读取到的文件内容'), `工具结果不对：${toolResult!.content}`);

      // 模型的下一次请求里既有这次的调整，也收到了插队消息。
      const second = fake.steps()[1];
      assert.ok(second, '这一步结束后没有发起下一次模型请求');
      assert.ok(second!.lastUserText.includes('别碰那个文件'), '下一次模型请求没有包含插队消息');
    } finally {
      gate.resolve();
      await fake.close();
      await dispose(env);
    }
  },
);

// ---------- CONV-10 ----------

test(
  '[CONV-10] 这一步结束后按顺序送达：工具结果之后紧跟插队消息，引用与图片随消息送达',
  { timeout: 30_000 },
  async () => {
    const gate = deferred();
    const held = deferred();
    const fake = await startFake(
      heldStepHandler({
        trigger: '开始慢步骤',
        held,
        gate: gate.promise,
        continuation: () => '已按插队调整。',
      }),
    );
    const env = await makeEnv(fake.baseUrl);
    try {
      const quotes: ConversationQuote[] = [{ text: '被引用的原文', reply: '当时我的回复' }];
      const run = send(env.host, env.sessionId, [text('开始慢步骤')]);
      await held.promise;
      await waitForAssistantText(env, '第一步：先读文件。');
      await send(
        env.host,
        env.sessionId,
        [text('插队第一条'), { type: 'image', mediaType: 'image/png', dataBase64: IMAGE_BASE64 }],
        undefined,
        quotes,
      );
      await send(env.host, env.sessionId, [text('插队第二条')]);
      gate.resolve();
      await run;

      const steps = fake.steps();
      assert.equal(steps.length, 2, `这一步结束后应当只有一个后续请求（实际 ${steps.length} 个）`);
      const second = steps[1]!;

      // 工具结果之后紧跟两条插队消息，顺序与发送顺序一致。
      const toolMessages = (second.body.messages ?? []).filter(
        (message: any) =>
          message?.role === 'user' &&
          Array.isArray(message.content) &&
          message.content.some((block: any) => block?.type === 'tool_result'),
      );
      assert.equal(toolMessages.length, 1, '第二次请求里找不到带工具结果的用户消息');
      const content = toolMessages[0].content as any[];
      assert.equal(content[0]?.type, 'tool_result', '第一次请求的工具结果没有排在最前面');
      const afterTool = content.slice(1);
      assert.deepEqual(
        afterTool.map((block) => block.type),
        ['text', 'image', 'text'],
        `工具结果之后应紧跟两条插队消息（文字、图片、文字）：${JSON.stringify(afterTool.map((block) => block.type))}`,
      );
      assert.equal(
        afterTool[0]?.text,
        composeQuotedUserText(quotes, '插队第一条'),
        '第一条插队消息的引用条目没有随消息送达',
      );
      assert.equal(afterTool[1]?.source?.data, IMAGE_BASE64, '插队消息的图片没有随消息送达');
      assert.equal(afterTool[2]?.text, '插队第二条', '插队消息的发送顺序不对');

      // 送达后：标记改成 steered，待送达列表清空。
      const delivered = messagesOf(env.host, env.sessionId).filter((message) =>
        textsOf(message).includes('插队第一条'),
      );
      assert.equal(delivered.length, 1, '插队消息在历史里出现了多份');
      assert.equal((delivered[0] as any).delivery, 'steered', '送达后没有标记 delivery="steered"');
      assert.equal(pendingOf(env.host, env.sessionId).steer.length, 0);
    } finally {
      gate.resolve();
      await fake.close();
      await dispose(env);
    }
  },
);

// ---------- CONV-11 ----------

test(
  '[CONV-11] 插队消息属于所在的那一轮，不单独成为一轮',
  { timeout: 30_000 },
  async () => {
    const gate = deferred();
    const held = deferred();
    const fake = await startFake(
      heldStepHandler({
        trigger: '开始慢步骤',
        held,
        gate: gate.promise,
        continuation: () => '按插队调整后完成。',
      }),
    );
    const env = await makeEnv(fake.baseUrl);
    try {
      const run = send(env.host, env.sessionId, [text('开始慢步骤')]);
      await held.promise;
      await waitForAssistantText(env, '第一步：先读文件。');
      await send(env.host, env.sessionId, [text('插队不单独成轮')]);
      gate.resolve();
      await run;
      await until('插队送达', () => pendingOf(env.host, env.sessionId).steer.length === 0);

      const messages = messagesOf(env.host, env.sessionId);
      const turnStartIds = turnIds(env.host, env.sessionId);
      const steer = findUserMessage(messages, '插队不单独成轮');
      assert.ok(steer, '插队消息没有进入历史');
      assert.equal(turnStartIds.includes(steer!.id), false, '服务端把插队消息算成了新一轮的开始');
      assert.equal(
        isUserTurnMessage(steer as any),
        false,
        '客户端轮次判定（isUserTurnMessage）把插队消息算成了新的一轮',
      );
      const starts = messages.filter((message) => turnStartIds.includes(message.id));
      assert.equal(starts.length, 1, `本轮不应因插队多出轮次（轮起点：${starts.map((m) => textsOf(m)).join(' / ')}）`);
      assert.equal(
        turnNumberOf(env.host, env.sessionId, messages[messages.length - 1]!.id),
        1,
        '插队消息与后续回复不属于同一轮',
      );
    } finally {
      gate.resolve();
      await fake.close();
      await dispose(env);
    }
  },
);

// ---------- CONV-12 ----------

test(
  '[CONV-12] 取消并编辑：待送达的插队消息从对话与后续请求中消失，返回文字/图片/引用',
  { timeout: 30_000 },
  async () => {
    const gate = deferred();
    const held = deferred();
    const fake = await startFake(
      heldStepHandler({
        trigger: '开始慢步骤',
        held,
        gate: gate.promise,
        continuation: () => '继续完成。',
      }),
    );
    const env = await makeEnv(fake.baseUrl);
    try {
      const quotes: ConversationQuote[] = [{ text: '这段要引用', reply: '引用的回复' }];
      const content: ContentBlock[] = [
        text('会被收回的文字'),
        { type: 'image', mediaType: 'image/png', dataBase64: IMAGE_BASE64 },
      ];
      const run = send(env.host, env.sessionId, [text('开始慢步骤')]);
      await held.promise;
      await waitForAssistantText(env, '第一步：先读文件。');
      await send(env.host, env.sessionId, content, undefined, quotes);
      const pending = pendingOf(env.host, env.sessionId).steer;
      assert.equal(pending.length, 1, '取消前没有待送达的插队消息');

      const removed = await removePending(env.host, env.sessionId, pending[0]!.id);
      assert.ok(removed, '取消并编辑没有返回被取消的条目（界面拿不到文字回填）');
      assert.deepEqual(removed!.content, content, '返回的内容与发送时不一致');
      assert.deepEqual(removed!.quotes, quotes, '返回的引用条目与发送时不一致');
      assert.equal(pendingOf(env.host, env.sessionId).steer.length, 0, '取消后待送达列表里仍有它');
      assert.equal(
        findUserMessage(messagesOf(env.host, env.sessionId), '会被收回的文字'),
        undefined,
        '取消后插队消息仍留在对话里',
      );

      gate.resolve();
      await run;
      const steps = fake.steps();
      assert.equal(steps.length, 2, `取消后不应多出请求（实际 ${steps.length} 个）`);
      assert.equal(
        JSON.stringify(steps[1]!.body).includes('会被收回的文字'),
        false,
        '被取消的插队消息仍出现在后续模型请求里',
      );
    } finally {
      gate.resolve();
      await fake.close();
      await dispose(env);
    }
  },
);

// ---------- CONV-13 ----------

test(
  '[CONV-13] 立即插队：中断当前这一步、已产生内容保留、随即送达并在同一轮继续',
  { timeout: 30_000 },
  async () => {
    const gate = deferred();
    const held = deferred();
    const fake = await startFake(
      heldStepHandler({
        trigger: '开始慢步骤',
        held,
        // 这一步永远不会被放行：要么被「立即插队」中断，要么测试失败。
        gate: new Promise<void>(() => {}),
        continuation: (request) => `立即插队后继续：${request.lastUserText}`,
      }),
    );
    const env = await makeEnv(fake.baseUrl);
    try {
      const run = send(env.host, env.sessionId, [text('开始慢步骤')]);
      await held.promise;
      await waitForAssistantText(env, '第一步：先读文件。');
      await send(env.host, env.sessionId, [text('立即插队这条')]);
      const pending = pendingOf(env.host, env.sessionId).steer;
      assert.equal(pending.length, 1, '立即插队前没有待送达的插队消息');

      await sendPendingNow(env.host, env.sessionId, pending[0]!.id);
      await run;

      const messages = messagesOf(env.host, env.sessionId);
      // 已产生的内容保留。
      assert.ok(
        messages.some((message) => message.role === 'assistant' && textsOf(message).includes('第一步：先读文件。')),
        '中断当前这一步后，已产生的模型输出丢失了',
      );
      // 随即送达，同一轮继续。
      const steer = findUserMessage(messages, '立即插队这条');
      assert.ok(steer, '立即插队的消息没有送达');
      assert.equal((steer as any).delivery, 'steered');
      const nextRequest = fake.steps().find((step) => step.lastUserText.includes('立即插队这条'));
      assert.ok(nextRequest, '立即插队后模型没有继续（缺少下一次请求）');
      assert.ok(
        messages.some((message) => message.role === 'assistant' && textsOf(message).includes('立即插队后继续')),
        '立即插队后模型没有在同一轮里继续输出',
      );
      const liveTurnIds = turnIds(env.host, env.sessionId);
      const starts = messages.filter((message) => liveTurnIds.includes(message.id));
      assert.equal(starts.length, 1, '立即插队把同一轮拆成了多轮');
    } finally {
      gate.resolve();
      await fake.close();
      await dispose(env);
    }
  },
);

// ---------- CONV-14 ----------

test(
  '[CONV-14] 这一步之后本轮正好结束：插队消息作为新一轮发出，先于排队消息',
  { timeout: 30_000 },
  async () => {
    const gate = deferred();
    const held = deferred();
    const fake = await startFake(async (request, res) => {
      if (request.isTitle) return replyText(res, '标题');
      if (request.lastUserText.includes('本步就是最后一步')) {
        beginTextStep(res, '这是本轮的最终回答。');
        held.resolve();
        await Promise.race([gate.promise, closed(res)]);
        if (res.destroyed || res.writableEnded) return;
        finishText(res);
        return;
      }
      replyText(res, `新一轮：${request.lastUserText}`);
    });
    const env = await makeEnv(fake.baseUrl);
    try {
      const run = send(env.host, env.sessionId, [text('本步就是最后一步')]);
      await held.promise;
      await waitForAssistantText(env, '这是本轮的最终回答。');
      await send(env.host, env.sessionId, [text('先插队')]);
      await send(env.host, env.sessionId, [text('后排队')], { mode: 'queue' });
      gate.resolve();
      await run;
      await until(
        '插队与排队各自发出',
        () => fake.steps().length >= 3,
      );

      const steps = fake.steps();
      assert.equal(steps.length, 3, `应依次发出插队与排队（实际 ${steps.length} 个请求）`);
      assert.equal(steps[1]?.lastUserText, '先插队', '本轮结束后先发出的不是插队消息');
      assert.equal(steps[2]?.lastUserText, '后排队', '排队消息没有在插队之后发出');

      const messages = messagesOf(env.host, env.sessionId);
      const starts = turnIds(env.host, env.sessionId).map((id) =>
        textsOf(messages.find((message) => message.id === id)),
      );
      assert.deepEqual(starts, ['本步就是最后一步', '先插队', '后排队'], `轮次顺序不对：${starts.join(' / ')}`);
      const steer = findUserMessage(messages, '先插队');
      assert.equal((steer as any).delivery, 'steered', '新一轮发出的插队消息没有标记 steered');
    } finally {
      gate.resolve();
      await fake.close();
      await dispose(env);
    }
  },
);

// ---------- CONV-15 ----------

test(
  '[CONV-15] 排队消息：取出编辑、删除、立即发送（中断当前一轮、这一条作为新的一轮）',
  { timeout: 30_000 },
  async () => {
    const gate = deferred();
    const held = deferred();
    const fake = await startFake(
      heldStepHandler({
        trigger: '开始慢步骤',
        held,
        gate: gate.promise,
        continuation: (request) => `收到：${request.lastUserText}`,
      }),
    );
    const env = await makeEnv(fake.baseUrl);
    try {
      const run = send(env.host, env.sessionId, [text('开始慢步骤')]);
      await held.promise;
      await waitForAssistantText(env, '第一步：先读文件。');
      await send(env.host, env.sessionId, [text('排队甲')], { mode: 'queue' });
      await send(env.host, env.sessionId, [text('排队乙')], { mode: 'queue' });
      let queued = pendingOf(env.host, env.sessionId).queued;
      assert.deepEqual(queued.map((item) => textsOf({ content: item.content } as Message)), ['排队甲', '排队乙']);

      // 编辑 / 删除：取出条目，返回内容供回填；它不再留在队列与历史里。
      const removed = await removePending(env.host, env.sessionId, queued[1]!.id);
      assert.ok(removed, '取出排队消息没有返回条目');
      assert.equal(textsOf({ content: removed!.content } as Message), '排队乙');
      queued = pendingOf(env.host, env.sessionId).queued;
      assert.deepEqual(queued.map((item) => textsOf({ content: item.content } as Message)), ['排队甲'], '删除后队列里还有它');

      // 立即发送：中断当前一轮，这一条作为新的一轮立刻发出。
      await sendPendingNow(env.host, env.sessionId, queued[0]!.id);
      await run;
      await until('立即发送的那条发出', () =>
        fake.steps().some((step) => step.lastUserText === '排队甲') &&
        pendingOf(env.host, env.sessionId).queued.length === 0,
      );
      const messages = messagesOf(env.host, env.sessionId);
      const starts = turnIds(env.host, env.sessionId).map((id) =>
        textsOf(messages.find((message) => message.id === id)),
      );
      assert.deepEqual(starts, ['开始慢步骤', '排队甲'], `立即发送没有成为新的一轮：${starts.join(' / ')}`);
      assert.equal(pendingOf(env.host, env.sessionId).queued.length, 0, '立即发送后队列没有清空');
    } finally {
      gate.resolve();
      await fake.close();
      await dispose(env);
    }
  },
);

// ---------- CONV-16 ----------

test(
  '[CONV-16] 每一轮结束后排队消息依次发出，每条是独立的一轮（对照：现有排队行为）',
  { timeout: 40_000 },
  async () => {
    const gate = deferred();
    const held = deferred();
    const fake = await startFake(
      heldStepHandler({
        trigger: '开始慢步骤',
        held,
        gate: gate.promise,
        continuation: (request) => `收到：${request.lastUserText}`,
      }),
    );
    const env = await makeEnv(fake.baseUrl);
    try {
      const run = send(env.host, env.sessionId, [text('开始慢步骤')]);
      await held.promise;
      await waitForAssistantText(env, '第一步：先读文件。');
      await send(env.host, env.sessionId, [text('排队一')], { mode: 'queue' });
      await send(env.host, env.sessionId, [text('排队二')], { mode: 'queue' });
      gate.resolve();
      await run;
      await until(
        '两条排队消息都完成',
        () =>
          fake.steps().length >= 4 &&
          messagesOf(env.host, env.sessionId).filter(
            (message) => message.role === 'assistant' && textsOf(message).includes('收到：排队'),
          ).length >= 2,
        20_000,
      );

      const steps = fake.steps();
      // 顺序固定：先本轮的工具循环，再排队一，最后排队二。
      const triggerSteps = steps.filter((step) => step.lastUserText.includes('开始慢步骤'));
      assert.equal(triggerSteps.length, 2, '本轮应当只有两次请求（工具调用 + 工具结果后）');
      assert.equal(steps[2]?.lastUserText, '排队一', '排队消息没有按队列顺序发出');
      assert.equal(steps[3]?.lastUserText, '排队二', '第二条排队消息没有在上一条那一轮之后发出');
      assert.ok(
        steps[3] && steps[3]!.body.messages.some((message: any) =>
          JSON.stringify(message).includes('排队一'),
        ),
        '第二条排队消息发出时，第一条已经处理完（应等上一条那一轮结束）',
      );

      const messages = messagesOf(env.host, env.sessionId);
      const starts = turnIds(env.host, env.sessionId).map((id) =>
        textsOf(messages.find((message) => message.id === id)),
      );
      assert.deepEqual(starts, ['开始慢步骤', '排队一', '排队二'], `排队消息没有各自独立成轮：${starts.join(' / ')}`);
      for (const needle of ['排队一', '排队二']) {
        const assistant = messages.filter((message) => message.role === 'assistant' && textsOf(message).includes(`收到：${needle}`));
        assert.equal(assistant.length, 1, `排队消息「${needle}」没有拿到独立的回复`);
      }
    } finally {
      gate.resolve();
      await fake.close();
      await dispose(env);
    }
  },
);

// ---------- CONV-17 ----------

test(
  '[CONV-17] 以 / 开头的命令与 # 开头的记忆指令不插队，作为排队消息处理',
  { timeout: 30_000 },
  async () => {
    const gate = deferred();
    const held = deferred();
    const fake = await startFake(
      heldStepHandler({
        trigger: '开始慢步骤',
        held,
        gate: gate.promise,
        continuation: (request) => `收到：${request.lastUserText}`,
      }),
    );
    const env = await makeEnv(fake.baseUrl);
    try {
      const run = send(env.host, env.sessionId, [text('开始慢步骤')]);
      await held.promise;
      await waitForAssistantText(env, '第一步：先读文件。');
      // 即使以「插队」方式发（界面 Enter），命令与记忆指令也只能排队。
      await send(env.host, env.sessionId, [text('/help')], { mode: 'steer' });
      await send(env.host, env.sessionId, [text('#记住 记住这条回归事实')], { mode: 'steer' });
      const pending = pendingOf(env.host, env.sessionId);
      assert.equal(pending.steer.length, 0, '命令或记忆指令被当成了插队消息');
      assert.deepEqual(
        pending.queued.map((item) => textsOf({ content: item.content } as Message)),
        ['/help', '#记住 记住这条回归事实'],
        '命令与记忆指令没有进入排队列表',
      );

      gate.resolve();
      await run;
      await until(
        '命令与记忆指令处理完',
        () =>
          env.host.memory.read('project', env.cwd).text.includes('记住这条回归事实') &&
          messagesOf(env.host, env.sessionId).some((message) => textsOf(message).includes('可用命令')),
        20_000,
      );

      // 作为命令处理：没有发到模型，/help 给出命令清单，记忆写进项目。
      const steps = fake.steps();
      assert.equal(
        steps.some((step) => step.lastUserText.includes('/help') || step.lastUserText.includes('#记住')),
        false,
        '命令或记忆指令被发给了模型',
      );
      assert.ok(
        messagesOf(env.host, env.sessionId).some((message) => textsOf(message).includes('可用命令')),
        '/help 没有按命令处理',
      );
      assert.ok(
        env.host.memory.read('project', env.cwd).text.includes('记住这条回归事实'),
        '#记住 没有写进项目记忆',
      );
      const starts = turnIds(env.host, env.sessionId);
      assert.equal(starts.length, 1, '命令与记忆指令不应各自成为一轮');
    } finally {
      gate.resolve();
      await fake.close();
      await dispose(env);
    }
  },
);

// ---------- CONV-18 ----------

test(
  '[CONV-18] 点停止：中断当前一轮后先发待送达插队、再发排队',
  { timeout: 30_000 },
  async () => {
    const held = deferred();
    const fake = await startFake(async (request, res) => {
      if (request.isTitle) return replyText(res, '标题');
      if (!request.hasToolResult && request.lastUserText.includes('开始慢步骤')) {
        beginTextStep(res, '第一步：先读文件。');
        held.resolve();
        // 永不结束：只能被「停止」中断。
        await closed(res);
        return;
      }
      replyText(res, `停止后收到：${request.lastUserText}`);
    });
    const env = await makeEnv(fake.baseUrl);
    try {
      const run = send(env.host, env.sessionId, [text('开始慢步骤')]);
      await held.promise;
      await waitForAssistantText(env, '第一步：先读文件。');
      await send(env.host, env.sessionId, [text('停止前的插队')]);
      await send(env.host, env.sessionId, [text('停止前的排队')], { mode: 'queue' });

      env.host.interrupt(env.sessionId);
      await run;
      await until(
        '停止后两类消息依次发出',
        () => {
          const texts = fake
            .steps()
            .filter((step) => !step.lastUserText.includes('开始慢步骤'))
            .map((step) => step.lastUserText);
          return texts.includes('停止前的插队') && texts.includes('停止前的排队');
        },
        8_000,
      );

      const after = fake
        .steps()
        .filter((step) => !step.lastUserText.includes('开始慢步骤'))
        .map((step) => step.lastUserText);
      const steerIndex = after.indexOf('停止前的插队');
      const queueIndex = after.indexOf('停止前的排队');
      assert.ok(steerIndex >= 0 && queueIndex >= 0, `停止后没有发出待送达消息：${after.join(' / ')}`);
      assert.ok(steerIndex < queueIndex, `停止后先发的不是插队消息：${after.join(' / ')}`);

      const messages = messagesOf(env.host, env.sessionId);
      const starts = turnIds(env.host, env.sessionId).map((id) =>
        textsOf(messages.find((message) => message.id === id)),
      );
      assert.deepEqual(starts, ['开始慢步骤', '停止前的插队', '停止前的排队'], `停止后的轮次顺序不对：${starts.join(' / ')}`);
    } finally {
      env.host.interrupt(env.sessionId);
      await fake.close();
      await dispose(env);
    }
  },
);

// ---------- CONV-19 ----------

test(
  '[CONV-19] 待送达的插队与排队消息保存在服务端：重建 Host 后仍在、可取消',
  { timeout: 30_000 },
  async () => {
    const fake = await startFake((_request, res) => replyText(res, '不应被调用'));
    const env = await makeEnv(fake.baseUrl);
    let rebuilt: HostClass | undefined;
    try {
      // 直接标记运行中：只验证待送达消息的持久化，不跑模型（也不发任何请求）。
      env.host.ensureRuntime(env.sessionId).running = true;
      const quotes: ConversationQuote[] = [{ text: '持久化的引用' }];
      await send(
        env.host,
        env.sessionId,
        [text('持久化插队'), { type: 'image', mediaType: 'image/png', dataBase64: IMAGE_BASE64 }],
        undefined,
        quotes,
      );
      await send(env.host, env.sessionId, [text('持久化排队')], { mode: 'queue' });
      const before = pendingOf(env.host, env.sessionId);
      assert.equal(before.steer.length, 1, '待送达插队消息没有记录');
      assert.equal(before.queued.length, 1, '待送达排队消息没有记录');
      assert.equal(fake.requests.length, 0, '标记运行中不应真的调用模型');

      // 页面刷新等价于重新建立 Host：两类待送达消息都要从服务端读回。
      await env.host.shutdown();
      rebuilt = new HostClass(undefined, env.home, { remote: true });
      const after = pendingOf(rebuilt, env.sessionId);
      assert.equal(after.steer.length, 1, '重建 Host 后待送达的插队消息丢失了');
      assert.equal(after.queued.length, 1, '重建 Host 后待送达的排队消息丢失了');
      assert.equal(after.steer[0]!.id, before.steer[0]!.id, '插队消息的 id 在重建后变了');
      assert.deepEqual(after.steer[0]!.content, before.steer[0]!.content, '插队消息内容在重建后变了');
      assert.deepEqual(after.steer[0]!.quotes, quotes, '插队消息的引用在重建后丢失');
      assert.deepEqual(
        textsOf({ content: after.queued[0]!.content } as Message),
        '持久化排队',
        '排队消息内容在重建后变了',
      );

      // 重建后仍可取消并编辑。
      const removed = await removePending(rebuilt, env.sessionId, after.steer[0]!.id);
      assert.ok(removed, '重建后取消并编辑拿不到内容');
      assert.equal(pendingOf(rebuilt, env.sessionId).steer.length, 0, '取消后插队消息仍在');
    } finally {
      await fake.close();
      await rebuilt?.shutdown().catch(() => {});
      await dispose(env);
    }
  },
);
