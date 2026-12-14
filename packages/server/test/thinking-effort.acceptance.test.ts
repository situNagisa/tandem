// 思考档位验收测试（product/features/thinking-effort.md：MODEL-27…32；契约 docs/contracts/thinking-effort.md）。
//
// 当前行为（product/features/thinking-effort.md）：
// - 每个模型的思考档位按顺序取，先取到的生效：分组里为这个模型设置的档位；官方模型表（MODEL-5）
//   里这个模型在当前协议下的档位；上游模型列表接口声明的；内置能力表按型号名给出的。四处都没有时
//   不显示思考强度（能力接口返回空数组），模型照常可以发送（MODEL-27）。
// - 官方模型表里的思考档位按「型号 × 协议」收录；协议只有 anthropic（output_config.effort）与
//   openai（reasoning_effort）；档位名只认 minimal / low / medium / high / xhigh / max（不含 off）；
//   页面没写的型号没有档位（MODEL-28）。
// - 思考档位随模型价格页一起拉取：预览差异含 efforts，确认后写入；任何一条规则失败（field 匹配不到、
//   档位名不认、default 不在档位里、models 通配没匹配到型号）都让整次刷新失败并写明第几条规则与原因，
//   已有数据保留（MODEL-29）。
// - 官方收录的档位选中哪一档就按原名发在对应字段里（max / xhigh 不降成 high）；没选档位或选的
//   档位不在 levels 里时不发；官方档位存在时不发 thinking 字段（MODEL-31）。
// - 上游模型列表声明的思考能力不被内置能力表覆盖（能力接口与模型列表两条路径）（MODEL-32）。
//
// 只通过公开入口断言：model/index.ts 的导出（fetchVendorModels / refreshVendorPrices /
// loadModelPrices / updateVendorConfig / applyVendorPrices，以及 officialEffortsFor /
// effortProtocolFor）、Host + Fastify 路由、两个 provider 的流式发送函数（替换 fetch 抓请求体）。
// 数据文件版本用 MODEL_PRICE_TABLE_VERSION，不写死数字。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type {
  EffortProtocol,
  ModelCapabilities,
  ModelEffortSpec,
  ModelInfo,
  ModelPriceEntry,
  ModelPricePreview,
  ModelPriceRule,
  ModelPriceTable,
  ModelPriceVendor,
  ProfileInput,
  ProviderKind,
  ReasoningEffort,
} from '@tandem/protocol';
import { MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import { runTurn } from '../src/agent/loop.js';
import { Host as HostClass } from '../src/host.js';
import * as model from '../src/model/index.js';
import { streamAnthropic } from '../src/providers/anthropic.js';
import { streamOpenAI } from '../src/providers/openai.js';
import type { StreamRequest } from '../src/providers/types.js';
import { createApp } from '../src/server.js';
import type { StoredProfile } from '../src/types.js';

// 契约新加的查询入口：用命名空间 import 取，缺失时是「功能未实现」而不是整份文件加载失败。
const modelApi = model as typeof model & {
  officialEffortsFor(model: string, protocol: EffortProtocol): ModelEffortSpec | undefined;
  effortProtocolFor(kind: ProviderKind): EffortProtocol | undefined;
};

const SIX_LEVELS: ReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

function tempDir(label: string): string {
  return mkdtempSync(path.join(os.tmpdir(), `tandem-effort-${label}-`));
}

type FixtureVendor = ModelPriceVendor & { updatedAt: string };

function vendor(overrides: Partial<FixtureVendor> = {}): FixtureVendor {
  return {
    id: 'test-vendor',
    label: '测试厂商',
    source: 'http://127.0.0.1:9/pricing',
    updatedAt: '2026-12-11',
    rules: [],
    models: [],
    ...overrides,
  };
}

function writeTableFile(home: string, vendors: unknown[], version: unknown = MODEL_PRICE_TABLE_VERSION): string {
  const file = path.join(home, 'model-prices.json');
  writeFileSync(file, JSON.stringify({ version, vendors }, null, 2));
  return file;
}

function modelOf(table: ModelPriceTable, vendorId: string, name: string): ModelPriceEntry | undefined {
  return table.vendors.find((item) => item.id === vendorId)?.models.find((entry) => entry.model === name);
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

// ---------- 刷新预览 / 写入（HTTP 公开入口） ----------

type TableEnv = {
  home: string;
  get(): Promise<ModelPriceTable>;
  refresh(id: string): Promise<{ status: number; json: { error?: string; preview: ModelPricePreview } }>;
  apply(id: string, models: ModelPriceEntry[]): Promise<{ status: number; json: any }>;
};

async function withTable(
  label: string,
  setup: (home: string) => void,
  run: (env: TableEnv) => Promise<void>,
): Promise<void> {
  const home = tempDir(label);
  try {
    setup(home);
    const host = new HostClass(undefined, home, { remote: true });
    const app = await createApp(host);
    const auth = { authorization: `Bearer ${host.config.token}` };
    const call = async (method: 'GET' | 'POST', url: string, body?: unknown) => {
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
    try {
      await run({
        home,
        get: async () => (await call('GET', '/api/model-prices')).json,
        refresh: (id) => call('POST', `/api/model-prices/vendors/${id}/refresh`),
        apply: (id, models) => call('POST', `/api/model-prices/vendors/${id}/apply`, { models }),
      });
    } finally {
      await app.close();
      host.accounts.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** 自备的厂商必须从数据文件里载入成功；载不进来时把整表重建的说明带进失败信息。 */
async function expectVendorLoaded(env: TableEnv, id: string): Promise<void> {
  const table = await env.get();
  assert.ok(
    table.vendors.some((item) => item.id === id),
    `自备的厂商 ${id} 没有从数据文件载入：${table.notice ?? '文件里没有这个厂商'}`,
  );
}

// ---------- 能力接口 / 发送（Host + 假上游） ----------

type CapModel = ModelPriceEntry;

function writeModelTable(home: string, models: CapModel[]): void {
  writeTableFile(home, [vendor({ models })]);
}

type CapFixture = {
  home: string;
  cwd: string;
  host: HostClass;
  app: Awaited<ReturnType<typeof createApp>>;
  baseUrl: string;
  profileId: string;
  groupId: string;
};

async function withCapabilities(
  options: {
    label: string;
    kind?: ProviderKind;
    model: string;
    models?: CapModel[];
    /** GET 模型列表的响应体；缺省 404（能力接口回落到内置能力）。 */
    modelsList?: Record<string, unknown>;
    groupCapabilities?: Record<string, ModelCapabilities>;
  },
  run: (fixture: CapFixture) => Promise<void>,
): Promise<void> {
  const home = tempDir(`caps-${options.label}`);
  const cwd = tempDir(`caps-${options.label}-cwd`);
  writeModelTable(home, options.models ?? []);
  const kind = options.kind ?? 'anthropic';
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
    // 其它请求当作对话请求：回一段正常的 Anthropic 流（「模型照常可用」用）。
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(anthropicOk());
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
          price: { [options.model]: { input: 1, output: 2 } },
          ...(options.groupCapabilities ? { modelCapabilities: options.groupCapabilities } : {}),
        },
      ],
    } as unknown as ProfileInput);
    await run({ home, cwd, host, app, baseUrl, profileId: profile.id, groupId: 'g-effort' });
  } finally {
    await app.close();
    host.accounts.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function capabilities(fixture: CapFixture, name: string): Promise<ModelInfo> {
  const query = new URLSearchParams({ profileId: fixture.profileId, groupId: fixture.groupId, model: name });
  const res = await fixture.app.inject({
    method: 'GET',
    url: `/api/models/capabilities?${query.toString()}`,
    headers: { authorization: `Bearer ${fixture.host.config.token}` },
  });
  assert.equal(res.statusCode, 200, res.body);
  return res.json() as ModelInfo;
}

async function turn(fixture: CapFixture, text: string) {
  const session = await fixture.host.createSession({
    cwd: fixture.cwd,
    profileId: fixture.profileId,
    groupId: fixture.groupId,
    permissionMode: 'default',
    title: '思考档位',
  });
  session.messages.push({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    createdAt: Date.now(),
  });
  return runTurn(fixture.host, session);
}

// ---------- provider 发送 ----------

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

function storedProfile(
  kind: ProviderKind,
  name: string,
  modelCapabilities?: Record<string, ModelCapabilities>,
): StoredProfile {
  return {
    id: 'p-effort',
    name: '思考档位',
    kind,
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'sk-effort',
    models: [name],
    defaultModel: name,
    ...(modelCapabilities ? { modelCapabilities } : {}),
    createdAt: 1,
  };
}

function streamRequest(profile: StoredProfile, effort?: ReasoningEffort): StreamRequest {
  return {
    profile,
    model: profile.defaultModel,
    system: '系统提示',
    messages: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: '你好' }], createdAt: 1 }],
    tools: [],
    blocks: [],
    signal: new AbortController().signal,
    idleTimeoutSec: 30,
    maxOutputTokens: 64_000,
    ...(effort ? { effort } : {}),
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
// MODEL-27：档位来源顺序与「四处都没有」
// ========================================================================

test('[MODEL-27] 思考档位的来源顺序：分组覆盖 > 官方模型表 > 上游声明 > 内置表', async () => {
  const MODEL = 'claude-sonnet-5-5';
  const builtin = ['low', 'medium', 'high', 'xhigh', 'max'];

  // 内置表：没有官方、没有上游声明、分组也没设置。
  await withCapabilities({ label: 'order-builtin', model: MODEL }, async (fixture) => {
    const info = await capabilities(fixture, MODEL);
    assert.deepEqual(info.efforts, builtin, '四处只剩内置表时没有用内置档位');
  });

  // 上游声明优先于内置表。
  await withCapabilities(
    { label: 'order-provider', model: MODEL, modelsList: { data: [{ id: MODEL, efforts: ['low', 'high'] }], has_more: false } },
    async (fixture) => {
      const info = await capabilities(fixture, MODEL);
      assert.deepEqual(info.efforts, ['low', 'high'], '上游声明的档位没有盖过内置表');
    },
  );

  // 官方模型表优先于上游声明。
  await withCapabilities(
    {
      label: 'order-official',
      model: MODEL,
      models: [{ model: MODEL, input: 1, output: 2, efforts: { anthropic: { levels: ['low', 'max'], defaultEffort: 'low' } } }],
      modelsList: { data: [{ id: MODEL, efforts: ['low', 'high'] }], has_more: false },
    },
    async (fixture) => {
      const info = await capabilities(fixture, MODEL);
      assert.deepEqual(info.efforts, ['low', 'max'], '官方模型表的档位没有盖过上游声明');
    },
  );

  // 分组覆盖优先于官方模型表。
  await withCapabilities(
    {
      label: 'order-group',
      model: MODEL,
      models: [{ model: MODEL, input: 1, output: 2, efforts: { anthropic: { levels: ['low', 'max'], defaultEffort: 'low' } } }],
      groupCapabilities: { [MODEL]: { efforts: ['minimal', 'high'] } },
    },
    async (fixture) => {
      const info = await capabilities(fixture, MODEL);
      assert.deepEqual(info.efforts, ['minimal', 'high'], '分组覆盖没有优先于官方模型表');
    },
  );
});

test('[MODEL-27] 四处都没有档位：能力接口返回空数组（不显示思考强度），模型照常可以发送', async () => {
  const MODEL = 'e2e-plain-effort-model';
  await withCapabilities(
    {
      label: 'none',
      model: MODEL,
      // 分组只给输出上限与上下文长度，不给档位；内置表对这个型号也没有档位。
      groupCapabilities: { [MODEL]: { maxOutputTokens: 64_000, contextWindow: 200_000 } },
    },
    async (fixture) => {
      const info = await capabilities(fixture, MODEL);
      assert.ok(Array.isArray(info.efforts), `四处都没有档位时应返回空数组：${JSON.stringify(info.efforts)}`);
      assert.equal(info.efforts.length, 0, `四处都没有档位时不应有档位：${JSON.stringify(info.efforts)}`);

      const result = await turn(fixture, '[#none-effort] 请回答');
      assert.equal(result.reason, 'done', `没有档位的模型应照常发送：${result.error}`);
    },
  );
});

// ========================================================================
// MODEL-28：条目按型号 × 协议收录，非法的 efforts 不进数据
// ========================================================================

test('[MODEL-28] 官方档位按「型号 × 协议」收录：两种协议各自的可选档位与默认档', async () => {
  const home = tempDir('efforts-shape');
  try {
    writeTableFile(home, [vendor()]);
    model.loadModelPrices(home);
    const anthropic: ModelEffortSpec = { levels: ['low', 'medium', 'high'], defaultEffort: 'medium' };
    const openai: ModelEffortSpec = { levels: ['minimal', 'low', 'high', 'max'], defaultEffort: 'high' };
    model.applyVendorPrices('test-vendor', [
      { model: 'e2e-effort-valid', input: 1, output: 2, efforts: { anthropic, openai } },
    ]);
    assert.deepEqual(modelApi.officialEffortsFor('e2e-effort-valid', 'anthropic'), anthropic, 'anthropic 协议的档位没有收录');
    assert.deepEqual(modelApi.officialEffortsFor('e2e-effort-valid', 'openai'), openai, 'openai 协议的档位没有收录');
    // 日期后缀是同一个型号。
    model.applyVendorPrices('test-vendor', [{ model: 'e2e-effort-suffix', input: 1, output: 2, efforts: { anthropic } }]);
    assert.deepEqual(
      modelApi.officialEffortsFor('e2e-effort-suffix-20260101', 'anthropic'),
      anthropic,
      '日期后缀的型号没有查到同一份档位',
    );

    // 协议映射：anthropic 一种，其余 OpenAI 兼容各一种；demo 没有。
    assert.equal(modelApi.effortProtocolFor('anthropic'), 'anthropic');
    for (const kind of ['openai', 'openai-compatible', 'gemini', 'tandem-gateway'] as ProviderKind[]) {
      assert.equal(modelApi.effortProtocolFor(kind), 'openai', `${kind} 应映射到 openai 协议`);
    }
    assert.equal(modelApi.effortProtocolFor('demo'), undefined, 'demo 没有思考档位协议');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('[MODEL-28] 六个名字之外的不进数据：含 off、未知名字、空 levels、default 不在 levels、未知协议都被丢弃', async () => {
  const home = tempDir('efforts-invalid');
  try {
    writeTableFile(home, [vendor()]);
    model.loadModelPrices(home);
    const badEfforts: unknown[] = [
      { anthropic: { levels: ['off', 'low'] } },
      { anthropic: { levels: ['low', 'ultra'] } },
      { anthropic: { levels: [] } },
      { anthropic: { levels: ['low', 'medium'], defaultEffort: 'max' } },
      { gemini: { levels: ['low'] } },
    ];
    for (const [index, efforts] of badEfforts.entries()) {
      const name = `e2e-effort-bad-${index}`;
      model.applyVendorPrices('test-vendor', [{ model: name, input: 1, output: 2, efforts } as unknown as ModelPriceEntry]);
      const saved = modelOf(model.modelPriceTable(), 'test-vendor', name);
      assert.ok(saved, `第 ${index + 1} 个非法 efforts 的型号没有写入`);
      assert.equal(saved!.efforts, undefined, `第 ${index + 1} 个非法 efforts 不应进数据：${JSON.stringify(saved!.efforts)}`);
    }

    // 六个名字齐全时全部保留（按出现顺序）。
    model.applyVendorPrices('test-vendor', [
      { model: 'e2e-effort-six', input: 1, output: 2, efforts: { anthropic: { levels: SIX_LEVELS, defaultEffort: 'high' } } },
    ]);
    assert.deepEqual(
      modelApi.officialEffortsFor('e2e-effort-six', 'anthropic'),
      { levels: SIX_LEVELS, defaultEffort: 'high' },
      '六个合法档位没有全部保留',
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('[MODEL-28] 数据文件里的 efforts 不合法：原文件改名保留、按内置快照重建，notice 写明原因', async () => {
  for (const kind of ['levels-off', 'unknown-protocol'] as const) {
    const home = tempDir(`efforts-rebuild-${kind}`);
    try {
      const efforts =
        kind === 'levels-off'
          ? { anthropic: { levels: ['off', 'low'] } }
          : { gemini: { levels: ['low'] } };
      const file = writeTableFile(home, [
        vendor({ models: [{ model: 'e2e-effort-broken', input: 1, output: 2, efforts } as unknown as ModelPriceEntry] }),
      ]);
      const original = readFileSync(file, 'utf8');
      model.loadModelPrices(home);

      const renamed = readdirSync(home).filter((name) => name !== 'model-prices.json');
      const backup = renamed.find((name) => /^model-prices\.invalid-.*\.json$/.test(name));
      assert.ok(backup, `${kind}: 不合法的 efforts 没有把原文件改名保留：${JSON.stringify(renamed)}`);
      assert.equal(readFileSync(path.join(home, backup!), 'utf8'), original, `${kind}: 改名后的原文件内容变了`);
      assert.equal(existsSync(file), true, `${kind}: 没有按快照重建数据文件`);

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
| e2e-effort-a | $1 | $2 |
| e2e-effort-b | $1 | $2 |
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
              models: ['e2e-effort-*'],
              field: 'output_config\\.effort',
              levels: 'output_config\\.effort accepts \\(([^)]+)\\)',
              default: 'default anthropic \\((\\w+)\\)',
            },
            {
              protocol: 'openai',
              models: ['e2e-effort-*'],
              field: 'reasoning_effort',
              levels: 'reasoning_effort accepts \\(([^)]+)\\)',
              default: 'default openai \\((\\w+)\\)',
            },
          ],
        },
      ];
      await withTable(
        'efforts-refresh',
        (home) => writeTableFile(home, [vendor({ models: [{ model: 'e2e-effort-a', input: 1, output: 2 }], rules })]),
        async (env) => {
          await expectVendorLoaded(env, 'test-vendor');
          const refreshed = await env.refresh('test-vendor');
          assert.equal(refreshed.status, 200, JSON.stringify(refreshed.json));
          const preview = refreshed.json.preview;
          const expectedAnthropic = { levels: ['low', 'high', 'medium'], defaultEffort: 'medium' };
          const expectedOpenai = { levels: ['low', 'high', 'max'], defaultEffort: 'high' };
          for (const name of ['e2e-effort-a', 'e2e-effort-b']) {
            const entry = preview.models.find((item) => item.model === name);
            assert.ok(entry, `预览里没有 ${name}`);
            assert.deepEqual(entry!.efforts?.anthropic, expectedAnthropic, `${name} 的 anthropic 档位不对：${JSON.stringify(entry!.efforts)}`);
            assert.deepEqual(entry!.efforts?.openai, expectedOpenai, `${name} 的 openai 档位不对：${JSON.stringify(entry!.efforts)}`);
          }
          const change = preview.changes.find((item) => item.model === 'e2e-effort-a');
          assert.ok(change, `预览没有列出 e2e-effort-a 的变化：${JSON.stringify(preview.changes)}`);
          assert.ok(change!.fields.includes('efforts'), `预览差异没有 efforts：${JSON.stringify(change!.fields)}`);

          const applied = await env.apply('test-vendor', preview.models);
          assert.equal(applied.status, 200, JSON.stringify(applied.json));
          const saved = await env.get();
          assert.deepEqual(
            modelOf(saved, 'test-vendor', 'e2e-effort-a')?.efforts?.anthropic,
            expectedAnthropic,
            '确认写入后表里没有 anthropic 档位',
          );
          assert.deepEqual(
            modelOf(saved, 'test-vendor', 'e2e-effort-b')?.efforts?.openai,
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
        models: ['e2e-effort-*'],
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
        models: ['e2e-effort-*'],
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
        models: ['e2e-effort-*'],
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
| e2e-effort-a | $1 | $2 |
`;
    await serve(
      { '/prices': { status: 200, body: prices }, '/efforts': { status: 200, body: item.page } },
      async (baseUrl) => {
        const rules: ModelPriceRule[] = [
          { type: 'markdown-table', url: `${baseUrl}/prices`, header: 'Model', columns: { model: 0, input: 1, output: 2 } },
          { type: 'efforts', url: `${baseUrl}/efforts`, items: [item.item] } as ModelPriceRule,
        ];
        await withTable(
          `efforts-fail-${item.label}`,
          (home) =>
            writeTableFile(home, [
              vendor({ models: [{ model: 'e2e-effort-a', input: 3, output: 4 }], rules }),
            ]),
          async (env) => {
            await expectVendorLoaded(env, 'test-vendor');
            const before = await env.get();
            const refreshed = await env.refresh('test-vendor');
            assert.equal(refreshed.status, 400, `${item.label}: ${JSON.stringify(refreshed.json)}`);
            const error = String(refreshed.json.error ?? '');
            assert.match(error, /第\s*2\s*条规则/, `${item.label}: 错误里没有指出第 2 条规则：${error}`);
            assert.match(error, item.reason, `${item.label}: 错误里没有写明原因：${error}`);
            const after = await env.get();
            assert.deepEqual(
              after.vendors.find((entry) => entry.id === 'test-vendor')!.models,
              before.vendors.find((entry) => entry.id === 'test-vendor')!.models,
              `${item.label}: 刷新失败后表被改动`,
            );
          },
        );
      },
    );
  }
});

// ========================================================================
// MODEL-31：显示的就是发给上游的
// ========================================================================

test('[MODEL-31] 官方 anthropic 档位原样发在 output_config.effort；未选或不在 levels 里时不发，也不发 thinking', async () => {
  const home = tempDir('send-anthropic');
  writeTableFile(home, [
    vendor({
      models: [
        {
          model: 'e2e-send-effort',
          input: 1,
          output: 2,
          efforts: { anthropic: { levels: ['low', 'high', 'xhigh', 'max'], defaultEffort: 'high' } },
        },
      ],
    }),
  ]);
  model.loadModelPrices(home);
  try {
    const profile = storedProfile('anthropic', 'e2e-send-effort');
    for (const effort of ['low', 'high', 'xhigh', 'max'] as ReasoningEffort[]) {
      await withFetchStub(anthropicOk, async (bodies) => {
        await streamAnthropic(streamRequest(profile, effort));
        const body = bodies.at(-1)!;
        assert.deepEqual(
          body.output_config,
          { effort },
          `官方档位 ${effort} 没有按原名发在 output_config.effort：${JSON.stringify(body.output_config)}`,
        );
        assert.equal(body.thinking, undefined, `官方档位存在时不应发 thinking：${JSON.stringify(body.thinking)}`);
      });
    }
    for (const effort of [undefined, 'off', 'medium'] as Array<ReasoningEffort | undefined>) {
      await withFetchStub(anthropicOk, async (bodies) => {
        await streamAnthropic(streamRequest(profile, effort));
        const body = bodies.at(-1)!;
        assert.equal(body.output_config, undefined, `${effort ?? '未选'} 时不应发 output_config：${JSON.stringify(body.output_config)}`);
        assert.equal(body.thinking, undefined, `${effort ?? '未选'} 时不应发 thinking：${JSON.stringify(body.thinking)}`);
      });
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('[MODEL-31] 官方 openai 档位原样发在 reasoning_effort（max / xhigh 不降成 high）；未选或不在 levels 里时不发', async () => {
  const home = tempDir('send-openai');
  writeTableFile(home, [
    vendor({
      models: [
        {
          model: 'e2e-send-effort',
          input: 1,
          output: 2,
          efforts: { openai: { levels: ['low', 'high', 'xhigh', 'max'], defaultEffort: 'high' } },
        },
      ],
    }),
  ]);
  model.loadModelPrices(home);
  try {
    const profile = storedProfile('openai-compatible', 'e2e-send-effort');
    for (const effort of ['low', 'high', 'xhigh', 'max'] as ReasoningEffort[]) {
      await withFetchStub(() => OPENAI_OK, async (bodies) => {
        await streamOpenAI(streamRequest(profile, effort));
        const body = bodies.at(-1)!;
        assert.equal(body.reasoning_effort, effort, `官方档位 ${effort} 没有按原名发在 reasoning_effort：${JSON.stringify(body.reasoning_effort)}`);
      });
    }
    for (const effort of [undefined, 'off', 'medium'] as Array<ReasoningEffort | undefined>) {
      await withFetchStub(() => OPENAI_OK, async (bodies) => {
        await streamOpenAI(streamRequest(profile, effort));
        const body = bodies.at(-1)!;
        assert.equal(body.reasoning_effort, undefined, `${effort ?? '未选'} 时不应发 reasoning_effort：${JSON.stringify(body.reasoning_effort)}`);
      });
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ========================================================================
// MODEL-27/31：分组设置的档位优先于官方模型表
// ========================================================================

test('[MODEL-27] 分组设置的档位优先于官方模型表：anthropic 选覆盖里的档位发 thinking 预算、不在覆盖里什么都不发', async () => {
  const home = tempDir('send-anthropic-override');
  writeTableFile(home, [
    vendor({
      models: [
        {
          model: 'e2e-send-effort',
          input: 1,
          output: 2,
          efforts: { anthropic: { levels: ['low', 'high', 'xhigh', 'max'], defaultEffort: 'high' } },
        },
      ],
    }),
  ]);
  model.loadModelPrices(home);
  try {
    // 分组覆盖只给 low / high：high 在覆盖里，max 不在（官方模型表虽然有 max）。
    const profile = storedProfile('anthropic', 'e2e-send-effort', {
      'e2e-send-effort': { efforts: ['low', 'high'] },
    });
    await withFetchStub(anthropicOk, async (bodies) => {
      await streamAnthropic(streamRequest(profile, 'high'));
      const body = bodies.at(-1)!;
      assert.equal(body.output_config, undefined, '分组覆盖优先时不应发 output_config');
      assert.equal(body.thinking?.type, 'enabled', `分组覆盖里的 high 应发 thinking 预算：${JSON.stringify(body.thinking)}`);
      assert.ok(
        typeof body.thinking?.budget_tokens === 'number' && body.thinking.budget_tokens > 0,
        'thinking 预算不是正数',
      );
    });
    await withFetchStub(anthropicOk, async (bodies) => {
      await streamAnthropic(streamRequest(profile, 'max'));
      const body = bodies.at(-1)!;
      assert.equal(body.output_config, undefined, '不在分组覆盖里的档位不应发 output_config');
      assert.equal(body.thinking, undefined, '不在分组覆盖里的档位不应发 thinking');
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('[MODEL-31] 分组设置的档位优先于官方模型表：openai 选覆盖里的档位发 reasoning_effort、不在覆盖里不发', async () => {
  const home = tempDir('send-openai-override');
  writeTableFile(home, [
    vendor({
      models: [
        {
          model: 'e2e-send-effort',
          input: 1,
          output: 2,
          efforts: { openai: { levels: ['low', 'high', 'xhigh', 'max'], defaultEffort: 'high' } },
        },
      ],
    }),
  ]);
  model.loadModelPrices(home);
  try {
    // 分组覆盖只给 low / high：high 在覆盖里，max 不在（官方模型表虽然有 max）。
    const profile = storedProfile('openai-compatible', 'e2e-send-effort', {
      'e2e-send-effort': { efforts: ['low', 'high'] },
    });
    await withFetchStub(() => OPENAI_OK, async (bodies) => {
      await streamOpenAI(streamRequest(profile, 'high'));
      assert.equal(bodies.at(-1)!.reasoning_effort, 'high', '分组覆盖里的 high 应发 reasoning_effort');
    });
    await withFetchStub(() => OPENAI_OK, async (bodies) => {
      await streamOpenAI(streamRequest(profile, 'max'));
      assert.equal(bodies.at(-1)!.reasoning_effort, undefined, '不在分组覆盖里的档位不应发 reasoning_effort');
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ========================================================================
// MODEL-32：上游声明不被内置表覆盖
// ========================================================================

test('[MODEL-32] 上游模型列表声明的思考能力不被内置表覆盖（能力接口路径）', async () => {
  const MODEL = 'claude-sonnet-5-5';

  // 上游声明支持 low / high：内置表本会给五档，以上游声明为准。
  await withCapabilities(
    { label: 'provider-caps', model: MODEL, modelsList: { data: [{ id: MODEL, efforts: ['low', 'high'] }], has_more: false } },
    async (fixture) => {
      const info = await capabilities(fixture, MODEL);
      assert.deepEqual(info.efforts, ['low', 'high'], '上游声明的档位被内置表覆盖了');
    },
  );

  // 上游声明不支持思考：内置表本会给五档，这里必须是空数组（不显示思考强度）。
  await withCapabilities(
    {
      label: 'provider-none',
      model: MODEL,
      modelsList: { data: [{ id: MODEL, capabilities: { thinking: { supported: false } } }], has_more: false },
    },
    async (fixture) => {
      const info = await capabilities(fixture, MODEL);
      assert.deepEqual(info.efforts, [], '上游声明不支持思考时仍显示内置档位');
    },
  );
});

test('[MODEL-32] 上游模型列表声明的思考能力不被内置表覆盖（模型列表路径）', async () => {
  const MODEL = 'claude-sonnet-5-5';
  await withCapabilities(
    { label: 'provider-list', model: MODEL, modelsList: { data: [{ id: MODEL, efforts: ['low', 'high'] }], has_more: false } },
    async (fixture) => {
      const listed = await fixture.host.listModels({ kind: 'anthropic', baseUrl: fixture.baseUrl, apiKey: 'sk-effort' });
      assert.equal(listed.ok, true, listed.error);
      const item = listed.models.find((entry) => entry.id === MODEL);
      assert.ok(item, `模型列表里没有 ${MODEL}：${JSON.stringify(listed.models)}`);
      assert.deepEqual(item!.efforts, ['low', 'high'], '模型列表路径的上游声明被内置表覆盖了');
    },
  );

  // 上游声明不支持思考：列表项同样是空数组。
  await withCapabilities(
    {
      label: 'provider-list-none',
      model: MODEL,
      modelsList: { data: [{ id: MODEL, capabilities: { thinking: { supported: false } } }], has_more: false },
    },
    async (fixture) => {
      const listed = await fixture.host.listModels({ kind: 'anthropic', baseUrl: fixture.baseUrl, apiKey: 'sk-effort' });
      assert.equal(listed.ok, true, listed.error);
      const item = listed.models.find((entry) => entry.id === MODEL);
      assert.ok(item, `模型列表里没有 ${MODEL}`);
      assert.deepEqual(item!.efforts, [], '模型列表路径在上游声明不支持思考时仍显示内置档位');
    },
  );
});
