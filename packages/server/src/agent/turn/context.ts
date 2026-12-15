// 一轮的上下文：会话、运行时状态、跨阶段共享的环境，以及本轮的累计量。
// runTurn 创建它，各个阶段从它读环境、写累计量，代替散在闭包里的局部变量。
import type {
  HookEntry,
  ModelRoutingSettings,
  PermissionRequest,
  RoutePlan,
  RouteRole,
} from '@tandem/protocol';
import type { Host } from '../../host.js';
import type { SessionRecord, SessionRuntime, ToolDefinition } from '../../types.js';
import type { RouteSignals } from '../../model-routing.js';
import { routingSettingsOf } from '../../model-routing.js';
import { turnsOf } from '../../conversation/index.js';
import { startRun } from '../../run-state.js';

export interface TurnResult {
  reason: 'done' | 'interrupted' | 'error';
  error?: string;
  /** 本轮最后一条 assistant 文本（子代理用于回传结果）。 */
  lastText?: string;
  /** 本轮对应的用户消息 id（收件箱跳转定位用）。 */
  turnMessageId?: string;
}

export interface TurnOptions {
  /** 子代理会话里不暴露 Task，防止递归。 */
  allowTask?: boolean;
  /** Host 重启后的续跑：补完悬空 tool_use（重新请求审批/只读重放）后继续。 */
  resume?: { pendingPermissions: PermissionRequest[] };
  /** 恢复时的触发消息 id（runState 中记录）。 */
  turnMessageId?: string;
  /** 分工路由：本轮规则分类结果。 */
  routePlan?: RoutePlan;
}

export interface TurnRun {
  host: Host;
  rec: SessionRecord;
  rt: SessionRuntime;
  options: TurnOptions;
  abort: AbortController;
  /** 本轮开始时会话的状态（自动路由的成功/失败信号）。 */
  entryStatus: SessionRecord['status'];
  allowTask: boolean;
  routingSettings?: ModelRoutingSettings;
  routePlan?: RoutePlan;
  mainRole?: RouteRole;
  turnMessageId?: string;
  /** 本项目 + 全局 secrets 的打码函数：工具输出、Hook 反馈、模型请求都经过它。 */
  redact: (text: string) => string;

  // 本轮累计量
  reason: 'done' | 'interrupted' | 'error';
  errorText?: string;
  loopCompleted: boolean;
  effortDropped?: string;
  effortNoticeShown: boolean;
  /** 上游按最大值纠正过输出上限：本轮出一条提示，写明请求用的值与上游给出的值；不落盘。 */
  limitCorrected?: number;
  limitNoticeShown: boolean;
  /** 单轮内最多自动压缩两次，避免在极端历史下反复请求压缩模型 */
  autoCompacts: number;
  /** 单轮内最多交接三次，避免备用分组也不可用时无限切换 */
  handoffs: number;
  /** 自动路由：本轮是否出现工具失败（用于简单成功计数）与难度判断缓存 */
  turnHadToolFailure: boolean;
  judgedDifficulty?: RouteSignals['judge'];
  judgeAttempted: boolean;
  stopHookAttempts: number;
}

/** 本轮使用的工具、Hook 与打码函数；由 prepareTurn 在 try 内补齐。 */
export interface TurnContext extends TurnRun {
  tools: ToolDefinition[];
  hookEntries: HookEntry[];
  /** 本轮的 SessionStart 与 UserPromptSubmit hook 附加上下文。 */
  promptHookContext: string;
}

/** 进入一轮：运行时状态与本轮累计量。运行意图、工具与 Hook、SessionStart 在 prepareTurn 里做。 */
export function startTurn(host: Host, rec: SessionRecord, options: TurnOptions): TurnRun {
  const rt = host.ensureRuntime(rec.id);
  const entryStatus = rec.status;
  rt.running = true;
  rt.interrupted = false;
  rt.turnCostUsd = 0;
  rt.costCapHit = false;
  rt.divisionConfirmed = false;
  const abort = new AbortController();
  rt.abort = abort;
  const allowTask = options.allowTask !== false;
  const routingSettings = rec.autoRoute ? routingSettingsOf(host) : undefined;
  const routePlan = options.routePlan;
  const mainRole: RouteRole | undefined = routePlan?.mode === 'division' ? 'planner' : undefined;
  const turnMessageId = options.turnMessageId ?? turnsOf(rec.messages).at(-1)?.id;
  const redact = host.secrets.redactorFor(rec.cwd);
  return {
    host,
    rec,
    rt,
    options,
    abort,
    entryStatus,
    allowTask,
    routingSettings,
    routePlan,
    mainRole,
    turnMessageId,
    redact,
    reason: 'done',
    loopCompleted: false,
    effortDropped: undefined,
    effortNoticeShown: false,
    limitCorrected: undefined,
    limitNoticeShown: false,
    autoCompacts: 0,
    handoffs: 0,
    turnHadToolFailure: false,
    judgedDifficulty: undefined,
    judgeAttempted: false,
    stopHookAttempts: 0,
  };
}

/** 一轮的准备：运行意图落盘、工具与 Hook、SessionStart 与附加上下文（在收尾范围内执行）。 */
export async function prepareTurn(run: TurnRun): Promise<TurnContext> {
  const { host, rec, rt, options, abort, allowTask, turnMessageId, redact } = run;
  // 运行意图落盘：Host 崩溃/重启后据此续跑；trigger 为当前轮的用户消息
  startRun(host, rec, turnMessageId);
  rt.turnMessageId = turnMessageId;

  // 按需连接项目级 MCP，并顺带重试之前失败的服务器；失败不影响本轮
  await host.mcp.prepare(rec.cwd).catch(() => {});
  const tools = host.toolDefinitions(rec, allowTask);
  const hookEntries = host.hooks.entriesForRun(rec.cwd);

  // SessionStart：每个会话首次运行时执行一次，stdout/JSON 作为附加上下文
  let sessionStartContext = '';
  if (!rt.sessionStartDone) {
    rt.sessionStartDone = true;
    const start = await host.runHooks(rec, hookEntries, 'SessionStart', {
      source: options.resume ? 'resume' : 'startup',
      signal: abort.signal,
    });
    sessionStartContext = redact(start.contexts.join('\n\n'));
  }
  const promptHookContext = redact(
    [sessionStartContext, rt.pendingHookContext].filter(Boolean).join('\n\n'),
  );
  delete rt.pendingHookContext;

  return Object.assign(run, { tools, hookEntries, promptHookContext }) as TurnContext;
}
