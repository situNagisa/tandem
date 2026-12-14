// 上下文长度的唯一入口：只来自分组里的设置（完全相同的模型名），或官方模型表里这个模型名的
// 上下文长度；两处都没有就是未知（MODEL-23）。占用分母、自动压缩、压缩输入预算、交接判断、
// 模型路由、能力接口与会话快照都调用它（MODEL-25）。会话选了只用 200K 时取 200000 与来源值的
// 较小者（MODEL-26）。
import type { ModelCapabilities } from '@tandem/protocol';
import { findEntry } from './lookup.js';

export interface ContextWindow {
  contextWindow: number;
  source: 'group' | 'official' | 'litellm';
}

/** 不含分组设置时生效的上下文长度与来源。 */
export interface InheritedContextWindow {
  contextWindow: number;
  source: 'official' | 'litellm';
}

/** 会话可以选择只用 200K 的上下文长度门槛（MODEL-26）。 */
export const NARROW_CONTEXT_WINDOW = 200_000;

/** 模型能力按模型名合并后的覆盖（effectiveProfile 的结果）与模型名 → 上下文长度与来源。 */
export function contextWindowFor(
  model: string,
  capabilities?: Record<string, ModelCapabilities>,
): ContextWindow | undefined {
  const group = capabilities?.[model]?.contextWindow;
  if (typeof group === 'number' && Number.isInteger(group) && group > 0) {
    return { contextWindow: group, source: 'group' };
  }
  return inheritedContextWindowFor(model);
}

/** 不含分组设置时生效的上下文长度与来源；官方模型表里没有这个模型时为 undefined。 */
export function inheritedContextWindowFor(model: string): InheritedContextWindow | undefined {
  const official = findEntry(model)?.entry.contextWindow;
  if (typeof official === 'number' && Number.isInteger(official) && official > 0) {
    return { contextWindow: official, source: 'official' };
  }
  return undefined;
}

/**
 * 会话实际用来计算的上下文长度：选了只用 200K 时取来源值与 200000 的较小者，其余取值用来源值。
 * 来源未知时为 undefined。
 */
export function effectiveContextWindowFor(
  model: string,
  capabilities?: Record<string, ModelCapabilities>,
  narrowTo200k?: boolean,
): number | undefined {
  const resolved = contextWindowFor(model, capabilities);
  if (!resolved) return undefined;
  return narrowTo200k === false
    ? Math.min(resolved.contextWindow, NARROW_CONTEXT_WINDOW)
    : resolved.contextWindow;
}

/** 未知上下文长度时这一轮的错误文字：写明模型名与两种补法（MODEL-23）。 */
export function missingContextWindowMessage(model: string): string {
  return (
    `模型 ${model} 的上下文长度未知，无法发送请求。` +
    '请到「模型价格」页刷新该厂商的官方数据，或在分组里为这个模型设置上下文长度。'
  );
}
