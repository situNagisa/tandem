import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ContentBlock, InjectionChange, PermissionRequest, SessionSummary, SessionTurnMark } from '@tandem/protocol'
import { GitFork } from 'lucide-react'
import { useAppStore } from '../store/useAppStore'
import { useSessionView } from './session/SessionScope'
import { cn } from '../lib/cn'
import { JumpRunner, useChatScroll, useConversation, useLocalWindow, useWindowEdges, type WindowApi } from '../conversation'
import { activeToolUses } from '../lib/turnActivity'
import { useKeepRendered } from '../lib/hooks'
import { navigate } from '../lib/router'
import { prettyModel } from '../lib/modelName'
import type { HookNotice, PermissionTrailEntry, ToolResultBlock, UiMessage } from '../lib/types'
import { PermissionCard, PermissionResultLine } from './PermissionCard'
import { ToolGroup, entriesFromMessages } from './chat/ToolGroup'
import { HookNoticeLine } from './chat/HookNoticeLine'
import { CompactionNoticeLine } from './chat/CompactionNoticeLine'
import { HandoffCard } from './chat/HandoffCard'
import { RoutePlanLine } from './chat/RoutePlanLine'
import { TurnActivity } from './chat/TurnActivity'
import { DivisionPlanCard } from './chat/DivisionPlanCard'
import { delegationLabel, routeBiasLabel } from '../lib/routeLabels'
import { UserMessage } from './chat/UserMessage'
import { AssistantMessage } from './chat/AssistantMessage'
import { ContextNote, InjectionsNote, InjectionChangeNote } from './chat/MessageNotes'
import '../styles/chat.css'

const EMPTY: UiMessage[] = []
const EMPTY_HOOKS: HookNotice[] = []
const EMPTY_REQUESTS: PermissionRequest[] = []
const EMPTY_TRAIL: PermissionTrailEntry[] = []
const EMPTY_RUNNING_TOOLS: { ids: Set<string>; name?: string } = { ids: new Set() }

function SkeletonMessages() {
  return (
    <div className="space-y-6 py-6">
      <div className="flex justify-end">
        <div className="skeleton h-11 w-[55%] rounded-2xl" />
      </div>
      <div className="space-y-2.5">
        <div className="skeleton h-3.5 w-[82%]" />
        <div className="skeleton h-3.5 w-[91%]" />
        <div className="skeleton h-3.5 w-[64%]" />
      </div>
      <div className="skeleton h-10 w-[72%] rounded-xl" />
      <div className="space-y-2.5">
        <div className="skeleton h-3.5 w-[88%]" />
        <div className="skeleton h-3.5 w-[46%]" />
      </div>
    </div>
  )
}

/**
 * 每行单独 memo：流式输出时只有正在增长的那条重新渲染，
 * 避免上千条历史消息在每次 delta 时全部参与协调。
 */
const NoticeRow = memo(function NoticeRow({
  message,
  animate,
  hostId,
  sessionId,
  canUndo,
  lineId,
}: {
  message: UiMessage
  animate: boolean
  hostId: string | null
  sessionId: string | null
  canUndo: boolean
  /** 这条摘要对应的原线还在线的登记里时的线 id（「查看原线」）。 */
  lineId?: string
}) {
  const rowRef = useRef<HTMLDivElement>(null)
  useKeepRendered(rowRef)
  const route = message.route
  const rawText = message.content
    .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join(' ')
  const text = route
    ? `自动：本轮使用 ${prettyModel(route.model)}（理由：${route.reason}）`
    : rawText
  if (message.compaction) {
    return (
      <CompactionNoticeLine
        message={message}
        hostId={hostId}
        sessionId={sessionId}
        animate={animate}
        canUndo={canUndo}
        {...(lineId ? { lineId } : {})}
      />
    )
  }
  if (message.divisionPlan) {
    return (
      <DivisionPlanCard
        request={message.divisionPlan}
        hostId={hostId}
        sessionId={sessionId}
      />
    )
  }
  if (message.routePlan) {
    return (
      <RoutePlanLine text={rawText} plan={message.routePlan} />
    )
  }
  return (
    <div
      ref={rowRef}
      className={cn('msg-row px-1 text-[12px] leading-4 text-muted', animate && 'chat-msg-enter')}
      data-message-id={message.id}
      {...(route ? { 'data-route-notice': '', title: routeDetailText(route) } : {})}
    >
      {text}
    </div>
  )
})

/** hover 时的打分明细：一条紧凑字符串，交给统一 tooltip 展示。 */
function routeDetailText(route: NonNullable<UiMessage['route']>): string {
  const scores = route.scores
  const tier = { fast: '快速', balanced: '均衡', power: '强力' }[route.tier]
  return [
    `复杂度 ${scores.complexity}/100`,
    `消息 ${scores.messageChars} 字`,
    `关键词 ${scores.keywords.length ? scores.keywords.join('、') : '无'}`,
    `上下文 ${scores.contextTokens ? `${Math.round(scores.contextTokens / 1000)}k tok` : '未计'}`,
    `图片 ${scores.hasImage ? '是' : '否'}`,
    `上轮失败 ${scores.previousFailed ? '是' : '否'}`,
    `不确定 ${scores.uncertain ? '是' : '否'}`,
    `工具深度 ${scores.toolDepth}`,
    `分工 ${delegationLabel(scores.delegation)}`,
    `取向 ${routeBiasLabel(scores.preference)}`,
    `预算压力 ${Math.round((scores.budgetPressure ?? 0) * 100)}%`,
    `档位 ${tier}${scores.escalated ? ' · 升级' : ''}${scores.downgraded ? ' · 回落' : ''}`,
  ].join('；')
}

const UserRow = memo(function UserRow({
  message,
  animate,
  readOnly,
  turnStart,
  change,
  fork,
  hook,
}: {
  message: UiMessage
  animate: boolean
  readOnly: boolean
  /** 这条消息开一轮（服务端大纲里是轮开头）。 */
  turnStart: boolean
  change?: ReactNode
  fork?: ReactNode
  hook?: ReactNode
}) {
  const rowRef = useRef<HTMLDivElement>(null)
  useKeepRendered(rowRef)
  const contexts = message.content.filter(
    (b): b is Extract<ContentBlock, { type: 'context' }> => b.type === 'context',
  )
  return (
    <div
      ref={rowRef}
      className="msg-row"
      data-message-id={message.id}
      data-turn-id={turnStart ? message.id : undefined}
      data-actions={
        message.content.some((b) => b.type === 'text' && b.text.trim()) ? 'true' : undefined
      }
    >
      {change}
      {contexts.length > 0 && (
        <div className="mb-1 space-y-0.5">
          {contexts.map((ctx, i) => (
            <ContextNote key={i} kind={ctx.kind} text={ctx.text} />
          ))}
        </div>
      )}
      <UserMessage message={message} animate={animate} readOnly={readOnly} />
      {fork}
      {hook}
    </div>
  )
})

const AssistantRow = memo(function AssistantRow({
  message,
  streaming,
  animate,
  toolResults,
  cwd,
  readOnly,
  subagentId,
  turnUser,
  checkpointId,
  runningToolIds,
  showMeta,
  fork,
  hook,
}: {
  message: UiMessage
  streaming: boolean
  animate: boolean
  toolResults?: Record<string, ToolResultBlock>
  cwd?: string
  readOnly: boolean
  subagentId?: string
  turnUser?: UiMessage
  checkpointId?: string
  runningToolIds?: Set<string>
  showMeta?: boolean
  fork?: ReactNode
  hook?: ReactNode
}) {
  const rowRef = useRef<HTMLDivElement>(null)
  useKeepRendered(rowRef)
  return (
    <div
      ref={rowRef}
      className="msg-row"
      data-message-id={message.id}
      data-streaming={streaming ? 'true' : undefined}
      data-tool-only={
        !message.content.some((b) => b.type === 'text' && b.text.trim()) &&
        message.content.some((b) => b.type === 'tool_use')
          ? 'true'
          : undefined
      }
      data-actions={
        !streaming && message.content.some((b) => b.type === 'text' && b.text.trim())
          ? 'true'
          : undefined
      }
    >
      <AssistantMessage
        message={message}
        streaming={streaming}
        animate={animate}
        toolResults={toolResults}
        cwd={cwd}
        readOnly={readOnly}
        subagentId={subagentId}
        turnUser={turnUser}
        checkpointId={checkpointId}
        runningToolIds={runningToolIds}
        showMeta={showMeta}
      />
      {fork}
      {hook}
    </div>
  )
})

const ToolRunRow = memo(function ToolRunRow({
  messages,
  animate,
  streamingId,
  toolResults,
  cwd,
  runningToolIds,
}: {
  messages: UiMessage[]
  animate: boolean
  streamingId?: string
  toolResults?: Record<string, ToolResultBlock>
  cwd?: string
  runningToolIds?: Set<string>
}) {
  const rowRef = useRef<HTMLDivElement>(null)
  useKeepRendered(rowRef)
  return (
    <div ref={rowRef} className="msg-row" data-message-id={messages[0]?.id} data-tool-only="true">
      {messages.slice(1).map((message) => (
        <span key={message.id} data-message-id={message.id} aria-hidden="true" />
      ))}
      <ToolGroup
        entries={entriesFromMessages(messages, streamingId, runningToolIds)}
        animate={animate}
        toolResults={toolResults}
        cwd={cwd}
      />
    </div>
  )
})

/** 长会话只挂载窗口里的消息：先末尾一屏多，空闲时补到初始大小（见 conversation/window.ts）。 */
export function MessageList(props: {
  showSkeleton?: boolean
  messages?: UiMessage[]
  /** 只读视图的轮（外部会话、子代理会话、原线由服务端给出）。 */
  turns?: SessionTurnMark[]
  /** 只读视图的轮次导航键；缺省按当前会话视图。 */
  conversationKey?: string
  readOnly?: boolean
  toolResults?: Record<string, ToolResultBlock>
  cwd?: string
  checkpoints?: Map<string, string>
  /** 在子代理会话的只读视图中渲染时传入，让内部 Task 卡片能定位下一层子会话。 */
  subagentId?: string
  /** 待审批请求：按 toolUseId 作为对话流里的一条消息渲染在触发它的工具调用之后。 */
  permissions?: PermissionRequest[]
  /** 消息已在外面切成一段时，窗口操作由调用方给（看原线按需向服务端接续）。 */
  window?: WindowApi
  hasEarlier?: boolean
  hasLater?: boolean
  firstMessageTurnId?: string
  /** 只读视图的窗口接口与两端标记变化时告知外层（「回到底部」与轮次图读同一个值）。 */
  onWindow?: (api: WindowApi | null, state: { hasEarlier: boolean; hasLater: boolean }) => void
}) {
  const scopedSessionId = useSessionView((s) => s?.sessionId ?? null)
  const sessionId = props.messages ? 'preview' : (scopedSessionId ?? 'none')
  const key = props.messages
    ? `preview:${props.conversationKey ?? props.messages[0]?.id ?? 'empty'}`
    : sessionId
  return <MessageListInner key={key} {...props} />
}

function MessageListInner({
  showSkeleton,
  messages: messagesProp,
  turns: turnsProp,
  conversationKey,
  readOnly = false,
  toolResults,
  cwd,
  checkpoints,
  subagentId,
  permissions = EMPTY_REQUESTS,
  window: windowProp,
  hasEarlier: hasEarlierProp,
  hasLater: hasLaterProp,
  firstMessageTurnId: firstMessageTurnIdProp,
  onWindow,
}: {
  showSkeleton?: boolean
  /** 传入时渲染这份消息（如外部会话只读预览），不读当前活动会话。 */
  messages?: UiMessage[]
  /** 只读视图的轮（外部会话、子代理会话、原线由服务端给出）。 */
  turns?: SessionTurnMark[]
  /** 消息已在外面切成一段时，窗口操作由调用方给（看原线按需向服务端接续）。 */
  window?: WindowApi
  hasEarlier?: boolean
  hasLater?: boolean
  firstMessageTurnId?: string
  /** 只读视图的轮次导航键；缺省按当前会话视图。 */
  conversationKey?: string
  readOnly?: boolean
  toolResults?: Record<string, ToolResultBlock>
  cwd?: string
  /** 用户消息 id → 检查点 id，用于操作条判断能否回退/重新生成。 */
  checkpoints?: Map<string, string>
  subagentId?: string
  permissions?: PermissionRequest[]
  onWindow?: (api: WindowApi | null, state: { hasEarlier: boolean; hasLater: boolean }) => void
}) {
  const storeSessionId = useSessionView((s) => s?.sessionId ?? null)
  const storeStreamingId = useSessionView((s) => s?.streamingMessageId)
  const storeRunning = useSessionView((s) => (messagesProp ? false : (s?.running ?? false)))
  const storeSummaryUpdatedAt = useSessionView((s) => s?.summary?.updatedAt ?? 0)
  const storeHooks = useSessionView((s) => s?.hookEvents ?? EMPTY_HOOKS)
  // 按服务端历史的真实顺序渲染：插队消息在它被送达的那一步工具结果之后、该轮回复之前。
  const hooks = messagesProp ? EMPTY_HOOKS : storeHooks
  const storeTrail = useSessionView((s) => (messagesProp ? undefined : s?.permissionTrail))
  const permissionResults = storeTrail ?? EMPTY_TRAIL
  const activeHostId = useSessionView((s) => s?.hostId ?? null)
  const storeInjections = useSessionView((s) => (messagesProp ? undefined : s?.injections))
  const handoffStatus = useSessionView((s) =>
    messagesProp ? undefined : s?.summary?.handoff?.status,
  )
  const hostSessions = useAppStore((s) =>
    activeHostId ? s.runtimes[activeHostId]?.sessions : undefined,
  )
  const sessionId = messagesProp ? null : storeSessionId
  const streamingId = messagesProp ? undefined : storeStreamingId
  const scopedLines = useSessionView((s) => (messagesProp ? undefined : s?.lines))
  const lastSummaryId = scopedLines?.[scopedLines.length - 1]?.summaryId
  // 摘要消息 id → 它对应的原线 id（这条原线还在线的登记里时才有「查看原线」）。
  const lineBySummary = useMemo(
    () => new Map((scopedLines ?? []).map((line) => [line.summaryId, line.id])),
    [scopedLines],
  )
  const rootRef = useRef<HTMLDivElement>(null)
  const scroll = useChatScroll()

  // 窗口：普通会话在 store 里（一个连续窗口），只读视图在自己的内存里切。
  const liveWindow = useMemo<WindowApi>(
    () => ({
      extendEarlier: () =>
        activeHostId && storeSessionId
          ? useAppStore.getState().extendWindowEarlier({ hostId: activeHostId, sessionId: storeSessionId })
          : Promise.resolve(false),
      extendLater: () =>
        activeHostId && storeSessionId
          ? useAppStore.getState().extendWindowLater({ hostId: activeHostId, sessionId: storeSessionId })
          : Promise.resolve(false),
      around: (messageId, rows) =>
        activeHostId && storeSessionId
          ? useAppStore.getState().jumpWindowAround(activeHostId, storeSessionId, messageId, rows)
          : Promise.resolve(false),
      tail: () =>
        activeHostId && storeSessionId
          ? useAppStore.getState().jumpWindowTail({ hostId: activeHostId, sessionId: storeSessionId })
          : Promise.resolve(false),
      trim: (side, count) => {
        if (!activeHostId || !storeSessionId) return
        useAppStore.getState().trimWindow({ hostId: activeHostId, sessionId: storeSessionId }, side, count)
      },
    }),
    [activeHostId, storeSessionId],
  )
  const local = useLocalWindow({
    messages: messagesProp ? messagesProp : EMPTY,
    ...(turnsProp ? { turns: turnsProp } : {}),
  })
  const outerWindow = windowProp !== undefined
  const conversation = useConversation(
    messagesProp
      ? {
          messages: outerWindow ? messagesProp : local.window.messages,
          ...(turnsProp ? { turns: turnsProp } : {}),
          ...(conversationKey ? { key: conversationKey } : { key: 'preview' }),
          hasEarlier: outerWindow ? hasEarlierProp === true : local.window.hasEarlier,
          hasLater: outerWindow ? hasLaterProp === true : local.window.hasLater,
          ...(outerWindow
            ? firstMessageTurnIdProp
              ? { firstMessageTurnId: firstMessageTurnIdProp }
              : {}
            : local.window.firstMessageTurnId
              ? { firstMessageTurnId: local.window.firstMessageTurnId }
              : {}),
          window: outerWindow ? windowProp : local.api,
        }
      : conversationKey
        ? { key: conversationKey, window: liveWindow }
        : { window: liveWindow },
  )
  const messages = conversation.messages
  // 只读视图的窗口在自己内存里：把窗口接口与「后面还有消息」告诉外层，「回到底部」用它换窗口。
  const windowApi = conversation.window
  const windowHasLater = conversation.hasLater
  const windowHasEarlier = conversation.hasEarlier
  useEffect(() => {
    onWindow?.(windowApi, { hasEarlier: windowHasEarlier, hasLater: windowHasLater })
  }, [onWindow, windowApi, windowHasEarlier, windowHasLater])
  // 滚动容器：骨架屏与空态下列表根节点还没挂上，每次渲染都对齐一次。
  const [box, setBox] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const next = rootRef.current?.closest<HTMLElement>('.chat-scroll') ?? null
    if (next !== box) setBox(next)
  })
  // 这次跳转在线上往哪个方向走：已在窗口里按消息先后；不在窗口里按轮的先后（CONV-32 的来向）。
  const jumpDirection = (messageId: string): number => {
    if (box) {
      const rows = [...box.querySelectorAll<HTMLElement>('.msg-row[data-message-id]')]
      const at = rows.findIndex((row) => row.dataset.messageId === messageId)
      if (at >= 0) {
        const boxTop = box.getBoundingClientRect().top
        const first = rows.findIndex((row) => row.getBoundingClientRect().bottom > boxTop + 1)
        return at >= (first < 0 ? rows.length : first) ? 1 : -1
      }
    }
    const turns = conversation.turns
    const target = turns.findIndex((turn) => turn.id === messageId)
    if (target < 0) return 1
    const head = messages[0] ? conversation.turnOf(messages[0].id) : undefined
    const headIndex = head ? turns.findIndex((turn) => turn.id === head.id) : -1
    return headIndex >= 0 && target < headIndex ? -1 : 1
  }
  const windowVersion = `${messages.length}:${messages[0]?.id ?? ''}:${messages[messages.length - 1]?.id ?? ''}`
  // 跳转开始时把目标所在的轮记为当前轮（CONV-27）；用 ref 取最新的会话对象，回调本身不变。
  const conversationRef = useRef(conversation)
  conversationRef.current = conversation
  const markJumpTurn = useCallback((messageId: string) => {
    const turn = conversationRef.current.turnOf(messageId)
    if (turn) conversationRef.current.selectTurn(turn.id)
  }, [])
  useWindowEdges({ box, conversation, version: windowVersion })
  // 贴底跟随只在线尾生效：窗口还没到线尾时，滚到窗口末端不算到底。
  const hasLater = conversation.hasLater
  useEffect(() => {
    scroll?.setTail(!hasLater)
  }, [scroll, hasLater])

  // 本轮仍在执行的工具：消息已结束、等工具返回时用它们显示转圈与已运行时长（反馈16#10）。
  const tailMessage = messages[messages.length - 1]
  const activitySignature = `${messages.length}:${tailMessage?.id ?? ''}:${tailMessage?.content.length ?? 0}:${
    toolResults ? Object.keys(toolResults).length : 0
  }`
  const runningTools = useMemo(
    () => (storeRunning ? activeToolUses(messages, toolResults) : EMPTY_RUNNING_TOOLS),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [storeRunning, activitySignature],
  )
  const streamingMessage = streamingId ? messages.find((m) => m.id === streamingId) : undefined
  const streamingStarted = !!streamingMessage?.content.some(
    (block) => (block.type === 'text' || block.type === 'thinking') && !!block.text.trim(),
  )

  // 首屏加载的消息不播放进入动画；之后新增的消息才淡入上移。
  const seen = useRef<{
    sessionId: string | null
    primed: boolean
    ids: Set<string>
    animated: Set<string>
  }>({ sessionId: null, primed: false, ids: new Set(), animated: new Set() })
  if (seen.current.sessionId !== sessionId) {
    seen.current = { sessionId, primed: false, ids: new Set(), animated: new Set() }
  }
  if (seen.current.primed) {
    for (const m of messages) {
      if (!seen.current.ids.has(m.id)) seen.current.animated.add(m.id)
    }
  }
  const animateIds = seen.current.animated

  useEffect(() => {
    const state = seen.current
    if (!state.primed) {
      if (messages.length === 0) return
      state.primed = true
    }
    for (const m of messages) state.ids.add(m.id)
  }, [messages, sessionId])

  // 当前待处理的审批若在视野之外（用户上翻过），自动滚进来（写入留在滚动模块里）。
  const firstPendingId = permissions[0]?.id
  useEffect(() => {
    if (!firstPendingId || !scroll) return
    const timer = window.setTimeout(() => {
      const card = rootRef.current?.querySelector<HTMLElement>(
        `[data-permission-id="${CSS.escape(firstPendingId)}"]`,
      )
      if (card) scroll.reveal(card)
    }, 120)
    return () => window.clearTimeout(timer)
  }, [firstPendingId, scroll])

  if (showSkeleton) return <SkeletonMessages />

  // 工具调用常常跨多条 assistant 消息（中间夹着隐藏的 tool_result）。
  // 连续、无文本的 assistant 消息合并成一个工具运行段。
  type Segment =
    | { kind: 'message'; message: UiMessage; animate: boolean }
    | { kind: 'notice'; message: UiMessage; animate: boolean }
    | { kind: 'run'; key: string; messages: UiMessage[]; animate: boolean }
  const segments: Segment[] = []
  let toolRun: UiMessage[] = []
  const flushRun = () => {
    if (toolRun.length === 0) return
    const toolCount = toolRun.reduce(
      (n, m) => n + m.content.filter((b) => b.type === 'tool_use').length,
      0,
    )
    if (toolCount >= 3) {
      segments.push({
        kind: 'run',
        key: `run-${toolRun[0].id}`,
        messages: toolRun,
        animate: toolRun.some((m) => animateIds.has(m.id)),
      })
    } else {
      for (const m of toolRun) {
        segments.push({ kind: 'message', message: m, animate: animateIds.has(m.id) })
      }
    }
    toolRun = []
  }
  for (const m of messages) {
    // 压缩摘要消息是线上的一行：带 compaction 的按摘要行显示（它不是一轮）。
    if (m.summary) {
      if (!m.compaction) continue
      flushRun()
      segments.push({ kind: 'notice', message: m, animate: animateIds.has(m.id) })
      continue
    }
    if (m.notice) {
      flushRun()
      segments.push({ kind: 'notice', message: m, animate: animateIds.has(m.id) })
      continue
    }
    if (m.role === 'user') {
      const visible = m.content.filter((b) => b.type !== 'tool_result')
      if (visible.length === 0 && !m.quotes?.length) continue
      flushRun()
      segments.push({ kind: 'message', message: m, animate: animateIds.has(m.id) })
      continue
    }
    const hasText = m.content.some((b) => b.type === 'text' && b.text.trim())
    // 浏览器工具带页面截图/URL，逐张显示比折叠成「使用了 N 个工具」更有用
    const hasBrowserTool = m.content.some(
      (b) => b.type === 'tool_use' && b.name.startsWith('browser_'),
    )
    if (hasText || hasBrowserTool) {
      flushRun()
      segments.push({ kind: 'message', message: m, animate: animateIds.has(m.id) })
    } else {
      toolRun.push(m)
    }
  }
  flushRun()
  const hooksByMessage = new Map<string, HookNotice[]>()
  const messageIds = new Set(messages.map((m) => m.id))
  const orphanHooks: HookNotice[] = []
  for (const hook of hooks) {
    if (hook.messageId && messageIds.has(hook.messageId)) {
      const list = hooksByMessage.get(hook.messageId)
      if (list) list.push(hook)
      else hooksByMessage.set(hook.messageId, [hook])
    } else {
      orphanHooks.push(hook)
    }
  }
  const hookLine = (id: string) => {
    const list = hooksByMessage.get(id)
    return list && list.length > 0 ? <HookNoticeLine notices={list} /> : null
  }

  // 分叉子会话：在分叉点那条消息下面给一个小入口（可能有多条）。
  const forkChildrenByMessage = new Map<string, SessionSummary[]>()
  if (!messagesProp && storeSessionId) {
    for (const summary of hostSessions ?? []) {
      const from = summary.forkedFrom
      if (from?.sessionId !== storeSessionId || !from.messageId) continue
      const list = forkChildrenByMessage.get(from.messageId) ?? []
      list.push(summary)
      forkChildrenByMessage.set(from.messageId, list)
    }
  }
  const forkLinks = (messageId: string) => {
    const list = forkChildrenByMessage.get(messageId)
    if (!list?.length || !activeHostId) return null
    return (
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 pl-0.5 text-[12px] leading-4 text-muted">
        <span className="flex items-center gap-1">
          <GitFork size={11} />
          已分叉
        </span>
        {list.map((child) => (
          <button data-raw-button
            key={child.id}
            type="button"
            onClick={() => navigate({ kind: 'session', hostId: activeHostId, sessionId: child.id })}
            className="inline-flex min-w-0 max-w-[280px] items-center gap-0.5 rounded px-1 py-0.5 text-left text-text-tertiary transition-colors hover:bg-[var(--t-bg-hover)] hover:text-text"
            data-tip={`打开分叉会话：${child.title}`}
          >
            → <span className="truncate">{child.title || '未命名会话'}</span>
          </button>
        ))}
      </div>
    )
  }
  // 助理消息的操作条以它所在的轮（服务端给的轮）的开头消息为锚点。
  const messageById = new Map(messages.map((message) => [message.id, message]))
  const turnUserByAssistant = new Map<string, UiMessage>()
  for (const m of messages) {
    if (m.role !== 'assistant' || m.notice) continue
    const turn = conversation.turnOf(m.id)
    const user = turn ? messageById.get(turn.id) : undefined
    if (user) turnUserByAssistant.set(m.id, user)
  }

  // 一轮内只有最后一条 assistant 消息保留下方的时间/用量/操作行；中间穿插工具调用的
  // 段落不再各留一行空白（反馈0220#05）。
  const lastAssistantOfTurn = new Set<string>()
  let assistantAfter = false
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (conversation.isTurnStart(m.id)) {
      assistantAfter = false
      continue
    }
    if (m.role !== 'assistant' || m.notice) continue
    if (!assistantAfter) lastAssistantOfTurn.add(m.id)
    assistantAfter = true
  }
  const changesByMessage = new Map<string, InjectionChange>()
  for (const change of storeInjections?.changes ?? []) {
    if (change.beforeMessageId) changesByMessage.set(change.beforeMessageId, change)
  }

  // 反馈14#07：审批请求是对话流里的一条消息，渲染在触发它的工具调用之后；
  // 处理完的结果也按 toolUseId 留在原处，随消息一起滚动，不再停靠输入框上方。
  const pendingByTool = new Map<string, PermissionRequest[]>()
  for (const request of permissions) {
    const list = pendingByTool.get(request.toolUseId)
    if (list) list.push(request)
    else pendingByTool.set(request.toolUseId, [request])
  }
  const resultsByTool = new Map<string, PermissionTrailEntry[]>()
  for (const entry of permissionResults) {
    const list = resultsByTool.get(entry.toolUseId)
    if (list) list.push(entry)
    else resultsByTool.set(entry.toolUseId, [entry])
  }
  const placedPending = new Set<string>()
  const placedResults = new Set<string>()
  const activePermissionId = permissions[0]?.id
  const toolUseIdsOf = (message: UiMessage): string[] =>
    message.content.flatMap((block) => (block.type === 'tool_use' ? [block.id] : []))
  const permissionRows = (toolUseIds: string[]) => {
    const nodes: ReactNode[] = []
    for (const toolUseId of toolUseIds) {
      for (const entry of resultsByTool.get(toolUseId) ?? []) {
        if (placedResults.has(entry.id)) continue
        placedResults.add(entry.id)
        nodes.push(<PermissionResultLine key={`pr-${entry.id}`} entry={entry} />)
      }
      for (const request of pendingByTool.get(toolUseId) ?? []) {
        if (placedPending.has(request.id)) continue
        placedPending.add(request.id)
        nodes.push(
          <PermissionCard
            key={`pp-${request.id}`}
            request={request}
            active={request.id === activePermissionId}
          />,
        )
      }
    }
    return nodes
  }
  const segmentRows = segments.map((seg) => {
    if (seg.kind === 'run') {
      return (
        <Fragment key={seg.key}>
          <ToolRunRow
            messages={seg.messages}
            animate={seg.animate}
            streamingId={streamingId}
            toolResults={toolResults}
            cwd={cwd}
            runningToolIds={runningTools.ids}
          />
          {permissionRows(seg.messages.flatMap(toolUseIdsOf))}
        </Fragment>
      )
    }
    if (seg.kind === 'notice') {
      return (
        <NoticeRow
          key={seg.message.id}
          message={seg.message}
          animate={seg.animate}
          hostId={activeHostId}
          sessionId={storeSessionId}
          canUndo={!!seg.message.compaction && seg.message.id === lastSummaryId}
          {...(lineBySummary.has(seg.message.id)
            ? { lineId: lineBySummary.get(seg.message.id)! }
            : {})}
        />
      )
    }
    const m = seg.message
    if (m.role === 'user') {
      return (
        <UserRow
          key={m.id}
          message={m}
          animate={seg.animate}
          readOnly={readOnly}
          turnStart={conversation.isTurnStart(m.id)}
          change={
            changesByMessage.has(m.id) ? (
              <InjectionChangeNote change={changesByMessage.get(m.id)!} />
            ) : undefined
          }
          fork={forkLinks(m.id)}
          hook={hookLine(m.id)}
        />
      )
    }
    const turnUser = turnUserByAssistant.get(m.id)
    return (
      <Fragment key={m.id}>
        <AssistantRow
          message={m}
          streaming={!!streamingId && m.id === streamingId}
          animate={seg.animate}
          toolResults={toolResults}
          cwd={cwd}
          readOnly={readOnly}
          subagentId={subagentId}
          turnUser={turnUser}
          checkpointId={turnUser ? checkpoints?.get(turnUser.id) : undefined}
          runningToolIds={runningTools.ids}
          showMeta={lastAssistantOfTurn.has(m.id)}
          fork={forkLinks(m.id)}
          hook={hookLine(m.id)}
        />
        {permissionRows(toolUseIdsOf(m))}
      </Fragment>
    )
  })

  // 触发它们的工具调用不在当前挂载范围内（子代理冒泡、历史未加载）：放到流末尾。
  // 触发它们的工具调用不在当前挂载范围内（子代理冒泡）：放到流末尾，保证审批准能处理。
  const leftoverRows = [
    ...permissionResults
      .filter((entry) => !placedResults.has(entry.id))
      .map((entry) => <PermissionResultLine key={`pr-${entry.id}`} entry={entry} />),
    ...permissions
      .filter((request) => !placedPending.has(request.id))
      .map((request) => (
        <PermissionCard
          key={`pp-${request.id}`}
          request={request}
          active={request.id === activePermissionId}
        />
      )),
  ]

  return (
    <div ref={rootRef} data-conv-reply-region="" className="flex flex-col gap-6 pb-2">
      <JumpRunner
        conversationKey={conversation.key}
        windowApi={conversation.window}
        box={box}
        scroll={scroll}
        version={windowVersion}
        onTarget={markJumpTurn}
        directionOf={jumpDirection}
      />
      {!messagesProp && <InjectionsNote cwd={cwd} />}
      {segmentRows}
      {leftoverRows}
      {storeRunning &&
        !readOnly &&
        !messagesProp &&
        !conversation.hasLater &&
        permissions.length === 0 &&
        activeHostId &&
        sessionId &&
        (runningTools.ids.size > 0 || !streamingId || !streamingStarted) && (
          <TurnActivity
            toolName={runningTools.name}
            since={storeSummaryUpdatedAt || Date.now()}
            runKey={`${activeHostId}:${sessionId}`}
          />
        )}
      {!messagesProp &&
        handoffStatus &&
        handoffStatus !== 'done' &&
        handoffStatus !== 'failed' && <HandoffCard />}
      {!messagesProp && orphanHooks.length > 0 && <HookNoticeLine notices={orphanHooks} />}
    </div>
  )
}
