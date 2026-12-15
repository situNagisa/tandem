// 官方模型表的字段集合，以及比较字段值用的稳定序列化。
import type { EffortProtocol, ModelEffortSpec, ModelPriceTier, ReasoningEffort } from '@tandem/protocol';

/** 官方思考档位认的名字（MODEL-28），按从轻到重；不含「关」。 */
export const EFFORT_LEVELS: ReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const PRICE_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h'] as const;
export const FIELD_KEYS = [...PRICE_FIELDS, 'maxOutputTokens', 'contextWindow'] as const;

export interface TableEntryFields {
  model: string;
  /** 官方写明按协议分别收录的思考档位（MODEL-28）；解析结果里出现即覆盖合并。 */
  efforts?: Partial<Record<EffortProtocol, ModelEffortSpec>>;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite5m?: number;
  cacheWrite1h?: number;
  /** 分档单价（MODEL-44）：与无分档单价二选一。 */
  tiers?: ModelPriceTier[];
  maxOutputTokens?: number;
  contextWindow?: number;
}

export function hasAnyField(entry: TableEntryFields): boolean {
  return FIELD_KEYS.some((key) => entry[key] !== undefined) || !!entry.tiers?.length;
}

/** 与键顺序无关的 JSON（比较分档价时，解析顺序不同不算调价）。 */
export function stableJson(value: unknown): string {
  if (value === null || value === undefined || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(',')}}`;
}
