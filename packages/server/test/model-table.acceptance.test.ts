// 官方模型表验收测试（product/features/pricing.md：MODEL-5、MODEL-6、MODEL-21、MODEL-22、MODEL-38…41、MODEL-43…45）。
//
// 当前行为（product/features/pricing.md）：
// - 数据文件 <TANDEM_HOME>/model-prices.json 为 { version: MODEL_PRICE_TABLE_VERSION, notice?, vendors }；每个厂商带
//   source、updatedAt 与 rules（ModelPriceRule[]，可以是空数组）；每条规则的 url 必填。v8 的模型条目要么有完整的
//   无分档 input + output（缓存各项可选，可带 maxOutputTokens / contextWindow / efforts），要么有非空 tiers
//   （提示长度档 prompt:<from> 或时间段档 time:<slug>）且没有无分档单价。
// - 刷新逐条规则抓取、按模型名合并（后一条补充前一条没有的字段）；任何一条失败 → 整次失败，
//   错误里写「第 N 条规则」与原因，已有数据不动；没有规则 → 失败并写明没有配置解析规则。
//   认得出模型名但取不出数值的行进 preview.skipped（{ rule, text, reason }）；不是这个厂商自己的型号也进 skipped（MODEL-43）。
//   预览带 previewId 与 conflicts（MODEL-41）；写入只按 previewId 取预览，choices 是每处冲突的选择。
// - 价格页手填值在 <TANDEM_HOME>/model-prices-custom.json：PUT /api/model-prices/custom/cell 手填或清空一格，
//   DELETE /api/model-prices/custom/vendors/:id 清空一个厂商当前所有型号的手填内容（MODEL-38…40）。
// - 数据文件不存在 → 用内置快照建立；读不出来、版本不符或不满足 v8 不变量 → 原文件改名保留、按快照重建，
//   notice 写明原文件的新名字；下一次保存成功后 notice 清空。模型名整张表唯一。
//
// 只通过公开入口断言：Host + Fastify 路由（GET/PUT/POST/DELETE /api/model-prices…）、
// model/index.ts 的载入与表读取入口、临时 TANDEM_HOME 里的数据文件本身。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type {
  LitellmTable,
  ModelInfo,
  ModelPriceCellInput,
  ModelPriceChoice,
  ModelPriceConflict,
  ModelPriceCustomEntry,
  ModelPriceCustomTable,
  ModelPriceEntry,
  ModelPriceInfo,
  ModelPricePreview,
  ModelPriceRule,
  ModelPriceSkippedRow,
  ModelPriceTable,
  ModelPriceTableView,
  ModelPriceTier,
  ModelPriceVendor,
  ModelValueField,
  ProfileInput,
  PromptPriceTier,
  TimePriceTier,
  UnitPrice,
} from '@tandem/protocol';
import { MODEL_PRICE_CUSTOM_VERSION, MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import { Host as HostClass } from '../src/host.js';
import * as model from '../src/model/index.js';
import { createApp } from '../src/server.js';

// 契约新加的入口用命名空间 import 取：实现前缺失时给「功能未实现」，不让整份测试加载失败。
function need<T extends (...args: never[]) => unknown>(name: string): T {
  const value = (model as unknown as Record<string, unknown>)[name];
  assert.equal(typeof value, 'function', `功能未实现：../src/model/index.js 没有导出 ${name}`);
  return value as T;
}

type PriceHit = { source: 'custom' | 'official' | 'litellm' | 'demo'; vendor?: string; price: { tiers?: ModelPriceTier[] } };
type PriceRates = UnitPrice;

const loadModelPrices = (home: string): void => need<(home: string) => void>('loadModelPrices')(home);
const modelPriceTable = (): ModelPriceTable => need<() => ModelPriceTable>('modelPriceTable')();
const defaultVendors = (): ModelPriceVendor[] => need<() => ModelPriceVendor[]>('defaultVendors')();
const updateVendorConfig = (id: string, patch: { source?: string; rules?: unknown }): unknown =>
  need<(id: string, patch: { source?: string; rules?: unknown }) => unknown>('updateVendorConfig')(id, patch);
const priceFor = (name: string): PriceHit | undefined =>
  need<(name: string) => PriceHit | undefined>('priceFor')(name);
const ratesFor = (price: PriceHit['price'], promptTokens: number, at: number): PriceRates | undefined =>
  need<(price: PriceHit['price'], promptTokens: number, at: number) => PriceRates | undefined>('ratesFor')(
    price,
    promptTokens,
    at,
  );

type FixtureVendor = ModelPriceVendor & { updatedAt: string };

function tempDir(label: string): string {
  return mkdtempSync(path.join(os.tmpdir(), `tandem-model-table-${label}-`));
}

function writeTableFile(home: string, vendors: FixtureVendor[], version = MODEL_PRICE_TABLE_VERSION): string {
  const file = path.join(home, 'model-prices.json');
  writeFileSync(file, JSON.stringify({ version, vendors }, null, 2));
  return file;
}

/** 手填值文件：带 presetMigrated 标记，载入时不再按旧规则给表里的型号选预设。 */
function writeCustomFile(home: string, models: Record<string, ModelPriceCustomEntry> = {}, revision = 0): void {
  writeFileSync(
    path.join(home, 'model-prices-custom.json'),
    JSON.stringify({ version: MODEL_PRICE_CUSTOM_VERSION, revision, presetMigrated: true, models }, null, 2),
  );
}

/** 与断言无关的 LiteLLM 副本：避免内置快照给真实型号兜底，让「LiteLLM 里没有这个型号」确定。 */
const PLACEHOLDER_LITELLM: LitellmTable = {
  url: 'https://example.test/litellm.json',
  fetchedAt: '2026-12-14T00:00:00.000Z',
  entries: [{ key: 'anthropic/e2e-litellm-placeholder', provider: 'anthropic', input: 1, output: 2 }],
};

function writeFixture(
  home: string,
  options:
    | FixtureVendor[]
    | {
        vendors: FixtureVendor[];
        custom?: Record<string, ModelPriceCustomEntry>;
        revision?: number;
        litellm?: LitellmTable;
      },
): void {
  const settings = Array.isArray(options) ? { vendors: options } : options;
  writeTableFile(home, settings.vendors);
  writeCustomFile(home, settings.custom ?? {}, settings.revision ?? 0);
  writeFileSync(path.join(home, 'model-prices-litellm.json'), JSON.stringify(settings.litellm ?? PLACEHOLDER_LITELLM, null, 2));
}

function vendor(overrides: Partial<FixtureVendor> = {}): FixtureVendor {
  return {
    id: 'anthropic',
    label: 'Anthropic',
    source: 'http://127.0.0.1:9/pricing',
    updatedAt: '2026-11-27',
    rules: [{ type: 'json', url: 'http://127.0.0.1:9/pricing', path: 'models' } satisfies ModelPriceRule],
    models: [],
    ...overrides,
  };
}

const jsonRule = (url: string): ModelPriceRule => ({ type: 'json', url, path: 'models' });

const promptTier = (from: number, to: number | undefined, rates: UnitPrice): PromptPriceTier => ({
  kind: 'prompt',
  id: `prompt:${from}`,
  from,
  ...(to !== undefined ? { to } : {}),
  rates,
});

const PEAK_TIER: TimePriceTier = {
  kind: 'time',
  id: 'time:peak',
  label: '高峰',
  timezone: 'UTC',
  windows: [
    { start: '01:00', end: '04:00' },
    { start: '06:00', end: '10:00' },
  ],
  weekdays: [1, 2, 3, 4, 5],
  rates: { input: 2, output: 8 },
};

const OFFPEAK_TIER: TimePriceTier = {
  kind: 'time',
  id: 'time:offpeak',
  label: '低谷',
  timezone: 'UTC',
  otherwise: true,
  rates: { input: 1, output: 4 },
};

/** 条目的档位，摊平成便于比较的形状（界面按这些字段分行）。 */
function tierView(entry: ModelPriceEntry | undefined): Array<Record<string, unknown>> {
  return (entry?.tiers ?? []).map((tier) =>
    tier.kind === 'prompt'
      ? {
          kind: tier.kind,
          id: tier.id,
          from: tier.from,
          to: tier.to,
          input: tier.rates.input,
          output: tier.rates.output,
          cacheRead: tier.rates.cacheRead,
        }
      : {
          kind: tier.kind,
          id: tier.id,
          label: tier.label,
          timezone: tier.timezone,
          otherwise: tier.otherwise,
          windows: tier.windows,
          weekdays: tier.weekdays,
          input: tier.rates.input,
          output: tier.rates.output,
        },
  );
}

type Reply = { status: number; body: string };

/** 本地回环页面：按请求路径返回固定内容（404/500 也可）。 */
async function serve(
  pages: Record<string, Reply>,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer((req, res) => {
    const route = (req.url ?? '').split('?')[0] ?? '';
    const reply = pages[route] ?? { status: 404, body: 'not found' };
    res.writeHead(reply.status, {
      'content-type': reply.body.trim().startsWith('<')
        ? 'text/html; charset=utf-8'
        : reply.body.trim().startsWith('#') || reply.body.includes('|')
          ? 'text/plain; charset=utf-8'
          : 'application/json',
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

/**
 * 拦截发给 LiteLLM 取数地址的 fetch（返回给定响应），其余地址交给真实 fetch。
 * 记录被拦截的地址：一次都没拦截到说明刷新没走全局 fetch，测试可能访问了公网，直接失败。
 */
async function withLiteLLMStub(
  reply: () => Reply,
  run: (seen: string[]) => Promise<void>,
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
      const out = reply();
      return new Response(out.body, { status: out.status, headers: { 'content-type': 'application/json' } });
    }
    return (original as (a: unknown, b?: unknown) => Promise<Response>)(input, init);
  }) as typeof fetch;
  try {
    await run(seen);
  } finally {
    globalThis.fetch = original;
  }
}

type TableEnv = {
  home: string;
  app: Awaited<ReturnType<typeof createApp>>;
  host: HostClass;
  get(): Promise<ModelPriceTableView>;
  put(id: string, body: Record<string, unknown>): Promise<{ status: number; json: any }>;
  refresh(id: string): Promise<{ status: number; json: { error?: string; preview: ModelPricePreview } }>;
  apply(
    id: string,
    previewId: string,
    choices?: ModelPriceChoice[],
    extra?: Record<string, unknown>,
  ): Promise<{ status: number; json: any }>;
  cell(input: ModelPriceCellInput): Promise<{ status: number; json: any }>;
  clearVendor(id: string): Promise<{ status: number; json: any }>;
  createProfile(input: {
    name?: string;
    kind?: 'anthropic' | 'openai-compatible';
    models: string[];
    group?: { id: string; name?: string; multiplier?: number };
  }): Promise<{ id: string; groupId?: string }>;
  capabilities(profileId: string, name: string, groupId?: string): Promise<ModelInfo>;
  prices(profileId: string, groupId?: string): Promise<Record<string, ModelPriceInfo>>;
  readCustom(): ModelPriceCustomTable;
  readTable(): { version: number; notice?: string; vendors: ModelPriceVendor[] };
};

/** 建 Host + REST；数据文件由调用方先写在 home 里（没有文件时按内置快照建立）。 */
async function withTable<T>(
  label: string,
  setup: (home: string) => void,
  run: (env: TableEnv) => Promise<T>,
): Promise<T> {
  const home = tempDir(label);
  try {
    setup(home);
    const host = new HostClass(undefined, home, { remote: true });
    const app = await createApp(host);
    const auth = { authorization: `Bearer ${host.config.token}` };
    const call = async (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, body?: unknown) => {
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
      return await run({
        home,
        app,
        host,
        get: async () => (await call('GET', '/api/model-prices')).json,
        put: (id, body) => call('PUT', `/api/model-prices/vendors/${id}`, body),
        refresh: (id) => call('POST', `/api/model-prices/vendors/${id}/refresh`),
        apply: (id, previewId, choices = [], extra = {}) =>
          call('POST', `/api/model-prices/vendors/${id}/apply`, { previewId, choices, ...extra }),
        cell: (input) => call('PUT', '/api/model-prices/custom/cell', input),
        clearVendor: (id) => call('DELETE', `/api/model-prices/custom/vendors/${id}`),
        createProfile: async (input) => {
          const profile = await host.profiles.create({
            name: input.name ?? '价格页账号',
            kind: input.kind ?? 'anthropic',
            baseUrl: 'http://127.0.0.1:9',
            apiKey: 'sk-table-account',
            models: input.models,
            defaultModel: input.models[0]!,
            ...(input.group
              ? {
                  groups: [
                    {
                      id: input.group.id,
                      name: input.group.name ?? '价格页分组',
                      apiKey: 'sk-table-group',
                      models: input.models,
                      defaultModel: input.models[0]!,
                      ...(input.group.multiplier !== undefined ? { multiplier: input.group.multiplier } : {}),
                    },
                  ],
                }
              : {}),
          } as unknown as ProfileInput);
          return { id: profile.id, groupId: input.group?.id };
        },
        capabilities: async (profileId, name, groupId) => {
          const query = new URLSearchParams({ profileId, model: name });
          if (groupId) query.set('groupId', groupId);
          const res = await call('GET', `/api/models/capabilities?${query.toString()}`);
          assert.equal(res.status, 200, JSON.stringify(res.json));
          return res.json as ModelInfo;
        },
        prices: async (profileId, groupId) => {
          const query = new URLSearchParams({ profileId });
          if (groupId) query.set('groupId', groupId);
          const res = await call('GET', `/api/models/prices?${query.toString()}`);
          assert.equal(res.status, 200, JSON.stringify(res.json));
          return (res.json as { prices: Record<string, ModelPriceInfo> }).prices;
        },
        readCustom: () => JSON.parse(readFileSync(path.join(home, 'model-prices-custom.json'), 'utf8')) as ModelPriceCustomTable,
        readTable: () =>
          JSON.parse(readFileSync(path.join(home, 'model-prices.json'), 'utf8')) as {
            version: number;
            notice?: string;
            vendors: ModelPriceVendor[];
          },
      });
    } finally {
      await app.close();
      host.accounts.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function modelOf(table: ModelPriceTable, vendorId: string, model: string): ModelPriceEntry | undefined {
  return table.vendors.find((item) => item.id === vendorId)?.models.find((entry) => entry.model === model);
}

/** 自备的厂商必须从数据文件里载入成功；载不进来时把整表重建的说明带进失败信息。 */
async function expectVendorLoaded(env: TableEnv, id: string): Promise<void> {
  const table = await env.get();
  assert.ok(
    table.vendors.some((item) => item.id === id),
    `自备的厂商 ${id} 没有从数据文件载入：${table.notice ?? '文件里没有这个厂商'}`,
  );
}

async function refreshOk(env: TableEnv, id: string): Promise<ModelPricePreview> {
  const refreshed = await env.refresh(id);
  assert.equal(refreshed.status, 200, JSON.stringify(refreshed.json));
  return refreshed.json.preview;
}

const numericCell = (
  model: string,
  field: ModelValueField,
  value: number | string | null,
  tier?: string,
): ModelPriceCellInput => ({ model, cell: tier ? { field, tier } : { field }, value } as ModelPriceCellInput);

const conflictKey = (conflict: ModelPriceConflict): string =>
  `${conflict.model}|${'field' in conflict.cell ? `${conflict.cell.field}|${conflict.cell.tier ?? ''}` : `${conflict.cell.effort}|default`}`;

const sortedConflicts = (conflicts: ModelPriceConflict[]): ModelPriceConflict[] =>
  [...conflicts].sort((left, right) => conflictKey(left).localeCompare(conflictKey(right)));

// ---------- MODEL-5 ----------

test('[MODEL-5] GET /api/model-prices 返回官方模型表、手填值与预设：条目带 maxOutputTokens / contextWindow / efforts，取不到就没有', async () => {
  await withTable(
    'read',
    (home) =>
      writeFixture(home, {
        vendors: [
          vendor({
            models: [
              {
                model: 'claude-sonnet-4-5',
                input: 3,
                output: 15,
                maxOutputTokens: 64_000,
                contextWindow: 200_000,
                efforts: { anthropic: { levels: ['low', 'medium', 'high'], defaultEffort: 'medium' } },
              },
              { model: 'claude-haiku-4-5', input: 1, output: 2 },
            ],
          }),
        ],
        custom: { 'claude-sonnet-4-5': { maxOutputTokens: 32_000 } },
        revision: 4,
      }),
    async (env) => {
      const table = await env.get();
      assert.equal(table.version, MODEL_PRICE_TABLE_VERSION);
      const entry = modelOf(table, 'anthropic', 'claude-sonnet-4-5');
      assert.equal(entry?.maxOutputTokens, 64_000, '模型条目没有 maxOutputTokens');
      assert.equal(entry?.contextWindow, 200_000, '模型条目没有 contextWindow');
      assert.deepEqual(
        entry?.efforts?.anthropic,
        { levels: ['low', 'medium', 'high'], defaultEffort: 'medium' },
        `模型条目没有思考档位：${JSON.stringify(entry?.efforts)}`,
      );
      const plain = modelOf(table, 'anthropic', 'claude-haiku-4-5');
      assert.equal(plain?.maxOutputTokens, undefined, '取不到最大输出的模型不应凭空有 maxOutputTokens');
      assert.equal(plain?.contextWindow, undefined, '取不到上下文长度的模型不应凭空有 contextWindow');
      assert.equal(plain?.efforts, undefined, '页面没写档位的型号不应有 efforts');
      // 没有全局默认输出上限：官方没公布就是没有（MODEL-17）。
      assert.equal(
        Object.hasOwn(table, 'defaultMaxOutputTokens'),
        false,
        `价格表不应再下发全局默认输出上限：${JSON.stringify(table)}`,
      );

      // 手填值与预设随表一起下发。
      assert.equal(table.custom.version, MODEL_PRICE_CUSTOM_VERSION);
      assert.equal(table.custom.revision, 4, '手填值文件的 revision 没有下发');
      assert.deepEqual(table.custom.models['claude-sonnet-4-5'], { maxOutputTokens: 32_000 });
      assert.ok(Array.isArray(table.presets), `没有下发预设列表：${JSON.stringify(table.presets)}`);
      for (const preset of table.presets) {
        assert.equal(typeof preset.id, 'string');
        assert.equal(typeof preset.name, 'string');
        assert.ok(Array.isArray(preset.levels) && preset.levels.length > 0, `预设 ${preset.id} 没有档位`);
      }
      assert.equal(table.presetNotice, undefined);

      const item = table.vendors.find((entry) => entry.id === 'anthropic');
      assert.ok(Array.isArray(item?.rules), `厂商没有 rules 数组：${JSON.stringify(item)}`);
      assert.equal(item.rules.length, 1);
      assert.equal(typeof item.source, 'string');
      assert.ok(item.source.length > 0);
    },
  );
});

// ---------- MODEL-6：两条规则按模型名合并 ----------

test('[MODEL-6] 两条规则（html-table + markdown-table）按模型名合并，预览出现 maxOutputTokens 差异；写入只认 previewId，同时拉 LiteLLM', async () => {
  const html = `<!doctype html><html><body>
    <table id="prices">
      <thead><tr><th>模型</th><th>输入</th><th>输出</th></tr></thead>
      <tbody>
        <tr><td>claude-sonnet-4-5</td><td>$3 / MTok</td><td>$15 / MTok</td></tr>
      </tbody>
    </table>
  </body></html>`;
  const markdown = `| 模型 | 最大输出 |
| --- | --- |
| claude-sonnet-4-5 | 128K |
`;
  await serve(
    {
      '/prices': { status: 200, body: html },
      '/limits': { status: 200, body: markdown },
    },
    async (baseUrl) => {
      await withTable(
        'merge',
        (home) =>
          writeFixture(home, [
            vendor({
              source: `${baseUrl}/source`,
              rules: [
                {
                  type: 'html-table',
                  url: `${baseUrl}/prices`,
                  table: '#prices',
                  columns: { model: 0, input: 1, output: 2 },
                },
                {
                  type: 'markdown-table',
                  url: `${baseUrl}/limits`,
                  header: '模型',
                  columns: { model: 0, maxOutputTokens: 1 },
                },
              ],
            }),
          ]),
        async (env) => {
          const preview = await refreshOk(env, 'anthropic');
          assert.equal(typeof preview.previewId, 'string', '预览没有 previewId');
          assert.ok(preview.previewId.length > 0, 'previewId 是空的');
          assert.deepEqual(preview.conflicts, [], '没有手填值时不应有冲突');
          const change = preview.changes.find((item) => item.model === 'claude-sonnet-4-5');
          assert.ok(change, `预览没有列出合并后的模型：${JSON.stringify(preview.changes)}`);
          assert.ok(
            change.fields.includes('maxOutputTokens'),
            `预览差异没有 maxOutputTokens：${JSON.stringify(change.fields)}`,
          );
          const merged = preview.models.find((item) => item.model === 'claude-sonnet-4-5');
          assert.ok(merged, '合并结果里没有这个模型');
          assert.equal(merged.input, 3, '前一条规则的单价没有进预览');
          assert.equal(merged.maxOutputTokens, 128_000, '后一条规则的最大输出没有进预览');

          // 刷新时同时拉 LiteLLM：测试环境里这次抓取按「拉不到」处理（test/setup.ts），沿用夹具里的副本。
          assert.equal(typeof preview.litellm?.url, 'string', '预览里没有 LiteLLM 的取数地址');
          assert.ok(preview.litellm?.error, 'LiteLLM 拉不到时预览没有写明原因');
          assert.equal(preview.litellm?.fetchedAt, PLACEHOLDER_LITELLM.fetchedAt, '没有沿用已有 LiteLLM 副本');

          // 写入只按 previewId 取预览：请求体里另带的 models 不生效。
          const applied = await env.apply('anthropic', preview.previewId, [], {
            models: [{ model: 'claude-haiku-4-5', input: 999, output: 999 }],
          });
          assert.equal(applied.status, 200, JSON.stringify(applied.json));
          assert.ok(applied.json.vendor, '写入成功没有返回厂商');
          assert.ok(applied.json.custom, '写入成功没有返回手填值表');
          const saved = await env.get();
          assert.equal(modelOf(saved, 'anthropic', 'claude-sonnet-4-5')?.maxOutputTokens, 128_000, '确认写入后表里没有最大输出');
          assert.equal(modelOf(saved, 'anthropic', 'claude-sonnet-4-5')?.input, 3);
          assert.equal(modelOf(saved, 'anthropic', 'claude-haiku-4-5'), undefined, '写入用了请求体里的 models，不是预览');
        },
      );
    },
  );
});

test('[MODEL-6] 转置表（型号为列，MAX OUTPUT 为行）解析出最大输出', async () => {
  const html = `<!doctype html><html><body>
    <table>
      <tr><td>MODEL</td><td>deepseek-flash</td><td>deepseek-v4-pro</td></tr>
      <tr><td>MAX OUTPUT</td><td>16000</td><td>MAXIMUM: 64K</td></tr>
      <tr><td>INPUT TOKENS</td><td>$1 / MTok</td><td>$2 / MTok</td></tr>
      <tr><td>OUTPUT TOKENS</td><td>$3 / MTok</td><td>$4 / MTok</td></tr>
    </table>
  </body></html>`;
  await serve({ '/limits': { status: 200, body: html } }, async (baseUrl) => {
    await withTable(
      'transpose',
      (home) =>
        writeFixture(home, [
          vendor({
            id: 'deepseek',
            label: 'DeepSeek',
            rules: [
              {
                type: 'html-table',
                url: `${baseUrl}/limits`,
                table: 'table',
                modelRow: 'MODEL',
                transpose: true,
                rows: {
                  input: 'INPUT TOKENS',
                  output: 'OUTPUT TOKENS',
                  maxOutputTokens: 'MAX OUTPUT',
                },
              },
            ],
          }),
        ]),
      async (env) => {
        const preview = await refreshOk(env, 'deepseek');
        const models = preview.models;
        const flash = models.find((item) => item.model === 'deepseek-flash');
        const pro = models.find((item) => item.model === 'deepseek-v4-pro');
        assert.equal(flash?.maxOutputTokens, 16_000, '转置表的单个数值没有取到');
        assert.equal(flash?.input, 1);
        assert.equal(flash?.output, 3);
        assert.equal(pro?.maxOutputTokens, 64_000, '转置表的 MAXIMUM: 64K 没有取到');
        assert.equal(pro?.input, 2);
        assert.equal(pro?.output, 4);
      },
    );
  });
});

test('[MODEL-6] 第二条规则失败：整次刷新失败，错误写「第 2 条规则」与原因，表保持原样', async () => {
  const html = `<!doctype html><html><body>
    <table id="prices"><tr><td>claude-opus-4-5</td><td>$3 / MTok</td><td>$15 / MTok</td></tr></table>
  </body></html>`;
  for (const second of [
    { status: 500, body: 'pricing unavailable' },
    { status: 200, body: '<!doctype html><html><body><table id="other"></table></body></html>' },
  ]) {
    await serve(
      { '/prices': { status: 200, body: html }, '/limits': second },
      async (baseUrl) => {
        await withTable(
          'rule-fail',
          (home) =>
            writeFixture(home, [
              vendor({
                models: [{ model: 'claude-sonnet-4-5', input: 1, output: 2 }],
                rules: [
                  {
                    type: 'html-table',
                    url: `${baseUrl}/prices`,
                    table: '#prices',
                    columns: { model: 0, input: 1, output: 2 },
                  },
                  {
                    type: 'html-table',
                    url: `${baseUrl}/limits`,
                    table: '#missing',
                    columns: { model: 0, maxOutputTokens: 1 },
                  },
                ],
              }),
            ]),
          async (env) => {
            const before = await env.get();
            const file = readFileSync(path.join(env.home, 'model-prices.json'), 'utf8');
            const refreshed = await env.refresh('anthropic');
            assert.equal(refreshed.status, 400, JSON.stringify(refreshed.json));
            const error = String(refreshed.json.error);
            assert.match(error, /第\s*2\s*条规则/, `错误里没有指出第 2 条规则：${error}`);
            assert.match(error, /500|没有找到价格表格|没有找到/, `错误里没有写明原因：${error}`);
            const after = await env.get();
            assert.deepEqual(
              after.vendors.find((item) => item.id === 'anthropic')!.models,
              before.vendors.find((item) => item.id === 'anthropic')!.models,
              '刷新失败后表被改动',
            );
            assert.equal(readFileSync(path.join(env.home, 'model-prices.json'), 'utf8'), file, '刷新失败后数据文件被改动');
          },
        );
      },
    );
  }
});

test('[MODEL-6] 没有配置解析规则的厂商：刷新失败并写明没有配置解析规则', async () => {
  await withTable(
    'no-rules',
    (home) => writeFixture(home, [vendor({ rules: [] })]),
    async (env) => {
      const refreshed = await env.refresh('anthropic');
      assert.equal(refreshed.status, 400, JSON.stringify(refreshed.json));
      assert.match(String(refreshed.json.error), /解析规则/, `错误里没有写明没有配置解析规则：${refreshed.json.error}`);
    },
  );
});

test('[MODEL-6] 认得出模型名但取不出数值的行进 skipped（带原文与原因），不进 models', async () => {
  const html = `<!doctype html><html><body>
    <table id="prices">
      <tr><td>claude-sonnet-4-5</td><td>8000 / 16000</td><td>$3 / MTok</td><td>$15 / MTok</td></tr>
      <tr><td>claude-haiku-4-5</td><td>128K</td><td>$1 / MTok</td><td>$2 / MTok</td></tr>
    </table>
  </body></html>`;
  await serve({ '/prices': { status: 200, body: html } }, async (baseUrl) => {
    await withTable(
      'skipped',
      (home) =>
        writeFixture(home, [
          vendor({
            rules: [
              {
                type: 'html-table',
                url: `${baseUrl}/prices`,
                table: '#prices',
                columns: { model: 0, maxOutputTokens: 1, input: 2, output: 3 },
              },
            ],
          }),
        ]),
      async (env) => {
        const preview = await refreshOk(env, 'anthropic');
        const skipped: ModelPriceSkippedRow[] = preview.skipped ?? [];
        const row = skipped.find((item) => (item.text ?? '').includes('8000') && (item.text ?? '').includes('16000'));
        assert.ok(row, `skipped 里没有这个行：${JSON.stringify(skipped)}`);
        assert.equal(row.rule, 1, 'skipped 没有写规则序号');
        assert.ok((row.reason ?? '').trim().length > 0, 'skipped 没有写原因');
        assert.equal(
          preview.models.some((item) => item.model === 'claude-sonnet-4-5'),
          false,
          '取不出数值的行进了 models',
        );
        assert.ok(
          preview.models.some((item) => item.model === 'claude-haiku-4-5'),
          '正常行没有进 models',
        );
      },
    );
  });
});

test('[MODEL-6] token 数取值：384K / 1M / 128,000 / 65536 / DEFAULT: 4K MAXIMUM: 8K', async () => {
  const rows = [
    ['claude-sonnet-4-5', '384K', '384000'],
    ['claude-haiku-4-5', '1M', '1000000'],
    ['claude-opus-4-5', '128,000', '128000'],
    ['claude-opus-4-1', '65536', '65536'],
    ['claude-fable-5-2', 'DEFAULT: 4K MAXIMUM: 8K', '8000'],
  ];
  const html = `<!doctype html><html><body><table id="prices">
    ${rows.map(([model, cell]) => `<tr><td>${model}</td><td>${cell}</td><td>$1 / MTok</td><td>$2 / MTok</td></tr>`).join('\n')}
  </table></body></html>`;
  await serve({ '/prices': { status: 200, body: html } }, async (baseUrl) => {
    await withTable(
      'tokens',
      (home) =>
        writeFixture(home, [
          vendor({
            rules: [
              {
                type: 'html-table',
                url: `${baseUrl}/prices`,
                table: '#prices',
                columns: { model: 0, maxOutputTokens: 1, input: 2, output: 3 },
              },
            ],
          }),
        ]),
      async (env) => {
        const preview = await refreshOk(env, 'anthropic');
        for (const [model, , expected] of rows) {
          assert.equal(
            preview.models.find((item) => item.model === model)?.maxOutputTokens,
            Number(expected),
            `${model} 的 token 数取值不对`,
          );
        }
      },
    );
  });
});

test('[MODEL-6] 保存厂商配置时规则缺必填字段：400，错误指出第几条规则的哪个字段', async () => {
  await withTable(
    'validate',
    (home) => writeFixture(home, [vendor()]),
    async (env) => {
      const missingTable = await env.put('anthropic', {
        source: 'http://127.0.0.1:9/pricing',
        rules: [
          {
            type: 'html-table',
            url: 'http://127.0.0.1:9/pricing',
            columns: { model: 0, input: 1 },
          },
        ],
      });
      assert.equal(missingTable.status, 400, JSON.stringify(missingTable.json));
      assert.match(String(missingTable.json.error), /第\s*1\s*条规则/, `没有指出第 1 条规则：${missingTable.json.error}`);
      assert.match(String(missingTable.json.error), /table/, `没有指出缺的字段：${missingTable.json.error}`);

      const missingColumns = await env.put('anthropic', {
        source: 'http://127.0.0.1:9/pricing',
        rules: [
          { type: 'json', url: 'http://127.0.0.1:9/pricing', path: 'models' },
          { type: 'markdown-table', url: 'http://127.0.0.1:9/limits', header: '模型' },
        ],
      });
      assert.equal(missingColumns.status, 400, JSON.stringify(missingColumns.json));
      assert.match(
        String(missingColumns.json.error),
        /第\s*2\s*条规则/,
        `没有指出第 2 条规则：${missingColumns.json.error}`,
      );
      assert.match(
        String(missingColumns.json.error),
        /columns|transpose|表形状/,
        `没有指出缺的字段：${missingColumns.json.error}`,
      );

      const missingUrl = await env.put('anthropic', {
        source: 'http://127.0.0.1:9/pricing',
        rules: [{ type: 'json', path: 'models' }],
      });
      assert.equal(missingUrl.status, 400, JSON.stringify(missingUrl.json));
      assert.match(String(missingUrl.json.error), /第\s*1\s*条规则/, `没有指出第 1 条规则：${missingUrl.json.error}`);
      assert.match(String(missingUrl.json.error), /url/, `没有指出缺的字段：${missingUrl.json.error}`);
    },
  );
});

// ---------- MODEL-21 ----------

test('[MODEL-21] 数据文件不存在：按内置快照建立，版本号为 MODEL_PRICE_TABLE_VERSION，每个厂商有 source、updatedAt、至少一条规则，条目是 v8 形状', () => {
  const home = tempDir('snapshot');
  try {
    loadModelPrices(home);
    const file = path.join(home, 'model-prices.json');
    assert.equal(existsSync(file), true, '没有按快照建立数据文件');
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { version?: number; vendors?: any[] };
    assert.equal(saved.version, MODEL_PRICE_TABLE_VERSION, '新建的数据文件版本号不是 MODEL_PRICE_TABLE_VERSION');
    assert.ok((saved.vendors ?? []).length > 0, '快照里没有厂商');
    for (const item of saved.vendors ?? []) {
      assert.equal(typeof item.source, 'string', `${item.id} 没有 source`);
      assert.ok(item.source.length > 0, `${item.id} 的 source 为空`);
      assert.equal(typeof item.updatedAt, 'string', `${item.id} 没有 updatedAt`);
      assert.match(String(item.updatedAt), /\d{4}-\d{2}-\d{2}/, `${item.id} 的 updatedAt 不是日期`);
      assert.ok(Array.isArray(item.rules), `${item.id} 没有 rules 数组`);
      assert.ok(item.rules.length >= 1, `${item.id} 没有解析规则`);
      for (const entry of item.models ?? []) {
        const flat = typeof entry.input === 'number' && typeof entry.output === 'number';
        const tiered = Array.isArray(entry.tiers) && entry.tiers.length > 0;
        assert.equal(flat !== tiered, true, `${item.id} 的 ${entry.model} 既不是无分档单价也不是档位（或两者都有）`);
        assert.equal(Object.hasOwn(entry, 'longPrompt'), false, `${item.id} 的 ${entry.model} 还带着 longPrompt`);
      }
    }
    const table = modelPriceTable();
    assert.equal(table.version, MODEL_PRICE_TABLE_VERSION);
    assert.equal(table.notice, undefined);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('[MODEL-21] 数据文件不是合法 JSON 或格式版本不符：原文件改名保留、按快照重建，notice 提到新名字；保存后清空', () => {
  for (const kind of ['unreadable', 'v1'] as const) {
    const home = tempDir(`rebuild-${kind}`);
    try {
      const file = path.join(home, 'model-prices.json');
      if (kind === 'unreadable') {
        writeFileSync(file, '{ this is not json');
      } else {
        writeFileSync(
          file,
          JSON.stringify({
            version: 1,
            vendors: [
              {
                id: 'old-vendor',
                label: '旧厂商',
                source: 'https://example.test/old',
                rule: { type: 'json', path: 'models' },
                models: [{ model: 'old-model', input: 1, output: 2 }],
              },
            ],
          }),
        );
      }
      const original = readFileSync(file, 'utf8');
      loadModelPrices(home);

      const renamed = readdirSync(home).filter((name) => name !== 'model-prices.json');
      const backup = renamed.find((name) => /^model-prices\.(unreadable|v1)-.*\.json$/.test(name));
      assert.ok(backup, `${kind}: 原文件没有被改名保留：${JSON.stringify(renamed)}`);
      assert.equal(readFileSync(path.join(home, backup!), 'utf8'), original, `${kind}: 改名后的原文件内容变了`);

      const table = modelPriceTable();
      assert.equal(table.version, MODEL_PRICE_TABLE_VERSION, `${kind}: 重建后的表版本号不是 MODEL_PRICE_TABLE_VERSION`);
      assert.ok(String(table.notice ?? '').includes(backup!), `${kind}: notice 没有提到原文件的新名字：${table.notice}`);

      // 保存一次厂商配置后 notice 清空。
      const vendorId = modelPriceTable().vendors[0]!.id;
      updateVendorConfig(vendorId, {
        source: 'https://example.test/pricing',
        rules: [{ type: 'json', url: 'https://example.test/pricing', path: 'models' }],
      });
      assert.equal(modelPriceTable().notice, undefined, `${kind}: 保存后 notice 没有清空`);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
});

test('[MODEL-21] 上一格式版本的数据文件（v7，条目带 longPrompt）：改名保留、按内置快照重建，快照里有上下文长度的模型带 contextWindow', () => {
  const home = tempDir('previous-version');
  const previousVersion = MODEL_PRICE_TABLE_VERSION - 1;
  try {
    const file = path.join(home, 'model-prices.json');
    writeFileSync(
      file,
      JSON.stringify({
        version: previousVersion,
        vendors: [
          {
            id: 'old-vendor',
            label: '旧厂商',
            source: 'https://example.test/old',
            updatedAt: '2026-11-20',
            rules: [{ type: 'json', url: 'https://example.test/old', path: 'models' }],
            models: [
              {
                model: 'old-model',
                input: 1,
                output: 2,
                longPrompt: { threshold: 200_000, rates: { input: 2, output: 4 } },
              },
            ],
          },
        ],
      }),
    );
    loadModelPrices(home);

    const renamed = readdirSync(home).filter((name) => name !== 'model-prices.json');
    const backup = renamed.find(
      (name) => name.startsWith(`model-prices.v${previousVersion}-`) && name.endsWith('.json'),
    );
    assert.ok(backup, `上一格式版本的原文件没有被改名保留：${JSON.stringify(renamed)}`);

    const table = modelPriceTable();
    assert.equal(
      table.version,
      MODEL_PRICE_TABLE_VERSION,
      '重建后的表版本号不是 MODEL_PRICE_TABLE_VERSION',
    );
    assert.ok(
      String(table.notice ?? '').includes(backup!) && String(table.notice ?? '').includes('格式版本'),
      `notice 没有写明格式版本不符与原文件的新名字：${table.notice}`,
    );
    assert.equal(
      table.vendors.some((item) => item.id === 'old-vendor'),
      false,
      '重建后的表里还有旧文件的厂商',
    );

    const snapshotVendor = defaultVendors().find((item) => item.id === 'anthropic');
    assert.ok(snapshotVendor, '内置快照里没有 Anthropic');
    const sample = snapshotVendor.models.find(
      (entry) => typeof entry.contextWindow === 'number' && entry.contextWindow > 0,
    );
    assert.ok(sample, '内置快照的 Anthropic 里没有带上下文长度的模型');
    const rebuilt = table.vendors
      .find((item) => item.id === 'anthropic')
      ?.models.find((entry) => entry.model === sample.model);
    assert.ok(rebuilt, `重建后的表里没有快照里的模型 ${sample.model}`);
    assert.ok(
      Number.isInteger(rebuilt.contextWindow) && (rebuilt.contextWindow as number) > 0,
      `重建后的 ${sample.model} 没有带上下文长度：${rebuilt.contextWindow}`,
    );
    assert.equal(rebuilt.contextWindow, sample.contextWindow, `${sample.model} 的上下文长度与快照不一致`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('[MODEL-21] 数据文件里的条目不满足 v8 不变量：原文件改名保留、按内置快照重建，notice 写明原因', () => {
  const cases: Array<{ label: string; entry: Record<string, unknown> }> = [
    {
      label: 'gap',
      entry: { model: 'claude-sonnet-4-5', tiers: [promptTier(0, 200_000, { input: 1, output: 2 }), promptTier(300_000, undefined, { input: 2, output: 4 })] },
    },
    {
      label: 'first-from',
      entry: { model: 'claude-sonnet-4-5', tiers: [promptTier(100_000, undefined, { input: 1, output: 2 })] },
    },
    {
      label: 'wrong-id',
      entry: {
        model: 'claude-sonnet-4-5',
        tiers: [{ ...promptTier(0, 200_000, { input: 1, output: 2 }), id: 'prompt:999' }, promptTier(200_000, undefined, { input: 2, output: 4 })],
      },
    },
    {
      label: 'flat-and-tiers',
      entry: { model: 'claude-sonnet-4-5', input: 1, output: 2, tiers: [promptTier(0, undefined, { input: 1, output: 2 })] },
    },
    {
      label: 'empty-tiers',
      entry: { model: 'claude-sonnet-4-5', tiers: [] },
    },
    {
      label: 'last-has-to',
      entry: { model: 'claude-sonnet-4-5', tiers: [promptTier(0, 200_000, { input: 1, output: 2 }), promptTier(200_000, 1_000_000, { input: 2, output: 4 })] },
    },
    {
      label: 'rates-missing-output',
      entry: { model: 'claude-sonnet-4-5', tiers: [{ kind: 'prompt', id: 'prompt:0', from: 0, rates: { input: 1 } }] },
    },
    {
      label: 'mixed-kinds',
      entry: { model: 'claude-sonnet-4-5', tiers: [promptTier(0, undefined, { input: 1, output: 2 }), OFFPEAK_TIER] },
    },
    {
      label: 'no-otherwise',
      entry: { model: 'claude-sonnet-4-5', tiers: [PEAK_TIER, { ...OFFPEAK_TIER, otherwise: undefined }] },
    },
    {
      label: 'two-otherwise',
      entry: { model: 'claude-sonnet-4-5', tiers: [{ ...PEAK_TIER, otherwise: true, windows: undefined }, OFFPEAK_TIER] },
    },
    {
      label: 'timezone',
      entry: { model: 'claude-sonnet-4-5', tiers: [{ ...PEAK_TIER, timezone: 'Not/AZone' }, OFFPEAK_TIER] },
    },
    {
      label: 'window-order',
      entry: { model: 'claude-sonnet-4-5', tiers: [{ ...PEAK_TIER, windows: [{ start: '10:00', end: '04:00' }] }, OFFPEAK_TIER] },
    },
    {
      label: 'weekdays',
      entry: { model: 'claude-sonnet-4-5', tiers: [{ ...PEAK_TIER, weekdays: [1, 1, 8] }, OFFPEAK_TIER] },
    },
    {
      label: 'duplicate-id',
      entry: { model: 'claude-sonnet-4-5', tiers: [{ ...PEAK_TIER, id: 'time:same' }, { ...OFFPEAK_TIER, id: 'time:same' }] },
    },
    {
      label: 'no-price',
      entry: { model: 'claude-sonnet-4-5', maxOutputTokens: 64_000, contextWindow: 200_000 },
    },
  ];
  for (const item of cases) {
    const home = tempDir(`invalid-${item.label}`);
    try {
      const file = path.join(home, 'model-prices.json');
      writeFileSync(
        file,
        JSON.stringify({
          version: MODEL_PRICE_TABLE_VERSION,
          vendors: [
            {
              id: 'test-vendor',
              label: '测试厂商',
              source: 'https://example.test/pricing',
              updatedAt: '2026-12-14',
              rules: [{ type: 'json', url: 'https://example.test/pricing', path: 'models' }],
              models: [item.entry],
            },
          ],
        }),
      );
      const original = readFileSync(file, 'utf8');
      loadModelPrices(home);

      const renamed = readdirSync(home).filter((name) => name !== 'model-prices.json');
      const backup = renamed.find((name) => /^model-prices\.(invalid|unreadable)-.*\.json$/.test(name));
      assert.ok(backup, `${item.label}: 不满足不变量的原文件没有被改名保留：${JSON.stringify(renamed)}`);
      assert.equal(readFileSync(path.join(home, backup!), 'utf8'), original, `${item.label}: 改名后的原文件内容变了`);
      assert.equal(existsSync(file), true, `${item.label}: 没有按快照重建数据文件`);

      const table = modelPriceTable();
      assert.equal(table.version, MODEL_PRICE_TABLE_VERSION, `${item.label}: 重建后的表版本号不是 MODEL_PRICE_TABLE_VERSION`);
      assert.ok(
        String(table.notice ?? '').includes(backup!),
        `${item.label}: notice 没有提到原文件的新名字：${table.notice}`,
      );
      assert.match(String(table.notice ?? ''), /不合法|档位|单价/, `${item.label}: notice 没有写明原因：${table.notice}`);
      assert.equal(
        table.vendors.some((vendor) => vendor.id === 'test-vendor'),
        false,
        `${item.label}: 重建后的表里还有原文件的厂商`,
      );
      assert.ok(table.vendors.length > 0, `${item.label}: 重建后的表没有厂商`);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
});

// ---------- MODEL-22 ----------

test('[MODEL-22] 写入时与其它厂商的模型重名：报错，错误里有模型名与两个厂商，表保持原样', async () => {
  await serve(
    {
      '/deepseek': {
        status: 200,
        body: JSON.stringify({
          models: [
            { model: 'deepseek-v4-pro', input: 5, output: 6 },
            { model: 'deepseek-flash', input: 7, output: 8 },
          ],
        }),
      },
    },
    async (baseUrl) => {
      await withTable(
        'unique',
        (home) =>
          writeFixture(home, [
            // 另一个厂商里已经带着同名型号（旧数据里混入的第三方型号）。
            vendor({ id: 'minimax', label: 'MiniMax', models: [{ model: 'deepseek-flash', input: 1, output: 2 }] }),
            vendor({
              id: 'deepseek',
              label: 'DeepSeek',
              models: [{ model: 'deepseek-v4-pro', input: 3, output: 4 }],
              rules: [jsonRule(`${baseUrl}/deepseek`)],
            }),
          ]),
        async (env) => {
          const before = await env.get();
          const preview = await refreshOk(env, 'deepseek');
          assert.ok(
            preview.models.some((item) => item.model === 'deepseek-flash'),
            `预览里没有 deepseek-flash：${JSON.stringify(preview.models)}`,
          );
          const applied = await env.apply('deepseek', preview.previewId, []);
          assert.equal(applied.status, 400, JSON.stringify(applied.json));
          const error = String(applied.json.error);
          assert.match(error, /deepseek-flash/, `错误里没有模型名：${error}`);
          assert.match(error, /MiniMax|minimax/, `错误里没有另一个厂商：${error}`);
          assert.match(error, /DeepSeek|deepseek/, `错误里没有当前厂商：${error}`);
          assert.deepEqual(
            (await env.get()).vendors.find((item) => item.id === 'deepseek')!.models,
            before.vendors.find((item) => item.id === 'deepseek')!.models,
            '重名报错后表被改动',
          );
        },
      );
    },
  );
});

// ---------- MODEL-5 / MODEL-6：上下文长度 ----------

test('[MODEL-6] 规则把一列或转置表的一行映射成上下文长度：1M / 200K tokens / 1,048,576，多个数进 skipped，预览差异含 contextWindow', async () => {
  const html = `<!doctype html><html><body>
    <table id="contexts">
      <thead><tr><th>模型</th><th>输入</th><th>输出</th><th>上下文长度</th></tr></thead>
      <tbody>
        <tr><td>claude-sonnet-4-5</td><td>$1 / MTok</td><td>$2 / MTok</td><td>1M</td></tr>
        <tr><td>claude-haiku-4-5</td><td>$1 / MTok</td><td>$2 / MTok</td><td>200K tokens</td></tr>
        <tr><td>claude-opus-4-5</td><td>$1 / MTok</td><td>$2 / MTok</td><td>1,048,576</td></tr>
        <tr><td>claude-opus-4-1</td><td>$1 / MTok</td><td>$2 / MTok</td><td>8000 / 16000</td></tr>
      </tbody>
    </table>
  </body></html>`;
  const transpose = `<!doctype html><html><body>
    <table>
      <tr><td>MODEL</td><td>claude-fable-5-2</td><td>claude-mythos-5-2</td></tr>
      <tr><td>CONTEXT LENGTH</td><td>256K</td><td>2M</td></tr>
      <tr><td>INPUT TOKENS</td><td>$1 / MTok</td><td>$2 / MTok</td></tr>
      <tr><td>OUTPUT TOKENS</td><td>$3 / MTok</td><td>$4 / MTok</td></tr>
    </table>
  </body></html>`;
  await serve(
    {
      '/contexts': { status: 200, body: html },
      '/transpose': { status: 200, body: transpose },
    },
    async (baseUrl) => {
      await withTable(
        'context-refresh',
        (home) =>
          writeFixture(home, [
            vendor({
              models: [{ model: 'claude-sonnet-4-5', input: 1, output: 2, contextWindow: 500 }],
              rules: [
                {
                  type: 'html-table',
                  url: `${baseUrl}/contexts`,
                  table: '#contexts',
                  columns: { model: 0, input: 1, output: 2, contextWindow: 3 },
                },
                {
                  type: 'html-table',
                  url: `${baseUrl}/transpose`,
                  table: 'table',
                  modelRow: 'MODEL',
                  transpose: true,
                  rows: {
                    input: 'INPUT TOKENS',
                    output: 'OUTPUT TOKENS',
                    contextWindow: 'CONTEXT LENGTH',
                  },
                },
              ],
            }),
          ]),
        async (env) => {
          const preview = await refreshOk(env, 'anthropic');
          const byModel = (model: string) => preview.models.find((item) => item.model === model);
          assert.equal(byModel('claude-sonnet-4-5')?.contextWindow, 1_000_000, '1M 没有解析成 1000000');
          assert.equal(byModel('claude-haiku-4-5')?.contextWindow, 200_000, '200K tokens 没有解析成 200000');
          assert.equal(byModel('claude-opus-4-5')?.contextWindow, 1_048_576, '1,048,576 没有原样解析');
          assert.equal(byModel('claude-fable-5-2')?.contextWindow, 256_000, '转置表的 CONTEXT LENGTH 行没有取到');
          assert.equal(byModel('claude-mythos-5-2')?.contextWindow, 2_000_000);
          assert.equal(byModel('claude-fable-5-2')?.input, 1, '转置表的单价没有与上下文长度合并到同一模型');
          assert.equal(byModel('claude-fable-5-2')?.output, 3);

          const skipped: ModelPriceSkippedRow[] = preview.skipped ?? [];
          const row = skipped.find(
            (item) => (item.text ?? '').includes('8000') && (item.text ?? '').includes('16000'),
          );
          assert.ok(row, `一个单元格两个数且没有标注时没有进 skipped：${JSON.stringify(skipped)}`);
          assert.equal(row!.rule, 1, 'skipped 没有写规则序号');
          assert.equal(
            preview.models.some((item) => item.model === 'claude-opus-4-1'),
            false,
            '取不出上下文长度的行进了 models',
          );

          const change = preview.changes.find((item) => item.model === 'claude-sonnet-4-5');
          assert.ok(change, `预览没有列出 claude-sonnet-4-5 的变化：${JSON.stringify(preview.changes)}`);
          assert.ok(
            change!.fields.includes('contextWindow'),
            `预览差异没有 contextWindow：${JSON.stringify(change!.fields)}`,
          );

          const applied = await env.apply('anthropic', preview.previewId, []);
          assert.equal(applied.status, 200, JSON.stringify(applied.json));
          const saved = await env.get();
          assert.equal(
            modelOf(saved, 'anthropic', 'claude-sonnet-4-5')?.contextWindow,
            1_000_000,
            '确认写入后表里没有上下文长度',
          );
          assert.equal(modelOf(saved, 'anthropic', 'claude-fable-5-2')?.contextWindow, 256_000);
        },
      );
    },
  );
});

// ---------- MODEL-6：逐个型号页（pages 规则）与句子（text 规则） ----------

test('[MODEL-6] 逐个型号页（model: link）：索引页的相对、绝对与重复链接，键值表、卡片、「标签: 值」三种页面都把上下文与最大输出带进预览', async () => {
  // 上下文与最大输出在三页上用同两个标签、三种写法给出：键值表一行两对、卡片标题加下一段、「标签: 值」。
  const pageMax = `# Qwen-Max

<table>
  <tr><td>上下文长度</td><td>1000000</td><td>最大输出长度</td><td>131072</td></tr>
</table>
`;
  const pagePlus = `# Qwen-Plus

> [card] 上下文长度
> 262144

> [card] 最大输出长度
> 128K
`;
  const pageFlash = `# Qwen-Flash

上下文长度: 1,048,576 tokens
最大输出长度: 16,384 tokens
`;
  const prices = `<!doctype html><html><body>
    <table id="prices">
      <tr><td>qwen-max</td><td>$2.5 / 1M tokens</td><td>$10 / 1M tokens</td></tr>
      <tr><td>qwen-plus</td><td>$0.8 / 1M tokens</td><td>$3.2 / 1M tokens</td></tr>
      <tr><td>qwen-flash</td><td>$0.3 / 1M tokens</td><td>$1.2 / 1M tokens</td></tr>
    </table>
  </body></html>`;
  const pages: Record<string, Reply> = {
    '/pricing': { status: 200, body: prices },
    '/models/qwen-max.md': { status: 200, body: pageMax },
    '/models/qwen-plus.md': { status: 200, body: pagePlus },
    '/models/qwen-flash.md': { status: 200, body: pageFlash },
    '/models/llms.txt': { status: 200, body: '' },
  };
  await serve(pages, async (baseUrl) => {
    // 索引页的绝对链接要指回夹具自己，正文在拿到 baseUrl 之后再填。
    pages['/models/llms.txt'] = {
      status: 200,
      body: `# Qwen 模型索引

- [Qwen-Max](${baseUrl}/models/qwen-max.md): 旗舰
- [Qwen-Plus](/models/qwen-plus.md): 均衡
- [Qwen-Flash](qwen-flash.md): 轻量
- [Qwen-Plus（重复）](/models/qwen-plus.md): 和上面同一页
`,
    };
    await withTable(
      'pages-link',
      (home) =>
        writeFixture(home, [
          vendor({
            id: 'qwen',
            label: '通义',
            source: `${baseUrl}/models/llms.txt`,
            rules: [
              {
                type: 'html-table',
                url: `${baseUrl}/pricing`,
                table: '#prices',
                columns: { model: 0, input: 1, output: 2 },
              },
              {
                type: 'pages',
                url: `${baseUrl}/models/llms.txt`,
                link: '([a-z0-9.-]+)\\.md',
                model: 'link',
                fields: { contextWindow: '上下文长度', maxOutputTokens: '最大输出长度' },
              },
            ],
          }),
        ]),
      async (env) => {
        await expectVendorLoaded(env, 'qwen');
        const preview = await refreshOk(env, 'qwen');
        const models = preview.models;
        const byModel = (model: string) => models.find((item) => item.model === model);
        assert.deepEqual(
          models.map((item) => item.model).sort(),
          ['qwen-flash', 'qwen-max', 'qwen-plus'],
          `预览里的型号不对：${JSON.stringify(models)}`,
        );
        const max = byModel('qwen-max');
        assert.equal(max?.contextWindow, 1_000_000, '键值表里的上下文长度没有取到');
        assert.equal(max?.maxOutputTokens, 131_072, '键值表里的最大输出没有取到');
        assert.equal(max?.input, 2.5, '表格规则的单价没有与型号页合并到同一行');
        const plus = byModel('qwen-plus');
        assert.equal(plus?.contextWindow, 262_144, '卡片里的上下文长度没有取到');
        assert.equal(plus?.maxOutputTokens, 128_000, '卡片里的最大输出没有取到');
        const flash = byModel('qwen-flash');
        assert.equal(flash?.contextWindow, 1_048_576, '「标签: 值」的上下文长度没有取到');
        assert.equal(flash?.maxOutputTokens, 16_384, '「标签: 值」的最大输出没有取到');
      },
    );
  });
});

test('[MODEL-6] 逐个型号页：某一页返回 404 时整次刷新失败，错误写明第几条规则与那一页的地址，数据文件不变', async () => {
  const prices = `<!doctype html><html><body>
    <table id="prices">
      <tr><td>qwen-max</td><td>$2.5 / 1M tokens</td><td>$10 / 1M tokens</td></tr>
      <tr><td>qwen-plus</td><td>$0.8 / 1M tokens</td><td>$3.2 / 1M tokens</td></tr>
    </table>
  </body></html>`;
  const pageMax = `# Qwen-Max

<table><tr><td>上下文长度</td><td>1000000</td><td>最大输出长度</td><td>131072</td></tr></table>
`;
  await serve(
    {
      '/pricing': { status: 200, body: prices },
      '/models/llms.txt': {
        status: 200,
        body: `# Qwen 模型索引

- [Qwen-Max](/models/qwen-max.md): 旗舰
- [Qwen-Plus](/models/qwen-plus.md): 均衡
`,
      },
      '/models/qwen-max.md': { status: 200, body: pageMax },
      // qwen-plus 的型号页不登记，夹具按 404 返回。
    },
    async (baseUrl) => {
      await withTable(
        'pages-404',
        (home) =>
          writeFixture(home, [
            vendor({
              id: 'qwen',
              label: '通义',
              models: [{ model: 'qwen-flash', input: 1, output: 2 }],
              rules: [
                {
                  type: 'html-table',
                  url: `${baseUrl}/pricing`,
                  table: '#prices',
                  columns: { model: 0, input: 1, output: 2 },
                },
                {
                  type: 'pages',
                  url: `${baseUrl}/models/llms.txt`,
                  link: '([a-z0-9.-]+)\\.md',
                  model: 'link',
                  fields: { contextWindow: '上下文长度', maxOutputTokens: '最大输出长度' },
                },
              ],
            }),
          ]),
        async (env) => {
          await expectVendorLoaded(env, 'qwen');
          const file = path.join(env.home, 'model-prices.json');
          const before = readFileSync(file, 'utf8');
          const refreshed = await env.refresh('qwen');
          assert.equal(refreshed.status, 400, JSON.stringify(refreshed.json));
          const error = String(refreshed.json.error);
          assert.match(error, /第\s*2\s*条规则/, `错误里没有指出第 2 条规则：${error}`);
          assert.ok(
            error.includes(`${baseUrl}/models/qwen-plus.md`),
            `错误里没有那一页的地址：${error}`,
          );
          assert.equal(readFileSync(file, 'utf8'), before, '刷新失败后数据文件被改动');
          assert.equal(
            modelOf(await env.get(), 'qwen', 'qwen-flash')?.input,
            1,
            '刷新失败后表里的已有数据被改动',
          );
        },
      );
    },
  );
});

test('[MODEL-6] 逐个型号页：某页没有最大输出的标签时这个型号没有 maxOutputTokens，skipped 里有页面地址与没找到的标签', async () => {
  const prices = `<!doctype html><html><body>
    <table id="prices">
      <tr><td>qwen-max</td><td>$2.5 / 1M tokens</td><td>$10 / 1M tokens</td></tr>
      <tr><td>qwen-plus</td><td>$0.8 / 1M tokens</td><td>$3.2 / 1M tokens</td></tr>
    </table>
  </body></html>`;
  const pageOk = `# Qwen-Max

<table><tr><td>上下文长度</td><td>1000000</td><td>最大输出长度</td><td>131072</td></tr></table>
`;
  const pagePartial = `# Qwen-Plus

<table><tr><td>上下文长度</td><td>200000</td></tr></table>
`;
  await serve(
    {
      '/pricing': { status: 200, body: prices },
      '/models/llms.txt': {
        status: 200,
        body: `# Qwen 模型索引

- [Qwen-Max](/models/qwen-max.md): 旗舰
- [Qwen-Plus](/models/qwen-plus.md): 没写最大输出
`,
      },
      '/models/qwen-max.md': { status: 200, body: pageOk },
      '/models/qwen-plus.md': { status: 200, body: pagePartial },
    },
    async (baseUrl) => {
      await withTable(
        'pages-missing-field',
        (home) =>
          writeFixture(home, [
            vendor({
              id: 'qwen',
              label: '通义',
              rules: [
                {
                  type: 'html-table',
                  url: `${baseUrl}/pricing`,
                  table: '#prices',
                  columns: { model: 0, input: 1, output: 2 },
                },
                {
                  type: 'pages',
                  url: `${baseUrl}/models/llms.txt`,
                  link: '([a-z0-9.-]+)\\.md',
                  model: 'link',
                  fields: { contextWindow: '上下文长度', maxOutputTokens: '最大输出长度' },
                },
              ],
            }),
          ]),
        async (env) => {
          await expectVendorLoaded(env, 'qwen');
          const preview = await refreshOk(env, 'qwen');
          const partial = preview.models.find((item) => item.model === 'qwen-plus');
          const ok = preview.models.find((item) => item.model === 'qwen-max');
          assert.equal(ok?.contextWindow, 1_000_000);
          assert.equal(ok?.maxOutputTokens, 131_072);
          assert.equal(partial?.contextWindow, 200_000, '这一页的上下文长度没有取到');
          assert.equal(
            partial?.maxOutputTokens,
            undefined,
            '页里没有最大输出的标签，这个型号不应有 maxOutputTokens',
          );
          const skipped: ModelPriceSkippedRow[] = preview.skipped ?? [];
          const row = skipped.find((item) => (item.reason ?? '').includes(`${baseUrl}/models/qwen-plus.md`));
          assert.ok(row, `skipped 里没有这一页与原因：${JSON.stringify(skipped)}`);
          assert.equal(row!.rule, 2, 'skipped 没有写规则序号');
          assert.ok(
            (row!.reason ?? '').includes('最大输出长度'),
            `skipped 的原因里没有没找到的标签：${row!.reason}`,
          );
        },
      );
    },
  );
});

test('[MODEL-6] 逐个型号页的 after：页里有两个地域的价格区块，只取 after 之后那一块', async () => {
  const page = `# Qwen-Max

## China (Beijing)

<table>
  <tr><td>输入价格</td><td>$0.4 / 1M tokens</td><td>输出价格</td><td>$1.2 / 1M tokens</td></tr>
  <tr><td>上下文长度</td><td>131072</td><td>最大输出长度</td><td>8192</td></tr>
</table>

## International

<table>
  <tr><td>输入价格</td><td>$2.5 / 1M tokens</td><td>输出价格</td><td>$10 / 1M tokens</td></tr>
  <tr><td>上下文长度</td><td>1000000</td><td>最大输出长度</td><td>131072</td></tr>
</table>
`;
  await serve(
    {
      '/models/llms.txt': {
        status: 200,
        body: '# Qwen 模型索引\n\n- [Qwen-Max](/models/qwen-max.md): 国际站\n',
      },
      '/models/qwen-max.md': { status: 200, body: page },
    },
    async (baseUrl) => {
      await withTable(
        'pages-after',
        (home) =>
          writeFixture(home, [
            vendor({
              id: 'qwen',
              label: '通义',
              rules: [
                {
                  type: 'pages',
                  url: `${baseUrl}/models/llms.txt`,
                  link: '([a-z0-9.-]+)\\.md',
                  model: 'link',
                  fields: {
                    input: '输入价格',
                    output: '输出价格',
                    contextWindow: '上下文长度',
                    maxOutputTokens: '最大输出长度',
                  },
                  after: 'International',
                },
              ],
            }),
          ]),
        async (env) => {
          await expectVendorLoaded(env, 'qwen');
          const preview = await refreshOk(env, 'qwen');
          const model = preview.models.find((item) => item.model === 'qwen-max');
          assert.ok(model, `预览里没有这个型号：${JSON.stringify(preview.models)}`);
          assert.equal(model!.input, 2.5, '没有取 after 之后那一块的输入价');
          assert.equal(model!.output, 10, '没有取 after 之后那一块的输出价');
          assert.equal(model!.contextWindow, 1_000_000, '没有取 after 之后那一块的上下文长度');
          assert.equal(model!.maxOutputTokens, 131_072, '没有取 after 之后那一块的最大输出');
        },
      );
    },
  );
});

test('[MODEL-6] 句子规则：K3 系列的上下文句子按 kimi-k3* 通配套到两个型号，kimi-k2.6 不带', async () => {
  const prices = `<!doctype html><html><body>
    <table id="prices">
      <tr><td>kimi-k3</td><td>$3 / 1M tokens</td><td>$15 / 1M tokens</td></tr>
      <tr><td>kimi-k3.1-pro</td><td>$4 / 1M tokens</td><td>$20 / 1M tokens</td></tr>
      <tr><td>kimi-k2.6</td><td>$1 / 1M tokens</td><td>$4 / 1M tokens</td></tr>
    </table>
  </body></html>`;
  const sentencePage = `# Kimi 定价

All K3 series models support a 1,048,576-token context window.
`;
  const pattern = 'All K3 series models support a ([\\d,]+)-token context window';
  await serve(
    {
      '/pricing': { status: 200, body: prices },
      '/docs/pricing': { status: 200, body: sentencePage },
    },
    async (baseUrl) => {
      await withTable(
        'text-context',
        (home) =>
          writeFixture(home, [
            vendor({
              id: 'kimi',
              label: 'Kimi',
              rules: [
                {
                  type: 'html-table',
                  url: `${baseUrl}/pricing`,
                  table: '#prices',
                  columns: { model: 0, input: 1, output: 2 },
                },
                {
                  type: 'text',
                  url: `${baseUrl}/docs/pricing`,
                  items: [{ field: 'contextWindow', pattern, models: 'kimi-k3*' }],
                },
              ],
            }),
          ]),
        async (env) => {
          await expectVendorLoaded(env, 'kimi');
          const preview = await refreshOk(env, 'kimi');
          const byModel = (model: string) => preview.models.find((item) => item.model === model);
          assert.equal(byModel('kimi-k3')?.contextWindow, 1_048_576, 'kimi-k3 没有带上下文');
          assert.equal(
            byModel('kimi-k3.1-pro')?.contextWindow,
            1_048_576,
            'kimi-k3.1-pro 没有带上下文',
          );
          assert.equal(
            byModel('kimi-k2.6')?.contextWindow,
            undefined,
            'kimi-k2.6 不匹配 kimi-k3*，不应带上下文',
          );
          assert.equal(byModel('kimi-k2.6')?.input, 1, '句子规则改动了型号的单价');
        },
      );
    },
  );
});

test('[MODEL-6] 句子规则：页面里没有这句话时整次刷新失败，错误写明第几条规则与 pattern', async () => {
  const prices = `<!doctype html><html><body>
    <table id="prices">
      <tr><td>kimi-k3</td><td>$3 / 1M tokens</td><td>$15 / 1M tokens</td></tr>
    </table>
  </body></html>`;
  const sentencePage = `# Kimi 定价

Kimi K3 models are fast.
`;
  const pattern = 'All K3 series models support a ([\\d,]+)-token context window';
  await serve(
    {
      '/pricing': { status: 200, body: prices },
      '/docs/pricing': { status: 200, body: sentencePage },
    },
    async (baseUrl) => {
      await withTable(
        'text-missing',
        (home) =>
          writeFixture(home, [
            vendor({
              id: 'kimi',
              label: 'Kimi',
              models: [{ model: 'kimi-k2.6', input: 1, output: 2 }],
              rules: [
                {
                  type: 'html-table',
                  url: `${baseUrl}/pricing`,
                  table: '#prices',
                  columns: { model: 0, input: 1, output: 2 },
                },
                {
                  type: 'text',
                  url: `${baseUrl}/docs/pricing`,
                  items: [{ field: 'contextWindow', pattern, models: 'kimi-k3*' }],
                },
              ],
            }),
          ]),
        async (env) => {
          await expectVendorLoaded(env, 'kimi');
          const refreshed = await env.refresh('kimi');
          assert.equal(refreshed.status, 400, JSON.stringify(refreshed.json));
          const error = String(refreshed.json.error);
          assert.match(error, /第\s*2\s*条规则/, `错误里没有指出第 2 条规则：${error}`);
          assert.ok(error.includes(pattern), `错误里没有写出是哪一项（pattern）：${error}`);
        },
      );
    },
  );
});

test('[MODEL-6] 句子规则：models 通配匹配不到这次刷新的型号时整次刷新失败，错误写明第几条规则与 models', async () => {
  const prices = `<!doctype html><html><body>
    <table id="prices">
      <tr><td>kimi-k3</td><td>$3 / 1M tokens</td><td>$15 / 1M tokens</td></tr>
    </table>
  </body></html>`;
  const sentencePage = `# Kimi 定价

All K3 series models support a 1,048,576-token context window.
`;
  const pattern = 'All K3 series models support a ([\\d,]+)-token context window';
  await serve(
    {
      '/pricing': { status: 200, body: prices },
      '/docs/pricing': { status: 200, body: sentencePage },
    },
    async (baseUrl) => {
      await withTable(
        'text-no-match',
        (home) =>
          writeFixture(home, [
            vendor({
              id: 'kimi',
              label: 'Kimi',
              // 已收录的旧型号也匹配 kimi-k9*；通配只匹配这次刷新产出的型号时这条规则仍失败。
              models: [{ model: 'kimi-k2.7-code', input: 1, output: 2 }],
              rules: [
                {
                  type: 'html-table',
                  url: `${baseUrl}/pricing`,
                  table: '#prices',
                  columns: { model: 0, input: 1, output: 2 },
                },
                {
                  type: 'text',
                  url: `${baseUrl}/docs/pricing`,
                  items: [{ field: 'contextWindow', pattern, models: 'kimi-k9*' }],
                },
              ],
            }),
          ]),
        async (env) => {
          await expectVendorLoaded(env, 'kimi');
          const refreshed = await env.refresh('kimi');
          assert.equal(refreshed.status, 400, JSON.stringify(refreshed.json));
          const error = String(refreshed.json.error);
          assert.match(error, /第\s*2\s*条规则/, `错误里没有指出第 2 条规则：${error}`);
          assert.ok(error.includes('kimi-k9*'), `错误里没有写出是哪一项（models）：${error}`);
        },
      );
    },
  );
});

test('[MODEL-6] 型号页标题与表格规则产出同一个型号（GLM-5.3 → glm-5.3，点号保留）时合并成一行，两边字段都在', async () => {
  const prices = `<!doctype html><html><body>
    <table id="prices">
      <tr><td>glm-5.3</td><td>$1 / 1M tokens</td><td>$3 / 1M tokens</td></tr>
    </table>
  </body></html>`;
  const page = `# GLM-5.3

> [card] Maximum Output Tokens
> 128K

> [card] Context Window
> 200K
`;
  await serve(
    {
      '/glm/pricing': { status: 200, body: prices },
      '/glm/llms.txt': {
        status: 200,
        body: '# GLM 模型索引\n\n- [GLM-5.3](/glm/glm-5.3.md): 旗舰\n',
      },
      '/glm/glm-5.3.md': { status: 200, body: page },
    },
    async (baseUrl) => {
      await withTable(
        'pages-title-merge',
        (home) =>
          writeFixture(home, [
            vendor({
              id: 'glm',
              label: '智谱',
              rules: [
                {
                  type: 'html-table',
                  url: `${baseUrl}/glm/pricing`,
                  table: '#prices',
                  columns: { model: 0, input: 1, output: 2 },
                },
                {
                  type: 'pages',
                  url: `${baseUrl}/glm/llms.txt`,
                  link: '([a-z0-9.-]+)\\.md',
                  model: 'title',
                  fields: { maxOutputTokens: 'Maximum Output Tokens', contextWindow: 'Context Window' },
                },
              ],
            }),
          ]),
        async (env) => {
          await expectVendorLoaded(env, 'glm');
          const preview = await refreshOk(env, 'glm');
          const models = preview.models;
          const merged = models.filter((item) => item.model === 'glm-5.3');
          assert.equal(
            merged.length,
            1,
            `型号页标题与表格规则没有合并成一行：${JSON.stringify(models)}`,
          );
          assert.equal(merged[0]!.input, 1, '表格规则的输入价没有进合并后的那一行');
          assert.equal(merged[0]!.output, 3, '表格规则的输出价没有进合并后的那一行');
          assert.equal(merged[0]!.maxOutputTokens, 128_000, '型号页的最大输出没有进合并后的那一行');
          assert.equal(merged[0]!.contextWindow, 200_000, '型号页的上下文长度没有进合并后的那一行');
          assert.equal(
            models.some((item) => item.model === 'glm-5-3'),
            false,
            '型号页标题的型号名把点号换成了连字符',
          );
        },
      );
    },
  );
});

// ---------- MODEL-38：手填数值格 ----------

const MANUAL_MODELS: ModelPriceEntry[] = [
  {
    model: 'claude-sonnet-4-5',
    input: 3,
    output: 15,
    cacheRead: 0.3,
    cacheWrite5m: 3.75,
    cacheWrite1h: 6,
    maxOutputTokens: 64_000,
    contextWindow: 200_000,
  },
  {
    model: 'claude-haiku-4-5',
    tiers: [
      promptTier(0, 200_000, { input: 1, output: 5 }),
      promptTier(200_000, undefined, { input: 2, output: 10 }),
    ],
    maxOutputTokens: 64_000,
    contextWindow: 200_000,
  },
  {
    model: 'claude-opus-4-1',
    tiers: [PEAK_TIER, OFFPEAK_TIER],
    maxOutputTokens: 32_000,
    contextWindow: 128_000,
  },
];

test('[MODEL-38] 七个数值格与每一档单价都能手填：写进手填值文件、标「自定义」、全局生效（不同账号与分组）', async () => {
  await withTable(
    'manual-write',
    (home) => writeFixture(home, { vendors: [vendor({ models: MANUAL_MODELS })], revision: 2 }),
    async (env) => {
      const writes: ModelPriceCellInput[] = [
        numericCell('claude-sonnet-4-5', 'maxOutputTokens', 32_000),
        numericCell('claude-sonnet-4-5', 'contextWindow', 400_000),
        numericCell('claude-sonnet-4-5', 'input', 9),
        numericCell('claude-sonnet-4-5', 'output', 45),
        numericCell('claude-sonnet-4-5', 'cacheWrite5m', 12),
        numericCell('claude-sonnet-4-5', 'cacheWrite1h', 20),
        numericCell('claude-sonnet-4-5', 'cacheRead', 1),
        numericCell('claude-haiku-4-5', 'input', 0.5, 'prompt:0'),
        numericCell('claude-haiku-4-5', 'output', 20, 'prompt:200000'),
        numericCell('claude-opus-4-1', 'output', 6, 'time:offpeak'),
      ];
      for (const [index, input] of writes.entries()) {
        const written = await env.cell(input);
        assert.equal(written.status, 200, `${JSON.stringify(input)}：${JSON.stringify(written.json)}`);
        assert.equal(written.json.custom.revision, 2 + index + 1, '每次写盘 revision 应 +1');
      }

      const expectedSonnet: ModelPriceCustomEntry = {
        maxOutputTokens: 32_000,
        contextWindow: 400_000,
        input: 9,
        output: 45,
        cacheWrite5m: 12,
        cacheWrite1h: 20,
        cacheRead: 1,
      };
      assert.deepEqual(env.readCustom().models['claude-sonnet-4-5'], expectedSonnet, '手填值没有写进文件');
      assert.deepEqual(
        (await env.get()).custom.models['claude-sonnet-4-5'],
        expectedSonnet,
        'GET /api/model-prices 没有下发手填值',
      );

      // 全局生效：两个账号、两个分组、两种协议查到的都是手填值，来源 custom。
      const first = await env.createProfile({ models: ['claude-sonnet-4-5'], group: { id: 'g-a', name: '甲分组' } });
      const second = await env.createProfile({
        name: '另一个账号',
        kind: 'openai-compatible',
        models: ['claude-sonnet-4-5'],
        group: { id: 'g-b', name: '乙分组', multiplier: 0.5 },
      });
      for (const profile of [first, second]) {
        const info = await env.capabilities(profile.id, 'claude-sonnet-4-5', profile.groupId);
        assert.equal(info.maxOutputTokens, 32_000, '能力接口没有用手填的最大输出');
        assert.equal(info.maxOutputTokensSource, 'custom');
        assert.equal(info.contextWindow, 400_000, '能力接口没有用手填的上下文长度');
        assert.equal(info.contextWindowSource, 'custom');
      }
      const priceMap = await env.prices(first.id, first.groupId);
      const sonnet = priceMap['claude-sonnet-4-5'];
      assert.equal(sonnet?.source, 'custom', '手填单价没有标成自定义');
      assert.equal(sonnet?.input, 9);
      assert.equal(sonnet?.output, 45);
      assert.equal(sonnet?.cacheRead, 1);
      assert.equal(sonnet?.cacheWrite, 12);
      assert.equal(sonnet?.cacheWrite1h, 20);

      // 档位单价：手填只改那一档的哪一项，其余仍取官方。
      const haiku = priceFor('claude-haiku-4-5');
      assert.equal(haiku?.source, 'custom', '第一档有手填时来源应是手填');
      assert.deepEqual(
        haiku?.price.tiers?.map((tier) => [tier.id, tier.rates.input, tier.rates.output]),
        [
          ['prompt:0', 0.5, 5],
          ['prompt:200000', 2, 20],
        ],
        `档位单价没有按「手填 → 官方」逐项取：${JSON.stringify(haiku?.price.tiers)}`,
      );
      const at = Date.UTC(2026, 11, 14, 12, 0, 0);
      assert.equal(ratesFor(haiku!.price, 100_000, at)?.input, 0.5, '提示 10 万 token 时应取第一档的手填输入价');
      assert.equal(ratesFor(haiku!.price, 300_000, at)?.output, 20, '提示 30 万 token 时应取第二档的手填输出价');

      const opus = priceFor('claude-opus-4-1');
      assert.deepEqual(
        opus?.price.tiers?.map((tier) => [tier.id, tier.rates.input, tier.rates.output]),
        [
          ['time:peak', 2, 8],
          ['time:offpeak', 1, 6],
        ],
        `时间档的手填没有生效：${JSON.stringify(opus?.price.tiers)}`,
      );
    },
  );
});

test('[MODEL-38] 手填校验失败：400，错误写明模型名与原因，手填值文件不变', async () => {
  await withTable(
    'manual-invalid',
    (home) =>
      writeFixture(home, {
        vendors: [vendor({ models: MANUAL_MODELS })],
        custom: { 'claude-sonnet-4-5': { output: 45 } },
        revision: 7,
      }),
    async (env) => {
      const cases: Array<{ label: string; input: ModelPriceCellInput; reason: RegExp; exact?: string }> = [
        { label: 'max-output-zero', input: numericCell('claude-sonnet-4-5', 'maxOutputTokens', 0), reason: /正整数/ },
        { label: 'max-output-negative', input: numericCell('claude-sonnet-4-5', 'maxOutputTokens', -1), reason: /正整数/ },
        { label: 'max-output-fraction', input: numericCell('claude-sonnet-4-5', 'maxOutputTokens', 1.5), reason: /正整数/ },
        { label: 'context-zero', input: numericCell('claude-sonnet-4-5', 'contextWindow', 0), reason: /正整数/ },
        { label: 'context-string', input: numericCell('claude-sonnet-4-5', 'contextWindow', '200000'), reason: /正整数/ },
        { label: 'price-negative', input: numericCell('claude-sonnet-4-5', 'input', -1), reason: /非负/ },
        { label: 'price-string', input: numericCell('claude-sonnet-4-5', 'output', 'abc'), reason: /非负/ },
        { label: 'tier-price-negative', input: numericCell('claude-haiku-4-5', 'input', -0.5, 'prompt:0'), reason: /非负/ },
        { label: 'tier-on-flat', input: numericCell('claude-sonnet-4-5', 'input', 9, 'prompt:0'), reason: /档位/ },
        { label: 'flat-on-tiered', input: numericCell('claude-haiku-4-5', 'input', 9), reason: /档位/ },
        { label: 'unknown-tier', input: numericCell('claude-haiku-4-5', 'input', 9, 'prompt:999'), reason: /prompt:999|档位/ },
        { label: 'limit-with-tier', input: numericCell('claude-sonnet-4-5', 'maxOutputTokens', 32_000, 'prompt:0'), reason: /档位/ },
        {
          label: 'not-in-table',
          input: numericCell('claude-not-in-table', 'input', 9),
          reason: /表外型号/,
          exact: '表里没有模型 claude-not-in-table，表外型号不能在价格页手填',
        },
      ];
      for (const item of cases) {
        const written = await env.cell(item.input);
        assert.equal(written.status, 400, `${item.label}: ${JSON.stringify(written.json)}`);
        const error = String(written.json.error ?? '');
        if (item.exact) assert.equal(error, item.exact, `${item.label}: 错误文字不对`);
        else {
          assert.ok(error.includes(item.input.model), `${item.label}: 错误里没有模型名：${error}`);
          assert.match(error, item.reason, `${item.label}: 错误里没有写明原因：${error}`);
        }
      }
      const custom = env.readCustom();
      assert.equal(custom.revision, 7, '校验失败的写入不应改 revision');
      assert.deepEqual(custom.models, { 'claude-sonnet-4-5': { output: 45 } }, '校验失败的写入改了手填值文件');
    },
  );
});

// ---------- MODEL-39：清空一格 ----------

test('[MODEL-39] value: null 清空这一格的手填值：文件里的键被删掉、生效值回到远端；本来没有手填也返回 200', async () => {
  await withTable(
    'manual-clear',
    (home) =>
      writeFixture(home, {
        vendors: [vendor({ models: MANUAL_MODELS })],
        custom: {
          'claude-sonnet-4-5': { maxOutputTokens: 32_000, contextWindow: 400_000, input: 9 },
          'claude-haiku-4-5': { tiers: { 'prompt:0': { input: 0.5 } } },
        },
        revision: 5,
      }),
    async (env) => {
      const profile = await env.createProfile({ models: ['claude-sonnet-4-5', 'claude-haiku-4-5'] });

      const cleared = await env.cell(numericCell('claude-sonnet-4-5', 'maxOutputTokens', null));
      assert.equal(cleared.status, 200, JSON.stringify(cleared.json));
      assert.equal(cleared.json.custom.revision, 6, '清空也是一次写盘');
      assert.equal(cleared.json.custom.models['claude-sonnet-4-5']?.maxOutputTokens, undefined, '清空后文件里还留着最大输出');
      assert.equal(cleared.json.custom.models['claude-sonnet-4-5']?.contextWindow, 400_000, '清空一格不应动别的格');
      assert.equal(cleared.json.custom.models['claude-sonnet-4-5']?.input, 9);
      assert.deepEqual(env.readCustom().models['claude-sonnet-4-5'], { contextWindow: 400_000, input: 9 });

      const info = await env.capabilities(profile.id, 'claude-sonnet-4-5');
      assert.equal(info.maxOutputTokens, 64_000, '清空后最大输出没有回到官方值');
      assert.equal(info.maxOutputTokensSource, 'official');
      assert.equal(info.contextWindow, 400_000, '没清空的上下文长度仍是手填值');
      assert.equal(info.contextWindowSource, 'custom');

      const clearedPrice = await env.cell(numericCell('claude-sonnet-4-5', 'input', null));
      assert.equal(clearedPrice.status, 200, JSON.stringify(clearedPrice.json));
      const priceMap = await env.prices(profile.id);
      assert.equal(priceMap['claude-sonnet-4-5']?.input, 3, '清空后输入单价没有回到官方值');
      assert.equal(priceMap['claude-sonnet-4-5']?.source, 'builtin', '输入与输出都没有手填时来源应是官方');

      const clearedTier = await env.cell(numericCell('claude-haiku-4-5', 'input', null, 'prompt:0'));
      assert.equal(clearedTier.status, 200, JSON.stringify(clearedTier.json));
      assert.equal(
        env.readCustom().models['claude-haiku-4-5']?.tiers?.['prompt:0']?.input,
        undefined,
        '清空后档位格的手填值还在文件里',
      );
      assert.equal(priceFor('claude-haiku-4-5')?.source, 'official', '档位格清空后来源应回到官方');

      // 本来就没有手填的格子：清空也返回 200，不产生手填值。
      const nothing = await env.cell(numericCell('claude-opus-4-1', 'contextWindow', null));
      assert.equal(nothing.status, 200, JSON.stringify(nothing.json));
      assert.equal(env.readCustom().models['claude-opus-4-1']?.contextWindow, undefined);
      const info2 = await env.capabilities(profile.id, 'claude-opus-4-1');
      assert.equal(info2.contextWindow, 128_000);
      assert.equal(info2.contextWindowSource, 'official');
    },
  );
});

// ---------- MODEL-40：清空一个厂商的手填值 ----------

test('[MODEL-40] DELETE /api/model-prices/custom/vendors/:id 清空该厂商当前所有型号的全部手填内容，别的厂商不动', async () => {
  await withTable(
    'manual-clear-vendor',
    (home) =>
      writeFixture(home, {
        vendors: [
          vendor({ models: MANUAL_MODELS }),
          vendor({ id: 'deepseek', label: 'DeepSeek', models: [{ model: 'deepseek-v4-pro', input: 1, output: 2 }] }),
          vendor({ id: 'kimi', label: 'Kimi', models: [{ model: 'kimi-k3', input: 1, output: 2 }] }),
        ],
        custom: {
          'claude-sonnet-4-5': {
            maxOutputTokens: 32_000,
            contextWindow: 400_000,
            input: 9,
            // 这个型号现在没有档位：旧格子留在文件里、不生效，「清空手填值」一并清掉。
            tiers: { 'prompt:0': { input: 1 } },
            efforts: { anthropic: { presetId: 'anthropic', defaultEffort: 'high', addedLevels: ['none'] } },
          },
          'claude-haiku-4-5': { output: 7, efforts: { openai: { defaultEffort: 'low' } } },
          'deepseek-v4-pro': { maxOutputTokens: 16_000, efforts: { anthropic: { presetId: 'anthropic' } } },
        },
        revision: 3,
      }),
    async (env) => {
      const before = env.readCustom();
      const profile = await env.createProfile({ models: ['claude-sonnet-4-5', 'claude-haiku-4-5', 'deepseek-v4-pro'] });

      const cleared = await env.clearVendor('anthropic');
      assert.equal(cleared.status, 200, JSON.stringify(cleared.json));
      assert.deepEqual([...cleared.json.cleared].sort(), ['claude-haiku-4-5', 'claude-sonnet-4-5'], 'cleared 列出的模型不对');
      const custom = cleared.json.custom as ModelPriceCustomTable;
      assert.equal(custom.revision, 4, '清空是一次写盘');
      assert.equal(custom.models['claude-sonnet-4-5'], undefined, '数值格手填值没有清掉');
      assert.equal(custom.models['claude-haiku-4-5'], undefined, '手填值没有清掉');
      assert.deepEqual(custom.models['deepseek-v4-pro'], before.models['deepseek-v4-pro'], '别的厂商的手填值被动了');
      assert.deepEqual(env.readCustom(), custom, '返回的手填值表与文件不一致');

      const sonnet = await env.capabilities(profile.id, 'claude-sonnet-4-5');
      assert.equal(sonnet.maxOutputTokens, 64_000, '清空后最大输出没有回到官方值');
      assert.equal(sonnet.maxOutputTokensSource, 'official');
      assert.equal(sonnet.contextWindow, 200_000);
      const deepseek = await env.capabilities(profile.id, 'deepseek-v4-pro');
      assert.equal(deepseek.maxOutputTokens, 16_000, '别的厂商的手填值不再生效');
      assert.equal(deepseek.maxOutputTokensSource, 'custom');

      // 没有手填值的厂商：返回 200，cleared 为空。
      const nothing = await env.clearVendor('kimi');
      assert.equal(nothing.status, 200, JSON.stringify(nothing.json));
      assert.deepEqual(nothing.json.cleared, []);
      assert.equal(nothing.json.custom.revision, 4, '没有可清的内容时不应写盘');
    },
  );
});

// ---------- MODEL-41：刷新预览里的冲突 ----------

const CONFLICT_BEFORE: ModelPriceEntry[] = [
  { model: 'claude-sonnet-4-5', input: 3, output: 15, maxOutputTokens: 64_000, contextWindow: 200_000 },
  { model: 'claude-haiku-4-5', input: 1, output: 5, contextWindow: 200_000 },
  { model: 'claude-opus-4-5', input: 5, output: 25, maxOutputTokens: 32_000, contextWindow: 200_000 },
  { model: 'claude-opus-4-1', input: 5, output: 25, contextWindow: 200_000 },
  { model: 'claude-fable-5-2', input: 8, output: 40, contextWindow: 200_000 },
];

const CONFLICT_AFTER: ModelPriceEntry[] = [
  { model: 'claude-sonnet-4-5', input: 4, output: 15, maxOutputTokens: 64_000, contextWindow: 200_000 },
  { model: 'claude-haiku-4-5', input: 1, output: 5, contextWindow: 200_000, maxOutputTokens: 50_000 },
  { model: 'claude-opus-4-5', input: 6, output: 30, maxOutputTokens: 32_000, contextWindow: 200_000 },
  { model: 'claude-opus-4-1', input: 5, output: 25, contextWindow: 200_000, cacheWrite5m: 1.5 },
  { model: 'claude-fable-5-2', input: 8, output: 40, contextWindow: 250_000 },
];

const CONFLICT_CUSTOM: Record<string, ModelPriceCustomEntry> = {
  // 输入：远端 3 → 4，变了；输出、最大输出、上下文长度：远端没变。
  'claude-sonnet-4-5': { input: 9, output: 45, maxOutputTokens: 32_000, contextWindow: 400_000 },
  // 最大输出：原来没有值、现在有了；缓存读：远端始终没有值。
  'claude-haiku-4-5': { maxOutputTokens: 16_000, cacheRead: 0.2 },
  // 远端变了，但变得和手填值相等。
  'claude-opus-4-5': { input: 6, output: 30 },
  // 缓存写 5m：原来没有值、现在有了。
  'claude-opus-4-1': { cacheWrite5m: 1.2 },
  // 缓存写 1h：远端始终没有值。
  'claude-fable-5-2': { cacheWrite1h: 10 },
};

const CONFLICT_EXPECTED: ModelPriceConflict[] = [
  { model: 'claude-haiku-4-5', cell: { field: 'maxOutputTokens' }, manual: 16_000, remote: 50_000, remoteSource: 'official' },
  { model: 'claude-opus-4-1', cell: { field: 'cacheWrite5m' }, manual: 1.2, remote: 1.5, remoteSource: 'official' },
  { model: 'claude-sonnet-4-5', cell: { field: 'input' }, manual: 9, remote: 4, remoteSource: 'official' },
];

const conflictSetup = (baseUrl: string) => (home: string) =>
  writeFixture(home, {
    vendors: [vendor({ rules: [jsonRule(`${baseUrl}/pricing`)], models: CONFLICT_BEFORE })],
    custom: CONFLICT_CUSTOM,
  });

test('[MODEL-41] 冲突只列这次刷新里远端值变了的手填格：原来没有值现在有了、值变了才列；远端没有值、值没变、与手填值相等都不列', async () => {
  await serve(
    { '/pricing': { status: 200, body: JSON.stringify({ models: CONFLICT_AFTER }) } },
    async (baseUrl) => {
      await withTable('conflict-list', conflictSetup(baseUrl), async (env) => {
        const preview = await refreshOk(env, 'anthropic');
        assert.equal(typeof preview.previewId, 'string', '预览没有 previewId');
        assert.ok(preview.previewId.length > 0, 'previewId 是空的');
        assert.deepEqual(
          sortedConflicts(preview.conflicts),
          CONFLICT_EXPECTED,
          `冲突列表不对：${JSON.stringify(preview.conflicts)}`,
        );
        const keys = preview.conflicts.map(conflictKey);
        assert.equal(new Set(keys).size, keys.length, '同一格出现了多条冲突');
        // 预览本身不写盘。
        assert.deepEqual(env.readTable().vendors[0]?.models, CONFLICT_BEFORE, '刷新预览改动了数据文件');
      });
    },
  );
});

test('[MODEL-41] 还有冲突没选不能写入；选择不在预览里也不能写入；全部选定后写入官方表并按选择改手填值', async () => {
  await serve(
    { '/pricing': { status: 200, body: JSON.stringify({ models: CONFLICT_AFTER }) } },
    async (baseUrl) => {
      await withTable('conflict-apply', conflictSetup(baseUrl), async (env) => {
        const preview = await refreshOk(env, 'anthropic');
        const tableBefore = env.readTable();
        const customBefore = env.readCustom();

        const none = await env.apply('anthropic', preview.previewId, []);
        assert.equal(none.status, 400, JSON.stringify(none.json));
        assert.equal(none.json.error, '还有 3 处手填值与远端不同，没有选择保留手填还是采用远端');

        const partial = await env.apply('anthropic', preview.previewId, [
          { model: 'claude-sonnet-4-5', cell: { field: 'input' }, choice: 'remote' },
          { model: 'claude-haiku-4-5', cell: { field: 'maxOutputTokens' }, choice: 'keep' },
        ]);
        assert.equal(partial.status, 400, JSON.stringify(partial.json));
        assert.equal(partial.json.error, '还有 1 处手填值与远端不同，没有选择保留手填还是采用远端');

        const choices: ModelPriceChoice[] = [
          { model: 'claude-sonnet-4-5', cell: { field: 'input' }, choice: 'remote' },
          { model: 'claude-haiku-4-5', cell: { field: 'maxOutputTokens' }, choice: 'keep' },
          { model: 'claude-opus-4-1', cell: { field: 'cacheWrite5m' }, choice: 'remote' },
        ];
        const stray = await env.apply('anthropic', preview.previewId, [
          ...choices,
          { model: 'claude-fable-5-2', cell: { field: 'input' }, choice: 'remote' },
        ]);
        assert.equal(stray.status, 400, JSON.stringify(stray.json));
        assert.equal(stray.json.error, '选择与预览不一致，请重新刷新');

        assert.deepEqual(env.readTable(), tableBefore, '写入失败后官方模型表被改动');
        assert.deepEqual(env.readCustom(), customBefore, '写入失败后手填值文件被改动');

        const applied = await env.apply('anthropic', preview.previewId, choices);
        assert.equal(applied.status, 200, JSON.stringify(applied.json));
        assert.ok(applied.json.vendor, '写入成功没有返回厂商');
        const custom = applied.json.custom as ModelPriceCustomTable;
        assert.equal(custom.revision, customBefore.revision + 1, '按选择改手填值应写盘一次');
        // 采用远端：手填值被清掉；保留手填：手填值留着；没冲突的格子不动。
        assert.equal(custom.models['claude-sonnet-4-5']?.input, undefined, '采用远端后手填的输入价还在');
        assert.equal(custom.models['claude-sonnet-4-5']?.output, 45, '没冲突的手填值被动了');
        assert.equal(custom.models['claude-haiku-4-5']?.maxOutputTokens, 16_000, '保留手填的值丢了');
        assert.equal(custom.models['claude-haiku-4-5']?.cacheRead, 0.2);
        assert.equal(custom.models['claude-opus-4-1']?.cacheWrite5m, undefined, '采用远端后手填的缓存写 5m 还在');
        assert.equal(custom.models['claude-fable-5-2']?.cacheWrite1h, 10);
        assert.deepEqual(env.readCustom(), custom, '返回的手填值表与文件不一致');

        const saved = await env.get();
        assert.equal(modelOf(saved, 'anthropic', 'claude-sonnet-4-5')?.input, 4, '官方新值没有写入');
        assert.equal(modelOf(saved, 'anthropic', 'claude-haiku-4-5')?.maxOutputTokens, 50_000);
        assert.equal(modelOf(saved, 'anthropic', 'claude-opus-4-1')?.cacheWrite5m, 1.5);
        assert.equal(modelOf(saved, 'anthropic', 'claude-fable-5-2')?.contextWindow, 250_000);

        // 生效值：保留手填的仍是手填值，采用远端的回到远端；写入后能力缓存已清空。
        const profile = await env.createProfile({ models: ['claude-sonnet-4-5', 'claude-haiku-4-5', 'claude-fable-5-2'] });
        const haiku = await env.capabilities(profile.id, 'claude-haiku-4-5');
        assert.equal(haiku.maxOutputTokens, 16_000, '保留手填后生效值不是手填值');
        assert.equal(haiku.maxOutputTokensSource, 'custom');
        const fable = await env.capabilities(profile.id, 'claude-fable-5-2');
        assert.equal(fable.contextWindow, 250_000, '写入后能力接口还在用旧的官方值');
        assert.equal(fable.contextWindowSource, 'official');
        const priceMap = await env.prices(profile.id);
        assert.equal(priceMap['claude-sonnet-4-5']?.input, 4, '采用远端后输入价不是远端值');
        assert.equal(priceMap['claude-sonnet-4-5']?.output, 45, '保留的手填输出价没有生效');

        // 写入成功后这份预览作废。
        const again = await env.apply('anthropic', preview.previewId, choices);
        assert.equal(again.status, 409, JSON.stringify(again.json));
        assert.equal(again.json.error, '预览已过期，请重新刷新');
      });
    },
  );
});

test('[MODEL-41] LiteLLM 来源的冲突：官方没有这一格时取这次拉到的 LiteLLM 副本，remoteSource 为 litellm', async () => {
  const before: LitellmTable = {
    url: 'https://example.test/litellm.json',
    fetchedAt: '2026-12-01T00:00:00.000Z',
    entries: [
      { key: 'anthropic/claude-sonnet-4-5', provider: 'anthropic', input: 3, output: 15, maxOutputTokens: 64_000 },
    ],
  };
  const raw = {
    'anthropic/claude-sonnet-4-5': {
      mode: 'chat',
      litellm_provider: 'anthropic',
      input_cost_per_token: 3e-6,
      output_cost_per_token: 15e-6,
      cache_read_input_token_cost: 0.3e-6,
      max_input_tokens: 200_000,
      max_output_tokens: 128_000,
    },
  };
  await serve(
    {
      '/pricing': {
        status: 200,
        body: JSON.stringify({ models: [{ model: 'claude-sonnet-4-5', input: 3, output: 15, contextWindow: 200_000 }] }),
      },
    },
    async (baseUrl) => {
      await withTable(
        'conflict-litellm',
        (home) =>
          writeFixture(home, {
            vendors: [
              vendor({
                rules: [jsonRule(`${baseUrl}/pricing`)],
                models: [{ model: 'claude-sonnet-4-5', input: 3, output: 15, contextWindow: 200_000 }],
              }),
            ],
            custom: { 'claude-sonnet-4-5': { maxOutputTokens: 32_000, cacheRead: 0.5, contextWindow: 400_000 } },
            litellm: before,
          }),
        async (env) => {
          await withLiteLLMStub(
            () => ({ status: 200, body: JSON.stringify(raw) }),
            async (seen) => {
              const preview = await refreshOk(env, 'anthropic');
              assert.ok(seen.length >= 1, 'LiteLLM 抓取没有经过全局 fetch：测试可能访问了公网');
              assert.equal(preview.litellm?.error, undefined, `拉取 LiteLLM 不该失败：${preview.litellm?.error}`);
              assert.deepEqual(
                sortedConflicts(preview.conflicts),
                [
                  {
                    model: 'claude-sonnet-4-5',
                    cell: { field: 'cacheRead' },
                    manual: 0.5,
                    remote: 0.3,
                    remoteSource: 'litellm',
                  },
                  {
                    model: 'claude-sonnet-4-5',
                    cell: { field: 'maxOutputTokens' },
                    manual: 32_000,
                    remote: 128_000,
                    remoteSource: 'litellm',
                  },
                ],
                `LiteLLM 来源的冲突不对：${JSON.stringify(preview.conflicts)}`,
              );

              const applied = await env.apply('anthropic', preview.previewId, [
                { model: 'claude-sonnet-4-5', cell: { field: 'cacheRead' }, choice: 'remote' },
                { model: 'claude-sonnet-4-5', cell: { field: 'maxOutputTokens' }, choice: 'remote' },
              ]);
              assert.equal(applied.status, 200, JSON.stringify(applied.json));
              const custom = applied.json.custom as ModelPriceCustomTable;
              assert.equal(custom.models['claude-sonnet-4-5']?.maxOutputTokens, undefined);
              assert.equal(custom.models['claude-sonnet-4-5']?.cacheRead, undefined);
              assert.equal(custom.models['claude-sonnet-4-5']?.contextWindow, 400_000, '官方有值、没变的格子不应被动');

              const profile = await env.createProfile({ models: ['claude-sonnet-4-5'] });
              const info = await env.capabilities(profile.id, 'claude-sonnet-4-5');
              assert.equal(info.maxOutputTokens, 128_000, '采用远端后最大输出不是 LiteLLM 这次拉到的值');
              assert.equal(info.maxOutputTokensSource, 'litellm');
            },
          );
        },
      );
    },
  );
});

const effortsRule = (url: string, models: string[], withDefault: boolean): ModelPriceRule => ({
  type: 'efforts',
  url,
  items: [
    {
      protocol: 'anthropic',
      models,
      field: 'output_config\\.effort',
      levels: 'output_config\\.effort accepts \\(([^)]+)\\)',
      ...(withDefault ? { default: 'default anthropic \\((\\w+)\\)' } : {}),
    },
  ],
});

test('[MODEL-41] 手填默认档的冲突：官方这次给出了默认档且与手填不同 → 冲突；预设与新增档位不参与冲突', async () => {
  const page = 'Anthropic: output_config.effort accepts (low, medium, high); default anthropic (low).\n';
  for (const choice of ['keep', 'remote'] as const) {
    await serve(
      {
        '/pricing': {
          status: 200,
          body: JSON.stringify({
            models: [
              { model: 'claude-sonnet-4-5', input: 3, output: 15 },
              { model: 'claude-haiku-4-5', input: 1, output: 5 },
            ],
          }),
        },
        '/efforts': { status: 200, body: page },
      },
      async (baseUrl) => {
        await withTable(
          `conflict-default-${choice}`,
          (home) =>
            writeFixture(home, {
              vendors: [
                vendor({
                  rules: [jsonRule(`${baseUrl}/pricing`), effortsRule(`${baseUrl}/efforts`, ['claude-sonnet-4-5', 'claude-haiku-4-5'], true)],
                  models: [
                    {
                      model: 'claude-sonnet-4-5',
                      input: 3,
                      output: 15,
                      efforts: { anthropic: { levels: ['low', 'medium', 'high'], defaultEffort: 'medium' } },
                    },
                    { model: 'claude-haiku-4-5', input: 1, output: 5 },
                  ],
                }),
              ],
              custom: {
                'claude-sonnet-4-5': { efforts: { anthropic: { defaultEffort: 'high' } } },
                'claude-haiku-4-5': { efforts: { anthropic: { presetId: 'anthropic', addedLevels: ['none'] } } },
              },
            }),
          async (env) => {
            const preview = await refreshOk(env, 'anthropic');
            assert.deepEqual(
              preview.conflicts,
              [
                {
                  model: 'claude-sonnet-4-5',
                  cell: { effort: 'anthropic', defaultEffort: true },
                  manual: 'high',
                  remote: 'low',
                  remoteSource: 'official',
                },
              ],
              `默认档冲突不对：${JSON.stringify(preview.conflicts)}`,
            );

            const applied = await env.apply('anthropic', preview.previewId, [
              { model: 'claude-sonnet-4-5', cell: { effort: 'anthropic', defaultEffort: true }, choice },
            ]);
            assert.equal(applied.status, 200, JSON.stringify(applied.json));
            const custom = applied.json.custom as ModelPriceCustomTable;
            // 预设与新增档位不参与冲突：原样留着。
            assert.deepEqual(
              custom.models['claude-haiku-4-5']?.efforts?.anthropic,
              { presetId: 'anthropic', addedLevels: ['none'] },
              '预设或新增档位被冲突处理改动了',
            );

            const profile = await env.createProfile({ models: ['claude-sonnet-4-5', 'claude-haiku-4-5'] });
            const sonnet = await env.capabilities(profile.id, 'claude-sonnet-4-5');
            if (choice === 'keep') {
              assert.equal(custom.models['claude-sonnet-4-5']?.efforts?.anthropic?.defaultEffort, 'high', '保留手填后手填默认档丢了');
              assert.equal(sonnet.defaultEffort, 'high', '保留手填后默认档不是手填的');
            } else {
              assert.equal(custom.models['claude-sonnet-4-5']?.efforts?.anthropic?.defaultEffort, undefined, '采用远端后手填默认档还在');
              assert.equal(sonnet.defaultEffort, 'low', '采用远端后默认档不是官方这次的');
            }
            const haiku = await env.capabilities(profile.id, 'claude-haiku-4-5');
            assert.ok(haiku.efforts?.includes('none'), `新增档位没有进档位列表：${JSON.stringify(haiku.efforts)}`);
            assert.equal(haiku.defaultEffort, 'low', '没有手填默认档时用官方默认档');
          },
        );
      },
    );
  }
});

test('[MODEL-41] 刷新后手填默认档不在可选档位里 → 冲突：保留则转为新增档位、仍是默认档；采用远端则清掉手填默认档', async () => {
  const page = 'Anthropic: output_config.effort accepts (low, medium, high).\n';
  for (const choice of ['keep', 'remote'] as const) {
    await serve(
      {
        '/pricing': { status: 200, body: JSON.stringify({ models: [{ model: 'claude-sonnet-4-5', input: 3, output: 15 }] }) },
        '/efforts': { status: 200, body: page },
      },
      async (baseUrl) => {
        await withTable(
          `conflict-level-${choice}`,
          (home) =>
            writeFixture(home, {
              vendors: [
                vendor({
                  rules: [jsonRule(`${baseUrl}/pricing`), effortsRule(`${baseUrl}/efforts`, ['claude-sonnet-4-5'], false)],
                  models: [
                    {
                      model: 'claude-sonnet-4-5',
                      input: 3,
                      output: 15,
                      efforts: { anthropic: { levels: ['low', 'medium', 'high', 'max'], defaultEffort: 'medium' } },
                    },
                  ],
                }),
              ],
              custom: { 'claude-sonnet-4-5': { efforts: { anthropic: { defaultEffort: 'max' } } } },
            }),
          async (env) => {
            const preview = await refreshOk(env, 'anthropic');
            assert.equal(preview.conflicts.length, 1, `冲突数量不对：${JSON.stringify(preview.conflicts)}`);
            const conflict = preview.conflicts[0]!;
            assert.equal(conflict.model, 'claude-sonnet-4-5');
            assert.deepEqual(conflict.cell, { effort: 'anthropic', defaultEffort: true });
            assert.equal(conflict.manual, 'max');
            assert.equal(conflict.remote, undefined, '远端没有默认档时不应有 remote');
            assert.equal(conflict.remoteSource, 'official');

            const applied = await env.apply('anthropic', preview.previewId, [
              { model: 'claude-sonnet-4-5', cell: { effort: 'anthropic', defaultEffort: true }, choice },
            ]);
            assert.equal(applied.status, 200, JSON.stringify(applied.json));
            const custom = applied.json.custom as ModelPriceCustomTable;
            const efforts = custom.models['claude-sonnet-4-5']?.efforts?.anthropic;
            const profile = await env.createProfile({ models: ['claude-sonnet-4-5'] });
            const info = await env.capabilities(profile.id, 'claude-sonnet-4-5');
            if (choice === 'keep') {
              assert.equal(efforts?.defaultEffort, 'max', '保留后手填默认档丢了');
              assert.deepEqual(efforts?.addedLevels, ['max'], '保留后没有把它转成新增档位');
              assert.deepEqual(info.efforts, ['low', 'medium', 'high', 'max'], '新增档位没有并进档位列表');
              assert.equal(info.defaultEffort, 'max', '新增档位没有继续作为默认档');
            } else {
              assert.equal(efforts?.defaultEffort, undefined, '采用远端后手填默认档还在');
              assert.ok(!efforts?.addedLevels?.includes('max'), '采用远端后不应把它转成新增档位');
              assert.deepEqual(info.efforts, ['low', 'medium', 'high']);
              assert.equal(Object.hasOwn(info, 'defaultEffort'), false, '官方没有默认档、手填也清了时不应有默认档');
            }
          },
        );
      },
    );
  }
});

test('[MODEL-41] 预览过期：找不到 previewId、不属于该厂商、同一厂商又刷新了一次、预览之后手填值被改过 → 409', async () => {
  await serve(
    {
      '/pricing': {
        status: 200,
        body: JSON.stringify({
          models: [
            { model: 'claude-sonnet-4-5', input: 4, output: 15 },
            { model: 'claude-haiku-4-5', input: 1, output: 5 },
          ],
        }),
      },
      '/deepseek': { status: 200, body: JSON.stringify({ models: [{ model: 'deepseek-v4-pro', input: 1, output: 2 }] }) },
    },
    async (baseUrl) => {
      await withTable(
        'conflict-stale',
        (home) =>
          writeFixture(home, {
            vendors: [
              vendor({
                rules: [jsonRule(`${baseUrl}/pricing`)],
                models: [
                  { model: 'claude-sonnet-4-5', input: 3, output: 15 },
                  { model: 'claude-haiku-4-5', input: 1, output: 5 },
                ],
              }),
              vendor({ id: 'deepseek', label: 'DeepSeek', rules: [jsonRule(`${baseUrl}/deepseek`)], models: [] }),
            ],
            custom: { 'claude-sonnet-4-5': { input: 9 } },
          }),
        async (env) => {
          const choice: ModelPriceChoice[] = [
            { model: 'claude-sonnet-4-5', cell: { field: 'input' }, choice: 'remote' },
          ];
          const stale = '预览已过期，请重新刷新';
          const expectStale = (label: string, result: { status: number; json: any }) => {
            assert.equal(result.status, 409, `${label}: ${JSON.stringify(result.json)}`);
            assert.equal(result.json.error, stale, `${label}: 错误文字不对`);
          };

          expectStale('没预览过', await env.apply('anthropic', 'never-previewed', choice));

          const first = await refreshOk(env, 'anthropic');
          assert.deepEqual(first.conflicts, [
            { model: 'claude-sonnet-4-5', cell: { field: 'input' }, manual: 9, remote: 4, remoteSource: 'official' },
          ]);
          const other = await refreshOk(env, 'deepseek');
          expectStale('预览属于另一个厂商', await env.apply('anthropic', other.previewId, []));

          const second = await refreshOk(env, 'anthropic');
          assert.notEqual(second.previewId, first.previewId, '再次刷新应给出新的 previewId');
          expectStale('同一厂商又刷新了一次', await env.apply('anthropic', first.previewId, choice));

          const third = await refreshOk(env, 'anthropic');
          const written = await env.cell(numericCell('claude-haiku-4-5', 'output', 7));
          assert.equal(written.status, 200, JSON.stringify(written.json));
          expectStale('预览之后手填值被改过', await env.apply('anthropic', third.previewId, choice));
          assert.equal(modelOf(await env.get(), 'anthropic', 'claude-sonnet-4-5')?.input, 3, '过期的预览不应写入');

          const fourth = await refreshOk(env, 'anthropic');
          const applied = await env.apply('anthropic', fourth.previewId, choice);
          assert.equal(applied.status, 200, JSON.stringify(applied.json));
          assert.equal(modelOf(await env.get(), 'anthropic', 'claude-sonnet-4-5')?.input, 4);
        },
      );
    },
  );
});

test('[MODEL-41] 档位格按档位 id 对应：同一 id 的远端值变了才列；新数据里没有这个 id → 不提，手填值留在文件里但不生效', async () => {
  const before: ModelPriceEntry[] = [
    {
      model: 'claude-haiku-4-5',
      tiers: [promptTier(0, 200_000, { input: 1, output: 5 }), promptTier(200_000, undefined, { input: 2, output: 10 })],
      maxOutputTokens: 64_000,
      contextWindow: 200_000,
    },
    {
      model: 'claude-opus-4-5',
      tiers: [promptTier(0, 512_000, { input: 5, output: 25 }), promptTier(512_000, undefined, { input: 10, output: 50 })],
      maxOutputTokens: 32_000,
      contextWindow: 1_000_000,
    },
  ];
  const after: ModelPriceEntry[] = [
    {
      model: 'claude-haiku-4-5',
      tiers: [promptTier(0, 100_000, { input: 1, output: 5 }), promptTier(100_000, undefined, { input: 2, output: 10 })],
      maxOutputTokens: 64_000,
      contextWindow: 200_000,
    },
    {
      model: 'claude-opus-4-5',
      tiers: [promptTier(0, 512_000, { input: 5, output: 25 }), promptTier(512_000, undefined, { input: 12, output: 50 })],
      maxOutputTokens: 32_000,
      contextWindow: 1_000_000,
    },
  ];
  await serve(
    { '/pricing': { status: 200, body: JSON.stringify({ models: after }) } },
    async (baseUrl) => {
      await withTable(
        'conflict-tier',
        (home) =>
          writeFixture(home, {
            vendors: [vendor({ rules: [jsonRule(`${baseUrl}/pricing`)], models: before })],
            custom: {
              'claude-haiku-4-5': { tiers: { 'prompt:0': { output: 6 }, 'prompt:200000': { input: 2.5 } } },
              'claude-opus-4-5': { tiers: { 'prompt:512000': { input: 11 } } },
            },
          }),
        async (env) => {
          const preview = await refreshOk(env, 'anthropic');
          assert.deepEqual(
            preview.conflicts,
            [
              {
                model: 'claude-opus-4-5',
                cell: { field: 'input', tier: 'prompt:512000' },
                manual: 11,
                remote: 12,
                remoteSource: 'official',
              },
            ],
            `档位格的冲突不对：${JSON.stringify(preview.conflicts)}`,
          );

          const applied = await env.apply('anthropic', preview.previewId, [
            { model: 'claude-opus-4-5', cell: { field: 'input', tier: 'prompt:512000' }, choice: 'remote' },
          ]);
          assert.equal(applied.status, 200, JSON.stringify(applied.json));
          const custom = applied.json.custom as ModelPriceCustomTable;
          assert.equal(custom.models['claude-opus-4-5']?.tiers?.['prompt:512000']?.input, undefined, '采用远端后档位格的手填值还在');
          assert.equal(custom.models['claude-haiku-4-5']?.tiers?.['prompt:200000']?.input, 2.5, '新数据里没有的档位格的手填值不应被清掉');
          assert.equal(custom.models['claude-haiku-4-5']?.tiers?.['prompt:0']?.output, 6);

          const haiku = priceFor('claude-haiku-4-5');
          assert.deepEqual(
            haiku?.price.tiers?.map((tier) => [tier.id, tier.rates.input, tier.rates.output]),
            [
              ['prompt:0', 1, 6],
              ['prompt:100000', 2, 10],
            ],
            `旧档位格的手填值不应再生效：${JSON.stringify(haiku?.price.tiers)}`,
          );
          const opus = priceFor('claude-opus-4-5');
          assert.deepEqual(
            opus?.price.tiers?.map((tier) => [tier.id, tier.rates.input, tier.rates.output]),
            [
              ['prompt:0', 5, 25],
              ['prompt:512000', 12, 50],
            ],
          );
        },
      );
    },
  );
});

// ---------- MODEL-43：厂商只收自己的模型 ----------

test('[MODEL-43] 厂商只收自己的模型：页面上的第三方型号进 skipped；厂商 id 没有登记 → 刷新失败', async () => {
  await serve(
    {
      '/minimax': {
        status: 200,
        body: JSON.stringify({
          models: [
            { model: 'minimax-m3', input: 1, output: 2 },
            { model: 'deepseek-flash', input: 3, output: 4 },
          ],
        }),
      },
      '/test-vendor': { status: 200, body: JSON.stringify({ models: [{ model: 'minimax-m3', input: 1, output: 2 }] }) },
    },
    async (baseUrl) => {
      await withTable(
        'own-models',
        (home) =>
          writeFixture(home, [
            vendor({ id: 'minimax', label: 'MiniMax', rules: [jsonRule(`${baseUrl}/minimax`)], models: [] }),
            vendor({ id: 'test-vendor', label: 'test-vendor', rules: [jsonRule(`${baseUrl}/test-vendor`)], models: [] }),
          ]),
        async (env) => {
          const preview = await refreshOk(env, 'minimax');
          assert.deepEqual(
            preview.models.map((item) => item.model),
            ['minimax-m3'],
            `预览里收了不是 MiniMax 的型号：${JSON.stringify(preview.models)}`,
          );
          const skipped: ModelPriceSkippedRow[] = preview.skipped ?? [];
          const row = skipped.find((item) => (item.text ?? '').includes('deepseek-flash'));
          assert.ok(row, `skipped 里没有 deepseek-flash：${JSON.stringify(skipped)}`);
          assert.equal(row.rule, 1, 'skipped 没有写规则序号');
          assert.match(row.reason, /不是「(MiniMax|minimax)」的模型/, `skipped 的原因不对：${row.reason}`);
          assert.match(row.reason, /第三方模型不收/, `skipped 的原因没有写明第三方模型不收：${row.reason}`);

          const applied = await env.apply('minimax', preview.previewId, []);
          assert.equal(applied.status, 200, JSON.stringify(applied.json));
          const saved = await env.get();
          assert.ok(modelOf(saved, 'minimax', 'minimax-m3'), '自己的型号没有写入');
          assert.equal(modelOf(saved, 'minimax', 'deepseek-flash'), undefined, '第三方型号写进了官方模型表');

          const unregistered = await env.refresh('test-vendor');
          assert.equal(unregistered.status, 400, JSON.stringify(unregistered.json));
          assert.ok(
            String(unregistered.json.error).includes('厂商「test-vendor」没有登记自有型号名规则'),
            `错误没有写明厂商没有登记自有型号名规则：${unregistered.json.error}`,
          );
        },
      );
    },
  );
});

// ---------- MODEL-44：分段价按页面列出的每一档收录 ----------

test('[MODEL-44] html-table 型号格带档位标记：三档都收，id 为 prompt:<from>、首尾相接、最后一档没有上限', async () => {
  const html = `<!doctype html><html><body>
    <table id="prices">
      <tr><th>Model</th><th>Input</th><th>Output</th><th>Cache read</th></tr>
      <tr><td>claude-sonnet-4-5</td><td>$3 / MTok</td><td>$15 / MTok</td><td>$0.30 / MTok</td></tr>
      <tr><td>claude-sonnet-4-5 &gt; 200k input tokens</td><td>$6 / MTok</td><td>$30 / MTok</td><td>$0.60 / MTok</td></tr>
      <tr><td>claude-sonnet-4-5 &gt; 500k input tokens</td><td>$12 / MTok</td><td>$60 / MTok</td><td>$1.20 / MTok</td></tr>
    </table>
  </body></html>`;
  const expected = [
    { kind: 'prompt', id: 'prompt:0', from: 0, to: 200_000, input: 3, output: 15, cacheRead: 0.3 },
    { kind: 'prompt', id: 'prompt:200000', from: 200_000, to: 500_000, input: 6, output: 30, cacheRead: 0.6 },
    { kind: 'prompt', id: 'prompt:500000', from: 500_000, to: undefined, input: 12, output: 60, cacheRead: 1.2 },
  ];
  await serve({ '/prices': { status: 200, body: html } }, async (baseUrl) => {
    await withTable(
      'tiers-html',
      (home) =>
        writeFixture(home, [
          vendor({
            rules: [
              {
                type: 'html-table',
                url: `${baseUrl}/prices`,
                table: '#prices',
                columns: { model: 0, input: 1, output: 2, cacheRead: 3 },
              },
            ],
          }),
        ]),
      async (env) => {
        const preview = await refreshOk(env, 'anthropic');
        const entry = preview.models.find((item) => item.model === 'claude-sonnet-4-5');
        assert.ok(entry, `预览里没有这个型号：${JSON.stringify(preview.models)}`);
        assert.deepEqual(tierView(entry), expected, `三档没有都收：${JSON.stringify(entry.tiers)}`);
        assert.equal(entry.input, undefined, '有档位时不应再留无分档输入价');
        assert.equal(entry.output, undefined, '有档位时不应再留无分档输出价');
        assert.equal(
          (preview.skipped ?? []).some((row) => /第 3 档/.test(row.reason)),
          false,
          `第 3 档仍被当成取不出的行：${JSON.stringify(preview.skipped)}`,
        );

        const applied = await env.apply('anthropic', preview.previewId, []);
        assert.equal(applied.status, 200, JSON.stringify(applied.json));
        const saved = modelOf(await env.get(), 'anthropic', 'claude-sonnet-4-5');
        assert.deepEqual(tierView(saved), expected, '确认写入后档位不完整');
      },
    );
  });
});

test('[MODEL-44] markdown-table 的 up to / over N tokens 行：三档都收', async () => {
  const markdown = `| Model | Input | Output |
| --- | --- | --- |
| Claude Haiku 4.5 (for prompts up to 200,000 tokens) | $1 | $5 |
| Claude Haiku 4.5 (for prompts over 200,000 tokens) | $2 | $10 |
| Claude Haiku 4.5 (for prompts over 500,000 tokens) | $4 | $20 |
`;
  const expected = [
    { kind: 'prompt', id: 'prompt:0', from: 0, to: 200_000, input: 1, output: 5, cacheRead: undefined },
    { kind: 'prompt', id: 'prompt:200000', from: 200_000, to: 500_000, input: 2, output: 10, cacheRead: undefined },
    { kind: 'prompt', id: 'prompt:500000', from: 500_000, to: undefined, input: 4, output: 20, cacheRead: undefined },
  ];
  await serve({ '/prices': { status: 200, body: markdown } }, async (baseUrl) => {
    await withTable(
      'tiers-markdown',
      (home) =>
        writeFixture(home, [
          vendor({
            rules: [
              {
                type: 'markdown-table',
                url: `${baseUrl}/prices`,
                header: 'Model',
                columns: { model: 0, input: 1, output: 2 },
              },
            ],
          }),
        ]),
      async (env) => {
        const preview = await refreshOk(env, 'anthropic');
        const entry = preview.models.find((item) => item.model === 'claude-haiku-4-5');
        assert.ok(entry, `预览里没有这个型号：${JSON.stringify(preview.models)}`);
        assert.deepEqual(tierView(entry), expected, `三档没有都收：${JSON.stringify(entry.tiers)}`);
        assert.deepEqual(preview.skipped ?? [], [], `档位行进了 skipped：${JSON.stringify(preview.skipped)}`);
      },
    );
  });
});

test('[MODEL-44] 逐个型号页的分档区块（Input<=200k / 200k<Input<=500k / Input>500k）：三档都收，上下文长度与最大输出照常', async () => {
  const page = `# Gemini 2.5 Pro

上下文长度: 1,048,576 tokens
最大输出长度: 65,536 tokens

### Input<=200k

| Input price | $1.25 / 1M tokens |
| Output price | $10 / 1M tokens |

### 200k<Input<=500k

| Input price | $2.50 / 1M tokens |
| Output price | $15 / 1M tokens |

### Input>500k

| Input price | $5 / 1M tokens |
| Output price | $20 / 1M tokens |
`;
  const expected = [
    { kind: 'prompt', id: 'prompt:0', from: 0, to: 200_000, input: 1.25, output: 10, cacheRead: undefined },
    { kind: 'prompt', id: 'prompt:200000', from: 200_000, to: 500_000, input: 2.5, output: 15, cacheRead: undefined },
    { kind: 'prompt', id: 'prompt:500000', from: 500_000, to: undefined, input: 5, output: 20, cacheRead: undefined },
  ];
  await serve(
    {
      '/gemini/llms.txt': { status: 200, body: '# Gemini 模型索引\n\n- [Gemini 2.5 Pro](/gemini/gemini-2.5-pro.md): 旗舰\n' },
      '/gemini/gemini-2.5-pro.md': { status: 200, body: page },
    },
    async (baseUrl) => {
      await withTable(
        'tiers-pages',
        (home) =>
          writeFixture(home, [
            vendor({
              id: 'gemini',
              label: 'Google',
              rules: [
                {
                  type: 'pages',
                  url: `${baseUrl}/gemini/llms.txt`,
                  link: '([a-z0-9.-]+)\\.md',
                  model: 'link',
                  fields: {
                    input: 'Input price',
                    output: 'Output price',
                    contextWindow: '上下文长度',
                    maxOutputTokens: '最大输出长度',
                  },
                },
              ],
            }),
          ]),
        async (env) => {
          const preview = await refreshOk(env, 'gemini');
          const entry = preview.models.find((item) => item.model === 'gemini-2.5-pro');
          assert.ok(entry, `预览里没有这个型号：${JSON.stringify(preview.models)}`);
          assert.deepEqual(tierView(entry), expected, `三档没有都收：${JSON.stringify(entry.tiers)}`);
          assert.equal(entry.contextWindow, 1_048_576, '上下文长度没有照常取到');
          assert.equal(entry.maxOutputTokens, 65_536, '最大输出没有照常取到');
          assert.equal(
            (preview.skipped ?? []).some((row) => /第 3 档/.test(row.reason)),
            false,
            `第 3 档仍被当成取不出的行：${JSON.stringify(preview.skipped)}`,
          );
        },
      );
    },
  );
});

test('[MODEL-44] json 规则的 tiers：按档位原样收录，写入后表里带着这三档', async () => {
  const tiers = [
    promptTier(0, 512_000, { input: 3, output: 15, cacheRead: 0.3 }),
    promptTier(512_000, undefined, { input: 6, output: 30, cacheRead: 0.6 }),
  ];
  await serve(
    {
      '/pricing': {
        status: 200,
        body: JSON.stringify({ models: [{ model: 'claude-sonnet-4-5', tiers, maxOutputTokens: 64_000, contextWindow: 1_000_000 }] }),
      },
    },
    async (baseUrl) => {
      await withTable(
        'tiers-json',
        (home) =>
          writeFixture(home, [
            vendor({ rules: [jsonRule(`${baseUrl}/pricing`)], models: [{ model: 'claude-sonnet-4-5', input: 1, output: 2 }] }),
          ]),
        async (env) => {
          const preview = await refreshOk(env, 'anthropic');
          const entry = preview.models.find((item) => item.model === 'claude-sonnet-4-5');
          assert.deepEqual(tierView(entry), tierView({ model: 'claude-sonnet-4-5', tiers }), `档位没有原样收录：${JSON.stringify(entry)}`);
          assert.equal(entry?.input, undefined, '有档位时不应再留无分档输入价');
          assert.equal(entry?.maxOutputTokens, 64_000);
          assert.equal(entry?.contextWindow, 1_000_000);

          const applied = await env.apply('anthropic', preview.previewId, []);
          assert.equal(applied.status, 200, JSON.stringify(applied.json));
          assert.deepEqual(tierView(modelOf(await env.get(), 'anthropic', 'claude-sonnet-4-5')), tierView({ model: 'claude-sonnet-4-5', tiers }));
        },
      );
    },
  );
});

test('[MODEL-44] 多条规则给同一个模型的档位互相矛盾：整次刷新失败，已有数据保留', async () => {
  const flat = `| Model | Input | Output |
| --- | --- | --- |
| Claude Sonnet 4.5 | $3 | $15 |
`;
  const tiered = `<!doctype html><html><body>
    <table id="prices">
      <tr><td>claude-sonnet-4-5</td><td>$3 / MTok</td><td>$15 / MTok</td></tr>
      <tr><td>claude-sonnet-4-5 &gt; 200k input tokens</td><td>$6 / MTok</td><td>$30 / MTok</td></tr>
    </table>
  </body></html>`;
  const other = `| Model | Input | Output |
| --- | --- | --- |
| Claude Sonnet 4.5 (for prompts up to 200,000 tokens) | $3 | $15 |
| Claude Sonnet 4.5 (for prompts over 200,000 tokens) | $9 | $45 |
`;
  const cases = [
    {
      label: 'flat-and-tiers',
      pages: { '/flat': { status: 200, body: flat }, '/tiers': { status: 200, body: tiered } },
      rules: (baseUrl: string): ModelPriceRule[] => [
        { type: 'markdown-table', url: `${baseUrl}/flat`, header: 'Model', columns: { model: 0, input: 1, output: 2 } },
        { type: 'html-table', url: `${baseUrl}/tiers`, table: '#prices', columns: { model: 0, input: 1, output: 2 } },
      ],
    },
    {
      label: 'same-tier-different-rates',
      pages: { '/tiers': { status: 200, body: tiered }, '/other': { status: 200, body: other } },
      rules: (baseUrl: string): ModelPriceRule[] => [
        { type: 'html-table', url: `${baseUrl}/tiers`, table: '#prices', columns: { model: 0, input: 1, output: 2 } },
        { type: 'markdown-table', url: `${baseUrl}/other`, header: 'Model', columns: { model: 0, input: 1, output: 2 } },
      ],
    },
  ];
  for (const item of cases) {
    await serve(item.pages, async (baseUrl) => {
      await withTable(
        `tiers-conflict-${item.label}`,
        (home) =>
          writeFixture(home, [
            vendor({
              rules: item.rules(baseUrl),
              models: [{ model: 'claude-sonnet-4-5', input: 1, output: 2, maxOutputTokens: 64_000 }],
            }),
          ]),
        async (env) => {
          const before = await env.get();
          const refreshed = await env.refresh('anthropic');
          assert.equal(refreshed.status, 400, `${item.label}: ${JSON.stringify(refreshed.json)}`);
          const error = String(refreshed.json.error ?? '');
          assert.ok(error.includes('claude-sonnet-4-5'), `${item.label}: 错误里没有模型名：${error}`);
          assert.match(error, /档位/, `${item.label}: 错误里没有写明是档位矛盾：${error}`);
          assert.deepEqual(
            (await env.get()).vendors.find((entry) => entry.id === 'anthropic')!.models,
            before.vendors.find((entry) => entry.id === 'anthropic')!.models,
            `${item.label}: 刷新失败后表被改动`,
          );
        },
      );
    });
  }
});

// ---------- MODEL-45：分段价的档位随表下发 ----------

test('[MODEL-45] 表里有分段价的型号带着完整的档位（提示长度档的区间、时间档的时区与时间窗）与上下文长度，界面据此分行', async () => {
  const promptTiers = [
    promptTier(0, 512_000, { input: 3, output: 15 }),
    promptTier(512_000, undefined, { input: 6, output: 30 }),
  ];
  const timeTiers = [PEAK_TIER, OFFPEAK_TIER];
  await withTable(
    'tiers-view',
    (home) =>
      writeFixture(home, {
        vendors: [
          vendor({
            models: [
              { model: 'claude-sonnet-4-5', tiers: promptTiers, maxOutputTokens: 64_000, contextWindow: 1_000_000 },
              { model: 'claude-haiku-4-5', tiers: timeTiers, maxOutputTokens: 64_000, contextWindow: 128_000 },
              { model: 'claude-opus-4-1', tiers: [promptTier(0, 200_000, { input: 5, output: 25 }), promptTier(200_000, undefined, { input: 10, output: 50 })] },
            ],
          }),
        ],
        // 没有官方上下文长度的型号：上限取手填的上下文长度；都没有时界面写 -。
        custom: { 'claude-opus-4-1': { contextWindow: 400_000 } },
      }),
    async (env) => {
      const table = await env.get();
      const sonnet = modelOf(table, 'anthropic', 'claude-sonnet-4-5');
      assert.deepEqual(
        tierView(sonnet),
        [
          { kind: 'prompt', id: 'prompt:0', from: 0, to: 512_000, input: 3, output: 15, cacheRead: undefined },
          { kind: 'prompt', id: 'prompt:512000', from: 512_000, to: undefined, input: 6, output: 30, cacheRead: undefined },
        ],
        `提示长度档的区间没有完整下发：${JSON.stringify(sonnet?.tiers)}`,
      );
      assert.equal(sonnet?.contextWindow, 1_000_000, '最后一档的上限要用的上下文长度没有下发');

      const haiku = modelOf(table, 'anthropic', 'claude-haiku-4-5');
      assert.deepEqual(
        tierView(haiku),
        [
          {
            kind: 'time',
            id: 'time:peak',
            label: '高峰',
            timezone: 'UTC',
            otherwise: undefined,
            windows: [
              { start: '01:00', end: '04:00' },
              { start: '06:00', end: '10:00' },
            ],
            weekdays: [1, 2, 3, 4, 5],
            input: 2,
            output: 8,
          },
          {
            kind: 'time',
            id: 'time:offpeak',
            label: '低谷',
            timezone: 'UTC',
            otherwise: true,
            windows: undefined,
            weekdays: undefined,
            input: 1,
            output: 4,
          },
        ],
        `时间档的时区、星期与时间窗没有完整下发：${JSON.stringify(haiku?.tiers)}`,
      );
      assert.equal(haiku?.contextWindow, 128_000);

      const opus = modelOf(table, 'anthropic', 'claude-opus-4-1');
      assert.equal(opus?.contextWindow, undefined, '官方没有上下文长度时条目里不应有');
      assert.equal(opus?.tiers?.at(-1)?.to, undefined, '最后一档不应有上限');
      assert.equal(table.custom.models['claude-opus-4-1']?.contextWindow, 400_000, '生效的上下文长度（手填）没有随表下发');
      for (const entry of [sonnet, haiku, opus]) {
        assert.equal(entry?.input, undefined, `${entry?.model} 有档位时不应再有无分档输入价`);
        assert.equal(entry?.output, undefined, `${entry?.model} 有档位时不应再有无分档输出价`);
      }
    },
  );
});
