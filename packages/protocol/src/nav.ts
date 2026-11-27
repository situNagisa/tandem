// 查找：全文搜索索引与收件箱事件流。

import type { ExternalSource } from './conversation.js'
import type { PermissionDecision, PermissionRequest } from './exec-permissions.js'
import type { DivisionPlanRequest } from './model-routing.js'
import type { BudgetAlert } from './host.js'
import type { PrChecksState } from './exec-vcs.js'
import type { HandoffState } from './conversation-handoff.js'

export type SearchSource = 'tandem' | ExternalSource;

export type SearchStatusFilter = 'all' | 'running' | 'waiting_permission' | 'error' | 'unread';

export interface SearchFilters {
  /** 只看某个来源；缺省 all。 */
  source?: SearchSource | 'all';
  /** 项目名（仓库名或 cwd basename）；缺省 all。 */
  project?: string;
  status?: SearchStatusFilter;
  /** 归档会话默认不参与搜索。 */
  includeArchived?: boolean;
}

export interface SearchHighlight {
  start: number;
  end: number;
}

export interface SearchHit {
  source: SearchSource;
  /** Tandem 会话 id；外部会话为原软件会话 id。 */
  sessionId: string;
  /** 命中消息 id；空会话只有标题命中时为空字符串。 */
  messageId: string;
  /** 命中消息在会话 messages 数组中的下标；-1 表示仅标题命中。 */
  messageIndex: number;
  title: string;
  project: string;
  role: 'user' | 'assistant';
  /** 命中片段（已截取上下文，未转义）。 */
  snippet: string;
  /** 高亮区间，相对 snippet。 */
  highlights: SearchHighlight[];
  updatedAt: number;
  score: number;
}

export interface SearchResponse {
  q: string;
  tookMs: number;
  total: number;
  hits: SearchHit[];
}

// 客户端连上 WS 后发 subscribe_inbox，服务端把全 Host 的审批/回合结束/预算等摘要推给该连接。
// 事件按 Host 内全局 seq 单调递增，客户端重连时带 sinceSeq 补齐；缓冲不覆盖则收到 inbox_snapshot。
export type InboxEventKind = 'permission' | 'permission_resolved' | 'turn_end' | 'budget' | 'ci' | 'eval' | 'board' | 'handoff' | 'division_plan'

export interface InboxEvent {
  seq: number;
  kind: InboxEventKind;
  at: number;
  /** 来源会话；预算告警等 Host 级事件可缺省。 */
  sessionId?: string;
  sessionTitle?: string;
  /** 审批来自子代理/孙代理时的来源标题与层级。 */
  sourceTitle?: string;
  depth?: number;
  /** kind=permission 时为完整审批请求（ExitPlanMode 的计划内容在 input.plan）。 */
  permission?: PermissionRequest;
  /** kind=division_plan：分工计划待确认。 */
  divisionPlan?: DivisionPlanRequest;
  /** 是计划待批准（ExitPlanMode），客户端显示为「计划审批」。 */
  plan?: boolean;
  requestId?: string;
  decision?: PermissionDecision;
  turnReason?: 'done' | 'interrupted' | 'error';
  /** kind=turn_end：该回合的用户消息 id，收件箱行点击后可直接滚到这一轮。 */
  messageId?: string;
  /** 只进历史聚合，不计未读、不发系统通知（看板卡片会话等后台回合）。 */
  silent?: boolean;
  error?: string;
  budget?: BudgetAlert;
  /** 预算告警绑定的会话（触发本次用量的会话）。 */
  budgetSessionId?: string;
  budgetSessionTitle?: string;
  /** 预算告警的可读描述，如「今日 公司 Anthropic 预算已用 80%」。 */
  budgetText?: string;
  /** kind=ci：PR 状态 / CI 检查变化。 */
  ci?: {
    prNumber: number;
    prUrl: string;
    checksState?: PrChecksState;
    checkName?: string;
    /** 可读描述，如「PR #12 CI 失败：build」。 */
    text: string;
  };
  /** kind=eval：评测运行开始/进度/结束。 */
  eval?: {
    runId: string;
    suite: string;
    status: 'running' | 'done' | 'cancelled';
    finished: number;
    total: number;
    /** 可读描述，如「评测完成：3/4 通过」。 */
    text: string;
  };
  /** kind=board：任务看板卡片待评审/失败/整块跑完。 */
  board?: {
    boardId: string;
    boardName: string;
    cardId?: string;
    cardTitle?: string;
    event: 'review' | 'failed' | 'finished' | 'proposal';
    text: string;
  };
  /** kind=handoff：额度将尽，等待用户选择切换/等待/暂停。 */
  handoff?: { state: HandoffState; text: string };
  /** 演示工作区产生的事件；清除演示数据时一并移除。 */
  demo?: boolean;
}

export interface InboxSnapshot {
  /** Host 当前收件箱 seq；客户端记录用于下次 sinceSeq。 */
  seq: number;
  /** 最近的事件（按 seq 升序，最多数百条）。 */
  events: InboxEvent[];
  /** 当前仍未处理的审批（服务端权威状态，包含事件缓冲里已被挤掉的旧请求）。 */
  pending: InboxEvent[];
}

// GET /api/search?q=&filters=  -> SearchResponse
// filters 为 SearchFilters 的 JSON（URL 编码）；也接受 source/project/status/includeArchived 单独查询参数。
// 中文按字符 + bigram、英文按词建立倒排索引，短语命中由 Host 做精确过滤。
