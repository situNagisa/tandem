// 会话视图的轮：轮的列表、每条消息所在的轮、当前轮与跳转到一轮。
// 普通会话读会话视图；外部会话与子代理会话把服务端给的轮与消息作为只读来源传进来。
import { useCallback, useMemo } from 'react'
import type { SessionTurnMark } from '@tandem/protocol'
import { useSessionView } from '../components/session/SessionScope'
import type { UiMessage } from '../lib/types'
import { focusMessage } from '../lib/jump'
import { turnIdsByMessage, turnsOfMarks, type ConversationTurn } from './model'
import { useTurnNav } from './progress'

const EMPTY_MESSAGES: UiMessage[] = []
/** 只读预览与没有挂载会话视图时的轮次导航键：只给这个窗格自己用，不参与「第 N / M 轮」的同步。 */
const PREVIEW_KEY = 'preview'
const NO_VIEW_KEY = 'no-session-view'

export interface ConversationOptions {
  /** 只读视图的消息（外部会话、子代理会话）；不传时读当前会话视图。 */
  messages?: readonly UiMessage[]
  /** 只读视图的轮（服务端下发）；不传时读当前会话视图。 */
  turns?: readonly SessionTurnMark[]
  /** 分页视图第一条消息所在的轮。 */
  firstMessageTurnId?: string
  /** 轮次导航状态的键（分屏与只读视图各自分开）；不传时按当前会话视图。 */
  key?: string
}

export interface Conversation {
  /** 这个视图的键：当前轮与轮次大纲抽屉按它区分。 */
  key: string
  messages: readonly UiMessage[]
  /** 这条线的轮，按顺序；位置只用 id。 */
  turns: ConversationTurn[]
  /** 消息 id → 它所在的轮。 */
  turnOf: (messageId: string) => ConversationTurn | undefined
  /** 这条消息是否开一轮。 */
  isTurnStart: (messageId: string) => boolean
  /** 把一轮记为当前轮（跳转目标），不改动滚动位置。 */
  selectTurn: (turnId: string) => void
  /** 跳到一轮：这一轮的开头停在对话区顶部。 */
  jumpToTurn: (turnId: string) => void
}

export function useConversation(options: ConversationOptions = {}): Conversation {
  const viewMessages = useSessionView((view) => view?.messages ?? EMPTY_MESSAGES)
  const viewTurns = useSessionView((view) => view?.turns)
  const viewFirstTurnId = useSessionView((view) => view?.firstMessageTurnId)
  const viewKey = useSessionView((view) => (view ? `${view.hostId}:${view.sessionId}` : null))
  const messages = options.messages ?? viewMessages
  const marks = options.messages ? options.turns : (options.turns ?? viewTurns)
  const firstMessageTurnId = options.messages
    ? options.firstMessageTurnId
    : (options.firstMessageTurnId ?? viewFirstTurnId)
  const key = options.key ?? (options.messages ? PREVIEW_KEY : (viewKey ?? NO_VIEW_KEY))
  const list = useMemo(() => turnsOfMarks(marks), [marks])
  const turnIds = useMemo(
    () => turnIdsByMessage(messages, list, firstMessageTurnId),
    [messages, list, firstMessageTurnId],
  )
  const byId = useMemo(() => new Map(list.map((turn) => [turn.id, turn])), [list])
  const selectTurn = useTurnSelect(key, list)
  const jumpToTurn = useTurnJump(key, list, selectTurn)
  return {
    key,
    messages,
    turns: list,
    turnOf: (messageId) => {
      const id = turnIds.get(messageId)
      return id ? byId.get(id) : undefined
    },
    isTurnStart: (messageId) => byId.has(messageId),
    selectTurn,
    jumpToTurn,
  }
}

/** 把一轮记为当前轮：跳转目标一直保留到用户自己滚动。 */
function useTurnSelect(
  key: string,
  turns: readonly ConversationTurn[],
): (turnId: string) => void {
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

/** 跳到一轮：这一轮的开头停在对话区顶部（CONV-28）。 */
function useTurnJump(
  key: string,
  turns: readonly ConversationTurn[],
  selectTurn: (turnId: string) => void,
): (turnId: string) => void {
  return useCallback(
    (turnId: string) => {
      selectTurn(turnId)
      focusMessage(turnId, 'start')
    },
    [selectTurn],
  )
}

/** 一条线的轮与跳转入口：不订阅消息，给顶栏与会话图高亮用。 */
export function useTurnList(): Pick<Conversation, 'key' | 'turns' | 'selectTurn'> {
  const marks = useSessionView((view) => view?.turns)
  const viewKey = useSessionView((view) => (view ? `${view.hostId}:${view.sessionId}` : null))
  const turns = useMemo(() => turnsOfMarks(marks), [marks])
  const key = viewKey ?? NO_VIEW_KEY
  const selectTurn = useTurnSelect(key, turns)
  return { key, turns, selectTurn }
}

/** 当前轮：跳转目标（直到用户滚动）或轮次导航状态里记的视口顶部的轮。 */
export function useCurrentTurn(conversation: Pick<Conversation, 'key' | 'turns'>): ConversationTurn | null {
  const stored = useTurnNav((state) => state.progress[conversation.key])
  return useMemo(() => {
    const turns = conversation.turns
    if (turns.length === 0) return null
    const hit = stored ? turns.find((turn) => turn.id === stored.currentId) : undefined
    return hit ?? turns[turns.length - 1] ?? null
  }, [conversation.turns, stored])
}
