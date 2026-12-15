// 第三方汇总数据（LiteLLM）验收测试（product/features/third-party-model-data.md：MODEL-33…37）。
//
// 当前行为：
// - 条目映射（MODEL-33）：只用 mode === 'chat' 且 litellm_provider 属于自有渠道（anthropic、openai、
//   gemini、deepseek、zai、moonshot、qwencloud、dashscope、minimax）的条目；键去掉渠道前缀后是合法
//   模型名。渠道与型号不是同一家厂商的条目不收（qwencloud / dashscope 渠道里的 deepseek、glm、kimi 型号）。
//   输入/输出单价必须成对（美元/token × 1e6）；缓存读优先 cache_read、其次 explicit_cache_read；
//   缓存写取 5 分钟；分段价 tiered_pricing 只取前两档，写成 tiers（prompt:0 = 第一档，
//   prompt:<range[0]> = 第二档且没有上限）；max_input_tokens 与 max_output_tokens 只收正整数；
//   source 只收 http(s)。1 小时缓存写、deprecation_date、max_tokens、思考档位都不收。
// - 取值顺序与匹配（MODEL-34）：单价、缓存单价、最大输出、上下文长度各自逐字段按 价格页手填 → 官方模型表
//   → LiteLLM 取，先取到的生效；官方模型表里没有这个型号时整条用 LiteLLM、没有手填值。查 LiteLLM 的候选是
//   裸名等于模型名三种写法（原名、去日期、去 -latest，忽略大小写）的自有渠道条目；官方表里有这个型号时
//   只限它所属厂商的渠道；候选多于一条时按键完全相同、裸名等于模型名本身、渠道顺序取第一条；
//   不按前缀借、不跨厂商借。
// - 三处都没有（MODEL-35）：单价、上下文长度、最大输出任一项未知都不能发送，错误文案按模型在不在
//   官方模型表里分两种；缓存单价缺失不影响发送。
// - 取数与更新（MODEL-36）：刷新厂商时先拉 LiteLLM 再抓官方页面；本地副本写进数据目录
//   model-prices-litellm.json（没有版本号）；拉不到或解析出 0 条时沿用已有副本，预览写明原因与副本日期；
//   没有本地副本时用内置快照；LiteLLM 数据不写进官方模型表。
// - 来源可见（MODEL-37）：能力接口与价格接口标出来源（手填 custom / 官方 / litellm）；
//   GET /api/model-prices/litellm?vendorId= 给出这个厂商的型号在 LiteLLM 里查到的条目。
//
// 只通过公开入口断言：model/index.js 的导出（命名空间 import，缺失时是「功能未实现」而不是整份文件加载失败）、
// Host + Fastify 路由、runTurn。LiteLLM 的内容由测试自己写进临时数据目录，或由本地回环 HTTP 服务提供；
// 刷新时拦截发给 LiteLLM 取数地址的 fetch，不发真实网络请求。数据文件版本用 MODEL_PRICE_TABLE_VERSION。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type {
  LitellmEntry,
  LitellmTable,
  ModelInfo,
  ModelPriceCustomEntry,
  ModelPriceEntry,
  ModelPriceInfo,
  ModelPricePreview,
  ModelPriceTable,
  ModelPriceTier,
  ModelPriceVendor,
  ProfileInput,
  PromptPriceTier,
  ProviderKind,
  UnitPrice,
} from '@tandem/protocol';
import { MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import { runTurn } from '../src/agent/loop.js';
import { Host as HostClass } from '../src/host.js';
import * as modelModule from '../src/model/index.js';
import { createApp } from '../src/server.js';

// 契约新加的入口用命名空间 import 取：实现前缺失时给「功能未实现」，不让整份测试加载失败。
type Price = {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite5m?: number;
  cacheWrite1h?: number;
  tiers?: ModelPriceTier[];
};
type PriceHit = { source: 'custom' | 'official' | 'litellm' | 'demo'; vendor?: string; price: Price };
type OutputLimit = { maxOutputTokens: number; source: 'custom' | 'official' | 'litellm' | 'demo' };
type ContextWindow = { contextWindow: number; source: 'custom' | 'official' | 'litellm' | 'demo' };
type RefreshResult = { url: string; fetchedAt: string; error?: string };

function need(name: string): (...args: any[]) => any {
  const value = (modelModule as unknown as Record<string, unknown>)[name];
  assert.equal(typeof value, 'function', `功能未实现：../src/model/index.js 没有导出 ${name}`);
  return value as (...args: any[]) => any;
}

const priceFor = (model: string): PriceHit | undefined => need('priceFor')(model) as PriceHit | undefined;
const parseLitellm = (raw: unknown): LitellmEntry[] => need('parseLitellm')(raw) as LitellmEntry[];
const litellmEntryFor = (model: string): LitellmEntry | undefined =>
  need('litellmEntryFor')(model) as LitellmEntry | undefined;
const missingPriceMessage = (model: string, inTable: boolean): string =>
  need('missingPriceMessage')(model, inTable) as string;
const refreshLitellm = (url?: string): Promise<RefreshResult> =>
  need('refreshLitellm')(url) as Promise<RefreshResult>;
const updateVendorConfig = (id: string, config: Record<string, unknown>) =>
  need('updateVendorConfig')(id, config);
const outputLimitFor = (model: string): OutputLimit | undefined =>
  need('outputLimitFor')(model) as OutputLimit | undefined;
const contextWindowFor = (model: string): ContextWindow | undefined =>
  need('contextWindowFor')(model) as ContextWindow | undefined;
const ratesFor = (price: Price, promptTokens: number, at: number): UnitPrice | undefined =>
  need('ratesFor')(price, promptTokens, at) as UnitPrice | undefined;

const LITELLM_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const LITELLM_FILE = 'model-prices-litellm.json';
/** 选档用的请求时刻：2026-12-14 12:00 UTC（周一）。 */
const AT = Date.UTC(2026, 11, 14, 12, 0, 0);

// ---------- 数据文件 / 夹具 ----------

function tempDir(label: string): string {
  return mkdtempSync(path.join(os.tmpdir(), `tandem-litellm-${label}-`));
}

function vendor(overrides: Partial<ModelPriceVendor> = {}): ModelPriceVendor {
  return {
    id: 'anthropic',
    label: 'Anthropic',
    source: 'https://example.test/pricing',
    updatedAt: '2026-12-14',
    rules: [],
    models: [],
    ...overrides,
  };
}

function writeOfficial(home: string, vendors: ModelPriceVendor[]): void {
  writeFileSync(
    path.join(home, 'model-prices.json'),
    JSON.stringify({ version: MODEL_PRICE_TABLE_VERSION, vendors }, null, 2),
  );
}

/** 手填值文件的格式版本（协议里的 MODEL_PRICE_CUSTOM_VERSION）。 */
const CUSTOM_FILE_VERSION = 1;

/** 手填值文件：带预设迁移标记，用例自己决定每个型号手填什么。 */
function writeCustom(home: string, models: Record<string, ModelPriceCustomEntry> = {}): void {
  writeFileSync(
    path.join(home, 'model-prices-custom.json'),
    JSON.stringify({ version: CUSTOM_FILE_VERSION, revision: 0, presetMigrated: true, models }, null, 2),
  );
}

function writeLitellm(
  home: string,
  entries: LitellmEntry[],
  patch: Partial<LitellmTable> = {},
): LitellmTable {
  const table: LitellmTable = {
    url: 'https://example.test/litellm.json',
    fetchedAt: '2026-12-14T00:00:00.000Z',
    entries,
    ...patch,
  };
  writeFileSync(path.join(home, LITELLM_FILE), JSON.stringify(table, null, 2));
  return table;
}

/** LiteLLM 本地副本里的一条：provider 默认取渠道前缀，便于构造同型号多条目。 */
function litellm(key: string, fields: Partial<Omit<LitellmEntry, 'key' | 'provider'>> = {}): LitellmEntry {
  const slash = key.lastIndexOf('/');
  return { key, provider: slash >= 0 ? key.slice(0, slash) : 'anthropic', ...fields };
}

/** 一份与断言无关的 LiteLLM 副本：避免内置快照给真实型号兜底，让「没有 LiteLLM 数据」确定。 */
const PLACEHOLDER_LITELLM = [litellm('anthropic/e2e-litellm-placeholder', { input: 1, output: 2 })];

type DataOptions = {
  vendors: ModelPriceVendor[];
  /** 手填值；缺省没有任何手填。 */
  custom?: Record<string, ModelPriceCustomEntry>;
  /** 数组：写本地副本；'invalid'：写一份读不出来的文件；缺省：没有本地副本（用内置快照）。 */
  litellm?: LitellmEntry[] | 'invalid';
  litellmTable?: Partial<LitellmTable>;
};

async function withData(
  label: string,
  options: DataOptions,
  run: (home: string) => Promise<void> | void,
): Promise<void> {
  const home = tempDir(label);
  try {
    writeOfficial(home, options.vendors);
    writeCustom(home, options.custom ?? {});
    if (options.litellm === 'invalid') {
      writeFileSync(path.join(home, LITELLM_FILE), '{ 这份 LiteLLM 副本读不出来');
    } else if (Array.isArray(options.litellm)) {
      writeLitellm(home, options.litellm, options.litellmTable);
    }
    need('loadModelPrices')(home);
    await run(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function officialEntry(
  model: string,
  rates: { input: number; output: number },
  extra: Partial<ModelPriceEntry> = {},
): ModelPriceEntry {
  return { model, ...rates, ...extra };
}

const RATE_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h'] as const;

function assertClose(actual: unknown, expected: number, message?: string): void {
  assert.equal(typeof actual, 'number', message ?? `不是数字：${String(actual)}`);
  assert.ok(
    Math.abs((actual as number) - expected) < 1e-9,
    `${message ?? ''} 期望 ${expected}，实际 ${String(actual)}`,
  );
}

/** 一组单价逐字段比较：期望里没有的字段必须缺省，有的字段按浮点近似比较。 */
function assertRates(actual: Partial<UnitPrice> | undefined, expected: Partial<UnitPrice>, message: string): void {
  for (const key of RATE_FIELDS) {
    const want = expected[key];
    if (want === undefined) {
      assert.equal(actual?.[key], undefined, `${message}：${key} 应缺省（实际 ${String(actual?.[key])}）`);
    } else {
      assertClose(actual?.[key], want, `${message}：${key}`);
    }
  }
}

function tierShape(tier: ModelPriceTier): Record<string, unknown> {
  const prompt = tier as PromptPriceTier;
  return { kind: prompt.kind, id: prompt.id, from: prompt.from, ...(prompt.to !== undefined ? { to: prompt.to } : {}) };
}

/** 提示长度档的结构（不含单价）。 */
function assertTierShape(actual: ModelPriceTier[] | undefined, expected: PromptPriceTier[], message: string): void {
  assert.ok(Array.isArray(actual), `${message}：没有 tiers`);
  assert.deepEqual(
    actual!.map(tierShape),
    expected.map(tierShape),
    `${message}：档位结构不对`,
  );
}

function readLitellmFile(home: string): LitellmTable | undefined {
  const file = path.join(home, LITELLM_FILE);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as LitellmTable) : undefined;
}

// ---------- 本地回环 HTTP / fetch 拦截 ----------

type Reply = { status: number; body: string; contentType?: string };

async function serve(
  pages: Record<string, Reply>,
  run: (baseUrl: string) => Promise<void>,
  onRequest?: (route: string) => void,
): Promise<void> {
  const server = http.createServer((req, res) => {
    const route = (req.url ?? '').split('?')[0] ?? '';
    onRequest?.(route);
    const reply = pages[route] ?? { status: 404, body: 'not found' };
    res.writeHead(reply.status, {
      'content-type': reply.contentType ?? 'text/plain; charset=utf-8',
    });
    res.end(reply.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const LITELLM_RAW = {
  'anthropic/claude-haiku-4-5': {
    mode: 'chat',
    litellm_provider: 'anthropic',
    input_cost_per_token: 2e-6,
    output_cost_per_token: 4e-6,
    max_input_tokens: 222_000,
    max_output_tokens: 33_333,
    source: 'https://example.test/litellm/refresh',
  },
  'azure/claude-opus-4-5': {
    mode: 'chat',
    litellm_provider: 'azure',
    input_cost_per_token: 1e-6,
    output_cost_per_token: 2e-6,
  },
  'anthropic/claude-opus-4-5': {
    mode: 'embedding',
    litellm_provider: 'anthropic',
    input_cost_per_token: 1e-6,
  },
};

/**
 * 拦截发给 LiteLLM 取数地址的 fetch（返回给定响应），其余地址交给真实 fetch。
 * 记录被拦截的地址：一次都没拦截到说明刷新没走全局 fetch，测试可能访问了公网，直接失败。
 */
async function withLiteLLMStub(
  reply: () => Reply,
  run: (seen: string[]) => Promise<void>,
  onFetch?: () => void,
): Promise<void> {
  const original = globalThis.fetch;
  const seen: string[] = [];
  globalThis.fetch = (async (input: unknown, init?: unknown) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : String((input as { url?: string }).url ?? input);
    if (url.includes('model_prices_and_context_window.json')) {
      seen.push(url);
      onFetch?.();
      const out = reply();
      return new Response(out.body, {
        status: out.status,
        headers: { 'content-type': out.contentType ?? 'application/json' },
      });
    }
    return (original as (a: unknown, b?: unknown) => Promise<Response>)(input, init);
  }) as typeof fetch;
  try {
    await run(seen);
  } finally {
    globalThis.fetch = original;
  }
}

/** 刷新路由（POST /api/model-prices/vendors/:id/refresh）：先拉 LiteLLM，再按规则抓官方页面；返回预览。 */
async function refreshViaRoute(home: string, id: string): Promise<ModelPricePreview> {
  const host = new HostClass(undefined, home, { remote: true });
  const app = await createApp(host);
  try {
    const res = await app.inject({
      method: 'POST',
      url: `/api/model-prices/vendors/${id}/refresh`,
      headers: { authorization: `Bearer ${host.config.token}` },
    });
    const body = res.json() as { error?: string; preview: ModelPricePreview };
    assert.equal(res.statusCode, 200, body.error ?? res.body);
    return body.preview;
  } finally {
    await app.close();
    host.accounts.close();
  }
}

function assertLitellmFetched(seen: string[]): void {
  assert.ok(
    seen.length >= 1,
    'LiteLLM 抓取没有经过全局 fetch：测试可能访问了公网，或实现改用了别的抓取方式',
  );
}

// ---------- Host / 假上游 ----------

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
  'data: {"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\n' +
  'data: [DONE]\n\n';

interface Captured {
  path: string;
  body: Record<string, any>;
}

type Fixture = {
  home: string;
  cwd: string;
  host: HostClass;
  app: Awaited<ReturnType<typeof createApp>>;
  baseUrl: string;
  profileId: string;
  groupId: string;
  captured: Captured[];
};

type GroupInput = {
  id?: string;
  name?: string;
  multiplier?: number;
};

async function withFixture(
  options: {
    label: string;
    vendors?: ModelPriceVendor[];
    custom?: Record<string, ModelPriceCustomEntry>;
    litellm?: LitellmEntry[];
    kind?: ProviderKind;
    models: string[];
    group?: GroupInput;
    respond?: (captured: Captured, attempt: number) => Reply;
  },
  run: (fixture: Fixture) => Promise<void>,
): Promise<void> {
  const home = tempDir(`host-${options.label}`);
  const cwd = tempDir(`host-${options.label}-cwd`);
  writeOfficial(home, options.vendors ?? []);
  writeCustom(home, options.custom ?? {});
  if (options.litellm) writeLitellm(home, options.litellm);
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
      const entry: Captured = { path: (req.url ?? '').split('?')[0] ?? '', body };
      captured.push(entry);
      if (entry.path.endsWith('/models')) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{"error":"not found"}');
        return;
      }
      const attempt = captured.filter((item) => !item.path.endsWith('/models')).length;
      let out: Reply;
      try {
        out =
          options.respond?.(entry, attempt) ??
          ({
            status: 200,
            body: options.kind === 'anthropic' || !options.kind ? anthropicOk() : OPENAI_OK,
            contentType: 'text/event-stream',
          } satisfies Reply);
      } catch (err) {
        out = { status: 500, body: JSON.stringify({ error: (err as Error).message }) };
      }
      res.writeHead(out.status, { 'content-type': out.contentType ?? 'application/json' });
      res.end(out.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const host = new HostClass(undefined, home, { remote: true });
  const app = await createApp(host);
  try {
    const groupId = options.group?.id ?? 'g-litellm';
    const model = options.models[0]!;
    const profile = await host.profiles.create({
      name: 'LiteLLM 验收账号',
      kind: options.kind ?? 'anthropic',
      baseUrl,
      apiKey: 'sk-litellm-account',
      models: options.models,
      defaultModel: model,
      groups: [
        {
          id: groupId,
          name: options.group?.name ?? 'LiteLLM 验收分组',
          apiKey: 'sk-litellm-group',
          models: options.models,
          defaultModel: model,
          ...(options.group?.multiplier !== undefined ? { multiplier: options.group.multiplier } : {}),
        },
      ],
    } as unknown as ProfileInput);
    await run({
      home,
      cwd,
      host,
      app,
      baseUrl,
      profileId: profile.id,
      groupId,
      captured,
    });
  } finally {
    await app.close();
    host.accounts.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function capabilities(fixture: Fixture, model: string): Promise<ModelInfo> {
  const query = new URLSearchParams({
    profileId: fixture.profileId,
    groupId: fixture.groupId,
    model,
  });
  const res = await fixture.app.inject({
    method: 'GET',
    url: `/api/models/capabilities?${query.toString()}`,
    headers: { authorization: `Bearer ${fixture.host.config.token}` },
  });
  assert.equal(res.statusCode, 200, res.body);
  return res.json() as ModelInfo;
}

async function prices(fixture: Fixture): Promise<Record<string, ModelPriceInfo>> {
  const query = new URLSearchParams({ profileId: fixture.profileId, groupId: fixture.groupId });
  const res = await fixture.app.inject({
    method: 'GET',
    url: `/api/models/prices?${query.toString()}`,
    headers: { authorization: `Bearer ${fixture.host.config.token}` },
  });
  assert.equal(res.statusCode, 200, res.body);
  return (res.json() as { prices: Record<string, ModelPriceInfo> }).prices;
}

async function litellmVendorView(fixture: Fixture, vendorId: string) {
  const res = await fixture.app.inject({
    method: 'GET',
    url: `/api/model-prices/litellm?vendorId=${encodeURIComponent(vendorId)}`,
    headers: { authorization: `Bearer ${fixture.host.config.token}` },
  });
  return { status: res.statusCode, json: res.json() as any };
}

async function turn(fixture: Fixture, options: { text: string; model?: string }) {
  const session = await fixture.host.createSession({
    cwd: fixture.cwd,
    profileId: fixture.profileId,
    groupId: fixture.groupId,
    model: options.model ?? undefined,
    permissionMode: 'default',
    title: 'LiteLLM 验收',
  });
  session.messages.push({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: options.text }],
    createdAt: Date.now(),
  });
  return runTurn(fixture.host, session);
}

function chatRequests(captured: Captured[]): Captured[] {
  return captured.filter((item) => !item.path.endsWith('/models'));
}

// ---------- 错误文案（逐字） ----------

function priceUnknownOutOfTable(model: string): string {
  return `模型 ${model} 的单价未知，无法发送请求。它不在官方模型表里，请到「模型价格」页刷新对应厂商的官方数据；官方页面上没有这个型号时无法使用（「模型价格」页没有这一行，手填不到）。`;
}

function contextUnknownOutOfTable(model: string): string {
  return `模型 ${model} 的上下文长度未知，无法发送请求。它不在官方模型表里，请到「模型价格」页刷新对应厂商的官方数据；官方页面上没有这个型号时无法使用（「模型价格」页没有这一行，手填不到）。`;
}

function outputUnknownOutOfTable(model: string): string {
  return `模型 ${model} 的单次输出上限未知，无法发送请求。它不在官方模型表里，请到「模型价格」页刷新对应厂商的官方数据；官方页面上没有这个型号时无法使用（「模型价格」页没有这一行，手填不到）。`;
}

function outputUnknownInTable(model: string): string {
  return `模型 ${model} 的单次输出上限未知，无法发送请求。请到「模型价格」页为这个模型手填「最大输出」。`;
}

function contextUnknownInTable(model: string): string {
  return `模型 ${model} 的上下文长度未知，无法发送请求。请到「模型价格」页为这个模型手填「上下文长度」。`;
}

// ========================================================================
// MODEL-33：条目映射
// ========================================================================

test('[MODEL-33] 只收 chat + 自有渠道的条目：单价成对、缓存价、上下文、最大输出与来源链接', () => {
  const entries = parseLitellm({
    'anthropic/claude-e2e-map': {
      mode: 'chat',
      litellm_provider: 'anthropic',
      input_cost_per_token: 3e-6,
      output_cost_per_token: 15e-6,
      cache_read_input_token_cost: 0.3e-6,
      cache_creation_input_token_cost: 3.75e-6,
      max_input_tokens: 200_000,
      max_output_tokens: 64_000,
      source: 'https://example.test/anthropic',
      // 以下都不收。
      cache_creation_input_token_cost_above_1hr: 6e-6,
      deprecation_date: '2027-01-01',
      max_tokens: 999,
      supports_reasoning: true,
    },
    'openai/gpt-e2e-explicit': {
      mode: 'chat',
      litellm_provider: 'openai',
      input_cost_per_token: 1e-6,
      output_cost_per_token: 2e-6,
      explicit_cache_read_input_token_cost: 0.1e-6,
      source: 'https://example.test/openai',
    },
    'minimax/e2e-minimax-zero': {
      mode: 'chat',
      litellm_provider: 'minimax',
      input_cost_per_token: 1e-6,
      output_cost_per_token: 2e-6,
      max_input_tokens: 0,
      max_output_tokens: 1.5,
    },
    // 非 chat。
    'anthropic/e2e-embedding': {
      mode: 'embedding',
      litellm_provider: 'anthropic',
      input_cost_per_token: 1e-6,
      output_cost_per_token: 2e-6,
    },
    // 非自有渠道。
    'azure/e2e-azure': {
      mode: 'chat',
      litellm_provider: 'azure',
      input_cost_per_token: 1e-6,
      output_cost_per_token: 2e-6,
    },
    // 去掉渠道前缀后不是合法模型名。
    'anthropic/bad model': {
      mode: 'chat',
      litellm_provider: 'anthropic',
      input_cost_per_token: 1e-6,
      output_cost_per_token: 2e-6,
    },
    // 只有一半单价：两个都不写。
    'anthropic/e2e-only-input': {
      mode: 'chat',
      litellm_provider: 'anthropic',
      input_cost_per_token: 1e-6,
    },
    // source 不是 http(s)：不写。
    'anthropic/e2e-ftp-source': {
      mode: 'chat',
      litellm_provider: 'anthropic',
      input_cost_per_token: 1e-6,
      output_cost_per_token: 2e-6,
      source: 'ftp://example.test/prices',
    },
  });

  assert.deepEqual(
    entries.map((entry) => entry.key),
    ['anthropic/claude-e2e-map', 'openai/gpt-e2e-explicit', 'minimax/e2e-minimax-zero', 'anthropic/e2e-only-input', 'anthropic/e2e-ftp-source'],
    '丢弃不该收的条目后，顺序应与文件里的键顺序一致',
  );

  const full = entries[0]!;
  assert.equal(full.key, 'anthropic/claude-e2e-map');
  assert.equal(full.provider, 'anthropic');
  assertClose(full.input, 3, '输入单价没有按美元/token × 1e6');
  assertClose(full.output, 15, '输出单价没有按美元/token × 1e6');
  assertClose(full.cacheRead, 0.3, '缓存读单价没有映射');
  assertClose(full.cacheWrite5m, 3.75, '缓存写（5 分钟）单价没有映射');
  assert.equal(full.contextWindow, 200_000);
  assert.equal(full.maxOutputTokens, 64_000);
  assert.equal(full.source, 'https://example.test/anthropic');
  assert.deepEqual(
    Object.keys(full).sort(),
    ['cacheRead', 'cacheWrite5m', 'contextWindow', 'input', 'key', 'maxOutputTokens', 'output', 'provider', 'source'],
    '1 小时缓存写、deprecation_date、max_tokens、思考档位等不该收进条目',
  );

  const explicit = entries[1]!;
  assertClose(explicit.cacheRead, 0.1, '没有回落到 explicit_cache_read_input_token_cost');
  assert.equal(explicit.cacheWrite5m, undefined);
  assert.equal(explicit.contextWindow, undefined);
  assert.equal(explicit.maxOutputTokens, undefined);

  const zero = entries[2]!;
  assert.equal(zero.contextWindow, undefined, 'max_input_tokens 不是正整数时不应写入');
  assert.equal(zero.maxOutputTokens, undefined, 'max_output_tokens 不是正整数时不应写入');

  const half = entries[3]!;
  assert.equal(half.input, undefined, '只有输入单价时不应写入输入价');
  assert.equal(half.output, undefined, '只有输入单价时不应写入输出价');

  const ftp = entries[4]!;
  assert.equal(ftp.source, undefined, '非 http(s) 的来源链接不应写入');

  // 非对象输入没有条目。
  assert.deepEqual(parseLitellm(null), []);
  assert.deepEqual(parseLitellm([]), []);
});

test('[MODEL-33] 渠道与型号不同家不收：qwencloud / dashscope 渠道里的 deepseek、glm、kimi 型号丢弃，自有渠道的同名型号照收', () => {
  const chat = (provider: string, input: number, output: number) => ({
    mode: 'chat',
    litellm_provider: provider,
    input_cost_per_token: input,
    output_cost_per_token: output,
  });
  const entries = parseLitellm({
    'qwencloud/deepseek-v4-flash': chat('qwencloud', 1e-6, 2e-6),
    'dashscope/deepseek-v4-flash': chat('dashscope', 1e-6, 2e-6),
    'qwencloud/glm-5.2': chat('qwencloud', 1e-6, 2e-6),
    'dashscope/glm-5.2': chat('dashscope', 1e-6, 2e-6),
    'qwencloud/kimi-k3': chat('qwencloud', 1e-6, 2e-6),
    'dashscope/kimi-k3': chat('dashscope', 1e-6, 2e-6),
    'deepseek/deepseek-v4-flash': chat('deepseek', 3e-6, 6e-6),
    'zai/glm-5.2': chat('zai', 3e-6, 6e-6),
    'moonshot/kimi-k3': chat('moonshot', 3e-6, 6e-6),
    'qwencloud/qwen-max': chat('qwencloud', 4e-6, 8e-6),
    'dashscope/qwen-plus': chat('dashscope', 5e-6, 10e-6),
  });

  assert.deepEqual(
    entries.map((entry) => entry.key),
    ['deepseek/deepseek-v4-flash', 'zai/glm-5.2', 'moonshot/kimi-k3', 'qwencloud/qwen-max', 'dashscope/qwen-plus'],
    '通义渠道里的别家型号应丢弃，自有渠道里的同名型号与通义自己的型号应保留',
  );
  assert.deepEqual(
    entries.map((entry) => entry.provider),
    ['deepseek', 'zai', 'moonshot', 'qwencloud', 'dashscope'],
  );
});

test('[MODEL-33] 分段价：tiered_pricing 的前两档写成 tiers（prompt:0 与 prompt:<range[0]>），上下文与最大输出相等也收', () => {
  const [tiered, top] = parseLitellm({
    'anthropic/e2e-tiered': {
      mode: 'chat',
      litellm_provider: 'anthropic',
      tiered_pricing: [
        {
          input_cost_per_token: 1e-6,
          output_cost_per_token: 2e-6,
          cache_read_input_token_cost: 0.2e-6,
          cache_creation_input_token_cost: 0.5e-6,
          range: [0, 200_000],
        },
        {
          input_cost_per_token: 3e-6,
          output_cost_per_token: 6e-6,
          cache_read_input_token_cost: 0.6e-6,
          cache_creation_input_token_cost: 1.5e-6,
          range: [200_000, 1_000_000],
        },
      ],
      max_input_tokens: 128_000,
      max_output_tokens: 128_000,
    },
    'anthropic/e2e-tiered-top': {
      mode: 'chat',
      litellm_provider: 'anthropic',
      input_cost_per_token: 4e-6,
      output_cost_per_token: 8e-6,
      tiered_pricing: [
        { input_cost_per_token: 1e-6, output_cost_per_token: 2e-6, range: [0, 100_000] },
        { input_cost_per_token: 5e-6, output_cost_per_token: 10e-6, range: [100_000, 200_000] },
      ],
    },
  });

  // 顶层没有成对单价：取第一档；缓存价同理。
  assertRates(tiered!, { input: 1, output: 2, cacheRead: 0.2, cacheWrite5m: 0.5 }, '无分档单价');
  const expected: PromptPriceTier[] = [
    { kind: 'prompt', id: 'prompt:0', from: 0, to: 200_000, rates: { input: 1, output: 2, cacheRead: 0.2, cacheWrite5m: 0.5 } },
    { kind: 'prompt', id: 'prompt:200000', from: 200_000, rates: { input: 3, output: 6, cacheRead: 0.6, cacheWrite5m: 1.5 } },
  ];
  assertTierShape(tiered!.tiers, expected, 'tiered');
  assertRates(tiered!.tiers![0]!.rates, expected[0]!.rates, 'prompt:0');
  assertRates(tiered!.tiers![1]!.rates, expected[1]!.rates, 'prompt:200000');
  assert.equal(tiered!.contextWindow, 128_000);
  assert.equal(tiered!.maxOutputTokens, 128_000, '最大输出与上下文相等也应写入');

  // 顶层有成对单价：用顶层；prompt:0 与无分档单价是同一组值，第二档取 tiered_pricing 的第二档。
  assertRates(top!, { input: 4, output: 8 }, '顶层单价');
  const expectedTop: PromptPriceTier[] = [
    { kind: 'prompt', id: 'prompt:0', from: 0, to: 100_000, rates: { input: 4, output: 8 } },
    { kind: 'prompt', id: 'prompt:100000', from: 100_000, rates: { input: 5, output: 10 } },
  ];
  assertTierShape(top!.tiers, expectedTop, 'tiered-top');
  assertRates(top!.tiers![0]!.rates, expectedTop[0]!.rates, 'prompt:0');
  assertRates(top!.tiers![1]!.rates, expectedTop[1]!.rates, 'prompt:100000');
});

// ========================================================================
// MODEL-34：取值顺序与匹配
// ========================================================================

test('[MODEL-34] 单价逐字段按顺序取：价格页手填 → 官方模型表 → LiteLLM', async () => {
  const vendors = [
    vendor({ models: [officialEntry('claude-sonnet-4-5', { input: 2, output: 4 }, { cacheRead: 0.1 })] }),
  ];
  const litellmEntries = [
    litellm('anthropic/claude-sonnet-4-5', { input: 9, output: 18, cacheRead: 0.3, cacheWrite5m: 0.5 }),
    litellm('anthropic/claude-haiku-4-5', { input: 5, output: 10 }),
  ];

  await withData('price-order', { vendors, litellm: litellmEntries }, () => {
    // 官方有条目：input/output 与官方已有的缓存读用官方的，官方没有的缓存写 5m 补 LiteLLM 的。
    const official = priceFor('claude-sonnet-4-5');
    assert.equal(official?.source, 'official');
    assert.equal(official?.vendor, 'anthropic');
    assertRates(official?.price, { input: 2, output: 4, cacheRead: 0.1, cacheWrite5m: 0.5 }, '官方有条目');

    // 官方没有这个型号：整条用 LiteLLM。
    const fallback = priceFor('claude-haiku-4-5');
    assert.equal(fallback?.source, 'litellm');
    assert.equal(fallback?.vendor, 'anthropic');
    assertRates(fallback?.price, { input: 5, output: 10 }, '只有 LiteLLM');

    // 没有任何条目：未知，不借用相近型号。
    assert.equal(priceFor('claude-opus-4-5'), undefined);
  });

  await withData(
    'price-order-manual',
    { vendors, litellm: litellmEntries, custom: { 'claude-sonnet-4-5': { input: 7 } } },
    () => {
      const manual = priceFor('claude-sonnet-4-5');
      assert.equal(manual?.source, 'custom', 'input 或 output 有手填时来源是手填');
      assertRates(manual?.price, { input: 7, output: 4, cacheRead: 0.1, cacheWrite5m: 0.5 }, '手填输入单价');
    },
  );
});

test('[MODEL-34] 官方模型表里没有这个型号：整条用 LiteLLM，手填值文件里给它写的值不生效', async () => {
  const tiers: PromptPriceTier[] = [
    { kind: 'prompt', id: 'prompt:0', from: 0, to: 256_000, rates: { input: 5, output: 10 } },
    { kind: 'prompt', id: 'prompt:256000', from: 256_000, rates: { input: 15, output: 30 } },
  ];
  await withData(
    'litellm-only',
    {
      vendors: [vendor()],
      litellm: [litellm('anthropic/claude-opus-4-5', { input: 5, output: 10, tiers })],
      // 表外型号不能在价格页手填：文件里有也当作没有。
      custom: { 'claude-opus-4-5': { input: 99, tiers: { 'prompt:0': { input: 88 } } } },
    },
    () => {
      const hit = priceFor('claude-opus-4-5');
      assert.equal(hit?.source, 'litellm');
      assert.equal(hit?.vendor, 'anthropic');
      assertTierShape(hit?.price.tiers, tiers, '只有 LiteLLM');
      assertRates(ratesFor(hit!.price, 1, AT), { input: 5, output: 10 }, '第一档');
      assertRates(ratesFor(hit!.price, 300_000, AT), { input: 15, output: 30 }, '第二档');
    },
  );
});

test('[MODEL-34] 三种写法与大小写：原名、去日期后缀、去 -latest；不反向按前缀借', async () => {
  await withData(
    'names',
    {
      vendors: [vendor()],
      litellm: [
        litellm('anthropic/e2e-exact', { input: 1, output: 2 }),
        litellm('anthropic/e2e-dated', { input: 2, output: 4 }),
        litellm('anthropic/e2e-date-only-20251214', { input: 2, output: 4 }),
        litellm('anthropic/e2e-latest-base', { input: 3, output: 6 }),
        litellm('anthropic/e2e-cased', { input: 4, output: 8 }),
      ],
    },
    () => {
      assert.equal(litellmEntryFor('e2e-exact')?.key, 'anthropic/e2e-exact', '原名没有命中');
      assert.equal(
        litellmEntryFor('e2e-dated-20251214')?.key,
        'anthropic/e2e-dated',
        '带日期后缀的模型名没有命中去掉日期的条目',
      );
      assert.equal(
        litellmEntryFor('e2e-latest-base-latest')?.key,
        'anthropic/e2e-latest-base',
        '带 -latest 的模型名没有命中基础名条目',
      );
      assert.equal(litellmEntryFor('E2E-CASED')?.key, 'anthropic/e2e-cased', '模型名与条目的裸名都应忽略大小写');
      assert.equal(
        litellmEntryFor('e2e-date-only'),
        undefined,
        '模型名不带日期时不应反向借用带日期的条目（不按前缀借）',
      );
    },
  );
});

test('[MODEL-34] 同型号多条目：键相同 > 裸名即模型名 > 渠道顺序', async () => {
  await withData(
    'pick',
    {
      vendors: [vendor()],
      litellm: [
        litellm('anthropic/e2e-pick-exact', { input: 1, output: 2 }),
        litellm('e2e-pick-exact', { input: 9, output: 9 }),
        litellm('anthropic/e2e-pick-date', { input: 3, output: 6 }),
        litellm('anthropic/e2e-pick-date-20251214', { input: 4, output: 8 }),
        litellm('openai/e2e-pick-channel', { input: 5, output: 10 }),
        litellm('anthropic/e2e-pick-channel', { input: 6, output: 12 }),
      ],
    },
    () => {
      assert.equal(
        litellmEntryFor('e2e-pick-exact')?.key,
        'e2e-pick-exact',
        '键与模型名完全相同的条目应优先于带渠道前缀的条目',
      );
      assert.equal(
        litellmEntryFor('e2e-pick-date-20251214')?.key,
        'anthropic/e2e-pick-date-20251214',
        '裸名等于模型名本身（不是去日期变体）的条目应优先',
      );
      assert.equal(
        litellmEntryFor('e2e-pick-channel')?.key,
        'anthropic/e2e-pick-channel',
        '其余条件相同时应按渠道顺序取（anthropic 在 openai 之前）',
      );
    },
  );
});

test('[MODEL-34] 渠道范围：官方表里的型号只限它所属厂商的渠道；不跨厂商借', async () => {
  await withData(
    'scope',
    {
      vendors: [
        vendor({ id: 'anthropic', models: [officialEntry('e2e-scope-a', { input: 1, output: 2 })] }),
        vendor({ id: 'openai', label: 'OpenAI', models: [officialEntry('e2e-scope-o', { input: 1, output: 2 })] }),
        vendor({ id: 'glm', label: '智谱', models: [officialEntry('e2e-scope-g', { input: 1, output: 2 })] }),
        vendor({ id: 'kimi', label: 'Kimi', models: [officialEntry('e2e-scope-k', { input: 1, output: 2 })] }),
        vendor({ id: 'qwen', label: '通义', models: [officialEntry('e2e-scope-q', { input: 1, output: 2 })] }),
        vendor({ id: 'minimax', label: 'MiniMax', models: [officialEntry('e2e-scope-m', { input: 1, output: 2 })] }),
      ],
      litellm: [
        litellm('openai/e2e-scope-a', { input: 1, output: 2 }),
        litellm('anthropic/e2e-scope-a', { input: 1, output: 2 }),
        litellm('openai/e2e-scope-o', { input: 1, output: 2 }),
        litellm('zai/e2e-scope-g', { input: 1, output: 2 }),
        litellm('moonshot/e2e-scope-k', { input: 1, output: 2 }),
        litellm('dashscope/e2e-scope-q', { input: 1, output: 2 }),
        litellm('qwencloud/e2e-scope-q', { input: 1, output: 2 }),
        litellm('minimax/e2e-scope-m', { input: 1, output: 2 }),
      ],
    },
    () => {
      assert.equal(litellmEntryFor('e2e-scope-a')?.key, 'anthropic/e2e-scope-a', 'Anthropic 的型号不应取 OpenAI 渠道的条目');
      assert.equal(litellmEntryFor('e2e-scope-o')?.key, 'openai/e2e-scope-o');
      assert.equal(litellmEntryFor('e2e-scope-g')?.key, 'zai/e2e-scope-g', 'GLM 对应 zai 渠道');
      assert.equal(litellmEntryFor('e2e-scope-k')?.key, 'moonshot/e2e-scope-k', 'Kimi 对应 moonshot 渠道');
      assert.equal(
        litellmEntryFor('e2e-scope-q')?.key,
        'qwencloud/e2e-scope-q',
        '通义对应 qwencloud 与 dashscope，按渠道顺序取 qwencloud',
      );
      assert.equal(litellmEntryFor('e2e-scope-m')?.key, 'minimax/e2e-scope-m');
    },
  );
});

test('[MODEL-34] 不按前缀借、不跨厂商借；官方表里没有的型号可在全部自有渠道里匹配', async () => {
  await withData(
    'borrow',
    {
      vendors: [
        vendor({
          id: 'anthropic',
          models: [
            officialEntry('e2e-no-prefix', { input: 1, output: 2 }),
            officialEntry('e2e-no-cross', { input: 1, output: 2 }),
          ],
        }),
      ],
      litellm: [
        litellm('anthropic/e2e-no-prefix-pro', { input: 9, output: 9 }),
        litellm('openai/e2e-no-cross', { input: 8, output: 8 }),
        litellm('moonshot/e2e-unlisted', { input: 3, output: 6 }),
      ],
    },
    () => {
      assert.equal(litellmEntryFor('e2e-no-prefix'), undefined, '不应把前缀更长的条目借给官方表里的型号');
      assert.equal(litellmEntryFor('e2e-no-cross'), undefined, '不应跨厂商借用条目');
      assert.equal(
        litellmEntryFor('e2e-unlisted')?.key,
        'moonshot/e2e-unlisted',
        '官方表里没有的型号应能在全部自有渠道里匹配',
      );
    },
  );
});

test('[MODEL-34] 输出上限与上下文长度同样按 价格页手填 → 官方模型表 → LiteLLM 取，三处都没有就是未知', async () => {
  await withData(
    'fields',
    {
      vendors: [
        vendor({
          models: [
            { model: 'claude-haiku-4-5', input: 1, output: 2 },
            { model: 'claude-sonnet-4-5', input: 1, output: 2, maxOutputTokens: 40_000, contextWindow: 200_000 },
            { model: 'claude-opus-4-5', input: 1, output: 2, maxOutputTokens: 40_000, contextWindow: 200_000 },
          ],
        }),
      ],
      litellm: [
        litellm('anthropic/claude-haiku-4-5', {
          input: 1,
          output: 2,
          maxOutputTokens: 50_000,
          contextWindow: 300_000,
        }),
        litellm('anthropic/claude-sonnet-4-5', {
          input: 1,
          output: 2,
          maxOutputTokens: 90_000,
          contextWindow: 900_000,
        }),
        litellm('anthropic/claude-opus-4-5', {
          input: 1,
          output: 2,
          maxOutputTokens: 90_000,
          contextWindow: 900_000,
        }),
      ],
      custom: { 'claude-opus-4-5': { maxOutputTokens: 12_000, contextWindow: 100_000 } },
    },
    () => {
      // 官方没有这一格：落到 LiteLLM。
      const limit = outputLimitFor('claude-haiku-4-5');
      assert.equal(limit?.maxOutputTokens, 50_000, '官方没有最大输出时应落到 LiteLLM');
      assert.equal(limit?.source, 'litellm');
      const context = contextWindowFor('claude-haiku-4-5');
      assert.equal(context?.contextWindow, 300_000, '官方没有上下文长度时应落到 LiteLLM');
      assert.equal(context?.source, 'litellm');

      // 官方有这一格：优先于 LiteLLM。
      assert.equal(outputLimitFor('claude-sonnet-4-5')?.source, 'official', '官方有条目时优先于 LiteLLM');
      assert.equal(outputLimitFor('claude-sonnet-4-5')?.maxOutputTokens, 40_000);
      assert.equal(contextWindowFor('claude-sonnet-4-5')?.source, 'official');
      assert.equal(contextWindowFor('claude-sonnet-4-5')?.contextWindow, 200_000);

      // 手填优先于官方。
      assert.equal(outputLimitFor('claude-opus-4-5')?.maxOutputTokens, 12_000);
      assert.equal(outputLimitFor('claude-opus-4-5')?.source, 'custom');
      assert.equal(contextWindowFor('claude-opus-4-5')?.contextWindow, 100_000);
      assert.equal(contextWindowFor('claude-opus-4-5')?.source, 'custom');

      // 三处都没有：未知，没有全局默认值。
      assert.equal(outputLimitFor('claude-fable-5-2'), undefined);
      assert.equal(contextWindowFor('claude-fable-5-2'), undefined);
    },
  );
});

// ========================================================================
// MODEL-35：三处都没有
// ========================================================================

test('[MODEL-35] 单价未知（表外型号）：发出上游请求之前报错，错误文案写明模型名与补法；价格接口不下发单价', async () => {
  const model = 'claude-opus-4-5';
  await withFixture(
    {
      label: 'no-price',
      vendors: [vendor({ models: [officialEntry('claude-sonnet-4-5', { input: 1, output: 2 })] })],
      // LiteLLM 里只有最大输出与上下文长度，没有成对单价：本轮只因单价未知而失败。
      litellm: [litellm(`anthropic/${model}`, { maxOutputTokens: 64_000, contextWindow: 200_000 })],
      models: [model],
    },
    async (fixture) => {
      const result = await turn(fixture, { text: '[#no-price] 请回答' });
      assert.equal(result.reason, 'error', '单价未知的模型不能发送');
      assert.equal(result.error, priceUnknownOutOfTable(model), '错误文案不是「不在官方模型表里」那一句');
      assert.equal(chatRequests(fixture.captured).length, 0, '单价未知时仍向上游发了请求');

      const priceMap = await prices(fixture);
      assert.equal(priceMap[model], undefined, '单价未知时价格接口不应下发单价');
    },
  );
});

test('[MODEL-35] 上下文长度未知（表外型号）：发出上游请求之前报错，错误文案写明模型名与补法', async () => {
  const model = 'claude-haiku-4-5';
  await withFixture(
    {
      label: 'no-context',
      vendors: [vendor({ models: [officialEntry('claude-sonnet-4-5', { input: 1, output: 2 })] })],
      // LiteLLM 里有单价与最大输出，没有上下文长度：本轮只因上下文长度未知而失败。
      litellm: [litellm(`anthropic/${model}`, { input: 1, output: 2, maxOutputTokens: 64_000 })],
      models: [model],
    },
    async (fixture) => {
      const result = await turn(fixture, { text: '[#no-context] 请回答' });
      assert.equal(result.reason, 'error', '上下文长度未知的模型不能发送');
      assert.equal(result.error, contextUnknownOutOfTable(model), '错误文案不是「不在官方模型表里」那一句');
      assert.equal(chatRequests(fixture.captured).length, 0, '上下文长度未知时仍向上游发了请求');

      const info = await capabilities(fixture, model);
      assert.equal(Object.hasOwn(info, 'contextWindow'), false, `未知时不应返回 contextWindow：${JSON.stringify(info)}`);
      assert.equal(Object.hasOwn(info, 'contextWindowSource'), false);
    },
  );
});

test('[MODEL-35] 最大输出未知（表外型号）：发出上游请求之前报错，错误文案写明模型名与补法', async () => {
  const model = 'claude-fable-5-2';
  await withFixture(
    {
      label: 'no-limit',
      vendors: [vendor({ models: [officialEntry('claude-sonnet-4-5', { input: 1, output: 2 })] })],
      // LiteLLM 里有单价与上下文长度，没有最大输出：本轮只因最大输出未知而失败。
      litellm: [litellm(`anthropic/${model}`, { input: 1, output: 2, contextWindow: 200_000 })],
      models: [model],
    },
    async (fixture) => {
      const result = await turn(fixture, { text: '[#no-limit] 请回答' });
      assert.equal(result.reason, 'error', '最大输出未知的模型不能发送');
      assert.equal(result.error, outputUnknownOutOfTable(model), '错误文案不是「不在官方模型表里」那一句');
      assert.equal(chatRequests(fixture.captured).length, 0, '最大输出未知时仍向上游发了请求');

      const info = await capabilities(fixture, model);
      assert.equal(Object.hasOwn(info, 'maxOutputTokens'), false, `未知时不应返回 maxOutputTokens：${JSON.stringify(info)}`);
      assert.equal(Object.hasOwn(info, 'maxOutputTokensSource'), false);
    },
  );
});

test('[MODEL-35] 表内型号三处都没有最大输出 / 上下文长度：报错文案是「到「模型价格」页手填这一格」那一句', async () => {
  const noLimit = 'claude-opus-4-5';
  const noContext = 'claude-sonnet-4-5';
  await withFixture(
    {
      label: 'in-table-unknown',
      vendors: [
        vendor({
          models: [
            // 官方没有最大输出，也没有上下文长度；LiteLLM 副本里没有这两个型号。
            { model: noLimit, input: 1, output: 2, contextWindow: 200_000 },
            { model: noContext, input: 1, output: 2, maxOutputTokens: 64_000 },
          ],
        }),
      ],
      litellm: PLACEHOLDER_LITELLM,
      models: [noLimit, noContext],
    },
    async (fixture) => {
      const limit = await turn(fixture, { text: '[#in-table-limit] 请回答', model: noLimit });
      assert.equal(limit.reason, 'error', '最大输出未知的模型不能发送');
      assert.equal(limit.error, outputUnknownInTable(noLimit), '错误文案不是「手填「最大输出」」那一句');

      const context = await turn(fixture, { text: '[#in-table-context] 请回答', model: noContext });
      assert.equal(context.reason, 'error', '上下文长度未知的模型不能发送');
      assert.equal(context.error, contextUnknownInTable(noContext), '错误文案不是「手填「上下文长度」」那一句');

      assert.equal(chatRequests(fixture.captured).length, 0, '未知时仍向上游发了请求');
    },
  );
});

test('[MODEL-35] 缓存单价缺失不影响发送', async () => {
  const model = 'claude-sonnet-4-5';
  await withFixture(
    {
      label: 'cache-missing',
      vendors: [
        vendor({
          models: [officialEntry(model, { input: 1, output: 2 }, { maxOutputTokens: 64_000, contextWindow: 100_000 })],
        }),
      ],
      litellm: PLACEHOLDER_LITELLM,
      models: [model],
    },
    async (fixture) => {
      const price = priceFor(model);
      assert.equal(price?.source, 'official');
      assert.equal(price?.price.cacheRead, undefined);
      assert.equal(price?.price.cacheWrite5m, undefined);

      const result = await turn(fixture, { text: '[#cache-missing] 请回答' });
      assert.equal(result.reason, 'done', result.error);
      assert.equal(chatRequests(fixture.captured).length, 1, '缓存单价缺失时不应阻止发送');
    },
  );
});

// ========================================================================
// MODEL-36：取数与更新
// ========================================================================

test('[MODEL-36] 刷新厂商时先拉 LiteLLM 再抓官方页面：写本地副本，官方数据照常更新，LiteLLM 不写进官方模型表', async () => {
  await withData(
    'refresh',
    {
      vendors: [vendor({ models: [officialEntry('claude-sonnet-4-5', { input: 1, output: 2 })] })],
      litellm: PLACEHOLDER_LITELLM,
    },
    async (home) => {
      const order: string[] = [];
      await serve(
        {
          '/pricing': {
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ models: [{ model: 'claude-sonnet-4-5', input: 3, output: 4 }] }),
          },
        },
        async (base) => {
          updateVendorConfig('anthropic', {
            source: `${base}/pricing`,
            rules: [{ type: 'json', url: `${base}/pricing`, path: 'models' }],
          });
          await withLiteLLMStub(
            () => ({ status: 200, body: JSON.stringify(LITELLM_RAW) }),
            async (seen) => {
              const preview = await refreshViaRoute(home, 'anthropic');
              assertLitellmFetched(seen);
              assert.ok(preview.litellm?.url.includes('model_prices_and_context_window.json'), '预览里没有 LiteLLM 的取数地址');
              assert.equal(typeof preview.litellm?.fetchedAt, 'string', '预览里没有 LiteLLM 副本的取数时间');
              assert.equal(preview.litellm?.error, undefined, `拉取 LiteLLM 不该失败：${preview.litellm?.error}`);

              const updated = preview.models.find((entry) => entry.model === 'claude-sonnet-4-5');
              assert.equal(updated?.input, 3, '官方数据没有照常更新');
              assert.equal(updated?.output, 4);

              const copy = readLitellmFile(home);
              assert.ok(copy, '刷新后没有在数据目录写出 LiteLLM 副本');
              assert.equal(copy!.url, LITELLM_URL, '本地副本记录的取数地址不是 LiteLLM 的地址');
              assert.deepEqual(
                copy!.entries.map((entry) => entry.key),
                ['anthropic/claude-haiku-4-5'],
                '本地副本只应保留自有渠道的 chat 条目',
              );
              assert.equal(copy!.entries[0]!.maxOutputTokens, 33_333);

              // 新副本已经换成当前副本：价格查询能用到它。
              assert.equal(priceFor('claude-haiku-4-5')?.source, 'litellm');
              assert.equal(litellmEntryFor('claude-haiku-4-5')?.provider, 'anthropic');

              // 官方模型表里没有 LiteLLM 的条目。
              const table = (modelModule as unknown as { modelPriceTable: () => ModelPriceTable }).modelPriceTable();
              const officialModels = table.vendors.flatMap((item) => item.models.map((entry) => entry.model));
              assert.equal(officialModels.includes('claude-haiku-4-5'), false, 'LiteLLM 的条目写进了官方模型表');
              assert.equal(
                readFileSync(path.join(home, 'model-prices.json'), 'utf8').includes('claude-haiku-4-5'),
                false,
                'LiteLLM 的条目写进了官方数据文件',
              );
            },
            () => order.push('litellm'),
          );
        },
        (route) => {
          if (route === '/pricing') order.push('pricing');
        },
      );
      assert.equal(order[0], 'litellm', `没有先拉 LiteLLM：${order.join(' → ')}`);
      assert.ok(order.includes('pricing'), `没有抓官方页面：${order.join(' → ')}`);
    },
  );
});

test('[MODEL-36] 拉不到或解析出 0 条：沿用已有副本，预览写明原因与副本日期，官方数据照常更新', async () => {
  const oldFetchedAt = '2026-12-01T00:00:00.000Z';
  await withData(
    'refresh-fail',
    {
      vendors: [vendor({ models: [officialEntry('claude-sonnet-4-5', { input: 1, output: 2 })] })],
      litellm: [litellm('anthropic/claude-opus-4-5', { input: 5, output: 10 })],
      litellmTable: { fetchedAt: oldFetchedAt },
    },
    async (home) => {
      await serve(
        {
          '/pricing': {
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ models: [{ model: 'claude-sonnet-4-5', input: 6, output: 8 }] }),
          },
        },
        async (base) => {
          updateVendorConfig('anthropic', {
            source: `${base}/pricing`,
            rules: [{ type: 'json', url: `${base}/pricing`, path: 'models' }],
          });

          // HTTP 失败。
          await withLiteLLMStub(
            () => ({ status: 500, body: 'boom' }),
            async (seen) => {
              const preview = await refreshViaRoute(home, 'anthropic');
              assertLitellmFetched(seen);
              assert.ok(preview.litellm?.error, '拉不到 LiteLLM 时预览没有写明原因');
              assert.equal(preview.litellm?.fetchedAt, oldFetchedAt, '预览没有写所用副本的日期');
              assert.equal(
                preview.models.find((entry) => entry.model === 'claude-sonnet-4-5')?.input,
                6,
                'LiteLLM 拉不到时官方数据没有照常更新',
              );
              assert.equal(readLitellmFile(home)?.fetchedAt, oldFetchedAt, '拉不到时本地副本被改动了');
              assert.equal(priceFor('claude-opus-4-5')?.source, 'litellm', '拉不到时应沿用已有副本');
            },
          );

          // 解析出 0 条按失败处理。
          await withLiteLLMStub(
            () => ({ status: 200, body: JSON.stringify({}) }),
            async (seen) => {
              const preview = await refreshViaRoute(home, 'anthropic');
              assertLitellmFetched(seen);
              assert.ok(preview.litellm?.error, '解析出 0 条时预览没有写明原因');
              assert.equal(preview.litellm?.fetchedAt, oldFetchedAt, '解析出 0 条时没有沿用已有副本的日期');
              assert.equal(readLitellmFile(home)?.fetchedAt, oldFetchedAt, '解析出 0 条时本地副本被改动了');
              assert.deepEqual(
                readLitellmFile(home)?.entries.map((entry) => entry.key),
                ['anthropic/claude-opus-4-5'],
                '解析出 0 条时已有副本的条目被清掉了',
              );
            },
          );
        },
      );
    },
  );
});

test('[MODEL-36] 刷新地址可传：refreshLitellm(地址) 写进数据目录并立即生效；失败时保留旧副本', async () => {
  await withData('refresh-direct', { vendors: [vendor()], litellm: PLACEHOLDER_LITELLM }, async (home) => {
    await serve(
      {
        '/litellm.json': {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            'anthropic/claude-haiku-4-5': {
              mode: 'chat',
              litellm_provider: 'anthropic',
              input_cost_per_token: 2e-6,
              output_cost_per_token: 4e-6,
              max_input_tokens: 111_000,
              max_output_tokens: 22_222,
            },
          }),
        },
      },
      async (base) => {
        const goodUrl = `${base}/litellm.json`;
        const result = await refreshLitellm(goodUrl);
        assert.equal(result.error, undefined, `直接的 LiteLLM 刷新不该失败：${result.error}`);
        assert.equal(result.url, goodUrl);
        const copy = readLitellmFile(home);
        assert.equal(copy?.url, goodUrl, '本地副本没有记录这次传入的地址');
        assert.deepEqual(copy?.entries.map((entry) => entry.key), ['anthropic/claude-haiku-4-5']);
        assert.equal(priceFor('claude-haiku-4-5')?.source, 'litellm', '新副本没有立即生效');
        const fetchedAt = copy!.fetchedAt;

        const failed = await refreshLitellm(`${base}/missing.json`);
        assert.ok(failed.error, '抓取失败时没有返回原因');
        assert.equal(failed.fetchedAt, fetchedAt, '抓取失败时没有返回所用副本的日期');
        assert.equal(readLitellmFile(home)?.fetchedAt, fetchedAt, '抓取失败时改动了已有副本');
        assert.equal(priceFor('claude-haiku-4-5')?.source, 'litellm', '抓取失败后旧副本没有继续生效');
      },
    );
  });
});

test('[MODEL-36] 没有本地副本时用内置快照；本地副本读不出来时原文件不动、仍用快照', async () => {
  // 内置快照里有哪些型号随快照更新，这里只要求「能查到快照里的型号」。
  const snapshotModels = ['kimi-k2.6', 'claude-sonnet-4-5', 'gpt-4o', 'deepseek-chat'];

  // 没有本地副本。
  await withData('snapshot', { vendors: [vendor()] }, () => {
    const hit = snapshotModels.find((name) => litellmEntryFor(name));
    assert.ok(hit, `没有本地副本时没有用内置快照（${snapshotModels.join(' / ')} 都查不到）`);
  });

  // 本地副本读不出来：不改动原文件，改用内置快照。
  await withData('invalid-copy', { vendors: [vendor()], litellm: 'invalid' }, (home) => {
    const file = path.join(home, LITELLM_FILE);
    assert.equal(readFileSync(file, 'utf8'), '{ 这份 LiteLLM 副本读不出来', '读不出来的本地副本被改动了');
    const hit = snapshotModels.find((name) => litellmEntryFor(name));
    assert.ok(hit, '本地副本读不出来时没有用内置快照');
  });
});

// ========================================================================
// MODEL-37：来源可见
// ========================================================================

test('[MODEL-37] 能力接口与价格接口标出来源：contextWindowSource / maxOutputTokensSource / source 含 litellm 与 custom', async () => {
  const vendors = [
    vendor({
      models: [
        officialEntry('claude-sonnet-4-5', { input: 2, output: 4 }),
        officialEntry('claude-haiku-4-5', { input: 1, output: 2 }, { maxOutputTokens: 64_000, contextWindow: 200_000 }),
      ],
    }),
  ];
  const litellmEntries = [
    litellm('anthropic/claude-sonnet-4-5', {
      input: 9,
      output: 18,
      maxOutputTokens: 55_555,
      contextWindow: 333_000,
      source: 'https://example.test/litellm/source',
    }),
    litellm('anthropic/claude-opus-4-5', {
      input: 5,
      output: 10,
      contextWindow: 250_000,
      maxOutputTokens: 40_000,
      source: 'https://example.test/litellm/price',
    }),
  ];
  await withFixture(
    {
      label: 'sources',
      vendors,
      litellm: litellmEntries,
      custom: {
        'claude-haiku-4-5': { input: 3, contextWindow: 123_000, maxOutputTokens: 12_000 },
      },
      models: ['claude-sonnet-4-5', 'claude-haiku-4-5', 'claude-opus-4-5'],
      group: { multiplier: 2 },
    },
    async (fixture) => {
      // 官方没有这一格、LiteLLM 有：标 litellm。
      const sourced = await capabilities(fixture, 'claude-sonnet-4-5');
      assert.equal(sourced.contextWindow, 333_000);
      assert.equal(sourced.contextWindowSource, 'litellm', '上下文长度的来源没有标成 litellm');
      assert.equal(sourced.maxOutputTokens, 55_555);
      assert.equal(sourced.maxOutputTokensSource, 'litellm', '输出上限的来源没有标成 litellm');

      // 手填优先：标 custom。
      const manual = await capabilities(fixture, 'claude-haiku-4-5');
      assert.equal(manual.contextWindow, 123_000);
      assert.equal(manual.contextWindowSource, 'custom', '手填的上下文长度没有标成 custom');
      assert.equal(manual.maxOutputTokens, 12_000);
      assert.equal(manual.maxOutputTokensSource, 'custom', '手填的输出上限没有标成 custom');

      const priceMap = await prices(fixture);
      const officialPrice = priceMap['claude-sonnet-4-5'];
      assert.equal(officialPrice?.source, 'builtin', '官方有单价时来源应仍是官方（协议取值 builtin）');
      assert.equal(officialPrice?.input, 4, '官方单价没有乘分组倍率');
      assert.equal(officialPrice?.baseInput, 2);
      assert.equal(officialPrice?.baseOutput, 4);
      assert.equal(officialPrice?.groupMultiplier, 2);

      const litellmPrice = priceMap['claude-opus-4-5'];
      assert.equal(litellmPrice?.source, 'litellm', '只有 LiteLLM 有单价时来源没有标成 litellm');
      assert.equal(litellmPrice?.input, 10, 'LiteLLM 单价没有乘分组倍率');
      assert.equal(litellmPrice?.output, 20);
      assert.equal(litellmPrice?.baseInput, 5, '倍率不为 1 时应下发未乘倍率的 LiteLLM 单价');
      assert.equal(litellmPrice?.baseOutput, 10);
      assert.equal(litellmPrice?.groupMultiplier, 2);

      const manualPrice = priceMap['claude-haiku-4-5'];
      assert.equal(manualPrice?.source, 'custom', '手填单价没有标成 custom');
      assert.equal(manualPrice?.input, 6, '手填单价没有乘分组倍率');
      assert.equal(manualPrice?.output, 4, '手填只填了输入，输出仍按官方价乘倍率');
      assert.equal(manualPrice?.baseInput, 3);
      assert.equal(manualPrice?.baseOutput, 2);
      assert.equal(manualPrice?.groupMultiplier, 2);
    },
  );
});

test('[MODEL-37] GET /api/model-prices/litellm?vendorId=：只有 matches（官方表里这个厂商的型号查到的条目）；厂商不存在返回 404', async () => {
  const vendors = [
    vendor({
      models: [
        officialEntry('claude-sonnet-4-5', { input: 1, output: 2 }),
        officialEntry('claude-haiku-4-5', { input: 1, output: 2 }),
      ],
    }),
    vendor({ id: 'glm', label: '智谱', models: [officialEntry('glm-5.3', { input: 1, output: 2 })] }),
  ];
  const entries = [
    litellm('anthropic/claude-sonnet-4-5', { input: 1, output: 2, maxOutputTokens: 10_000 }),
    litellm('anthropic/claude-haiku-4-5', { input: 3, output: 6 }),
    // 只在 LiteLLM 里的型号不出现在任何一栏。
    litellm('anthropic/claude-opus-4-5', { input: 1, output: 2 }),
    litellm('zai/glm-5.3', { input: 4, output: 8 }),
    litellm('openai/glm-5.3', { input: 9, output: 9 }),
  ];
  await withFixture(
    {
      label: 'vendor-view',
      vendors,
      litellm: entries,
      models: ['claude-sonnet-4-5'],
    },
    async (fixture) => {
      const anthropicView = await litellmVendorView(fixture, 'anthropic');
      assert.equal(anthropicView.status, 200, JSON.stringify(anthropicView.json));
      const view = anthropicView.json;
      assert.equal(typeof view.url, 'string');
      assert.equal(typeof view.fetchedAt, 'string');
      assert.deepEqual(Object.keys(view).sort(), ['fetchedAt', 'matches', 'url'], '视图里还有 matches 之外的条目栏');
      assert.deepEqual(
        Object.keys(view.matches).sort(),
        ['claude-haiku-4-5', 'claude-sonnet-4-5'],
        'matches 应列出官方表里这个厂商能查到条目的型号',
      );
      assert.equal(view.matches['claude-sonnet-4-5'].maxOutputTokens, 10_000);

      const glmView = await litellmVendorView(fixture, 'glm');
      assert.equal(glmView.status, 200);
      assert.equal(
        glmView.json.matches['glm-5.3']?.provider,
        'zai',
        'GLM 厂商应匹配 zai 渠道；官方条目的厂商范围没有生效',
      );

      const missing = await litellmVendorView(fixture, 'no-such-vendor');
      assert.equal(missing.status, 404, '厂商不存在时应返回 404');
    },
  );
});

test('[MODEL-37] 只有 LiteLLM 的型号能正常发送：输出上限与上下文长度都来自 LiteLLM', async () => {
  const model = 'claude-opus-4-5';
  await withFixture(
    {
      label: 'only-send',
      vendors: [vendor()],
      litellm: [
        litellm(`anthropic/${model}`, {
          input: 2,
          output: 4,
          maxOutputTokens: 77_000,
          contextWindow: 400_000,
          source: 'https://example.test/litellm/only-send',
        }),
      ],
      models: [model],
    },
    async (fixture) => {
      const info = await capabilities(fixture, model);
      assert.equal(info.maxOutputTokensSource, 'litellm');
      assert.equal(info.contextWindowSource, 'litellm');
      const result = await turn(fixture, { text: '[#only-send] 请回答' });
      assert.equal(result.reason, 'done', result.error);
      const sent = chatRequests(fixture.captured);
      assert.equal(sent.length, 1);
      assert.equal(sent[0]!.body.max_tokens, 77_000, '发给上游的 max_tokens 不是 LiteLLM 的值');
    },
  );
});
