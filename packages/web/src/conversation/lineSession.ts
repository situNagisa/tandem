// 看原线：数据来自 GET /api/sessions/:id/lines/:lineId 与带 line= 的分页接口，
// 视图只挂载这条线的一段，两端按需接续（与当前线同一套窗口操作）。
import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { MessagePage, SessionLineView, SessionTurnMark } from '@tandem/protocol'
import type { HostConfig } from '../lib/types'
import { api } from '../lib/api'
import { lineSource } from './fetch'
import type { WindowApi } from './useConversation'
import {
  JUMP_ROWS_ABOVE,
  JUMP_ROWS_BELOW,
  WINDOW_EXTEND_ROWS,
  dropFromEnd,
  dropFromStart,
  narrowAround,
  turnStartSet,
  withEarlier,
  withLater,
  windowAround,
  type ConversationWindow,
} from './window'

export interface LineSession {
  loading: boolean
  error: string | null
  /** 这条线的完整轮次大纲（服务端给出）。 */
  turns: SessionTurnMark[]
  /** 挂载的一段；还没读到时为 null。 */
  window: ConversationWindow | null
  api: WindowApi
}

/** 最近读到的原线尾部一页：摘要行出现时预取，点「查看原线」时立即有内容。 */
const pageCache = new Map<string, SessionLineView>()

function cacheKeyOf(sessionId: string, lineId: string): string {
  return `${sessionId}\u0000${lineId}`
}

/** 预取一条原线的尾部一页（已有就别重复请求）。 */
export function prefetchLineSession(host: HostConfig | null, sessionId: string, lineId: string): void {
  if (!host) return
  const key = cacheKeyOf(sessionId, lineId)
  if (pageCache.has(key)) return
  api
    .sessionLine(host, sessionId, lineId)
    .then((view) => pageCache.set(key, view))
    .catch(() => {
      /* 线已经不在（撤销压缩）：入口也会随 lines 消失，不预取 */
    })
}

function windowFromView(view: SessionLineView): ConversationWindow {
  return {
    messages: view.messages,
    hasEarlier: view.hasEarlier,
    hasLater: false,
    ...(view.firstMessageTurnId ? { firstMessageTurnId: view.firstMessageTurnId } : {}),
    totalMessages: view.totalMessages,
  }
}

function windowFromPage(page: MessagePage): ConversationWindow {
  return {
    messages: page.messages,
    hasEarlier: page.hasEarlier,
    hasLater: page.hasLater === true,
    ...(page.firstMessageTurnId ? { firstMessageTurnId: page.firstMessageTurnId } : {}),
    totalMessages: page.totalMessages,
  }
}

/** 原线的窗口操作：两端接续、按目标取段、切到目标附近、收回到上限。 */
function lineWindowApi(options: {
  host: HostConfig
  sessionId: string
  lineId: string
  current: () => ConversationWindow
  setSegment: Dispatch<SetStateAction<ConversationWindow | null>>
  turnStarts: ReadonlySet<string>
}): WindowApi {
  const { host, sessionId, lineId, current, setSegment, turnStarts } = options
  const source = lineSource(host, sessionId, lineId)
  return {
    extendEarlier: async () => {
      const value = current()
      if (!value.hasEarlier) return false
      const page = await source.earlier(value.messages[0]!.id)
      setSegment((prev) => (prev ? withEarlier(prev, page) : prev))
      return true
    },
    extendLater: async () => {
      const value = current()
      if (!value.hasLater) return false
      const page = await source.later(value.messages[value.messages.length - 1]!.id)
      setSegment((prev) => (prev ? withLater(prev, page) : prev))
      return true
    },
    around: async (messageId) => {
      try {
        const page = await source.around(messageId)
        setSegment(
          windowAround(page, messageId, turnStarts, {
            above: JUMP_ROWS_ABOVE,
            below: JUMP_ROWS_BELOW,
          }),
        )
        return true
      } catch (error) {
        // 这条线里没有目标：这次跳转放弃，视图保持不动（CONV-31）。
        console.warn(`原线 ${lineId} 取不到目标 ${messageId} 附近的一段`, error)
        return false
      }
    },
    tail: async () => {
      const page = await api.sessionMessages(host, sessionId, {
        line: lineId,
        limit: WINDOW_EXTEND_ROWS * 2,
      })
      setSegment(windowFromPage(page))
      return true
    },
    narrow: (messageId) => {
      const value = current()
      if (!value.messages.some((message) => message.id === messageId)) return false
      setSegment(
        narrowAround(value, messageId, turnStarts, {
          above: JUMP_ROWS_ABOVE,
          below: JUMP_ROWS_BELOW,
        }),
      )
      return true
    },
    trim: (side, count) => {
      if (count <= 0) return
      setSegment((prev) => {
        if (!prev) return prev
        return side === 'start' ? dropFromStart(prev, count, turnStarts) : dropFromEnd(prev, count)
      })
    },
  }
}

/** 一条原线的只读数据与窗口。 */
export function useLineSession(
  host: HostConfig | null,
  sessionId: string,
  lineId: string,
): LineSession {
  const cached = pageCache.get(cacheKeyOf(sessionId, lineId))
  const [turns, setTurns] = useState<SessionTurnMark[]>(cached?.turns ?? [])
  const [segment, setSegment] = useState<ConversationWindow | null>(
    cached ? windowFromView(cached) : null,
  )
  const [loading, setLoading] = useState(!cached)
  const [error, setError] = useState<string | null>(null)
  const segmentRef = useRef<ConversationWindow | null>(null)
  segmentRef.current = segment
  const turnStarts = useMemo(() => turnStartSet(turns), [turns])

  useEffect(() => {
    if (!host) return
    const key = cacheKeyOf(sessionId, lineId)
    const hit = pageCache.get(key)
    let cancelled = false
    setError(null)
    if (hit) {
      setTurns(hit.turns)
      setSegment(windowFromView(hit))
      setLoading(false)
      return
    }
    setLoading(true)
    setSegment(null)
    setTurns([])
    api
      .sessionLine(host, sessionId, lineId)
      .then((view) => {
        pageCache.set(key, view)
        if (cancelled) return
        setTurns(view.turns)
        setSegment(windowFromView(view))
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(
          `读取原线失败（会话 ${sessionId}，线 ${lineId}）：${err instanceof Error ? err.message : String(err)}`,
        )
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [host, sessionId, lineId])

  const windowApi = useMemo<WindowApi>(() => {
    const current = (): ConversationWindow => {
      const value = segmentRef.current
      if (!value) throw new Error(`原线 ${lineId} 还没读到时不能操作窗口`)
      return value
    }
    if (!host) {
      const refuse = async () => false
      return {
        extendEarlier: refuse,
        extendLater: refuse,
        around: refuse,
        tail: refuse,
        narrow: () => false,
        trim: () => {},
      }
    }
    return lineWindowApi({ host, sessionId, lineId, current, setSegment, turnStarts })
  }, [host, sessionId, lineId, turnStarts])

  return {
    loading,
    error,
    turns,
    window: segment,
    api: windowApi,
  }
}
