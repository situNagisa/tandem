// JSON 解析规则：响应里按路径取价格数组，每个元素是 { model, input, output, … }。
import type { ModelPriceEntry } from '@tandem/protocol';
import { normalizeEntry } from '../normalize.js';

export function parseJson(text: string, rulePath?: string): ModelPriceEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('响应不是有效的 JSON');
  }
  let list: unknown = data;
  for (const key of (rulePath || '').split('.').filter(Boolean)) {
    if (!list || typeof list !== 'object') return [];
    list = (list as Record<string, unknown>)[key];
  }
  if (!Array.isArray(list)) throw new Error('响应里没有价格数组，请检查解析规则');
  return list
    .map((item) => {
      if (!item || typeof item !== 'object') return undefined;
      const raw = item as Record<string, unknown>;
      return normalizeEntry({
        model: raw.model ?? raw.id,
        input: raw.input,
        output: raw.output,
        cacheRead: raw.cacheRead,
        cacheWrite5m: raw.cacheWrite5m ?? raw.cacheWrite,
        cacheWrite1h: raw.cacheWrite1h,
      });
    })
    .filter((entry): entry is ModelPriceEntry => !!entry);
}
