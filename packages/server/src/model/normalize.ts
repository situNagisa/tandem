// 数据文件的归一化：把任意形状整理成官方模型表的条目与厂商（不合法的那一条丢弃）。
import type {
  EffortProtocol,
  ModelEffortSpec,
  ModelPriceEntry,
  ModelPriceVendor,
  ReasoningEffort,
} from '@tandem/protocol';
import { EFFORT_LEVELS, PRICE_FIELDS } from './fields.js';
import { normalizeRules } from './rules.js';
import { cleanTiers, tiersProblem } from './tiers.js';

/** 合法的思考档位（MODEL-28）；任何一处不合法时整个 efforts 字段丢掉。 */
export function normalizeEfforts(raw: unknown): Partial<Record<EffortProtocol, ModelEffortSpec>> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Partial<Record<EffortProtocol, ModelEffortSpec>> = {};
  for (const [protocol, spec] of Object.entries(raw)) {
    if (protocol !== 'anthropic' && protocol !== 'openai') return undefined;
    const normalized = normalizeEffortSpec(spec);
    if (!normalized) return undefined;
    out[protocol] = normalized;
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeEffortSpec(raw: unknown): ModelEffortSpec | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const item = raw as Record<string, unknown>;
  if (!Array.isArray(item.levels) || !item.levels.length) return undefined;
  const levels: ReasoningEffort[] = [];
  for (const level of item.levels) {
    if (typeof level !== 'string' || !EFFORT_LEVELS.includes(level as ReasoningEffort)) return undefined;
    levels.push(level as ReasoningEffort);
  }
  const def = item.defaultEffort;
  if (def !== undefined && !levels.includes(def as ReasoningEffort)) return undefined;
  return { levels, ...(def !== undefined ? { defaultEffort: def as ReasoningEffort } : {}) };
}

/** 一条条目：要么有完整的无分档 input + output，要么有满足不变量的 tiers 且没有无分档字段。 */
export function normalizeEntry(raw: unknown): ModelPriceEntry | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const item = raw as Record<string, unknown>;
  const model = typeof item.model === 'string' ? item.model.trim().toLowerCase() : '';
  if (!model) return undefined;
  const out: ModelPriceEntry = { model };
  const written = PRICE_FIELDS.filter((key) => Number.isFinite(Number(item[key])) && item[key] !== undefined);
  if (item.tiers !== undefined) {
    if (written.length || tiersProblem(item.tiers)) return undefined;
    out.tiers = cleanTiers(item.tiers as NonNullable<ModelPriceEntry['tiers']>);
  } else {
    if (!written.includes('input') || !written.includes('output')) return undefined;
    for (const key of written) out[key] = Number(item[key]);
  }
  const maxOutput = Number(item.maxOutputTokens);
  if (Number.isInteger(maxOutput) && maxOutput > 0) out.maxOutputTokens = maxOutput;
  const context = Number(item.contextWindow);
  if (Number.isInteger(context) && context > 0) out.contextWindow = context;
  const efforts = normalizeEfforts(item.efforts);
  if (efforts) out.efforts = efforts;
  return out;
}

export function normalizeVendor(raw: unknown): ModelPriceVendor | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  const label = typeof item.label === 'string' ? item.label.trim() : '';
  const source = typeof item.source === 'string' ? item.source.trim() : '';
  if (!id || !label || !source) return undefined;
  const models = Array.isArray(item.models)
    ? item.models.map(normalizeEntry).filter((entry): entry is ModelPriceEntry => !!entry)
    : [];
  const rules = normalizeRules(item.rules);
  return {
    id,
    label,
    source,
    rules,
    ...(typeof item.updatedAt === 'string' ? { updatedAt: item.updatedAt } : {}),
    models,
  };
}
