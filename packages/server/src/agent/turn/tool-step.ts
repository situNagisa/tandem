// 一步的工具执行：按原顺序执行本步的工具调用，配成 tool_result 消息追加进会话，
// 结束或中断后送达插队消息。
import { randomUUID } from 'node:crypto';
import type { ContentBlock, Message } from '@tandem/protocol';
import type { TurnContext } from './context.js';
import type { StepSignals } from './step.js';
import type { ToolUse } from './tools.js';
import { executeToolUses } from './tools.js';
import { noteToolFailure } from '../../model-routing.js';
import { broadcastMessageEnd, broadcastMessageStart } from '../../host/commands.js';
import { deliverSteerMessages } from '../../host/turns.js';
import { noteMessageCompleted } from '../../run-state.js';
import { toolTiming } from '../timing.js';
import { hasPendingSteer, pendingSteerIndex } from './steer.js';
import { TOOL_NOT_EXECUTED } from './notices.js';

export async function runToolStep(
  ctx: TurnContext,
  toolUses: ToolUse[],
  activeToolUses: ToolUse[],
  deletedTaskResults: Map<string, ContentBlock>,
  step: StepSignals,
): Promise<'continue' | 'break'> {
  const { host, rec, abort } = ctx;
  const { executed, durationMs } = await executeActiveTools(ctx, activeToolUses, step.signal);
  const resultBlocks = pairToolResults(ctx.reason, toolUses, deletedTaskResults, executed);
  if (rec.autoRoute && ctx.reason !== 'interrupted') {
    if (noteToolFailure(rec, resultBlocks)) ctx.turnHadToolFailure = true;
  }
  appendToolMessage(ctx, resultBlocks, durationMs);

  if (ctx.reason === 'interrupted' || abort.signal.aborted) {
    ctx.reason = 'interrupted';
    return 'break';
  }
  // 这一步结束、下一次请求之前送达插队消息（本步的工具结果已追加）；「立即插队」同一轮继续
  if (step.cancelled() || hasPendingSteer(rec)) deliverSteerMessages(host, rec);
  return 'continue';
}

async function executeActiveTools(
  ctx: TurnContext,
  activeToolUses: ToolUse[],
  signal: AbortSignal,
): Promise<{ executed: ContentBlock[]; durationMs?: number }> {
  if (ctx.reason === 'interrupted' || activeToolUses.length === 0) return { executed: [] };
  const toolStartedAt = Date.now();
  const executed = await executeToolUses(
    { host: ctx.host, rec: ctx.rec, hookEntries: ctx.hookEntries, redact: ctx.redact },
    activeToolUses,
    signal,
  );
  return { executed, durationMs: toolTiming(toolStartedAt) };
}

/** 每个 tool_use 都有配对的 tool_result：用户删除的子任务、实际执行结果，其余记为未执行。 */
function pairToolResults(
  reason: TurnContext['reason'],
  toolUses: ToolUse[],
  deletedTaskResults: Map<string, ContentBlock>,
  executed: ContentBlock[],
): ContentBlock[] {
  if (reason === 'interrupted') {
    return toolUses.map<ContentBlock>((t) => ({
      type: 'tool_result',
      toolUseId: t.id,
      content: '用户中断',
      isError: true,
    }));
  }
  const executedById = new Map(
    executed
      .filter((block): block is Extract<ContentBlock, { type: 'tool_result' }> => block.type === 'tool_result')
      .map((block) => [block.toolUseId, block]),
  );
  return toolUses.map((tool) => pairedResult(tool, deletedTaskResults, executedById));
}

function pairedResult(
  tool: ToolUse,
  deletedTaskResults: Map<string, ContentBlock>,
  executedById: Map<string, ContentBlock>,
): ContentBlock {
  const deleted = deletedTaskResults.get(tool.id);
  if (deleted !== undefined) return deleted;
  const executed = executedById.get(tool.id);
  if (executed !== undefined) return executed;
  return { type: 'tool_result', toolUseId: tool.id, content: TOOL_NOT_EXECUTED, isError: true };
}

function appendToolMessage(
  ctx: TurnContext,
  resultBlocks: ContentBlock[],
  durationMs: number | undefined,
): void {
  const { host, rec } = ctx;
  const toolMessage: Message = {
    id: randomUUID(),
    role: 'user',
    content: resultBlocks,
    createdAt: Date.now(),
    ...(durationMs !== undefined ? { toolDurationMs: durationMs } : {}),
  };
  // 工具结果排在待送达的插队消息之前：下一次请求里 tool_result 在前、插队文本紧随其后
  const pendingIndex = pendingSteerIndex(rec);
  if (pendingIndex >= 0) rec.messages.splice(pendingIndex, 0, toolMessage);
  else rec.messages.push(toolMessage);
  broadcastMessageStart(host, rec, toolMessage);
  broadcastMessageEnd(host, rec, toolMessage);
  host.store.markDirty(rec.id, true);
  host.broadcastSummary(rec);
  noteMessageCompleted(host, rec, toolMessage.id, 'model');
}
