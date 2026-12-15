// 当前线被替换时的上下文占用（product/features/compaction-line.md：TREE-30；
// product/features/context-length.md：MODEL-23、MODEL-25）。
// 会话用的模型上下文长度未知 = 这个会话没有占用数据：清空、回退照常成功，会话上的占用被清掉，
// GET /api/sessions/:id/context 不报错。
// 只通过公开入口断言：Host 的 createSession / send / updateSession / rewind、REST（createApp + inject）、
// 会话快照与会话摘要。不发上游请求，不需要假上游。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ContentBlock, Message, ProfileInput, Session } from '@tandem/protocol';
import { MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import { Host as HostClass } from '../src/host.js';
import { createApp } from '../src/server.js';

// ---------- 通用工具 ----------

function text(value: string): ContentBlock {
  return { type: 'text', text: value };
}

let clock = 1_700_000_000_000;

function stamp(): number {
  clock += 1;
  return clock;
}

function userMessage(id: string, body: string): Message {
  return { id, role: 'user', createdAt: stamp(), content: [text(body)] };
}

function assistantMessage(id: string, body: string): Message {
  return { id, role: 'assistant', createdAt: stamp(), content: [text(body)] };
}

// ---------- Host 夹具 ----------

/** 官方模型表里有这个名字：上下文长度 200,000（用来构造有占用的会话）。 */
const MODEL = 'tandem-line-ctx-model';
/** 官方模型表、LiteLLM 与演示表里都没有：上下文长度未知（MODEL-23）。 */
const UNKNOWN_MODEL = 'tandem-line-ctx-unknown';

interface Env {
  host: HostClass;
  app: Awaited<ReturnType<typeof createApp>>;
  sessionId: string;
  profileId: string;
  home: string;
  cwd: string;
}

async function makeEnv(): Promise<Env> {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-line-ctx-'));
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'tandem-line-ctx-cwd-'));
  writeFileSync(
    path.join(home, 'model-prices.json'),
    JSON.stringify({
      version: MODEL_PRICE_TABLE_VERSION,
      vendors: [
        {
          id: 'line-ctx-vendor',
          label: '当前线占用',
          source: 'https://example.test/pricing',
          rules: [],
          models: [{ model: MODEL, input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 200_000 }],
        },
      ],
    }),
  );
  // 回退只在本地 Host 上开放（远端主机拒绝 rewind）。
  const host = new HostClass(undefined, home, { remote: false });
  const profile = host.profiles.create({
    name: '当前线占用验收账号',
    kind: 'anthropic',
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'sk-line-ctx',
    models: [MODEL, UNKNOWN_MODEL],
    defaultModel: MODEL,
  } as ProfileInput);
  const session = await host.createSession({
    cwd,
    profileId: profile.id,
    model: MODEL,
    delegation: 'none',
    title: '当前线占用',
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

/** 三轮很短的对话。 */
function threeTurns(): Message[] {
  const messages: Message[] = [];
  for (let i = 1; i <= 3; i += 1) {
    messages.push(userMessage(`t${i}u`, `第 ${i} 轮：继续`), assistantMessage(`t${i}a`, `第 ${i} 轮的回答`));
  }
  return messages;
}

async function fetchSession(env: Env): Promise<Session> {
  const res = await getJson(env, `/api/sessions/${env.sessionId}`);
  assert.equal(res.status, 200, `读取会话失败：${res.raw}`);
  return res.body as Session;
}

/** 会话已有历史与占用，再把模型换成上下文长度未知的那个（表外、分组没设）。 */
async function switchToUnknownModel(env: Env): Promise<void> {
  seed(env, threeTurns());
  const before = await getJson(env, `/api/sessions/${env.sessionId}/context`);
  assert.equal(before.status, 200, `切换前上下文接口失败：${before.raw}`);
  assert.equal(before.body.contextWindow, 200_000, `切换前分母不是分组设置的 200000：${before.raw}`);
  assert.ok(env.host.updateSession(env.sessionId, { model: UNKNOWN_MODEL }), '切换模型失败');
}

// ---------- 清空 ----------

test('[TREE-30] 上下文长度未知的会话：/clear 成功、消息清空、会话上的占用被清掉', { timeout: 120_000 }, async () => {
  const env = await makeEnv();
  try {
    await switchToUnknownModel(env);
    assert.equal((await fetchSession(env)).messages.length, 6, '夹具不对：清空前当前线的消息不是 6 条');

    await env.host.send(env.sessionId, [text('/clear')]);

    const session = await fetchSession(env);
    assert.equal(session.messages.length, 0, '清空后当前线仍有消息');
    assert.equal(
      session.context,
      undefined,
      `清空后会话上仍保留着替换之前的占用（${JSON.stringify(session.context)}）`,
    );

    // 没有占用数据：接口不是错误，也不返回替换之前的数。
    const context = await getJson(env, `/api/sessions/${env.sessionId}/context`);
    assert.equal(context.status, 204, `清空后上下文接口应表示没有占用数据：${context.status} ${context.raw}`);
    assert.equal(context.raw, '', `没有占用数据时响应体不是空的：${context.raw}`);
  } finally {
    await dispose(env);
  }
});

// ---------- 回退 ----------

test('[TREE-30] 上下文长度未知的会话：回退（restoreConversation）成功、按回退后的历史', { timeout: 120_000 }, async () => {
  const env = await makeEnv();
  try {
    await switchToUnknownModel(env);

    const rewind = await postJson(env, `/api/sessions/${env.sessionId}/rewind`, {
      messageId: 't2u',
      restoreConversation: true,
      restoreFiles: false,
    });
    assert.equal(rewind.status, 200, `回退失败：${rewind.status} ${rewind.raw}`);
    const session = rewind.body as Session;
    assert.deepEqual(
      session.messages.map((message) => message.id),
      ['t1u', 't1a'],
      `回退后当前线不是回退目标之前的消息：${session.messages.map((message) => message.id).join(',')}`,
    );
    assert.equal(
      session.context,
      undefined,
      `回退后会话上仍保留着替换之前的占用（${JSON.stringify(session.context)}）`,
    );

    const context = await getJson(env, `/api/sessions/${env.sessionId}/context`);
    assert.equal(context.status, 204, `回退后上下文接口应表示没有占用数据：${context.status} ${context.raw}`);
  } finally {
    await dispose(env);
  }
});

// ---------- 读取占用 ----------

test('[TREE-30] 上下文长度未知且没有缓存：GET /context 不是 500，不返回占用数据', { timeout: 120_000 }, async () => {
  const env = await makeEnv();
  try {
    // 新建就用上下文长度未知的模型：会话还没有任何占用数据。
    const session = await env.host.createSession({
      cwd: env.cwd,
      profileId: env.profileId,
      model: UNKNOWN_MODEL,
      delegation: 'none',
      title: '未知上下文长度',
    });

    const res = await env.app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/context`,
      headers: authorise(env),
    });
    assert.notEqual(res.statusCode, 500, `上下文长度未知时接口报错：${res.statusCode} ${res.body}`);
    assert.equal(res.statusCode, 204, `上下文长度未知时应表示没有占用数据：${res.statusCode} ${res.body}`);
    assert.equal(res.body, '', `没有占用数据时响应体不是空的：${res.body}`);
  } finally {
    await dispose(env);
  }
});

test('[TREE-30] 上下文长度已知的会话：GET /context 仍按当前线给出占用', { timeout: 120_000 }, async () => {
  const env = await makeEnv();
  try {
    seed(env, threeTurns());
    const res = await getJson(env, `/api/sessions/${env.sessionId}/context`);
    assert.equal(res.status, 200, `上下文长度已知时接口失败：${res.raw}`);
    assert.equal(res.body.contextWindow, 200_000, `分母不是分组设置的 200000：${res.raw}`);
    assert.ok(res.body.usedTokens > 0, `有历史时占用不是正数：${res.raw}`);
  } finally {
    await dispose(env);
  }
});

// ---------- 分母随模型资料变化 ----------

test('[MODEL-25] 模型的上下文长度变了：会话摘要里的分母跟着变，会话的更新时间不变', { timeout: 120_000 }, async () => {
  // 手填值全局生效（MODEL-38）：这里用价格页的手填格子改大上下文长度。
  const env = await makeEnv();
  try {
    seed(env, threeTurns());
    const first = await getJson(env, '/api/sessions');
    assert.equal(first.status, 200, `读取会话列表失败：${first.raw}`);
    const before = (first.body as Array<{ id: string; updatedAt: number; context?: { contextWindow: number } }>).find(
      (item) => item.id === env.sessionId,
    );
    assert.ok(before, '会话列表里没有这个会话');
    assert.equal(before!.context?.contextWindow, 200_000, '夹具不对：改之前的分母不是 200000');

    const written = await env.app.inject({
      method: 'PUT',
      url: '/api/model-prices/custom/cell',
      headers: authorise(env),
      payload: { model: MODEL, cell: { field: 'contextWindow' }, value: 500_000 },
    });
    assert.equal(written.statusCode, 200, `手填上下文长度失败：${written.body}`);

    const second = await getJson(env, '/api/sessions');
    const after = (second.body as Array<{ id: string; updatedAt: number; context?: { contextWindow: number } }>).find(
      (item) => item.id === env.sessionId,
    );
    assert.ok(after, '会话列表里没有这个会话');
    assert.equal(after!.context?.contextWindow, 500_000, '分母没有跟着模型的上下文长度变');
    assert.equal(after!.updatedAt, before!.updatedAt, '只是刷新分母，会话的更新时间却变了（会话会跳到列表最上面）');
  } finally {
    await dispose(env);
  }
});

