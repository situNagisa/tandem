// 上下文长度验收测试（product/features/context-length.md：MODEL-23、MODEL-25、MODEL-26；
// product/features/model-map.md：MODEL-12）。
//
// 当前行为（MODEL-23、MODEL-25、MODEL-26、MODEL-12）：
// - 一个模型的上下文长度按顺序取，先取到的生效，都按模型名查（MODEL-12）：「模型价格」页为它手填的值
//   （<TANDEM_HOME>/model-prices-custom.json）；官方模型表里这个模型名的 contextWindow
//   （<TANDEM_HOME>/model-prices.json，version 为 MODEL_PRICE_TABLE_VERSION）；LiteLLM 汇总数据（MODEL-34）。
//   三处都没有 = 未知。
// - ModelInfo.contextWindow / contextWindowSource（'custom' | 'official' | 'litellm' | 'demo'）；
//   未知的模型不返回这两个字段。
// - 未知时这一轮在发出任何上游请求之前以出错结束：模型在官方模型表里时补法是到「模型价格」页手填这一格，
//   不在时补法是到「模型价格」页刷新对应厂商的官方数据；两种情况的文案不互相引用。
// - 同一个值用于：能力接口、GET /api/sessions/:id/context 的分母、自动压缩的触发点、
//   交接前的「装不装得下」、模型路由的候选筛选（未知的候选被排除，决策说明写明原因）。
// - 上下文长度超过 200000 的模型，能力接口带 longContext：threshold = 价格里第一个 from > 0 的提示长度档
//   的 from，timeTiers = 价格里有时间段档；会话 longContext === false 表示只用 200K
//   （生效值 = min(来源值, 200000)），其余取值按来源值；分组的 longContext 是新会话的默认。
//   发给上游的请求头里任何时候都没有 context-1m 的 beta 头。
//
// 只通过公开入口断言：Host + runTurn（agent 循环）、GET /api/models/capabilities、
// GET /api/sessions/:id/context、GET /api/sessions/:id、本地回环假上游收到的请求体与请求头。
// 官方模型表、手填值与 LiteLLM 副本的内容由测试自己写入临时 TANDEM_HOME，不依赖内置快照的具体数字。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_CONTEXT_SETTINGS,
  MODEL_PRICE_CUSTOM_VERSION,
  MODEL_PRICE_TABLE_VERSION,
} from '@tandem/protocol';
import type {
  ContextBreakdown,
  LitellmEntry,
  Message,
  ModelInfo,
  ModelPriceCustomEntry,
  ModelPriceCustomTable,
  ModelPriceEntry,
  ModelPriceVendor,
  ProfileInput,
  ProfileKeyInput,
} from '@tandem/protocol';
import { Host as HostClass } from '../src/host.js';
import { runTurn } from '../src/agent/loop.js';
import { createApp } from '../src/server.js';
import type { SessionRecord } from '../src/types.js';

// ---------- 夹具 ----------

const VENDOR_LABELS: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  gemini: 'Gemini',
  deepseek: 'DeepSeek',
  glm: 'GLM',
  kimi: 'Kimi',
  qwen: 'Qwen',
  minimax: 'MiniMax',
};

/** 官方模型表里的一个厂商（带一条合法的解析规则，夹具不刷新）。 */
function vendor(id: string, models: ModelPriceEntry[]): ModelPriceVendor {
  return {
    id,
    label: VENDOR_LABELS[id] ?? id,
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
  };
}

/** 只含占位条目的 LiteLLM 副本：避免内置快照给真实型号兜底，让「LiteLLM 里没有这个型号」确定。 */
const PLACEHOLDER_LITELLM: LitellmEntry[] = [
  { key: 'anthropic/e2e-litellm-placeholder', provider: 'anthropic', input: 1, output: 2 },
];

/**
 * 写一份夹具数据，Host 构造时载入：官方模型表（v8）、手填值（标记预设迁移已做过，不让载入时改写它）、
 * LiteLLM 副本（缺省只含占位条目）。
 */
function writeData(
  home: string,
  options: {
    vendors: ModelPriceVendor[];
    custom?: Record<string, ModelPriceCustomEntry>;
    litellm?: LitellmEntry[];
  },
): void {
  writeFileSync(
    path.join(home, 'model-prices.json'),
    JSON.stringify({ version: MODEL_PRICE_TABLE_VERSION, vendors: options.vendors }, null, 2),
  );
  const custom: ModelPriceCustomTable = {
    version: MODEL_PRICE_CUSTOM_VERSION,
    revision: 1,
    presetMigrated: true,
    models: options.custom ?? {},
  };
  writeFileSync(path.join(home, 'model-prices-custom.json'), JSON.stringify(custom, null, 2));
  writeFileSync(
    path.join(home, 'model-prices-litellm.json'),
    JSON.stringify(
      {
        url: 'https://example.test/litellm.json',
        fetchedAt: '2026-12-14T00:00:00.000Z',
        entries: options.litellm ?? PLACEHOLDER_LITELLM,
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
 * 建一份临时环境：写数据文件 → 起假上游 → Host + REST → 建账号/分组 → 跑用例 → 清理。
 * configure 在建好账号之后调用，用于设交接策略、路由候选与压缩阈值。
 */
async function withFixture(
  options: {
    label: string;
    vendors: ModelPriceVendor[];
    custom?: Record<string, ModelPriceCustomEntry>;
    litellm?: LitellmEntry[];
    kind?: 'anthropic' | 'openai' | 'openai-compatible';
    profile: {
      name?: string;
      models: string[];
      defaultModel: string;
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
  writeData(home, options);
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
  profileId?: string,
): Promise<ModelInfo> {
  const query = new URLSearchParams({ profileId: profileId ?? fixture.profileId, model });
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

/** 上下文长度未知时这一轮的错误文字：模型在官方模型表里 / 不在，两种补法各一句。 */
const missingInTable = (model: string) =>
  `模型 ${model} 的上下文长度未知，无法发送请求。请到「模型价格」页为这个模型手填「上下文长度」。`;
const missingOutOfTable = (model: string) =>
  `模型 ${model} 的上下文长度未知，无法发送请求。它不在官方模型表里，请到「模型价格」页刷新对应厂商的官方数据；官方页面上没有这个型号时无法使用（「模型价格」页没有这一行，手填不到）。`;

function assertNoContextWindow(info: ModelInfo): void {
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
}

// ---------- MODEL-23：取值顺序 ----------

test('[MODEL-23] 官方模型表里有这个模型名：能力接口给出上下文长度与来源 official（盖过 LiteLLM），占用分母等于它', async () => {
  await withFixture(
    {
      label: 'official',
      vendors: [
        vendor('anthropic', [
          {
            model: 'claude-sonnet-4-5',
            input: 1,
            output: 2,
            maxOutputTokens: 64_000,
            contextWindow: 300_000,
          },
        ]),
      ],
      litellm: [
        {
          key: 'anthropic/claude-sonnet-4-5',
          provider: 'anthropic',
          input: 9,
          output: 18,
          maxOutputTokens: 90_000,
          contextWindow: 900_000,
        },
      ],
      profile: {
        models: ['claude-sonnet-4-5'],
        defaultModel: 'claude-sonnet-4-5',
        groups: [
          {
            id: 'g-ctx',
            name: '上下文分组',
            models: ['claude-sonnet-4-5'],
            defaultModel: 'claude-sonnet-4-5',
          },
        ],
      },
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'claude-sonnet-4-5', 'g-ctx');
      assert.equal(info.contextWindow, 300_000, '能力接口没有用官方模型表的上下文长度');
      assert.equal(info.contextWindowSource, 'official');

      const { session, result } = await turn(fixture, { text: '[#official] 请回答', groupId: 'g-ctx' });
      assert.equal(result.reason, 'done', result.error);
      const context = await contextOf(fixture, session.id);
      assert.equal(context.contextWindow, 300_000, '占用分母不是官方模型表的值');
      assert.equal(requestsWith(fixture.captured, '[#official]').length, 1);
    },
  );
});

test('[MODEL-23] 价格页手填的上下文长度优先于官方（来源 custom），对所有账号与分组生效', async () => {
  await withFixture(
    {
      label: 'custom',
      vendors: [
        vendor('anthropic', [
          {
            model: 'claude-sonnet-4-5',
            input: 1,
            output: 2,
            maxOutputTokens: 64_000,
            contextWindow: 300_000,
          },
        ]),
      ],
      custom: { 'claude-sonnet-4-5': { contextWindow: 123_456 } },
      profile: {
        models: ['claude-sonnet-4-5'],
        defaultModel: 'claude-sonnet-4-5',
        groups: [
          {
            id: 'g-ctx',
            name: '上下文分组',
            models: ['claude-sonnet-4-5'],
            defaultModel: 'claude-sonnet-4-5',
          },
        ],
      },
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'claude-sonnet-4-5', 'g-ctx');
      assert.equal(info.contextWindow, 123_456, '手填值没有盖过官方值');
      assert.equal(info.contextWindowSource, 'custom');
      const { session, result } = await turn(fixture, { text: '[#custom] 请回答', groupId: 'g-ctx' });
      assert.equal(result.reason, 'done', result.error);
      assert.equal((await contextOf(fixture, session.id)).contextWindow, 123_456, '占用分母不是手填的值');

      // 手填值全局生效：同一账号的另一个分组、另一个账号看到的都是它。
      const other = await fixture.host.profiles.create({
        name: '另一个账号',
        kind: 'anthropic',
        baseUrl: fixture.baseUrl,
        apiKey: 'sk-other',
        models: ['claude-sonnet-4-5'],
        defaultModel: 'claude-sonnet-4-5',
      } as unknown as ProfileInput);
      for (const [groupId, profileId] of [
        [undefined, undefined],
        [undefined, other.id],
      ] as Array<[string | undefined, string | undefined]>) {
        const elsewhere = await capabilities(fixture, 'claude-sonnet-4-5', groupId, profileId);
        assert.equal(elsewhere.contextWindow, 123_456, `手填值没有对 ${profileId ?? '本账号'} 生效`);
        assert.equal(elsewhere.contextWindowSource, 'custom');
      }
    },
  );
});

test('[MODEL-23] 官方没有公布上下文长度时落到 LiteLLM（来源 litellm）；手填仍优先于 LiteLLM', async () => {
  await withFixture(
    {
      label: 'litellm',
      vendors: [
        vendor('anthropic', [
          { model: 'claude-haiku-4-5', input: 1, output: 2, maxOutputTokens: 64_000 },
          { model: 'claude-opus-4-5', input: 1, output: 2, maxOutputTokens: 64_000 },
        ]),
      ],
      custom: { 'claude-opus-4-5': { contextWindow: 250_000 } },
      litellm: [
        {
          key: 'anthropic/claude-haiku-4-5',
          provider: 'anthropic',
          input: 1,
          output: 2,
          maxOutputTokens: 64_000,
          contextWindow: 900_000,
        },
        {
          key: 'anthropic/claude-opus-4-5',
          provider: 'anthropic',
          input: 1,
          output: 2,
          maxOutputTokens: 64_000,
          contextWindow: 800_000,
        },
      ],
      profile: {
        models: ['claude-haiku-4-5', 'claude-opus-4-5'],
        defaultModel: 'claude-haiku-4-5',
        groups: [
          {
            id: 'g-ctx',
            name: '上下文分组',
            models: ['claude-haiku-4-5', 'claude-opus-4-5'],
            defaultModel: 'claude-haiku-4-5',
          },
        ],
      },
    },
    async (fixture) => {
      const fallback = await capabilities(fixture, 'claude-haiku-4-5', 'g-ctx');
      assert.equal(fallback.contextWindow, 900_000, '官方没有上下文长度时没有落到 LiteLLM');
      assert.equal(fallback.contextWindowSource, 'litellm');
      const first = await turn(fixture, { text: '[#litellm] 请回答', groupId: 'g-ctx' });
      assert.equal(first.result.reason, 'done', first.result.error);
      assert.equal((await contextOf(fixture, first.session.id)).contextWindow, 900_000);

      const manual = await capabilities(fixture, 'claude-opus-4-5', 'g-ctx');
      assert.equal(manual.contextWindow, 250_000, '手填值没有盖过 LiteLLM');
      assert.equal(manual.contextWindowSource, 'custom');
      const second = await turn(fixture, {
        text: '[#litellm-manual] 请回答',
        groupId: 'g-ctx',
        model: 'claude-opus-4-5',
      });
      assert.equal(second.result.reason, 'done', second.result.error);
      assert.equal((await contextOf(fixture, second.session.id)).contextWindow, 250_000);
    },
  );
});

test('[MODEL-23] 只按模型名查：手填值文件里只写名字是前缀的键不生效', async () => {
  await withFixture(
    {
      label: 'by-name',
      vendors: [
        vendor('anthropic', [
          {
            model: 'claude-sonnet-4-5',
            input: 1,
            output: 2,
            maxOutputTokens: 64_000,
            contextWindow: 300_000,
          },
          {
            model: 'claude-sonnet-4',
            input: 1,
            output: 2,
            maxOutputTokens: 64_000,
            contextWindow: 200_000,
          },
        ]),
      ],
      // claude-sonnet-4 是 claude-sonnet-4-5 的前缀：不能套用。
      custom: { 'claude-sonnet-4': { contextWindow: 50_000 } },
      profile: {
        models: ['claude-sonnet-4-5', 'claude-sonnet-4'],
        defaultModel: 'claude-sonnet-4-5',
        groups: [
          {
            id: 'g-ctx',
            name: '上下文分组',
            models: ['claude-sonnet-4-5', 'claude-sonnet-4'],
            defaultModel: 'claude-sonnet-4-5',
          },
        ],
      },
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'claude-sonnet-4-5', 'g-ctx');
      assert.equal(info.contextWindow, 300_000, '前缀键被当成了这个模型的上下文长度');
      assert.equal(info.contextWindowSource, 'official', '前缀键不应改变来源');
      const { session, result } = await turn(fixture, { text: '[#by-name] 请回答', groupId: 'g-ctx' });
      assert.equal(result.reason, 'done', result.error);
      assert.equal((await contextOf(fixture, session.id)).contextWindow, 300_000);

      // 手填值只作用于名字完全相同的那个型号。
      const own = await capabilities(fixture, 'claude-sonnet-4', 'g-ctx');
      assert.equal(own.contextWindow, 50_000);
      assert.equal(own.contextWindowSource, 'custom');
    },
  );
});

// ---------- MODEL-23：三处都没有 ----------

test('[MODEL-23] 三处都没有：表内型号与表外型号各有一种错误文案，这一轮在发出任何上游请求之前以出错结束', async () => {
  await withFixture(
    {
      label: 'unknown',
      vendors: [
        vendor('anthropic', [
          // 表内：单价与最大输出都有，只缺上下文长度；LiteLLM 副本里也没有它。
          { model: 'claude-haiku-4-5', input: 1, output: 2, maxOutputTokens: 64_000 },
        ]),
      ],
      litellm: [
        // 表外：LiteLLM 给出单价与最大输出，没有上下文长度。
        { key: 'zai/glm-4.6', provider: 'zai', input: 1, output: 2, maxOutputTokens: 64_000 },
      ],
      profile: {
        models: ['claude-haiku-4-5', 'glm-4.6'],
        defaultModel: 'claude-haiku-4-5',
        groups: [
          {
            id: 'g-ctx',
            name: '上下文分组',
            models: ['claude-haiku-4-5', 'glm-4.6'],
            defaultModel: 'claude-haiku-4-5',
          },
        ],
      },
    },
    async (fixture) => {
      const inTable = await turn(fixture, { text: '[#unknown-in] 请回答', groupId: 'g-ctx' });
      assert.equal(inTable.result.reason, 'error', '上下文长度未知的模型不能正常发送');
      assert.equal(inTable.result.error, missingInTable('claude-haiku-4-5'), '表内型号的错误文案不对');
      assert.equal(
        (inTable.result.error ?? '').includes('不在官方模型表里'),
        false,
        '表内型号的文案引用了表外型号的补法',
      );

      const outOfTable = await turn(fixture, {
        text: '[#unknown-out] 请回答',
        groupId: 'g-ctx',
        model: 'glm-4.6',
      });
      assert.equal(outOfTable.result.reason, 'error', '上下文长度未知的模型不能正常发送');
      assert.equal(outOfTable.result.error, missingOutOfTable('glm-4.6'), '表外型号的错误文案不对');
      assert.equal(
        (outOfTable.result.error ?? '').includes('手填「上下文长度」'),
        false,
        '表外型号的文案引用了表内型号的补法',
      );

      assert.equal(chatRequests(fixture.captured).length, 0, '上下文长度未知时仍然向上游发了请求');

      for (const model of ['claude-haiku-4-5', 'glm-4.6']) {
        assertNoContextWindow(await capabilities(fixture, model, 'g-ctx'));
      }
      // 另两项照常给出。
      const info = await capabilities(fixture, 'claude-haiku-4-5', 'g-ctx');
      assert.equal(info.maxOutputTokens, 64_000);
      assert.equal(info.maxOutputTokensSource, 'official');
    },
  );
});

test('[MODEL-23] 上游模型列表里的上下文字段不是来源', async () => {
  await withFixture(
    {
      label: 'list',
      vendors: [vendor('anthropic', [])],
      litellm: [{ key: 'zai/glm-4.6', provider: 'zai', input: 1, output: 2, maxOutputTokens: 64_000 }],
      profile: {
        models: ['glm-4.6'],
        defaultModel: 'glm-4.6',
        groups: [
          { id: 'g-ctx', name: '上下文分组', models: ['glm-4.6'], defaultModel: 'glm-4.6' },
        ],
      },
      modelsList: JSON.stringify({
        data: [
          {
            id: 'glm-4.6',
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

      const info = await capabilities(fixture, 'glm-4.6', 'g-ctx');
      assertNoContextWindow(info);
      assert.equal(info.maxOutputTokens, 64_000, '上游模型列表的 max_tokens 被当成了输出上限');

      const { result } = await turn(fixture, { text: '[#list] 请回答', groupId: 'g-ctx' });
      assert.equal(result.reason, 'error', '上游模型列表的上下文字段不应让未知模型变成可发送');
      assert.equal(result.error, missingOutOfTable('glm-4.6'));
      assert.equal(chatRequests(fixture.captured).length, 0);
    },
  );
});

// ---------- MODEL-12：映射过的模型按模型名取值 ----------

test('[MODEL-12] 映射过的模型按模型名取上下文长度：能力接口与占用分母用模型名的值，请求体用上游 id', async () => {
  await withFixture(
    {
      label: 'map',
      vendors: [
        vendor('deepseek', [
          {
            model: 'deepseek-v4-pro',
            input: 1,
            output: 2,
            maxOutputTokens: 384_000,
            contextWindow: 800_000,
          },
        ]),
        vendor('anthropic', [
          {
            model: 'claude-opus-4-5',
            input: 1,
            output: 2,
            maxOutputTokens: 128_000,
            contextWindow: 200_000,
          },
        ]),
      ],
      profile: {
        models: ['deepseek-v4-pro'],
        defaultModel: 'deepseek-v4-pro',
        groups: [
          {
            id: 'g-ctx',
            name: '中转',
            models: ['deepseek-v4-pro'],
            defaultModel: 'deepseek-v4-pro',
            modelMap: { 'deepseek-v4-pro': 'claude-opus-4-5' },
          },
        ],
      },
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'deepseek-v4-pro', 'g-ctx');
      assert.equal(info.contextWindow, 800_000, '能力接口没有按模型名取上下文长度');
      assert.equal(info.contextWindowSource, 'official');

      const { session, result } = await turn(fixture, { text: '[#map] 请回答', groupId: 'g-ctx' });
      assert.equal(result.reason, 'done', result.error);
      assert.equal((await contextOf(fixture, session.id)).contextWindow, 800_000, '占用分母不是模型名的值');
      const request = requestsWith(fixture.captured, '[#map]')[0]!;
      assert.equal(request.body.model, 'claude-opus-4-5', '请求体没有换成映射的上游 id');
    },
  );
});

// ---------- MODEL-25：显示、占用分母与自动压缩的触发点一致 ----------

test('[MODEL-25] 能力接口的值、占用分母、自动压缩的触发点用的是同一个值（20000 触发，1000000 不触发）', async () => {
  await withFixture(
    {
      label: 'same',
      vendors: [
        vendor('anthropic', [
          {
            model: 'claude-haiku-4-5',
            input: 1,
            output: 2,
            maxOutputTokens: 64_000,
            contextWindow: 20_000,
          },
          {
            model: 'claude-sonnet-4-5',
            input: 1,
            output: 2,
            maxOutputTokens: 64_000,
            contextWindow: 1_000_000,
          },
        ]),
      ],
      profile: {
        models: ['claude-haiku-4-5', 'claude-sonnet-4-5'],
        defaultModel: 'claude-haiku-4-5',
        groups: [
          {
            id: 'g-ctx',
            name: '上下文分组',
            models: ['claude-haiku-4-5', 'claude-sonnet-4-5'],
            defaultModel: 'claude-haiku-4-5',
          },
        ],
      },
    },
    async (fixture) => {
      const small = await capabilities(fixture, 'claude-haiku-4-5', 'g-ctx');
      const large = await capabilities(fixture, 'claude-sonnet-4-5', 'g-ctx');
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
        model: 'claude-sonnet-4-5',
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
        summaryRequests(fixture.captured).every((item) => item.body.model === 'claude-haiku-4-5'),
        '摘要请求用错了模型',
      );
    },
  );
});

test('[MODEL-25] 手填的上下文长度同样用于能力接口、占用分母与自动压缩的触发点', async () => {
  await withFixture(
    {
      label: 'same-custom',
      vendors: [
        vendor('anthropic', [
          {
            model: 'claude-sonnet-4-5',
            input: 1,
            output: 2,
            maxOutputTokens: 64_000,
            contextWindow: 1_000_000,
          },
        ]),
      ],
      custom: { 'claude-sonnet-4-5': { contextWindow: 20_000 } },
      profile: {
        models: ['claude-sonnet-4-5'],
        defaultModel: 'claude-sonnet-4-5',
        groups: [
          {
            id: 'g-ctx',
            name: '上下文分组',
            models: ['claude-sonnet-4-5'],
            defaultModel: 'claude-sonnet-4-5',
          },
        ],
      },
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'claude-sonnet-4-5', 'g-ctx');
      assert.equal(info.contextWindow, 20_000);
      assert.equal(info.contextWindowSource, 'custom');

      const { session, result } = await turn(fixture, {
        text: '[#same-custom] 请回答',
        groupId: 'g-ctx',
        history: turnsWithBigFirst(),
      });
      assert.equal(result.reason, 'done', result.error);
      assert.equal(
        (await contextOf(fixture, session.id)).contextWindow,
        20_000,
        '占用分母不是手填的值',
      );
      assert.equal(
        summaryRequests(fixture.captured).length,
        1,
        '没有按手填的 20000 触发自动压缩（官方值是 1000000，同一段历史本不该压缩）',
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
        vendors: [
          vendor('anthropic', [
            {
              model: 'claude-sonnet-4-5',
              input: 1,
              output: 2,
              maxOutputTokens: 64_000,
              contextWindow: 1_000_000,
            },
            // 备用模型：上下文长度由价格页手填。
            { model: 'claude-opus-4-5', input: 1, output: 2, maxOutputTokens: 64_000 },
          ]),
        ],
        custom: { 'claude-opus-4-5': { contextWindow: target.contextWindow } },
        profile: {
          models: ['claude-sonnet-4-5', 'claude-opus-4-5'],
          defaultModel: 'claude-sonnet-4-5',
          groups: [
            {
              id: 'g-main',
              name: '主分组',
              models: ['claude-sonnet-4-5'],
              defaultModel: 'claude-sonnet-4-5',
              // 主分组的 Key 全部停用：这一轮在发出请求前触发交接。
              keys: [{ id: 'k-main', apiKey: 'sk-main', disabled: true }],
              fallbackGroupIds: ['g-backup'],
            },
            {
              id: 'g-backup',
              name: '备用分组',
              models: ['claude-opus-4-5'],
              defaultModel: 'claude-opus-4-5',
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
          model: 'claude-sonnet-4-5',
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
          switched.some((item) => item.body.model === 'claude-opus-4-5'),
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
      vendors: [
        vendor('anthropic', [
          // 候选之一：单价与最大输出有，上下文长度三处都没有。
          { model: 'claude-haiku-4-5', input: 1, output: 2, maxOutputTokens: 64_000 },
          {
            model: 'claude-sonnet-4-5',
            input: 1,
            output: 2,
            maxOutputTokens: 64_000,
            contextWindow: 1_000_000,
          },
        ]),
      ],
      profile: {
        models: ['claude-haiku-4-5', 'claude-sonnet-4-5'],
        defaultModel: 'claude-sonnet-4-5',
        groups: [
          {
            id: 'g-route-unknown',
            name: '未知通道',
            models: ['claude-haiku-4-5'],
            defaultModel: 'claude-haiku-4-5',
          },
          {
            id: 'g-route-known',
            name: '已知通道',
            models: ['claude-sonnet-4-5'],
            defaultModel: 'claude-sonnet-4-5',
          },
        ],
      },
      configure: (host, fixture) => {
        host.config.modelRouting = {
          preference: 'balanced',
          candidates: [
            { profileId: fixture.profileId, groupId: 'g-route-unknown', model: 'claude-haiku-4-5', tier: 'fast' },
            { profileId: fixture.profileId, groupId: 'g-route-known', model: 'claude-sonnet-4-5', tier: 'balanced' },
          ],
        };
      },
    },
    async (fixture) => {
      const { session, result } = await turn(fixture, {
        text: '[#route] 继续',
        model: 'claude-sonnet-4-5',
        groupId: 'g-route-known',
        autoRoute: true,
      });
      assert.equal(result.reason, 'done', result.error);
      const summary = await sessionOf(fixture, session.id);
      assert.equal(summary.route?.model, 'claude-sonnet-4-5', '路由选了上下文长度未知的候选');
      const reason = String(summary.route?.reason ?? '');
      assert.match(reason, /上下文/, `路由决策说明没有写明排除原因：${reason}`);
      assert.match(reason, /claude-haiku-4-5/, `路由决策说明没有写出被排除的候选：${reason}`);
      const routed = requestsWith(fixture.captured, '[#route]');
      assert.ok(routed.length >= 1, '路由后的请求没有发出');
      assert.ok(
        routed.every((item) => item.body.model === 'claude-sonnet-4-5'),
        '上下文长度未知的候选仍被用来发了请求',
      );
    },
  );
});

// ---------- MODEL-26：200K ----------

test('[MODEL-26] 超过 200K 的模型能力接口带 longContext（提示长度档阈值、时间段档标记），不超过的没有', async () => {
  const models = [
    'claude-sonnet-4-5',
    'deepseek-v4-pro',
    'claude-opus-4-5',
    'claude-haiku-4-5',
    'claude-opus-4-1',
  ];
  await withFixture(
    {
      label: 'choice',
      vendors: [
        vendor('anthropic', [
          {
            // 三档提示长度：阈值取第一个 from > 0 的档。
            model: 'claude-sonnet-4-5',
            tiers: [
              { kind: 'prompt', id: 'prompt:0', from: 0, to: 200_000, rates: { input: 1, output: 2 } },
              { kind: 'prompt', id: 'prompt:200000', from: 200_000, to: 512_000, rates: { input: 2, output: 4 } },
              { kind: 'prompt', id: 'prompt:512000', from: 512_000, rates: { input: 4, output: 8 } },
            ],
            maxOutputTokens: 64_000,
            contextWindow: 1_000_000,
          },
          {
            model: 'claude-opus-4-5',
            input: 1,
            output: 2,
            maxOutputTokens: 64_000,
            contextWindow: 1_000_000,
          },
          { model: 'claude-haiku-4-5', input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 200_000 },
          { model: 'claude-opus-4-1', input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 128_000 },
        ]),
        vendor('deepseek', [
          {
            // 时间段档：高峰 / 低谷。
            model: 'deepseek-v4-pro',
            tiers: [
              {
                kind: 'time',
                id: 'time:peak',
                label: '高峰',
                timezone: 'UTC',
                windows: [
                  { start: '01:00', end: '04:00' },
                  { start: '06:00', end: '10:00' },
                ],
                weekdays: [1, 2, 3, 4, 5],
                rates: { input: 2, output: 4 },
              },
              {
                kind: 'time',
                id: 'time:offpeak',
                label: '低谷',
                timezone: 'UTC',
                otherwise: true,
                rates: { input: 1, output: 2 },
              },
            ],
            maxOutputTokens: 64_000,
            contextWindow: 1_000_000,
          },
        ]),
      ],
      profile: {
        models,
        defaultModel: 'claude-sonnet-4-5',
        groups: [{ id: 'g-ctx', name: '上下文分组', models, defaultModel: 'claude-sonnet-4-5' }],
      },
    },
    async (fixture) => {
      const promptTiers = await capabilities(fixture, 'claude-sonnet-4-5', 'g-ctx');
      assert.deepEqual(
        promptTiers.longContext,
        { threshold: 200_000 },
        `提示长度档的阈值不对：${JSON.stringify(promptTiers.longContext)}`,
      );

      const timeTiers = await capabilities(fixture, 'deepseek-v4-pro', 'g-ctx');
      assert.deepEqual(
        timeTiers.longContext,
        { timeTiers: true },
        `时间段档的标记不对：${JSON.stringify(timeTiers.longContext)}`,
      );

      const plain = await capabilities(fixture, 'claude-opus-4-5', 'g-ctx');
      assert.deepEqual(
        plain.longContext,
        {},
        `超过 200K、没有分档的模型应带不带阈值与时间档标记的 longContext：${JSON.stringify(plain.longContext)}`,
      );

      for (const model of ['claude-haiku-4-5', 'claude-opus-4-1']) {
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

test('[MODEL-26] 会话选 200K：占用分母与自动压缩按 200000；不设或为 true 按来源值；分组默认；不发 context-1m 的 beta 头', async () => {
  await withFixture(
    {
      label: 'choice-use',
      vendors: [
        vendor('anthropic', [
          {
            model: 'claude-sonnet-4-5',
            tiers: [
              { kind: 'prompt', id: 'prompt:0', from: 0, to: 150_000, rates: { input: 1, output: 2 } },
              { kind: 'prompt', id: 'prompt:150000', from: 150_000, rates: { input: 2, output: 8 } },
            ],
            maxOutputTokens: 64_000,
            contextWindow: 1_000_000,
          },
        ]),
      ],
      profile: {
        models: ['claude-sonnet-4-5'],
        defaultModel: 'claude-sonnet-4-5',
        groups: [
          {
            id: 'g-ctx',
            name: '上下文分组',
            models: ['claude-sonnet-4-5'],
            defaultModel: 'claude-sonnet-4-5',
          },
          {
            id: 'g-ctx-200k',
            name: '默认 200K 分组',
            models: ['claude-sonnet-4-5'],
            defaultModel: 'claude-sonnet-4-5',
            longContext: false,
          },
        ],
      },
      configure: (host) => {
        // 阈值取设置允许的下限 0.5，让同一段历史在小分母下触发、在大分母下不触发。
        host.config.context = { ...DEFAULT_CONTEXT_SETTINGS, autoCompactThreshold: 0.5 };
      },
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'claude-sonnet-4-5', 'g-ctx');
      assert.equal(info.contextWindow, 1_000_000);
      assert.deepEqual(info.longContext, { threshold: 150_000 });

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
