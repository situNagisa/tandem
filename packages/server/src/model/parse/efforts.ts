// 思考档位规则：页面写明档位发在哪个协议的字段上、列出哪些档位，套用到型号名匹配通配的型号。
// 与 text 规则一样，通配只匹配这次刷新里其它规则产出的型号，不看已收录的数据。
import type { EffortProtocol, ModelEffortSpec, ModelPriceRule, ReasoningEffort } from '@tandem/protocol';
import { EFFORT_LEVELS, stableJson } from '../fields.js';
import { wildcard, type PartialEntry } from './cells.js';
import type { RuleRows, SkippedRow } from './table.js';

type EffortsRule = Extract<ModelPriceRule, { type: 'efforts' }>;

type EffortsItem = EffortsRule['items'][number];

/** 档位列表里的连接词（`low, medium and high`、`low through max`），不算档位。 */
const CONNECTORS = new Set(['and', 'or', 'through', 'to']);

export function parseEffortsRule(text: string, rule: EffortsRule, models: Set<string>): RuleRows {
  const rows = new Map<string, PartialEntry>();
  const skipped: SkippedRow[] = [];
  rule.items.forEach((item, index) => {
    const itemName = `items 第 ${index + 1} 项（${item.protocol}）`;
    if (!new RegExp(item.field).test(text)) {
      throw new Error(`${itemName}的 field「${item.field}」在页面里没有匹配到：页面没写明档位发在这个字段上`);
    }
    const levels = levelsOf(text, item, itemName);
    const defaultEffort = defaultOf(text, item, levels, itemName);
    const matched = new Set<string>();
    for (const pattern of item.models) {
      const hit = [...models].filter((model) => wildcard(pattern).test(model));
      if (!hit.length) {
        throw new Error(`${itemName}的型号通配「${pattern}」没有匹配到这次刷新产出的型号`);
      }
      for (const model of hit) matched.add(model);
    }
    const spec: ModelEffortSpec = { levels, ...(defaultEffort ? { defaultEffort } : {}) };
    for (const model of matched) addEfforts(rows, item.protocol, spec, model, itemName);
  });
  return { rows: [...rows.values()], skipped };
}

/** 档位：第 1 个捕获组按分隔符切成词，去掉连接词；每个词都必须是六个档位名之一，去重保留第一次出现。 */
function levelsOf(text: string, item: EffortsItem, itemName: string): ReasoningEffort[] {
  const match = new RegExp(item.levels).exec(text);
  if (!match || match[1] === undefined) {
    throw new Error(`${itemName}的 levels「${item.levels}」在页面里没有匹配到（第 1 个捕获组是档位列表）`);
  }
  const levels: ReasoningEffort[] = [];
  for (const word of match[1].split(/[\s,/`"、]+/)) {
    if (!word || CONNECTORS.has(word)) continue;
    if (!EFFORT_LEVELS.includes(word as ReasoningEffort)) {
      throw new Error(
        `${itemName}列出的档位「${word}」不认（只认 ${EFFORT_LEVELS.join(' / ')}；原文：${match[1].trim()}）`,
      );
    }
    if (!levels.includes(word as ReasoningEffort)) levels.push(word as ReasoningEffort);
  }
  if (!levels.length) throw new Error(`${itemName}的 levels 没有列出任何档位（原文：${match[1].trim()}）`);
  return levels;
}

/** 默认档：第 1 个捕获组，必须是档位之一。 */
function defaultOf(
  text: string,
  item: EffortsItem,
  levels: ReasoningEffort[],
  itemName: string,
): ReasoningEffort | undefined {
  if (!item.default) return undefined;
  const match = new RegExp(item.default).exec(text);
  if (!match) throw new Error(`${itemName}的 default「${item.default}」在页面里没有匹配到`);
  const value = (match[1] ?? '').trim();
  if (!levels.includes(value as ReasoningEffort)) {
    throw new Error(`${itemName}的默认档「${value}」不在档位里（${levels.join(' / ')}）`);
  }
  return value as ReasoningEffort;
}

function addEfforts(
  rows: Map<string, PartialEntry>,
  protocol: EffortProtocol,
  spec: ModelEffortSpec,
  model: string,
  itemName: string,
): void {
  const entry = rows.get(model) ?? { model };
  const previous = entry.efforts?.[protocol];
  if (previous && stableJson(previous) !== stableJson(spec)) {
    throw new Error(
      `${itemName}给型号 ${model} 的 ${protocol} 档位给出了不同值（${previous.levels.join(' / ')} / ${spec.levels.join(' / ')}）`,
    );
  }
  entry.efforts = { ...entry.efforts, [protocol]: spec };
  rows.set(model, entry);
}
