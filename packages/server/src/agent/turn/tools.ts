// 工具调用执行：按调用顺序分批（相邻只读工具并行），逐个过 Hook、审批后执行，
// 产出与每个 tool_use 配对的 tool_result。
import type { ContentBlock, HookEntry } from '@tandem/protocol';
import type { Host } from '../../host.js';
import type { SessionRecord, ToolContext, ToolResult } from '../../types.js';
import { executeTool } from '../../tools/index.js';
import { isReadOnlySubagentInput } from '../../tools/task.js';
import { truncateMiddle } from '../../util/text.js';
import { toolFinished, toolStarted } from '../../run-state.js';
import {
  AUTH_DENIED_TEXT,
  EMPTY_TOOL_OUTPUT,
  HOOK_BLOCKED_NO_REASON,
  PLAN_APPROVED_TEXT,
  PLAN_REVISE_TEXT,
} from './notices.js';

/** 这些工具之间没有副作用，可以并行执行。 */
const PARALLEL_TOOLS = new Set(['Read', 'Glob', 'Grep']);

export type ToolUse = Extract<ContentBlock, { type: 'tool_use' }>;

export interface ToolRunContext {
  host: Host;
  rec: SessionRecord;
  hookEntries: HookEntry[];
  redact: (text: string) => string;
}

export async function executeToolUses(
  ctx: ToolRunContext,
  toolUses: ToolUse[],
  signal: AbortSignal,
): Promise<ContentBlock[]> {
  const perTool: ContentBlock[][] = new Array(toolUses.length);
  for (const batch of batchesOf(toolUses)) {
    if (batch.length === 1) {
      perTool[batch[0]!] = await runOneTool(ctx, toolUses[batch[0]!], signal);
    } else {
      await Promise.all(
        batch.map(async (index) => {
          perTool[index] = await runOneTool(ctx, toolUses[index], signal);
        }),
      );
    }
  }
  return perTool.flat();
}

// 按调用顺序分批：相邻只读工具并行，写类工具等待前面的调用完成。
// 不能把所有只读工具提到最前，否则同批的 Write 后 Read 会读到旧内容。
function batchesOf(toolUses: ToolUse[]): number[][] {
  const batches: number[][] = [];
  let reads: number[] = [];
  toolUses.forEach((tool, index) => {
    const parallel =
      tool.name === 'Task' ? isReadOnlySubagentInput(tool.input) : PARALLEL_TOOLS.has(tool.name);
    if (parallel) {
      reads.push(index);
      return;
    }
    if (reads.length > 0) {
      batches.push(reads);
      reads = [];
    }
    batches.push([index]);
  });
  if (reads.length > 0) batches.push(reads);
  return batches;
}

async function runOneTool(ctx: ToolRunContext, tool: ToolUse, signal: AbortSignal): Promise<ContentBlock[]> {
  const { host, rec, hookEntries, redact } = ctx;
  if (signal.aborted) {
    return [{ type: 'tool_result', toolUseId: tool.id, content: '用户中断', isError: true }];
  }
  const pre = await host.runHooks(rec, hookEntries, 'PreToolUse', {
    toolName: tool.name,
    toolInput: tool.input,
    toolUseId: tool.id,
    signal,
  });
  if (pre.blocked) {
    const feedback = pre.feedback.join('\n');
    return [
      {
        type: 'tool_result',
        toolUseId: tool.id,
        content: redact(
          `Hook 阻止了该工具调用：\n${feedback !== '' ? feedback : HOOK_BLOCKED_NO_REASON}`,
        ),
        isError: true,
      },
    ];
  }

  // ExitPlanMode：不执行工具，转为计划审批；批准后切换权限模式并继续本轮
  if (tool.name === 'ExitPlanMode') {
    const planArg =
      tool.input && typeof tool.input === 'object'
        ? (tool.input as Record<string, unknown>).plan
        : '';
    const decision = await host.requestPlanApproval(rec, planArg, tool.id, signal);
    const reason = decision.reason;
    return [
      {
        type: 'tool_result',
        toolUseId: tool.id,
        content: decision.allowed
          ? reason !== undefined
            ? reason
            : PLAN_APPROVED_TEXT
          : `计划未获批准：${reason !== undefined ? reason : PLAN_REVISE_TEXT}`,
        ...(decision.allowed ? {} : { isError: true }),
      },
    ];
  }

  const auth = await host.authorize(rec, tool.name, tool.input, tool.id, signal);
  if (!auth.allowed) {
    return [
      {
        type: 'tool_result',
        toolUseId: tool.id,
        content: redact(auth.reason !== undefined ? auth.reason : AUTH_DENIED_TEXT),
        isError: true,
      },
    ];
  }
  const editedPath =
    tool.input && typeof tool.input === 'object'
      ? (tool.input as Record<string, unknown>).file_path
      : undefined;
  // 记录进行中的工具：Host 在同一时刻崩溃后，恢复时据此判断哪些不能自动重放
  toolStarted(host, rec, tool.id, tool.name);
  const outcome = await callTool(ctx, tool, signal);
  if (outcome.interrupted) {
    return [{ type: 'tool_result', toolUseId: tool.id, content: '用户中断', isError: true }];
  }
  return recordToolResult(ctx, tool, outcome.res, editedPath, signal);
}

type ToolCallOutcome =
  | { interrupted: true }
  | { interrupted: false; res: Awaited<ReturnType<typeof executeTool>> };

/** 工具的运行环境：正常执行与 Host 重启后的只读重放共用这一份。 */
export function toolContextFor(
  host: Host,
  rec: SessionRecord,
  tool: ToolUse,
  signal: AbortSignal,
  redact: (text: string) => string,
): ToolContext {
  return {
    cwd: rec.cwd,
    session: rec,
    env: host.env,
    signal,
    updateTodos: (todos: SessionRecord['todos']) => host.updateTodos(rec, todos),
    setUsage: (usage: SessionRecord['usage']) => {
      rec.usage.inputTokens += usage.inputTokens;
      rec.usage.outputTokens += usage.outputTokens;
      host.store.markDirty(rec.id, false);
    },
    runSubagent: (input: {
      description: string;
      prompt: string;
      subagentType?: string;
      model?: string;
      role?: import('@tandem/protocol').RouteRole;
      domain?: import('@tandem/protocol').RouteDomain;
      toolUseId?: string;
    }) => host.runSubagent(rec, { ...input, toolUseId: tool.id }, signal),
    getSkill: (name: string) => host.skills.resolve(name, rec.cwd),
    ...(rec.board
      ? { proposeCards: (input: unknown) => host.boards.proposeFromSession(rec, input) }
      : {}),
    home: host.home,
    memory: host.memory,
    wiki: host.wiki,
    backgroundTasks: host.tasks,
    browser: host.browser,
    devices: host.devices,
    secretEnv: host.secrets.envFor(rec.cwd, 'bash'),
    sandbox: host.sandboxProfileFor(tool.id),
    snapshot: (absPath: string, before: Buffer | undefined) => host.snapshotForCheckpoint(rec, absPath, before),
    redact,
  };
}

/** 执行工具：MCP 工具走对应服务器；定义缺失的 mcp__ 工具按错误结果返回，不落回本地实现。 */
export async function runToolCall(
  host: Host,
  rec: SessionRecord,
  tool: ToolUse,
  toolCtx: ToolContext,
  signal: AbortSignal,
): Promise<ToolResult> {
  if (tool.name.startsWith('mcp__')) {
    const mcp = host.toolDefinition(tool.name, rec.cwd)?.mcp;
    if (!mcp) {
      return { content: `MCP 工具 ${tool.name} 没有可用的服务器定义（会话 ${rec.id}）`, isError: true };
    }
    return host.mcp.callTool(mcp.server, mcp.tool, tool.input, signal);
  }
  return executeTool(tool.name, tool.input, toolCtx);
}

/** 执行已经通过审批的工具；被中断时工具抛 AbortError，按「用户中断」处理。 */
async function callTool(ctx: ToolRunContext, tool: ToolUse, signal: AbortSignal): Promise<ToolCallOutcome> {
  const toolCtx = toolContextFor(ctx.host, ctx.rec, tool, signal, ctx.redact);
  try {
    return { interrupted: false, res: await runToolCall(ctx.host, ctx.rec, tool, toolCtx, signal) };
  } catch (err) {
    // 被中断时工具可能直接抛 AbortError：补一条「用户中断」结果，保持历史有效
    if (signal.aborted) return { interrupted: true };
    throw err;
  }
}

/** 工具结果加工（截断、打码、PostToolUse Hook 反馈）、配对的 tool_result 与落盘标记。 */
async function recordToolResult(
  ctx: ToolRunContext,
  tool: ToolUse,
  res: Awaited<ReturnType<typeof executeTool>>,
  editedPath: unknown,
  signal: AbortSignal,
): Promise<ContentBlock[]> {
  const { host, rec, hookEntries, redact } = ctx;
  let content = redact(truncateMiddle(res.content !== '' ? res.content : EMPTY_TOOL_OUTPUT));
  const post = await host.runHooks(rec, hookEntries, 'PostToolUse', {
    toolName: tool.name,
    toolInput: tool.input,
    toolUseId: tool.id,
    toolResponse: content,
    signal,
  });
  if (post.blocked && post.feedback.length > 0) {
    content += redact(`\n\n[Hook 反馈]\n${post.feedback.join('\n')}`);
  }
  const blocks: ContentBlock[] = [
    {
      type: 'tool_result',
      toolUseId: tool.id,
      content,
      ...(res.isError ? { isError: true } : {}),
      ...(res.subagent ? { subagent: res.subagent } : {}),
    },
  ];
  if (res.images) blocks.push(...res.images);
  // 工具结果已拿到：立即 fsync（含 inFlightTools 清理），供重启恢复判断
  toolFinished(host, rec, tool.id);
  if (
    (tool.name === 'Write' || tool.name === 'Edit') &&
    !res.isError &&
    typeof editedPath === 'string' &&
    editedPath
  ) {
    host.preview.noteFileChange(rec.id, editedPath);
  }
  return blocks;
}
