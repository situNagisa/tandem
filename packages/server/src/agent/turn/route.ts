// 每一步开始前的路由与请求对象：自动路由选模型，解析账号/分组/模型、单次输出上限、上下文长度与单价，
// 检查 Key、预算与预测配额，需要时交接后重来或结束本轮。
import type { ContentBlock, ModelRouteDecision } from '@tandem/protocol';
import type { SessionRecord, StoredProfile } from '../../types.js';
import type { OutputLimit } from '../../model/index.js';
import type { TurnContext } from './context.js';
import { chooseAutoRoute, judgeDifficulty, routeSignalsOf } from '../../model-routing.js';
import {
  contextWindowFor,
  findEntry,
  missingContextWindowMessage,
  missingOutputLimitMessage,
  missingPriceMessage,
  outputLimitFor,
  priceFor,
} from '../../model/index.js';
import { handoffSettings } from '../../handoff.js';
import { noAvailableKeysError } from './keys.js';
import { appendNotice } from '../../host/commands.js';

/** 一次模型请求用的账号、分组、模型与上限。 */
export interface RequestTarget {
  routed?: ModelRouteDecision;
  profileId: string;
  groupId?: string;
  profile: StoredProfile;
  model: string;
  outputLimit: OutputLimit;
  keyOptions: { includeCooling: boolean };
  retryCoolingKeys: boolean;
}

export type ResolveOutcome =
  | { kind: 'ok'; target: RequestTarget }
  | { kind: 'continue' }
  | { kind: 'break' };

export async function resolveRequestTarget(ctx: TurnContext): Promise<ResolveOutcome> {
  const { host, rec, rt } = ctx;
  const routed = await routeModel(ctx);
  const requestProfileId = routed?.profileId ?? rec.profileId;
  const requestGroupId = routed?.groupId ?? (routed ? undefined : rec.groupId);
  // 用户选过「继续使用当前分组」或关闭了交接：冷却中的 Key 也直接试，
  // 让回合打到上游，真正耗尽时再按上游错误结束（反馈0220#02）
  const retryCoolingKeys =
    rec.handoffBypass?.includes('ratelimit') === true ||
    handoffSettings(host.config.handoff).policy === 'off';
  const keyOptions = { includeCooling: retryCoolingKeys };
  const selection = host.keyCandidates(requestProfileId, requestGroupId, keyOptions);
  const profile = selection.effective ?? host.profileFor(requestProfileId, requestGroupId);
  if (!profile) throw new Error('当前会话的账号不存在，请在界面上重新选择账号');
  const model = modelForTurn(rec, profile, routed);
  // 单次输出上限、上下文长度或单价未知（MODEL-17/23/35）：发出任何上游请求之前让这一轮以出错结束。
  // 补法分两种：模型在官方模型表里就手填这一格，不在就刷新对应厂商的官方数据。
  const inTable = findEntry(model) !== undefined;
  const outputLimit = outputLimitFor(model);
  if (!outputLimit) {
    ctx.reason = 'error';
    ctx.errorText = missingOutputLimitMessage(model, inTable);
    return { kind: 'break' };
  }
  if (!contextWindowFor(model)) {
    ctx.reason = 'error';
    ctx.errorText = missingContextWindowMessage(model, inTable);
    return { kind: 'break' };
  }
  if (!priceFor(model)) {
    ctx.reason = 'error';
    ctx.errorText = missingPriceMessage(model, inTable);
    return { kind: 'break' };
  }
  // 分组 Key 全部冷却/停用：交给交接流程（切换备用分组或等待重置），而不是直接失败
  if (!profile.proxied && !selection.candidates.some((candidate) => candidate.profile.apiKey)) {
    if (ctx.handoffs < 3) {
      if ((await handoff(ctx, 'ratelimit')) === 'continue') return { kind: 'continue' };
      ctx.reason = 'interrupted';
      return { kind: 'break' };
    }
    throw noAvailableKeysError(host, rec, requestProfileId, requestGroupId);
  }
  // 预算到达阻止阈值：先尝试交接（allow-once / 用户已选继续当前分组时跳过，仍按原逻辑放行）
  const budgetBypassed = rt.budgetAllowOnce || rec.handoffBypass?.includes('budget') === true;
  const blockedBudget = budgetBypassed
    ? undefined
    : host.budgets.blockingRule({
        profileId: requestProfileId,
        ...(requestGroupId ? { groupId: requestGroupId } : {}),
        model,
      });
  if (blockedBudget && ctx.handoffs < 3) {
    if ((await handoff(ctx, 'budget')) === 'continue') return { kind: 'continue' };
    ctx.reason = 'interrupted';
    return { kind: 'break' };
  }
  host.assertBudget(rec, model, { profileId: requestProfileId, groupId: requestGroupId });
  // 预计 2 轮内耗尽：仅在本轮尚未交接时主动提示一次
  if (ctx.handoffs === 0) {
    const quota = host.refreshQuota(rec);
    if (quota.turnsLeft !== undefined && quota.turnsLeft <= 2) {
      if ((await handoff(ctx, 'forecast')) === 'continue') return { kind: 'continue' };
      ctx.reason = 'interrupted';
      return { kind: 'break' };
    }
  }
  return {
    kind: 'ok',
    target: {
      ...(routed !== undefined ? { routed } : {}),
      profileId: requestProfileId,
      ...(requestGroupId !== undefined ? { groupId: requestGroupId } : {}),
      profile,
      model,
      outputLimit,
      keyOptions,
      retryCoolingKeys,
    },
  };
}

/** 本次请求用的模型：自动路由的决定优先，其次会话选的模型，最后账号默认模型。 */
function modelForTurn(
  rec: SessionRecord,
  profile: StoredProfile,
  routed: ModelRouteDecision | undefined,
): string {
  if (routed !== undefined) {
    if (routed.model === '') throw new Error(`自动路由没有给出模型（会话 ${rec.id}）`);
    return routed.model;
  }
  if (rec.model !== undefined && rec.model !== '') return rec.model;
  if (profile.defaultModel !== '') return profile.defaultModel;
  throw new Error(
    `会话 ${rec.id} 没有可用模型：会话未选择模型，账号 ${profile.id} 也没有默认模型`,
  );
}

async function handoff(
  ctx: TurnContext,
  reason: 'ratelimit' | 'budget' | 'forecast',
): Promise<'continue' | 'stop'> {
  const outcome = await ctx.host.triggerHandoff(ctx.rec, reason, ctx.abort.signal);
  ctx.handoffs += 1;
  return outcome;
}

// 自动路由：每轮（含工具循环的每次请求）按当前信号重新选模型
async function routeModel(ctx: TurnContext): Promise<ModelRouteDecision | undefined> {
  const { host, rec, routingSettings } = ctx;
  if (!rec.autoRoute || !routingSettings || ctx.routePlan?.mode === 'division') return undefined;
  const turnMessage = rec.messages.find((message) => message.id === ctx.turnMessageId);
  const toolDepth = countToolDepth(rec, ctx.turnMessageId);
  if (routingSettings.judge && !ctx.judgeAttempted) {
    ctx.judgeAttempted = true;
    const text = (turnMessage?.content ?? [])
      .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
      .map((block) => block.text)
      .join('\n');
    ctx.judgedDifficulty = await judgeDifficulty(host, routingSettings, text);
  }
  const signals = routeSignalsOf(
    host,
    rec,
    turnMessage,
    toolDepth,
    ctx.entryStatus === 'error' || rec.routeState?.lastFailed === true,
  );
  if (ctx.judgedDifficulty) signals.judge = ctx.judgedDifficulty;
  const previous = rec.route;
  const routed = chooseAutoRoute(host, rec, signals);
  if (
    routed &&
    (!previous ||
      previous.profileId !== routed.profileId ||
      (previous.groupId ?? '') !== (routed.groupId ?? '') ||
      previous.model !== routed.model)
  ) {
    appendNotice(host, rec, `自动：本轮使用 ${routed.model}（理由：${routed.reason}）`, routed);
  }
  return routed;
}

/** 本轮已执行的工具调用数（自动路由的工具深度信号）。 */
export function countToolDepth(rec: SessionRecord, turnMessageId?: string): number {
  let started = !turnMessageId;
  let count = 0;
  for (const message of rec.messages) {
    if (!started) {
      if (message.id === turnMessageId) started = true;
      continue;
    }
    count += message.content.filter((block) => block.type === 'tool_use').length;
  }
  return count;
}
