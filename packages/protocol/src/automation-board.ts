// 任务看板：看板、卡片、执行配置与合并。

import type { ModelEffortLevel } from './model.js'
import type { PermissionMode } from './exec-permissions.js'
import type { AiReviewRun } from './exec-changes.js'
import type { PrCheck, PrChecksState, PrState } from './exec-vcs.js'

// 一块看板属于一个项目目录；每张卡运行时 = 一个顶层会话（SessionSummary.board 标记，不设 parentId）。
export type BoardCardStatus = 'todo' | 'queued' | 'running' | 'approval' | 'review' | 'done' | 'failed';

export const BOARD_COLUMNS: BoardCardStatus[] = ['todo', 'queued', 'running', 'approval', 'review', 'done', 'failed'];

export interface BoardExec {
  preset?: string;               // 子代理预设名：带来模型/权限/工具白名单/附加提示
  profileId?: string;
  groupId?: string;
  model?: string;
  effort?: ModelEffortLevel;
  permissionMode?: PermissionMode; // 缺省 acceptEdits
  worktree?: boolean;            // git 仓库内缺省 true；false 或非 git 目录时同目录同时只跑一张卡
  budgetUsd?: number;            // 单卡花费上限，缺省不限
  maxRetries?: number;           // 回合出错后同会话重试次数，缺省 1
  gate?: boolean;                // 审批门：回合结束后停在 review，人通过后才算 done、下游才启动
  aiReview?: boolean;            // 完成后用提交前 AI 评审看这张卡的 diff；有 blocker 时停在 review
}

export interface BoardCardResult {
  summary: string;               // 最后一条 assistant 文本
  files: number;
  additions: number;
  deletions: number;
  branch?: string;
  commit?: string;
  costUsd: number;
  durationMs: number;
  mergedAt?: number;
  mergeError?: string;
  /** 最近一次合并冲突的文件（仓库相对路径）；成功合并后清除。 */
  conflictFiles?: string[];
}

export interface BoardCard {
  id: string;
  title: string;
  prompt: string;
  deps: string[];
  status: BoardCardStatus;
  order: number;                 // 列内排序（升序）
  exec: BoardExec;
  sessionId?: string;
  attempts: number;              // 已用的自动重试次数
  result?: BoardCardResult;
  error?: string;
  /** 运行中最近一次工具活动的一行描述（服务端按会话实时推导，不落盘）。 */
  activity?: string;
  /** 排队中的阻塞原因：waiting=等依赖；upstream_failed=有依赖失败；slot=等并发槽；dir=同目录有卡在跑。 */
  blocked?: 'waiting' | 'upstream_failed' | 'slot' | 'dir';
  /** review 时用户打回的意见（下次运行注入）。 */
  reviewNote?: string;
  /** 内部：最近一次发给会话的任务说明，用于编辑提示词后重试时重新下发。 */
  sentPrompt?: string;
  /** worktree 合入依赖分支后的起点提交：结果统计只算本卡自己的改动。 */
  baseCommit?: string;
  /** 失败重试的最早时间（epoch ms）；排队中的卡到点才会被调度。 */
  retryAt?: number;
  /** 由卡片会话通过 ProposeCards 提议：来源卡片标题（「由 X 提议」）。 */
  proposedBy?: string;
  /** 来源卡片 id。 */
  proposedByCardId?: string;
  /**
   * 这张卡完成后的 AI 评审结果快照（随看板落盘，重启后仍可查看）。
   * findings 的 file/line 对应卡片分支相对 baseCommit 的 diff。
   */
  review?: AiReviewRun;
  startedAt?: number;
  finishedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export type BoardMergePolicy = 'manual' | 'auto';

export interface Board {
  id: string;
  name: string;
  cwd: string;                   // 项目目录（通常是仓库根）
  isGit: boolean;
  baseBranch?: string;
  maxParallel: number;           // 1–8，缺省 2
  mergePolicy: BoardMergePolicy;
  defaults: BoardExec;           // 看板默认执行配置（卡 > 看板）
  /** 自动接受卡片会话的提议：>0 时，一次提议不超过该张数就直接排队；0/缺省 = 关。 */
  autoAcceptProposals?: number;
  /** 最近一次"开 PR"的集成分支与 PR/CI 状态。 */
  pr?: BoardPrState;
  cards: BoardCard[];
  createdAt: number;
  updatedAt: number;
}

/** 看板聚合 PR：多张已完成卡按依赖顺序合到集成分支后开一个 PR。 */
export interface BoardPrState {
  branch: string;
  cardIds: string[];
  url?: string;
  number?: number;
  state?: PrState;
  checksState?: PrChecksState;
  checks?: PrCheck[];
  updatedAt: number;
  error?: string;
}

export interface BoardSummary {
  id: string;
  name: string;
  cwd: string;
  counts: Record<BoardCardStatus, number>;
  /** 需要人处理的卡数：approval + review + failed。 */
  needsMe: number;
  costUsd: number;
  updatedAt: number;
}

export type BoardInput = Partial<
  Pick<Board, 'name' | 'cwd' | 'maxParallel' | 'mergePolicy' | 'defaults' | 'autoAcceptProposals'>
>;

export interface BoardCardInput {
  title?: string;
  prompt?: string;
  deps?: string[];
  exec?: BoardExec;
  /** 创建时直接放行（queued）；缺省 todo。 */
  status?: 'todo' | 'queued';
}

/** ProposeCards 工具入参：卡片会话在回合中提议的后续工作。 */
export interface BoardProposalCard {
  title: string;
  prompt: string;
  /** 其他提议卡的标题或 1-based 序号，也可以是看板已有卡的 id/标题。 */
  dependsOn?: string[];
}

export interface BoardPlanDraft {
  ref: string;                   // 草稿内部引用（deps 用它指向其他草稿）
  title: string;
  prompt: string;
  deps: string[];
  preset?: string;
  gate?: boolean;
}

export type BoardCardAction =
  | 'start'
  | 'unqueue'
  | 'stop'
  | 'retry'
  | 'approve'
  | 'reject'
  | 'merge'
  /** done 且最近一次合并冲突：让卡片会话在自己的 worktree 里解决冲突并提交，仍需用户再点合并。 */
  | 'resolve';

/** 卡片分支相对起点的单文件改动统计。 */
export interface BoardCardFileChange {
  path: string;
  additions: number;
  deletions: number;
}

/** 卡片分支相对起点（baseCommit / 基准分支）的完整 diff，供合并前预览与「查看改动」。 */
export interface BoardCardDiff {
  branch?: string;
  base?: string;
  files: BoardCardFileChange[];
  diff: string;
  /** diff 过大时只返回前 1MB / 2 万行。 */
  truncated?: boolean;
}

/** 卡片会话里最近一次测试/检查命令的输出摘录。 */
export interface BoardCardCheck {
  command: string;
  output: string;
  isError: boolean;
  at?: number;
}

/** 合并前预览：列出将要合并的卡、目标分支与每张卡改动的文件。 */
export interface BoardMergePreviewCard {
  id: string;
  title: string;
  branch: string;
  files: number;
  additions: number;
  deletions: number;
  fileList: BoardCardFileChange[];
}

export interface BoardMergePreview {
  /** 合并目标分支（看板基准分支）。 */
  baseBranch?: string;
  /** 按依赖顺序排列的待合并卡；没有可合并卡时为空。 */
  cards: BoardMergePreviewCard[];
}

export interface BoardPrInput {
  cardIds: string[];
  /** 目标分支；缺省看板基准分支。 */
  base?: string;
}

export interface BoardPrResult {
  ok: boolean;
  error?: string;
  branch?: string;
  /** PR 创建/刷新后的看板状态。 */
  pr?: BoardPrState;
  /** 合并冲突的文件（创建集成分支时）。 */
  conflictFiles?: string[];
}

// GET    /api/boards                          -> BoardSummary[]
// POST   /api/boards BoardInput               -> Board（cwd 必填；defaults.profileId 缺省取第一个账号）
// GET    /api/boards/:id                      -> Board（cards 含实时 activity/blocked）
// PUT    /api/boards/:id BoardInput           -> Board
// DELETE /api/boards/:id                      -> {ok}（运行中的卡先中断；卡会话保留但解除看板标记）
// POST   /api/boards/:id/cards BoardCardInput -> BoardCard（deps 成环/不存在返回 400）
// PUT    /api/boards/:id/cards/:cid BoardCardInput -> BoardCard（title/prompt/deps/exec 仅 todo/queued/failed 可改）
// DELETE /api/boards/:id/cards/:cid           -> {ok}（其他卡对它的依赖一并移除）
// POST   /api/boards/:id/cards/:cid/action {action, note?, strategy?: 'merge'|'squash'} -> BoardCard
// POST   /api/boards/:id/cards/:cid/move {beforeId?: string|null}  -> Board（列内排序：放到 beforeId 之前，null=列尾）
// POST   /api/boards/:id/merge-all {strategy?} -> {merged: string[]; failed: {cardId: string; error: string}[]}
// GET    /api/boards/:id/merge-preview        -> BoardMergePreview（合并前确认：目标分支、卡与文件清单）
// GET    /api/boards/:id/cards/:cid/diff      -> BoardCardDiff（卡片分支相对起点的 diff；?path= 只看一个文件）
// GET    /api/boards/:id/cards/:cid/checks    -> {check?: BoardCardCheck}（卡片会话里最近一次测试/检查结果）
// POST   /api/boards/:id/plan {goal}          -> {drafts: BoardPlanDraft[]}（只返回草稿，不创建）
// POST   /api/boards/:id/plan/apply {drafts}  -> {cards: BoardCard[]}（确认后创建，状态 todo）
// POST   /api/boards/:id/pr {cardIds, base?}  -> BoardPrResult（按依赖顺序合到集成分支并开 PR；未安装 gh/glab 时返回 error）
// GET    /api/boards/:id/pr                   -> {pr?: BoardPrState}（用 gh/glab 刷新状态与 CI）
// GET    /api/boards/:id/vcs                  -> VcsState（看板目录的 PR 能力检测，给"没有 gh"的指引）
// 卡片会话内的 ProposeCards 工具直接落成 todo 卡（proposedBy 标记来源）；autoAcceptProposals>0 且数量不超过 N 时直接 queued。
// 卡片执行配置 aiReview=true：完成后对卡片分支（baseCommit..HEAD）跑只读 AI 评审；有 blocker 时停在 review。
// 合并冲突时 result.conflictFiles 记录冲突文件；action=resolve 让卡片会话在 worktree 解决，仍需用户再点 merge。
// WS board_updated {boardId} 广播：客户端重新拉取该看板；收件箱 kind=board 见 InboxEvent.board。
