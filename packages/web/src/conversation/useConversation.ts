// 会话视图的轮、窗口与跳转：普通会话读会话视图；只读视图（外部会话、子代理）把消息与轮传进来。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SessionTurnMark } from '@tandem/protocol'
import { useSessionView } from '../components/session/SessionScope'
import type { UiMessage } from '../lib/types'
import { goalOf, jumpTo, markJumpTarget, settleJump, targetElement, useJumpRequest } from './jump'
import { JUMP_MS } from './scrollState'
import type { ConversationScroll } from './scrollApi'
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
  /** 目标不在窗口里：取回目标附近的一段并换窗口。 */
  around(messageId: string): Promise<boolean>
  /** 线尾一页（回到底部）。 */
  tail(): Promise<boolean>
  /** 目标已在窗口里：就地切出目标附近的一段；窗口没变时返回 false。 */
  narrow(messageId: string): boolean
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
 * 滚到窗口边缘时接上相邻的一段：视口离边缘不到 1.5 屏、那一端不是线尽头时取一段。
 * 取数由窗口自己做（单飞、并发时直接返回），这里只按位置与两端标记触发。
 */
export function useWindowEdges(options: {
  box: HTMLElement | null
  conversation: Conversation
  /** 窗口变了（接续落地）时重查一次边缘。 */
  version: string
  /** 跳转途中不接续（换窗口由跳转自己做，接续会改变正在滑动的落点）。 */
  paused?: boolean
}): void {
  const { box, conversation, version } = options
  const paused = options.paused === true
  const windowApi = conversation.window
  useEffect(() => {
    if (!box || !windowApi) return
    let frame = 0
    let busy = false
    const check = () => {
      frame = 0
      if (busy || paused) return
      const threshold = box.clientHeight * 1.5
      // 打开会话（窗口在线尾）时先补到初始大小；之后只在离边缘不到 1.5 屏时接续。
      if (
        conversation.hasEarlier &&
        (box.scrollTop < threshold ||
          (conversation.fill && !conversation.hasLater && conversation.messages.length < WINDOW_INITIAL_ROWS))
      ) {
        busy = true
        void windowApi.extendEarlier().finally(() => {
          busy = false
        })
      } else if (conversation.hasLater && box.scrollHeight - box.scrollTop - box.clientHeight < threshold) {
        busy = true
        void windowApi.extendLater().finally(() => {
          busy = false
        })
      }
    }
    const schedule = () => {
      if (frame) return
      frame = requestAnimationFrame(check)
    }
    box.addEventListener('scroll', schedule, { passive: true })
    schedule()
    return () => {
      if (frame) cancelAnimationFrame(frame)
      box.removeEventListener('scroll', schedule)
    }
  }, [box, windowApi, conversation.hasEarlier, conversation.hasLater, conversation.fill, conversation.messages.length, paused, version])
}

/**
 * 领取跳转请求并驱动落点：目标在窗口里就滑过去（远时先就地换窗口），不在窗口里先取段；
 * 目标行挂上后按元素位置逐帧算落点，动画结束即停止写入（CONV-28…32）。
 */
export function useJumpRunner(options: {
  conversation: Conversation
  box: HTMLElement | null
  scroll: ConversationScroll | null
}): void {
  const { conversation, box, scroll } = options
  const request = useJumpRequest(conversation.key)
  const windowApi = conversation.window
  const phase = useRef<{ token: number; located: boolean } | null>(null)
  const tailTried = useRef<number | null>(null)

  useEffect(() => {
    if (!scroll) return
    return scroll.onJumpEnd((token) => {
      if (phase.current && phase.current.token === token) phase.current = null
      settleJump(token)
    })
  }, [scroll])

  useEffect(() => {
    if (!request) {
      phase.current = null
      return
    }
    if (!box || !scroll) return
    if (!phase.current || phase.current.token !== request.token) {
      phase.current = { token: request.token, located: false }
    }
    const current = phase.current
    const id = request.target.messageId
    const inWindow = id ? conversation.messages.some((message) => message.id === id) : false
    const el = targetElement(box, request.target)
    if (!el) {
      // 工具卡没有可用的消息 id：先回到线尾再找一次；仍找不到就结束这次跳转。
      if (windowApi && id && !inWindow) {
        void windowApi.around(id)
        return
      }
      if (windowApi && tailTried.current !== request.token) {
        tailTried.current = request.token
        void windowApi.tail()
        return
      }
      settleJump(request.token)
      return
    }
    if (!el.isConnected) return
    const goal = goalOf(box, el, request.align)
    const far = Math.abs(goal - box.scrollTop) > box.clientHeight * 1.5
    if (far && !current.located && windowApi) {
      current.located = true
      if (id && inWindow) {
        if (windowApi.narrow(id)) return
      } else if (id) {
        void windowApi.around(id)
        return
      }
    } else if (!current.located) {
      current.located = true
    }
    const initial = far ? goal + (request.align === 'start' ? 24 : 36) : undefined
    // 每帧按目标元素当前的位置算落点：窗口接续会让行重排，元素也可能被 React 换成新节点。
    scroll.animateTo({
      token: request.token,
      getGoal: () => {
        const live = targetElement(box, request.target)
        const next = live && live.isConnected ? goalOf(box, live, request.align) : goal
        return next
      },
      maxMs: JUMP_MS + 80,
      ...(initial !== undefined ? { initial } : {}),
    })
    if (request.target.highlight === true) markJumpTarget(el)
    // 只在这次请求、窗口与滚动区都就绪时推进；窗口变化靠 conversation.messages 触发重跑。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, box, scroll, conversation.messages, windowApi])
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
    const around = (messageId: string): boolean => {
      const at = all.findIndex((message) => message.id === messageId)
      if (at < 0) return false
      setRange([Math.max(0, at - JUMP_ROWS_ABOVE), Math.min(all.length, at + JUMP_ROWS_BELOW + 1)])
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
      around: async (messageId) => around(messageId),
      tail: async () => {
        setRange([Math.max(0, all.length - WINDOW_INITIAL_ROWS), all.length])
        return true
      },
      narrow: (messageId) => {
        const at = all.findIndex((message) => message.id === messageId)
        if (at < 0 || at < range[0] || at >= range[1]) return false
        const start = Math.max(range[0], at - JUMP_ROWS_ABOVE)
        const end = Math.min(range[1], at + JUMP_ROWS_BELOW + 1)
        if (start === range[0] && end === range[1]) return false
        setRange([start, end])
        return true
      },
    }
  }, [all, range])
  return { window, api }
}
