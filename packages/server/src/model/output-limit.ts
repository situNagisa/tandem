// 单次输出上限的唯一入口：只来自分组里的设置（完全相同的模型名）、官方模型表里这个模型名的
// 最大输出，或官方没有公布最大输出时的全局默认值；表里没有这个模型、分组也没设置就是未知
// （MODEL-17）。显示与发送都调用它（MODEL-19）。
import type { ModelCapabilities } from '@tandem/protocol';
import { DEFAULT_MAX_OUTPUT_TOKENS } from './defaults.js';
import { findEntry } from './lookup.js';

export { DEFAULT_MAX_OUTPUT_TOKENS };

export interface OutputLimit {
  maxOutputTokens: number;
  source: 'group' | 'official' | 'default';
}

/** 不含分组设置时生效的上限与来源：官方模型表的值，或官方没有公布时的全局默认值。 */
export interface InheritedOutputLimit {
  maxOutputTokens: number;
  source: 'official' | 'default';
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** 官方模型表里这个模型名给出的上限与来源（与分组设置无关）；表里没有这个模型时为 undefined。 */
export function inheritedOutputLimitFor(model: string): InheritedOutputLimit | undefined {
  const entry = findEntry(model);
  if (!entry) return undefined;
  const official = entry.entry.maxOutputTokens;
  if (isPositiveInteger(official)) return { maxOutputTokens: official, source: 'official' };
  return { maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS, source: 'default' };
}

/** 模型能力按模型名合并后的覆盖（effectiveProfile 的结果）与模型名 → 单次输出上限。 */
export function outputLimitFor(
  model: string,
  capabilities?: Record<string, ModelCapabilities>,
): OutputLimit | undefined {
  const group = capabilities?.[model]?.maxOutputTokens;
  if (isPositiveInteger(group)) return { maxOutputTokens: group, source: 'group' };
  return inheritedOutputLimitFor(model);
}

/** 未知上限时这一轮的错误文字：写明模型名与两种补法（MODEL-17）。 */
export function missingOutputLimitMessage(model: string): string {
  return (
    `模型 ${model} 的单次输出上限未知，无法发送请求。` +
    '请到「模型价格」页刷新该厂商的官方数据，或在分组里为这个模型设置输出上限。'
  );
}
