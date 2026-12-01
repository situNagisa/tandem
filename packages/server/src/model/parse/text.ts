// 正文句子的解析规则：每项用 pattern 的第 1 个捕获组取一个数，套用到型号名匹配通配的型号。
// 通配只匹配这次刷新里其它规则产出的型号，不看已收录的数据。
import type { ModelPriceRule, ModelTableField } from '@tandem/protocol';
import { priceOf, tokenCountOf, type PartialEntry } from './cells.js';
import type { RuleRows, SkippedRow } from './table.js';

type TextRule = Extract<ModelPriceRule, { type: 'text' }>;

export function parseTextRule(text: string, rule: TextRule, models: Set<string>): RuleRows {
  const rows = new Map<string, PartialEntry>();
  const skipped: SkippedRow[] = [];
  rule.items.forEach((item, index) => {
    const itemName = `items 第 ${index + 1} 项（${item.field}）`;
    const match = new RegExp(item.pattern).exec(text);
    if (!match) throw new Error(`${itemName}在页面里没有匹配到：${item.pattern}`);
    const value = valueOf(item.field, match[1] ?? '');
    if (value === undefined) {
      throw new Error(`${itemName}取不出数值（原文：${match[1] ?? ''}）`);
    }
    const matched = [...models].filter((model) => wildcard(item.models).test(model));
    if (!matched.length) {
      throw new Error(`${itemName}的型号通配「${item.models}」没有匹配到这次刷新产出的型号`);
    }
    for (const model of matched) {
      const entry = rows.get(model) ?? { model };
      const key = item.field === 'cacheWrite' ? 'cacheWrite5m' : item.field;
      if (entry[key] !== undefined && entry[key] !== value) {
        throw new Error(`${itemName}给型号 ${model} 的 ${item.field} 给出了不同值（${entry[key]} / ${value}）`);
      }
      entry[key] = value;
      rows.set(model, entry);
    }
  });
  return { rows: [...rows.values()], skipped };
}

function valueOf(field: ModelTableField, raw: string): number | undefined {
  if (field === 'maxOutputTokens' || field === 'contextWindow') return tokenCountOf(raw).value;
  return priceOf(raw);
}

/** 型号名通配：`*` 匹配任意字符，其余字符按字面匹配。 */
function wildcard(pattern: string): RegExp {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${source}$`, 'i');
}
