// JSON 解析规则：按路径取数组，元素的键与官方模型表的字段同名（不认别名）。
import type { ModelPriceTier } from '@tandem/protocol';
import { modelNameFromText } from '../model-name.js';
import { cleanTiers, tiersProblem } from '../tiers.js';
import type { PartialEntry } from './cells.js';
import type { RuleRows, SkippedRow } from './table.js';

const NUMBER_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h'] as const;

export function parseJson(text: string, rulePath: string): RuleRows {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('响应不是有效的 JSON');
  }
  let list: unknown = data;
  for (const key of rulePath.split('.').filter(Boolean)) {
    if (!list || typeof list !== 'object') throw new Error(`path「${rulePath}」在响应里取不到数组`);
    list = (list as Record<string, unknown>)[key];
  }
  if (!Array.isArray(list)) throw new Error(`path「${rulePath}」不是数组`);
  const rows: PartialEntry[] = [];
  const skipped: SkippedRow[] = [];
  for (const item of list) {
    const text = JSON.stringify(item);
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      skipped.push({ text, reason: '不是对象' });
      continue;
    }
    const raw = item as Record<string, unknown>;
    const model = typeof raw.model === 'string' ? modelNameFromText(raw.model) : '';
    if (!model) {
      skipped.push({ text, reason: '缺少 model' });
      continue;
    }
    const entry: PartialEntry = { model };
    const problems: string[] = [];
    for (const key of NUMBER_FIELDS) {
      if (raw[key] === undefined) continue;
      const value = Number(raw[key]);
      if (!Number.isFinite(value) || value < 0) problems.push(`${key} 不是非负数`);
      else entry[key] = value;
    }
    for (const key of ['maxOutputTokens', 'contextWindow'] as const) {
      if (raw[key] === undefined) continue;
      const value = Number(raw[key]);
      if (!Number.isInteger(value) || value <= 0) problems.push(`${key} 不是正整数`);
      else entry[key] = value;
    }
    if (raw.tiers !== undefined) {
      const tiers = tiersProblem(raw.tiers);
      if (tiers) problems.push(`tiers 不满足不变量：${tiers}`);
      else if (NUMBER_FIELDS.some((key) => entry[key] !== undefined)) problems.push('有 tiers 时不应再有单价字段');
      else entry.tiers = cleanTiers(raw.tiers as ModelPriceTier[]);
    }
    if (problems.length) skipped.push({ text, reason: problems.join('；') });
    else rows.push(entry);
  }
  return { rows, skipped };
}
