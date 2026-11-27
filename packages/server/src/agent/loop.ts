// Agent 循环：用户消息 -> 模型 -> 执行工具 -> 回填 tool_result -> 继续，直到没有工具调用。
import { randomUUID } from 'node:crypto';
import type {
  ContentBlock,
  DivisionPlanRequest,
  Message,
} from '@tandem/protocol';
import type { Host } from '../host.js';
import type { SessionRecord } from '../types.js';
import { upstreamModelFor } from '../config.js';
import { errorMessage } from '../util/text.js';
import { replayUnfinishedTools } from './resume.js';
import { toolTiming } from './timing.js';
import { executeToolUses } from './turn/tools.js';
import { resolveRequestTarget } from './turn/route.js';
import { openRequest, prepareRequest, sendRequest } from './turn/request.js';
import { settleResponse } from './turn/response.js';
import type { StepSignals } from './turn/step.js';
import {
  looksLikeInvalidJson,
    noteInvalidOutput,
    noteLearnedPreference,
  noteToolFailure,
  noteTurnEnd,
  estimateDivisionPlanCost,
  executorTaskPrompt,
  recordRouteSavings,
  routingSettingsOf,
} from '../model-routing.js';
import { appendNotice, broadcastMessageEnd, broadcastMessageStart } from '../host/commands.js';
import { deliverSteerMessages } from '../host/turns.js';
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
      const resolved = await resolveRequestTarget(ctx);
      if (resolved.kind === 'continue') continue;
      if (resolved.kind === 'break') break;
      const { target } = resolved;
      const routed = target.routed;
      const requestProfileId = target.profileId;
      const requestGroupId = target.groupId;
      const model = target.model;

      const built = await prepareRequest(ctx, target);
      const state = openRequest(ctx, target, built);
      const step: StepSignals = { signal: stepSignal, cancelled: stepCancelled };
      if ((await sendRequest(ctx, target, state, step)) === 'continue') continue;
      const { assistant } = state;

      const settled = await settleResponse(ctx, target, state, step);
      if (settled === 'continue') continue;
      if (settled === 'break') break;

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
