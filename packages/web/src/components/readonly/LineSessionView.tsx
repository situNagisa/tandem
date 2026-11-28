// 看原线：对话区换成这条冻结的原线的只读视图；顶部说明「原线」与冻结时间，
// 「回到当前线」回到会话的当前线。
import { useEffect } from 'react'
import { Lock } from 'lucide-react'
import type { SessionLine } from '@tandem/protocol'
import { formatRelative, formatTime } from '../../lib/format'
import { useAppStore } from '../../store/useAppStore'
import {
  leaveViewedLine,
  lineConversationKey,
  sessionKeyOf,
  useLineSession,
  useViewedLine,
  type ViewedLine,
} from '../../conversation'
import { Button } from '../ui/Button'
import { ReadOnlySessionView } from './ReadOnlySessionView'

/** 正在看的原线（只有属于这个会话时才渲染；否则什么都不画）。 */
export function ViewedLineView({ hostId, sessionId }: { hostId: string; sessionId: string }) {
  const sessionKey = sessionKeyOf(hostId, sessionId)
  const viewed = useViewedLine(sessionKey)
  if (!viewed) return null
  return <LineSessionView hostId={hostId} sessionId={sessionId} viewed={viewed} />
}

export function LineSessionView({
  hostId,
  sessionId,
  viewed,
}: {
  hostId: string
  sessionId: string
  viewed: ViewedLine
}) {
  const host = useAppStore((s) => s.hosts.find((item) => item.id === hostId) ?? null)
  const line = useAppStore((s) => {
    const view = s.sessionViews[`${hostId}:${sessionId}`] ?? (s.active?.sessionId === sessionId ? s.active : null)
    return view?.lines?.find((item) => item.id === viewed.lineId) ?? null
  })
  const session = useLineSession(host, sessionId, viewed.lineId)
  // 这条线已经不在了（撤销压缩）：回到当前线，入口随之消失。
  const missing = !line
  useEffect(() => {
    if (missing) leaveViewedLine()
  }, [missing])
  if (!line) return null
  return (
    <ReadOnlySessionView
      view="line"
      lineId={line.id}
      header={
        <div className="flex h-9 shrink-0 items-center gap-1 overflow-hidden border-b border-border/70 px-3 text-[12px] text-muted">
          <Lock size={11} className="shrink-0" />
          <span className="shrink-0">只读</span>
          <span className="mx-0.5 shrink-0 opacity-60">·</span>
          <span className="shrink-0 text-text">原线</span>
          <span className="mx-0.5 shrink-0 opacity-60">·</span>
          <span className="min-w-0 truncate" data-tip={formatTime(line.frozenAt)}>
            冻结于 {formatRelative(line.frozenAt)}
          </span>
          <span className="flex-1" />
          <Button size="inline" variant="ghost" onClick={leaveViewedLine}>
            回到当前线
          </Button>
        </div>
      }
      data={{
        key: lineConversationKey(sessionKeyOf(hostId, sessionId), line.id),
        // 摘要行属于接替它的那条线，不在原线的对话里。
        messages: (session.window?.messages ?? []).filter((message) => !message.summary),
        turns: session.turns,
        loading: session.loading,
        window: session.api,
        hasEarlier: session.window?.hasEarlier ?? false,
        hasLater: session.window?.hasLater ?? false,
        ...(session.window?.firstMessageTurnId
          ? { firstMessageTurnId: session.window.firstMessageTurnId }
          : {}),
        emptyText: session.error ?? '这条原线没有可显示的消息。',
      }}
    />
  )
}
