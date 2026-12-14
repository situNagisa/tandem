// 按模型名查单价：分组自定义单价 → 官方模型表 → LiteLLM 汇总数据（MODEL-34）。官方只认完全相同的
// 型号名，或同一型号加日期 / `-latest` 后缀；LiteLLM 的候选只在自有渠道里找，不按前缀、不跨厂商借。
import type { LitellmEntry, LitellmVendorView, ModelPriceEntry, UnitPrice } from '@tandem/protocol';
import { LITELLM_CHANNELS, LITELLM_VENDOR_CHANNELS, litellmEntriesFor, litellmTable } from './litellm.js';
import { modelNameVariants, normalizeModel } from './model-name.js';
import { withoutModel } from './normalize.js';
import { currentTable } from './store.js';
import type { Price } from './types.js';

/** 单价的来源：分组自定义、官方模型表，或 LiteLLM 汇总数据；`vendor` 是厂商 id 或 LiteLLM 渠道名。 */
export interface PriceHit {
  source: 'custom' | 'official' | 'litellm';
  vendor?: string;
  price: Price;
}

/** 官方模型表里这个模型名的条目（同名、日期后缀、`-latest` 三种写法依次查）。 */
export function findEntry(model: string): { vendor: string; entry: ModelPriceEntry } | undefined {
  for (const name of modelNameVariants(model)) {
    for (const vendor of currentTable().vendors) {
      const entry = vendor.models.find((item) => item.model === name);
      if (entry) return { vendor: vendor.id, entry };
    }
  }
  return undefined;
}

/** 表里的条目转成计价用的单价（含分段价；输出上限不属于单价）。 */
export function toPrice(entry: ModelPriceEntry): Price {
  const price: Price = withoutModel(entry);
  if (entry.longPrompt) price.longPrompt = { threshold: entry.longPrompt.threshold, rates: entry.longPrompt.rates };
  return price;
}

/**
 * 取模型单价：分组自定义单价 → 官方模型表 → LiteLLM 条目（有输入与输出单价才算）。
 * 自定义单价的键按归一后的模型名命中，与用量统计的匹配一致。官方有条目时输入与输出取官方的，
 * 缓存价与分段价官方没有的字段由 LiteLLM 补上（MODEL-34「各自按顺序取」）；官方没有这个型号时
 * 整条用 LiteLLM 的。
 */
export function priceFor(model: string, customPrices?: Record<string, UnitPrice>): PriceHit | undefined {
  const variants = modelNameVariants(model);
  if (!variants.length) return undefined;
  if (customPrices) {
    const key = Object.keys(customPrices).find((name) => variants.includes(normalizeModel(name)));
    const custom = key !== undefined ? customPrices[key] : undefined;
    if (custom) return { source: 'custom', price: { ...custom } };
  }
  const official = findEntry(model);
  if (official) {
    const price = toPrice(official.entry);
    const extra = litellmEntryFor(model);
    if (extra) {
      const fallback = priceOfLitellm(extra);
      if (price.cacheRead === undefined && fallback?.cacheRead !== undefined) price.cacheRead = fallback.cacheRead;
      if (price.cacheWrite5m === undefined && fallback?.cacheWrite5m !== undefined) {
        price.cacheWrite5m = fallback.cacheWrite5m;
      }
      if (price.longPrompt === undefined && fallback?.longPrompt) price.longPrompt = fallback.longPrompt;
    }
    return { source: 'official', vendor: official.vendor, price };
  }
  const litellm = litellmEntryFor(model);
  if (litellm) {
    const price = priceOfLitellm(litellm);
    if (price) return { source: 'litellm', vendor: litellm.provider, price };
  }
  return undefined;
}

/** 单价未知时发送前的错误文字（MODEL-35）：写明模型名与两种补法。 */
export function missingPriceMessage(model: string): string {
  return (
    `模型 ${model} 的单价未知，无法发送请求。` +
    '请到「模型价格」页刷新该厂商的官方数据，或在分组里为这个模型设置单价。'
  );
}

/** LiteLLM 条目转成计价用的单价；输入与输出缺一不可。 */
function priceOfLitellm(entry: LitellmEntry): Price | undefined {
  if (entry.input === undefined || entry.output === undefined) return undefined;
  const price: Price = { input: entry.input, output: entry.output };
  if (entry.cacheRead !== undefined) price.cacheRead = entry.cacheRead;
  if (entry.cacheWrite5m !== undefined) price.cacheWrite5m = entry.cacheWrite5m;
  if (entry.longPrompt) {
    price.longPrompt = { threshold: entry.longPrompt.threshold, rates: { ...entry.longPrompt.rates } };
  }
  return price;
}

/**
 * LiteLLM 里这个模型名的条目：候选的裸名与模型名的三种写法相同，且渠道在范围内
 * （官方表有这个型号时只限它所属厂商的渠道）；多条候选按 MODEL-34 的顺序取第一条。
 */
export function litellmEntryFor(model: string): LitellmEntry | undefined {
  const variants = modelNameVariants(model);
  if (!variants.length) return undefined;
  const official = findEntry(model);
  const channels = official ? LITELLM_VENDOR_CHANNELS[official.vendor] ?? [] : LITELLM_CHANNELS;
  const candidates: LitellmEntry[] = [];
  for (const name of variants) {
    for (const entry of litellmEntriesFor(name) ?? []) {
      if (channels.includes(entry.provider)) candidates.push(entry);
    }
  }
  if (!candidates.length) return undefined;
  const itself = variants[0]!;
  return candidates.sort((left, right) => compareCandidates(left, right, model, itself))[0];
}

const DATE_SUFFIX = /[-@](\d{8})$/;

function dateOf(key: string): number | undefined {
  const match = DATE_SUFFIX.exec(normalizeModel(key));
  return match ? Number(match[1]) : undefined;
}

/** MODEL-34 的候选顺序：键名完全相同 → 裸名是模型名本身 → 日期后缀新的在前 → 渠道顺序 → 键的字典序。 */
function compareCandidates(left: LitellmEntry, right: LitellmEntry, model: string, itself: string): number {
  const rank = (entry: LitellmEntry): number =>
    (entry.key === model ? 0 : 1) * 2 + (normalizeModel(entry.key) === itself ? 0 : 1);
  const byRank = rank(left) - rank(right);
  if (byRank !== 0) return byRank;
  const leftDate = dateOf(left.key);
  const rightDate = dateOf(right.key);
  if (leftDate !== undefined && rightDate === undefined) return -1;
  if (leftDate === undefined && rightDate !== undefined) return 1;
  if (leftDate !== undefined && rightDate !== undefined && leftDate !== rightDate) return rightDate - leftDate;
  const byChannel = LITELLM_CHANNELS.indexOf(left.provider) - LITELLM_CHANNELS.indexOf(right.provider);
  if (byChannel !== 0) return byChannel;
  return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
}

/** 「模型价格」页用：官方表里这个厂商的每个型号查到的 LiteLLM 条目，以及只在 LiteLLM 里有的型号。 */
export function litellmVendorView(vendorId: string): LitellmVendorView {
  const officialTable = currentTable();
  const vendor = officialTable.vendors.find((item) => item.id === vendorId);
  if (!vendor) throw new Error('厂商不存在');
  const litellm = litellmTable();

  const matches: Record<string, LitellmEntry> = {};
  for (const entry of vendor.models) {
    const hit = litellmEntryFor(entry.model);
    if (hit) matches[entry.model] = hit;
  }

  const officialNames = new Set<string>();
  for (const item of officialTable.vendors) {
    for (const entry of item.models) officialNames.add(normalizeModel(entry.model));
  }
  const channels = LITELLM_VENDOR_CHANNELS[vendorId] ?? [];
  // 同名条目只留渠道顺序靠前的一条；按裸名排序。
  const best = new Map<string, LitellmEntry>();
  for (const entry of litellm.entries) {
    if (!channels.includes(entry.provider)) continue;
    const name = normalizeModel(entry.key);
    if (officialNames.has(name)) continue;
    const existing = best.get(name);
    if (!existing || LITELLM_CHANNELS.indexOf(entry.provider) < LITELLM_CHANNELS.indexOf(existing.provider)) {
      best.set(name, entry);
    }
  }
  const others = [...best.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, entry]) => entry);

  return { url: litellm.url, fetchedAt: litellm.fetchedAt, matches, others };
}
