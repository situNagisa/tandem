// 单次输出上限的唯一入口：只来自分组里的设置（完全相同的模型名），或官方模型表里这个模型名的
// 最大输出；两处都没有就是未知（MODEL-17）。显示与发送都调用它（MODEL-19）。
import type { ModelCapabilities } from '@tandem/protocol';
import { findEntry } from './lookup.js';

export interface OutputLimit {
  maxOutputTokens: number;
  source: 'group' | 'official';
}

/** 模型能力按模型名合并后的覆盖（effectiveProfile 的结果）与模型名 → 单次输出上限。 */
export function outputLimitFor(
  model: string,
  capabilities?: Record<string, ModelCapabilities>,
): OutputLimit | undefined {
  const group = capabilities?.[model]?.maxOutputTokens;
  if (typeof group === 'number' && Number.isInteger(group) && group > 0) {
    return { maxOutputTokens: group, source: 'group' };
  }
  const official = findEntry(model)?.entry.maxOutputTokens;
  if (typeof official === 'number' && Number.isInteger(official) && official > 0) {
    return { maxOutputTokens: official, source: 'official' };
  }
  return undefined;
}

/** 官方模型表里这个模型名的最大输出（与分组设置无关）；表里没有时为 undefined。 */
export function officialMaxOutputTokensFor(model: string): number | undefined {
  const official = findEntry(model)?.entry.maxOutputTokens;
  return typeof official === 'number' && Number.isInteger(official) && official > 0 ? official : undefined;
}

/** 未知上限时这一轮的错误文字：写明模型名与两种补法（MODEL-17）。 */
export function missingOutputLimitMessage(model: string): string {
  return (
    `模型 ${model} 的单次输出上限未知，无法发送请求。` +
    '请到「模型价格」页刷新该厂商的官方数据，或在分组里为这个模型设置输出上限。'
  );
}
