// 刷新结果的合并与差异：新解析出的条目覆盖同名旧条目，页面没解析到的字段与旧型号保留；
// 差异按字段列出，供刷新前预览。
import type {
  ModelPriceChange,
  ModelPriceEntry,
  ModelPriceVendor,
  UnitPrice,
} from '@tandem/protocol';

/**
 * 合并刷新结果：只覆盖解析结果里出现的字段，`cacheWrite1h` / `longPrompt` 等页面没解析到的
 * 字段保留原值；页面没出现的旧型号整体保留，避免旧会话所用型号突然变成未知单价。
 */
export function mergeVendorModels(vendor: ModelPriceVendor, entries: ModelPriceEntry[]): ModelPriceEntry[] {
  const merged = vendor.models.map((entry) => ({ ...entry }));
  for (const entry of entries) {
    const index = merged.findIndex((item) => item.model === entry.model);
    if (index >= 0) merged[index] = { ...merged[index]!, ...entry };
    else merged.push(entry);
  }
  return merged;
}

const PRICE_FIELDS: Array<keyof UnitPrice> = ['input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h'];

export function diffVendor(vendor: ModelPriceVendor, next: ModelPriceEntry[]): ModelPriceChange[] {
  const changes: ModelPriceChange[] = [];
  const before = new Map(vendor.models.map((entry) => [entry.model, entry]));
  const after = new Map(next.map((entry) => [entry.model, entry]));
  for (const [model, entry] of after) {
    const prev = before.get(model);
    if (!prev) {
      changes.push({ model, status: 'added', after: entry, fields: PRICE_FIELDS.filter((key) => entry[key] !== undefined).map(String) });
      continue;
    }
    const fields = PRICE_FIELDS.filter((key) => prev[key] !== entry[key]).map(String);
    const longChanged = stableJson(prev.longPrompt ?? null) !== stableJson(entry.longPrompt ?? null);
    if (fields.length || longChanged) {
      changes.push({ model, status: 'changed', before: prev, after: entry, fields: longChanged ? [...fields, 'longPrompt'] : fields });
    }
  }
  return changes;
}

/** 与键顺序无关的 JSON（比较分段价时，解析顺序不同不算调价）。 */
function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(',')}}`;
}
