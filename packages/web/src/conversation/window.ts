// 窗口：一个会话视图挂载的是所看那条线上连续的一段消息，没有洞、没有第二层。
// 位置只用消息 id；窗口两端之外由窗口状态记录还有没有消息。
import type { MessagePage, Session } from '@tandem/protocol'
import type { UiMessage } from '../lib/types'

export interface ConversationWindow {
  messages: UiMessage[]
  /** 窗口起点之前还有消息（不在线首）。 */
  hasEarlier: boolean
  /** 窗口终点之后还有消息（不在线尾）。 */
  hasLater: boolean
  /** 窗口第一条消息所在的轮（轮开头那条消息的 id）；它在第一轮之前时不填。 */
  firstMessageTurnId?: string
  /** 这条线的消息总数。 */
  totalMessages: number
}

/** 一次向前 / 向后接续取的行数。 */
export const WINDOW_EXTEND_ROWS = 40
/** 常驻挂载上限。 */
export const WINDOW_MAX_ROWS = 400
/** 打开会话时先挂载末尾的行数（一屏多）。 */
export const WINDOW_OPEN_ROWS = 16
/** 打开后空闲时补到的初始大小。 */
export const WINDOW_INITIAL_ROWS = 200
/** 跳转时目标上方保留的行数。 */
export const JUMP_ROWS_ABOVE = 12
/** 跳转时目标下方保留的行数。 */
export const JUMP_ROWS_BELOW = 24

/** 往前找离 index 最近的轮开头；没有返回 -1。 */
function turnStartAtOrBefore(
  messages: readonly UiMessage[],
  turnStarts: ReadonlySet<string>,
  index: number,
): number {
  for (let at = index; at >= 0; at--) if (turnStarts.has(messages[at]!.id)) return at
  return -1
}

/**
 * 某条消息所在的轮（轮开头那条消息的 id）。窗口起点不在轮开头时（线首、摘要之后、
 * 取回来的一段从轮中间开始）用 leadingTurnId 作为第一个候选。
 */
export function turnOfMessage(
  messages: readonly UiMessage[],
  turnStarts: ReadonlySet<string>,
  leadingTurnId: string | undefined,
  messageId: string,
): string | undefined {
  let current = leadingTurnId
  for (const message of messages) {
    if (turnStarts.has(message.id)) current = message.id
    if (message.id === messageId) return current
  }
  throw new Error(`这一段里没有消息 ${messageId}：窗口与消息列表不一致，检查窗口提交`)
}

/** 从末尾切 rows 行作为窗口（打开会话、回到底部时用同一段「线尾」）。 */
export function tailWindow(
  page: { messages: UiMessage[]; totalMessages: number; hasEarlier: boolean; firstMessageTurnId?: string },
  rows: number,
  turnStarts: ReadonlySet<string>,
): ConversationWindow {
  const start = Math.max(0, page.messages.length - rows)
  const messages = page.messages.slice(start)
  if (messages.length === 0) {
    return { messages, hasEarlier: false, hasLater: false, totalMessages: page.totalMessages }
  }
  const leading = start > 0 ? turnOfMessage(page.messages, turnStarts, page.firstMessageTurnId, messages[0]!.id) : page.firstMessageTurnId
  return {
    messages,
    hasEarlier: page.hasEarlier || start > 0,
    hasLater: false,
    ...(leading ? { firstMessageTurnId: leading } : {}),
    totalMessages: page.totalMessages,
  }
}

/** 会话快照（尾页）：窗口是它的末尾一段。 */
export function windowFromSnapshot(session: Session, rows: number, turnStarts: ReadonlySet<string>): ConversationWindow {
  const total = session.totalMessages !== undefined ? session.totalMessages : session.messages.length
  return tailWindow(
    {
      messages: session.messages,
      totalMessages: total,
      // 完整快照（不带分页字段）整条线都在这一段里。
      hasEarlier: session.hasEarlier === true || session.messages.length < total,
      ...(session.firstMessageTurnId ? { firstMessageTurnId: session.firstMessageTurnId } : {}),
    },
    rows,
    turnStarts,
  )
}

/** 向前接上一段。 */
export function withEarlier(window: ConversationWindow, page: MessagePage): ConversationWindow {
  const known = new Set(window.messages.map((message) => message.id))
  const fresh = page.messages.filter((message) => !known.has(message.id))
  return {
    messages: [...fresh, ...window.messages],
    hasEarlier: page.hasEarlier,
    hasLater: window.hasLater,
    ...(page.firstMessageTurnId ? { firstMessageTurnId: page.firstMessageTurnId } : {}),
    totalMessages: page.totalMessages,
  }
}

/** 向后接上一段。 */
export function withLater(window: ConversationWindow, page: MessagePage): ConversationWindow {
  const known = new Set(window.messages.map((message) => message.id))
  const fresh = page.messages.filter((message) => !known.has(message.id))
  return {
    messages: [...window.messages, ...fresh],
    hasEarlier: window.hasEarlier,
    hasLater: page.hasLater === true,
    ...(window.firstMessageTurnId ? { firstMessageTurnId: window.firstMessageTurnId } : {}),
    totalMessages: page.totalMessages,
  }
}

/** 超过上限时从较早的一端收回（向后接续之后）。 */
export function dropFromStart(
  window: ConversationWindow,
  count: number,
  turnStarts: ReadonlySet<string>,
): ConversationWindow {
  if (count <= 0) return window
  const messages = window.messages.slice(count)
  if (messages.length === 0) throw new Error('收回后窗口为空：上限与接续长度不匹配')
  const leading = turnOfMessage(messages, turnStarts, window.firstMessageTurnId, messages[0]!.id)
  return {
    messages,
    hasEarlier: true,
    hasLater: window.hasLater,
    ...(leading ? { firstMessageTurnId: leading } : {}),
    totalMessages: window.totalMessages,
  }
}

/** 超过上限时从较晚的一端收回（向前接续之后）。 */
export function dropFromEnd(window: ConversationWindow, count: number): ConversationWindow {
  if (count <= 0) return window
  const messages = window.messages.slice(0, window.messages.length - count)
  if (messages.length === 0) throw new Error('收回后窗口为空：上限与接续长度不匹配')
  return {
    messages,
    hasEarlier: window.hasEarlier,
    hasLater: true,
    ...(window.firstMessageTurnId ? { firstMessageTurnId: window.firstMessageTurnId } : {}),
    totalMessages: window.totalMessages,
  }
}

/** 目标已经在窗口里：直接从这一段里切出目标附近（不发请求）。 */
export function narrowAround(
  window: ConversationWindow,
  targetId: string,
  turnStarts: ReadonlySet<string>,
  rows: { above: number; below: number },
): ConversationWindow {
  const index = window.messages.findIndex((message) => message.id === targetId)
  if (index < 0) throw new Error(`窗口里没有消息 ${targetId}：调用方应先确认目标在窗口内`)
  const at = turnStartAtOrBefore(window.messages, turnStarts, index)
  const start = at >= 0 ? at : Math.max(0, index - rows.above)
  const end = Math.min(window.messages.length, index + rows.below + 1)
  const messages = window.messages.slice(start, end)
  const leading = at >= 0 ? messages[0]!.id : window.firstMessageTurnId
  return {
    messages,
    hasEarlier: window.hasEarlier || start > 0,
    hasLater: window.hasLater || end < window.messages.length,
    ...(leading ? { firstMessageTurnId: leading } : {}),
    totalMessages: window.totalMessages,
  }
}

/** 目标不在窗口里：取回按目标的一段，只留下目标附近（页的其余部分不留在内存里）。 */
export function windowAround(
  page: MessagePage,
  targetId: string,
  turnStarts: ReadonlySet<string>,
  rows: { above: number; below: number },
): ConversationWindow {
  const index = page.messages.findIndex((message) => message.id === targetId)
  if (index < 0) throw new Error(`取回的一段里没有消息 ${targetId}：服务端的分页与这条线不一致`)
  const at = turnStartAtOrBefore(page.messages, turnStarts, index)
  const start = at >= 0 ? at : Math.max(0, index - rows.above)
  const end = Math.min(page.messages.length, index + rows.below + 1)
  const messages = page.messages.slice(start, end)
  const leadingOfSlice = turnOfMessage(page.messages, turnStarts, page.firstMessageTurnId, messages[0]!.id)
  return {
    messages,
    hasEarlier: page.hasEarlier || start > 0,
    hasLater: page.hasLater === true || end < page.messages.length,
    ...(leadingOfSlice ? { firstMessageTurnId: leadingOfSlice } : {}),
    totalMessages: page.totalMessages,
  }
}

/** 实时追加：只有窗口含着线尾时才收新消息。 */
export function withTailMessage(window: ConversationWindow, message: UiMessage): ConversationWindow {
  if (window.hasLater) return window
  const at = window.messages.findIndex((item) => item.id === message.id)
  if (at >= 0) {
    const messages = window.messages.slice()
    messages[at] = message
    return { ...window, messages }
  }
  return { ...window, messages: [...window.messages, message] }
}

/** 窗口里已有的消息被替换（message_end、工具结果）。 */
export function withReplacedMessage(window: ConversationWindow, message: UiMessage): ConversationWindow {
  const at = window.messages.findIndex((item) => item.id === message.id)
  if (at < 0) return window
  const messages = window.messages.slice()
  messages[at] = message
  return { ...window, messages }
}

/** 把当前窗口夹到上限（不改两端标记之外的任何东西）。 */
export function capWindow(window: ConversationWindow, side: 'earlier' | 'later', turnStarts: ReadonlySet<string>): ConversationWindow {
  const overflow = window.messages.length - WINDOW_MAX_ROWS
  if (overflow <= 0) return window
  return side === 'earlier' ? dropFromEnd(window, overflow) : dropFromStart(window, overflow, turnStarts)
}

/** 会话视图里窗口相关的字段（store 的 ActiveSession 满足它）。 */
export interface WindowCarrier {
  messages: UiMessage[]
  hasEarlier: boolean
  hasLater: boolean
  firstMessageTurnId?: string
  /** 快照到达前为空；窗口操作要等它。 */
  totalMessages?: number
}

/** 从视图字段读出窗口。 */
export function windowOf(view: WindowCarrier): ConversationWindow {
  if (view.totalMessages === undefined) {
    throw new Error('会话视图还没有 totalMessages：窗口操作要等首屏快照到达')
  }
  return {
    messages: view.messages,
    hasEarlier: view.hasEarlier,
    hasLater: view.hasLater,
    ...(view.firstMessageTurnId ? { firstMessageTurnId: view.firstMessageTurnId } : {}),
    totalMessages: view.totalMessages,
  }
}

/** 把窗口写回视图字段。 */
export function windowFields(window: ConversationWindow): WindowCarrier {
  return {
    messages: window.messages,
    hasEarlier: window.hasEarlier,
    hasLater: window.hasLater,
    ...(window.firstMessageTurnId ? { firstMessageTurnId: window.firstMessageTurnId } : {}),
    totalMessages: window.totalMessages,
  }
}

/** 轮开头的消息 id 集合。 */
export function turnStartSet(marks: readonly { messageId: string }[] | undefined): Set<string> {
  const set = new Set<string>()
  for (const mark of marks ? marks : []) set.add(mark.messageId)
  return set
}
