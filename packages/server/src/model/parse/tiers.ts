// 解析结果里的提示长度档：把同一型号的各档行（第一条是起始档）整理成满足不变量的 tiers。
import type { ModelPriceTier, UnitPrice } from '@tandem/protocol';
import { promptTierId, tiersProblem } from '../tiers.js';
import type { PartialEntry } from './cells.js';

/** 一条分档行：它覆盖的提示 token 区间与这一档的字段。 */
export interface TierItem {
  from: number;
  to?: number;
  entry: PartialEntry;
  text: string;
}

/** 一组单价：单价各项，不带型号名。 */
export function ratesOf(entry: PartialEntry): UnitPrice {
  return {
    input: entry.input!,
    output: entry.output!,
    ...(entry.cacheRead !== undefined ? { cacheRead: entry.cacheRead } : {}),
    ...(entry.cacheWrite5m !== undefined ? { cacheWrite5m: entry.cacheWrite5m } : {}),
    ...(entry.cacheWrite1h !== undefined ? { cacheWrite1h: entry.cacheWrite1h } : {}),
  };
}

function limitsOf(entry: PartialEntry): Pick<PartialEntry, 'maxOutputTokens' | 'contextWindow'> {
  return {
    ...(entry.maxOutputTokens !== undefined ? { maxOutputTokens: entry.maxOutputTokens } : {}),
    ...(entry.contextWindow !== undefined ? { contextWindow: entry.contextWindow } : {}),
  };
}

/**
 * 各档按起点排序后相邻两档首尾相接；页面列出的档位不满足不变量（不是从 0 开始、有缺口或重叠）
 * 时抛出「模型 X 的档位 …」，这条规则失败，不取其中一部分。
 * 最后一档在页面上写的上限（如「256k<Input<=1m」的 1m）不存：规格 MODEL-45 里最后一档的上限是
 * 模型的上下文长度，契约里最后一档没有 to。
 */
export function promptTiersOf(model: string, items: Array<{ from: number; to?: number; entry: PartialEntry }>): ModelPriceTier[] {
  const sorted = [...items].sort((left, right) => left.from - right.from);
  const tiers: ModelPriceTier[] = sorted.map((item, index) => {
    const next = sorted[index + 1];
    if (next && item.to !== undefined && item.to !== next.from) {
      throw new Error(`模型 ${model} 的档位 ${promptTierId(item.from)} 上限 ${item.to} 与下一档的起点 ${next.from} 不一致`);
    }
    const to = next ? next.from : undefined;
    return {
      kind: 'prompt',
      id: promptTierId(item.from),
      from: item.from,
      ...(to !== undefined ? { to } : {}),
      rates: ratesOf(item.entry),
    };
  });
  const problem = tiersProblem(tiers);
  if (problem) throw new Error(`模型 ${model} 的档位 ${problem}`);
  return tiers;
}

/** 把分档行并回结果：没有档位标记的那行是起始档；全是分档行时起点最小的那行是起始档。 */
export function withPromptTiers(rows: PartialEntry[], tiers: Map<string, TierItem[]>): PartialEntry[] {
  for (const [model, list] of tiers) {
    const plainIndex = rows.findIndex((row) => row.model === model);
    const base = plainIndex >= 0 ? rows.splice(plainIndex, 1)[0]! : undefined;
    if (!base && !list.length) throw new Error(`模型 ${model} 的分档行没有给出任何一档`);
    // 起始档给出最大输出与上下文长度：全是分档行时，起点最小的那一档就是起始档。
    const start = base ?? list.reduce((smallest, item) => (item.from < smallest.from ? item : smallest)).entry;
    const all = base ? [{ from: 0, entry: base }, ...list] : list;
    rows.push({ model, ...limitsOf(start), tiers: promptTiersOf(model, all) });
  }
  return rows;
}
