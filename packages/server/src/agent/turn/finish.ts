// 一轮的收尾：运行状态复位、运行意图清除、状态/未读/回合结束事件、待送达消息与 git 环境刷新；
// 以及 runTurn 返回给调用方的结果。
import type { ContentBlock } from '@tandem/protocol';
import type { TurnContext, TurnResult } from './context.js';
import { noteTurnEnd } from '../../model-routing.js';
import { finishRun } from '../../run-state.js';

export function endTurn(ctx: TurnContext): void {
  const { host, rec, rt } = ctx;
  if (ctx.errorText) ctx.errorText = ctx.redact(ctx.errorText);
  rt.running = false;
  rt.abort = undefined;
  rt.stepAbort = undefined;
  rt.steerRequested = false;
  rt.turnMessageId = undefined;
  // 本轮结束：清除运行意图（待送达的插队 / 排队消息另行落盘，随后由 drainQueue 发出）
  finishRun(host, rec);
  if (rec.autoRoute && ctx.routingSettings) {
    noteTurnEnd(rec, ctx.reason, host.routeBiasFor(rec), ctx.turnHadToolFailure);
  }
  host.setStatus(rec, ctx.reason === 'error' ? 'error' : 'idle');
  // 回合完成即未读；用户正在看时客户端会立刻调用 read 接口清除（多端同步）。
  if ((rec.depth ?? 0) === 0 && !rec.evalRun && ctx.reason !== 'interrupted') {
    rec.unread = true;
  }
  host.store.markDirty(rec.id, true);
  host.hub.broadcastSession(rec.id, {
    type: 'turn_end',
    sessionId: rec.id,
    reason: ctx.reason,
    ...(ctx.errorText ? { error: ctx.errorText } : {}),
  });
  host.broadcastSummary(rec);
  void host.drainQueue(rec.id);
  // 每轮结束刷新 git 环境（分支可能被工具切换过）
  void host.refreshEnv(rec.id);
}

export function turnResult(ctx: TurnContext): TurnResult {
  const lastText = lastAssistantText(ctx.rec);
  return {
    reason: ctx.reason,
    ...(ctx.errorText ? { error: ctx.errorText } : {}),
    ...(lastText ? { lastText } : {}),
    ...(ctx.turnMessageId ? { turnMessageId: ctx.turnMessageId } : {}),
  };
}

/** 最近一条包含文本的 assistant 消息内容（用于 Task 结果）。 */
function lastAssistantText(rec: TurnContext['rec']): string | undefined {
  for (let i = rec.messages.length - 1; i >= 0; i--) {
    const message = rec.messages[i]!;
    if (message.role !== 'assistant') continue;
    const text = message.content
      .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
    if (text) return text;
  }
  return undefined;
}
