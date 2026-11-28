// 会话视图的轮、窗口与跳转：普通会话读会话视图；只读视图（外部会话、子代理）把消息与轮传进来。
import { useCallback, useMemo, useState } from 'react'
import type { SessionTurnMark } from '@tandem/protocol'
import { useSessionView } from '../components/session/SessionScope'
import type { UiMessage } from '../lib/types'
import { jumpTo } from './jump'
import { turnIdsByMessage, turnsOfMarks, type ConversationTurn } from './model'
import { useTurnNav } from './progress'
import {
  JUMP_ROWS_ABOVE,
  JUMP_ROWS_BELOW,
  WINDOW_INITIAL_ROWS,
  WINDOW_MAX_ROWS,
  turnOfMessage,
  type ConversationWindow,
} from './window'

const EMPTY_MESSAGES: UiMessage[] = []
/** 只读预览与没有挂载会话视图时的轮次导航键：只给这个窗格自己用。 */
const PREVIEW_KEY = 'preview'
const NO_VIEW_KEY = 'no-session-view'
/** 每次接续取回的行数上限（一帧内能完成布局）。 */
const EXTEND_ROWS = 40

/** 窗口的取数与收窄：普通会话落进 store，只读视图在自己内存里切。 */
export interface WindowApi {
  extendEarlier(): Promise<boolean>
  extendLater(): Promise<boolean>
  /** 目标不在窗口里：取回目标附近的一段并换窗口（first 是首次挂载的行数）。 */
  around(messageId: string, rows?: { above: number; below: number }): Promise<boolean>
  /** 线尾一页（回到底部）。 */
  tail(): Promise<boolean>
  /** 超过上限时从远端收回 count 行（只在远端离视口很远时调用）。 */
  trim(side: 'start' | 'end', count: number): void
}

export interface ConversationOptions {
  /** 只读视图的消息（外部会话、子代理会话）；不传时读当前会话视图的窗口。 */
  messages?: UiMessage[]
  /** 只读视图的轮（服务端下发）；不传时读当前会话视图。 */
  turns?: readonly SessionTurnMark[]
  /** 分页视图第一条消息所在的轮。 */
  firstMessageTurnId?: string
  /** 窗口两端之外是否还有消息（只读视图与分屏自带窗口时用）。 */
  hasEarlier?: boolean
  hasLater?: boolean
  /** 打开会话后要不要向上补到初始大小（跳转换过窗口之后不补）。 */
  fill?: boolean
  /** 轮次导航状态的键（分屏与只读视图各自分开）；不传时按当前会话视图。 */
  key?: string
  /** 窗口的取数与收窄；不传时没有窗口操作（只渲染传入的消息）。 */
  window?: WindowApi
}

export interface Conversation {
  /** 这个视图的键：当前轮与轮次大纲抽屉按它区分。 */
  key: string
  /** 这个视图挂载的连续一段消息。 */
  messages: UiMessage[]
  /** 窗口两端之外还有消息。 */
  hasEarlier: boolean
  hasLater: boolean
  /** 打开会话后仍在向上补到初始大小。 */
  fill: boolean
  /** 这条线的轮，按顺序；位置只用 id。 */
  turns: ConversationTurn[]
  /** 消息 id → 它所在的轮。 */
  turnOf: (messageId: string) => ConversationTurn | undefined
  /** 这条消息是否开一轮。 */
  isTurnStart: (messageId: string) => boolean
  /** 把一轮记为当前轮（跳转目标），不改动滚动位置。 */
  selectTurn: (turnId: string) => void
  /** 跳到一轮：这一轮的开头停在对话区顶部（CONV-28）。 */
  jumpToTurn: (turnId: string) => void
  /** 窗口操作；没有挂窗口时为空。 */
  window: WindowApi | null
}

export function useConversation(options: ConversationOptions = {}): Conversation {
  const viewMessages = useSessionView((view) => view?.messages ?? EMPTY_MESSAGES)
  const viewTurns = useSessionView((view) => view?.turns)
  const viewFirstTurnId = useSessionView((view) => view?.firstMessageTurnId)
  const viewHasEarlier = useSessionView((view) => view?.hasEarlier ?? false)
  const viewHasLater = useSessionView((view) => view?.hasLater ?? false)
  const viewFill = useSessionView((view) =>
    view ? view.windowFilled === false : false,
  )
  const viewKey = useSessionView((view) => (view ? `${view.hostId}:${view.sessionId}` : null))
  const readOnly = options.messages !== undefined
  const messages = options.messages !== undefined ? options.messages : viewMessages
  const marks = readOnly ? options.turns : (options.turns ?? viewTurns)
  const firstMessageTurnId = readOnly
    ? options.firstMessageTurnId
    : (options.firstMessageTurnId ?? viewFirstTurnId)
  const hasEarlier = options.hasEarlier !== undefined ? options.hasEarlier : viewHasEarlier
  const hasLater = options.hasLater !== undefined ? options.hasLater : viewHasLater
  const fill = readOnly ? false : (options.fill !== undefined ? options.fill : viewFill)
  const key = options.key !== undefined ? options.key : readOnly ? PREVIEW_KEY : (viewKey ?? NO_VIEW_KEY)
  const list = useMemo(() => turnsOfMarks(marks), [marks])
  const turnIds = useMemo(() => turnIdsByMessage(messages, list, firstMessageTurnId), [messages, list, firstMessageTurnId])
  const byId = useMemo(() => new Map(list.map((turn) => [turn.id, turn])), [list])
  const selectTurn = useTurnSelect(key, list)
  const jumpToTurn = useCallback(
    (turnId: string) => {
      selectTurn(turnId)
      jumpTo({ messageId: turnId, highlight: false }, { key, align: 'start' })
    },
    [selectTurn, key],
  )
  return {
    key,
    messages,
    hasEarlier,
    hasLater,
    fill,
    turns: list,
    turnOf: (messageId) => {
      const id = turnIds.get(messageId)
      return id ? byId.get(id) : undefined
    },
    isTurnStart: (messageId) => byId.has(messageId),
    selectTurn,
    jumpToTurn,
    window: options.window !== undefined ? options.window : null,
  }
}

/** 把一轮记为当前轮：跳转目标一直保留到用户自己滚动。 */
function useTurnSelect(key: string, turns: readonly ConversationTurn[]): (turnId: string) => void {
  const byId = useMemo(() => new Map(turns.map((turn) => [turn.id, turn])), [turns])
  return useCallback(
    (turnId: string) => {
      const turn = byId.get(turnId)
      if (!turn) throw new Error(`要记的轮不在这条线的大纲里：${turnId}`)
      useTurnNav.getState().setProgress(key, {
        currentId: turn.id,
        currentNo: turn.no,
        total: turns.length,
        sticky: true,
      })
    },
    [byId, key, turns.length],
  )
}

/** 一条线的轮与跳转入口：不订阅消息，给顶栏与会话图高亮用。 */
export function useTurnList(): Pick<Conversation, 'key' | 'turns' | 'selectTurn' | 'jumpToTurn'> {
  const marks = useSessionView((view) => view?.turns)
  const viewKey = useSessionView((view) => (view ? `${view.hostId}:${view.sessionId}` : null))
  const turns = useMemo(() => turnsOfMarks(marks), [marks])
  const key = viewKey !== null ? viewKey : NO_VIEW_KEY
  const selectTurn = useTurnSelect(key, turns)
  const jumpToTurn = useCallback(
    (turnId: string) => {
      selectTurn(turnId)
      jumpTo({ messageId: turnId, highlight: false }, { key, align: 'start' })
    },
    [selectTurn, key],
  )
  return { key, turns, selectTurn, jumpToTurn }
}

/** 当前轮：跳转目标（直到用户滚动）或轮次导航状态里记的视口顶部的轮。 */
export function useCurrentTurn(conversation: Pick<Conversation, 'key' | 'turns'>): ConversationTurn | null {
  const stored = useTurnNav((state) => state.progress[conversation.key])
  return useMemo(() => {
    const turns = conversation.turns
    if (turns.length === 0) return null
    const hit = stored ? turns.find((turn) => turn.id === stored.currentId) : undefined
    return hit ? hit : turns[turns.length - 1]!
  }, [conversation.turns, stored])
}

/**
 * 只读视图的窗口：消息都在内存里，窗口只是挂载的一段。
 * 操作接口与 store 版一致，MessageList 与跳转不用区分来源。
 */
export function useLocalWindow(options: {
  messages: readonly UiMessage[]
  turns?: readonly SessionTurnMark[]
}): { window: ConversationWindow; api: WindowApi } {
  const turnStarts = useMemo(() => {
    const set = new Set<string>()
    for (const mark of options.turns ? options.turns : []) set.add(mark.messageId)
    return set
  }, [options.turns])
  const all = options.messages
  const [range, setRange] = useState<[number, number]>(() => [
    Math.max(0, all.length - WINDOW_INITIAL_ROWS),
    all.length,
  ])
  const window = useMemo<ConversationWindow>(() => {
    const messages = all.slice(range[0], range[1])
    const leading = messages.length
      ? turnOfMessage(all, turnStarts, undefined, messages[0]!.id)
      : undefined
    return {
      messages,
      hasEarlier: range[0] > 0,
      hasLater: range[1] < all.length,
      ...(leading ? { firstMessageTurnId: leading } : {}),
      totalMessages: all.length,
    }
  }, [all, range, turnStarts])
  const api = useMemo<WindowApi>(() => {
    const around = (messageId: string, rows?: { above: number; below: number }): boolean => {
      const at = all.findIndex((message) => message.id === messageId)
      if (at < 0) return false
      const above = rows ? rows.above : JUMP_ROWS_ABOVE
      const below = rows ? rows.below : JUMP_ROWS_BELOW
      setRange([Math.max(0, at - above), Math.min(all.length, at + below + 1)])
      return true
    }
    return {
      extendEarlier: async () => {
        const from = Math.max(0, range[0] - EXTEND_ROWS)
        if (from === range[0]) return false
        const end = Math.min(range[1], from + WINDOW_MAX_ROWS)
        setRange([from, end])
        return true
      },
      extendLater: async () => {
        if (range[1] >= all.length) return false
        const until = Math.min(all.length, range[1] + EXTEND_ROWS)
        setRange([Math.max(0, until - WINDOW_MAX_ROWS), until])
        return true
      },
      around: async (messageId, rows) => around(messageId, rows),
      tail: async () => {
        setRange([Math.max(0, all.length - WINDOW_INITIAL_ROWS), all.length])
        return true
      },
      trim: (side, count) => {
        if (count <= 0) return
        setRange(([start, end]) => {
          const next: [number, number] =
            side === 'start' ? [Math.min(end, start + count), end] : [start, Math.max(start, end - count)]
          return next[0] === start && next[1] === end ? [start, end] : next
        })
      },
    }
  }, [all, range])
  return { window, api }
}
