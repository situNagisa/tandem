// Agent 循环：用户消息 -> 模型 -> 执行工具 -> 回填 tool_result -> 继续，直到没有工具调用。
import { randomUUID } from 'node:crypto';
import type {
  ContentBlock,
  DivisionPlanRequest,
  Message,
} from '@tandem/protocol';
import type { Host } from '../host.js';
import type { SessionRecord } from '../types.js';
import { streamChat } from '../providers/index.js';
import { missingOutputLimitMessage, outputLimitFor } from '../model/index.js';
import { upstreamModelFor } from '../config.js';
import { truncatedByLimit } from '../providers/output-limit.js';
import { errorMessage } from '../util/text.js';
import { costOfUsage, priceForModel } from '../usage.js';
import { autoCompactDue, cacheHitRateOf, estimateBreakdown, trimOldToolResults } from '../context.js';
import { isContextLengthError } from '../providers/http-error.js';
import { compactLine } from '../host/compaction.js';
import { applyQuoteText } from '../host/quotes.js';
import { normalizeContextSettings } from '../context-settings.js';
import { redactMessages } from '../redact.js';
import { withNetworkRetry } from './retry.js';
import { KeysExhaustedError } from '../key-rotation.js';
import { replayUnfinishedTools } from './resume.js';
import { requestTiming, toolTiming } from './timing.js';
import { executeToolUses } from './turn/tools.js';
import {
  chooseAutoRoute,
  judgeDifficulty,
  looksLikeInvalidJson,
    noteInvalidOutput,
    noteLearnedPreference,
  noteToolFailure,
  noteTurnEnd,
  estimateDivisionPlanCost,
  executorTaskPrompt,
  recordRouteSavings,
  routePlanPrompts,
  routeSignalsOf,
  routingSettingsOf,
} from '../model-routing.js';
import { appendNotice, broadcastMessageEnd, broadcastMessageStart } from '../host/commands.js';
import { deliverSteerMessages } from '../host/turns.js';
import { handoffSettings } from '../handoff.js';
import {
  finishRun,
  noteMessageCompleted,
  setAssistantMessage,
} from '../run-state.js';

const MAX_ITERATIONS = 100;
import { beginTurn, type TurnOptions, type TurnResult } from './turn/context.js';
export type { TurnResult, TurnOptions } from './turn/context.js';

export async function runTurn(
  host: Host,
  rec: SessionRecord,
  options: TurnOptions = {},
): Promise<TurnResult> {
  const rt = host.ensureRuntime(rec.id);
  if (rt.running || rt.deleted) return { reason: 'error', error: '会话正在运行' };
  const ctx = await beginTurn(host, rec, options);
  const { abort, tools, hookEntries, redact } = ctx;

  try {
    // Host 重启后：先把上一条 assistant 里悬空的 tool_use 处理掉（只读重放/补错误结果/恢复审批）
    if (options.resume) {
      await replayUnfinishedTools(host, rec, abort.signal, hookEntries, options.resume);
    }
    // 便宜直做：整条消息交给执行者子代理，主会话不请求模型，只落一条结果。
    if (ctx.routePlan?.mode === 'cheap') {
      const turnMessage = rec.messages.find((message) => message.id === ctx.turnMessageId);
      const taskText = (turnMessage?.content ?? [])
        .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
        .map((block) => block.text)
        .join('\n')
        .trim();
      host.setStatus(rec, 'running');
      const prompt = executorTaskPrompt(rec.cwd, taskText);
      const cheapStartedAt = Date.now();
      const sub = await host.runSubagent(
        rec,
        {
          description: taskText.slice(0, 40) || '便宜直做',
          prompt,
          role: 'executor',
          domain: ctx.routePlan.domain,
        },
        abort.signal,
      );
      if (sub.isError) {
        host.appendNotice(rec, `便宜执行失败，改由主模型直接处理：${sub.content}`);
        ctx.routePlan = undefined;
        ctx.mainRole = undefined;
      } else {
        const assistant: Message = {
          id: randomUUID(),
          role: 'assistant',
          content: [{ type: 'text', text: sub.content }],
          createdAt: Date.now(),
          durationMs: Math.max(0, Date.now() - cheapStartedAt),
          ...(ctx.routePlan.executorModel ? { model: ctx.routePlan.executorModel } : {}),
        };
        rec.messages.push(assistant);
        broadcastMessageStart(host, rec, assistant);
        broadcastMessageEnd(host, rec, assistant);
        host.store.markDirty(rec.id, true);
        host.broadcastSummary(rec);
        ctx.reason = 'done';
        ctx.loopCompleted = true;
      }
    }
    if (!ctx.loopCompleted) {
    for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
      if (rt.interrupted || abort.signal.aborted) {
        ctx.reason = 'interrupted';
        break;
      }
      // 「立即插队」请求送达：同一轮里先送达待送达的插队消息，再发下一次请求（CONV-13）
      if (rt.steerRequested) {
        rt.steerRequested = false;
        deliverSteerMessages(host, rec);
      }
      // 这一步的取消信号：点「立即插队」只中断当前这一步（模型输出或工具执行），本轮继续
      const stepAbort = new AbortController();
      rt.stepAbort = stepAbort;
      const stepSignal = AbortSignal.any([abort.signal, stepAbort.signal]);
      const stepCancelled = () => stepAbort.signal.aborted && !abort.signal.aborted;

      host.setStatus(rec, 'running');
      if (ctx.routePlan?.mode === 'division' && rt.costCapHit) {
        host.appendLocalAssistant(rec, '本轮已达成本上限，已停止继续请求；执行结果见上。');
        ctx.reason = 'done';
        ctx.loopCompleted = true;
        break;
      }
      // 自动路由：每轮（含工具循环的每次请求）按当前信号重新选模型
      let routed: import('@tandem/protocol').ModelRouteDecision | undefined;
      if (rec.autoRoute && ctx.routingSettings && ctx.routePlan?.mode !== 'division') {
        const turnMessage = rec.messages.find((message) => message.id === ctx.turnMessageId);
        const toolDepth = countToolDepth(rec, ctx.turnMessageId);
        if (ctx.routingSettings.judge && !ctx.judgeAttempted) {
          ctx.judgeAttempted = true;
          const text = (turnMessage?.content ?? [])
            .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
            .map((block) => block.text)
            .join('\n');
          ctx.judgedDifficulty = await judgeDifficulty(host, ctx.routingSettings, text);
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
        routed = chooseAutoRoute(host, rec, signals);
        if (
          routed &&
          (!previous ||
            previous.profileId !== routed.profileId ||
            (previous.groupId ?? '') !== (routed.groupId ?? '') ||
            previous.model !== routed.model)
        ) {
          appendNotice(
            host,
            rec,
            `自动：本轮使用 ${routed.model}（理由：${routed.reason}）`,
            routed,
          );
        }
      }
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
      const model = routed?.model || rec.model || profile.defaultModel;
      if (!model) throw new Error('当前账号没有配置模型');
      // 单次输出上限未知（MODEL-17）：发出任何上游请求之前让这一轮以出错结束。
      const outputLimit = outputLimitFor(model, profile.modelCapabilities);
      if (!outputLimit) {
        ctx.reason = 'error';
        ctx.errorText = missingOutputLimitMessage(model);
        break;
      }
      // 分组 Key 全部冷却/停用：交给交接流程（切换备用分组或等待重置），而不是直接失败
      if (!profile.proxied && !selection.candidates.some((candidate) => candidate.profile.apiKey)) {
        if (ctx.handoffs < 3) {
          const outcome = await host.triggerHandoff(rec, 'ratelimit', abort.signal);
          ctx.handoffs += 1;
          if (outcome === 'continue') continue;
          ctx.reason = 'interrupted';
          break;
        }
        throw new KeysExhaustedError(
          host.keysUnavailableMessage(requestProfileId, requestGroupId) ?? '当前账号没有配置 API Key',
        );
      }
      // 预算到达阻止阈值：先尝试交接（allow-once / 用户已选继续当前分组时跳过，仍按原逻辑放行）
      const budgetBypassed =
        rt.budgetAllowOnce || rec.handoffBypass?.includes('budget') === true;
      const blockedBudget = budgetBypassed
        ? undefined
        : host.budgets.blockingRule({
            profileId: requestProfileId,
            ...(requestGroupId ? { groupId: requestGroupId } : {}),
            model,
          });
      if (blockedBudget && ctx.handoffs < 3) {
        const outcome = await host.triggerHandoff(rec, 'budget', abort.signal);
        ctx.handoffs += 1;
        if (outcome === 'continue') continue;
        ctx.reason = 'interrupted';
        break;
      }
      host.assertBudget(rec, model, { profileId: requestProfileId, groupId: requestGroupId });
      // 预计 2 轮内耗尽：仅在本轮尚未交接时主动提示一次
      if (ctx.handoffs === 0) {
        const quota = host.refreshQuota(rec);
        if (quota.turnsLeft !== undefined && quota.turnsLeft <= 2) {
          const outcome = await host.triggerHandoff(rec, 'forecast', abort.signal);
          ctx.handoffs += 1;
          if (outcome === 'continue') continue;
          ctx.reason = 'interrupted';
          break;
        }
      }

      const contextSettings = normalizeContextSettings(host.config.context);
      const autoCompactMeta = {
        enabled: contextSettings.autoCompact,
        threshold: contextSettings.autoCompactThreshold,
      };
      // 发给模型前统一打码：既防止用户粘贴的值再次上行，也让上下文占用里的预览不含明文
      const buildRequestMessages = (excludeId?: string): Message[] =>
        redactMessages(
          applyQuoteText(
            trimOldToolResults(
              requestHistory(rec.messages.filter((m) => !m.notice && m.id !== excludeId)),
              contextSettings,
            ).messages,
          ),
          redact,
        );
      const measure = (systemText: string, messages: Message[]) =>
        estimateBreakdown({
          model,
          system: systemText,
          tools,
          messages,
          cwd: rec.cwd,
          cacheHitRate: cacheHitRateOf(rec.usage),
          providerKind: profile.kind,
          capabilityOverrides: profile.modelCapabilities,
          longContext: rec.longContext,
          autoCompact: autoCompactMeta,
          ...(ctx.allowTask
            ? {
                agents: host.subagentPresets
                  .list(rec.cwd)
                  .map((preset) => ({ name: preset.name, description: preset.description })),
              }
            : {}),
        });

      let built = host.buildSystemFor(rec, { allowTask: ctx.allowTask, hookContext: ctx.promptHookContext });
      const withRoutePlan = (text: string) =>
        ctx.routePlan?.mode === 'division' ? `${text}\n\n${routePlanPrompts(ctx.routePlan).join('\n\n')}` : text;
      let system = withRoutePlan(built.system);
      let requestMessages = buildRequestMessages();
      let contextEstimate = measure(system, requestMessages);

      // 请求前自动压缩：预计输入达到阈值时，把较早历史压成摘要，保留最近 N 轮原文
      if (
        contextSettings.autoCompact &&
        ctx.autoCompacts < 2 &&
        autoCompactDue(
          contextEstimate.usedTokens,
          ctx.autoCompacts === 0 ? rec.context?.usedTokens : undefined,
          contextEstimate.contextWindow,
          contextSettings,
        )
      ) {
        const compacted = await compactLine(host, rec, {
          model,
          keepTurns: contextSettings.autoCompactKeepTurns,
          auto: true,
          ...(rec.longContext !== undefined ? { longContext: rec.longContext } : {}),
          signal: abort.signal,
        }).catch((err) => {
          if (!rt.interrupted && !abort.signal.aborted) {
            host.appendNotice(rec, `自动压缩失败，已按原上下文继续：${errorMessage(err)}`);
          }
          return undefined;
        });
        if (compacted) {
          ctx.autoCompacts += 1;
          // 压缩可能刚写入项目记忆，重建系统提示
          built = host.buildSystemFor(rec, { allowTask: ctx.allowTask, hookContext: ctx.promptHookContext });
          system = withRoutePlan(built.system);
          requestMessages = buildRequestMessages();
          contextEstimate = measure(system, requestMessages);
        }
      }

      const requestStartedAt = Date.now();
      let firstTokenAt: number | undefined;
      const assistant: Message = {
        id: randomUUID(),
        role: 'assistant',
        content: [],
        createdAt: requestStartedAt,
        model,
      };
      rec.messages.push(assistant);
      broadcastMessageStart(host, rec, assistant);
      setAssistantMessage(host, rec, assistant.id);

      // 记录本轮实际注入的段落；变化时随 WS 推送，会话开头可展开查看
      host.recordInjections(rec, built.parts, ctx.turnMessageId);
      requestMessages = buildRequestMessages(assistant.id);
      // 请求前估算各部分占用；拿到真实 usage 后再按比例校准
      contextEstimate = measure(system, requestMessages);
      host.setContext(rec, contextEstimate, false);

      let result: Awaited<ReturnType<typeof streamChat>> | undefined;
      let usedKeyId: string | undefined;
      const keyErrors = new Map<string, string>();
      let contextRetryUsed = false;
      try {
        for (;;) {
          try {
            // 网络错误/超时全部失败后进入「等待网络」指数退避；每次重试重新挑 Key
            result = await withNetworkRetry(
              host,
              rec,
              stepSignal,
              async () => {
                keyErrors.clear();
                const attemptKeys = host.keyCandidates(requestProfileId, requestGroupId, keyOptions);
                if (attemptKeys.candidates.length === 0) {
                  throw new KeysExhaustedError(
                    host.keysUnavailableMessage(requestProfileId, requestGroupId) ??
                      '当前账号没有可用的 API Key',
                  );
                }
                let attemptError: unknown;
                // 同组多 Key：按策略逐个尝试；仅在尚未输出任何 token 时透明重试
                for (const candidate of attemptKeys.candidates) {
                  let started = false;
                  try {
                    const attempt = await streamChat({
                      profile: candidate.profile,
                      ...(requestGroupId ? { groupId: requestGroupId } : {}),
                      proxy: host.profileProxyFor(rec),
                      onRateLimit: (info, reportedKeyId) =>
                        host.recordKeyQuota(requestProfileId, requestGroupId, candidate.keyId ?? reportedKeyId, info),
                      model,
                      system: redact(system),
                      messages: requestMessages,
                      tools,
                      blocks: assistant.content,
                      signal: stepSignal,
                      idleTimeoutSec: host.config.idleTimeoutSec ?? 180,
                      maxOutputTokens: outputLimit.maxOutputTokens,
                      effort: rec.effort,
                      ...(rec.longContext !== undefined ? { longContext: rec.longContext } : {}),
                      ...(retryCoolingKeys ? { includeCoolingKeys: true } : {}),
                      onEffortDropped: (detail) => {
                        ctx.effortDropped = detail || '上游未返回错误详情';
                      },
                      onBlockStart: (index, block) => {
                        started = true;
                        firstTokenAt ??= Date.now();
                        host.hub.broadcastSession(rec.id, {
                          type: 'block_delta',
                          sessionId: rec.id,
                          messageId: assistant.id,
                          index,
                          delta: { kind: 'block_start', block },
                        });
                      },
                      onText: (index, text) => {
                        started = true;
                        firstTokenAt ??= Date.now();
                        host.hub.broadcastSession(rec.id, {
                          type: 'block_delta',
                          sessionId: rec.id,
                          messageId: assistant.id,
                          index,
                          delta: { kind: 'text', text },
                        });
                      },
                      onToolInput: (index, partialJson) => {
                        firstTokenAt ??= Date.now();
                        host.hub.broadcastSession(rec.id, {
                          type: 'block_delta',
                          sessionId: rec.id,
                          messageId: assistant.id,
                          index,
                          delta: { kind: 'tool_input', partialJson },
                        });
                      },
                    });
                    host.markKeySuccess(requestProfileId, requestGroupId, candidate.keyId);
                    usedKeyId = candidate.keyId;
                    if (attempt.limitCorrected) ctx.limitCorrected = attempt.limitCorrected;
                    return attempt;
                  } catch (err) {
                    attemptError = err;
                    if (rt.interrupted || abort.signal.aborted) throw err;
                    if (candidate.keyId && !started) keyErrors.set(candidate.keyId, errorMessage(err));
                    // 已开始输出，或错误不属于 Key 级故障（400 等）：按原错误路径处理
                    const retry =
                      !started &&
                      host.markKeyFailure(requestProfileId, requestGroupId, candidate.keyId, err);
                    if (!retry) throw err;
                    assistant.content.length = 0;
                  }
                }
                if (attemptError !== undefined) {
                  const unavailable = host.keysUnavailableMessage(
                    requestProfileId,
                    requestGroupId,
                    keyErrors,
                  );
                  const status = (attemptError as { status?: unknown } | undefined)?.status;
                  if (status === 429 || unavailable) {
                    throw new KeysExhaustedError(
                      unavailable ?? errorMessage(attemptError ?? '额度不足'),
                    );
                  }
                  throw attemptError;
                }
                throw new KeysExhaustedError(
                  host.keysUnavailableMessage(requestProfileId, requestGroupId) ??
                    '当前账号没有可用的 API Key',
                );
              },
              () => {
                // 重试前清空这一条 assistant 的流式内容并让客户端覆盖显示，成功时不重复输出
                assistant.content.length = 0;
                broadcastMessageStart(host, rec, assistant);
                setAssistantMessage(host, rec, assistant.id);
              },
            );
            break;
          } catch (err) {
            // provider 报「上下文超长」：压缩历史后重试一次，而不是直接失败
            if (
              contextRetryUsed ||
              rt.interrupted ||
              abort.signal.aborted ||
              !isContextLengthError(err)
            ) {
              throw err;
            }
            contextRetryUsed = true;
            // 进行中的 assistant 占位留在压缩结果之后，只压缩它之前的历史。
            const index = rec.messages.findIndex((m) => m.id === assistant.id);
            const previous = index > 0 ? rec.messages[index - 1] : undefined;
            const compacted = previous
              ? await compactLine(host, rec, {
                  model,
                  keepTurns: contextSettings.autoCompactKeepTurns,
                  auto: true,
                  force: true,
                  upToMessageId: previous.id,
                  ...(rec.longContext !== undefined ? { longContext: rec.longContext } : {}),
                  signal: abort.signal,
                }).catch(() => undefined)
              : undefined;
            if (!compacted) throw err;
            ctx.autoCompacts += 1;
            assistant.content.length = 0;
            built = host.buildSystemFor(rec, { allowTask: ctx.allowTask, hookContext: ctx.promptHookContext });
            system = withRoutePlan(built.system);
            host.recordInjections(rec, built.parts, ctx.turnMessageId);
            requestMessages = buildRequestMessages(assistant.id);
            contextEstimate = measure(system, requestMessages);
            host.setContext(rec, contextEstimate, false);
            broadcastMessageStart(host, rec, assistant);
            setAssistantMessage(host, rec, assistant.id);
          }
        }
      } catch (err) {
        const exhausted =
          err instanceof KeysExhaustedError ||
          (!!host.keysUnavailableMessage(requestProfileId, requestGroupId) &&
            (err as { status?: unknown } | undefined)?.status === 429);
        if (!rt.interrupted && !abort.signal.aborted && exhausted) {
          // 请求失败前未产生任何输出：移除空 assistant 占位，交接到备用分组后重新请求
          const index = rec.messages.findIndex((m) => m.id === assistant.id);
          if (index >= 0 && assistant.content.length === 0) {
            rec.messages.splice(index, 1);
            host.store.markDirty(rec.id, true);
            host.broadcastSnapshot(rec);
          }
          assistant.content.length = 0;
          // 自动路由：先给其他候选一次机会（失败 Key 已进入冷却），再走交接
          if (rec.autoRoute && routed && ctx.handoffs === 0) {
            ctx.handoffs += 1;
            continue;
          }
          // 交接次数用完（含用户选过「继续使用当前分组」后的重试）：按上游错误结束本轮，
          // 不再无限重试同一个已耗尽的 Key
          if (ctx.handoffs >= 3) {
            ctx.reason = 'error';
            ctx.errorText = errorMessage(err);
          } else {
            const outcome = await host.triggerHandoff(rec, 'ratelimit', abort.signal);
            ctx.handoffs += 1;
            if (outcome === 'continue') continue;
            ctx.reason = 'interrupted';
          }
        } else if (stepCancelled()) {
        } else if (rt.interrupted || abort.signal.aborted) ctx.reason = 'interrupted';
        else {
          ctx.reason = 'error';
          if (rec.autoRoute && err instanceof SyntaxError) {
            noteInvalidOutput(rec);
            ctx.turnHadToolFailure = true;
          }
          ctx.errorText = errorMessage(err);
        }
      }

      // 耗时在 message_end 之前落盘：成功、失败与中断都能看到本次请求花了多久。
      Object.assign(assistant, requestTiming(requestStartedAt, firstTokenAt));
      if (result) {
        const inputTokens = result.usage.inputTokens || 0;
        const outputTokens = result.usage.outputTokens || 0;
        const cacheReadTokens = result.usage.cacheReadTokens || 0;
        const cacheWriteTokens = result.usage.cacheWriteTokens || 0;
        const reasoningTokens = result.usage.reasoningTokens || 0;
        // 单价：账号 price 覆盖 > 内置参考价；未知模型只统计 token
        const price = priceForModel(profile, model);
        const usage = {
          ...result.usage,
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          reasoningTokens,
        };
        const cost = price ? costOfUsage(price, usage, profile.kind) : undefined;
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
        host.calibrateContext(rec, contextEstimate, inputTokens + cacheReadTokens + cacheWriteTokens);
        const routeRole = (rec.routeRole ?? ctx.mainRole) as import('@tandem/protocol').RouteRole | undefined;
        const saved =
          rec.autoRoute || routeRole
            ? recordRouteSavings(host, rec, assistant.usage!, cost, routeRole)
            : undefined;
        if (host.profiles.get(requestProfileId)?.kind !== 'demo') {
          host.usage.record({
            hostId: host.config.hostId,
            profileId: requestProfileId,
            model,
            // 日统计的输入包含缓存读写，保持总输入口径一致
            inputTokens: inputTokens + cacheReadTokens + cacheWriteTokens,
            outputTokens,
            costUsd: cost ?? 0,
            ...(usedKeyId ? { keyId: usedKeyId } : {}),
            ...(requestGroupId ? { groupId: requestGroupId } : {}),
            ...(routeRole ? { role: routeRole } : {}),
            ...(saved && saved > 0 ? { routeSavedUsd: saved } : {}),
          });
        }
        const costCap =
          host.delegationFor(rec) === 'more' ? routingSettingsOf(host)?.division?.costCapUsdPerTurn : undefined;
        if (
          ctx.routePlan?.mode === 'division' &&
          costCap !== undefined &&
          !rt.costCapHit &&
          rt.turnCostUsd >= costCap
        ) {
          rt.costCapHit = true;
          host.appendNotice(
            rec,
            `本轮花费已达上限 $${costCap.toFixed(4)}，不再继续派发或请求；已执行的结果保留。`,
          );
        }
        host.refreshQuota(rec);
      }

      // 回复被输出上限截断（CONV-20）：本轮按出错结束，说明只走下方标准错误行。
      // 助手消息里可能只剩没有签名的思考块：发给上游时会被跳过，前后两条用户消息按既有
      // 逻辑合并成一条（模型同时看到未得到回答的上一条和新消息），不加任何占位。
      const truncated = !!result && truncatedByLimit(result.stopReason);
      const truncatedMaxTokens = truncated ? (result!.maxTokens ?? outputLimit.maxOutputTokens) : 0;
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
      // 「立即插队」中断了这一步：上游可能把已发出的片段当成完整响应，也不再执行它的工具调用；
      // 已产生的内容保留，送达插队消息后在同一轮里继续（CONV-13）
      if (stepCancelled() && !abort.signal.aborted) {
        const orphanToolUses = assistant.content.filter((b) => b.type === 'tool_use');
        if (orphanToolUses.length > 0) {
          const orphanMessage: Message = {
            id: randomUUID(),
            role: 'user',
            content: orphanToolUses.map<ContentBlock>((t) => ({
              type: 'tool_result',
              toolUseId: t.id,
              content: '用户中断',
              isError: true,
            })),
            createdAt: Date.now(),
          };
          const pendingIndex = rec.messages.findIndex((message) => message.delivery === 'pending-steer');
          if (pendingIndex >= 0) rec.messages.splice(pendingIndex, 0, orphanMessage);
          else rec.messages.push(orphanMessage);
          broadcastMessageStart(host, rec, orphanMessage);
          broadcastMessageEnd(host, rec, orphanMessage);
          host.store.markDirty(rec.id, true);
          host.broadcastSummary(rec);
        }
        deliverSteerMessages(host, rec);
        continue;
      }
      if (result && ctx.effortDropped !== undefined && !ctx.effortNoticeShown) {
        ctx.effortNoticeShown = true;
        host.appendNotice(rec, `上游拒绝了思考参数：${ctx.effortDropped}（本轮已去掉思考参数后重试）`);
      }
      if (result && ctx.limitCorrected !== undefined) {
        // 工作站代理的账号在本机写不了分组数据：实际值由工作站写进它的存储。
        if (!profile.proxied) {
          host.profiles.recordOutputLimit(requestProfileId, requestGroupId, model, ctx.limitCorrected);
        }
        // 纠正值已落盘（主机或工作站）：让客户端重新取账号数据。
        host.notifyProfilesChanged();
        host.appendNotice(
          rec,
          `已按上游上限重试成功。本次实际使用 ${ctx.limitCorrected} tokens，并写入分组的输出上限。`,
        );
        ctx.limitCorrected = undefined;
      }
      // 用量落账后检查预算；notice 放在本轮回复之后，避免打断输出顺序
      if (result) {
        host.observeBudgets(rec);
        host.refreshQuota(rec);
      }

      // 回复被输出上限截断：工具参数可能残缺，不执行；补错误 tool_result 保持历史有效，
      // 然后按请求失败结束本轮（界面显示错误行），而不是当成正常完成。
      if (truncated) {
        const truncatedToolUses = assistant.content.filter((b) => b.type === 'tool_use');
        if (truncatedToolUses.length > 0) {
          const orphanMessage: Message = {
            id: randomUUID(),
            role: 'user',
            content: truncatedToolUses.map<ContentBlock>((t) => ({
              type: 'tool_result',
              toolUseId: t.id,
              content: '输出在上限处被截断，工具调用未执行',
              isError: true,
            })),
            createdAt: Date.now(),
          };
          rec.messages.push(orphanMessage);
          broadcastMessageStart(host, rec, orphanMessage);
          broadcastMessageEnd(host, rec, orphanMessage);
          host.store.markDirty(rec.id, true);
          host.broadcastSummary(rec);
          // 工具卡默认折叠：把「未执行」如实告诉用户（CONV-21）。
          host.appendNotice(rec, '输出在上限处被截断，工具调用未执行。');
        }
        const partial = truncatedPartial;
        ctx.reason = 'error';
        ctx.errorText =
          `回复到达输出上限（${truncatedMaxTokens} tokens）被截断：` +
          (partial ? '回答只输出了一部分' : '本次输出全部是思考，没有产生回答');
        break;
      }

      if (!result) {
        // 请求失败或中断时若已解析出 tool_use，必须补上对应 tool_result，
        // 否则下一轮会把悬空 tool_calls 发给模型，OpenAI 兼容接口会直接 400。
        const orphanToolUses = assistant.content.filter((b) => b.type === 'tool_use');
        if (orphanToolUses.length > 0) {
          const orphanMessage: Message = {
            id: randomUUID(),
            role: 'user',
            content: orphanToolUses.map<ContentBlock>((t) => ({
              type: 'tool_result',
              toolUseId: t.id,
              content: ctx.reason === 'interrupted' || stepCancelled() ? '用户中断' : '模型请求失败，工具未执行',
              isError: true,
            })),
            createdAt: Date.now(),
          };
          rec.messages.push(orphanMessage);
          broadcastMessageStart(host, rec, orphanMessage);
          broadcastMessageEnd(host, rec, orphanMessage);
          host.store.markDirty(rec.id, true);
          host.broadcastSummary(rec);
        }
        if (stepCancelled()) {
          deliverSteerMessages(host, rec);
          continue;
        }
        break;
      }

      if (rt.interrupted || abort.signal.aborted) ctx.reason = 'interrupted';

      const toolUses = assistant.content.filter((b) => b.type === 'tool_use');
      if (toolUses.length === 0) {
        if (rec.autoRoute) {
          const answer = assistant.content
            .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
            .map((block) => block.text)
            .join('\n');
          if (looksLikeInvalidJson(answer)) {
            noteInvalidOutput(rec);
            ctx.turnHadToolFailure = true;
          }
        }
        // Stop hook：exit 2 / decision=block 时把 stderr 回填给模型并继续（最多两次）
        if (ctx.reason !== 'interrupted' && !abort.signal.aborted) {
          const stop = await host.runHooks(rec, hookEntries, 'Stop', {
            stopHookActive: ctx.stopHookAttempts > 0,
            signal: abort.signal,
          });
          if (stop.blocked && ctx.stopHookAttempts < 2) {
            ctx.stopHookAttempts++;
            const feedback: Message = {
              id: randomUUID(),
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: redact(
                    `[Stop Hook 反馈] 用户配置的 Hook 要求继续处理：\n${
                      stop.feedback.join('\n\n') || '（Hook 未提供具体原因）'
                    }`,
                  ),
                },
              ],
              createdAt: Date.now(),
            };
            rec.messages.push(feedback);
            broadcastMessageStart(host, rec, feedback);
            broadcastMessageEnd(host, rec, feedback);
            host.store.markDirty(rec.id, true);
            host.broadcastSummary(rec);
            continue;
          }
        }
        if (ctx.reason !== 'interrupted') ctx.reason = 'done';
        ctx.loopCompleted = true;
        break;
      }

      // 分工前确认：拦截本轮第一批 Task 调用，展示可编辑的计划卡；确认后再执行。
      const deletedTaskResults = new Map<string, ContentBlock>();
      let activeToolUses = toolUses;
      const planForCard = ctx.routePlan;
      if (planForCard?.mode === 'division' && !rt.divisionConfirmed) {
        const taskUses = toolUses.filter((tool) => tool.name === 'Task');
        if (taskUses.length > 0) {
          const division = routingSettingsOf(host)?.division;
          const confirm = division?.confirm ?? 'expensive';
          const threshold = division?.confirmOverUsd ?? 0.05;
          const prompts = taskUses.map((tool) => {
            const input = tool.input as Record<string, unknown> | undefined;
            return typeof input?.prompt === 'string' ? input.prompt : '';
          });
          const estimated = estimateDivisionPlanCost(host, planForCard, prompts, host.routeBiasFor(rec));
          const need =
            confirm === 'always' ||
            (confirm === 'expensive' && (planForCard.specialist || estimated > threshold));
          if (need) {
            const request: DivisionPlanRequest = {
              id: randomUUID(),
              sessionId: rec.id,
              tasks: taskUses.map((tool, index) => {
                const input = (tool.input ?? {}) as Record<string, unknown>;
                const taskRole =
                  input.role === 'executor' || input.role === 'specialist'
                    ? input.role
                    : planForCard.specialist
                      ? 'specialist'
                      : 'executor';
                const fallbackModel =
                  taskRole === 'specialist'
                    ? planForCard.specialistModel ?? planForCard.executorModel
                    : planForCard.executorModel;
                return {
                  id: `task-${index + 1}`,
                  toolUseId: tool.id,
                  description: typeof input.description === 'string' ? input.description : '子任务',
                  prompt: typeof input.prompt === 'string' ? input.prompt : '',
                  role: taskRole,
                  ...(typeof input.domain === 'string'
                    ? { domain: input.domain as import('@tandem/protocol').RouteDomain }
                    : { domain: planForCard.domain }),
                  ...(typeof input.model === 'string'
                    ? { model: input.model }
                    : fallbackModel
                      ? { model: fallbackModel }
                      : {}),
                };
              }),
              estimatedCostUsd: estimated,
              reason: planForCard.reason,
              createdAt: Date.now(),
            };
            const planMessage: Message = {
              id: randomUUID(),
              role: 'assistant',
              content: [
                {
                  type: 'text',
                  text: `分工计划待确认 · ${request.tasks.length} 个子任务 · 预计 $${estimated.toFixed(4)}（理由：${planForCard.reason}）`,
                },
              ],
              createdAt: Date.now(),
              notice: true,
              divisionPlan: request,
            };
            rec.messages.push(planMessage);
            broadcastMessageStart(host, rec, planMessage);
            broadcastMessageEnd(host, rec, planMessage);
            host.store.markDirty(rec.id, true);
            host.broadcastSummary(rec);
            host.pushInbox(host.inbox.recordDivisionPlan(request, rec.title));
            const decision = await host.waitDivisionPlan(rec, request, abort.signal);
            rt.divisionConfirmed = true;
            if (decision.action === 'cancel') {
              ctx.reason = 'interrupted';
              break;
            }
            if (decision.action === 'direct') {
              if (rec.lastRoutePlan) noteLearnedPreference(host, rec.lastRoutePlan.text, planForCard, 'direct');
              ctx.routePlan = undefined;
              ctx.mainRole = undefined;
              for (const tool of taskUses) {
                deletedTaskResults.set(tool.id, {
                  type: 'tool_result',
                  toolUseId: tool.id,
                  content: '用户选择改为直接做：该子任务不再派发，由主模型继续。',
                });
              }
            } else {
              const edits = new Map((decision.tasks ?? []).map((item) => [item.id, item]));
              taskUses.forEach((tool, index) => {
                const edit = edits.get(`task-${index + 1}`);
                if (edit?.deleted) {
                  deletedTaskResults.set(tool.id, {
                    type: 'tool_result',
                    toolUseId: tool.id,
                    content: '用户删除了该子任务。',
                  });
                  return;
                }
                const input = { ...((tool.input ?? {}) as Record<string, unknown>) };
                if (edit?.model) input.model = edit.model;
                if (decision.action === 'cheap') input.role = 'executor';
                else if (edit?.role) input.role = edit.role;
                if (edit?.domain) input.domain = edit.domain;
                tool.input = input;
              });
            }
            activeToolUses = toolUses.filter((tool) => !deletedTaskResults.has(tool.id));
          }
        }
      }
      let toolDurationMs: number | undefined;
      let executed: ContentBlock[] = [];
      if (ctx.reason !== 'interrupted' && activeToolUses.length > 0) {
        const toolStartedAt = Date.now();
        executed = await executeToolUses({ host, rec, hookEntries, redact }, activeToolUses, stepSignal);
        toolDurationMs = toolTiming(toolStartedAt);
      }
      const executedById = new Map(
        executed
          .filter((block): block is Extract<ContentBlock, { type: 'tool_result' }> => block.type === 'tool_result')
          .map((block) => [block.toolUseId, block]),
      );
      const resultBlocks: ContentBlock[] =
        ctx.reason === 'interrupted'
          ? toolUses.map<ContentBlock>((t) => ({
              type: 'tool_result',
              toolUseId: t.id,
              content: '用户中断',
              isError: true,
            }))
          : toolUses.map(
              (tool) =>
                deletedTaskResults.get(tool.id) ??
                executedById.get(tool.id) ?? {
                  type: 'tool_result',
                  toolUseId: tool.id,
                  content: '工具未执行',
                  isError: true,
                },
            );

      if (rec.autoRoute && ctx.reason !== 'interrupted') {
        if (noteToolFailure(rec, resultBlocks)) ctx.turnHadToolFailure = true;
      }

      const toolMessage: Message = {
        id: randomUUID(),
        role: 'user',
        content: resultBlocks,
        createdAt: Date.now(),
        ...(toolDurationMs !== undefined ? { toolDurationMs } : {}),
      };
      // 工具结果排在待送达的插队消息之前：下一次请求里 tool_result 在前、插队文本紧随其后
      const pendingSteerIndex = rec.messages.findIndex((message) => message.delivery === 'pending-steer');
      if (pendingSteerIndex >= 0) rec.messages.splice(pendingSteerIndex, 0, toolMessage);
      else rec.messages.push(toolMessage);
      broadcastMessageStart(host, rec, toolMessage);
      broadcastMessageEnd(host, rec, toolMessage);
      host.store.markDirty(rec.id, true);
      host.broadcastSummary(rec);
      noteMessageCompleted(host, rec, toolMessage.id, 'model');

      if (ctx.reason === 'interrupted' || abort.signal.aborted) {
        ctx.reason = 'interrupted';
        break;
      }
      // 这一步结束、下一次请求之前送达插队消息（本步的工具结果已追加）；「立即插队」同一轮继续
      if (stepCancelled() || hasPendingSteer(rec)) {
        deliverSteerMessages(host, rec);
        continue;
      }
    }
    }

    if (!ctx.loopCompleted && ctx.reason === 'done') {
      ctx.reason = 'error';
      ctx.errorText = `超过最大工具调用轮数（${MAX_ITERATIONS}），已停止`;
    }
  } catch (err) {
    if (rt.interrupted || abort.signal.aborted) {
      ctx.reason = 'interrupted';
    } else {
      ctx.reason = 'error';
      ctx.errorText = errorMessage(err);
    }
  } finally {
    if (ctx.errorText) ctx.errorText = redact(ctx.errorText);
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

  return {
    reason: ctx.reason,
    ...(ctx.errorText ? { error: ctx.errorText } : {}),
    ...(lastAssistantText(rec) ? { lastText: lastAssistantText(rec) } : {}),
    ...(ctx.turnMessageId ? { turnMessageId: ctx.turnMessageId } : {}),
  };
}

/** 待送达的插队消息：它们还不参与模型请求，本步结束后才送达。 */
function hasPendingSteer(rec: SessionRecord): boolean {
  return rec.messages.some((message) => message.delivery === 'pending-steer');
}

/** 合并请求用的历史：待送达的插队消息不进请求（送达后才带上）。 */
function requestHistory(messages: Message[]): Message[] {
  return messages.filter((message) => message.delivery !== 'pending-steer');
}

/** 本轮已执行的工具调用数（自动路由的工具深度信号）。 */
function countToolDepth(rec: SessionRecord, turnMessageId?: string): number {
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

/** 最近一条包含文本的 assistant 消息内容（用于 Task 结果）。 */
function lastAssistantText(rec: SessionRecord): string | undefined {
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

function roundCost(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}
