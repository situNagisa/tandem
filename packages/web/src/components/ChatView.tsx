import {
  useEffect,
  useRef,
  useState,
} from 'react'
import { ChevronDown, GitFork, ShieldAlert, TriangleAlert } from 'lucide-react'
import type { PermissionRequest, TeamPresence } from '@tandem/protocol'
import { useAppStore } from '../store/useAppStore'
import { useDevicesStore } from '../store/useDevicesStore'
import { useUiStore } from '../store/useUiStore'
import { api } from '../lib/api'
import { navigate } from '../lib/router'
import { isLocalHostUrl, isSameOrigin } from '../lib/hostUrl'
import { useElementWidth, useIsMobile } from '../lib/hooks'
import {
  ChatScrollScope,
  backToBottom,
  clearViewedLineUnless,
  leaveViewedLine,
  prefetchLineSession,
  sessionKeyOf,
  useConversationScroll,
  useViewedLine,
} from '../conversation'
import { cn } from '../lib/cn'
import { MessageList } from './MessageList'
import { HandoffCard } from './chat/HandoffCard'
import { SessionWelcome, HomeView } from './Welcome'
import { PlanCard } from './PlanCard'
import { Button, IconButton } from './ui/Button'
import { Composer } from './Composer'
import { CompactConfirmDialog } from './chat/CompactConfirmDialog'
import { EnvBar, type PendingHostSwitch } from './EnvBar'
import { TurnRail } from './chat/TurnRail'
import { TurnErrorNotice } from './chat/TurnErrorNotice'
import { ConvReplyToolbar } from './chat/ConvReplyToolbar'
import { SubagentSessionView } from './chat/SubagentSessionView'
import { ViewedLineView } from './readonly/LineSessionView'
import { DemoDeviceStage } from './workstation/DemoDeviceStage'
import { isTargetFocused, useSessionTarget, useSessionView } from './session/SessionScope'
import '../styles/chat.css'

const EMPTY_PENDING: PermissionRequest[] = []
const EMPTY_VIEWERS: TeamPresence[] = []
const EMPTY_MOUNTS: import('@tandem/protocol').DeviceMount[] = []

export function ChatView() {
  const sessionTarget = useSessionTarget() ?? undefined
  const [rootRef, width] = useElementWidth<HTMLDivElement>()
  const isMobile = useIsMobile()
  const compact = width > 0 && width < 440
  const hasSession = useSessionView((s) => !!s)
  const hostId = useSessionView((s) => s?.hostId ?? null)
  const sessionId = useSessionView((s) => s?.sessionId ?? null)
  const loading = useSessionView((s) => s?.loading ?? false)
  const sessionMounts = useDevicesStore((s) =>
    hostId && sessionId ? s.sessionMounts[`${hostId}:${sessionId}`] ?? EMPTY_MOUNTS : EMPTY_MOUNTS,
  )
  const error = useSessionView((s) => s?.error)
  const turnError = useSessionView((s) => s?.turnError)
  const summary = useSessionView((s) => s?.summary ?? null)
  const pending = useSessionView((s) => s?.pending ?? EMPTY_PENDING)
  // 反馈14#07：审批请求作为对话流里的一条消息内联（不停靠输入框上方）；
  // 计划提交（ExitPlanMode）仍是计划卡，语义不同。
  const inlinePending = pending.filter((request) => request.toolName !== 'ExitPlanMode')
  const planRequest = pending.find((request) => request.toolName === 'ExitPlanMode') ?? null
  const messageCount = useSessionView((s) => s?.messages.length ?? 0)
  // 窗口不在线尾：下面还有新内容，回到底部的入口一直显示（点了换成线尾并跟随）。
  const windowHasLater = useSessionView((s) => s?.hasLater ?? false)
  const lastIsLocal = useSessionView(
    (s) => s?.messages[s.messages.length - 1]?.local ?? false,
  )
  const running = useSessionView((s) => s?.running ?? false)
  const authError = useAppStore((s) =>
    hostId ? s.runtimes[hostId]?.authError : undefined,
  )
  const team = useAppStore((s) => (hostId ? s.runtimes[hostId]?.team : undefined))
  const activeHost = useAppStore((s) =>
    hostId ? s.hosts.find((item) => item.id === hostId) : undefined,
  )
  const openDoctor = useUiStore((s) => s.openDoctor)
  const agentSession = useUiStore((s) => s.agentSession)
  const closeAgentSession = useUiStore((s) => s.closeAgentSession)
  const canDoctor =
    !!activeHost && (isLocalHostUrl(activeHost.url) || isSameOrigin(activeHost.url))
  const viewers = useSessionView((s) => s?.viewers ?? EMPTY_VIEWERS)
  const reloadActiveSession = useAppStore((s) => s.reloadActiveSession)
  const hostSessions = useAppStore((s) =>
    hostId ? s.runtimes[hostId]?.sessions : undefined,
  )
  const forkedFrom = summary?.forkedFrom
  const parentSession = forkedFrom
    ? hostSessions?.find((s) => s.id === forkedFrom.sessionId)
    : undefined
  const parentTitle = parentSession?.title ?? forkedFrom?.title

  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  // 消息区滚动：贴底、跟随、上翻、回到底部、切换会话与尺寸变化全部由控制器负责（唯一写 scrollTop 的地方）。
  const scroll = useConversationScroll(scrollRef, contentRef, sessionId)
  // 只读视图（子代理与原线）共用会话的轮次与滚动状态按会话键分开；看原线时这一支替换对话区。
  const viewedLine = useViewedLine(hostId && sessionId ? sessionKeyOf(hostId, sessionId) : null)
  // 摘要行出现时先取回它对应的原线尾部一页：点「查看原线」时立即有内容。
  const sessionLines = useSessionView((s) => s?.lines)
  const currentHost = useAppStore((s) => (hostId ? (s.hosts.find((h) => h.id === hostId) ?? null) : null))
  useEffect(() => {
    if (!sessionId) return
    for (const line of sessionLines ?? []) prefetchLineSession(currentHost, sessionId, line.id)
  }, [currentHost, sessionId, sessionLines])
  useEffect(() => {
    if (!hostId || !sessionId) return
    // 切换会话回到当前线；停在这个会话里看原线时不动。
    clearViewedLineUnless(sessionKeyOf(hostId, sessionId))
  }, [hostId, sessionId])
  useEffect(() => () => leaveViewedLine(), [])
  const [showJump, setShowJump] = useState(false)
  useEffect(
    () => scroll.subscribe(() => setShowJump(scroll.showFollowButton())),
    [scroll],
  )
  // 反馈13#02：环境条选了另一台主机但在选文件夹之前，输入框禁用并提示。
  const [pendingHostSwitch, setPendingHostSwitch] = useState<PendingHostSwitch | null>(null)
  // 消息操作条用：用户消息 id → 检查点 id。回合结束后刷新。
  const [checkpoints, setCheckpoints] = useState<Map<string, string>>(new Map())
  // 读屏播报：新审批出现、流式回复结束。
  const [announcement, setAnnouncement] = useState('')
  const pendingCountRef = useRef(pending.length)
  const runningRef = useRef(running)
  useEffect(() => {
    const before = pendingCountRef.current
    pendingCountRef.current = pending.length
    if (pending.length > before) {
      const latest = pending[pending.length - 1]
      setAnnouncement(
        `新的审批请求：${latest?.description || latest?.toolName || '需要确认'}。共 ${pending.length} 项待处理`,
      )
    }
  }, [pending])
  useEffect(() => {
    if (runningRef.current && !running) setAnnouncement('回复已完成')
    runningRef.current = running
  }, [running])

  useEffect(() => {
    if (!hostId || !sessionId || running) return
    const host = useAppStore.getState().hosts.find((h) => h.id === hostId)
    if (!host) return
    let cancelled = false
    api
      .checkpoints(host, sessionId)
      .then((list) => {
        if (!cancelled) setCheckpoints(new Map(list.map((cp) => [cp.messageId, cp.id])))
      })
      .catch(() => {
        if (!cancelled) setCheckpoints(new Map())
      })
    return () => {
      cancelled = true
    }
  }, [hostId, sessionId, running, messageCount])

  // 切到另一个会话时退出子代理只读视图，避免回来时还停在子会话。
  const prevSessionRef = useRef(sessionId)
  useEffect(() => {
    if (prevSessionRef.current !== sessionId) {
      prevSessionRef.current = sessionId
      if (agentSession) closeAgentSession()
    }
  }, [sessionId, agentSession, closeAgentSession])

  const retryTurn = () => {
    const state = useAppStore.getState()
    const view = sessionTarget
      ? state.sessionViews[`${sessionTarget.hostId}:${sessionTarget.sessionId}`]
      : state.active
    if (!view || view.running) return
    const last = view.messages.slice().reverse().find((m) => m.role === 'user')
    if (last) state.send(last.content, sessionTarget)
  }

  // 自己发出消息（含本地排队气泡）：平滑回到底部并恢复跟随。
  useEffect(() => {
    if (lastIsLocal) scroll.follow()
  }, [lastIsLocal, messageCount, scroll])

  useEffect(() => {
    if (!running) return
    const onKey = (e: KeyboardEvent) => {
      if (!isTargetFocused(sessionTarget ?? null)) return
      if (e.key !== 'Escape' || e.defaultPrevented || e.repeat) return
      const ui = useUiStore.getState()
      if (
        ui.settingsOpen ||
        ui.newSessionOpen ||
        ui.searchOpen ||
        ui.mobileSidebar ||
        ui.mobilePanel
      ) {
        return
      }
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      e.preventDefault()
      useAppStore.getState().interrupt(sessionTarget)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [running, sessionTarget])

  const myId = team?.role === 'owner' ? 'owner' : team?.account?.id
  const otherViewers: TeamPresence[] = viewers.filter((viewer) => viewer.id !== myId)
  const readOnly = team?.role === 'observer' || team?.role === 'approver'

  if (!hasSession) {
    return (
      <div ref={rootRef} className="min-h-0 flex-1 overflow-y-auto">
        <HomeView />
      </div>
    )
  }

  // 反馈12#05：打开子代理会话的只读视图（面包屑可逐层返回主会话）。
  if (agentSession && hostId && agentSession.hostId === hostId) {
    return (
      <SubagentSessionView
        key={`${agentSession.id}:${agentSession.nonce}`}
        hostId={hostId}
        id={agentSession.id}
      />
    )
  }

  // 看原线：对话区换成这条冻结的原线的只读视图（TREE-31）。
  if (viewedLine && hostId && sessionId) {
    return <ViewedLineView hostId={hostId} sessionId={sessionId} />
  }

  return (
    <ChatScrollScope scroll={scroll}>
      <div ref={rootRef} data-compact={compact ? 'true' : undefined} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {announcement}
        </div>
        {authError && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-danger/25 bg-danger-soft/50 px-4 py-1.5 text-[13px] text-danger">
            <ShieldAlert size={13} className="shrink-0" />
            <span className="min-w-0 flex-1">
              主机认证失败：{authError}（请在设置 → 主机中检查 Token）
            </span>
            {canDoctor && hostId && (
              <Button
                onClick={() => openDoctor(hostId)}
                className="min-h-7 shrink-0 px-2 text-[12px]"
              >
                运行诊断
              </Button>
            )}
          </div>
        )}
        <div className="relative flex min-h-0 flex-1">
          <div
            ref={scrollRef}
            className="chat-scroll h-full w-full overflow-y-auto overscroll-contain"
          >
            <div
              ref={contentRef}
              className={cn(
                'mx-auto flex min-h-full w-full max-w-[808px] flex-col pb-8',
                compact ? 'px-2.5 pt-2' : 'px-4 pt-3 md:px-6 md:pt-5',
              )}
            >
              <div className="flex flex-1 flex-col">
                {otherViewers.length > 0 && (
                  <div className="mb-2 flex items-center justify-end gap-1.5 px-1 text-[12px] text-muted">
                    <span className="mr-0.5">正在查看</span>
                    <div className="flex -space-x-1.5">
                      {otherViewers.slice(0, 4).map((viewer) => (
                        <span
                          key={viewer.id}
                          data-tip={`${viewer.name} · ${viewer.role === 'owner' ? '所有者' : viewer.role === 'observer' ? '观察者' : viewer.role === 'approver' ? '审批者' : '协作者'}`}
                          className="flex size-5 items-center justify-center rounded-full border border-bg bg-[var(--t-bg-active)] text-[11px] font-medium text-text-soft"
                        >
                          {viewer.name.slice(0, 1).toUpperCase()}
                        </span>
                      ))}
                    </div>
                    {otherViewers.length > 4 && <span>+{otherViewers.length - 4}</span>}
                  </div>
                )}
                {forkedFrom && !loading && (
                  <div className="mb-3 flex min-w-0 items-center gap-1.5 px-1 text-[12px] leading-4 text-muted">
                    <GitFork size={12} className="shrink-0 opacity-70" />
                    <span className="min-w-0 truncate" data-tip={parentTitle}>
                      分叉自 {parentTitle || '父会话'}
                    </span>
                    {parentSession && hostId && (
                      <>
                        <span className="shrink-0 opacity-60">·</span>
                        <Button
                          size="inline"
                          variant="ghost"
                          onClick={() =>
                            navigate({
                              kind: 'session',
                              hostId: hostId,
                              sessionId: parentSession.id,
                            })
                          }
                        >
                          查看
                        </Button>
                      </>
                    )}
                  </div>
                )}
                {loading && messageCount === 0 ? (
                  <MessageList showSkeleton />
                ) : messageCount === 0 ? (
                  <>
                    <SessionWelcome />
                    <HandoffCard />
                    <MessageList permissions={inlinePending} />
                  </>
                ) : (
                  <MessageList checkpoints={checkpoints} permissions={inlinePending} />
                )}
                {turnError && (
                  <TurnErrorNotice error={turnError} running={running} onRetry={retryTurn} />
                )}
                {error && (
                  <div className="mb-3 mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-danger/30 bg-danger-soft/50 px-3 py-2 text-[12px] text-danger">
                    <TriangleAlert size={14} className="shrink-0" />
                    <span className="min-w-0 flex-1">{error}</span>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => reloadActiveSession(sessionTarget)}
                      className="border-danger/30 px-2 text-[12px]"
                    >
                      重新加载
                    </Button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {(!compact || isMobile) && (
            <TurnRail scrollRef={scrollRef} sessionId={sessionId} />
          )}

          <IconButton
            onClick={() =>
              backToBottom({
                scroll,
                hasLater: windowHasLater,
                tail: () =>
                  hostId && sessionId
                    ? useAppStore.getState().jumpWindowTail({ hostId, sessionId })
                    : Promise.resolve(false),
              })
            }
            label="回到底部"
            tooltipSide="top"
            className={cn(
              'chat-jump absolute bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-full border border-border bg-surface text-text-soft shadow-md hover:text-text max-md:size-11',
              showJump || windowHasLater
                ? 'pointer-events-auto translate-y-0 opacity-100'
                : 'pointer-events-none opacity-0',
            )}
          >
            <ChevronDown size={16} />
            {running && windowHasLater && (
              <span
                className="absolute right-1 top-1 size-1.5 rounded-full bg-text-secondary running-dot"
                data-tip="运行中"
              />
            )}
          </IconButton>
        </div>

        <div
          data-composer-anchor
          className={cn(
            'shrink-0 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1.5 md:pb-5 md:pt-2',
            compact ? 'px-2' : 'px-4 md:px-6',
          )}
        >
          <div className="mx-auto w-full max-w-[760px]">
            {summary && hostId && (
              <EnvBar
                variant="session"
                hostId={hostId}
                cwd={summary.cwd}
                env={summary.env}
                worktree={summary.worktree}
                compact={compact}
                onPendingChange={setPendingHostSwitch}
              />
            )}
            <DemoDeviceStage mounts={sessionMounts} />
            {planRequest && <PlanCard key={planRequest.id} request={planRequest} more={0} />}
            {readOnly ? (
              <div className="mb-2 rounded-xl border border-border bg-bg/50 px-3 py-2.5 text-center text-[12px] leading-5 text-muted">
                {team?.role === 'observer'
                  ? '只读观察者：可以查看会话内容，不能发消息或审批。'
                  : '审批者：可以处理审批请求，不能发消息或新建会话。'}
              </div>
            ) : (
              <Composer
                compact={compact}
                disabled={!!pendingHostSwitch}
                placeholder={
                  pendingHostSwitch
                    ? `选择 ${pendingHostSwitch.hostName} 上的文件夹后继续`
                    : undefined
                }
              />
            )}
          </div>
        </div>
        <CompactConfirmDialog />
        {!readOnly && (
          <ConvReplyToolbar
            sessionKey={hostId && sessionId ? `${hostId}:${sessionId}` : null}
            containerRef={contentRef}
          />
        )}
      </div>
    </ChatScrollScope>
  )
}
