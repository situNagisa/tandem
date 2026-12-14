// 上下文长度验收测试（product/features/context-length.md：MODEL-23…26；
// product/features/pricing.md：MODEL-5、MODEL-6；product/features/model-map.md：MODEL-12）。
//
// 当前行为（MODEL-23…26、MODEL-12）：
// - 一个模型的上下文长度按顺序取，先取到的生效，都按模型名查：分组里为它设置的值
//   （ProfileGroupInput.modelCapabilities[模型名].contextWindow，只认完全相同的模型名）；
//   官方模型表里这个模型名的 contextWindow（<TANDEM_HOME>/model-prices.json，version 为 MODEL_PRICE_TABLE_VERSION）；
//   LiteLLM 汇总数据（MODEL-34）。三处都没有 = 未知。
// - ModelInfo.contextWindow / contextWindowSource（'group' | 'official' | 'litellm'）/ inheritedContextWindow；
//   未知的模型不返回这三个字段。
// - 未知时这一轮在发出任何上游请求之前以出错结束，错误文字包含模型名与两种补法。
// - 同一个值用于：能力接口、GET /api/sessions/:id/context 的分母、自动压缩的触发点、
//   交接前的「装不装得下」、模型路由的候选筛选（未知的候选被排除，决策说明写明原因）。
// - 上下文长度超过 200000 的模型，能力接口带 longContext；会话 longContext === false 表示
//   只用 200K（生效值 = min(来源值, 200000)），其余取值按来源值；分组的 longContext 是新会话的默认。
//   模型在官方模型表里有 longPrompt 时，longContext.threshold 等于它的阈值。
//   发给上游的请求头里任何时候都没有 context-1m 的 beta 头。
//
// 只通过公开入口断言：Host + runTurn（agent 循环）、GET /api/models/capabilities、
// GET /api/sessions/:id/context、GET /api/sessions/:id、ProfileStore（存储读回）、
// 本地回环假上游收到的请求体与请求头。官方模型表的内容由测试自己写入临时 TANDEM_HOME。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_CONTEXT_SETTINGS, MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import type {
  ContextBreakdown,
  Message,
  ModelInfo,
  ProfileInput,
  ProfileKeyInput,
} from '@tandem/protocol';
import { Host as HostClass } from '../src/host.js';
import { runTurn } from '../src/agent/loop.js';
import { ProfileStore, effectiveProfile } from '../src/config.js';
import { createApp } from '../src/server.js';
import type { SessionRecord } from '../src/types.js';

// ---------- 夹具 ----------

type FixtureModel = {
  model: string;
  input: number;
  output: number;
  maxOutputTokens?: number;
  contextWindow?: number;
  longPrompt?: { threshold: number; rates: { input: number; output: number } };
};

/** 写一份当前格式版本（MODEL_PRICE_TABLE_VERSION）的官方模型表（单厂商），Host 构造时载入。 */
function writeModelTable(home: string, models: FixtureModel[]): void {
  writeFileSync(
    path.join(home, 'model-prices.json'),
    JSON.stringify(
      {
        version: MODEL_PRICE_TABLE_VERSION,
        vendors: [
          {
            id: 'test-vendor',
            label: '测试厂商',
            source: 'https://example.test/pricing',
            updatedAt: '2026-11-27',
            rules: [
              {
                type: 'html-table',
                url: 'https://example.test/pricing',
                table: 'table',
                columns: { model: 0, input: 1, output: 2, maxOutputTokens: 3, contextWindow: 4 },
              },
            ],
            models,
          },
        ],
      },
      null,
      2,
    ),
  );
}

function tempDir(label: string): string {
  return mkdtempSync(path.join(os.tmpdir(), `tandem-ctxlen-${label}-`));
}

function sse(events: Array<Record<string, unknown>>): string {
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

function anthropicOk(text = 'ok'): string {
  return sse([
    { type: 'message_start', message: { usage: { input_tokens: 3, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]);
}

const OPENAI_OK =
  'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n' +
  'data: {"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\n' +
  'data: [DONE]\n\n';

interface Captured {
  path: string;
  body: Record<string, any>;
  headers: Record<string, string | string[] | undefined>;
}

interface Reply {
  status: number;
  body: string;
}

/** 本地回环假上游：记录请求体与请求头，按路径/对话请求次序返回固定响应；模型列表默认 404。 */
async function withUpstream(
  respond: (captured: Captured, attempt: number) => Reply,
  run: (baseUrl: string, captured: Captured[]) => Promise<void>,
): Promise<void> {
  const captured: Captured[] = [];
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
      const entry: Captured = {
        path: (req.url ?? '').split('?')[0] ?? '',
        body,
        headers: { ...req.headers },
      };
      captured.push(entry);
      // attempt 只数对话请求：能力接口查询模型列表的 GET 不算一次。
      const attempt = captured.filter((item) => !item.path.endsWith('/models')).length;
      let out: Reply;
      try {
        out = respond(entry, attempt);
      } catch (err) {
        out = { status: 500, body: JSON.stringify({ error: (err as Error).message }) };
      }
      const stream = out.status === 200 && /^(event:|data:)/.test(out.body);
      res.writeHead(out.status, {
        'content-type': stream ? 'text/event-stream' : 'application/json',
      });
      res.end(out.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`, captured);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const MODEL_LIST_MISSING: Reply = { status: 404, body: '{"error":"not found"}' };

/** 只数真正发给模型的上游请求（不含能力接口查模型列表时的 GET）。 */
function chatRequests(captured: Captured[]): Captured[] {
  return captured.filter((item) => !item.path.endsWith('/models'));
}

/** 请求体里最后一条用户文字；用于区分同一轮里的请求。 */
function lastUserText(body: Record<string, any>): string {
  const messages = (body.messages ?? []) as Array<Record<string, any>>;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== 'user') continue;
    const blocks = Array.isArray(message.content)
      ? message.content
      : [{ type: 'text', text: message.content ?? '' }];
    const text = blocks
      .filter((block: any) => block?.type === 'text')
      .map((block: any) => block.text ?? '')
      .join('\n');
    if (text) return text;
  }
  return '';
}

function requestsWith(captured: Captured[], marker: string): Captured[] {
  return chatRequests(captured).filter((item) => lastUserText(item.body).includes(marker));
}

/** 压缩摘要请求：最后一条用户消息是压缩提示。 */
function summaryRequests(captured: Captured[]): Captured[] {
  return chatRequests(captured).filter((item) =>
    lastUserText(item.body).includes('压缩成一份可供后续继续工作的摘要'),
  );
}

type GroupInput = {
  id: string;
  name: string;
  models: string[];
  defaultModel: string;
  modelCapabilities?: Record<string, { contextWindow?: number; maxOutputTokens?: number }>;
  /** 分组自定义单价（MODEL-35：表外型号没有单价不能发送）。 */
  price?: Record<string, { input: number; output: number }>;
  modelMap?: Record<string, string>;
  fallbackGroupIds?: string[];
  longContext?: boolean;
  keys?: ProfileKeyInput[];
};

type Fixture = {
  home: string;
  cwd: string;
  host: HostClass;
  app: Awaited<ReturnType<typeof createApp>>;
  baseUrl: string;
  captured: Captured[];
  profileId: string;
};

/**
 * 建一份临时环境：写模型表 → 起假上游 → Host + REST → 建账号/分组 → 跑用例 → 清理。
 * configure 在建好账号之后调用，用于设交接策略、路由候选与压缩阈值。
 */
async function withFixture(
  options: {
    label: string;
    models: FixtureModel[];
    kind?: 'anthropic' | 'openai' | 'openai-compatible';
    profile: {
      name?: string;
      models: string[];
      defaultModel: string;
      modelCapabilities?: Record<string, { contextWindow?: number; maxOutputTokens?: number }>;
      groups?: GroupInput[];
    };
    /** GET 模型列表的响应体；缺省 404。 */
    modelsList?: string;
    respond?: (captured: Captured, attempt: number) => Reply;
    configure?: (host: HostClass, fixture: Fixture) => void;
  },
  run: (fixture: Fixture) => Promise<void>,
): Promise<void> {
  const home = tempDir(options.label);
  const cwd = tempDir(`${options.label}-cwd`);
  writeModelTable(home, options.models);
  try {
    const respond =
      options.respond ??
      (() => ({
        status: 200,
        body: options.kind === 'anthropic' || !options.kind ? anthropicOk() : OPENAI_OK,
      }));
    await withUpstream(
      (captured, attempt) => {
        if (captured.path.endsWith('/models')) {
          return options.modelsList === undefined
            ? MODEL_LIST_MISSING
            : { status: 200, body: options.modelsList };
        }
        return respond(captured, attempt);
      },
      async (baseUrl, captured) => {
        const host = new HostClass(undefined, home, { remote: true });
        const app = await createApp(host);
        try {
          const profile = await host.profiles.create({
            name: options.profile.name ?? '上下文长度账号',
            kind: options.kind ?? 'anthropic',
            baseUrl,
            apiKey: 'sk-account',
            models: options.profile.models,
            defaultModel: options.profile.defaultModel,
            ...(options.profile.modelCapabilities
              ? { modelCapabilities: options.profile.modelCapabilities }
              : {}),
            ...(options.profile.groups
              ? {
                  groups: options.profile.groups.map((group) => {
                    const { keys, ...rest } = group;
                    // 传入 keys 时按 apiKeys 整体写入（停用状态由 enabled 决定）；否则给一个可用的单 Key。
                    return keys && keys.length
                      ? { ...rest, apiKeys: keys }
                      : { ...rest, apiKey: 'sk-group' };
                  }),
                }
              : {}),
          } as unknown as ProfileInput);
          const fixture: Fixture = { home, cwd, host, app, baseUrl, captured, profileId: profile.id };
          options.configure?.(host, fixture);
          await run(fixture);
        } finally {
          await app.close();
          host.accounts.close();
        }
      },
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
}

/** 能力接口：GET /api/models/capabilities。 */
async function capabilities(
  fixture: Fixture,
  model: string,
  groupId?: string,
): Promise<ModelInfo> {
  const query = new URLSearchParams({ profileId: fixture.profileId, model });
  if (groupId) query.set('groupId', groupId);
  const res = await fixture.app.inject({
    method: 'GET',
    url: `/api/models/capabilities?${query.toString()}`,
    headers: { authorization: `Bearer ${fixture.host.config.token}` },
  });
  assert.equal(res.statusCode, 200, res.body);
  return res.json() as ModelInfo;
}

/** 会话的上下文占用：GET /api/sessions/:id/context。 */
async function contextOf(fixture: Fixture, sessionId: string): Promise<ContextBreakdown> {
  const res = await fixture.app.inject({
    method: 'GET',
    url: `/api/sessions/${sessionId}/context`,
    headers: { authorization: `Bearer ${fixture.host.config.token}` },
  });
  assert.equal(res.statusCode, 200, res.body);
  return res.json() as ContextBreakdown;
}

async function sessionOf(fixture: Fixture, sessionId: string): Promise<Record<string, any>> {
  const res = await fixture.app.inject({
    method: 'GET',
    url: `/api/sessions/${sessionId}`,
    headers: { authorization: `Bearer ${fixture.host.config.token}` },
  });
  assert.equal(res.statusCode, 200, res.body);
  return res.json() as Record<string, any>;
}

/** 新建会话、可选地写入历史与 longContext，追加一条用户消息、跑一轮。 */
async function turn(
  fixture: Fixture,
  options: {
    text: string;
    model?: string;
    groupId?: string;
    longContext?: boolean;
    autoRoute?: boolean;
    history?: Message[];
  },
) {
  const session = await fixture.host.createSession({
    cwd: fixture.cwd,
    profileId: fixture.profileId,
    ...(options.groupId ? { groupId: options.groupId } : {}),
    model: options.model ?? undefined,
    ...(options.longContext !== undefined ? { longContext: options.longContext } : {}),
    ...(options.autoRoute ? { autoRoute: true } : {}),
    delegation: 'none',
    permissionMode: 'default',
    title: '上下文长度',
  });
  if (options.history) session.messages.push(...structuredClone(options.history));
  session.messages.push({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: options.text }],
    createdAt: Date.now(),
  });
  const result = await runTurn(fixture.host, session);
  return { session, result };
}

/** 把历史写进会话（构造场景用；断言仍然全部走公开入口）。 */
function seed(fixture: Fixture, session: SessionRecord, messages: Message[]): void {
  session.messages = structuredClone(messages);
  fixture.host.store.markDirty(session.id, true);
  fixture.host.store.saveNow(session.id);
}

let clock = 1_700_000_000_000;

function userMessage(id: string, text: string): Message {
  clock += 1;
  return { id, role: 'user', content: [{ type: 'text', text }], createdAt: clock };
}

function assistantMessage(id: string, text: string): Message {
  clock += 1;
  return { id, role: 'assistant', content: [{ type: 'text', text }], createdAt: clock };
}

const BIG_TURN = '需要压缩的早期对话。'.repeat(8_000);

/** 五轮对话：第一轮很长（把上下文推过 20000 窗口的自动压缩阈值），其后四轮很短。 */
function turnsWithBigFirst(first: string = BIG_TURN): Message[] {
  const messages: Message[] = [userMessage('t1u', first), assistantMessage('t1a', '第一轮处理完了。')];
  for (let i = 2; i <= 5; i += 1) {
    messages.push(userMessage(`t${i}u`, `第 ${i} 轮：继续`), assistantMessage(`t${i}a`, `第 ${i} 轮的回答`));
  }
  return messages;
}

/** 约 15 万 token 的一轮：阈值 0.5 时超过 200000 窗口的触发点（10 万），不到 1000000 窗口的触发点（50 万）。 */
const HUGE_TURN = '需要压缩的早期对话。'.repeat(52_500);

function hasBetaHeader(captured: Captured[]): Captured[] {
  return chatRequests(captured).filter((item) =>
    String(item.headers['anthropic-beta'] ?? '').includes('context-1m'),
  );
}

// ---------- MODEL-23：官方模型表 ----------

test('[MODEL-23] 官方模型表里有这个模型名：能力接口给出上下文长度与来源 official，占用分母等于它', async () => {
  await withFixture(
    {
      label: 'official',
      models: [
        { model: 'ctx-official-model', input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 300_000 },
      ],
      profile: {
        models: ['ctx-official-model'],
        defaultModel: 'ctx-official-model',
        groups: [
          {
            id: 'g-ctx',
            name: '上下文分组',
            models: ['ctx-official-model'],
            defaultModel: 'ctx-official-model',
          },
        ],
      },
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'ctx-official-model', 'g-ctx');
      assert.equal(info.contextWindow, 300_000, '能力接口没有用官方模型表的上下文长度');
      assert.equal(info.contextWindowSource, 'official');
      assert.equal(info.inheritedContextWindow, 300_000);

      const { session, result } = await turn(fixture, { text: '[#official] 请回答', groupId: 'g-ctx' });
      assert.equal(result.reason, 'done', result.error);
      const context = await contextOf(fixture, session.id);
      assert.equal(context.contextWindow, 300_000, '占用分母不是官方模型表的值');
      assert.equal(requestsWith(fixture.captured, '[#official]').length, 1);
    },
  );
});

// ---------- MODEL-23：分组设置（只认完全相同的模型名） ----------

test('[MODEL-23] 分组里设置了值就用分组的（来源 group，官方值仍下发）；只设置名字是前缀的键不生效', async () => {
  await withFixture(
    {
      label: 'group',
      models: [
        { model: 'ctx-group-model', input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 300_000 },
        { model: 'ctx-prefix-model', input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 400_000 },
      ],
      profile: {
        models: ['ctx-group-model', 'ctx-prefix-model'],
        defaultModel: 'ctx-group-model',
        groups: [
          {
            id: 'g-ctx',
            name: '上下文分组',
            models: ['ctx-group-model', 'ctx-prefix-model'],
            defaultModel: 'ctx-group-model',
            modelCapabilities: {
              'ctx-group-model': { contextWindow: 123_456 },
              'ctx-group': { contextWindow: 50_000 },
              'ctx-prefix': { contextWindow: 60_000 },
            },
          },
        ],
      },
    },
    async (fixture) => {
      const grouped = await capabilities(fixture, 'ctx-group-model', 'g-ctx');
      assert.equal(grouped.contextWindow, 123_456, '分组设置没有覆盖官方值');
      assert.equal(grouped.contextWindowSource, 'group');
      assert.equal(grouped.inheritedContextWindow, 300_000, '分组设置时官方值仍应下发');
      const { session, result } = await turn(fixture, { text: '[#group] 请回答', groupId: 'g-ctx' });
      assert.equal(result.reason, 'done', result.error);
      assert.equal((await contextOf(fixture, session.id)).contextWindow, 123_456);

      // ctx-prefix 是 ctx-prefix-model 的前缀：不能套用。
      const prefixed = await capabilities(fixture, 'ctx-prefix-model', 'g-ctx');
      assert.equal(prefixed.contextWindow, 400_000, '前缀键被当成了这个模型的上下文长度');
      assert.equal(prefixed.contextWindowSource, 'official', '前缀键不应改变来源');
      const { session: prefixSession, result: prefixResult } = await turn(fixture, {
        text: '[#prefix] 请回答',
        groupId: 'g-ctx',
        model: 'ctx-prefix-model',
      });
      assert.equal(prefixResult.reason, 'done', prefixResult.error);
      assert.equal((await contextOf(fixture, prefixSession.id)).contextWindow, 400_000);
    },
  );
});

// ---------- MODEL-23：两处都没有 ----------

test('[MODEL-23] 两处都没有：发出上游请求之前这一轮以出错结束，错误写明模型名与两种补法', async () => {
  await withFixture(
    {
      label: 'unknown',
      models: [
        { model: 'ctx-other-model', input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 300_000 },
      ],
      profile: {
        models: ['ctx-unknown-model'],
        defaultModel: 'ctx-unknown-model',
        groups: [
          {
            id: 'g-ctx',
            name: '上下文分组',
            models: ['ctx-unknown-model'],
            defaultModel: 'ctx-unknown-model',
            // 输出上限显式给出，本轮只因上下文长度未知而失败。
            modelCapabilities: { 'ctx-unknown-model': { maxOutputTokens: 64_000 } },
          },
        ],
      },
    },
    async (fixture) => {
      const { result } = await turn(fixture, { text: '[#unknown] 请回答', groupId: 'g-ctx' });
      assert.equal(result.reason, 'error', '上下文长度未知的模型不能正常发送');
      const error = result.error ?? '';
      assert.match(error, /ctx-unknown-model/, `错误里没有模型名：${error}`);
      assert.match(error, /模型价格/, `错误里没有提到「模型价格」这种补法：${error}`);
      assert.match(error, /分组/, `错误里没有提到分组设置这种补法：${error}`);
      assert.equal(chatRequests(fixture.captured).length, 0, '上下文长度未知时仍然向上游发了请求');

      const info = await capabilities(fixture, 'ctx-unknown-model', 'g-ctx');
      assert.equal(
        Object.hasOwn(info, 'contextWindow'),
        false,
        `未知模型不应返回 contextWindow：${JSON.stringify(info)}`,
      );
      assert.equal(
        Object.hasOwn(info, 'contextWindowSource'),
        false,
        `未知模型不应返回 contextWindowSource：${JSON.stringify(info)}`,
      );
    },
  );
});

// ---------- MODEL-23：其它来源都不起作用 ----------

test('[MODEL-23] 上游模型列表里的上下文字段不影响结果', async () => {
  await withFixture(
    {
      label: 'list',
      models: [
        { model: 'ctx-other-model', input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 300_000 },
      ],
      profile: {
        models: ['ctx-list-model'],
        defaultModel: 'ctx-list-model',
        groups: [
          {
            id: 'g-ctx',
            name: '上下文分组',
            models: ['ctx-list-model'],
            defaultModel: 'ctx-list-model',
            modelCapabilities: { 'ctx-list-model': { maxOutputTokens: 64_000 } },
          },
        ],
      },
      modelsList: JSON.stringify({
        data: [
          {
            id: 'ctx-list-model',
            object: 'model',
            max_tokens: 4_096,
            context_length: 999_999,
            max_input_tokens: 888_888,
            context_window: 777_777,
          },
        ],
      }),
    },
    async (fixture) => {
      const listed = await fixture.host.listModels({
        kind: 'anthropic',
        baseUrl: fixture.baseUrl,
        apiKey: 'sk-account',
      });
      assert.equal(listed.ok, true, listed.error);

      const info = await capabilities(fixture, 'ctx-list-model', 'g-ctx');
      assert.equal(
        Object.hasOwn(info, 'contextWindow'),
        false,
        `上游模型列表的上下文字段被当成了来源：${JSON.stringify(info)}`,
      );
      assert.equal(Object.hasOwn(info, 'contextWindowSource'), false);

      const { result } = await turn(fixture, { text: '[#list] 请回答', groupId: 'g-ctx' });
      assert.equal(result.reason, 'error', '上游模型列表的上下文字段不应让未知模型变成可发送');
      assert.equal(chatRequests(fixture.captured).length, 0);
    },
  );
});

// ---------- MODEL-12：映射过的模型按模型名取值 ----------

test('[MODEL-12] 映射过的模型按模型名取上下文长度：能力接口与占用分母用模型名的值，请求体用上游 id', async () => {
  await withFixture(
    {
      label: 'map',
      models: [
        { model: 'ctx-display-model', input: 1, output: 2, maxOutputTokens: 384_000, contextWindow: 800_000 },
        { model: 'ctx-upstream-model', input: 1, output: 2, maxOutputTokens: 128_000, contextWindow: 200_000 },
      ],
      profile: {
        models: ['ctx-display-model'],
        defaultModel: 'ctx-display-model',
        groups: [
          {
            id: 'g-ctx',
            name: '中转',
            models: ['ctx-display-model'],
            defaultModel: 'ctx-display-model',
            modelMap: { 'ctx-display-model': 'ctx-upstream-model' },
          },
        ],
      },
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'ctx-display-model', 'g-ctx');
      assert.equal(info.contextWindow, 800_000, '能力接口没有按模型名取上下文长度');
      assert.equal(info.contextWindowSource, 'official');

      const { session, result } = await turn(fixture, { text: '[#map] 请回答', groupId: 'g-ctx' });
      assert.equal(result.reason, 'done', result.error);
      assert.equal((await contextOf(fixture, session.id)).contextWindow, 800_000, '占用分母不是模型名的值');
      const request = requestsWith(fixture.captured, '[#map]')[0]!;
      assert.equal(request.body.model, 'ctx-upstream-model', '请求体没有换成映射的上游 id');
    },
  );
});

// ---------- MODEL-24：分组设置上下文长度 ----------

test('[MODEL-24] 分组里为模型设置上下文长度：保存后用同一目录新建存储读回一致，之后的占用分母用它', async () => {
  const home = tempDir('save');
  const cwd = tempDir('save-cwd');
  writeModelTable(home, [
    { model: 'ctx-save-model', input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 300_000 },
  ]);
  try {
    const store = new ProfileStore(home);
    const created = store.create({
      name: '上下文长度账号',
      kind: 'anthropic',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: 'sk-account',
      models: ['ctx-save-model'],
      defaultModel: 'ctx-save-model',
      groups: [
        {
          id: 'g-save',
          name: '保存分组',
          apiKey: 'sk-group',
          models: ['ctx-save-model'],
          defaultModel: 'ctx-save-model',
          modelCapabilities: { 'ctx-save-model': { contextWindow: 250_000, maxOutputTokens: 64_000 } },
        },
      ],
    } as unknown as ProfileInput);

    const stored = store.get(created.id);
    assert.equal(
      stored?.groups?.[0]?.modelCapabilities?.['ctx-save-model']?.contextWindow,
      250_000,
      '分组 modelCapabilities 里的上下文长度没有保存',
    );
    const publicProfile = store.toPublic(stored!) as any;
    assert.equal(
      publicProfile.groups?.[0]?.modelCapabilities?.['ctx-save-model']?.contextWindow,
      250_000,
      '公开结构里读不到分组的上下文长度',
    );
    assert.equal(
      effectiveProfile(stored!, 'g-save').modelCapabilities?.['ctx-save-model']?.contextWindow,
      250_000,
      'effectiveProfile 没有合并分组的上下文长度',
    );

    // 同一目录新建存储实例读回一致。
    const reopened = new ProfileStore(home);
    assert.equal(
      reopened.get(created.id)?.groups?.[0]?.modelCapabilities?.['ctx-save-model']?.contextWindow,
      250_000,
      '重新打开后分组的上下文长度丢失',
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }

  // 之后新建的会话：占用分母用分组设置的值。
  await withFixture(
    {
      label: 'save-use',
      models: [
        { model: 'ctx-save-model', input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 300_000 },
      ],
      profile: {
        models: ['ctx-save-model'],
        defaultModel: 'ctx-save-model',
        groups: [
          {
            id: 'g-save',
            name: '保存分组',
            models: ['ctx-save-model'],
            defaultModel: 'ctx-save-model',
            modelCapabilities: { 'ctx-save-model': { contextWindow: 250_000, maxOutputTokens: 64_000 } },
          },
        ],
      },
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'ctx-save-model', 'g-save');
      assert.equal(info.contextWindow, 250_000);
      assert.equal(info.contextWindowSource, 'group');
      const { session, result } = await turn(fixture, { text: '[#save] 请回答', groupId: 'g-save' });
      assert.equal(result.reason, 'done', result.error);
      assert.equal((await contextOf(fixture, session.id)).contextWindow, 250_000);
    },
  );
});

// ---------- MODEL-25：显示、占用分母与自动压缩的触发点一致 ----------

test('[MODEL-25] 能力接口的值、占用分母、自动压缩的触发点用的是同一个值（20000 触发，1000000 不触发）', async () => {
  await withFixture(
    {
      label: 'same',
      models: [
        { model: 'ctx-small-model', input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 20_000 },
        { model: 'ctx-large-model', input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 1_000_000 },
      ],
      profile: {
        models: ['ctx-small-model', 'ctx-large-model'],
        defaultModel: 'ctx-small-model',
        groups: [
          {
            id: 'g-ctx',
            name: '上下文分组',
            models: ['ctx-small-model', 'ctx-large-model'],
            defaultModel: 'ctx-small-model',
          },
        ],
      },
    },
    async (fixture) => {
      const small = await capabilities(fixture, 'ctx-small-model', 'g-ctx');
      const large = await capabilities(fixture, 'ctx-large-model', 'g-ctx');
      assert.equal(small.contextWindow, 20_000);
      assert.equal(large.contextWindow, 1_000_000);

      const smallTurn = await turn(fixture, {
        text: '[#small] 请回答',
        groupId: 'g-ctx',
        history: turnsWithBigFirst(),
      });
      assert.equal(smallTurn.result.reason, 'done', smallTurn.result.error);
      assert.equal(
        (await contextOf(fixture, smallTurn.session.id)).contextWindow,
        20_000,
        '小窗口的占用分母不是 20000',
      );
      assert.equal(
        summaryRequests(fixture.captured).length,
        1,
        '20000 窗口下同一段历史没有触发自动压缩',
      );

      const largeTurn = await turn(fixture, {
        text: '[#large] 请回答',
        groupId: 'g-ctx',
        model: 'ctx-large-model',
        history: turnsWithBigFirst(),
      });
      assert.equal(largeTurn.result.reason, 'done', largeTurn.result.error);
      assert.equal(
        (await contextOf(fixture, largeTurn.session.id)).contextWindow,
        1_000_000,
        '大窗口的占用分母不是 1000000',
      );
      assert.equal(
        summaryRequests(fixture.captured).length,
        1,
        '1000000 窗口下同一段历史也触发了自动压缩',
      );
      assert.ok(
        summaryRequests(fixture.captured).every((item) => item.body.model === 'ctx-small-model'),
        '摘要请求用错了模型',
      );
    },
  );
});

// ---------- MODEL-25：交接前「装不装得下」 ----------

test('[MODEL-25] 交接前装不装得下按目标模型的上下文长度：大窗口不压缩，小窗口压缩', async () => {
  for (const target of [
    { label: 'handoff-fits', contextWindow: 1_000_000, compacts: false },
    { label: 'handoff-small', contextWindow: 20_000, compacts: true },
  ]) {
    await withFixture(
      {
        label: target.label,
        models: [],
        profile: {
          models: ['ctx-hand-main', 'ctx-hand-backup'],
          defaultModel: 'ctx-hand-main',
          groups: [
            {
              id: 'g-main',
              name: '主分组',
              models: ['ctx-hand-main'],
              defaultModel: 'ctx-hand-main',
              modelCapabilities: { 'ctx-hand-main': { contextWindow: 1_000_000, maxOutputTokens: 64_000 } },
              price: { 'ctx-hand-main': { input: 1, output: 2 } },
              // 主分组的 Key 全部停用：这一轮在发出请求前触发交接。
              keys: [{ id: 'k-main', apiKey: 'sk-main', disabled: true }],
              fallbackGroupIds: ['g-backup'],
            },
            {
              id: 'g-backup',
              name: '备用分组',
              models: ['ctx-hand-backup'],
              defaultModel: 'ctx-hand-backup',
              modelCapabilities: {
                'ctx-hand-backup': { contextWindow: target.contextWindow, maxOutputTokens: 64_000 },
              },
              price: { 'ctx-hand-backup': { input: 1, output: 2 } },
            },
          ],
        },
        configure: (host) => {
          host.config.handoff = { policy: 'switch' };
        },
      },
      async (fixture) => {
        const session = await fixture.host.createSession({
          cwd: fixture.cwd,
          profileId: fixture.profileId,
          groupId: 'g-main',
          model: 'ctx-hand-main',
          delegation: 'none',
          title: '交接压缩',
        });
        const history = turnsWithBigFirst();
        seed(fixture, session, history);
        session.messages.push({
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text: '[#handoff] 请继续' }],
          createdAt: Date.now(),
        });
        const result = await runTurn(fixture.host, session);
        assert.equal(result.reason, 'done', result.error);
        const summaries = summaryRequests(fixture.captured).length;
        if (target.compacts) {
          assert.equal(summaries, 1, '目标窗口装不下时交接前没有压缩');
        } else {
          assert.equal(summaries, 0, '目标窗口装得下时交接前仍然压缩了');
        }
        const switched = requestsWith(fixture.captured, '[#handoff]');
        assert.ok(
          switched.some((item) => item.body.model === 'ctx-hand-backup'),
          '交接后没有用备用分组的模型发请求',
        );
      },
    );
  }
});

// ---------- MODEL-25：模型路由的候选筛选 ----------

test('[MODEL-25] 模型路由把上下文长度未知的候选排除，决策说明里有原因', async () => {
  await withFixture(
    {
      label: 'route',
      models: [],
      profile: {
        models: ['ctx-route-unknown', 'ctx-route-known'],
        defaultModel: 'ctx-route-known',
        groups: [
          {
            id: 'g-route-unknown',
            name: '未知通道',
            models: ['ctx-route-unknown'],
            defaultModel: 'ctx-route-unknown',
            modelCapabilities: { 'ctx-route-unknown': { maxOutputTokens: 64_000 } },
          },
          {
            id: 'g-route-known',
            name: '已知通道',
            models: ['ctx-route-known'],
            defaultModel: 'ctx-route-known',
            modelCapabilities: { 'ctx-route-known': { contextWindow: 1_000_000, maxOutputTokens: 64_000 } },
            price: { 'ctx-route-known': { input: 1, output: 2 } },
          },
        ],
      },
      configure: (host, fixture) => {
        host.config.modelRouting = {
          preference: 'balanced',
          candidates: [
            { profileId: fixture.profileId, groupId: 'g-route-unknown', model: 'ctx-route-unknown', tier: 'fast' },
            { profileId: fixture.profileId, groupId: 'g-route-known', model: 'ctx-route-known', tier: 'balanced' },
          ],
        };
      },
    },
    async (fixture) => {
      const { session, result } = await turn(fixture, {
        text: '[#route] 继续',
        model: 'ctx-route-known',
        groupId: 'g-route-known',
        autoRoute: true,
      });
      assert.equal(result.reason, 'done', result.error);
      const summary = await sessionOf(fixture, session.id);
      assert.equal(summary.route?.model, 'ctx-route-known', '路由选了上下文长度未知的候选');
      const reason = String(summary.route?.reason ?? '');
      assert.match(reason, /上下文/, `路由决策说明没有写明排除原因：${reason}`);
      assert.match(reason, /ctx-route-unknown/, `路由决策说明没有写出被排除的候选：${reason}`);
      const routed = requestsWith(fixture.captured, '[#route]');
      assert.ok(routed.length >= 1, '路由后的请求没有发出');
      assert.ok(
        routed.every((item) => item.body.model === 'ctx-route-known'),
        '上下文长度未知的候选仍被用来发了请求',
      );
    },
  );
});

// ---------- MODEL-26：只用 200K ----------

test('[MODEL-26] 超过 200K 的模型能力接口带 longContext（阈值来自分段价），不超过的没有', async () => {
  await withFixture(
    {
      label: 'choice',
      models: [
        {
          model: 'ctx-long-model',
          input: 1,
          output: 2,
          maxOutputTokens: 64_000,
          contextWindow: 1_000_000,
          longPrompt: { threshold: 150_000, rates: { input: 2, output: 8 } },
        },
        { model: 'ctx-exact-model', input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 200_000 },
        { model: 'ctx-short-model', input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 128_000 },
      ],
      profile: {
        models: ['ctx-long-model', 'ctx-exact-model', 'ctx-short-model'],
        defaultModel: 'ctx-long-model',
        groups: [
          {
            id: 'g-ctx',
            name: '上下文分组',
            models: ['ctx-long-model', 'ctx-exact-model', 'ctx-short-model'],
            defaultModel: 'ctx-long-model',
          },
        ],
      },
    },
    async (fixture) => {
      const long = await capabilities(fixture, 'ctx-long-model', 'g-ctx');
      assert.ok(long.longContext, '超过 200K 的模型没有 longContext');
      assert.equal(long.longContext?.threshold, 150_000, 'longContext.threshold 不等于分段价阈值');
      for (const model of ['ctx-exact-model', 'ctx-short-model']) {
        const info = await capabilities(fixture, model, 'g-ctx');
        assert.equal(
          Object.hasOwn(info, 'longContext'),
          false,
          `不超过 200K 的模型不应有 longContext：${JSON.stringify(info)}`,
        );
      }
    },
  );
});

test('[MODEL-26] 会话选只用 200K：占用分母与自动压缩按 200000；不设或为 true 按来源值；不发 context-1m 的 beta 头', async () => {
  const table: FixtureModel[] = [
    {
      model: 'ctx-long-model',
      input: 1,
      output: 2,
      maxOutputTokens: 64_000,
      contextWindow: 1_000_000,
      longPrompt: { threshold: 150_000, rates: { input: 2, output: 8 } },
    },
  ];
  await withFixture(
    {
      label: 'choice-use',
      models: table,
      profile: {
        models: ['ctx-long-model'],
        defaultModel: 'ctx-long-model',
        groups: [
          {
            id: 'g-ctx',
            name: '上下文分组',
            models: ['ctx-long-model'],
            defaultModel: 'ctx-long-model',
            modelCapabilities: { 'ctx-long-model': { contextWindow: 1_000_000, maxOutputTokens: 64_000 } },
          },
          {
            id: 'g-ctx-200k',
            name: '默认 200K 分组',
            models: ['ctx-long-model'],
            defaultModel: 'ctx-long-model',
            longContext: false,
            modelCapabilities: { 'ctx-long-model': { contextWindow: 1_000_000, maxOutputTokens: 64_000 } },
          },
        ],
      },
      configure: (host) => {
        // 阈值取设置允许的下限 0.5，让同一段历史在小分母下触发、在大分母下不触发。
        host.config.context = { ...DEFAULT_CONTEXT_SETTINGS, autoCompactThreshold: 0.5 };
      },
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'ctx-long-model', 'g-ctx');
      assert.equal(info.contextWindow, 1_000_000);

      // 选了 200K：分母 200000，自动压缩按 200000 的触发点。
      const chose = await turn(fixture, {
        text: '[#choose-200k] 请回答',
        groupId: 'g-ctx',
        longContext: false,
        history: turnsWithBigFirst(HUGE_TURN),
      });
      assert.equal(chose.result.reason, 'done', chose.result.error);
      assert.equal((await contextOf(fixture, chose.session.id)).contextWindow, 200_000, '选了 200K 后分母不是 200000');
      assert.equal(summaryRequests(fixture.captured).length, 1, '选了 200K 后没有按 200000 触发自动压缩');

      // 不设：按来源值。
      const unset = await turn(fixture, {
        text: '[#unset] 请回答',
        groupId: 'g-ctx',
        history: turnsWithBigFirst(HUGE_TURN),
      });
      assert.equal(unset.result.reason, 'done', unset.result.error);
      assert.equal((await contextOf(fixture, unset.session.id)).contextWindow, 1_000_000, '不设时没有按来源值');
      assert.equal(summaryRequests(fixture.captured).length, 1, '不设时仍按 200K 触发了自动压缩');
      assert.equal((await sessionOf(fixture, unset.session.id)).longContext, undefined);

      // 显式 true：按来源值。
      const explicit = await turn(fixture, {
        text: '[#explicit-true] 请回答',
        groupId: 'g-ctx',
        longContext: true,
        history: turnsWithBigFirst(HUGE_TURN),
      });
      assert.equal(explicit.result.reason, 'done', explicit.result.error);
      assert.equal((await contextOf(fixture, explicit.session.id)).contextWindow, 1_000_000);
      assert.equal(summaryRequests(fixture.captured).length, 1);

      // 分组的 longContext 是新会话的默认。
      const groupDefault = await turn(fixture, { text: '[#group-default] 请回答', groupId: 'g-ctx-200k' });
      assert.equal(groupDefault.result.reason, 'done', groupDefault.result.error);
      assert.equal(
        (await contextOf(fixture, groupDefault.session.id)).contextWindow,
        200_000,
        '分组的 longContext 没有成为新会话的默认',
      );

      // 任何情况下都不发 context-1m 的 beta 头。
      assert.deepEqual(
        hasBetaHeader(fixture.captured).map((item) => lastUserText(item.body)),
        [],
        '发给上游的请求头里出现了 context-1m 的 beta',
      );
    },
  );
});
