// 数据文件的合法性：这个文件只由本进程写出（写入时已校验），读到的任何不合法内容都按
// MODEL-21 处理——原文件改名保留、按快照重建，并写明第一处不合法的地方。
import type { ReasoningEffort } from '@tandem/protocol';
import { EFFORT_LEVELS, PRICE_FIELDS } from './fields.js';
import { isValidModelName } from './model-name.js';
import { parseRules } from './rules.js';
import { tiersProblem } from './tiers.js';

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
  const written = PRICE_FIELDS.filter((key) => entry[key] !== undefined);
  for (const key of written) {
    if (typeof entry[key] !== 'number' || !Number.isFinite(entry[key])) return `${key} 不是数字`;
  }
  if (entry.tiers !== undefined) {
    if (written.length) return `有 tiers 时不应再有单价字段（${written.join(' / ')}）`;
    const tiers = tiersProblem(entry.tiers);
    if (tiers) return `档位不满足不变量：${tiers}`;
  } else if (entry.input === undefined || entry.output === undefined) {
    return `缺少 ${entry.input === undefined ? 'input' : 'output'}（无分档单价要 input 与 output 齐全，分档要写 tiers）`;
  }
  for (const key of ['maxOutputTokens', 'contextWindow'] as const) {
    if (entry[key] !== undefined) {
      if (!Number.isInteger(entry[key]) || (entry[key] as number) <= 0) return `${key} 不是正整数`;
    }
  }
  return effortsProblem(entry.efforts);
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
