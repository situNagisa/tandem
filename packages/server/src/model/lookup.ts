// 按模型名查官方单价：只认完全相同的型号名，或同一型号加日期 / `-latest` 后缀；不按前缀借价。
import type { ModelPriceEntry, ModelPriceVendor } from '@tandem/protocol';
import { modelNameVariants } from './model-name.js';
import { withoutModel } from './normalize.js';
import { currentTable } from './store.js';
import type { Price } from './types.js';

/** 官方价：只认完全相同的型号名，或同一型号加日期 / `-latest` 后缀；不按前缀借价。 */
export function officialPriceFor(model: string): { vendor: string; price: Price } | undefined {
  for (const name of modelNameVariants(model)) {
    const hit = findEntry(name);
    if (hit) return { vendor: hit.vendor.id, price: toPrice(hit.entry) };
  }
  return undefined;
}

function findEntry(name: string): { vendor: ModelPriceVendor; entry: ModelPriceEntry } | undefined {
  for (const vendor of currentTable().vendors) {
    const entry = vendor.models.find((item) => item.model === name);
    if (entry) return { vendor, entry };
  }
  return undefined;
}

/** 表里的条目转成计价用的单价（含分段价）。 */
export function toPrice(entry: ModelPriceEntry): Price {
  const price: Price = withoutModel(entry);
  if (entry.longPrompt) price.longPrompt = { threshold: entry.longPrompt.threshold, rates: entry.longPrompt.rates };
  return price;
}
