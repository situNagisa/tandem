// 一轮的统计：这一轮里模型请求的用量与耗时、目前占用的上下文，以及该轮派出的子代理用量。
// 前端只显示，不自己按轮汇总。
import type { Message, TurnStats, Usage } from '@tandem/protocol';
import { estimateMessageTokens } from '../util/tokens.js';

/** 一个子代理会话的用量摘要（用量按该会话的助手消息汇总）。 */
export interface TurnSubagent {
  id: string;
  /** 派发它的会话。 */
  parentId?: string;
  /** 派发它的 Task 工具 tool_use id。 */
  parentToolUseId?: string;
  /** 该会话里助手消息的用量之和；没有带用量的回复时 undefined。 */
  usage?: Usage;
}

/** 取全部子代理会话（含孙代理）；只在需要时调用。 */
export type SubagentLookup = () => readonly TurnSubagent[];

export interface TurnStatsOptions {
  /** 当前会话 id：只并入 parentId 为本会话的子代理。 */
  sessionId?: string;
  /** 子代理会话的用量摘要。 */
  subagents?: SubagentLookup;
}

/** 一组消息里助手消息的用量之和；没有任何一条带用量时 undefined。 */
export function assistantUsageOf(messages: readonly Message[]): Usage | undefined {
  const acc = newUsageAccumulator();
  for (const message of messages) {
    if (message.role === 'assistant') addUsage(acc, message.usage);
  }
  return acc.hasUsage ? buildUsage(acc) : undefined;
}

interface UsageAccumulator {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  hasUsage: boolean;
  hasCost: boolean;
}

function newUsageAccumulator(): UsageAccumulator {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    hasUsage: false,
    hasCost: false,
  };
}

function addUsage(acc: UsageAccumulator, usage: Usage | undefined): void {
  if (!usage) return;
  acc.hasUsage = true;
  acc.inputTokens += usage.inputTokens || 0;
  acc.outputTokens += usage.outputTokens || 0;
  acc.cacheReadTokens += usage.cacheReadTokens || 0;
  acc.cacheWriteTokens += usage.cacheWriteTokens || 0;
  if (typeof usage.costUsd === 'number' && Number.isFinite(usage.costUsd)) {
    acc.costUsd += usage.costUsd;
    acc.hasCost = true;
  }
}

function buildUsage(acc: UsageAccumulator): Usage {
  return {
    inputTokens: acc.inputTokens,
    outputTokens: acc.outputTokens,
    cacheReadTokens: acc.cacheReadTokens,
    cacheWriteTokens: acc.cacheWriteTokens,
    ...(acc.hasCost ? { costUsd: acc.costUsd } : {}),
  };
}

/** 这一轮里助手发出的 Task 工具调用的 id。 */
function taskCallIds(messages: readonly Message[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const block of message.content) {
      if (block.type === 'tool_use' && block.name === 'Task') ids.add(block.id);
    }
  }
  return ids;
}

/** 递归并入一个子代理会话及其所有后代的用量。 */
function addSubagentUsage(
  sub: TurnSubagent,
  all: readonly TurnSubagent[],
  acc: UsageAccumulator,
  seen: Set<string>,
): void {
  if (seen.has(sub.id)) return;
  seen.add(sub.id);
  addUsage(acc, sub.usage);
  for (const child of all) {
    if (child.parentId === sub.id) addSubagentUsage(child, all, acc, seen);
  }
}

/** 这一轮的统计。 */
export function turnStats(messages: readonly Message[], options: TurnStatsOptions = {}): TurnStats {
  const acc = newUsageAccumulator();
  let contextTokens = 0;
  let durationMs = 0;
  let toolDurationMs = 0;
  let firstTokenMs: number | undefined;
  for (const message of messages) {
    contextTokens += estimateMessageTokens(message);
    if (message.role === 'assistant') {
      addUsage(acc, message.usage);
      if (typeof message.durationMs === 'number' && message.durationMs > 0) {
        durationMs += message.durationMs;
      }
      if (firstTokenMs === undefined && typeof message.ttftMs === 'number' && message.ttftMs >= 0) {
        firstTokenMs = message.ttftMs;
      }
    }
    if (typeof message.toolDurationMs === 'number' && message.toolDurationMs > 0) {
      toolDurationMs += message.toolDurationMs;
    }
  }

  const dispatched = taskCallIds(messages);
  let subagents = false;
  const { sessionId, subagents: lookup } = options;
  if (dispatched.size > 0 && sessionId && lookup) {
    const all = lookup();
    const used = new Set<string>();
    for (const sub of all) {
      if (sub.parentId !== sessionId || !sub.parentToolUseId || !dispatched.has(sub.parentToolUseId)) continue;
      subagents = true;
      addSubagentUsage(sub, all, acc, used);
    }
  }

  return {
    contextTokens,
    ...(acc.hasUsage ? { usage: buildUsage(acc) } : {}),
    ...(subagents ? { subagents: true } : {}),
    ...(durationMs > 0 ? { durationMs } : {}),
    ...(toolDurationMs > 0 ? { toolDurationMs } : {}),
    ...(firstTokenMs !== undefined ? { firstTokenMs } : {}),
  };
}
