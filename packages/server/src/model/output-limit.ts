// 单次输出上限的唯一入口：价格页手填值 → 官方模型表 → LiteLLM 汇总数据 → 内置演示模型表；
// 都没有就是未知（MODEL-17）。显示与发送都调用它（MODEL-19）。
import { customEntryFor } from './lookup.js';
import { demoEntryFor } from './demo.js';
import { findEntry, litellmEntryFor } from './lookup.js';

export interface OutputLimit {
  maxOutputTokens: number;
  source: 'custom' | 'official' | 'litellm' | 'demo';
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** 这个模型名的单次输出上限与来源；四处都没有时为 undefined（不能发送，没有全局默认值）。 */
export function outputLimitFor(model: string): OutputLimit | undefined {
  const custom = customEntryFor(model)?.maxOutputTokens;
  if (isPositiveInteger(custom)) return { maxOutputTokens: custom, source: 'custom' };
  const official = findEntry(model)?.entry.maxOutputTokens;
  if (isPositiveInteger(official)) return { maxOutputTokens: official, source: 'official' };
  const litellm = litellmEntryFor(model)?.maxOutputTokens;
  if (isPositiveInteger(litellm)) return { maxOutputTokens: litellm, source: 'litellm' };
  const demo = demoEntryFor(model);
  if (demo) return { maxOutputTokens: demo.maxOutputTokens, source: 'demo' };
  return undefined;
}

/** 未知上限时这一轮的错误文字（MODEL-17）：模型在不在官方模型表里，两种补法各一句。 */
export function missingOutputLimitMessage(model: string, inTable: boolean): string {
  return inTable
    ? `模型 ${model} 的单次输出上限未知，无法发送请求。请到「模型价格」页为这个模型手填「最大输出」。`
    : `模型 ${model} 的单次输出上限未知，无法发送请求。它不在官方模型表里，请到「模型价格」页刷新对应厂商的官方数据；官方页面上没有这个型号时无法使用（「模型价格」页没有这一行，手填不到）。`;
}
