// 数据文件的合法性：这个文件只由本进程写出（写入时已校验），读到的任何不合法内容都按
// MODEL-21 处理——原文件改名保留、按快照重建，并写明第一处不合法的地方。
import type { ReasoningEffort } from '@tandem/protocol';
import { EFFORT_LEVELS } from './fields.js';
import { isValidModelName } from './model-name.js';
import { parseRules } from './rules.js';

const NUMBER_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h'] as const;

/** 返回第一处不合法的问题描述；全部合法时返回 undefined。 */
export function dataFileProblem(raw: unknown): string | undefined {
  if (!Array.isArray(raw)) return 'vendors 不是数组';
  for (const [index, item] of raw.entries()) {
    const vendor = item as Record<string, unknown>;
    if (!vendor || typeof vendor !== 'object' || Array.isArray(vendor)) return `第 ${index + 1} 个厂商不是对象`;
    const id = typeof vendor.id === 'string' ? vendor.id.trim() : '';
    const label = typeof vendor.label === 'string' ? vendor.label.trim() : '';
    if (!id) return `第 ${index + 1} 个厂商缺少 id`;
    if (!label) return `厂商「${id}」缺少 label`;
    if (typeof vendor.source !== 'string' || !vendor.source.trim()) return `厂商「${id}」缺少 source`;
    try {
      parseRules(vendor.rules);
    } catch (err) {
      return `厂商「${id}」：${(err as Error).message}`;
    }
    if (!Array.isArray(vendor.models)) return `厂商「${id}」的 models 不是数组`;
    for (const [modelIndex, entry] of vendor.models.entries()) {
      const problem = entryProblem(entry);
      if (problem) return `厂商「${id}」的第 ${modelIndex + 1} 个模型：${problem}`;
    }
  }
  return undefined;
}

function entryProblem(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '不是对象';
  const entry = raw as Record<string, unknown>;
  const model = typeof entry.model === 'string' ? entry.model.trim() : '';
  if (!model) return '缺少 model';
  if (!isValidModelName(model)) return `模型名不合法：${model}`;
  for (const key of NUMBER_FIELDS) {
    if (entry[key] === undefined) {
      if (key === 'input' || key === 'output') return `缺少 ${key}`;
      continue;
    }
    if (typeof entry[key] !== 'number' || !Number.isFinite(entry[key])) return `${key} 不是数字`;
  }
  for (const key of ['maxOutputTokens', 'contextWindow'] as const) {
    if (entry[key] !== undefined) {
      if (!Number.isInteger(entry[key]) || (entry[key] as number) <= 0) return `${key} 不是正整数`;
    }
  }
  const efforts = effortsProblem(entry.efforts);
  if (efforts) return efforts;
  const long = entry.longPrompt;
  if (long !== undefined) {
    if (!long || typeof long !== 'object' || Array.isArray(long)) return 'longPrompt 不是对象';
    const tier = long as Record<string, unknown>;
    if (typeof tier.threshold !== 'number' || !Number.isFinite(tier.threshold)) return 'longPrompt 缺少 threshold';
    const rates = tier.rates as Record<string, unknown> | undefined;
    if (!rates || typeof rates !== 'object') return 'longPrompt 缺少 rates';
    for (const key of NUMBER_FIELDS) {
      if (rates[key] !== undefined && (typeof rates[key] !== 'number' || !Number.isFinite(rates[key]))) {
        return `longPrompt.rates.${key} 不是数字`;
      }
    }
  }
  return undefined;
}

/** 思考档位的形状：协议只有 anthropic / openai；levels 非空且都是六个名字；defaultEffort 在 levels 里。 */
function effortsProblem(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'efforts 不是对象';
  for (const [protocol, spec] of Object.entries(raw)) {
    if (protocol !== 'anthropic' && protocol !== 'openai') {
      return `efforts 的协议「${protocol}」不是 anthropic / openai`;
    }
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return `efforts.${protocol} 不是对象`;
    const item = spec as Record<string, unknown>;
    if (!Array.isArray(item.levels) || !item.levels.length) return `efforts.${protocol} 的 levels 需要是非空数组`;
    for (const level of item.levels) {
      if (typeof level !== 'string' || !EFFORT_LEVELS.includes(level as ReasoningEffort)) {
        return `efforts.${protocol} 的档位「${String(level)}」不认（只认 ${EFFORT_LEVELS.join(' / ')}）`;
      }
    }
    if (item.defaultEffort !== undefined && !item.levels.includes(item.defaultEffort)) {
      return `efforts.${protocol} 的 defaultEffort「${String(item.defaultEffort)}」不在 levels 里`;
    }
  }
  return undefined;
}
