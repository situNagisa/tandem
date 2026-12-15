// 按模型名查单价：价格页手填值 → 官方模型表 → LiteLLM 汇总数据 → 内置演示模型表（MODEL-1/34/44）。
// 官方只认完全相同的型号名，或同一型号加日期 / `-latest` 后缀；LiteLLM 的候选只在自有渠道里找，
// 不按前缀、不跨厂商借。
import type { LitellmEntry, LitellmVendorView, ModelPriceCustomEntry, ModelPriceEntry, UnitPrice } from '@tandem/protocol';
import { customEntryByName } from './custom.js';
import { demoEntryFor } from './demo.js';
import { PRICE_FIELDS } from './fields.js';
import { LITELLM_CHANNELS, LITELLM_VENDOR_CHANNELS, litellmEntriesFor, litellmTable } from './litellm.js';
import { modelNameVariants, normalizeModel } from './model-name.js';
import { currentTable } from './store.js';
import type { Price } from './types.js';

/** 单价的来源：价格页手填、官方模型表、LiteLLM 汇总数据或内置演示模型；`vendor` 是厂商 id 或 LiteLLM 渠道名。 */
export interface PriceHit {
  source: 'custom' | 'official' | 'litellm' | 'demo';
  vendor?: string;
  price: Price;
}

type Rates = Partial<Record<(typeof PRICE_FIELDS)[number], number>>;

/** 逐字段取第一个写明的值。 */
function pickRates(...sources: Array<Rates | undefined>): Rates {
  const out: Rates = {};
  for (const key of PRICE_FIELDS) {
    for (const source of sources) {
      const value = source?.[key];
      if (value !== undefined) {
        out[key] = value;
        break;
      }
    }
  }
  return out;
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

/** 价格页手填值：官方模型表里有这个型号时，按条目的模型名取；表外型号没有手填值。 */
export function customEntryFor(model: string): ModelPriceCustomEntry | undefined {
  const official = findEntry(model);
  return official ? customEntryByName(official.entry.model) : undefined;
}

/** 表里的条目转成计价用的单价（含档位；输出上限不属于单价）。 */
export function toPrice(entry: ModelPriceEntry): Price {
  return officialPrice(entry, undefined, undefined);
}

/**
 * 官方条目的单价，逐字段按 手填 → 官方 → LiteLLM 取：
 * - 官方有档位：档内单价只取「手填 → 官方档」，LiteLLM 不补；
 * - 官方无档位、LiteLLM 有档位：基础档取「手填 → 官方无分档单价 → LiteLLM 第一档」，其余档取「手填 → LiteLLM 该档」；
 * - 都没有档位：逐字段取「手填 → 官方 → LiteLLM」。
 */
function officialPrice(entry: ModelPriceEntry, custom: ReturnType<typeof customEntryFor>, litellm: LitellmEntry | undefined): Price {
  if (entry.tiers?.length) {
    return { tiers: entry.tiers.map((tier) => ({ ...tier, rates: pickRates(custom?.tiers?.[tier.id], tier.rates) as UnitPrice })) };
  }
  if (litellm?.tiers?.length) {
    return {
      tiers: litellm.tiers.map(
        (tier) => ({ ...tier, rates: pickRates(custom?.tiers?.[tier.id], tier.from === 0 ? entry : undefined, tier.rates) as UnitPrice }),
      ),
    };
  }
  return pickRates(custom, entry, litellm);
}

/** 输入或输出（无分档或第一档）有手填。 */
function hasManualBase(custom: ReturnType<typeof customEntryFor>, price: Price): boolean {
  if (!custom) return false;
  const first = price.tiers?.[0];
  const manual = first ? custom.tiers?.[first.id] : custom;
  return manual?.input !== undefined || manual?.output !== undefined;
}

/** LiteLLM 条目转成计价用的单价；输入与输出缺一不可。 */
function priceOfLitellm(entry: LitellmEntry): Price | undefined {
  if (entry.input === undefined || entry.output === undefined) return undefined;
  return {
    input: entry.input,
    output: entry.output,
    ...(entry.cacheRead !== undefined ? { cacheRead: entry.cacheRead } : {}),
    ...(entry.cacheWrite5m !== undefined ? { cacheWrite5m: entry.cacheWrite5m } : {}),
    ...(entry.tiers ? { tiers: entry.tiers.map((tier) => ({ ...tier, rates: { ...tier.rates } })) } : {}),
  };
}

/** 取模型单价：价格页手填值 → 官方模型表 → LiteLLM 条目（有输入与输出单价才算）→ 内置演示模型表。 */
export function priceFor(model: string): PriceHit | undefined {
  if (!modelNameVariants(model).length) return undefined;
  const official = findEntry(model);
  if (official) {
    const custom = customEntryFor(model);
    const price = officialPrice(official.entry, custom, litellmEntryFor(model));
    return { source: hasManualBase(custom, price) ? 'custom' : 'official', vendor: official.vendor, price };
  }
  const litellm = litellmEntryFor(model);
  const litellmPrice = litellm ? priceOfLitellm(litellm) : undefined;
  if (litellm && litellmPrice) return { source: 'litellm', vendor: litellm.provider, price: litellmPrice };
  const demo = demoEntryFor(model);
  if (demo) return { source: 'demo', price: { input: demo.input, output: demo.output } };
  return undefined;
}

/** 单价未知时发送前的错误文字（MODEL-2）：模型在不在官方模型表里，两种补法各一句。 */
export function missingPriceMessage(model: string, inTable: boolean): string {
  return inTable
    ? `模型 ${model} 的单价未知，无法发送请求。请到「模型价格」页为这个模型手填单价。`
    : `模型 ${model} 的单价未知，无法发送请求。它不在官方模型表里，请到「模型价格」页刷新对应厂商的官方数据；官方页面上没有这个型号时无法使用（「模型价格」页没有这一行，手填不到）。`;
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

/** MODEL-34 的候选顺序：键名完全相同 → 裸名是模型名本身 → 渠道顺序 → 键的字典序。 */
function compareCandidates(left: LitellmEntry, right: LitellmEntry, model: string, itself: string): number {
  const rank = (entry: LitellmEntry): number =>
    (entry.key === model ? 0 : 1) * 2 + (normalizeModel(entry.key) === itself ? 0 : 1);
  const byRank = rank(left) - rank(right);
  if (byRank !== 0) return byRank;
  const byChannel = LITELLM_CHANNELS.indexOf(left.provider) - LITELLM_CHANNELS.indexOf(right.provider);
  if (byChannel !== 0) return byChannel;
  return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
}

/** 「模型价格」页用：官方表里这个厂商的每个型号查到的 LiteLLM 条目。 */
export function litellmVendorView(vendorId: string): LitellmVendorView {
  const vendor = currentTable().vendors.find((item) => item.id === vendorId);
  if (!vendor) throw new Error('厂商不存在');
  const litellm = litellmTable();
  const matches: Record<string, LitellmEntry> = {};
  for (const entry of vendor.models) {
    const hit = litellmEntryFor(entry.model);
    if (hit) matches[entry.model] = hit;
  }
  return { url: litellm.url, fetchedAt: litellm.fetchedAt, matches };
}
