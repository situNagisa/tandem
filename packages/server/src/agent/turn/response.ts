// 一次模型请求结束后的处理：耗时与用量落账、最终消息下发、插队中断、上限/思考参数纠正提示、
// 预算观察、输出被截断与请求失败时的配对 tool_result。
import { randomUUID } from 'node:crypto';
import type { ContentBlock, Message } from '@tandem/protocol';
import type { TurnContext } from './context.js';
import type { RequestTarget } from './route.js';
import type { RequestState } from './request-build.js';
import type { StepSignals } from './step.js';
import { truncatedByLimit } from '../../providers/output-limit.js';
import { costOfUsage, priceForModel } from '../../usage.js';
import { routingSettingsOf, recordRouteSavings } from '../../model-routing.js';
import { broadcastMessageEnd, broadcastMessageStart } from '../../host/commands.js';
import { deliverSteerMessages } from '../../host/turns.js';
import { noteMessageCompleted } from '../../run-state.js';
import { pendingSteerIndex } from './steer.js';
import { requestTiming } from '../timing.js';

/** 请求结束后的落账与下发；`continue` 表示本轮继续下一步，`break` 表示结束本轮。 */
export async function settleResponse(
  ctx: TurnContext,
  target: RequestTarget,
  state: RequestState,
  step: StepSignals,
): Promise<'continue' | 'break' | 'fallThrough'> {
  const { host, rec, rt, abort } = ctx;
  const { assistant, result } = state;
  // 耗时在 message_end 之前落盘：成功、失败与中断都能看到本次请求花了多久。
  Object.assign(assistant, requestTiming(state.requestStartedAt, state.firstTokenAt));
  recordUsage(ctx, target, state);

  // 回复被输出上限截断（CONV-20）：本轮按出错结束，说明只走下方标准错误行。
  // 助手消息里可能只剩没有签名的思考块：发给上游时会被跳过，前后两条用户消息按既有
  // 逻辑合并成一条（模型同时看到未得到回答的上一条和新消息），不加任何占位。
  const truncated = !!result && truncatedByLimit(result.stopReason);
  // 上游报告了这次的实际上限就用它；没报告的按请求里带的输出上限解释（截断就发生在那里）。
  const reportedMax = result?.maxTokens;
  const truncatedMaxTokens = truncated
    ? reportedMax !== undefined
      ? reportedMax
      : target.outputLimit.maxOutputTokens
    : 0;
  const truncatedPartial = truncated
    ? assistant.content.some((b) => (b.type === 'text' && b.text.trim()) || b.type === 'tool_use')
    : false;

  // 无论成功失败都下发最终消息（失败时可能是部分内容）；成功时带上本次用量
  broadcastMessageEnd(host, rec, assistant);
  host.store.markDirty(rec.id, true);
  host.broadcastSummary(rec);
  if (result) {
    noteMessageCompleted(
      host,
      rec,
      assistant.id,
      assistant.content.some((b) => b.type === 'tool_use') ? 'tools' : 'model',
    );
  }
  // 「立即插队」中断了这一步：上游可能把已发出的片段当成完整响应，它的工具调用不执行；
  // 已产生的内容保留，送达插队消息后在同一轮里继续（CONV-13）
  if (step.cancelled() && !abort.signal.aborted) {
    closeOrphanedSteer(ctx, assistant);
    deliverSteerMessages(host, rec);
    return 'continue';
  }
  if (result) {
    announceAdjustments(ctx, target);
    // 用量落账后检查预算；notice 放在本轮回复之后，避免打断输出顺序
    host.observeBudgets(rec);
    host.refreshQuota(rec);
  }
  // 回复被输出上限截断：工具参数可能残缺，不执行；补错误 tool_result 保持历史有效，
  // 然后按请求失败结束本轮（界面显示错误行），而不是当成正常完成。
  if (truncated) {
    rejectTruncatedToolUses(ctx, assistant);
    ctx.reason = 'error';
    ctx.errorText =
      `回复到达输出上限（${truncatedMaxTokens} tokens）被截断：` +
      (truncatedPartial ? '回答只输出了一部分' : '本次输出全部是思考，没有产生回答');
    return 'break';
  }
  if (!result) {
    closeOrphanedTools(ctx, assistant, step);
    if (step.cancelled()) {
      deliverSteerMessages(host, rec);
      return 'continue';
    }
    return 'break';
  }
  if (rt.interrupted || abort.signal.aborted) ctx.reason = 'interrupted';
  return 'fallThrough';
}

/** 本步的用量与花费落账：消息用量、会话累计、路由节省、日统计、分工成本上限与配额。 */
function recordUsage(ctx: TurnContext, target: RequestTarget, state: RequestState): void {
  const { host, rec, rt } = ctx;
  const { assistant, result, usedKeyId } = state;
  if (!result) return;
  const inputTokens = result.usage.inputTokens || 0;
  const outputTokens = result.usage.outputTokens || 0;
  const cacheReadTokens = result.usage.cacheReadTokens || 0;
  const cacheWriteTokens = result.usage.cacheWriteTokens || 0;
  const reasoningTokens = result.usage.reasoningTokens || 0;
  // 单价：账号 price 覆盖 > 内置参考价；未知模型只统计 token
  const price = priceForModel(target.profile, target.model);
  const usage = {
    ...result.usage,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens,
  };
  const cost = price ? costOfUsage(price, usage, target.profile.kind) : undefined;
  assistant.usage = {
    ...usage,
    ...(cost !== undefined ? { costUsd: cost } : {}),
    ...(usedKeyId ? { keyId: usedKeyId } : {}),
  };
  rec.usage.inputTokens += inputTokens;
  rec.usage.outputTokens += outputTokens;
  rec.usage.cacheReadTokens = (rec.usage.cacheReadTokens ?? 0) + cacheReadTokens;
  rec.usage.cacheWriteTokens = (rec.usage.cacheWriteTokens ?? 0) + cacheWriteTokens;
  rec.usage.reasoningTokens = (rec.usage.reasoningTokens ?? 0) + reasoningTokens;
  if (cost !== undefined) rec.usage.costUsd = roundCost((rec.usage.costUsd ?? 0) + cost);
  rt.turnCostUsd = (rt.turnCostUsd ?? 0) + (cost ?? 0);
  if (cost !== undefined) {
    rec.routeState = rec.routeState ?? {
      tierBias: 0,
      simpleSuccesses: 0,
      toolFailStreak: 0,
      lastFailed: false,
    };
    rec.routeState.lastTurnCostUsd = rt.turnCostUsd;
  }
  host.calibrateContext(rec, state.built.estimate, inputTokens + cacheReadTokens + cacheWriteTokens);
  const routeRole = (rec.routeRole ?? ctx.mainRole) as import('@tandem/protocol').RouteRole | undefined;
  const saved =
    rec.autoRoute || routeRole
      ? recordRouteSavings(host, rec, assistant.usage!, cost, routeRole)
      : undefined;
  if (host.profiles.get(target.profileId)?.kind !== 'demo') {
    host.usage.record({
      hostId: host.config.hostId,
      profileId: target.profileId,
      model: target.model,
      // 日统计的输入包含缓存读写，保持总输入口径一致
      inputTokens: inputTokens + cacheReadTokens + cacheWriteTokens,
      outputTokens,
      costUsd: cost ?? 0,
      ...(usedKeyId ? { keyId: usedKeyId } : {}),
      ...(target.groupId ? { groupId: target.groupId } : {}),
      ...(routeRole ? { role: routeRole } : {}),
      ...(saved && saved > 0 ? { routeSavedUsd: saved } : {}),
    });
  }
  const costCap =
    host.delegationFor(rec) === 'more' ? routingSettingsOf(host)?.division?.costCapUsdPerTurn : undefined;
  if (ctx.routePlan?.mode === 'division' && costCap !== undefined && !rt.costCapHit && rt.turnCostUsd >= costCap) {
    rt.costCapHit = true;
    host.appendNotice(
      rec,
      `本轮花费已达上限 $${costCap.toFixed(4)}，不再继续派发或请求；已执行的结果保留。`,
    );
  }
  host.refreshQuota(rec);
}

/** 上游拒绝了思考参数 / 按最大值纠正了输出上限时的本轮提示。 */
function announceAdjustments(ctx: TurnContext, target: RequestTarget): void {
  const { host, rec } = ctx;
  if (ctx.effortDropped !== undefined && !ctx.effortNoticeShown) {
    ctx.effortNoticeShown = true;
    host.appendNotice(rec, `上游拒绝了思考参数：${ctx.effortDropped}（本轮已去掉思考参数后重试）`);
  }
  if (ctx.limitCorrected !== undefined) {
    // 工作站代理的账号在本机写不了分组数据：实际值由工作站写进它的存储。
    if (!target.profile.proxied) {
      host.profiles.recordOutputLimit(target.profileId, target.groupId, target.model, ctx.limitCorrected);
    }
    // 纠正值已落盘（主机或工作站）：让客户端重新取账号数据。
    host.notifyProfilesChanged();
    host.appendNotice(
      rec,
      `已按上游上限重试成功。本次实际使用 ${ctx.limitCorrected} tokens，并写入分组的输出上限。`,
    );
    ctx.limitCorrected = undefined;
  }
}

/** 输出在上限处截断：残缺的工具调用不执行，补配对的错误 tool_result。 */
function rejectTruncatedToolUses(ctx: TurnContext, assistant: Message): void {
  const toolUses = assistant.content.filter((b) => b.type === 'tool_use');
  if (toolUses.length === 0) return;
  const orphanMessage = toolResultMessage(
    toolUses.map<ContentBlock>((t) => ({
      type: 'tool_result',
      toolUseId: t.id,
      content: '输出在上限处被截断，工具调用未执行',
      isError: true,
    })),
  );
  appendUserMessage(ctx, orphanMessage);
  // 工具卡默认折叠：把「未执行」如实告诉用户（CONV-21）。
  ctx.host.appendNotice(ctx.rec, '输出在上限处被截断，工具调用未执行。');
}

/** 「立即插队」中断了这一步：已解析出的工具调用补「用户中断」的 tool_result，排在插队消息之前。 */
function closeOrphanedSteer(ctx: TurnContext, assistant: Message): void {
  const toolUses = assistant.content.filter((b) => b.type === 'tool_use');
  if (toolUses.length === 0) return;
  const orphanMessage = toolResultMessage(
    toolUses.map<ContentBlock>((t) => ({
      type: 'tool_result',
      toolUseId: t.id,
      content: '用户中断',
      isError: true,
    })),
  );
  const pendingIndex = pendingSteerIndex(ctx.rec);
  if (pendingIndex >= 0) ctx.rec.messages.splice(pendingIndex, 0, orphanMessage);
  else ctx.rec.messages.push(orphanMessage);
  broadcastMessageStart(ctx.host, ctx.rec, orphanMessage);
  broadcastMessageEnd(ctx.host, ctx.rec, orphanMessage);
  ctx.host.store.markDirty(ctx.rec.id, true);
  ctx.host.broadcastSummary(ctx.rec);
}

/** 请求失败或中断时若已解析出 tool_use，必须补上对应 tool_result。 */
function closeOrphanedTools(ctx: TurnContext, assistant: Message, step: StepSignals): void {
  const toolUses = assistant.content.filter((b) => b.type === 'tool_use');
  if (toolUses.length === 0) return;
  const orphanMessage = toolResultMessage(
    toolUses.map<ContentBlock>((t) => ({
      type: 'tool_result',
      toolUseId: t.id,
      content: ctx.reason === 'interrupted' || step.cancelled() ? '用户中断' : '模型请求失败，工具未执行',
      isError: true,
    })),
  );
  appendUserMessage(ctx, orphanMessage);
}

function toolResultMessage(content: ContentBlock[]): Message {
  return {
    id: randomUUID(),
    role: 'user',
    content,
    createdAt: Date.now(),
  };
}

function appendUserMessage(ctx: TurnContext, message: Message): void {
  const { host, rec } = ctx;
  rec.messages.push(message);
  broadcastMessageStart(host, rec, message);
  broadcastMessageEnd(host, rec, message);
  host.store.markDirty(rec.id, true);
  host.broadcastSummary(rec);
}

function roundCost(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}
