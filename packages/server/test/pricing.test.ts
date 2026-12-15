import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { MODEL_PRICE_CUSTOM_VERSION } from '@tandem/protocol';
import { costOfUsage, priceForModel, priceInfoFor, resolvePriceForModel, type Price } from '../src/usage.js';
import { effectiveProfile } from '../src/config.js';
import { loadModelPrices } from '../src/model/index.js';
import { loadCustomPrices } from '../src/model/custom.js';
import type { StoredProfile } from '../src/types.js';

// 固定的 LiteLLM 副本（不含断言用到的型号）：避免内置快照给真实型号兜底，让本文件的
// 「官方没有就未知」断言在实现前后都成立。
const litellmHome = mkdtempSync(path.join(os.tmpdir(), 'tandem-pricing-litellm-'));
writeFileSync(
  path.join(litellmHome, 'model-prices-litellm.json'),
  JSON.stringify({
    url: 'https://example.test/litellm.json',
    fetchedAt: '2026-12-14T00:00:00.000Z',
    entries: [{ key: 'anthropic/e2e-litellm-placeholder', provider: 'anthropic', input: 1, output: 2 }],
  }),
);
loadModelPrices(litellmHome);
after(() => rmSync(litellmHome, { recursive: true, force: true }));

// 价格页手填值：gpt-4o 的输入、输出单价（缓存价没填，沿用官方模型表）；只在需要的用例里载入。
const customHome = mkdtempSync(path.join(os.tmpdir(), 'tandem-pricing-custom-'));
const emptyHome = mkdtempSync(path.join(os.tmpdir(), 'tandem-pricing-empty-'));
writeFileSync(
  path.join(customHome, 'model-prices-custom.json'),
  JSON.stringify({
    version: MODEL_PRICE_CUSTOM_VERSION,
    revision: 1,
    models: { 'gpt-4o': { input: 9, output: 18 } },
  }),
);
after(() => {
  rmSync(customHome, { recursive: true, force: true });
  rmSync(emptyHome, { recursive: true, force: true });
});

/** 载入价格页手填值，用完恢复成空手填表。 */
function withCustom(fn: () => void) {
  loadCustomPrices(customHome);
  try {
    fn();
  } finally {
    loadCustomPrices(emptyHome);
  }
}

/** 请求发出时刻（epoch 毫秒）：costOfUsage 按它选时间段档。 */
const AT = Date.UTC(2026, 11, 15, 12, 0);

/** 倍率不为 1 时未乘倍率的官方价：契约把 official 改名为 base，实现前先读旧字段。 */
function baseRate(
  resolved: ReturnType<typeof resolvePriceForModel>,
  key: 'input' | 'output',
): number | undefined {
  const value = resolved as unknown as
    | {
        base?: Partial<Record<'input' | 'output', number>>;
        official?: Partial<Record<'input' | 'output', number>>;
      }
    | undefined;
  return value?.base?.[key] ?? value?.official?.[key];
}

/** 只比较无分档的输入/输出价，缓存价另有测试覆盖。 */
function io(model: string) {
  const price = priceForModel(undefined, model);
  return price ? { input: price.input, output: price.output } : undefined;
}

/** 菜单展示的头条单价（无分档单价，否则第一档）：只有档位的型号用。 */
function headline(model: string) {
  const price = priceForModel(undefined, model);
  if (!price) return undefined;
  const info = priceInfoFor(price);
  return { input: info.input, output: info.output };
}

test('内置表：常用型号精确命中，日期 / latest 后缀视为同一型号', () => {
  assert.deepEqual(io('gpt-4o'), { input: 2.5, output: 10 });
  assert.deepEqual(io('gpt-4-turbo'), { input: 10, output: 30 });
  assert.deepEqual(io('gpt-4'), { input: 30, output: 60 });
  assert.deepEqual(io('openai/gpt-5-mini'), { input: 0.25, output: 2 });
  assert.deepEqual(io('claude-sonnet-4-5-20250929'), { input: 3, output: 15 });
  assert.deepEqual(io('claude-opus-4-5@20251101'), { input: 5, output: 25 });
  assert.deepEqual(io('claude-opus-4-5-latest'), { input: 5, output: 25 });
  assert.deepEqual(io('o3-pro'), { input: 20, output: 80 });
});

test('不在型号之间借价：前缀、点号、非日期版本号与云端命名空间都不命中', () => {
  assert.equal(priceForModel(undefined, 'gpt-4.5'), undefined);
  assert.equal(priceForModel(undefined, 'claude-opus-5-6'), undefined);
  assert.equal(priceForModel(undefined, 'gpt-4o-2024-08-06'), undefined);
  assert.equal(priceForModel(undefined, 'gpt-3.5-turbo-0125'), undefined);
  assert.equal(priceForModel(undefined, 'claude-opus-5.5'), undefined);
  assert.equal(priceForModel(undefined, 'us.anthropic.claude-sonnet-4-5-20250929-v1:0'), undefined);
});

test('未收录的型号返回 undefined，不猜价格', () => {
  assert.equal(priceForModel(undefined, 'mystery-model-1'), undefined);
  assert.equal(priceForModel(undefined, ''), undefined);
  // 官方页没有 Haiku 5 / GPT-7 的价格：不按家族或旧代际借价。
  assert.equal(priceForModel(undefined, 'claude-haiku-5'), undefined);
  assert.equal(priceForModel(undefined, 'gpt-7-luna'), undefined);
});

test('Claude 逐型号官方价：Opus 5.5 / Sonnet 5.5 / Haiku 5.5 含缓存读写价', () => {
  assert.deepEqual(priceForModel(undefined, 'claude-opus-5-5'), {
    input: 4,
    output: 20,
    cacheWrite5m: 5,
    cacheWrite1h: 8,
    cacheRead: 0.2,
  });
  assert.deepEqual(priceForModel(undefined, 'claude-sonnet-5-5'), {
    input: 2,
    output: 10,
    cacheWrite5m: 2.5,
    cacheWrite1h: 4,
    cacheRead: 0.1,
  });
  // 只有提示长度档：0–100K 一档，100K 起一档。
  assert.deepEqual(priceForModel(undefined, 'claude-haiku-5-5'), {
    tiers: [
      { kind: 'prompt', id: 'prompt:0', from: 0, to: 100_000, rates: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite5m: 0.125, cacheWrite1h: 0.2 } },
      { kind: 'prompt', id: 'prompt:100000', from: 100_000, rates: { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite5m: 0.625, cacheWrite1h: 1 } },
    ],
  });
  assert.deepEqual(io('claude-opus-5'), { input: 5, output: 25 });
  assert.deepEqual(io('claude-sonnet-5'), { input: 2, output: 10 });
  assert.deepEqual(io('claude-opus-4-8'), { input: 5, output: 25 });
  assert.deepEqual(io('claude-opus-4-1'), { input: 15, output: 75 });
  assert.deepEqual(io('claude-fable-5-2'), { input: 8, output: 40 });
  assert.deepEqual(io('claude-mythos-5-1'), { input: 10, output: 50 });
  // 官方页没有逐型号列出的旧型号不借价：claude-3-sonnet 不在快照里。
  assert.equal(io('claude-3-sonnet-20240229'), undefined);
});

test('单价来源：价格页手填值标 custom，官方模型表标 builtin', () =>
  withCustom(() => {
  // 手填了输入与输出：这两项用手填值，没手填的缓存读价沿用官方模型表。
  assert.deepEqual(resolvePriceForModel(undefined, 'gpt-4o'), {
    price: { input: 9, output: 18, cacheRead: 1.25 },
    source: 'custom',
  });
  assert.equal(resolvePriceForModel(undefined, 'o3')?.source, 'builtin');
  assert.equal(resolvePriceForModel(undefined, 'mystery-model-1'), undefined);
  }));

test('价格页手填值：官方表里的型号按条目名取，同名或日期/latest 后缀命中，不按前缀借价', () =>
  withCustom(() => {
  assert.deepEqual(priceForModel(undefined, 'gpt-4o'), { input: 9, output: 18, cacheRead: 1.25 });
  assert.deepEqual(priceForModel(undefined, 'gpt-4o-20240806'), { input: 9, output: 18, cacheRead: 1.25 });
  assert.equal(priceForModel(undefined, 'gpt-4o-2024-08-06'), undefined);
  // 没有手填值的型号按官方模型表：gpt-4o 的手填值不借给 gpt-4o-mini。
  assert.deepEqual(priceForModel(undefined, 'gpt-4o-mini'), { input: 0.15, output: 0.6, cacheRead: 0.075 });
  assert.deepEqual(io('claude-sonnet-4-5'), { input: 3, output: 15 });
  assert.deepEqual(priceForModel(undefined, 'claude-sonnet-4-5'), {
    input: 3,
    output: 15,
    cacheWrite5m: 3.75,
    cacheWrite1h: 6,
    cacheRead: 0.3,
  });
  }));

test('倍率只属于分组：实际价格 = 官方价 × 分组倍率（含缓存价）', () => {
  const profile = {
    // 账号级倍率不属于规格（MODEL-3）：夹带进来也不参与计价。
    multiplier: 0.5,
    groupMultiplier: 0.8,
  } as unknown as StoredProfile;
  const resolved = resolvePriceForModel(profile, 'claude-sonnet-4-5');
  assert.equal(resolved?.price.input, 2.4);
  assert.equal(resolved?.price.output, 12);
  assert.equal(resolved?.price.cacheRead, 0.24);
  assert.equal(resolved?.price.cacheWrite5m, 3);
  assert.equal(resolved?.source, 'builtin');
  assert.equal(baseRate(resolved, 'input'), 3);
  assert.equal(baseRate(resolved, 'output'), 15);
  assert.equal(resolved?.groupMultiplier, 0.8);
  assert.equal((resolved as { accountMultiplier?: number }).accountMultiplier, undefined);
  assert.deepEqual(priceForModel(profile, 'gpt-5-mini'), { input: 0.2, output: 1.6, cacheRead: 0.02 });
});

test('价格页手填值与官方价一样乘分组倍率', () =>
  withCustom(() => {
  const profile = {
    multiplier: 0.3,
    groupMultiplier: 0.5,
  } as unknown as StoredProfile;
  assert.deepEqual(resolvePriceForModel(profile, 'gpt-4o'), {
    price: { input: 4.5, output: 9, cacheRead: 0.625 },
    source: 'custom',
    base: { input: 9, output: 18, cacheRead: 1.25 },
    groupMultiplier: 0.5,
  });
  // 官方价只乘分组倍率：o3 $2/$8、缓存读 $0.5 × 0.5。
  assert.deepEqual(priceForModel(profile, 'o3'), { input: 1, output: 4, cacheRead: 0.25 });
  }));

test('无官方价的模型在倍率下仍返回 undefined', () => {
  const profile = { multiplier: 0.5, groupMultiplier: 0.5 } as unknown as StoredProfile;
  assert.equal(resolvePriceForModel(profile, 'mock-1'), undefined);
  assert.equal(priceForModel(profile, 'mock-1'), undefined);
});

test('补充的常见模型按精确型号命中官方价', () => {
  assert.deepEqual(io('claude-opus-4-5-20251101'), { input: 5, output: 25 });
  assert.deepEqual(io('gpt-5.1-codex'), { input: 1.25, output: 10 });
  assert.deepEqual(io('gpt-6-luna'), { input: 0.1, output: 0.5 });
  // 只有时间段档的型号：头条单价取第一档（高峰）。
  assert.deepEqual(headline('deepseek-flash'), { input: 0.3, output: 1.2 });
  assert.deepEqual(headline('deepseek-v4-pro'), { input: 1.32, output: 3.96 });
  assert.deepEqual(io('gemini-3.1-pro-preview'), { input: 2, output: 12 });
  assert.deepEqual(io('gemini-2.5-pro'), { input: 1.25, output: 10 });
  assert.deepEqual(io('glm-5.3-flash'), { input: 0.15, output: 0.5 });
  assert.deepEqual(io('glm-5.3'), { input: 1.4, output: 4.4 });
});

test('单次调用按 token 种类分别乘价（Opus 5.5）', () => {
  const price = priceForModel(undefined, 'claude-opus-5-5')!;
  const cost = (usage: Record<string, number>) =>
    costOfUsage(price, { inputTokens: 0, outputTokens: 0, ...usage }, AT);
  assert.equal(cost({ inputTokens: 1_000_000 }), 4);
  assert.equal(cost({ outputTokens: 1_000_000 }), 20);
  assert.equal(cost({ cacheReadTokens: 1_000_000 }), 0.2);
  assert.equal(cost({ cacheWriteTokens: 1_000_000 }), 5);
  assert.equal(cost({ cacheWrite5mTokens: 1_000_000 }), 5);
  assert.equal(cost({ cacheWrite1hTokens: 1_000_000 }), 8);
  assert.equal(cost({ cacheWrite5mTokens: 400_000, cacheWrite1hTokens: 600_000 }), 6.8);
});

test('Haiku 5.5 按单次请求提示 token 分段：>100K 整条按高价', () => {
  const price = priceForModel(undefined, 'claude-haiku-5-5')!;
  const cost = (usage: Record<string, number>) =>
    costOfUsage(price, { inputTokens: 0, outputTokens: 0, ...usage }, AT);
  // 提示 token 正好 100K：落在 100K 起的那一档，整条按高价。
  assert.equal(cost({ inputTokens: 100_000 }), 0.05);
  assert.equal(cost({ inputTokens: 100_001 }), 0.0500005);
  // 提示 token = 输入 + 缓存读 + 缓存写；超过 100K 后缓存价也走高价档。
  assert.equal(cost({ inputTokens: 90_000, cacheReadTokens: 11_000 }), 0.04555);
  assert.equal(cost({ outputTokens: 1_000_000 }), 0.5);
  assert.equal(cost({ inputTokens: 100_001, outputTokens: 1_000_000 }), 2.5500005);
});

test('缺少某种 token 的单价时按单价未知处理，不按协议倍率折算', () => {
  const price: Price = { input: 10, output: 20 };
  const usage = (patch: Record<string, number>) => ({
    inputTokens: 0,
    outputTokens: 0,
    ...patch,
  });
  // 该种 token 有用量、单价缺失：金额未知。
  assert.equal(costOfUsage(price, usage({ cacheReadTokens: 1_000_000 }), AT), undefined);
  assert.equal(costOfUsage(price, usage({ cacheWriteTokens: 1_000_000 }), AT), undefined);
  // 该种 token 用量为 0：照常按已写出的单价计费。
  assert.equal(costOfUsage(price, usage({ inputTokens: 1_000_000 }), AT), 10);
  assert.equal(costOfUsage(price, usage({ inputTokens: 1_000_000, outputTokens: 1_000_000 }), AT), 30);
  // 菜单单价也不补算缓存价。
  const info = priceInfoFor(price);
  assert.equal(info.cacheRead, undefined);
  assert.equal(info.cacheWrite, undefined);
});

test('effectiveProfile 合并分组倍率，计费与菜单共用同一函数', () => {
  const profile = {
    id: 'p',
    name: '账号',
    kind: 'openai-compatible',
    apiKey: 'k',
    models: ['gpt-5-mini'],
    defaultModel: 'gpt-5-mini',
    multiplier: 0.5,
    groups: [
      {
        id: 'g1',
        name: '低价渠道',
        apiKey: 'k2',
        models: ['gpt-5-mini'],
        defaultModel: 'gpt-5-mini',
        multiplier: 0.8,
      },
    ],
  } as unknown as StoredProfile;
  const effective = effectiveProfile(profile, 'g1');
  assert.equal(effective.groupMultiplier, 0.8);
  assert.deepEqual(priceForModel(effective, 'gpt-5-mini'), { input: 0.2, output: 1.6, cacheRead: 0.02 });
});
