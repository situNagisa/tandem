// 上下文长度的唯一入口：价格页手填值 → 官方模型表 → LiteLLM 汇总数据 → 内置演示模型表；
// 都没有就是未知（MODEL-23）。占用分母、自动压缩、压缩输入预算、交接判断、模型路由、能力接口与
// 会话快照都调用它（MODEL-25）。会话选了 200K 时取 200000 与来源值的较小者（MODEL-26）。
import { customEntryFor } from './lookup.js';
import { demoEntryFor } from './demo.js';
import { findEntry, litellmEntryFor } from './lookup.js';

export interface ContextWindow {
  contextWindow: number;
  source: 'custom' | 'official' | 'litellm' | 'demo';
}

/** 会话可以选择只用 200K 的上下文长度门槛（MODEL-26）。 */
export const NARROW_CONTEXT_WINDOW = 200_000;

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** 这个模型名的上下文长度与来源；四处都没有时为 undefined。 */
export function contextWindowFor(model: string): ContextWindow | undefined {
  const custom = customEntryFor(model)?.contextWindow;
  if (isPositiveInteger(custom)) return { contextWindow: custom, source: 'custom' };
  const official = findEntry(model)?.entry.contextWindow;
  if (isPositiveInteger(official)) return { contextWindow: official, source: 'official' };
  const litellm = litellmEntryFor(model)?.contextWindow;
  if (isPositiveInteger(litellm)) return { contextWindow: litellm, source: 'litellm' };
  const demo = demoEntryFor(model);
  if (demo) return { contextWindow: demo.contextWindow, source: 'demo' };
  return undefined;
}

/**
 * 会话实际用来计算的上下文长度：选了 200K 时取来源值与 200000 的较小者，其余取值用来源值。
 * 来源未知时为 undefined。
 */
export function effectiveContextWindowFor(model: string, narrowTo200k?: boolean): number | undefined {
  const resolved = contextWindowFor(model);
  if (!resolved) return undefined;
  return narrowTo200k === false
    ? Math.min(resolved.contextWindow, NARROW_CONTEXT_WINDOW)
    : resolved.contextWindow;
}

/** 未知上下文长度时这一轮的错误文字（MODEL-23）：模型在不在官方模型表里，两种补法各一句。 */
export function missingContextWindowMessage(model: string, inTable: boolean): string {
  return inTable
    ? `模型 ${model} 的上下文长度未知，无法发送请求。请到「模型价格」页为这个模型手填「上下文长度」。`
    : `模型 ${model} 的上下文长度未知，无法发送请求。它不在官方模型表里，请到「模型价格」页刷新对应厂商的官方数据；官方页面上没有这个型号时无法使用（「模型价格」页没有这一行，手填不到）。`;
}
