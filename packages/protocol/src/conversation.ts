// 会话：摘要、完整会话、创建/更新输入、外部会话、会话分页与轮次大纲。

import type { AutoRouteSavings, ModelRouteDecision, RoutePreference } from './model-routing.js'
import type { PermissionMode, SessionPlan } from './exec-permissions.js'
import type { ReasoningEffort } from './model.js'
import type { DelegationStrategy, SessionEnv } from './base.js'
import type { Usage } from './model-usage.js'
import type { ContextBreakdown } from './conversation-context.js'
import type { HandoffState, QuotaEstimate } from './conversation-handoff.js'
import type { Message, PendingSends } from './conversation-messages.js'

export type SessionStatus = 'idle' | 'running' | 'waiting_permission' | 'retrying' | 'error';

export interface RetryInfo {
  /** 第几次重试（从 1 开始）。 */
  attempt: number;
  /** 下一次重试的时间（epoch ms）。 */
  nextAt: number;
  /** 最近一次失败原因（已截断）。 */
  lastError?: string;
}

export interface SessionSummary {
  id: string;
  title: string;
  cwd: string;             // 会话工作目录（在 host 机器上）
  profileId: string;
  groupId?: string;        // 选用账号下的哪个分组（无分组账号不填）
  model: string;
  /** 自动模型路由：每轮在「设置 → 模型路由」候选池中选择模型。 */
  autoRoute?: boolean;
  /** 取向覆盖；缺省跟随全局 modelRouting.preference。 */
  routeBias?: RoutePreference;
  /** 最近一次自动路由决策（当前生效模型与理由）。 */
  route?: ModelRouteDecision;
  /** 自动路由累计节省（对比全程使用强力档）。 */
  routeSavings?: AutoRouteSavings;
  permissionMode: PermissionMode;
  effort?: ReasoningEffort; // 思考强度：映射到 Anthropic thinking budget / OpenAI reasoning_effort；模型不支持时忽略
  /** 会话级上下文窗口：true=1M，false=200K，缺省按分组/模型能力。只影响本地预算（压缩阈值与上下文卡），请求本身不改。 */
  longContext?: boolean;
  /** 分工；缺省按 Host 设置（默认 less）。 */
  delegation?: DelegationStrategy;
  status: SessionStatus;
  /** 模型请求因网络错误/超时连续失败后进入「等待网络」：下一次重试时间与原因。 */
  retryInfo?: RetryInfo;
  /** Host 重启后检测到未完成运行，按设置暂停等待用户确认（POST /api/sessions/:id/resume）。 */
  resumePaused?: boolean;
  pinned?: boolean;        // 全局置顶（显示在侧栏「置顶」区）
  pinnedInProject?: boolean; // 项目内固定（只在该项目分组内置顶，与全局置顶区分）
  pinnedTurns?: string[];  // 被 pin 的轮次（用户消息 id），轮次导航中特殊显示
  archived?: boolean;      // 归档（列表默认隐藏）
  unread?: boolean;        // 回合已完成、用户尚未打开过；读取接口 POST /api/sessions/:id/read 清除
  env?: SessionEnv;        // 会话执行环境，用于侧栏按 项目/分支 自动归类
  importedFrom?: { source: ExternalSource; id: string }; // 从 Claude Code / Codex 导入的副本
  forkedFrom?: { sessionId: string; messageId?: string; title?: string }; // 分叉来源：会话页显示「分叉自」，父会话在分叉点显示子会话入口
  scheduledBy?: { id: string; name: string }; // 由定时任务创建；侧栏显示小时钟，tooltip 为任务名
  parentId?: string;       // Task 子代理会话指向主会话（孙代理指向子代理）
  parentToolUseId?: string; // 派发该子代理的 Task 工具 tool_use id；会话图据此把子代理挂到具体轮次（缺这个字段的会话按标题兜底）
  depth?: number;          // 0 主会话 / 1 子代理 / 2 孙代理…；侧栏只显示主会话（parentId 为空）
  worktree?: { path: string; branch: string; baseBranch: string }; // 隔离分支会话
  board?: { boardId: string; cardId: string; boardName?: string }; // 任务看板卡片会话：不进侧栏会话列表，从看板进入
  createdAt: number;
  updatedAt: number;
  usage: Usage;
  /** 提交前 AI 评审累计用量（已计入 usage，单列展示）。 */
  aiReviewUsage?: Usage;
  /** 最近一次请求的上下文占用（随 session_updated 推送，也可 GET /api/sessions/:id/context）。 */
  context?: ContextBreakdown;
  /** 配额将尽时的交接状态（卡片/等待/已交接）；无交接时不填。 */
  handoff?: HandoffState;
  /** 按最近几轮消耗速度预估的剩余可跑轮数。 */
  quota?: QuotaEstimate;
  /** 本项目（仓库根或 cwd）+ 全局可用的 secret 数量；右栏「详情」显示，不含值。 */
  secretsCount?: number;
  /** 演示工作区会话：界面显示「演示数据」，不计入真实用量与搜索索引。 */
  demo?: boolean;
  /** 所属演示场景 id（用于重新播放与清除）。 */
  demoScenario?: string;
}

export interface CreateSessionInput {
  cwd: string;
  profileId: string;
  groupId?: string;
  /** 传 'auto' 表示启用自动模型路由（仍需 profileId 作为回退账号）。 */
  model?: string;
  autoRoute?: boolean;
  /** 取向：省钱 / 均衡 / 质量优先；缺省跟随全局设置。 */
  routeBias?: RoutePreference;
  permissionMode?: PermissionMode;
  effort?: ReasoningEffort;
  delegation?: DelegationStrategy;
  /** 上下文窗口：true=1M，false=200K；缺省按分组默认或模型能力。 */
  longContext?: boolean;
  title?: string;
  worktree?: { branch?: string };
}

// cwd：会话中途切换工作目录（下一轮生效，重新检测 env）
export type UpdateSessionInput = Partial<Pick<SessionSummary, 'title' | 'profileId' | 'groupId' | 'model' | 'autoRoute' | 'routeBias' | 'permissionMode' | 'pinned' | 'pinnedInProject' | 'archived' | 'effort' | 'delegation' | 'longContext' | 'cwd' | 'pinnedTurns'>>;

// 原则：只读原软件的文件，绝不写回；"导入"= 复制成 Tandem 会话后继续（可换任意模型）。
export type ExternalSource = 'claude-code' | 'codex';

export interface ExternalSession {
  source: ExternalSource;
  id: string;              // 原软件的会话 id
  title: string;           // 首条用户消息摘要
  cwd: string;
  updatedAt: number;
  messageCount: number;
  importedSessionId?: string; // 已导入过则给出对应 Tandem 会话 id
}

/** 一个会话里的一条原线：压缩之前的原貌，冻结、只读。会话正在往后写的那条是当前线。 */
export interface SessionLine {
  id: string;
  /** 冻结时间（开出下一条线的那次压缩发生的时间）。 */
  frozenAt: number;
  /** 接替它的那条线里的摘要消息 id。 */
  summaryId: string;
  turnCount: number;
  messageCount: number;
}

export interface Session extends SessionSummary {
  /** 当前线的消息（分页视图只含尾部一页）。 */
  messages: Message[];
  /** 当前线的完整轮次大纲。轮只由服务端判定，客户端使用这份结果。 */
  turns: SessionTurnMark[];
  /** 原线，按产生顺序；没有压缩过的会话是空数组。最后一项对应最近一次压缩。 */
  lines: SessionLine[];
  todos: Todo[];
  plan?: SessionPlan;
  /** 待送达的插队 / 排队消息：刷新页面后据此恢复气泡下的操作与输入框上方的队列条。 */
  pending?: PendingSends;
  /** 分页视图（subscribe 带 tail / GET ?tail=）：会话消息总数。 */
  totalMessages?: number;
  /** 分页视图：本次下发消息的第一条 id；客户端用它作为向前翻页的 before 锚点。 */
  firstMessageId?: string;
  /** 分页视图：是否还有更早的消息未下发。 */
  hasEarlier?: boolean;
  /** 分页视图：本次下发的第一条消息所在的轮（轮开头那条消息的 id）；它之前没有轮时不填。 */
  firstMessageTurnId?: string;
}

export interface Todo { content: string; status: 'pending' | 'in_progress' | 'completed' }

// GET /api/sessions/:id/messages?before=<messageId>&limit=<N> -> MessagePage
//   向前翻页：返回 before 之前（不含）最近 limit 条消息，按时间顺序；before 缺省时返回尾部一页。
//   around=<messageId> 可改为取该消息附近的一页（大纲/全文搜索跳到未加载的轮时使用）。
//   after=<messageId> 取该消息之后（不含）的 limit 条消息，供窗口向后接续。
//   countAfter=<messageId> 只返回计数：countAfter 为这条消息及其之后的消息条数，messages 为空。
// GET /api/sessions/:id/turns -> SessionTurns
//   轮次大纲用的轻量索引：每轮用户消息的 id 与前 80 字摘要，不读取 / 下发全文。
// GET /api/sessions/:id/message-block?messageId=&index= -> { block: ContentBlock }
//   取单条消息的完整内容块（超大工具输出“显示全部”用）；也可用 toolUseId= 定位。
// GET /api/sessions/:id/compaction/:noticeId -> { summary: string; messages: Message[] }
//   压缩提示展开「查看原文」：返回被压掉的原始消息（仅最近一次压缩留档）。
// POST /api/sessions/:id/compaction/:noticeId/undo -> Session
//   撤销压缩：恢复压缩前的消息（noticeId 必须是最近一次压缩；会话运行中返回 409）。
export interface MessagePage {
  messages: Message[];
  totalMessages: number;
  /** 本页第一条消息 id；客户端作为下一次 before 翻页的锚点。 */
  firstMessageId?: string;
  /** 本页最后一条消息 id（按需段拼接时判断相邻）。 */
  lastMessageId?: string;
  /** 完整消息顺序中紧接本页之后的消息 id；undefined 表示已到会话末尾。 */
  nextMessageId?: string;
  /** 是否还有更早的消息。 */
  hasEarlier: boolean;
  /** 是否还有更新的消息（around 页用）。 */
  hasLater?: boolean;
  /** 本页第一条消息所在的轮（轮开头那条消息的 id）；它之前没有轮时不填。 */
  firstMessageTurnId?: string;
  /** countAfter= 时：这条消息及其之后的消息条数（回退对话框据此显示将删除多少条）。 */
  countAfter?: number;
}

/** 一轮的统计，由服务端给出；客户端只显示，不自己按轮汇总。 */
export interface TurnStats {
  /** 这一轮目前占用的上下文（估算 token）；轮次图按它着色。 */
  contextTokens: number;
  /** 这一轮里所有模型请求的用量之和；还没有带用量的回复时不带。 */
  usage?: Usage;
  /** usage 里含 Task 子代理（含孙代理）的用量。 */
  subagents?: true;
  /** 这一轮各次模型请求的耗时之和（毫秒）。 */
  durationMs?: number;
  /** 这一轮工具执行的耗时之和（毫秒）。 */
  toolDurationMs?: number;
  /** 这一轮首次请求的首 token 延迟（毫秒）。 */
  firstTokenMs?: number;
}

export interface SessionTurnMark {
  /** 这一轮在它所在的线上的序号，从 1 起。 */
  turn: number;
  /** 该轮用户消息 id（用于大纲跳转与定位）。 */
  messageId: string;
  /** 用户消息首行，最多 80 字。 */
  preview: string;
  stats: TurnStats;
}

export interface SessionTurns {
  totalMessages: number;
  turns: SessionTurnMark[];
}

/** 读一条原线：GET /api/sessions/:id/lines/:lineId。 */
export interface SessionLineView {
  line: SessionLine;
  /** 这条线尾部的一页消息；更早的用 GET /api/sessions/:id/messages?line=<线id>&before= 取。 */
  messages: Message[];
  /** 这条线的完整轮次大纲。 */
  turns: SessionTurnMark[];
  totalMessages: number;
  firstMessageId?: string;
  firstMessageTurnId?: string;
  hasEarlier: boolean;
}
// GET /api/sessions/:id/messages 与 /turns 接受 line=<线id>（不带 = 当前线）；线 id 不存在返回 404。

// POST /api/sessions/:id/resume -> SessionSummary  恢复被暂停的重启会话

// CreateSessionInput 新增可选 worktree?: { branch?: string }：在 cwd 所在仓库创建 git worktree（~/.tandem/worktrees/<repo>/<branch>），会话 cwd 指向它。
// POST /api/sessions/:id/worktree/merge {strategy:'merge'|'squash'} -> { ok; error? }   合回 baseBranch
// DELETE 会话时若有 worktree：未提交改动则 409，带 ?force=1 才删除
