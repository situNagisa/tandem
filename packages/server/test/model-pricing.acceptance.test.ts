// MODEL 价格验收测试（product/features/pricing.md：MODEL-1…MODEL-4、MODEL-7、MODEL-44）。
//
// 当前行为：
// - 单价有三个来源，逐字段按顺序取，先取到的生效：用户在「模型价格」页为这个模型手填的单价（手填值文件
//   model-prices-custom.json）；官方模型表（model-prices.json）；第三方汇总数据 LiteLLM（MODEL-34）。
//   有分段价时，档位结构按 官方 → LiteLLM 取，档内单价逐项按 手填 → 官方档 → LiteLLM 档 取（MODEL-44）。
// - 三处都查不到单价的模型不能发送；错误文案按模型在不在官方模型表里分两种（MODEL-2）。
// - 倍率只属于分组（缺省 1）：官方价、LiteLLM 价与手填单价都乘分组倍率（MODEL-3）。
// - 按 token 种类分别计价；提示长度档按本次提示 token（输入 + 缓存读 + 缓存写）落在 [from, to) 的那一档计，
//   时间段档按请求时间换算到定价时区后落在哪一档计，法定节假日按工作日（MODEL-4）。
// - 已记账的花费按记账时的单价保存，调价不改历史（MODEL-7）。
//
// 只通过公开入口断言：model/index.ts 的导出（priceFor / ratesFor / headlineRates / missingPriceMessage）、
// resolvePriceForModel / priceForModel / costOfUsage / UsageStore / effectiveProfile / sessionUsageBreakdown。
// 官方价、手填值与 LiteLLM 副本由测试自己写进临时 TANDEM_HOME，不依赖内置快照的内容。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type {
  LitellmEntry,
  ModelPriceCustomEntry,
  ModelPriceTier,
  ModelPriceVendor,
  PromptPriceTier,
  TimePriceTier,
  UnitPrice,
} from '@tandem/protocol';
import { MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import type { Host } from '../src/host.js';
import { effectiveProfile } from '../src/config.js';
import { sessionUsageBreakdown } from '../src/host/usage.js';
import type { SessionRecord, StoredProfile } from '../src/types.js';
import * as modelModule from '../src/model/index.js';
import { UsageStore, costOfUsage, priceForModel, resolvePriceForModel } from '../src/usage.js';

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

function need(name: string): (...args: any[]) => any {
  const value = (modelModule as unknown as Record<string, unknown>)[name];
  assert.equal(typeof value, 'function', `功能未实现：../src/model/index.js 没有导出 ${name}`);
  return value as (...args: any[]) => any;
}

const priceFor = (model: string): PriceHit | undefined => need('priceFor')(model) as PriceHit | undefined;
const ratesFor = (price: Price, promptTokens: number, at: number): UnitPrice | undefined =>
  need('ratesFor')(price, promptTokens, at) as UnitPrice | undefined;
const headlineRates = (price: Price): UnitPrice | undefined => need('headlineRates')(price) as UnitPrice | undefined;
const missingPriceMessage = (model: string, inTable: boolean): string =>
  need('missingPriceMessage')(model, inTable) as string;

/** 选档用的请求时刻：2026-12-14 12:00 UTC（周一）。 */
const AT = Date.UTC(2026, 11, 14, 12, 0, 0);
const utc = (day: string, time: string): number => Date.parse(`${day}T${time}:00Z`);

// ---------- 夹具 ----------

function tempDir(label: string): string {
  return mkdtempSync(path.join(os.tmpdir(), `tandem-price-${label}-`));
}

function vendor(overrides: Partial<ModelPriceVendor> = {}): ModelPriceVendor {
  return {
    id: 'anthropic',
    label: 'Anthropic',
    source: 'https://example.test/pricing',
    updatedAt: '2026-11-27',
    rules: [
      {
        type: 'html-table',
        url: 'https://example.test/pricing',
        table: 'table',
        columns: { model: 0, input: 1, output: 2, maxOutputTokens: 3 },
      },
    ],
    models: [],
    ...overrides,
  };
}

/** LiteLLM 本地副本里的一条：provider 默认取渠道前缀。 */
function litellm(key: string, fields: Partial<Omit<LitellmEntry, 'key' | 'provider'>> = {}): LitellmEntry {
  const slash = key.lastIndexOf('/');
  return { key, provider: slash >= 0 ? key.slice(0, slash) : 'anthropic', ...fields };
}

/** 手填值文件的格式版本（协议里的 MODEL_PRICE_CUSTOM_VERSION）。 */
const CUSTOM_FILE_VERSION = 1;

/** 只含占位条目的 LiteLLM 副本：避免内置快照给真实型号兜底。 */
const PLACEHOLDER_LITELLM = [litellm('anthropic/e2e-litellm-placeholder', { input: 1, output: 2 })];

type PriceData = {
  vendors: ModelPriceVendor[];
  /** 手填值；缺省没有任何手填。 */
  custom?: Record<string, ModelPriceCustomEntry>;
  /** LiteLLM 本地副本；缺省是占位副本。 */
  litellm?: LitellmEntry[];
};

/** 写一份自备的数据（官方模型表 + 手填值 + LiteLLM 副本）并载入；模型表是进程级状态，每个用例各自载入。 */
async function withPrices(label: string, data: PriceData, run: () => Promise<void> | void): Promise<void> {
  const home = tempDir(label);
  try {
    writeFileSync(
      path.join(home, 'model-prices.json'),
      JSON.stringify({ version: MODEL_PRICE_TABLE_VERSION, vendors: data.vendors }, null, 2),
    );
    writeFileSync(
      path.join(home, 'model-prices-custom.json'),
      JSON.stringify(
        { version: CUSTOM_FILE_VERSION, revision: 0, presetMigrated: true, models: data.custom ?? {} },
        null,
        2,
      ),
    );
    writeFileSync(
      path.join(home, 'model-prices-litellm.json'),
      JSON.stringify(
        {
          url: 'https://example.test/litellm.json',
          fetchedAt: '2026-12-14T00:00:00.000Z',
          entries: data.litellm ?? PLACEHOLDER_LITELLM,
        },
        null,
        2,
      ),
    );
    need('loadModelPrices')(home);
    await run();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

const profile = (overrides: Record<string, unknown> = {}): StoredProfile =>
  ({
    id: 'p-price',
    name: '价格验收账号',
    kind: 'anthropic',
    apiKey: 'test-key',
    models: ['claude-sonnet-4-5', 'claude-opus-4-5'],
    defaultModel: 'claude-sonnet-4-5',
    createdAt: 0,
    ...overrides,
  }) as unknown as StoredProfile;

const io = (resolved: ReturnType<typeof resolvePriceForModel>) =>
  resolved ? { input: resolved.price.input, output: resolved.price.output } : undefined;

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

function promptTierShape(tier: ModelPriceTier): Record<string, unknown> {
  const prompt = tier as PromptPriceTier;
  return { kind: prompt.kind, id: prompt.id, from: prompt.from, ...(prompt.to !== undefined ? { to: prompt.to } : {}) };
}

/** 提示长度档的结构（不含单价）。 */
function assertTierShape(actual: ModelPriceTier[] | undefined, expected: PromptPriceTier[], message: string): void {
  assert.ok(Array.isArray(actual), `${message}：没有 tiers`);
  assert.deepEqual(actual!.map(promptTierShape), expected.map(promptTierShape), `${message}：档位结构不对`);
}

// ---------- MODEL-1 ----------

test('[MODEL-1] 单价按顺序取：价格页手填 → 官方价格表 → LiteLLM（逐字段，先取到的生效）', async () => {
  const vendors = [
    vendor({
      models: [
        { model: 'claude-sonnet-4-5', input: 3, output: 15, cacheRead: 0.3, cacheWrite5m: 3.75, contextWindow: 200_000 },
      ],
    }),
  ];
  const litellmEntries = [
    litellm('anthropic/claude-sonnet-4-5', { input: 9, output: 18, cacheRead: 0.9, cacheWrite5m: 9 }),
    litellm('anthropic/claude-haiku-4-5', { input: 5, output: 10 }),
  ];

  await withPrices('order', { vendors, litellm: litellmEntries }, () => {
    // 来源一：官方价格表。
    const official = resolvePriceForModel(undefined, 'claude-sonnet-4-5');
    assert.equal(official?.source, 'builtin');
    assert.deepEqual(io(official), { input: 3, output: 15 });
    assert.equal(official?.price.cacheRead, 0.3);
    assert.equal(priceFor('claude-sonnet-4-5')?.source, 'official');
    assert.equal(priceFor('claude-sonnet-4-5')?.vendor, 'anthropic');

    // 来源二：LiteLLM（官方模型表里没有这个型号）。
    const fallback = resolvePriceForModel(undefined, 'claude-haiku-4-5');
    assert.equal(fallback?.source, 'litellm');
    assert.deepEqual(io(fallback), { input: 5, output: 10 });

    // 三处都没有：不估算、不借用相近型号。
    assert.equal(priceForModel(undefined, 'claude-opus-4-5'), undefined);
    assert.equal(priceForModel(undefined, 'future-model-x'), undefined);
  });

  // 来源三：手填。手填过的字段用手填的，其余字段仍按顺序取。
  await withPrices('order-manual', { vendors, litellm: litellmEntries, custom: { 'claude-sonnet-4-5': { input: 7 } } }, () => {
    const manual = resolvePriceForModel(undefined, 'claude-sonnet-4-5');
    assert.equal(manual?.source, 'custom');
    assert.deepEqual(io(manual), { input: 7, output: 15 }, '手填的输入单价优先，输出仍取官方');
    assert.equal(manual?.price.cacheRead, 0.3);
  });
  await withPrices(
    'order-manual-pair',
    { vendors, litellm: litellmEntries, custom: { 'claude-sonnet-4-5': { input: 7, output: 14 } } },
    () => {
      assert.deepEqual(io(resolvePriceForModel(undefined, 'claude-sonnet-4-5')), { input: 7, output: 14 });
    },
  );
});

// ---------- MODEL-2 ----------

test('[MODEL-2] 单价未知：表内与表外两种文案；界面拿到的是「未知」而不是 0 价', async () => {
  await withPrices(
    'unknown',
    { vendors: [vendor({ models: [{ model: 'claude-sonnet-4-5', input: 3, output: 15 }] })] },
    () => {
      const inTable = missingPriceMessage('claude-sonnet-4-5', true);
      assert.equal(
        inTable,
        '模型 claude-sonnet-4-5 的单价未知，无法发送请求。请到「模型价格」页为这个模型手填单价。',
      );
      const outOfTable = missingPriceMessage('claude-opus-4-5', false);
      assert.equal(
        outOfTable,
        '模型 claude-opus-4-5 的单价未知，无法发送请求。它不在官方模型表里，请到「模型价格」页刷新对应厂商的官方数据；官方页面上没有这个型号时无法使用（「模型价格」页没有这一行，手填不到）。',
      );
      // 两种文案不互相引用。
      assert.equal(inTable.includes('不在官方模型表里'), false, '表内文案引用了表外的情况');
      assert.equal(outOfTable.includes('手填单价'), false, '表外文案引用了表内的情况');

      // undefined 是「单价未知」的标记；不能返回 { input: 0, output: 0 } 让界面显示 $0。
      assert.equal(resolvePriceForModel(undefined, 'claude-opus-4-5'), undefined);
      assert.equal(priceForModel(undefined, 'claude-opus-4-5'), undefined);

      // 用量明细：该型号没有价格条目，但保留 token 与 profileId（界面据此显示「未知单价」并给去设置的入口）。
      const record = {
        id: 's-price-unknown',
        title: '未知单价',
        cwd: '/tmp',
        profileId: 'p-price',
        model: 'claude-opus-4-5',
        permissionMode: 'default',
        status: 'idle',
        delegation: 'less',
        todos: [],
        allowedTools: [],
        messages: [
          {
            id: 'a-unknown',
            role: 'assistant',
            content: [],
            createdAt: 1,
            model: 'claude-opus-4-5',
            usage: { inputTokens: 1_000_000, outputTokens: 1_000, costUsd: 0 },
          },
        ],
        usage: { inputTokens: 1_000_000, outputTokens: 1_000, costUsd: 0 },
        createdAt: 1,
        updatedAt: 1,
      } as unknown as SessionRecord;
      const host = { profileFor: (id: string) => (id === 'p-price' ? profile() : undefined) } as unknown as Host;
      const breakdown = sessionUsageBreakdown(host, record);
      assert.equal(breakdown.prices['claude-opus-4-5'], undefined);
      assert.equal(breakdown.profileId, 'p-price');
      assert.deepEqual(
        breakdown.rows.map((row) => [row.model, row.inputTokens, row.costUsd]),
        [['claude-opus-4-5', 1_000_000, 0]],
      );
    },
  );
});

// ---------- MODEL-3 ----------

test('[MODEL-3] 倍率只属于分组：官方价与手填单价都乘分组倍率，账号倍率不参与', async () => {
  await withPrices(
    'multiplier',
    {
      vendors: [
        vendor({
          models: [
            { model: 'claude-sonnet-4-5', input: 3, output: 15, cacheRead: 0.3 },
            { model: 'claude-haiku-4-5', input: 1, output: 2 },
          ],
        }),
      ],
      custom: { 'claude-haiku-4-5': { input: 7, output: 14 } },
    },
    () => {
      const accountMultiplierOnly = profile({
        multiplier: 0.5,
        groups: [
          {
            id: 'g-plain',
            name: '默认倍率分组',
            apiKey: 'test-key-group',
            models: ['claude-sonnet-4-5'],
            defaultModel: 'claude-sonnet-4-5',
          },
        ],
      });
      const plain = resolvePriceForModel(effectiveProfile(accountMultiplierOnly, 'g-plain'), 'claude-sonnet-4-5');
      assert.deepEqual(io(plain), { input: 3, output: 15 }, '账号级倍率不应参与计费');
      assert.equal(plain?.groupMultiplier, undefined, '分组未设倍率时应按 1');

      const halfGroup = profile({
        // 故意同时设置账号倍率：计费只认分组倍率。
        multiplier: 0.5,
        groups: [
          {
            id: 'g-half',
            name: '五折分组',
            apiKey: 'test-key-group',
            models: ['claude-sonnet-4-5', 'claude-haiku-4-5'],
            defaultModel: 'claude-sonnet-4-5',
            multiplier: 0.5,
          },
        ],
      });
      const half = resolvePriceForModel(effectiveProfile(halfGroup, 'g-half'), 'claude-sonnet-4-5');
      assert.deepEqual(io(half), { input: 1.5, output: 7.5 }, '计费应为官方价 × 分组倍率');
      assert.equal(half?.price.cacheRead, 0.15, '缓存价同样乘分组倍率');
      assert.equal(half?.base?.input, 3, '保留未乘倍率的单价供界面展示');
      assert.equal(half?.groupMultiplier, 0.5);

      // 手填单价同样乘分组倍率。
      const manual = resolvePriceForModel(effectiveProfile(halfGroup, 'g-half'), 'claude-haiku-4-5');
      assert.equal(manual?.source, 'custom');
      assert.deepEqual(io(manual), { input: 3.5, output: 7 }, '手填单价应乘分组倍率');
      assert.equal(manual?.base?.input, 7, '未乘倍率的手填单价');
      assert.equal(manual?.groupMultiplier, 0.5);
    },
  );
});

// ---------- MODEL-4：按 token 种类计价与提示长度档 ----------

test('[MODEL-4] 输入、输出、缓存写、缓存读分别计价；提示长度档按提示 token（输入 + 缓存读 + 缓存写）落在 [from, to) 的那一档计', async () => {
  const tiers: PromptPriceTier[] = [
    { kind: 'prompt', id: 'prompt:0', from: 0, to: 100_000, rates: { input: 0.1, output: 0.5, cacheRead: 0.05 } },
    { kind: 'prompt', id: 'prompt:100000', from: 100_000, rates: { input: 0.5, output: 2.5, cacheRead: 0.05 } },
  ];
  await withPrices(
    'token-kinds',
    {
      vendors: [
        vendor({
          models: [
            {
              model: 'claude-opus-4-5',
              input: 4,
              output: 20,
              cacheRead: 0.2,
              cacheWrite5m: 5,
              cacheWrite1h: 8,
              maxOutputTokens: 128_000,
              contextWindow: 200_000,
            },
            // 有分段价的型号没有无分档单价：提示 token 超过 100K 后整条按高价档。
            { model: 'claude-haiku-4-5', tiers, contextWindow: 200_000 },
          ],
        }),
      ],
    },
    () => {
      const opus = priceForModel(undefined, 'claude-opus-4-5')!;
      const cost = (usage: Record<string, number>) =>
        costOfUsage(opus, { inputTokens: 0, outputTokens: 0, ...usage }, AT);
      assert.equal(cost({ inputTokens: 1_000_000 }), 4);
      assert.equal(cost({ outputTokens: 1_000_000 }), 20);
      assert.equal(cost({ cacheReadTokens: 1_000_000 }), 0.2);
      assert.equal(cost({ cacheWrite5mTokens: 1_000_000 }), 5);
      assert.equal(cost({ cacheWrite1hTokens: 1_000_000 }), 8);
      assert.equal(cost({ cacheWrite5mTokens: 400_000, cacheWrite1hTokens: 600_000 }), 6.8);

      const haiku = priceForModel(undefined, 'claude-haiku-4-5')!;
      const haikuCost = (usage: Record<string, number>) =>
        costOfUsage(haiku, { inputTokens: 0, outputTokens: 0, ...usage }, AT);
      assert.equal(haikuCost({ inputTokens: 99_999 }), 0.0099999, '99,999 落在第一档（上限不含）');
      assert.equal(haikuCost({ inputTokens: 100_000 }), 0.05, '100K 落在第二档（起点含）');
      assert.equal(haikuCost({ inputTokens: 100_001 }), 0.0500005);
      assert.equal(haikuCost({ inputTokens: 90_000, cacheReadTokens: 11_000 }), 0.04555, '提示 token 含缓存读');
      assert.equal(haikuCost({ outputTokens: 1_000_000 }), 0.5);
      assert.equal(haikuCost({ inputTokens: 100_001, outputTokens: 1_000_000 }), 2.5500005);
      // 档内缺某项单价而该种 token 有用量：这次花费未知；该种 token 没有用量时照常计费。
      assert.equal(haikuCost({ inputTokens: 100_001, cacheWrite5mTokens: 1_000 }), undefined);
      assert.equal(haikuCost({ inputTokens: 100_001, cacheWrite5mTokens: 0 }), 0.0500005);

      // 选档：from 含、to 不含。
      assertRates(ratesFor(haiku, 99_999, AT), { input: 0.1, output: 0.5, cacheRead: 0.05 }, '提示 99,999');
      assertRates(ratesFor(haiku, 100_000, AT), { input: 0.5, output: 2.5, cacheRead: 0.05 }, '提示 100,000');
      assertRates(headlineRates(haiku), { input: 0.1, output: 0.5, cacheRead: 0.05 }, '展示用单价取第一档');
    },
  );
});

test('[MODEL-4] 没有适用档位：有无分档单价就用它，没有则这次花费未知，不借用别的档', () => {
  const tiers: PromptPriceTier[] = [
    { kind: 'prompt', id: 'prompt:0', from: 0, to: 1_000, rates: { input: 1, output: 2 } },
  ];
  const tieredOnly: Price = { tiers };
  assert.equal(ratesFor(tieredOnly, 1_000, AT), undefined, '没有覆盖 1,000 起的档位');
  assert.equal(costOfUsage(tieredOnly as never, { inputTokens: 1_000, outputTokens: 0 }, AT), undefined);

  const withFlat: Price = { input: 3, output: 6, tiers };
  assertRates(ratesFor(withFlat, 1_000, AT), { input: 3, output: 6 }, '没有适用档位时用无分档单价');
  assert.equal(costOfUsage(withFlat as never, { inputTokens: 1_000, outputTokens: 0 }, AT), 0.003);
});

// ---------- MODEL-4：时间段档 ----------

test('[MODEL-4] 时间段档：按请求时间换算到定价时区，取第一个「星期匹配且 start ≤ t < end」的档，都不匹配取 otherwise；法定节假日按工作日', async () => {
  await withPrices(
    'time-tiers',
    {
      vendors: [
        vendor({
          id: 'deepseek',
          label: 'DeepSeek',
          models: [
            {
              model: 'deepseek-v4-pro',
              // 高峰：工作日 UTC 01:00–04:00 与 06:00–10:00；其余时间低谷。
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
                { kind: 'time', id: 'time:offpeak', label: '低谷', timezone: 'UTC', otherwise: true, rates: { input: 1, output: 2 } },
              ],
            },
          ],
        }),
        vendor({
          id: 'kimi',
          label: 'Kimi',
          models: [
            {
              model: 'kimi-k3',
              // 高峰：工作日北京时间 09:00–12:00。
              tiers: [
                {
                  kind: 'time',
                  id: 'time:peak',
                  label: '高峰',
                  timezone: 'Asia/Shanghai',
                  windows: [{ start: '09:00', end: '12:00' }],
                  weekdays: [1, 2, 3, 4, 5],
                  rates: { input: 3, output: 6 },
                },
                { kind: 'time', id: 'time:offpeak', label: '低谷', timezone: 'Asia/Shanghai', otherwise: true, rates: { input: 1, output: 2 } },
              ],
            },
          ],
        }),
        vendor({
          id: 'glm',
          label: '智谱',
          models: [
            {
              model: 'glm-5.3',
              // 两个时间窗有重叠：按顺序取第一个匹配的档；weekdays 缺省 = 每天。
              tiers: [
                { kind: 'time', id: 'time:a', label: 'A', timezone: 'UTC', windows: [{ start: '01:00', end: '04:00' }], rates: { input: 2, output: 4 } },
                { kind: 'time', id: 'time:b', label: 'B', timezone: 'UTC', windows: [{ start: '02:00', end: '06:00' }], rates: { input: 3, output: 6 } },
                { kind: 'time', id: 'time:rest', label: '其余', timezone: 'UTC', otherwise: true, rates: { input: 1, output: 2 } },
              ],
            },
          ],
        }),
        vendor({
          id: 'minimax',
          label: 'MiniMax',
          models: [
            {
              model: 'minimax-m3',
              // 只在周日（weekdays 里的 7）。
              tiers: [
                {
                  kind: 'time',
                  id: 'time:sunday',
                  label: '周日',
                  timezone: 'UTC',
                  windows: [{ start: '01:00', end: '04:00' }],
                  weekdays: [7],
                  rates: { input: 5, output: 10 },
                },
                { kind: 'time', id: 'time:rest', label: '其余', timezone: 'UTC', otherwise: true, rates: { input: 1, output: 2 } },
              ],
            },
          ],
        }),
      ],
    },
    () => {
      // 一次请求 100 万输入 token：花费 = 那一档的输入单价。
      const cases: Array<{ model: string; at: number; expected: number; what: string }> = [
        { model: 'deepseek-v4-pro', at: utc('2026-12-14', '02:30'), expected: 2, what: '周一 02:30 UTC，落在 01:00–04:00' },
        { model: 'deepseek-v4-pro', at: utc('2026-12-14', '01:00'), expected: 2, what: '周一 01:00 UTC，起点含' },
        { model: 'deepseek-v4-pro', at: utc('2026-12-14', '04:00'), expected: 1, what: '周一 04:00 UTC，终点不含' },
        { model: 'deepseek-v4-pro', at: utc('2026-12-14', '05:00'), expected: 1, what: '周一 05:00 UTC，两个时间窗之间' },
        { model: 'deepseek-v4-pro', at: utc('2026-12-14', '06:00'), expected: 2, what: '周一 06:00 UTC，第二个时间窗的起点' },
        { model: 'deepseek-v4-pro', at: utc('2026-12-14', '10:00'), expected: 1, what: '周一 10:00 UTC，第二个时间窗的终点不含' },
        { model: 'deepseek-v4-pro', at: utc('2026-12-12', '02:30'), expected: 1, what: '周六 02:30 UTC，星期不匹配' },
        { model: 'deepseek-v4-pro', at: utc('2026-12-13', '02:30'), expected: 1, what: '周日 02:30 UTC，星期不匹配' },
        { model: 'deepseek-v4-pro', at: utc('2026-10-01', '02:30'), expected: 2, what: '国庆（周四）02:30 UTC，法定节假日按工作日' },
        { model: 'deepseek-v4-pro', at: utc('2026-01-01', '02:30'), expected: 2, what: '元旦（周四）02:30 UTC，法定节假日按工作日' },
        { model: 'kimi-k3', at: utc('2026-12-14', '01:30'), expected: 3, what: '周一 09:30 北京时间' },
        { model: 'kimi-k3', at: utc('2026-12-14', '00:59'), expected: 1, what: '周一 08:59 北京时间' },
        { model: 'kimi-k3', at: utc('2026-12-14', '04:00'), expected: 1, what: '周一 12:00 北京时间，终点不含' },
        { model: 'kimi-k3', at: utc('2026-12-13', '01:30'), expected: 1, what: '周日 09:30 北京时间，星期不匹配' },
        { model: 'glm-5.3', at: utc('2026-12-14', '02:30'), expected: 2, what: '两个时间窗都匹配时取靠前的一档' },
        { model: 'glm-5.3', at: utc('2026-12-14', '05:00'), expected: 3, what: '只匹配第二个时间窗' },
        { model: 'glm-5.3', at: utc('2026-12-14', '00:30'), expected: 1, what: '都不匹配取 otherwise' },
        { model: 'minimax-m3', at: utc('2026-12-13', '02:30'), expected: 5, what: '周日（weekdays 里的 7）' },
        { model: 'minimax-m3', at: utc('2026-12-14', '02:30'), expected: 1, what: '周一不在 weekdays 里' },
      ];
      for (const item of cases) {
        const price = priceForModel(undefined, item.model)!;
        assert.equal(
          costOfUsage(price, { inputTokens: 1_000_000, outputTokens: 0 }, item.at),
          item.expected,
          `${item.model}：${item.what}`,
        );
      }
    },
  );
});

// ---------- MODEL-44：档位结构与档内单价 ----------

test('[MODEL-44] 官方有条目且有档位：档位结构用官方的，档内单价只取「手填 → 官方档」，LiteLLM 不补档内单价', async () => {
  const officialTiers: PromptPriceTier[] = [
    { kind: 'prompt', id: 'prompt:0', from: 0, to: 200_000, rates: { input: 2, output: 4, cacheRead: 0.2 } },
    { kind: 'prompt', id: 'prompt:200000', from: 200_000, rates: { input: 6, output: 12 } },
  ];
  const litellmTiers: PromptPriceTier[] = [
    { kind: 'prompt', id: 'prompt:0', from: 0, to: 100_000, rates: { input: 9, output: 18, cacheRead: 0.3, cacheWrite5m: 0.5 } },
    { kind: 'prompt', id: 'prompt:100000', from: 100_000, rates: { input: 27, output: 54 } },
  ];
  const vendors = [vendor({ models: [{ model: 'claude-sonnet-4-5', tiers: officialTiers, contextWindow: 200_000 }] })];
  const litellmEntries = [
    litellm('anthropic/claude-sonnet-4-5', { input: 9, output: 18, cacheRead: 0.3, cacheWrite5m: 0.5, tiers: litellmTiers }),
  ];

  await withPrices('tiers-official', { vendors, litellm: litellmEntries }, () => {
    const hit = priceFor('claude-sonnet-4-5');
    assert.equal(hit?.source, 'official');
    assertTierShape(hit?.price.tiers, officialTiers, '官方有档位');
    assertRates(ratesFor(hit!.price, 199_999, AT), { input: 2, output: 4, cacheRead: 0.2 }, '第一档（LiteLLM 的缓存写不补）');
    assertRates(ratesFor(hit!.price, 200_000, AT), { input: 6, output: 12 }, '第二档');
    assertRates(headlineRates(hit!.price), { input: 2, output: 4, cacheRead: 0.2 }, '展示用单价取第一档');
  });

  await withPrices(
    'tiers-official-manual',
    { vendors, litellm: litellmEntries, custom: { 'claude-sonnet-4-5': { tiers: { 'prompt:200000': { input: 5, cacheWrite5m: 1 } } } } },
    () => {
      const hit = priceFor('claude-sonnet-4-5');
      assert.equal(hit?.source, 'official', '第一档没有手填，来源仍是官方');
      assertTierShape(hit?.price.tiers, officialTiers, '手填不改档位结构');
      assertRates(ratesFor(hit!.price, 1, AT), { input: 2, output: 4, cacheRead: 0.2 }, '第一档不变');
      assertRates(
        ratesFor(hit!.price, 200_000, AT),
        { input: 5, output: 12, cacheWrite5m: 1 },
        '第二档：手填的输入与缓存写、官方的输出',
      );
    },
  );
});

test('[MODEL-44] 官方有条目无档位、LiteLLM 有档位：结构用 LiteLLM 的，基础档逐字段取「手填 → 官方无分档 → LiteLLM 第一档」，其余档取「手填 → LiteLLM 该档」', async () => {
  const litellmTiers: PromptPriceTier[] = [
    { kind: 'prompt', id: 'prompt:0', from: 0, to: 512_000, rates: { input: 9, output: 18, cacheRead: 0.3, cacheWrite5m: 0.5 } },
    { kind: 'prompt', id: 'prompt:512000', from: 512_000, rates: { input: 27, output: 54, cacheRead: 0.9, cacheWrite5m: 1.5 } },
  ];
  const vendors = [vendor({ models: [{ model: 'claude-haiku-4-5', input: 2, output: 4, cacheRead: 0.1 }] })];
  const litellmEntries = [
    litellm('anthropic/claude-haiku-4-5', { input: 9, output: 18, cacheRead: 0.3, cacheWrite5m: 0.5, tiers: litellmTiers }),
  ];

  await withPrices('tiers-litellm', { vendors, litellm: litellmEntries }, () => {
    const hit = priceFor('claude-haiku-4-5');
    assert.equal(hit?.source, 'official');
    assertTierShape(hit?.price.tiers, litellmTiers, '官方无档位时结构取 LiteLLM 的');
    assertRates(ratesFor(hit!.price, 511_999, AT), { input: 2, output: 4, cacheRead: 0.1, cacheWrite5m: 0.5 }, '基础档');
    assertRates(ratesFor(hit!.price, 512_000, AT), { input: 27, output: 54, cacheRead: 0.9, cacheWrite5m: 1.5 }, '长提示档');
    assertRates(headlineRates(hit!.price), { input: 2, output: 4, cacheRead: 0.1, cacheWrite5m: 0.5 }, '展示用单价取基础档');
  });

  await withPrices(
    'tiers-litellm-manual',
    {
      vendors,
      litellm: litellmEntries,
      custom: { 'claude-haiku-4-5': { tiers: { 'prompt:0': { input: 7 }, 'prompt:512000': { output: 40 } } } },
    },
    () => {
      const hit = priceFor('claude-haiku-4-5');
      assert.equal(hit?.source, 'custom', '基础档有手填，来源是手填');
      assertTierShape(hit?.price.tiers, litellmTiers, '手填不改档位结构');
      assertRates(
        ratesFor(hit!.price, 511_999, AT),
        { input: 7, output: 4, cacheRead: 0.1, cacheWrite5m: 0.5 },
        '基础档：手填的输入、官方的输出与缓存读、LiteLLM 第一档的缓存写',
      );
      assertRates(
        ratesFor(hit!.price, 512_000, AT),
        { input: 27, output: 40, cacheRead: 0.9, cacheWrite5m: 1.5 },
        '长提示档：手填的输出、LiteLLM 这一档的其余各项',
      );
    },
  );
});

test('[MODEL-44] 时间段档的档内单价同样按「手填 → 官方档」逐项取，手填不改档位结构', async () => {
  const tiers: TimePriceTier[] = [
    {
      kind: 'time',
      id: 'time:peak',
      label: '高峰',
      timezone: 'UTC',
      windows: [{ start: '01:00', end: '04:00' }],
      weekdays: [1, 2, 3, 4, 5],
      rates: { input: 2, output: 4 },
    },
    { kind: 'time', id: 'time:offpeak', label: '低谷', timezone: 'UTC', otherwise: true, rates: { input: 1, output: 2 } },
  ];
  await withPrices(
    'tiers-time-manual',
    {
      vendors: [vendor({ id: 'deepseek', label: 'DeepSeek', models: [{ model: 'deepseek-v4-pro', tiers }] })],
      custom: { 'deepseek-v4-pro': { tiers: { 'time:peak': { input: 5 } } } },
    },
    () => {
      const hit = priceFor('deepseek-v4-pro');
      assert.deepEqual(
        hit?.price.tiers?.map((tier) => ({
          kind: tier.kind,
          id: tier.id,
          label: (tier as TimePriceTier).label,
          timezone: (tier as TimePriceTier).timezone,
          windows: (tier as TimePriceTier).windows,
          weekdays: (tier as TimePriceTier).weekdays,
          otherwise: (tier as TimePriceTier).otherwise,
        })),
        tiers.map((tier) => ({
          kind: tier.kind,
          id: tier.id,
          label: tier.label,
          timezone: tier.timezone,
          windows: tier.windows,
          weekdays: tier.weekdays,
          otherwise: tier.otherwise,
        })),
        '手填后档位结构变了',
      );
      assertRates(ratesFor(hit!.price, 0, utc('2026-12-14', '02:30')), { input: 5, output: 4 }, '高峰档');
      assertRates(ratesFor(hit!.price, 0, utc('2026-12-14', '05:00')), { input: 1, output: 2 }, '低谷档');
    },
  );
});

// ---------- MODEL-7 ----------

test('[MODEL-7] 已记账的花费按记账时单价保存，调价不改历史', async () => {
  const usageHome = tempDir('history');
  try {
    const usage = new UsageStore(usageHome);
    usage.record({
      hostId: 'h1',
      profileId: 'p-price',
      model: 'claude-opus-4-5',
      inputTokens: 1_000_000,
      outputTokens: 0,
      costUsd: 4,
      day: '2026-11-18',
    });
    usage.flush();

    const record = {
      id: 's-price-history',
      title: '调价历史',
      cwd: '/tmp',
      profileId: 'p-price',
      model: 'claude-opus-4-5',
      permissionMode: 'default',
      status: 'idle',
      delegation: 'less',
      todos: [],
      allowedTools: [],
      messages: [
        {
          id: 'a-history',
          role: 'assistant',
          content: [],
          createdAt: 1,
          model: 'claude-opus-4-5',
          usage: { inputTokens: 1_000_000, outputTokens: 0, costUsd: 4 },
        },
      ],
      usage: { inputTokens: 1_000_000, outputTokens: 0, costUsd: 4 },
      createdAt: 1,
      updatedAt: 1,
    } as unknown as SessionRecord;
    const host = { profileFor: (id: string) => (id === 'p-price' ? profile() : undefined) } as unknown as Host;

    // 记账时的价：$4 / M。
    await withPrices(
      'history-before',
      { vendors: [vendor({ models: [{ model: 'claude-opus-4-5', input: 4, output: 20 }] })] },
      () => {
        const breakdown = sessionUsageBreakdown(host, record);
        assert.equal(breakdown.rows[0]?.costUsd, 4);
        assert.equal(breakdown.prices['claude-opus-4-5']?.input, 4);
      },
    );

    // 之后调价（同型号改成 $9 / M）：历史行读回来仍是记账时的 $4。
    await withPrices(
      'history-after',
      { vendors: [vendor({ models: [{ model: 'claude-opus-4-5', input: 9, output: 45 }] })] },
      () => {
        assert.equal(priceForModel(undefined, 'claude-opus-4-5')?.input, 9);
        const reopened = new UsageStore(usageHome);
        assert.equal(
          reopened.list().find((item) => item.model === 'claude-opus-4-5')?.costUsd,
          4,
          '调价后历史花费被重算',
        );

        // 会话用量明细同样保留记账值，只把当前单价另列为参考。
        const breakdown = sessionUsageBreakdown(host, record);
        assert.equal(breakdown.rows[0]?.costUsd, 4, '明细按当前单价重算了历史金额');
        assert.equal(breakdown.prices['claude-opus-4-5']?.input, 9, '明细没有给出当前单价');
      },
    );
  } finally {
    rmSync(usageHome, { recursive: true, force: true });
  }
});
