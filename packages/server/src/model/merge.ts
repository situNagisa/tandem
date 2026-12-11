// 多条规则的结果按模型名合并（后面的规则补充前面没有的字段；同字段不同值即失败），
// 与已收录数据合并，并给出刷新预览的差异。
import type {
  EffortProtocol,
  ModelEffortSpec,
  ModelPriceChange,
  ModelPriceEntry,
  ModelPriceVendor,
} from '@tandem/protocol';
import { FIELD_KEYS, stableJson } from './fields.js';
import type { PartialEntry } from './parse/cells.js';
import type { SkippedRow } from './parse/table.js';

export interface RuleOutcome {
  rule: number;
  rows: PartialEntry[];
  skipped: SkippedRow[];
}

export interface CombinedRows {
  models: ModelPriceEntry[];
  skipped: Array<{ rule: number; text: string; reason: string; kind?: 'missing-label' }>;
}

/** 各条规则的结果按模型名合并；仍没有输入或输出单价的模型进 skipped。 */
export function combineRules(outcomes: RuleOutcome[]): CombinedRows {
  const merged = new Map<string, { entry: PartialEntry; rule: number }>();
  const skipped: CombinedRows['skipped'] = [];
  for (const outcome of outcomes) {
    for (const row of outcome.skipped) skipped.push({ rule: outcome.rule, ...row });
    for (const row of outcome.rows) {
      const current = merged.get(row.model);
      if (!current) {
        merged.set(row.model, { entry: { ...row }, rule: outcome.rule });
        continue;
      }
      for (const key of FIELD_KEYS) {
        const next = row[key];
        if (next === undefined) continue;
        const previous = current.entry[key];
        if (previous === undefined) current.entry[key] = next;
        else if (previous !== next) {
          throw new Error(
            `模型 ${row.model} 的 ${key} 在不同规则里给出不同值（${previous} / ${next}）`,
          );
        }
      }
      if (row.longPrompt) {
        const previous = current.entry.longPrompt;
        if (!previous) current.entry.longPrompt = row.longPrompt;
        else if (stableJson(previous) !== stableJson(row.longPrompt)) {
          throw new Error(`模型 ${row.model} 的 longPrompt 在不同规则里给出不同值`);
        }
      }
      if (row.efforts) {
        // 按协议合并：不同规则可以各给一种协议（如 Anthropic / OpenAI 两个页），同一种协议不同值即失败。
        const efforts = { ...current.entry.efforts };
        for (const [protocol, spec] of Object.entries(row.efforts) as Array<[EffortProtocol, ModelEffortSpec]>) {
          const previous = efforts[protocol];
          if (previous && stableJson(previous) !== stableJson(spec)) {
            throw new Error(`模型 ${row.model} 的 ${protocol} 思考档位在不同规则里给出不同值`);
          }
          efforts[protocol] = spec;
        }
        current.entry.efforts = efforts;
      }
    }
  }
  const models: ModelPriceEntry[] = [];
  for (const { entry, rule } of merged.values()) {
    if (entry.input === undefined || entry.output === undefined) {
      skipped.push({ rule, text: entry.model, reason: '没有单价（input / output）' });
      continue;
    }
    models.push(toEntry(entry));
  }
  return { models, skipped };
}

function toEntry(entry: PartialEntry): ModelPriceEntry {
  const out: ModelPriceEntry = { model: entry.model, input: entry.input!, output: entry.output! };
  if (entry.cacheRead !== undefined) out.cacheRead = entry.cacheRead;
  if (entry.cacheWrite5m !== undefined) out.cacheWrite5m = entry.cacheWrite5m;
  if (entry.cacheWrite1h !== undefined) out.cacheWrite1h = entry.cacheWrite1h;
  if (entry.maxOutputTokens !== undefined) out.maxOutputTokens = entry.maxOutputTokens;
  if (entry.contextWindow !== undefined) out.contextWindow = entry.contextWindow;
  if (entry.longPrompt) out.longPrompt = entry.longPrompt;
  if (entry.efforts) out.efforts = entry.efforts;
  return out;
}

/**
 * 与已收录的数据合并：只覆盖解析结果里出现的字段，页面没解析到的字段保留原值；
 * 页面没出现的旧型号整体保留，避免旧会话所用型号突然变成未知单价。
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

export function diffVendor(vendor: ModelPriceVendor, next: ModelPriceEntry[]): ModelPriceChange[] {
  const changes: ModelPriceChange[] = [];
  const before = new Map(vendor.models.map((entry) => [entry.model, entry]));
  const after = new Map(next.map((entry) => [entry.model, entry]));
  for (const [model, entry] of after) {
    const prev = before.get(model);
    if (!prev) {
      const added = FIELD_KEYS.filter((key) => entry[key] !== undefined).map(String);
      if (entry.efforts) added.push('efforts');
      changes.push({ model, status: 'added', after: entry, fields: added });
      continue;
    }
    const fields = FIELD_KEYS.filter((key) => prev[key] !== entry[key]).map(String);
    if (stableJson(prev.efforts ?? null) !== stableJson(entry.efforts ?? null)) fields.push('efforts');
    const longChanged = stableJson(prev.longPrompt ?? null) !== stableJson(entry.longPrompt ?? null);
    if (fields.length || longChanged) {
      changes.push({ model, status: 'changed', before: prev, after: entry, fields: longChanged ? [...fields, 'longPrompt'] : fields });
    }
  }
  return changes;
}
