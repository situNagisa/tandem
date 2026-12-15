// 检查点、改动审阅与提交前 AI 评审。

import type { ModelEffortLevel } from './model.js'

export interface Checkpoint {
  id: string;
  sessionId: string;
  messageId: string;       // 触发本轮的用户消息 id
  createdAt: number;
  files: { path: string; existed: boolean }[]; // 本轮被 Write/Edit 改动的文件（相对 cwd）
}

export interface RewindInput { checkpointId: string; restoreFiles: boolean; restoreConversation: boolean; messageId?: string }

// GET  /api/sessions/:id/checkpoints -> Checkpoint[]
// POST /api/sessions/:id/rewind RewindInput -> Session   恢复到该用户消息之前（文件和/或对话）
// 没有检查点时（旧会话/导入会话/本轮未改文件）可传空 checkpointId + messageId，仅恢复对话

// GET  /api/hooks?cwd=            -> HookSettings   汇总 ~/.claude、<cwd>/.claude 与 ~/.tandem/hooks.json
// PUT  /api/hooks { cwd?, entries } -> HookSettings  只写 ~/.tandem/hooks.json（entries 为 tandem 来源的扁平条目）
// PUT  /api/hooks/trust { cwd, trusted } -> HookSettings  项目 hooks 信任列表（~/.tandem/hooks-trust.json）
export interface FileChange { path: string; status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked'; additions: number; deletions: number; oldPath?: string }

export interface ChangesResult { isRepo: boolean; branch?: string; files: FileChange[] }

/** 单文件 diff 为空时的原因：仅文件模式变化 / 仅换行符或空白变化 / 仅重命名 / 确实没有差异。 */
export type DiffEmptyReason = 'mode' | 'eol' | 'rename' | 'none'

// 评审在后台只读子会话中运行，结果按行挂到改动审阅；不影响主会话，除非用户采纳意见。
export type AiReviewSeverity = 'blocker' | 'warn' | 'nit'

export type AiReviewVerdict = 'commit' | 'suggest' | 'blocker'

export interface AiReviewFinding {
  id: string;
  file: string;
  /** 新文件行号（1-based）；找不到对应 diff 行时会被 Host 丢弃。 */
  line: number;
  endLine?: number;
  severity: AiReviewSeverity;
  title: string;
  detail: string;
  suggestion?: string;
}

export interface AiReviewRun {
  id: string;
  sessionId: string;
  status: 'running' | 'done' | 'error';
  verdict?: AiReviewVerdict;
  summary?: string;
  findings: AiReviewFinding[];
  /** 模型给出但指向不存在行/文件的条目数。 */
  ignored: number;
  /** 模型输出不是合法 JSON 时保留的原文（面板作为总评展示）。 */
  fallbackText?: string;
  /** 改动过大，只评审了部分文件。 */
  truncated?: boolean;
  model?: string;
  error?: string;
  createdAt: number;
  finishedAt?: number;
}

export interface AiReviewSettings {
  /** 留空表示使用「审查」子代理预设，没有则该会话当前模型。 */
  profileId?: string;
  groupId?: string;
  model?: string;
  effort?: ModelEffortLevel;
  /** 有 blocker 时禁止提交（默认只提示）。 */
  blockOnBlocker?: boolean;
}

// POST /api/sessions/:id/ai-review { paths? } -> { review: AiReviewRun }（立即返回 running，后台执行）
// GET  /api/sessions/:id/ai-review/:reviewId -> { review: AiReviewRun }
// GET  /api/sessions/:id/ai-review -> { review?: AiReviewRun }（最近一次）
// POST /api/sessions/:id/ai-review/:reviewId/false-positive { findingId } -> { ok: true }（写入项目记忆）

// GET  /api/sessions/:id/changes                 -> ChangesResult
// GET  /api/sessions/:id/changes/diff?path=      -> { path: string; diff: string; emptyReason?: DiffEmptyReason; truncated?: true }  (统一 diff 文本；超大时截断)
// POST /api/sessions/:id/changes/revert {paths}  -> ChangesResult  丢弃这些文件的工作区改动
// POST /api/sessions/:id/changes/commit {message, paths?} -> { ok: boolean; commit?: string; error?: string }
// 行内评论：客户端把评论拼成一条用户消息发送（"关于 src/a.ts 第 12 行：..."），无需新接口。
