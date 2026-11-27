// 按模型名查官方数据：官方单价（含分段价）与官方的单次输出上限。
import type { ModelPriceEntry } from '@tandem/protocol';
import { modelNameVariants } from './model-name.js';
import { withoutModel } from './normalize.js';
import { currentTable } from './store.js';
import type { Price } from './types.js';

/** 官方价：只认完全相同的型号名，或同一型号加日期 / `-latest` 后缀；不按前缀借价。 */
export function officialPriceFor(model: string): { vendor: string; price: Price } | undefined {
  const hit = findEntry(model);
  if (!hit) return undefined;
  return { vendor: hit.vendor, price: toPrice(hit.entry) };
}

/** 官方表里这个模型名的条目（同名、日期后缀、`-latest` 三种写法依次查）。 */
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
