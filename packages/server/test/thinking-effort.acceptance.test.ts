// 思考档位验收测试（product/features/thinking-effort.md：MODEL-27…32、MODEL-46；
// 契约 docs/contracts/model-price-manual-values-efforts.md）。
//
// 当前行为（product/features/thinking-effort.md）：
// - 每个模型的思考档位按顺序取，先取到的生效：用户在「模型价格」页为这个模型在当前协议下选的预设
//   （选了预设，档位就是预设里的档位，官方档位不再并入）；为这个模型新增的档位接在前面取到的档位后面；
//   官方模型表里这个模型在当前协议下的档位；上游模型列表接口声明的。三处都没有时不显示思考强度
//   （能力接口不返回 efforts 与 defaultEffort），模型照常可以发送。产品不按型号名或协议猜档位（MODEL-27）。
// - 官方档位按「型号 × 协议」收录；协议只有 anthropic（output_config.effort）与 openai（reasoning_effort）；
//   档位名只认 minimal / low / medium / high / xhigh / max（不含 off）；页面没写的型号没有档位（MODEL-28）。
// - 思考档位随模型价格页一起拉取：预览差异含 efforts，确认后写入；任何一条规则失败都让整次刷新失败
//   并写明第几条规则与原因，已有数据保留（MODEL-29）。
// - 价格页的思考档位格：官方档位与默认档、手填默认档、新增档位（名字手写、可删）、选的预设；
//   新增的档位不参与刷新冲突（MODEL-30）。
// - 显示的就是发给上游的：会话选中哪一档就按原名发在协议字段里（max、xhigh 不降成 high）；会话没选时
//   有手填默认档就按它发，没有就不发思考参数；发在哪个字段由预设的形状决定（MODEL-31）。
// - 预设、新增档位与官方模型表都没有档位时以上游模型列表接口的声明为准（MODEL-32）。
// - 思考档位预设随安装带七份初始内容，存在工作站数据里，可增删改查；升级时给已有型号一次性选好
//   旧规则会给的那份预设，之后不再自动选（MODEL-46）。
//
// 只通过公开入口断言：model/index.ts 的导出（命名空间 import，缺失时是「功能未实现」而不是整份文件加载失败）、
// Host + Fastify 路由、两个 provider 的流式发送函数（替换 fetch 抓请求体）。
// 数据文件版本用 MODEL_PRICE_TABLE_VERSION，不写死数字。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type {
  EffortProtocol,
  ModelEffortLevel,
  ModelEffortPreset,
  ModelEffortPresetInput,
  ModelEffortShape,
  ModelEffortSpec,
  ModelInfo,
  ModelPriceCellInput,
  ModelPriceChoice,
  ModelPriceCustomTable,
  ModelPriceEntry,
  ModelPricePreview,
  ModelPriceRule,
  ModelPriceTableView,
  ModelPriceVendor,
  ProfileInput,
  ProviderKind,
  ReasoningEffort,
} from '@tandem/protocol';
import { MODEL_PRICE_CUSTOM_VERSION, MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import { runTurn } from '../src/agent/loop.js';
import { Host as HostClass } from '../src/host.js';
import * as model from '../src/model/index.js';
import { streamAnthropic } from '../src/providers/anthropic.js';
import { streamOpenAI } from '../src/providers/openai.js';
import type { StreamRequest } from '../src/providers/types.js';
import { createApp } from '../src/server.js';
import type { StoredProfile } from '../src/types.js';

// 契约新加的入口用 need() 取：实现前缺失时给「功能未实现」，不让整份测试加载失败。
function need<T = (...args: any[]) => any>(name: string): T {
  const value = (model as unknown as Record<string, unknown>)[name];
  assert.equal(typeof value, 'function', `功能未实现：../src/model/index.js 没有导出 ${name}`);
  return value as T;
}

/** 一个模型在一种协议下的档位（契约 model-price-manual-values-efforts.md）。 */
type EffortOptions = {
  levels: ModelEffortLevel[];
  defaultEffort?: ModelEffortLevel;
  manualDefault?: ModelEffortLevel;
  labels?: Partial<Record<ModelEffortLevel, string>>;
  presetId?: string;
  shape?: ModelEffortShape;
  budgets?: Partial<Record<ModelEffortLevel, number>>;
  custom: boolean;
};

const SIX_LEVELS: ReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const LEVEL_NAME_RULE = '档位名只能由小写字母、数字、_、- 组成，以字母或数字开头，最长 32 个字符';

const BUDGET_PRESET: ModelEffortPreset = {
  id: 'p-budget',
  name: '预算',
  shape: 'anthropic-budget',
  levels: ['off', 'low', 'high'],
  labels: { off: '关', low: '低', high: '高' },
  budgets: { low: 2048, high: 16384 },
};
const ADAPTIVE_PRESET: ModelEffortPreset = {
  id: 'p-adaptive',
  name: '自适应',
  shape: 'anthropic-adaptive',
  levels: ['low', 'high', 'xhigh', 'max'],
  labels: { low: '低', high: '高', xhigh: '超高', max: '最高' },
};
const OPENAI_PRESET: ModelEffortPreset = {
  id: 'p-openai',
  name: 'OpenAI',
  shape: 'openai',
  levels: ['minimal', 'low', 'high'],
  labels: { minimal: '极低', low: '低', high: '高' },
};
const FIXTURE_PRESETS = [BUDGET_PRESET, ADAPTIVE_PRESET, OPENAI_PRESET];

// ---------- 数据文件 ----------

function tempDir(label: string): string {
  return mkdtempSync(path.join(os.tmpdir(), `tandem-effort-${label}-`));
}

type FixtureVendor = ModelPriceVendor & { updatedAt: string };

function vendor(overrides: Partial<FixtureVendor> = {}): FixtureVendor {
  return {
    id: 'anthropic',
    label: 'Anthropic',
    source: 'http://127.0.0.1:9/pricing',
    updatedAt: '2026-12-11',
    rules: [],
    models: [],
    ...overrides,
  };
}

/** 官方表里一个能正常发送的条目：单价、最大输出与上下文长度齐全。 */
function entry(model: string, extra: Partial<ModelPriceEntry> = {}): ModelPriceEntry {
  return { model, input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 200_000, ...extra };
}

function writeTableFile(home: string, vendors: unknown[], version: unknown = MODEL_PRICE_TABLE_VERSION): string {
  const file = path.join(home, 'model-prices.json');
  writeFileSync(file, JSON.stringify({ version, vendors }, null, 2));
  return file;
}

type CustomModels = ModelPriceCustomTable['models'];

/** 手填值文件；带 presetMigrated 标记，载入时不再按旧规则自动选预设。 */
function writeCustom(home: string, models: CustomModels = {}, patch: Partial<ModelPriceCustomTable> = {}): void {
  writeFileSync(
    path.join(home, 'model-prices-custom.json'),
    JSON.stringify(
      { version: MODEL_PRICE_CUSTOM_VERSION, revision: 0, presetMigrated: true, models, ...patch },
      null,
      2,
    ),
  );
}

function readCustom(home: string): ModelPriceCustomTable {
  return JSON.parse(readFileSync(path.join(home, 'model-prices-custom.json'), 'utf8')) as ModelPriceCustomTable;
}

function writePresets(home: string, presets: ModelEffortPreset[], revision = 0): void {
  writeFileSync(path.join(home, 'model-effort-presets.json'), JSON.stringify({ version: 1, revision, presets }, null, 2));
}

/** 只含占位条目的 LiteLLM 副本：内置快照不会给用例里的型号兜底。 */
function writeLitellmPlaceholder(home: string): void {
  writeFileSync(
    path.join(home, 'model-prices-litellm.json'),
    JSON.stringify({
      url: 'https://example.test/litellm.json',
      fetchedAt: '2026-12-14T00:00:00.000Z',
      entries: [{ key: 'anthropic/e2e-litellm-placeholder', provider: 'anthropic', input: 1, output: 2 }],
    }),
  );
}

function modelOf(table: { vendors: ModelPriceVendor[] }, vendorId: string, name: string): ModelPriceEntry | undefined {
  return table.vendors.find((item) => item.id === vendorId)?.models.find((item) => item.model === name);
}

/** 只载入数据、不起 Host：provider 发送用例用。 */
async function withData(label: string, files: (home: string) => void, run: () => Promise<void> | void): Promise<void> {
  const home = tempDir(label);
  try {
    files(home);
    need('loadModelPrices')(home);
    await run();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

type Reply = { status: number; body: string };

/** 本地回环页面：按请求路径返回固定文本（404 也可）。 */
async function serve(pages: Record<string, Reply>, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server = http.createServer((req, res) => {
    const route = (req.url ?? '').split('?')[0] ?? '';
    const reply = pages[route] ?? { status: 404, body: 'not found' };
    res.writeHead(reply.status, { 'content-type': 'text/plain; charset=utf-8' });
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

// ---------- Host + REST + 假上游 ----------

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

type Env = {
  home: string;
  host: HostClass;
  baseUrl: string;
  profileId: string;
  groupId: string;
  /** 假上游收到的对话请求体。 */
  captured: Array<Record<string, any>>;
  get(): Promise<ModelPriceTableView>;
  refresh(id: string): Promise<{ status: number; json: { error?: string; preview: ModelPricePreview } }>;
  apply(id: string, previewId: string, choices: ModelPriceChoice[]): Promise<{ status: number; json: any }>;
  cell(input: ModelPriceCellInput): Promise<{ status: number; json: any }>;
  presets(): Promise<{ status: number; json: any }>;
  createPreset(input: Record<string, unknown>): Promise<{ status: number; json: any }>;
  updatePreset(id: string, patch: Record<string, unknown>): Promise<{ status: number; json: any }>;
  deletePreset(id: string): Promise<{ status: number; json: any }>;
  capabilities(model: string): Promise<ModelInfo>;
  listModels(): Promise<{ ok: boolean; models: ModelInfo[]; error?: string }>;
  turn(text: string, effort?: ModelEffortLevel): Promise<Awaited<ReturnType<typeof runTurn>>>;
};

/**
 * 建一份临时环境：写数据文件 → 起假上游（模型列表缺省 404）→ Host + REST → 建账号与分组 → 跑用例 → 清理。
 * 官方表缺省是只含 options.model 的一个厂商；手填值文件缺省是带迁移标记的空表。
 */
async function withEnv(
  options: {
    label: string;
    kind?: ProviderKind;
    model: string;
    vendors?: FixtureVendor[];
    custom?: CustomModels;
    /** 不写手填值文件（测预设迁移用）。 */
    noCustomFile?: boolean;
    presets?: ModelEffortPreset[];
    modelsList?: Record<string, unknown>;
  },
  run: (env: Env) => Promise<void>,
): Promise<void> {
  const home = tempDir(options.label);
  const cwd = tempDir(`${options.label}-cwd`);
  const kind = options.kind ?? 'anthropic';
  writeTableFile(home, options.vendors ?? [vendor({ models: [entry(options.model)] })]);
  if (!options.noCustomFile) writeCustom(home, options.custom ?? {});
  if (options.presets) writePresets(home, options.presets);
  writeLitellmPlaceholder(home);

  const captured: Array<Record<string, any>> = [];
  const server = http.createServer((req, res) => {
    if ((req.url ?? '').split('?')[0]?.endsWith('/models')) {
      if (options.modelsList === undefined) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{"error":"not found"}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(options.modelsList));
      return;
    }
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      try {
        captured.push(raw ? (JSON.parse(raw) as Record<string, any>) : {});
      } catch {
        captured.push({});
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(kind === 'anthropic' ? anthropicOk() : OPENAI_OK);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const host = new HostClass(undefined, home, { remote: true });
  const app = await createApp(host);
  try {
    const profile = await host.profiles.create({
      name: '思考档位账号',
      kind,
      baseUrl,
      apiKey: 'sk-effort-account',
      models: [options.model],
      defaultModel: options.model,
      groups: [
        {
          id: 'g-effort',
          name: '思考档位分组',
          apiKey: 'sk-effort-group',
          models: [options.model],
          defaultModel: options.model,
        },
      ],
    } as unknown as ProfileInput);
    const auth = { authorization: `Bearer ${host.config.token}` };
    const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => {
      const res = await app.inject({
        method,
        url,
        ...(body !== undefined ? { payload: body as Record<string, unknown> } : {}),
        headers: auth,
      });
      let json: any;
      try {
        json = res.json();
      } catch {
        json = undefined;
      }
      return { status: res.statusCode, json };
    };
    await run({
      home,
      host,
      baseUrl,
      profileId: profile.id,
      groupId: 'g-effort',
      captured,
      get: async () => (await call('GET', '/api/model-prices')).json,
      refresh: (id) => call('POST', `/api/model-prices/vendors/${id}/refresh`),
      apply: (id, previewId, choices) => call('POST', `/api/model-prices/vendors/${id}/apply`, { previewId, choices }),
      cell: (input) => call('PUT', '/api/model-prices/custom/cell', input),
      presets: () => call('GET', '/api/effort-presets'),
      createPreset: (input) => call('POST', '/api/effort-presets', input),
      updatePreset: (id, patch) => call('PUT', `/api/effort-presets/${encodeURIComponent(id)}`, patch),
      deletePreset: (id) => call('DELETE', `/api/effort-presets/${encodeURIComponent(id)}`),
      capabilities: async (name) => {
        const query = new URLSearchParams({ profileId: profile.id, groupId: 'g-effort', model: name });
        const res = await call('GET', `/api/models/capabilities?${query.toString()}`);
        assert.equal(res.status, 200, JSON.stringify(res.json));
        return res.json as ModelInfo;
      },
      listModels: () => host.listModels({ kind, baseUrl, apiKey: 'sk-effort-account' }),
      turn: async (text, effort) => {
        const session = await host.createSession({
          cwd,
          profileId: profile.id,
          groupId: 'g-effort',
          ...(effort ? { effort } : {}),
          permissionMode: 'default',
          title: '思考档位',
        });
        session.messages.push({
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text }],
          createdAt: Date.now(),
        });
        return runTurn(host, session);
      },
    });
  } finally {
    await app.close();
    host.accounts.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
}

/** 自备的厂商必须从数据文件里载入成功；载不进来时把整表重建的说明带进失败信息。 */
async function expectVendorLoaded(env: Env, id: string): Promise<void> {
  const table = await env.get();
  assert.ok(
    table.vendors.some((item) => item.id === id),
    `自备的厂商 ${id} 没有从数据文件载入：${table.notice ?? '文件里没有这个厂商'}`,
  );
}

// ---------- provider 发送 ----------

function storedProfile(kind: ProviderKind, name: string): StoredProfile {
  return {
    id: 'p-effort',
    name: '思考档位',
    kind,
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'sk-effort',
    models: [name],
    defaultModel: name,
    createdAt: 1,
  };
}

function streamRequest(
  profile: StoredProfile,
  options: { effort?: ModelEffortLevel; upstreamEfforts?: ModelEffortLevel[]; maxOutputTokens?: number } = {},
): StreamRequest {
  return {
    profile,
    model: profile.defaultModel,
    system: '系统提示',
    messages: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: '你好' }], createdAt: 1 }],
    tools: [],
    blocks: [],
    signal: new AbortController().signal,
    idleTimeoutSec: 30,
    maxOutputTokens: options.maxOutputTokens ?? 64_000,
    ...(options.effort ? { effort: options.effort } : {}),
    ...(options.upstreamEfforts ? { upstreamEfforts: options.upstreamEfforts } : {}),
    onBlockStart() {},
    onBlockFinal() {},
    onText() {},
    onToolInput() {},
  };
}

/** 替换全局 fetch，记录每次请求体，返回固定的流式响应。 */
async function withFetchStub(
  reply: () => string,
  run: (bodies: Array<Record<string, any>>) => Promise<void>,
): Promise<void> {
  const original = globalThis.fetch;
  const bodies: Array<Record<string, any>> = [];
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    bodies.push(init?.body ? (JSON.parse(init.body) as Record<string, any>) : {});
    return new Response(reply(), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  try {
    await run(bodies);
  } finally {
    globalThis.fetch = original;
  }
}

// ========================================================================
// MODEL-27：档位来源顺序与「三处都没有」
// ========================================================================

test('[MODEL-27] 思考档位的来源顺序：选的预设 > 官方模型表 > 上游声明，新增的档位接在后面', async () => {
  const MODEL = 'claude-sonnet-4-5';
  const official: ModelEffortSpec = { levels: ['low', 'max'], defaultEffort: 'low' };
  const upstream = { data: [{ id: MODEL, efforts: ['low', 'high'] }], has_more: false };
  const withOfficial = [vendor({ models: [entry(MODEL, { efforts: { anthropic: official } })] })];

  // 只剩上游声明。
  await withEnv({ label: 'order-upstream', model: MODEL, modelsList: upstream }, async (env) => {
    const info = await env.capabilities(MODEL);
    assert.deepEqual(info.efforts, ['low', 'high'], '三处只剩上游声明时没有用上游的档位');
  });

  // 官方模型表优先于上游声明。
  await withEnv({ label: 'order-official', model: MODEL, vendors: withOfficial, modelsList: upstream }, async (env) => {
    const info = await env.capabilities(MODEL);
    assert.deepEqual(info.efforts, ['low', 'max'], '官方模型表的档位没有盖过上游声明');
    assert.equal(info.defaultEffort, 'low', '官方默认档没有下发');
  });

  // 选的预设优先于官方模型表：档位就是预设的档位，官方档位不再并入。
  await withEnv(
    {
      label: 'order-preset',
      model: MODEL,
      vendors: withOfficial,
      custom: { [MODEL]: { efforts: { anthropic: { presetId: 'anthropic-adaptive' } } } },
    },
    async (env) => {
      const info = await env.capabilities(MODEL);
      assert.deepEqual(
        info.efforts,
        ['low', 'medium', 'high', 'xhigh', 'max'],
        '选了预设后档位应是预设的档位，官方档位不再并入',
      );
      assert.equal(info.effortLabels?.high, '高 · high', '显示名应来自预设');
    },
  );

  // 没选预设：官方档位加新增档位（按添加顺序）。
  await withEnv(
    {
      label: 'order-added',
      model: MODEL,
      vendors: withOfficial,
      custom: { [MODEL]: { efforts: { anthropic: { addedLevels: ['none', 'turbo'] } } } },
    },
    async (env) => {
      const info = await env.capabilities(MODEL);
      assert.deepEqual(info.efforts, ['low', 'max', 'none', 'turbo'], '新增的档位应按添加顺序接在官方档位后面');
    },
  );
});

test('[MODEL-27] 三处都没有档位：能力接口不返回 efforts 与 defaultEffort（不显示思考强度），模型照常可以发送', async () => {
  // 旧的内置能力表会按型号名给这个型号档位；现在不按型号名猜。
  const MODEL = 'claude-sonnet-4-5';
  await withEnv({ label: 'none', model: MODEL }, async (env) => {
    const info = await env.capabilities(MODEL);
    assert.equal(Object.hasOwn(info, 'efforts'), false, `三处都没有档位时不应返回 efforts：${JSON.stringify(info.efforts)}`);
    assert.equal(Object.hasOwn(info, 'defaultEffort'), false, '三处都没有档位时不应返回 defaultEffort');

    const result = await env.turn('[#none-effort] 请回答');
    assert.equal(result.reason, 'done', `没有档位的模型应照常发送：${result.error}`);
    const body = env.captured.at(-1)!;
    assert.equal(body.thinking, undefined, '没有档位时不应发 thinking');
    assert.equal(body.output_config, undefined, '没有档位时不应发 output_config');
  });
});

test('[MODEL-27] 一个模型在一种协议下的档位：选了预设取预设的档位与显示名，没选预设取官方档位加新增档位', async () => {
  const A = 'claude-sonnet-4-5';
  const B = 'claude-haiku-4-5';
  const C = 'claude-opus-4-5';
  await withData(
    'options',
    (home) => {
      writeTableFile(home, [
        vendor({
          models: [
            entry(A, {
              efforts: {
                anthropic: { levels: ['low', 'high', 'max'], defaultEffort: 'high' },
                openai: { levels: ['minimal', 'high'], defaultEffort: 'high' },
              },
            }),
            entry(B, { efforts: { anthropic: { levels: ['low', 'max'], defaultEffort: 'low' } } }),
            entry(C),
          ],
        }),
      ]);
      writeCustom(home, {
        [A]: { efforts: { anthropic: { presetId: 'p-budget', defaultEffort: 'low', addedLevels: ['none'] } } },
        [B]: { efforts: { anthropic: { defaultEffort: 'none', addedLevels: ['none', 'turbo'] } } },
        [C]: { efforts: { anthropic: { presetId: 'p-adaptive' } } },
        'deepseek-v4-pro': { efforts: { anthropic: { presetId: 'p-budget' } } },
      });
      writePresets(home, FIXTURE_PRESETS);
      writeLitellmPlaceholder(home);
    },
    () => {
      const effortsFor = need<(model: string, protocol: EffortProtocol) => EffortOptions>('effortsFor');

      const preset = effortsFor(A, 'anthropic');
      assert.deepEqual(preset.levels, ['off', 'low', 'high', 'none'], '选了预设：预设的档位加新增档位');
      assert.deepEqual(preset.labels, { off: '关', low: '低', high: '高' }, '显示名只来自预设');
      assert.equal(preset.presetId, 'p-budget');
      assert.equal(preset.shape, 'anthropic-budget');
      assert.deepEqual(preset.budgets, { low: 2048, high: 16384 });
      assert.equal(preset.manualDefault, 'low', '手填默认档');
      assert.equal(preset.defaultEffort, 'low', '显示用默认档：手填 ?? 官方');
      assert.equal(preset.custom, true, '选了预设就是自定义');

      const openai = effortsFor(A, 'openai');
      assert.deepEqual(openai.levels, ['minimal', 'high'], '这个协议下没选预设：取官方档位');
      assert.equal(openai.defaultEffort, 'high');
      assert.equal(openai.manualDefault, undefined);
      assert.equal(openai.labels, undefined, '没有预设时没有显示名');
      assert.equal(openai.presetId, undefined);
      assert.equal(openai.custom, false, '没有手填时不是自定义');

      const added = effortsFor(B, 'anthropic');
      assert.deepEqual(added.levels, ['low', 'max', 'none', 'turbo']);
      assert.equal(added.manualDefault, 'none');
      assert.equal(added.defaultEffort, 'none');
      assert.equal(added.custom, true, '新增了档位就是自定义');

      const plain = effortsFor(C, 'anthropic');
      assert.deepEqual(plain.levels, ['low', 'high', 'xhigh', 'max']);
      assert.equal(plain.defaultEffort, undefined, '预设不带默认档，官方也没有默认档');
      assert.equal(plain.custom, true);

      assert.deepEqual(effortsFor('deepseek-v4-pro', 'anthropic').levels, [], '表外型号没有手填值，不应有档位');
    },
  );
});

// ========================================================================
// MODEL-28：条目按型号 × 协议收录，非法的 efforts 不进数据
// ========================================================================

test('[MODEL-28] 官方档位按「型号 × 协议」收录：两种协议各自的可选档位与默认档，日期后缀是同一个型号', async () => {
  await withData(
    'efforts-shape',
    (home) => {
      writeTableFile(home, [vendor()]);
      writeCustom(home);
      writeLitellmPlaceholder(home);
    },
    () => {
      const officialEffortsFor = need<(model: string, protocol: EffortProtocol) => ModelEffortSpec | undefined>(
        'officialEffortsFor',
      );
      const applyVendorPrices = need<(id: string, models: unknown) => unknown>('applyVendorPrices');
      const effortProtocolFor = need<(kind: ProviderKind) => EffortProtocol | undefined>('effortProtocolFor');
      const anthropic: ModelEffortSpec = { levels: ['low', 'medium', 'high'], defaultEffort: 'medium' };
      const openai: ModelEffortSpec = { levels: ['minimal', 'low', 'high', 'max'], defaultEffort: 'high' };
      applyVendorPrices('anthropic', [entry('claude-sonnet-4-5', { efforts: { anthropic, openai } })]);
      assert.deepEqual(officialEffortsFor('claude-sonnet-4-5', 'anthropic'), anthropic, 'anthropic 协议的档位没有收录');
      assert.deepEqual(officialEffortsFor('claude-sonnet-4-5', 'openai'), openai, 'openai 协议的档位没有收录');

      applyVendorPrices('anthropic', [entry('claude-haiku-4-5', { efforts: { anthropic } })]);
      assert.deepEqual(
        officialEffortsFor('claude-haiku-4-5-20260101', 'anthropic'),
        anthropic,
        '日期后缀的型号没有查到同一份档位',
      );
      assert.equal(officialEffortsFor('claude-haiku-4-5', 'openai'), undefined, '页面没写的协议没有档位');

      // 协议映射：anthropic 一种，其余 OpenAI 兼容各一种；demo 没有。
      assert.equal(effortProtocolFor('anthropic'), 'anthropic');
      for (const kind of ['openai', 'openai-compatible', 'gemini', 'tandem-gateway'] as ProviderKind[]) {
        assert.equal(effortProtocolFor(kind), 'openai', `${kind} 应映射到 openai 协议`);
      }
      assert.equal(effortProtocolFor('demo'), undefined, 'demo 没有思考档位协议');
    },
  );
});

test('[MODEL-28] 六个名字之外的不进数据：含 off、未知名字、空 levels、default 不在 levels、未知协议都被丢弃', async () => {
  await withData(
    'efforts-invalid',
    (home) => {
      writeTableFile(home, [vendor()]);
      writeCustom(home);
      writeLitellmPlaceholder(home);
    },
    () => {
      const officialEffortsFor = need<(model: string, protocol: EffortProtocol) => ModelEffortSpec | undefined>(
        'officialEffortsFor',
      );
      const applyVendorPrices = need<(id: string, models: unknown) => unknown>('applyVendorPrices');
      const badEfforts: unknown[] = [
        { anthropic: { levels: ['off', 'low'] } },
        { anthropic: { levels: ['low', 'ultra'] } },
        { anthropic: { levels: [] } },
        { anthropic: { levels: ['low', 'medium'], defaultEffort: 'max' } },
        { gemini: { levels: ['low'] } },
      ];
      for (const [index, efforts] of badEfforts.entries()) {
        const name = `claude-bad-effort-${index}`;
        applyVendorPrices('anthropic', [{ model: name, input: 1, output: 2, efforts } as unknown as ModelPriceEntry]);
        const saved = modelOf(model.modelPriceTable(), 'anthropic', name);
        assert.ok(saved, `第 ${index + 1} 个非法 efforts 的型号没有写入`);
        assert.equal(saved!.efforts, undefined, `第 ${index + 1} 个非法 efforts 不应进数据：${JSON.stringify(saved!.efforts)}`);
      }

      // 六个名字齐全时全部保留（按出现顺序）。
      applyVendorPrices('anthropic', [
        {
          model: 'claude-six-effort',
          input: 1,
          output: 2,
          efforts: { anthropic: { levels: SIX_LEVELS, defaultEffort: 'high' } },
        },
      ]);
      assert.deepEqual(
        officialEffortsFor('claude-six-effort', 'anthropic'),
        { levels: SIX_LEVELS, defaultEffort: 'high' },
        '六个合法档位没有全部保留',
      );
    },
  );
});

test('[MODEL-28] 数据文件里的 efforts 不合法：原文件改名保留、按内置快照重建，notice 写明原因', async () => {
  for (const kind of ['levels-off', 'unknown-protocol'] as const) {
    const home = tempDir(`efforts-rebuild-${kind}`);
    try {
      const efforts = kind === 'levels-off' ? { anthropic: { levels: ['off', 'low'] } } : { gemini: { levels: ['low'] } };
      const file = writeTableFile(home, [
        vendor({ models: [{ model: 'claude-broken-effort', input: 1, output: 2, efforts } as unknown as ModelPriceEntry] }),
      ]);
      writeCustom(home);
      writeLitellmPlaceholder(home);
      const original = readFileSync(file, 'utf8');
      need('loadModelPrices')(home);

      const renamed = readdirSync(home).filter((name) => name !== 'model-prices.json');
      const backup = renamed.find((name) => /^model-prices\.invalid-.*\.json$/.test(name));
      assert.ok(backup, `${kind}: 不合法的 efforts 没有把原文件改名保留：${JSON.stringify(renamed)}`);
      assert.equal(readFileSync(path.join(home, backup!), 'utf8'), original, `${kind}: 改名后的原文件内容变了`);

      const table = model.modelPriceTable();
      assert.equal(table.version, MODEL_PRICE_TABLE_VERSION, `${kind}: 重建后的表版本号不是 MODEL_PRICE_TABLE_VERSION`);
      assert.match(String(table.notice ?? ''), /不合法|efforts|档位/, `${kind}: notice 没有写明原因：${table.notice}`);
      assert.ok(table.vendors.length > 0, `${kind}: 重建后的表没有厂商`);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
});

// ========================================================================
// MODEL-29：随价格页一起拉取；四种规则失败让整次刷新失败
// ========================================================================

test('[MODEL-29] 刷新同时取档位：预览差异含 efforts，确认后写入（按型号 × 协议）', async () => {
  const prices = `| Model | Input | Output |
| --- | --- | --- |
| claude-sonnet-4-5 | $1 | $2 |
| claude-haiku-4-5 | $1 | $2 |
`;
  const effortsPage = `Anthropic: output_config.effort accepts (low, low, high, medium); default anthropic (medium).
OpenAI: reasoning_effort accepts (low, high, max); default openai (high).
`;
  await serve(
    { '/prices': { status: 200, body: prices }, '/efforts': { status: 200, body: effortsPage } },
    async (baseUrl) => {
      const rules: ModelPriceRule[] = [
        { type: 'markdown-table', url: `${baseUrl}/prices`, header: 'Model', columns: { model: 0, input: 1, output: 2 } },
        {
          type: 'efforts',
          url: `${baseUrl}/efforts`,
          items: [
            {
              protocol: 'anthropic',
              models: ['claude-*'],
              field: 'output_config\\.effort',
              levels: 'output_config\\.effort accepts \\(([^)]+)\\)',
              default: 'default anthropic \\((\\w+)\\)',
            },
            {
              protocol: 'openai',
              models: ['claude-*'],
              field: 'reasoning_effort',
              levels: 'reasoning_effort accepts \\(([^)]+)\\)',
              default: 'default openai \\((\\w+)\\)',
            },
          ],
        },
      ];
      await withEnv(
        {
          label: 'efforts-refresh',
          model: 'claude-sonnet-4-5',
          vendors: [vendor({ models: [{ model: 'claude-sonnet-4-5', input: 1, output: 2 }], rules })],
        },
        async (env) => {
          await expectVendorLoaded(env, 'anthropic');
          const refreshed = await env.refresh('anthropic');
          assert.equal(refreshed.status, 200, JSON.stringify(refreshed.json));
          const preview = refreshed.json.preview;
          const expectedAnthropic = { levels: ['low', 'high', 'medium'], defaultEffort: 'medium' };
          const expectedOpenai = { levels: ['low', 'high', 'max'], defaultEffort: 'high' };
          for (const name of ['claude-sonnet-4-5', 'claude-haiku-4-5']) {
            const item = preview.models.find((entry) => entry.model === name);
            assert.ok(item, `预览里没有 ${name}`);
            assert.deepEqual(item!.efforts?.anthropic, expectedAnthropic, `${name} 的 anthropic 档位不对：${JSON.stringify(item!.efforts)}`);
            assert.deepEqual(item!.efforts?.openai, expectedOpenai, `${name} 的 openai 档位不对：${JSON.stringify(item!.efforts)}`);
          }
          const change = preview.changes.find((item) => item.model === 'claude-sonnet-4-5');
          assert.ok(change, `预览没有列出 claude-sonnet-4-5 的变化：${JSON.stringify(preview.changes)}`);
          assert.ok(change!.fields.includes('efforts'), `预览差异没有 efforts：${JSON.stringify(change!.fields)}`);

          const applied = await env.apply('anthropic', preview.previewId, []);
          assert.equal(applied.status, 200, JSON.stringify(applied.json));
          const saved = await env.get();
          assert.deepEqual(
            modelOf(saved, 'anthropic', 'claude-sonnet-4-5')?.efforts?.anthropic,
            expectedAnthropic,
            '确认写入后表里没有 anthropic 档位',
          );
          assert.deepEqual(
            modelOf(saved, 'anthropic', 'claude-haiku-4-5')?.efforts?.openai,
            expectedOpenai,
            '确认写入后表里没有 openai 档位',
          );
        },
      );
    },
  );
});

test('[MODEL-29] 规则取不到档位：整次刷新失败、错误写明第几条规则与原因，已有数据保留', async () => {
  const cases: Array<{
    label: string;
    page: string;
    item: Record<string, unknown>;
    reason: RegExp;
  }> = [
    {
      label: 'field-missing',
      page: 'OpenAI: reasoning_effort accepts (low, high).',
      item: {
        protocol: 'anthropic',
        models: ['claude-*'],
        field: 'output_config\\.effort',
        levels: 'reasoning_effort accepts \\(([^)]+)\\)',
      },
      reason: /output_config|field|没有|匹配/i,
    },
    {
      label: 'unknown-level',
      page: 'output_config.effort accepts (low, ultra).',
      item: {
        protocol: 'anthropic',
        models: ['claude-*'],
        field: 'output_config\\.effort',
        levels: 'output_config\\.effort accepts \\(([^)]+)\\)',
      },
      reason: /ultra/,
    },
    {
      label: 'default-not-in-levels',
      page: 'output_config.effort accepts (low, medium, high). default anthropic (max).',
      item: {
        protocol: 'anthropic',
        models: ['claude-*'],
        field: 'output_config\\.effort',
        levels: 'output_config\\.effort accepts \\(([^)]+)\\)',
        default: 'default anthropic \\((\\w+)\\)',
      },
      reason: /max|default|默认/i,
    },
    {
      label: 'models-no-match',
      page: 'output_config.effort accepts (low, high).',
      item: {
        protocol: 'anthropic',
        models: ['missing-*'],
        field: 'output_config\\.effort',
        levels: 'output_config\\.effort accepts \\(([^)]+)\\)',
      },
      reason: /missing-\*/,
    },
  ];

  for (const item of cases) {
    const prices = `| Model | Input | Output |
| --- | --- | --- |
| claude-sonnet-4-5 | $1 | $2 |
`;
    await serve(
      { '/prices': { status: 200, body: prices }, '/efforts': { status: 200, body: item.page } },
      async (baseUrl) => {
        const rules: ModelPriceRule[] = [
          { type: 'markdown-table', url: `${baseUrl}/prices`, header: 'Model', columns: { model: 0, input: 1, output: 2 } },
          { type: 'efforts', url: `${baseUrl}/efforts`, items: [item.item] } as ModelPriceRule,
        ];
        await withEnv(
          {
            label: `efforts-fail-${item.label}`,
            model: 'claude-sonnet-4-5',
            vendors: [vendor({ models: [{ model: 'claude-sonnet-4-5', input: 3, output: 4 }], rules })],
          },
          async (env) => {
            await expectVendorLoaded(env, 'anthropic');
            const before = await env.get();
            const refreshed = await env.refresh('anthropic');
            assert.equal(refreshed.status, 400, `${item.label}: ${JSON.stringify(refreshed.json)}`);
            const error = String(refreshed.json.error ?? '');
            assert.match(error, /第\s*2\s*条规则/, `${item.label}: 错误里没有指出第 2 条规则：${error}`);
            assert.match(error, item.reason, `${item.label}: 错误里没有写明原因：${error}`);
            const after = await env.get();
            assert.deepEqual(
              after.vendors.find((entry) => entry.id === 'anthropic')!.models,
              before.vendors.find((entry) => entry.id === 'anthropic')!.models,
              `${item.label}: 刷新失败后表被改动`,
            );
          },
        );
      },
    );
  }
});

// ========================================================================
// MODEL-30：价格页的思考档位格（官方档位、手填默认档、新增档位）
// ========================================================================

test('[MODEL-30] 价格页的思考档位：按型号 × 协议列出官方档位与默认档，没有官方档位的型号没有这一项', async () => {
  const A = 'claude-sonnet-4-5';
  const B = 'claude-haiku-4-5';
  await withEnv(
    {
      label: 'page',
      model: A,
      vendors: [
        vendor({
          models: [
            entry(A, {
              efforts: {
                anthropic: { levels: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
                openai: { levels: ['minimal', 'low', 'high'], defaultEffort: 'high' },
              },
            }),
            entry(B),
          ],
        }),
      ],
      custom: { [A]: { efforts: { anthropic: { defaultEffort: 'xhigh', addedLevels: ['none'] } } } },
    },
    async (env) => {
      const table = await env.get();
      const a = modelOf(table, 'anthropic', A);
      assert.deepEqual(a?.efforts?.anthropic, { levels: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' });
      assert.deepEqual(a?.efforts?.openai, { levels: ['minimal', 'low', 'high'], defaultEffort: 'high' });
      assert.equal(modelOf(table, 'anthropic', B)?.efforts, undefined, '没有官方档位的型号不应有 efforts');
      // 手填的默认档与新增档位、预设清单随价格页一起下发。
      assert.deepEqual(table.custom.models[A]?.efforts?.anthropic, { defaultEffort: 'xhigh', addedLevels: ['none'] });
      assert.ok(Array.isArray(table.presets), '价格页没有下发预设清单');
    },
  );
});

test('[MODEL-30] 手填默认档：写入后成为这个模型的默认档，清空后回到官方默认档；不在档位列表里或不合规则的名字 400', async () => {
  const MODEL = 'claude-sonnet-4-5';
  const official: ModelEffortSpec = { levels: ['low', 'medium', 'high'], defaultEffort: 'medium' };
  const cell = { effort: 'anthropic' as const, defaultEffort: true as const };
  await withEnv(
    { label: 'default-cell', model: MODEL, vendors: [vendor({ models: [entry(MODEL, { efforts: { anthropic: official } })] })] },
    async (env) => {
      assert.equal((await env.capabilities(MODEL)).defaultEffort, 'medium', '没有手填时默认档是官方默认档');

      const set = await env.cell({ model: MODEL, cell, value: 'high' });
      assert.equal(set.status, 200, JSON.stringify(set.json));
      assert.equal(readCustom(env.home).models[MODEL]?.efforts?.anthropic?.defaultEffort, 'high', '手填默认档没有写进文件');
      const manual = await env.capabilities(MODEL);
      assert.equal(manual.defaultEffort, 'high', '手填默认档没有成为默认档');
      assert.deepEqual(manual.efforts, ['low', 'medium', 'high'], '手填默认档不改变档位列表');

      const cleared = await env.cell({ model: MODEL, cell, value: null });
      assert.equal(cleared.status, 200, JSON.stringify(cleared.json));
      assert.equal(
        readCustom(env.home).models[MODEL]?.efforts?.anthropic?.defaultEffort,
        undefined,
        '清空后文件里不应再有手填默认档',
      );
      assert.equal((await env.capabilities(MODEL)).defaultEffort, 'medium', '清空后应回到官方默认档');

      const again = await env.cell({ model: MODEL, cell, value: null });
      assert.equal(again.status, 200, '本来就没有手填时清空也应返回 200');

      const notInList = await env.cell({ model: MODEL, cell, value: 'max' });
      assert.equal(notInList.status, 400, `不在档位列表里的默认档应 400：${JSON.stringify(notInList.json)}`);
      assert.match(String(notInList.json.error), /max/, `错误里没有写明是哪个档位：${notInList.json.error}`);

      const badName = await env.cell({ model: MODEL, cell, value: 'High!' });
      assert.equal(badName.status, 400, JSON.stringify(badName.json));
      assert.equal(badName.json.error, LEVEL_NAME_RULE);

      const outside = await env.cell({ model: 'deepseek-v4-pro', cell, value: 'high' });
      assert.equal(outside.status, 400, JSON.stringify(outside.json));
      assert.equal(outside.json.error, '表里没有模型 deepseek-v4-pro，表外型号不能在价格页手填');
    },
  );
});

test('[MODEL-30] 新增档位：名字手写、不限六个官方名字，按添加顺序接在后面；新增的能删（删掉手填默认档时一并清空），官方档位不能删', async () => {
  const MODEL = 'claude-sonnet-4-5';
  const official: ModelEffortSpec = { levels: ['low', 'high'], defaultEffort: 'low' };
  const level = (name: string) => ({ effort: 'anthropic' as const, level: name });
  await withEnv(
    { label: 'added-levels', model: MODEL, vendors: [vendor({ models: [entry(MODEL, { efforts: { anthropic: official } })] })] },
    async (env) => {
      for (const name of ['none', 'ultra-2']) {
        const added = await env.cell({ model: MODEL, cell: level(name), value: true });
        assert.equal(added.status, 200, JSON.stringify(added.json));
      }
      assert.deepEqual(readCustom(env.home).models[MODEL]?.efforts?.anthropic?.addedLevels, ['none', 'ultra-2']);
      assert.deepEqual(
        (await env.capabilities(MODEL)).efforts,
        ['low', 'high', 'none', 'ultra-2'],
        '新增档位应接在官方档位后面',
      );

      // 已在列表里的名字不能再加；不合规则的名字 400。
      for (const name of ['none', 'low']) {
        const dup = await env.cell({ model: MODEL, cell: level(name), value: true });
        assert.equal(dup.status, 400, `${name} 已在档位列表里，不应能再加：${JSON.stringify(dup.json)}`);
      }
      const badName = await env.cell({ model: MODEL, cell: level('None'), value: true });
      assert.equal(badName.status, 400, JSON.stringify(badName.json));
      assert.equal(badName.json.error, LEVEL_NAME_RULE);

      // 把手填默认档设成新增档位，再删掉它：默认档一并清空。
      const setDefault = await env.cell({ model: MODEL, cell: { effort: 'anthropic', defaultEffort: true }, value: 'ultra-2' });
      assert.equal(setDefault.status, 200, JSON.stringify(setDefault.json));
      assert.equal((await env.capabilities(MODEL)).defaultEffort, 'ultra-2');
      const removed = await env.cell({ model: MODEL, cell: level('ultra-2'), value: null });
      assert.equal(removed.status, 200, JSON.stringify(removed.json));
      const custom = readCustom(env.home).models[MODEL]?.efforts?.anthropic;
      assert.deepEqual(custom?.addedLevels, ['none'], '删掉的新增档位应从文件里消失');
      assert.equal(custom?.defaultEffort, undefined, '删掉的正是手填默认档时，手填默认档应一并清空');
      const after = await env.capabilities(MODEL);
      assert.deepEqual(after.efforts, ['low', 'high', 'none']);
      assert.equal(after.defaultEffort, 'low', '手填默认档被清掉后回到官方默认档');

      // 官方档位不能删。
      const officialLevel = await env.cell({ model: MODEL, cell: level('low'), value: null });
      assert.equal(officialLevel.status, 400, `官方档位不应能删：${JSON.stringify(officialLevel.json)}`);
    },
  );
});

test('[MODEL-30] 新增的档位不参与刷新冲突', async () => {
  const MODEL = 'claude-sonnet-4-5';
  const prices = `| Model | Input | Output |
| --- | --- | --- |
| ${MODEL} | $3 | $6 |
`;
  await serve({ '/prices': { status: 200, body: prices } }, async (baseUrl) => {
    await withEnv(
      {
        label: 'added-no-conflict',
        model: MODEL,
        vendors: [
          vendor({
            models: [{ model: MODEL, input: 1, output: 2 }],
            rules: [{ type: 'markdown-table', url: `${baseUrl}/prices`, header: 'Model', columns: { model: 0, input: 1, output: 2 } }],
          }),
        ],
        custom: { [MODEL]: { efforts: { anthropic: { addedLevels: ['none'] } } } },
      },
      async (env) => {
        const refreshed = await env.refresh('anthropic');
        assert.equal(refreshed.status, 200, JSON.stringify(refreshed.json));
        assert.deepEqual(refreshed.json.preview.conflicts, [], '新增的档位不应被列为冲突');
        const applied = await env.apply('anthropic', refreshed.json.preview.previewId, []);
        assert.equal(applied.status, 200, JSON.stringify(applied.json));
        assert.deepEqual(
          readCustom(env.home).models[MODEL]?.efforts?.anthropic?.addedLevels,
          ['none'],
          '刷新不应动新增的档位',
        );
      },
    );
  });
});

// ========================================================================
// MODEL-31：显示的就是发给上游的
// ========================================================================

test('[MODEL-31] 官方档位按原名发在协议字段里（max / xhigh 不降成 high）；未选或不在档位里时不发，也不发 thinking', async () => {
  const MODEL = 'claude-sonnet-4-5';
  const levels: ReasoningEffort[] = ['low', 'high', 'xhigh', 'max'];
  const files = (protocol: EffortProtocol) => (home: string) => {
    writeTableFile(home, [vendor({ models: [entry(MODEL, { efforts: { [protocol]: { levels, defaultEffort: 'high' } } })] })]);
    writeCustom(home);
    writeLitellmPlaceholder(home);
  };

  await withData('send-anthropic', files('anthropic'), async () => {
    const profile = storedProfile('anthropic', MODEL);
    for (const effort of levels) {
      await withFetchStub(anthropicOk, async (bodies) => {
        await streamAnthropic(streamRequest(profile, { effort }));
        const body = bodies.at(-1)!;
        assert.deepEqual(
          body.output_config,
          { effort },
          `官方档位 ${effort} 没有按原名发在 output_config.effort：${JSON.stringify(body.output_config)}`,
        );
        assert.equal(body.thinking, undefined, `官方档位存在时不应发 thinking：${JSON.stringify(body.thinking)}`);
      });
    }
    for (const effort of [undefined, 'off', 'medium'] as Array<ModelEffortLevel | undefined>) {
      await withFetchStub(anthropicOk, async (bodies) => {
        await streamAnthropic(streamRequest(profile, { effort }));
        const body = bodies.at(-1)!;
        assert.equal(body.output_config, undefined, `${effort ?? '未选'} 时不应发 output_config：${JSON.stringify(body.output_config)}`);
        assert.equal(body.thinking, undefined, `${effort ?? '未选'} 时不应发 thinking：${JSON.stringify(body.thinking)}`);
      });
    }
  });

  await withData('send-openai', files('openai'), async () => {
    const profile = storedProfile('openai-compatible', MODEL);
    for (const effort of levels) {
      await withFetchStub(() => OPENAI_OK, async (bodies) => {
        await streamOpenAI(streamRequest(profile, { effort }));
        assert.equal(
          bodies.at(-1)!.reasoning_effort,
          effort,
          `官方档位 ${effort} 没有按原名发在 reasoning_effort：${JSON.stringify(bodies.at(-1)!.reasoning_effort)}`,
        );
      });
    }
    for (const effort of [undefined, 'off', 'medium'] as Array<ModelEffortLevel | undefined>) {
      await withFetchStub(() => OPENAI_OK, async (bodies) => {
        await streamOpenAI(streamRequest(profile, { effort }));
        assert.equal(
          bodies.at(-1)!.reasoning_effort,
          undefined,
          `${effort ?? '未选'} 时不应发 reasoning_effort：${JSON.stringify(bodies.at(-1)!.reasoning_effort)}`,
        );
      });
    }
  });
});

test('[MODEL-31] 会话没有单独选档位：有手填默认档就按它发，没有就不发思考参数（官方默认档不由产品发出去）', async () => {
  const MODEL = 'claude-sonnet-4-5';
  const official = {
    anthropic: { levels: ['low', 'high', 'max'], defaultEffort: 'high' },
    openai: { levels: ['low', 'high', 'max'], defaultEffort: 'high' },
  };
  const files = (manual?: string) => (home: string) => {
    writeTableFile(home, [vendor({ models: [entry(MODEL, { efforts: official })] })]);
    writeCustom(
      home,
      manual ? { [MODEL]: { efforts: { anthropic: { defaultEffort: manual }, openai: { defaultEffort: manual } } } } : {},
    );
    writeLitellmPlaceholder(home);
  };

  await withData('send-manual-default', files('low'), async () => {
    await withFetchStub(anthropicOk, async (bodies) => {
      await streamAnthropic(streamRequest(storedProfile('anthropic', MODEL)));
      const body = bodies.at(-1)!;
      assert.deepEqual(body.output_config, { effort: 'low' }, '会话没选档位时应按手填默认档发');
      assert.equal(body.thinking, undefined);
    });
    await withFetchStub(() => OPENAI_OK, async (bodies) => {
      await streamOpenAI(streamRequest(storedProfile('openai-compatible', MODEL)));
      assert.equal(bodies.at(-1)!.reasoning_effort, 'low', '会话没选档位时应按手填默认档发');
    });
  });

  await withData('send-no-default', files(), async () => {
    await withFetchStub(anthropicOk, async (bodies) => {
      await streamAnthropic(streamRequest(storedProfile('anthropic', MODEL)));
      const body = bodies.at(-1)!;
      assert.equal(body.output_config, undefined, '没有手填默认档时不应发 output_config（官方默认档由上游自己用）');
      assert.equal(body.thinking, undefined);
    });
    await withFetchStub(() => OPENAI_OK, async (bodies) => {
      await streamOpenAI(streamRequest(storedProfile('openai-compatible', MODEL)));
      assert.equal(bodies.at(-1)!.reasoning_effort, undefined, '没有手填默认档时不应发 reasoning_effort');
    });
  });
});

test('[MODEL-31] 发在哪个字段由预设的形状决定：预算形状发 thinking 预算，自适应发 adaptive + output_config.effort，OpenAI 形状发 reasoning_effort', async () => {
  const BUDGET = 'claude-sonnet-4-5';
  const ADAPTIVE = 'claude-haiku-4-5';
  const OPENAI = 'claude-opus-4-5';
  await withData(
    'send-shapes',
    (home) => {
      writeTableFile(home, [vendor({ models: [entry(BUDGET), entry(ADAPTIVE), entry(OPENAI)] })]);
      writeCustom(home, {
        [BUDGET]: { efforts: { anthropic: { presetId: 'p-budget', addedLevels: ['none'] } } },
        [ADAPTIVE]: { efforts: { anthropic: { presetId: 'p-adaptive', addedLevels: ['off'] } } },
        [OPENAI]: { efforts: { openai: { presetId: 'p-openai', addedLevels: ['off', 'none'] } } },
      });
      writePresets(home, FIXTURE_PRESETS);
      writeLitellmPlaceholder(home);
    },
    async () => {
      const anthropicProfile = storedProfile('anthropic', BUDGET);
      // 预算形状：thinking 预算 = 预设里这一档的预算；新增档位没有预算时用 1024；不发 output_config。
      for (const [effort, budget] of [
        ['low', 2048],
        ['high', 16384],
        ['none', 1024],
      ] as const) {
        await withFetchStub(anthropicOk, async (bodies) => {
          await streamAnthropic(streamRequest(anthropicProfile, { effort }));
          const body = bodies.at(-1)!;
          assert.deepEqual(body.thinking, { type: 'enabled', budget_tokens: budget }, `预算形状下 ${effort} 的 thinking 不对`);
          assert.equal(body.output_config, undefined, '预算形状不发 output_config');
        });
      }
      // 上限更小：预算夹到 max_tokens − 1。
      await withFetchStub(anthropicOk, async (bodies) => {
        await streamAnthropic(streamRequest(anthropicProfile, { effort: 'high', maxOutputTokens: 8192 }));
        assert.equal(bodies.at(-1)!.thinking.budget_tokens, 8191, '预算没有夹到 max_tokens − 1');
      });
      // off 与不在列表里的档位：不发。
      for (const effort of ['off', 'medium'] as ModelEffortLevel[]) {
        await withFetchStub(anthropicOk, async (bodies) => {
          await streamAnthropic(streamRequest(anthropicProfile, { effort }));
          const body = bodies.at(-1)!;
          assert.equal(body.thinking, undefined, `${effort} 时不应发 thinking`);
          assert.equal(body.output_config, undefined, `${effort} 时不应发 output_config`);
        });
      }

      // 自适应形状：adaptive + output_config.effort（按原名）；off 是真的关掉思考。
      const adaptiveProfile = storedProfile('anthropic', ADAPTIVE);
      for (const effort of ['low', 'high', 'xhigh', 'max'] as ModelEffortLevel[]) {
        await withFetchStub(anthropicOk, async (bodies) => {
          await streamAnthropic(streamRequest(adaptiveProfile, { effort }));
          const body = bodies.at(-1)!;
          assert.deepEqual(body.thinking, { type: 'adaptive', display: 'summarized' }, `自适应形状下 ${effort} 的 thinking 不对`);
          assert.deepEqual(body.output_config, { effort }, `自适应形状下 ${effort} 没有按原名发在 output_config.effort`);
        });
      }
      await withFetchStub(anthropicOk, async (bodies) => {
        await streamAnthropic(streamRequest(adaptiveProfile, { effort: 'off' }));
        const body = bodies.at(-1)!;
        assert.deepEqual(body.thinking, { type: 'disabled' }, '自适应形状下选 off 应显式关掉思考');
        assert.equal(body.output_config, undefined, 'off 时不应发 output_config');
      });

      // OpenAI 形状：reasoning_effort（新增的档位名原样发）；off 不发。
      const openaiProfile = storedProfile('openai-compatible', OPENAI);
      for (const effort of ['minimal', 'low', 'high', 'none'] as ModelEffortLevel[]) {
        await withFetchStub(() => OPENAI_OK, async (bodies) => {
          await streamOpenAI(streamRequest(openaiProfile, { effort }));
          assert.equal(bodies.at(-1)!.reasoning_effort, effort, `OpenAI 形状下 ${effort} 没有按原名发在 reasoning_effort`);
        });
      }
      for (const effort of ['off', 'max'] as ModelEffortLevel[]) {
        await withFetchStub(() => OPENAI_OK, async (bodies) => {
          await streamOpenAI(streamRequest(openaiProfile, { effort }));
          assert.equal(bodies.at(-1)!.reasoning_effort, undefined, `${effort} 时不应发 reasoning_effort`);
        });
      }
    },
  );
});

// ========================================================================
// MODEL-32：预设、新增档位与官方模型表都没有档位时以上游声明为准
// ========================================================================

test('[MODEL-32] 预设、新增档位与官方模型表都没有档位时以上游模型列表接口的声明为准（能力接口路径）', async () => {
  const MODEL = 'claude-sonnet-4-5';

  // 上游声明了明确的档位列表。
  await withEnv(
    { label: 'upstream-levels', model: MODEL, modelsList: { data: [{ id: MODEL, efforts: ['low', 'high'] }], has_more: false } },
    async (env) => {
      assert.deepEqual((await env.capabilities(MODEL)).efforts, ['low', 'high'], '上游声明的档位没有作为最后一档来源');
    },
  );

  // 上游明确声明不支持思考：空数组（不显示思考强度）。
  await withEnv(
    {
      label: 'upstream-none',
      model: MODEL,
      modelsList: { data: [{ id: MODEL, capabilities: { thinking: { supported: false } } }], has_more: false },
    },
    async (env) => {
      assert.deepEqual((await env.capabilities(MODEL)).efforts, [], '上游声明不支持思考时应是空数组');
    },
  );

  // 只声明「支持」而不给档位列表：不补任何档位，模型照常可以发送。
  await withEnv(
    {
      label: 'upstream-supported-only',
      model: MODEL,
      modelsList: {
        data: [{ id: MODEL, capabilities: { thinking: { supported: true } }, supported_parameters: ['reasoning_effort'] }],
        has_more: false,
      },
    },
    async (env) => {
      const info = await env.capabilities(MODEL);
      assert.equal(Object.hasOwn(info, 'efforts'), false, `只声明支持、不给档位列表时不应补档位：${JSON.stringify(info.efforts)}`);
      const result = await env.turn('[#upstream-supported] 请回答');
      assert.equal(result.reason, 'done', `上游只声明支持思考时模型应照常发送：${result.error}`);
    },
  );
});

test('[MODEL-32] 上游声明同样决定模型列表与发送：声明的档位按协议原名发，没声明的不发', async () => {
  const MODEL = 'claude-sonnet-4-5';
  await withEnv(
    {
      label: 'upstream-list',
      model: MODEL,
      modelsList: { data: [{ id: MODEL, reasoning_efforts: ['low', 'high'] }], has_more: false },
    },
    async (env) => {
      const listed = await env.listModels();
      assert.equal(listed.ok, true, listed.error);
      const item = listed.models.find((entry) => entry.id === MODEL);
      assert.ok(item, `模型列表里没有 ${MODEL}：${JSON.stringify(listed.models)}`);
      assert.deepEqual(item!.efforts, ['low', 'high'], '模型列表没有带上上游声明的档位');
    },
  );

  await withData(
    'upstream-send',
    (home) => {
      writeTableFile(home, [vendor({ models: [entry(MODEL)] })]);
      writeCustom(home);
      writeLitellmPlaceholder(home);
    },
    async () => {
      await withFetchStub(anthropicOk, async (bodies) => {
        await streamAnthropic(
          streamRequest(storedProfile('anthropic', MODEL), { effort: 'high', upstreamEfforts: ['low', 'high'] }),
        );
        const body = bodies.at(-1)!;
        assert.deepEqual(body.output_config, { effort: 'high' }, '上游声明的档位应按原名发在 output_config.effort');
        assert.equal(body.thinking, undefined);
      });
      for (const effort of [undefined, 'max'] as Array<ModelEffortLevel | undefined>) {
        await withFetchStub(anthropicOk, async (bodies) => {
          await streamAnthropic(streamRequest(storedProfile('anthropic', MODEL), { effort, upstreamEfforts: ['low', 'high'] }));
          const body = bodies.at(-1)!;
          assert.equal(body.output_config, undefined, `${effort ?? '未选'} 时不应发 output_config`);
          assert.equal(body.thinking, undefined, `${effort ?? '未选'} 时不应发 thinking`);
        });
      }
      await withFetchStub(() => OPENAI_OK, async (bodies) => {
        await streamOpenAI(streamRequest(storedProfile('openai-compatible', MODEL), { effort: 'low', upstreamEfforts: ['low'] }));
        assert.equal(bodies.at(-1)!.reasoning_effort, 'low', '上游声明的档位应按原名发在 reasoning_effort');
      });
    },
  );
});

// ========================================================================
// MODEL-46：思考档位预设
// ========================================================================

const INITIAL_PRESETS: Array<{
  id: string;
  shape: ModelEffortShape;
  levels: ModelEffortLevel[];
  labels: Record<string, string>;
  budgets?: Record<string, number>;
}> = [
  {
    id: 'anthropic',
    shape: 'anthropic-budget',
    levels: ['off', 'low', 'medium', 'high', 'max'],
    labels: { off: '关', low: '低 · 2K', medium: '中 · 8K', high: '高 · 16K', max: '最高 · 32K' },
    budgets: { low: 2048, medium: 8192, high: 16384, max: 32000 },
  },
  {
    id: 'anthropic-adaptive',
    shape: 'anthropic-adaptive',
    levels: ['low', 'medium', 'high', 'xhigh', 'max'],
    labels: { low: '低 · low', medium: '中 · medium', high: '高 · high', xhigh: '超高 · xhigh', max: '最高 · max' },
  },
  {
    id: 'openai-minimal',
    shape: 'openai',
    levels: ['minimal', 'low', 'medium', 'high'],
    labels: { minimal: '极低 · minimal', low: '低 · low', medium: '中 · medium', high: '高 · high' },
  },
  {
    id: 'openai-reasoning',
    shape: 'openai',
    levels: ['low', 'medium', 'high'],
    labels: { low: '低 · low', medium: '中 · medium', high: '高 · high' },
  },
  { id: 'gemini', shape: 'openai', levels: ['low', 'medium', 'high'], labels: {} },
  { id: 'grok-mini', shape: 'openai', levels: ['low', 'high'], labels: { low: '低 · low', high: '高 · high' } },
  {
    id: 'grok',
    shape: 'openai',
    levels: ['low', 'medium', 'high'],
    labels: { low: '低 · low', medium: '中 · medium', high: '高 · high' },
  },
];

test('[MODEL-46] 随安装自带的七份预设：id、形状、档位、显示名与预算；没有预设文件时建立并写盘', async () => {
  await withEnv({ label: 'presets-initial', model: 'claude-sonnet-4-5' }, async (env) => {
    const listed = await env.presets();
    assert.equal(listed.status, 200, JSON.stringify(listed.json));
    const presets = listed.json.presets as ModelEffortPreset[];
    assert.equal(presets.length, 7, `初始预设应是七份：${JSON.stringify(presets.map((item) => item.id))}`);
    const byId = new Map(presets.map((preset) => [preset.id, preset]));
    for (const expected of INITIAL_PRESETS) {
      const preset = byId.get(expected.id);
      assert.ok(preset, `没有预设 ${expected.id}`);
      assert.equal(preset.name, expected.id, '初始预设的名字就是 id');
      assert.equal(preset.shape, expected.shape, `${expected.id} 的形状不对`);
      assert.deepEqual(preset.levels, expected.levels, `${expected.id} 的档位不对`);
      assert.deepEqual(preset.labels ?? {}, expected.labels, `${expected.id} 的显示名不对`);
      assert.deepEqual(preset.budgets ?? null, expected.budgets ?? null, `${expected.id} 的预算不对`);
      assert.equal(Object.hasOwn(preset, 'defaultEffort'), false, '预设不带默认档');
    }

    const onDisk = JSON.parse(readFileSync(path.join(env.home, 'model-effort-presets.json'), 'utf8')) as {
      version?: number;
      presets?: ModelEffortPreset[];
    };
    assert.equal(onDisk.version, 1, '预设文件没有写盘或版本不对');
    assert.equal(onDisk.presets?.length, 7, '预设文件里不是七份');
    assert.equal((await env.get()).presets.length, 7, '价格页没有带上预设清单');
  });
});

test('[MODEL-46] 预设增删改查：新增由服务端生成 id，校验失败 400，不存在的预设 404，改完写盘', async () => {
  await withEnv({ label: 'presets-crud', model: 'claude-sonnet-4-5' }, async (env) => {
    const created = await env.createPreset({
      name: '我的预设',
      shape: 'openai',
      levels: ['low', 'ultra'],
      labels: { low: '低', ultra: '极高' },
    });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    const preset = created.json.preset as ModelEffortPreset;
    assert.equal(typeof preset.id, 'string', '新增的预设没有 id');
    assert.ok(preset.id.length > 0, '新增的预设 id 为空');
    assert.equal(
      INITIAL_PRESETS.some((item) => item.id === preset.id),
      false,
      '新增预设的 id 不应与初始预设相同',
    );
    assert.equal(preset.name, '我的预设');
    assert.equal(preset.shape, 'openai');
    assert.deepEqual(preset.levels, ['low', 'ultra']);
    assert.deepEqual(preset.labels, { low: '低', ultra: '极高' });
    assert.equal(preset.budgets, undefined, '非预算形状不带预算');

    // id 不由请求指定。
    const withId = await env.createPreset({ id: 'chosen-by-client', name: '第二个', shape: 'anthropic-adaptive', levels: ['low'] });
    assert.equal(withId.status, 200, JSON.stringify(withId.json));
    assert.notEqual(withId.json.preset.id, 'chosen-by-client', '预设 id 不应由请求指定');

    // 只填名字：档位先为空，之后在模型的下拉里用「新增档位」补。
    const nameOnly = await env.createPreset({ name: '只有名字', shape: 'openai', levels: [] });
    assert.equal(nameOnly.status, 200, JSON.stringify(nameOnly.json));
    assert.deepEqual(nameOnly.json.preset.levels, [], '只填名字新增的预设应不带档位');

    // 校验失败 400。
    const invalid: Array<[string, Record<string, unknown>]> = [
      ['名字为空', { name: '   ', shape: 'openai', levels: ['low'] }],
      ['名字超过 40 字', { name: '长'.repeat(41), shape: 'openai', levels: ['low'] }],
      ['档位重复', { name: 'x', shape: 'openai', levels: ['low', 'low'] }],
      ['档位名不合规则', { name: 'x', shape: 'openai', levels: ['Low'] }],
      ['显示名的键不在档位里', { name: 'x', shape: 'openai', levels: ['low'], labels: { high: '高' } }],
      ['显示名为空', { name: 'x', shape: 'openai', levels: ['low'], labels: { low: '' } }],
      ['显示名超过 40 字', { name: 'x', shape: 'openai', levels: ['low'], labels: { low: '长'.repeat(41) } }],
      ['形状不对', { name: 'x', shape: 'gemini', levels: ['low'] }],
      ['非预算形状带预算', { name: 'x', shape: 'openai', levels: ['low'], budgets: { low: 2048 } }],
      ['预算不是正整数', { name: 'x', shape: 'anthropic-budget', levels: ['off', 'low'], budgets: { low: 0 } }],
      ['off 带预算', { name: 'x', shape: 'anthropic-budget', levels: ['off', 'low'], budgets: { off: 1024, low: 2048 } }],
    ];
    for (const [label, input] of invalid) {
      const res = await env.createPreset(input);
      assert.equal(res.status, 400, `${label}：${JSON.stringify(res.json)}`);
    }
    const missingBudget = await env.createPreset({
      name: '缺预算',
      shape: 'anthropic-budget',
      levels: ['off', 'low', 'high'],
      budgets: { low: 2048 },
    });
    assert.equal(missingBudget.status, 400, JSON.stringify(missingBudget.json));
    assert.equal(missingBudget.json.error, '预设「缺预算」的档位 high 没有预算');

    // 改：补丁，没给的字段不变；给了 levels 时不在新 levels 里的 labels / budgets 丢掉；校验作用在合并后的结果上。
    const budget = await env.createPreset({
      name: '预算',
      shape: 'anthropic-budget',
      levels: ['off', 'low', 'high'],
      labels: { off: '关', low: '低', high: '高' },
      budgets: { low: 2048, high: 16384 },
    });
    assert.equal(budget.status, 200, JSON.stringify(budget.json));
    const budgetId = budget.json.preset.id as string;
    const renamed = await env.updatePreset(budgetId, { name: '预算改名' });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
    assert.equal(renamed.json.preset.name, '预算改名');
    assert.deepEqual(renamed.json.preset.levels, ['off', 'low', 'high'], '没给的字段应保持不变');
    assert.deepEqual(renamed.json.affected, [], '只是改名时没有模型受影响');
    const shrunk = await env.updatePreset(budgetId, { levels: ['off', 'low'] });
    assert.equal(shrunk.status, 200, JSON.stringify(shrunk.json));
    assert.deepEqual(shrunk.json.preset.labels, { off: '关', low: '低' }, '不在新档位里的显示名应丢掉');
    assert.deepEqual(shrunk.json.preset.budgets, { low: 2048 }, '不在新档位里的预算应丢掉');
    const mergedInvalid = await env.updatePreset(budgetId, { levels: ['off', 'low', 'max'] });
    assert.equal(mergedInvalid.status, 400, `合并后缺预算应 400：${JSON.stringify(mergedInvalid.json)}`);
    assert.equal(mergedInvalid.json.error, '预设「预算改名」的档位 max 没有预算');

    // 不存在的预设 404。
    for (const res of [await env.updatePreset('no-such-preset', { name: 'x' }), await env.deletePreset('no-such-preset')]) {
      assert.equal(res.status, 404, JSON.stringify(res.json));
      assert.equal(res.json.error, '预设不存在');
    }

    // 删。
    const removed = await env.deletePreset(preset.id);
    assert.equal(removed.status, 200, JSON.stringify(removed.json));
    assert.equal(
      (removed.json.presets as ModelEffortPreset[]).some((item) => item.id === preset.id),
      false,
      '删掉的预设仍在清单里',
    );

    // 写盘：删掉的不会补回，改过的留在文件里。
    const onDisk = JSON.parse(readFileSync(path.join(env.home, 'model-effort-presets.json'), 'utf8')) as {
      presets: ModelEffortPreset[];
    };
    assert.equal(onDisk.presets.some((item) => item.id === preset.id), false, '删掉的预设还在文件里');
    const stored = onDisk.presets.find((item) => item.id === budgetId);
    assert.equal(stored?.name, '预算改名', '改过的预设没有写进文件');
    assert.deepEqual(stored?.levels, ['off', 'low']);
  });
});

test('[MODEL-46] 给模型选预设：档位就是预设的档位并带显示名，可以取消；形状与协议不符或预设不存在 400', async () => {
  const MODEL = 'claude-sonnet-4-5';
  const official = {
    anthropic: { levels: ['low', 'high'], defaultEffort: 'low' },
    openai: { levels: ['low', 'medium'], defaultEffort: 'medium' },
  };
  const vendors = [vendor({ models: [entry(MODEL, { efforts: official })] })];
  await withEnv({ label: 'select-preset', model: MODEL, vendors }, async (env) => {
    const selected = await env.cell({ model: MODEL, cell: { effort: 'anthropic', preset: 'anthropic-adaptive' }, value: true });
    assert.equal(selected.status, 200, JSON.stringify(selected.json));
    assert.equal(readCustom(env.home).models[MODEL]?.efforts?.anthropic?.presetId, 'anthropic-adaptive');
    const info = await env.capabilities(MODEL);
    assert.deepEqual(info.efforts, ['low', 'medium', 'high', 'xhigh', 'max'], '选了预设后档位应是预设的档位');
    assert.equal(info.effortLabels?.xhigh, '超高 · xhigh', '显示名应来自预设');
    assert.equal(info.defaultEffort, 'low', '官方默认档仍在预设档位里时作为显示用默认档');

    const cancelled = await env.cell({ model: MODEL, cell: { effort: 'anthropic', preset: 'anthropic-adaptive' }, value: null });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.json));
    assert.equal(readCustom(env.home).models[MODEL]?.efforts?.anthropic?.presetId, undefined, '取消后文件里不应再有 presetId');
    const back = await env.capabilities(MODEL);
    assert.deepEqual(back.efforts, ['low', 'high'], '取消预设后回到官方档位');
    assert.equal(back.effortLabels, undefined, '没有预设时没有显示名');

    const again = await env.cell({ model: MODEL, cell: { effort: 'anthropic', preset: 'anthropic-adaptive' }, value: null });
    assert.equal(again.status, 200, '本来就没选时取消也应返回 200');

    // 形状与协议不符。
    const wrong = await env.cell({ model: MODEL, cell: { effort: 'anthropic', preset: 'openai-minimal' }, value: true });
    assert.equal(wrong.status, 400, JSON.stringify(wrong.json));
    assert.equal(wrong.json.error, '预设「openai-minimal」是 OpenAI 形状，不能用在 Anthropic 协议下');
    const wrongOpenai = await env.cell({ model: MODEL, cell: { effort: 'openai', preset: 'anthropic' }, value: true });
    assert.equal(wrongOpenai.status, 400, JSON.stringify(wrongOpenai.json));
    assert.match(String(wrongOpenai.json.error), /预设「anthropic」.*形状.*不能用在 OpenAI 协议下/);

    const missing = await env.cell({ model: MODEL, cell: { effort: 'anthropic', preset: 'no-such-preset' }, value: true });
    assert.equal(missing.status, 400, JSON.stringify(missing.json));
    assert.match(String(missing.json.error), /预设/);

    // OpenAI 协议下选 OpenAI 形状的预设。
    const openai = await env.cell({ model: MODEL, cell: { effort: 'openai', preset: 'openai-reasoning' }, value: true });
    assert.equal(openai.status, 200, JSON.stringify(openai.json));
    assert.equal(readCustom(env.home).models[MODEL]?.efforts?.openai?.presetId, 'openai-reasoning');
  });

  // OpenAI 兼容账号看到的是 OpenAI 协议下的档位。
  await withEnv(
    {
      label: 'select-preset-openai',
      kind: 'openai-compatible',
      model: MODEL,
      vendors,
      custom: { [MODEL]: { efforts: { openai: { presetId: 'openai-reasoning' } } } },
    },
    async (env) => {
      const info = await env.capabilities(MODEL);
      assert.deepEqual(info.efforts, ['low', 'medium', 'high']);
      assert.equal(info.defaultEffort, 'medium', '官方默认档仍在预设档位里时作为显示用默认档');
    },
  );
});

test('[MODEL-46] 改预设：引用它的模型立刻跟着变，手填默认档不在新档位里时不生效并由 affected 报出；删预设：引用一并清掉并由 affected 报出', async () => {
  const A = 'claude-sonnet-4-5';
  const B = 'claude-haiku-4-5';
  const C = 'claude-opus-4-5';
  const P1: ModelEffortPreset = {
    id: 'p-one',
    name: '预设一',
    shape: 'anthropic-budget',
    levels: ['off', 'low', 'high'],
    labels: { off: '关', low: '低', high: '高' },
    budgets: { low: 2048, high: 16384 },
  };
  const P2: ModelEffortPreset = {
    id: 'p-two',
    name: '预设二',
    shape: 'anthropic-adaptive',
    levels: ['low', 'high'],
    labels: { low: '低', high: '高' },
  };
  await withEnv(
    {
      label: 'preset-effects',
      model: A,
      presets: [P1, P2],
      vendors: [vendor({ models: [entry(A), entry(B), entry(C)] })],
      custom: {
        [A]: { efforts: { anthropic: { presetId: 'p-one', defaultEffort: 'high' } } },
        [B]: { efforts: { anthropic: { presetId: 'p-one', defaultEffort: 'low' } } },
        [C]: { efforts: { anthropic: { presetId: 'p-two' } } },
      },
    },
    async (env) => {
      const before = await env.capabilities(A);
      assert.deepEqual(before.efforts, ['off', 'low', 'high']);
      assert.equal(before.defaultEffort, 'high');

      const renamed = await env.updatePreset('p-one', { name: '预设一改名' });
      assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
      assert.deepEqual(renamed.json.affected, [], '只是改名时没有模型受影响');

      const shrunk = await env.updatePreset('p-one', { levels: ['off', 'low'] });
      assert.equal(shrunk.status, 200, JSON.stringify(shrunk.json));
      assert.deepEqual(
        shrunk.json.affected,
        [{ model: A, protocol: 'anthropic', reason: 'default-removed' }],
        '手填默认档不在新档位里的模型应被报出',
      );
      const after = await env.capabilities(A);
      assert.deepEqual(after.efforts, ['off', 'low'], '引用它的模型应立刻跟着变');
      assert.equal(Object.hasOwn(after, 'defaultEffort'), false, '不在档位列表里的手填默认档不生效');
      assert.equal(
        readCustom(env.home).models[A]?.efforts?.anthropic?.defaultEffort,
        'high',
        '不生效的手填默认档应留在文件里，不自动清掉',
      );
      const other = await env.capabilities(B);
      assert.deepEqual(other.efforts, ['off', 'low']);
      assert.equal(other.defaultEffort, 'low', '仍在档位列表里的手填默认档照常生效');

      const removed = await env.deletePreset('p-two');
      assert.equal(removed.status, 200, JSON.stringify(removed.json));
      assert.deepEqual(removed.json.affected, [{ model: C, protocol: 'anthropic', reason: 'preset-removed' }]);
      assert.equal(
        readCustom(env.home).models[C]?.efforts?.anthropic?.presetId,
        undefined,
        '删预设时应清掉引用它的 presetId',
      );
      assert.equal(
        Object.hasOwn(await env.capabilities(C), 'efforts'),
        false,
        '没有预设、官方也没有档位时不显示思考强度',
      );
    },
  );
});

test('[MODEL-46] 升级时给官方模型表里已有的型号一次性选好旧规则会给的那份预设，之后不再自动选', async () => {
  const home = tempDir('preset-migration');
  try {
    const table = (extra: ModelPriceEntry[] = []) => [
      vendor({
        id: 'anthropic',
        label: 'Anthropic',
        models: [
          entry('claude-opus-5-5'),
          entry('claude-opus-4-8'),
          entry('claude-sonnet-4-5'),
          entry('claude-haiku-4-5'),
          ...extra,
        ],
      }),
      vendor({ id: 'openai', label: 'OpenAI', models: [entry('gpt-5.2'), entry('o3'), entry('gemini-2.5-flash')] }),
      vendor({ id: 'gemini', label: 'Google', models: [entry('gemini-2.5-pro'), entry('gemini-3.1-pro-preview')] }),
      vendor({ id: 'deepseek', label: 'DeepSeek', models: [entry('deepseek-v4-pro')] }),
      vendor({ id: 'glm', label: '智谱', models: [entry('glm-5.3')] }),
      vendor({ id: 'kimi', label: 'Kimi', models: [entry('kimi-k3')] }),
      vendor({ id: 'qwen', label: '通义', models: [entry('qwen-max')] }),
      vendor({ id: 'minimax', label: 'MiniMax', models: [entry('minimax-m3')] }),
    ];
    writeTableFile(home, table());
    writeLitellmPlaceholder(home);
    need('loadModelPrices')(home);

    const migrated = readCustom(home);
    assert.equal(migrated.presetMigrated, true, '第一次载入应写下手填值文件并记下迁移标记');
    const expected: Record<string, Partial<Record<EffortProtocol, string>>> = {
      'claude-opus-5-5': { anthropic: 'anthropic-adaptive', openai: 'openai-reasoning' },
      'claude-opus-4-8': { anthropic: 'anthropic-adaptive', openai: 'openai-reasoning' },
      'claude-sonnet-4-5': { anthropic: 'anthropic', openai: 'openai-reasoning' },
      'claude-haiku-4-5': { anthropic: 'anthropic', openai: 'openai-reasoning' },
      'gpt-5.2': { openai: 'openai-minimal' },
      o3: { openai: 'openai-reasoning' },
      'gemini-2.5-pro': { openai: 'gemini' },
      'gemini-3.1-pro-preview': { openai: 'gemini' },
      // 名字像 Gemini、但不属于 gemini 厂商的型号不选。
      'gemini-2.5-flash': {},
      'deepseek-v4-pro': {},
      'glm-5.3': {},
      'kimi-k3': {},
      'qwen-max': {},
      'minimax-m3': {},
    };
    for (const [name, protocols] of Object.entries(expected)) {
      for (const protocol of ['anthropic', 'openai'] as EffortProtocol[]) {
        assert.equal(
          migrated.models[name]?.efforts?.[protocol]?.presetId,
          protocols[protocol],
          `${name} 在 ${protocol} 协议下选到的预设不对`,
        );
      }
    }
    // 迁移只选预设，不迁移旧表里逐型号的差异：没有手填默认档、没有新增档位。
    for (const [name, item] of Object.entries(migrated.models)) {
      for (const protocol of ['anthropic', 'openai'] as EffortProtocol[]) {
        assert.equal(item.efforts?.[protocol]?.defaultEffort, undefined, `${name} 不应带默认档`);
        assert.equal(item.efforts?.[protocol]?.addedLevels, undefined, `${name} 不应带新增档位`);
      }
    }

    // 用户清掉一个预设后重新载入：标记存在，不再重新选上。
    const cleared = structuredClone(migrated);
    delete cleared.models['claude-opus-5-5']!.efforts;
    writeFileSync(path.join(home, 'model-prices-custom.json'), JSON.stringify(cleared, null, 2));
    need('loadModelPrices')(home);
    assert.equal(readCustom(home).models['claude-opus-5-5']?.efforts, undefined, '用户清掉的预设被重新选上了');

    // 之后新出现的型号不再自动选；已有型号的选择不被改掉。
    writeTableFile(home, table([entry('claude-fable-5-2')]));
    need('loadModelPrices')(home);
    const after = readCustom(home);
    assert.equal(after.models['claude-fable-5-2']?.efforts?.anthropic?.presetId, undefined, '新出现的型号不应自动选预设');
    assert.equal(after.models['claude-sonnet-4-5']?.efforts?.anthropic?.presetId, 'anthropic', '已有型号的选择被改掉了');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('[MODEL-46] 迁移之后：旧规则认不出的型号没有预设、不显示思考强度；认得出的型号档位就是迁移选中的预设', async () => {
  await withEnv(
    {
      label: 'after-migration',
      model: 'claude-sonnet-4-5',
      noCustomFile: true,
      vendors: [vendor({ models: [entry('claude-sonnet-4-5'), entry('deepseek-v4-pro')] })],
    },
    async (env) => {
      assert.equal(readCustom(env.home).presetMigrated, true, '第一次载入应做预设迁移');
      const claude = await env.capabilities('claude-sonnet-4-5');
      assert.deepEqual(claude.efforts, ['off', 'low', 'medium', 'high', 'max'], '档位应是迁移选中的预设的档位');
      const other = await env.capabilities('deepseek-v4-pro');
      assert.equal(
        Object.hasOwn(other, 'efforts'),
        false,
        `没选预设、官方也没有档位的型号不显示思考强度：${JSON.stringify(other.efforts)}`,
      );
    },
  );
});

test('[MODEL-46] 预设文件读不出来或形状不对：原文件改名保留、按初始内容重建，presetNotice 写明；清单为空就是空，不补回', async () => {
  for (const kind of ['unreadable', 'invalid'] as const) {
    const home = tempDir(`presets-${kind}`);
    try {
      const file = path.join(home, 'model-effort-presets.json');
      const original =
        kind === 'unreadable' ? '{ 这份预设文件读不出来' : JSON.stringify({ version: 1, revision: 0, presets: [{ id: 'x' }] });
      writeFileSync(file, original);
      writeTableFile(home, [vendor({ models: [entry('claude-sonnet-4-5')] })]);
      writeCustom(home);
      writeLitellmPlaceholder(home);
      const host = new HostClass(undefined, home, { remote: true });
      const app = await createApp(host);
      try {
        const res = await app.inject({
          method: 'GET',
          url: '/api/model-prices',
          headers: { authorization: `Bearer ${host.config.token}` },
        });
        assert.equal(res.statusCode, 200, res.body);
        const table = res.json() as ModelPriceTableView;
        const backup = readdirSync(home).find((name) => /^model-effort-presets\.(unreadable|invalid)-.*\.json$/.test(name));
        assert.ok(backup, `${kind}: 原文件没有被改名保留：${JSON.stringify(readdirSync(home))}`);
        assert.equal(readFileSync(path.join(home, backup), 'utf8'), original, `${kind}: 改名后的原文件内容变了`);
        assert.ok(
          String(table.presetNotice ?? '').includes(backup),
          `${kind}: presetNotice 没有提到原文件的新名字：${table.presetNotice}`,
        );
        assert.equal(table.presets.length, 7, `${kind}: 没有按初始内容重建`);
      } finally {
        await app.close();
        host.accounts.close();
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }

  // 文件存在而清单为空：用户删光了不再补回。
  await withEnv({ label: 'presets-empty', model: 'claude-sonnet-4-5', presets: [] }, async (env) => {
    const listed = await env.presets();
    assert.equal(listed.status, 200, JSON.stringify(listed.json));
    assert.deepEqual(listed.json.presets, [], '用户删光预设后不应补回');
    assert.equal((await env.get()).presets.length, 0);
  });
});
