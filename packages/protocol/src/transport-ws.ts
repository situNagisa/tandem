// 传输层：WebSocket 客户端与服务端消息。

import type { ContentBlock, ConversationQuote, Message, PendingSends } from './conversation-messages.js'
import type { TurnRouteOverride } from './model-routing.js'
import type { HookEventNotice, PermissionDecision, PermissionRequest, SessionPlan } from './exec-permissions.js'
import type { BudgetAlert, HostInfo } from './host.js'
import type { TeamIdentity, TeamPresence } from './workspace-accounts.js'
import type { Session, SessionSummary, SessionTurnMark, Todo } from './conversation.js'
import type { InboxEvent, InboxSnapshot } from './nav.js'
import type { VcsState } from './exec-vcs.js'
import type { InjectionSnapshot } from './conversation-context.js'
import type { BrowserState, PreviewState } from './host-tools.js'
import type { BackgroundTask } from './exec-tools.js'
import type { WikiJob } from './host-projects.js'
import type { DemoState } from './demo.js'
import type { EvalRunSummary } from './automation.js'

export type ClientMsg =
  // 订阅；带 sinceSeq 时服务端补发 seq>sinceSeq 的事件（缓冲不够则改发 snapshot）。
  // tail：快照只下发最近 N 条消息（并附带 totalMessages/firstMessageId），更早历史按需翻页；
  // 不传 tail 时下发全量快照。
  | { type: 'subscribe'; sessionId: string; sinceSeq?: number; tail?: number }
  | { type: 'unsubscribe'; sessionId: string }
  | { type: 'subscribe_inbox'; sinceSeq?: number } // 订阅全 Host 收件箱；带 sinceSeq 时先补发
  | { type: 'unsubscribe_inbox' }
  | { type: 'send'; sessionId: string; content: ContentBlock[]; route?: TurnRouteOverride; quotes?: ConversationQuote[]; mode?: 'steer' | 'queue' }  // 发送用户消息；运行中 mode 缺省为插队、'queue' 为排队
  | { type: 'interrupt'; sessionId: string }        // 中断当前轮（Esc）
  | { type: 'cancel_pending'; sessionId: string; pendingId: string }       // 取消一条待送达消息（取消并编辑 / 编辑 / 删除）
  | { type: 'send_pending_now'; sessionId: string; pendingId: string }     // 立即插队 / 立即发送
  | { type: 'retry_now'; sessionId: string }        // 等待网络重试期间立即重试
  | { type: 'permission'; requestId: string; decision: PermissionDecision; reason?: string } // reason 仅用于 ExitPlanMode 的“继续完善”反馈
  | { type: 'ping' };

export type ServerMsg =
  | { type: 'hello'; host: HostInfo; me?: TeamIdentity }
  // subscribe 后先下发快照；带 tail 时只含尾部消息，并给出总条数与首条 id（更早历史走 messages 接口）。
  | {
      type: 'session_snapshot';
      session: Session;
      pendingPermissions: PermissionRequest[];
      totalMessages?: number;
      firstMessageId?: string;
      truncated?: boolean;
    }
  | { type: 'session_updated'; session: SessionSummary }   // 广播给所有连接（用于列表刷新）
  | { type: 'session_deleted'; sessionId: string }
  // 模型账号或分组的数据变了（任一客户端保存、删除，或上游纠正了某个模型的输出上限）：客户端重新取账号数据。
  | { type: 'profiles_changed' }
  // 新消息（用户消息也走这里，用于多端同步）；这条消息开一轮时带 turn。
  | { type: 'message_start'; sessionId: string; message: Message; turn?: SessionTurnMark }
  | { type: 'block_delta'; sessionId: string; messageId: string; index: number; delta: BlockDelta }
  // 最终完整消息，客户端以此为准覆盖；turn 是这条消息所在的轮的最新标记（统计随之更新）。
  | { type: 'message_end'; sessionId: string; message: Message; turn?: SessionTurnMark }
  | { type: 'message_removed'; sessionId: string; messageId: string }    // 消息被收回（取消待送达的插队消息等）
  | { type: 'pending'; sessionId: string; pending: PendingSends }        // 待送达消息变化（跨端同步气泡操作与队列条）
  | { type: 'permission_request'; request: PermissionRequest; sessionId?: string } // sessionId=广播所属会话（子代理冒泡时为主会话），供客户端按会话 seq 排序
  | { type: 'permission_resolved'; requestId: string; sessionId: string; decision: PermissionDecision }
  | { type: 'todos'; sessionId: string; todos: Todo[] }
  | { type: 'plan'; sessionId: string; plan?: SessionPlan }                 // 计划提交/批准/拒绝
  | ({ type: 'hook_event' } & HookEventNotice)                              // Hook 执行记录（成功默认不展示）
  | ({ type: 'budget_alert' } & BudgetAlert)                                // 预算告警：全局广播，触发会话内同时插 notice
  | { type: 'turn_end'; sessionId: string; reason: 'done' | 'interrupted' | 'error'; error?: string }
  | { type: 'inbox_snapshot'; snapshot: InboxSnapshot }                     // 订阅收件箱后的全量（或补齐失败时）
  | { type: 'inbox_event'; event: InboxEvent }                             // 收件箱增量事件
  | { type: 'vcs_updated'; sessionId: string; state: VcsState }            // 当前会话 PR/CI 状态变化（60s 轮询）
  | { type: 'injections'; sessionId: string; injections: InjectionSnapshot } // 本轮系统提示的注入段落清单/变化
  | { type: 'browser_state'; sessionId: string; state: BrowserState }      // 浏览器当前页面/最新截图（工具调用后刷新）
  | { type: 'preview_state'; sessionId: string; state: PreviewState }      // 应用预览：打开/刷新/改完自动刷新后的状态
  | { type: 'presence'; sessionId: string; viewers: TeamPresence[] }       // 正在查看该会话的连接（含所有者）
  // 外部会话（Claude Code / Codex）文件有变动，客户端应重新拉取列表
  | { type: 'task_updated'; sessionId: string; task: BackgroundTask; content?: string; since?: number; truncated?: boolean }
  | { type: 'schedules_updated' }
  | { type: 'wiki_updated'; project: string }                 // Wiki 页面/元数据变化，客户端刷新
  | { type: 'wiki_job'; job: WikiJob }                        // 生成/更新进度
  | { type: 'board_updated'; boardId: string }
  | { type: 'demo_updated'; state: DemoState }                // 演示工作区创建/重播/清除
  | { type: 'eval_run_updated'; run: EvalRunSummary }
  | { type: 'external_sessions_changed' }
  // 设备：串口实时字节流（来自会话已挂载的设备）与设备/挂载列表变化
  | { type: 'device_output'; sessionId: string; mountId: string; deviceId: string; chunk: string; cursor: number; at: number }
  | { type: 'devices_updated'; sessionId?: string; hostId?: string }
  | { type: 'error'; message: string }
  | { type: 'pong' };

// 会话级事件序号：所有带 sessionId 的 ServerMsg 都附带 seq（单会话内单调递增），客户端记录最后 seq 用于断线重放。
export type SeqServerMsg = ServerMsg & { seq?: number };

export type BlockDelta =
  | { kind: 'block_start'; block: ContentBlock }     // 新 block 出现（tool_use 时 input 可能为空对象）
  | { kind: 'text'; text: string }                   // 追加到 text/thinking block
  | { kind: 'tool_input'; partialJson: string };	     // 追加 tool_use 的入参 JSON 片段

// GET    /api/host                    -> HostInfo
// 工作站模式下 /api/profiles 保留一个版本做兼容：服务端转发到账号级存储（/api/workstation/profiles），
// 主机只返回掩码与元数据；本地模式仍是主机自己的 profiles.json。
// GET    /api/profiles                -> Profile[]
// POST   /api/profiles  ProfileInput  -> Profile
// PUT    /api/profiles/:id            -> Profile
// DELETE /api/profiles/:id
// POST   /api/profiles/:id/test       -> { ok: boolean; error?: string }   测试 key 可用（body: { groupId?, keyId? }，缺省测分组当前可用 Key）
// POST   /api/models  ListModelsInput -> { ok: boolean; models: ModelInfo[]; error?: string }  从 provider 拉取模型列表
// GET    /api/sessions                -> SessionSummary[]   (按 updatedAt 倒序)
// POST   /api/sessions CreateSessionInput -> SessionSummary
// GET    /api/sessions/:id            -> Session（全量；?tail=N 只含尾部 + totalMessages/firstMessageId/hasEarlier）
// GET    /api/sessions/:id/messages?before=&limit= -> MessagePage  向前翻页（见「会话分页」）
// GET    /api/sessions/:id/turns      -> SessionTurns  轮次大纲（轮号 / 消息 id / 前 80 字）
// GET    /api/sessions/:id/message-block?messageId=&index= -> { block: ContentBlock }  完整内容块
// PATCH  /api/sessions/:id UpdateSessionInput -> SessionSummary  (运行中切换模型/账号：下一轮生效)
// DELETE /api/sessions/:id
// POST   /api/sessions/:id/fork { messageId? } -> SessionSummary   分叉：复制到 messageId（含）为止的历史为新会话，写 forkedFrom；缺省复制全部
// GET    /api/sessions/:id/branches   -> { current?: string; branches: string[] }   cwd 所在仓库的本地分支
// POST   /api/sessions/:id/checkout { branch, create?: boolean } -> SessionSummary  会话中途切换分支（有未提交改动时 409）
// POST   /api/sessions/:id/worktree { branch? } -> SessionSummary  会话中途切到新 worktree 中继续（之后的工具都在 worktree 内执行）
// POST   /api/sessions/:id/read       -> SessionSummary  标记已读（多端同步，清除 unread）
// GET    /api/search?q=&filters=      -> SearchResponse  本机全文索引（Tandem + Claude Code / Codex）
// GET    /api/sessions/:id/export     -> Session（完整）   POST /api/sessions/import { session: Session; cwd?: string } -> SessionSummary
//        跨 Host 迁移会话：客户端从 A 导出、向 B 导入（cwd 可改为 B 上的目录），实现"中途更换主机"
// GET    /api/fs/list?path=           -> FsEntry[]   目录选择器
// GET    /api/fs/git?path=            -> FsGitResult 目录所在仓库与当前分支
// GET    /api/fs/complete?cwd=&q=     -> string[]    @文件/文件夹 补全（相对 cwd 的路径；文件夹以 / 结尾）
// POST   /api/fs/exist { cwd?, paths } -> FsExistResult  批量查询文件引用是否存在（只算文件）
// GET    /api/external-sessions?source=   -> ExternalSession[]    扫描 ~/.claude/projects、~/.codex/sessions
// GET    /api/external-sessions/:source/:id -> Session            只读预览（转换为 Tandem 消息格式）
// POST   /api/external-sessions/:source/:id/import -> SessionSummary  复制为 Tandem 会话
// POST   /api/config/export ConfigExportInput -> ConfigBundle
// POST   /api/config/import ConfigImportInput -> ConfigImportResult
// GET    /api/fs/read?path=&cwd=        -> { path: string; content: string; truncated: boolean; isBinary: boolean; size: number; language?: string }
//        文件预览：path 可为绝对路径或相对 cwd；限制在 Host 用户可读范围内，>1MB 截断
// POST   /api/fs/reveal { path }       -> { ok: boolean }  在 Host 本机用系统文件管理器/编辑器打开（仅当客户端与 Host 同机时有意义）
// GET    /api/commands                -> SlashCommand[]   （含用户可调用的 skills，source 为 skill）
