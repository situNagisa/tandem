// 自动化：定时任务与评测。

import type { ModelEffortLevel } from './model.js'
import type { PermissionMode } from './exec-permissions.js'
import type { DelegationStrategy } from './base.js'
import type { PromptTemplateKey } from './exec-prompts.js'
import type { Usage } from './model-usage.js'
import type { Message } from './conversation-messages.js'

// cron 为 5 段标准表达式；为便于本机测试也接受 6 段（首段为秒）。由 Host 进程内调度，不依赖公网。
export type ScheduleTargetKind = 'new' | 'session' | 'wiki';

export interface ScheduleTarget {
  kind: ScheduleTargetKind;
  /** kind=session 时追加到该会话。 */
  sessionId?: string;
}

export interface ScheduleRunRecord {
  at: number;
  sessionId?: string;
  ok: boolean;
  error?: string;
}

export interface Schedule {
  id: string;
  name: string;
  cron: string;
  enabled: boolean;
  target: ScheduleTarget;
  cwd: string;
  profileId?: string;      // kind=new 时必填；kind=session 时缺省沿用会话
  groupId?: string;
  model?: string;
  effort?: ModelEffortLevel;
  permissionMode: PermissionMode; // 默认 acceptEdits；bypassPermissions 必须显式选择
  prompt: string;
  /** Host 未运行时错过触发点，启动后补跑一次（仅一次）。 */
  catchUp?: boolean;
  /** 计算字段：下次触发时间（epoch ms），禁用时为空。 */
  nextRunAt?: number;
  lastRun?: ScheduleRunRecord;
  createdAt: number;
  updatedAt: number;
}

export type ScheduleInput = Omit<Schedule, 'id' | 'createdAt' | 'updatedAt' | 'nextRunAt' | 'lastRun'> & { id?: string };

// 用例存 ~/.tandem/evals/<suite>/<case>.json；运行时每个 用例×配置 在独立临时目录中
// 以 bypassPermissions 跑一遍 agent，记录轨迹、检查命令、用量与耗时。
export type EvalSnapshotMode = 'git' | 'copy';

export interface EvalSnapshot {
  mode: EvalSnapshotMode;
  /** 原会话工作目录（展示用）。 */
  cwd: string;
  /** mode=git：仓库根目录与保存时记录的 commit hash。 */
  repoPath?: string;
  commit?: string;
  /** 保存时仓库有未提交改动（快照只包含该 commit）。 */
  dirty?: boolean;
  /** mode=copy：复制出的快照目录（位于 ~/.tandem/evals 下）。 */
  snapshotPath?: string;
  sizeBytes?: number;
}

export interface EvalCase {
  suite: string;
  name: string;
  title: string;
  /** 截取起点：原会话中的用户消息 id。 */
  startMessageId?: string;
  initialPrompt: string;
  snapshot: EvalSnapshot;
  /** 用户写的通过标准（供评审模型判断）。 */
  passCriteria?: string;
  /** 自动检查命令，退出码 0 视为通过。 */
  checkCommand?: string;
  sourceSession?: { id: string; title: string };
  createdAt: number;
}

export interface EvalConfig {
  id: string;
  name: string;
  profileId: string;
  groupId?: string;
  model: string;
  effort?: ModelEffortLevel;
  delegation?: DelegationStrategy;
  /** 仅对该评测配置生效的提示词覆盖（key -> 文本），不写回全局设置。 */
  promptOverrides?: Partial<Record<PromptTemplateKey, string>>;
}

export interface EvalReviewer {
  profileId: string;
  groupId?: string;
  model: string;
}

export interface EvalCheckResult {
  command: string;
  exitCode: number | null;
  ok: boolean;
  output: string;
  durationMs: number;
}

export interface EvalReviewResult {
  verdict: 'pass' | 'fail';
  reason: string;
  model: string;
}

export type EvalCellStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface EvalResult {
  caseName: string;
  caseTitle: string;
  configId: string;
  configName: string;
  status: EvalCellStatus;
  /** agent 回合是否正常结束。 */
  completed: boolean;
  /** 综合完成、检查命令与评审模型后的结论。 */
  passed: boolean;
  check?: EvalCheckResult;
  review?: EvalReviewResult;
  /** 模型请求轮数（assistant 消息数）。 */
  turns: number;
  toolCalls: number;
  usage: Usage;
  costUsd?: number;
  durationMs: number;
  finalAnswer?: string;
  error?: string;
  /** 完整轨迹；列表接口不返回，详情接口返回。 */
  messages?: Message[];
}

export interface EvalRun {
  id: string;
  suite: string;
  status: 'running' | 'done' | 'cancelled';
  startedAt: number;
  finishedAt?: number;
  configs: EvalConfig[];
  reviewer?: EvalReviewer;
  concurrency: number;
  total: number;
  finished: number;
  results: EvalResult[];
}

export interface EvalRunSummary extends Omit<EvalRun, 'results' | 'configs'> {
  configs: Array<Pick<EvalConfig, 'id' | 'name' | 'model'>>;
  results: Array<Omit<EvalResult, 'messages'>>;
}

export interface SaveEvalCaseInput {
  sessionId: string;
  /** 从这条用户消息开始截取；缺省为第一条用户消息。 */
  messageId?: string;
  suite?: string;
  name?: string;
  passCriteria?: string;
  checkCommand?: string;
}

export interface StartEvalRunInput {
  suite: string;
  caseNames?: string[];
  configs: EvalConfig[];
  concurrency?: number;
  reviewer?: EvalReviewer;
}

// GET    /api/schedules            -> Schedule[]（含 nextRunAt）
// POST   /api/schedules ScheduleInput -> Schedule
// PUT    /api/schedules/:id ScheduleInput -> Schedule
// DELETE /api/schedules/:id
// POST   /api/schedules/:id/run    -> { ok: boolean; sessionId?: string; error?: string }  立即运行一次
// 由定时任务新建的会话带 SessionSummary.scheduledBy，侧栏显示小时钟。
// 斜杠命令 /schedule 由客户端拦截并打开「定时任务」设置页。

// GET    /api/evals/suites                  -> { suites: string[] }
// GET    /api/evals/cases?suite=            -> { cases: EvalCase[] }
// POST   /api/evals/cases SaveEvalCaseInput -> EvalCase
// DELETE /api/evals/cases/:suite/:name
// GET    /api/evals/runs                    -> EvalRunSummary[]（按开始时间倒序，不含轨迹）
// POST   /api/evals/runs StartEvalRunInput  -> EvalRun（后台运行）
// GET    /api/evals/runs/:id                -> EvalRun（含完整轨迹）
// POST   /api/evals/runs/:id/cancel         -> { ok: boolean }
// WS: eval_run_updated  运行进度变化（收件箱另有 eval 事件）
