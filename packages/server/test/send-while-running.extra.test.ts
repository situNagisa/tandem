// 运行中发送的补充单测（不改变登记验收文件）：
// - 自动压缩替换历史时保留待送达的插队消息；
// - 空闲时连续发送不产生插队 / 已插队标记；
// - 重建 Host 后待送达的排队与插队消息依次发出；
// - 「立即发送」取出的条目落盘，重建 Host 后仍优先发出。
import { DEFAULT_CONTEXT_SETTINGS, MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ContentBlock, Message, ProfileInput } from '@tandem/protocol';
import { Host as HostClass } from '../src/host.js';
import type { HostConfig } from '../src/types.js';

const TEXT = (value: string): ContentBlock => ({ type: 'text', text: value });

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

function sseHead(res: http.ServerResponse): void {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
}

function sseEvent(res: http.ServerResponse, type: string, data: Record<string, unknown>): void {
  if (res.destroyed || res.writableEnded) return;
  res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
}

/** 开一段文本（已产生内容），响应不结束。 */
function beginText(res: http.ServerResponse, value: string): void {
  sseHead(res);
  sseEvent(res, 'message_start', { message: { usage: { input_tokens: 5, output_tokens: 0 } } });
  sseEvent(res, 'content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  sseEvent(res, 'content_block_delta', { index: 0, delta: { type: 'text_delta', text: value } });
  sseEvent(res, 'content_block_stop', { index: 0 });
}

function finishText(res: http.ServerResponse): void {
  if (res.destroyed || res.writableEnded) return;
  sseEvent(res, 'message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 8 } });
  sseEvent(res, 'message_stop', {});
  res.end();
}

function replyText(res: http.ServerResponse, value: string): void {
  beginText(res, value);
  finishText(res);
}

function closed(res: http.ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    if (res.destroyed || res.writableEnded) return resolve();
    res.once('close', () => resolve());
  });
}

interface FakeRequest {
  body: any;
  system: string;
  isTitle: boolean;
  isCompact: boolean;
  lastUserText: string;
}

interface FakeUpstream {
  baseUrl: string;
  requests: FakeRequest[];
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
  const users = (body?.messages ?? []).filter((message: any) => message?.role === 'user');
  const last = users[users.length - 1];
  const lastUserText = (Array.isArray(last?.content) ? last.content : [])
    .filter((block: any) => block?.type === 'text')
    .map((block: any) => block.text ?? '')
    .join('\n');
  const isTitle = system.includes('标题生成器');
  const isCompact =
    !isTitle && (!Array.isArray(body?.tools) || body.tools.length === 0);
  return { body, system, isTitle, isCompact, lastUserText };
}

async function startFake(
  handler: (request: FakeRequest, res: http.ServerResponse) => void | Promise<void>,
): Promise<FakeUpstream> {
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
    steps: () => requests.filter((request) => !request.isTitle && !request.isCompact),
    async close() {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

interface Env {
  host: HostClass;
  sessionId: string;
  home: string;
}

async function makeEnv(baseUrl: string, config?: Partial<HostConfig>): Promise<Env> {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-swr-extra-'));
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'tandem-swr-extra-cwd-'));
  writeFileSync(path.join(cwd, 'note.txt'), '内容\n');
  writeFileSync(
    path.join(home, 'model-prices.json'),
    JSON.stringify({
      version: MODEL_PRICE_TABLE_VERSION,
      vendors: [
        { id: 'swr-vendor', label: '运行中发送验收', source: 'http://127.0.0.1:9/pricing', rules: [], models: [{ model: 'claude-swr', input: 1, output: 2 }] },
      ],
    }),
  );
  const host = new HostClass(
    { hostId: 'swr-extra', token: 't', ...config } as HostConfig,
    home,
    { remote: true },
  );
  const profile = host.profiles.create({
    name: '运行中发送补充账号',
    kind: 'anthropic',
    baseUrl,
    apiKey: 'sk-swr',
    models: ['claude-swr'],
    defaultModel: 'claude-swr',
    // 夹具模型不在官方模型表里：显式给出单次输出上限（MODEL-17）。
    modelCapabilities: { 'claude-swr': { maxOutputTokens: 64_000, contextWindow: 200_000 } },
  } as ProfileInput);
  const session = await host.createSession({
    cwd,
    profileId: profile.id,
    model: 'claude-swr',
    delegation: 'none',
    title: '运行中发送补充',
  });
  return { host, sessionId: session.id, home };
}

function messagesOf(host: HostClass, sessionId: string): Message[] {
  const rec = host.store.get(sessionId);
  assert.ok(rec, '会话不存在');
  return rec!.messages;
}

function textOf(message: Message | undefined): string {
  return (message?.content ?? [])
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
}

// ---------- 自动压缩保留待送达的插队消息 ----------

test(
  '自动压缩替换历史时保留待送达的插队消息，随后照常送达',
  { timeout: 30_000 },
  async () => {
    const compactHeld = deferred();
    const compactGate = deferred();
    const realHeld = deferred();
    const realGate = deferred();
    const fake = await startFake(async (request, res) => {
      if (request.isTitle) return replyText(res, '标题');
      if (request.isCompact) {
        beginText(res, '摘要：此前处理了若干事宜。');
        compactHeld.resolve();
        await Promise.race([compactGate.promise, closed(res)]);
        finishText(res);
        return;
      }
      if (request.lastUserText.includes('开始慢步骤')) {
        beginText(res, '第一步：');
        realHeld.resolve();
        await Promise.race([realGate.promise, closed(res)]);
        finishText(res);
        return;
      }
      replyText(res, `收到：${request.lastUserText}`);
    });
    const env = await makeEnv(fake.baseUrl);
    try {
      const rec = env.host.store.get(env.sessionId)!;
      for (let i = 1; i <= 5; i++) {
        rec.messages.push(
          { id: `old-u${i}`, role: 'user', content: [TEXT(`早先的第 ${i} 轮`)], createdAt: Date.now() - 20_000 + i * 100 },
          { id: `old-a${i}`, role: 'assistant', content: [TEXT(`早先的回答 ${i}`)], createdAt: Date.now() - 19_000 + i * 100 },
        );
      }
      // 让第一次请求前达到自动压缩阈值（上一轮的占用按真实窗口计）。
      rec.context = {
        model: 'claude-swr',
        contextWindow: 200_000,
        usedTokens: 199_000,
        parts: [{ kind: 'free', tokens: 1000 }],
        updatedAt: Date.now(),
      };
      env.host.store.markDirty(env.sessionId, true);

      const run = env.host.send(env.sessionId, [TEXT('开始慢步骤')]);
      await compactHeld.promise;
      // 压缩请求还在进行：这时用户发插队消息。
      await env.host.send(env.sessionId, [TEXT('压缩期间的插队')]);
      assert.equal(env.host.pendingOf(env.sessionId).steer.length, 1, '插队消息没有记录');
      compactGate.resolve();
      await realHeld.promise;

      // 压缩结果已替换历史：插队消息仍在会话里且仍是待送达。
      const pending = messagesOf(env.host, env.sessionId).filter(
        (message) => textOf(message).includes('压缩期间的插队'),
      );
      assert.equal(pending.length, 1, '自动压缩把待送达的插队消息丢了');
      assert.equal(pending[0]!.delivery, 'pending-steer', '插队消息的待送达标记被压缩丢掉');
      assert.equal(env.host.pendingOf(env.sessionId).steer.length, 1, '压缩后待送达列表里没有插队消息');

      realGate.resolve();
      await run;
      await until(
        '插队消息送达',
        () =>
          env.host.pendingOf(env.sessionId).steer.length === 0 &&
          fake.steps().some((step) => step.lastUserText.includes('压缩期间的插队')),
      );
      const delivered = messagesOf(env.host, env.sessionId).find((message) =>
        textOf(message).includes('压缩期间的插队'),
      );
      assert.equal(delivered?.delivery, 'steered', '插队消息没有在压缩后正常送达');
    } finally {
      compactGate.resolve();
      realGate.resolve();
      await fake.close();
      env.host.interrupt(env.sessionId);
      await env.host.shutdown().catch(() => {});
      rmSync(env.home, { recursive: true, force: true });
    }
  },
);

// ---------- 空闲连续发送不产生插队标记 ----------

test(
  '空闲时连续发送两条：都是普通新一轮，没有插队 / 已插队标记',
  { timeout: 20_000 },
  async () => {
    const fake = await startFake((request, res) => {
      if (request.isTitle) return replyText(res, '标题');
      replyText(res, `收到：${request.lastUserText}`);
    });
    const env = await makeEnv(fake.baseUrl);
    try {
      await env.host.send(env.sessionId, [TEXT('第一条')]);
      // 上一轮刚结束（0ms）：紧接着再发一条，仍是普通新一轮。
      await env.host.send(env.sessionId, [TEXT('第二条')]);
      const users = messagesOf(env.host, env.sessionId).filter((message) => message.role === 'user');
      assert.deepEqual(
        users.map((message) => [textOf(message), message.delivery ?? '', message.inTurn === true]),
        [
          ['第一条', '', false],
          ['第二条', '', false],
        ],
      );
      assert.deepEqual(env.host.pendingOf(env.sessionId), { steer: [], queued: [] });
      assert.equal(fake.steps().length, 2, '两条消息应当各自请求一次模型');
    } finally {
      await fake.close();
      await env.host.shutdown().catch(() => {});
      rmSync(env.home, { recursive: true, force: true });
    }
  },
);

// ---------- 重建 Host 后待送达消息依次发出 ----------

test(
  '重建 Host 后，待送达的插队与排队消息依次发出',
  { timeout: 30_000 },
  async () => {
    const fake = await startFake((request, res) => {
      if (request.isTitle) return replyText(res, '标题');
      replyText(res, `收到：${request.lastUserText}`);
    });
    const env = await makeEnv(fake.baseUrl);
    let rebuilt: HostClass | undefined;
    try {
      env.host.ensureRuntime(env.sessionId).running = true;
      await env.host.send(env.sessionId, [TEXT('重启后的插队')]);
      await env.host.send(env.sessionId, [TEXT('重启后的排队')], undefined, undefined, { mode: 'queue' });
      assert.equal(fake.requests.length, 0, '标记运行中不应真的调用模型');

      await env.host.shutdown();
      rebuilt = new HostClass(
        { hostId: 'swr-extra', token: 't' } as HostConfig,
        env.home,
        { remote: true },
      );
      const pending = rebuilt.pendingOf(env.sessionId);
      assert.equal(pending.steer.length, 1, '重建后插队消息丢失');
      assert.equal(pending.queued.length, 1, '重建后排队消息丢失');

      await rebuilt.recoverAfterRestart();
      await until(
        '两类消息依次发出',
        () => {
          const texts = fake.steps().map((step) => step.lastUserText);
          return texts.includes('重启后的插队') && texts.includes('重启后的排队');
        },
      );
      const texts = fake.steps().map((step) => step.lastUserText);
      assert.ok(
        texts.indexOf('重启后的插队') < texts.indexOf('重启后的排队'),
        `重启后没有先发插队：${texts.join(' / ')}`,
      );
    } finally {
      await fake.close();
      await rebuilt?.shutdown().catch(() => {});
      await env.host.shutdown().catch(() => {});
      rmSync(env.home, { recursive: true, force: true });
    }
  },
);

// ---------- 「立即发送」落盘，重启后仍优先发出 ----------

test(
  '「立即发送」取出的排队消息重启后仍优先发出',
  { timeout: 30_000 },
  async () => {
    const fake = await startFake((request, res) => {
      if (request.isTitle) return replyText(res, '标题');
      replyText(res, `收到：${request.lastUserText}`);
    });
    const env = await makeEnv(fake.baseUrl);
    let rebuilt: HostClass | undefined;
    try {
      env.host.ensureRuntime(env.sessionId).running = true;
      await env.host.send(env.sessionId, [TEXT('待优先')], undefined, undefined, { mode: 'queue' });
      await env.host.send(env.sessionId, [TEXT('待排队')], undefined, undefined, { mode: 'queue' });
      const first = env.host.pendingOf(env.sessionId).queued.find((item) => textOf({ content: item.content } as Message) === '待优先');
      assert.ok(first, '没有找到待优先的排队消息');
      await env.host.sendPendingNow(env.sessionId, first!.id);

      await env.host.shutdown();
      rebuilt = new HostClass(
        { hostId: 'swr-extra', token: 't' } as HostConfig,
        env.home,
        { remote: true },
      );
      await rebuilt.recoverAfterRestart();
      await until(
        '两条都发出',
        () => {
          const texts = fake.steps().map((step) => step.lastUserText);
          return texts.includes('待优先') && texts.includes('待排队');
        },
      );
      const texts = fake.steps().map((step) => step.lastUserText);
      assert.ok(
        texts.indexOf('待优先') < texts.indexOf('待排队'),
        `立即发送的条目重启后没有优先发出：${texts.join(' / ')}`,
      );
    } finally {
      await fake.close();
      await rebuilt?.shutdown().catch(() => {});
      await env.host.shutdown().catch(() => {});
      rmSync(env.home, { recursive: true, force: true });
    }
  },
);
