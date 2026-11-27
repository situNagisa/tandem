// 版本控制：仓库能力、PR 与 CI 状态。

// Host 通过本机已安装并登录的 GitHub CLI (gh) / GitLab CLI (glab) 操作远程仓库，
// 不在 Host 内保存任何托管平台令牌。
export type VcsProvider = 'github' | 'gitlab' | 'none' | 'other';

export interface VcsCapability {
  isRepo: boolean;
  /** 仓库根目录（Host 机器上的绝对路径）。 */
  root?: string;
  branch?: string;
  upstream?: string;
  ahead: number;
  behind: number;
  provider: VcsProvider;
  /** 远程主机名（如 github.com），不返回完整 remote URL。 */
  remoteHost?: string;
  cli: 'gh' | 'glab' | 'none';
  cliInstalled: boolean;
  authenticated: boolean;
  /** 已登录的 CLI 用户名。 */
  cliUser?: string;
  /** 安装/登录官方文档链接。 */
  docUrl?: string;
  error?: string;
}

export type PrState = 'OPEN' | 'CLOSED' | 'MERGED' | 'DRAFT' | 'UNKNOWN';

export type PrCheckStatus =
  | 'queued'
  | 'in_progress'
  | 'success'
  | 'failure'
  | 'cancelled'
  | 'skipped'
  | 'neutral'
  | 'pending'
  | 'unknown';

export interface PrCheck {
  name: string;
  status: PrCheckStatus;
  conclusion?: string;
  durationMs?: number;
  url?: string;
  workflow?: string;
  /** CI 提供方的运行 id（gh run view 用）。 */
  runId?: string;
}

export type PrChecksState = 'none' | 'pending' | 'success' | 'failure' | 'unknown';

export interface PullRequestInfo {
  number: number;
  title: string;
  state: PrState;
  url: string;
  isDraft: boolean;
  reviewDecision?: string;
  mergeable?: string;
  baseRefName?: string;
  headRefName?: string;
  updatedAt?: number;
  checks: PrCheck[];
  checksState: PrChecksState;
}

export interface VcsState {
  vcs: VcsCapability;
  pr?: PullRequestInfo;
}

export interface CreatePrInput {
  title: string;
  body?: string;
  base?: string;
  draft?: boolean;
}

export type PrMergeMethod = 'squash' | 'merge' | 'rebase';

export interface PrActionResult {
  ok: boolean;
  error?: string;
  state?: VcsState;
}

// GET  /api/sessions/:id/vcs            -> VcsState   仓库/分支/上游/CLI 能力与当前分支 PR
// GET  /api/sessions/:id/pr             -> VcsState   同 vcs（语义化别名，供 PR 面板刷新）
// POST /api/sessions/:id/pr CreatePrInput -> PrActionResult
//        先 git push -u origin HEAD，再 gh pr create / glab mr create；客户端须二次确认
// POST /api/sessions/:id/pr/merge { method: PrMergeMethod } -> PrActionResult
// POST /api/sessions/:id/pr/fix { checkName, url?, runId? } -> { ok; sent?: boolean; error? }
//        读取失败日志（gh run view <id> --log-failed，截断）并作为用户消息发给当前会话
// WS: vcs_updated   当前会话 PR 状态变化（Host 每 60s 轮询有 PR 且被订阅的会话）
