// Agent 循环：用户消息 -> 模型 -> 执行工具 -> 回填 tool_result -> 继续，直到没有工具调用。
import type { ContentBlock } from '@tandem/protocol';
import type { Host } from '../host.js';
import type { SessionRecord } from '../types.js';
import { errorMessage } from '../util/text.js';
import { replayUnfinishedTools } from './resume.js';
import { deliverSteerMessages } from '../host/turns.js';
import { prepareTurn, startTurn, type TurnContext, type TurnOptions, type TurnResult } from './turn/context.js';
import { resolveRequestTarget } from './turn/route.js';
import { openRequest, prepareRequest } from './turn/request-build.js';
import { sendRequest } from './turn/request.js';
import { settleResponse } from './turn/response.js';
import { confirmDivisionPlan } from './turn/division.js';
import { runToolStep } from './turn/tool-step.js';
import { completeWithoutTools } from './turn/stop.js';
import { runCheapDirect } from './turn/cheap.js';
import { endTurn, turnResult } from './turn/finish.js';
import type { StepSignals } from './turn/step.js';

export type { TurnResult, TurnOptions } from './turn/context.js';

const MAX_ITERATIONS = 100;

export async function runTurn(
  host: Host,
  rec: SessionRecord,
  options: TurnOptions = {},
): Promise<TurnResult> {
  const rt = host.ensureRuntime(rec.id);
  if (rt.running || rt.deleted) return { reason: 'error', error: '会话正在运行' };
  const run = startTurn(host, rec, options);
  try {
    const ctx = await prepareTurn(run);
    await runLoop(ctx);
  } catch (err) {
    if (run.rt.interrupted || run.abort.signal.aborted) {
      run.reason = 'interrupted';
    } else {
      run.reason = 'error';
      run.errorText = errorMessage(err);
    }
  } finally {
    endTurn(run);
  }
  return turnResult(run);
}

/** 轮的主干：续跑、便宜直做，然后「一次请求 + 它的工具执行」重复，直到不再需要请求。 */
async function runLoop(ctx: TurnContext): Promise<void> {
  const { host, rec, options } = ctx;
  // Host 重启后：先把上一条 assistant 里悬空的 tool_use 处理掉（只读重放/补错误结果/恢复审批）
  if (options.resume) {
    await replayUnfinishedTools(host, rec, ctx.abort.signal, ctx.hookEntries, options.resume);
  }
  // 便宜直做：整条消息交给执行者子代理，主会话不请求模型，只落一条结果。
  await runCheapDirect(ctx);
  if (!ctx.loopCompleted) {
    for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
      if ((await runIteration(ctx)) === 'break') break;
    }
  }
  if (!ctx.loopCompleted && ctx.reason === 'done') {
    ctx.reason = 'error';
    ctx.errorText = `超过最大工具调用轮数（${MAX_ITERATIONS}），已停止`;
  }
}

/** 一步：选账号/模型 -> 发请求 -> 落账 -> 没有工具就收尾，有工具就确认分工并执行。 */
async function runIteration(ctx: TurnContext): Promise<'continue' | 'break'> {
  const { host, rec, rt, abort } = ctx;
  if (rt.interrupted || abort.signal.aborted) {
    ctx.reason = 'interrupted';
    return 'break';
  }
  // 「立即插队」请求送达：同一轮里先送达待送达的插队消息，再发下一次请求（CONV-13）
  if (rt.steerRequested) {
    rt.steerRequested = false;
    deliverSteerMessages(host, rec);
  }
  // 这一步的取消信号：点「立即插队」只中断当前这一步（模型输出或工具执行），本轮继续
  const stepAbort = new AbortController();
  rt.stepAbort = stepAbort;
  const step: StepSignals = {
    signal: AbortSignal.any([abort.signal, stepAbort.signal]),
    cancelled: () => stepAbort.signal.aborted && !abort.signal.aborted,
  };

  host.setStatus(rec, 'running');
  if (ctx.routePlan?.mode === 'division' && rt.costCapHit) {
    host.appendLocalAssistant(rec, '本轮已达成本上限，已停止继续请求；执行结果见上。');
    ctx.reason = 'done';
    ctx.loopCompleted = true;
    return 'break';
  }
  const resolved = await resolveRequestTarget(ctx);
  if (resolved.kind !== 'ok') return resolved.kind;
  const { target } = resolved;

  const built = await prepareRequest(ctx, target);
  const state = openRequest(ctx, target, built);
  if ((await sendRequest(ctx, target, state, step)) === 'continue') return 'continue';
  const { assistant } = state;
  const settled = await settleResponse(ctx, target, state, step);
  if (settled !== 'fallThrough') return settled;

  if (rt.interrupted || abort.signal.aborted) ctx.reason = 'interrupted';
  const toolUses = assistant.content.filter(
    (b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use',
  );
  if (toolUses.length === 0) return completeWithoutTools(ctx, assistant);

  // 分工前确认：拦截本轮第一批 Task 调用，展示可编辑的计划卡；确认后再执行。
  const division = await confirmDivisionPlan(ctx, toolUses);
  if (division.cancel) return 'break';
  return runToolStep(ctx, toolUses, division.activeToolUses, division.deletedTaskResults, step);
}
