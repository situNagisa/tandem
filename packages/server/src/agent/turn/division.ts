// 分工前确认：拦截本轮第一批 Task 调用，展示可编辑的计划卡；确认后按用户的决定调整子任务。
import { randomUUID } from 'node:crypto';
import type {
  ContentBlock,
  DivisionPlanDecision,
  DivisionPlanRequest,
  Message,
  RoutePlan,
} from '@tandem/protocol';
import type { TurnContext } from './context.js';
import type { ToolUse } from './tools.js';
import { estimateDivisionPlanCost, noteLearnedPreference, routingSettingsOf } from '../../model-routing.js';
import { broadcastMessageEnd, broadcastMessageStart } from '../../host/commands.js';

export interface DivisionOutcome {
  /** 用户取消了本轮。 */
  cancel: boolean;
  activeToolUses: ToolUse[];
  /** 已确定不派发、直接回填给模型的 task 结果。 */
  deletedTaskResults: Map<string, ContentBlock>;
}

/** 需要确认时弹卡并等用户决定；不需要时原样返回工具调用。 */
export async function confirmDivisionPlan(
  ctx: TurnContext,
  toolUses: ToolUse[],
): Promise<DivisionOutcome> {
  const plan = ctx.routePlan;
  const deletedTaskResults = new Map<string, ContentBlock>();
  const unchanged: DivisionOutcome = { cancel: false, activeToolUses: toolUses, deletedTaskResults };
  if (plan?.mode !== 'division' || ctx.rt.divisionConfirmed) return unchanged;
  const taskUses = toolUses.filter((tool) => tool.name === 'Task');
  if (taskUses.length === 0) return unchanged;

  const estimated = estimateDivisionPlanCost(
    ctx.host,
    plan,
    taskUses.map((tool) => {
      const input = tool.input as Record<string, unknown> | undefined;
      return typeof input?.prompt === 'string' ? input.prompt : '';
    }),
    ctx.host.routeBiasFor(ctx.rec),
  );
  if (!needsConfirmation(ctx, plan, estimated)) return unchanged;

  const request = buildPlanRequest(ctx.rec.id, plan, taskUses, estimated);
  showPlanCard(ctx, request, estimated);
  const decision = await ctx.host.waitDivisionPlan(ctx.rec, request, ctx.abort.signal);
  ctx.rt.divisionConfirmed = true;
  if (decision.action === 'cancel') {
    ctx.reason = 'interrupted';
    return { cancel: true, activeToolUses: taskUses, deletedTaskResults };
  }
  if (decision.action === 'direct') markDirect(ctx, plan, taskUses, deletedTaskResults);
  else applyPlanEdits(taskUses, decision, deletedTaskResults);
  return {
    cancel: false,
    activeToolUses: toolUses.filter((tool) => !deletedTaskResults.has(tool.id)),
    deletedTaskResults,
  };
}

/** 按分工设置的价格门槛决定要不要弹卡。 */
function needsConfirmation(ctx: TurnContext, plan: RoutePlan, estimated: number): boolean {
  const division = routingSettingsOf(ctx.host)?.division;
  const confirm = division?.confirm ?? 'expensive';
  const threshold = division?.confirmOverUsd ?? 0.05;
  return confirm === 'always' || (confirm === 'expensive' && (plan.specialist || estimated > threshold));
}

function buildPlanRequest(
  sessionId: string,
  plan: RoutePlan,
  taskUses: ToolUse[],
  estimated: number,
): DivisionPlanRequest {
  return {
    id: randomUUID(),
    sessionId,
    tasks: taskUses.map((tool, index) => {
      const input = (tool.input ?? {}) as Record<string, unknown>;
      const taskRole =
        input.role === 'executor' || input.role === 'specialist'
          ? input.role
          : plan.specialist
            ? 'specialist'
            : 'executor';
      const fallbackModel =
        taskRole === 'specialist'
          ? plan.specialistModel ?? plan.executorModel
          : plan.executorModel;
      return {
        id: `task-${index + 1}`,
        toolUseId: tool.id,
        description: typeof input.description === 'string' ? input.description : '子任务',
        prompt: typeof input.prompt === 'string' ? input.prompt : '',
        role: taskRole,
        ...(typeof input.domain === 'string'
          ? { domain: input.domain as import('@tandem/protocol').RouteDomain }
          : { domain: plan.domain }),
        ...(typeof input.model === 'string'
          ? { model: input.model }
          : fallbackModel
            ? { model: fallbackModel }
            : {}),
      };
    }),
    estimatedCostUsd: estimated,
    reason: plan.reason,
    createdAt: Date.now(),
  };
}

function showPlanCard(ctx: TurnContext, request: DivisionPlanRequest, estimated: number): void {
  const { host, rec } = ctx;
  const planMessage: Message = {
    id: randomUUID(),
    role: 'assistant',
    content: [
      {
        type: 'text',
        text: `分工计划待确认 · ${request.tasks.length} 个子任务 · 预计 $${estimated.toFixed(4)}（理由：${request.reason}）`,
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
}

/** 用户选择改为直接做：不再派发这批子任务，由主模型继续。 */
function markDirect(
  ctx: TurnContext,
  plan: RoutePlan,
  taskUses: ToolUse[],
  deletedTaskResults: Map<string, ContentBlock>,
): void {
  if (ctx.rec.lastRoutePlan) {
    noteLearnedPreference(ctx.host, ctx.rec.lastRoutePlan.text, plan, 'direct');
  }
  ctx.routePlan = undefined;
  ctx.mainRole = undefined;
  for (const tool of taskUses) {
    deletedTaskResults.set(tool.id, {
      type: 'tool_result',
      toolUseId: tool.id,
      content: '用户选择改为直接做：该子任务不再派发，由主模型继续。',
    });
  }
}

/** 确认卡上的编辑：删除的子任务不派发，其余按用户的角色/模型/领域改写工具入参。 */
function applyPlanEdits(
  taskUses: ToolUse[],
  decision: DivisionPlanDecision,
  deletedTaskResults: Map<string, ContentBlock>,
): void {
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
