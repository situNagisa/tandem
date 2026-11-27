// 轮的列表：只使用服务端给的轮标记，前端不判定哪条消息开一轮。
// 位置只用轮的 id（= 开头那条消息的 id），轮号只用于显示。
import type { SessionTurnMark, TurnStats } from '@tandem/protocol'

/** 一条线上的一轮。 */
export interface ConversationTurn {
  /** 这一轮开头那条消息的 id。 */
  id: string
  /** 这一轮在所在线上的序号，从 1 起。 */
  no: number
  /** 用户消息首行（服务端给的前 80 字）。 */
  preview: string
  stats: TurnStats
}

export function turnsOfMarks(marks: readonly SessionTurnMark[] | undefined): ConversationTurn[] {
  if (!marks) return []
  return marks.map((mark) => ({
    id: mark.messageId,
    no: mark.turn,
    preview: mark.preview,
    stats: mark.stats,
  }))
}

/** 服务端下发的轮标记写入列表：新轮追加，已有的轮替换（统计随 message_end 更新）。 */
export function applyTurnMark(
  marks: readonly SessionTurnMark[],
  mark: SessionTurnMark,
): SessionTurnMark[] {
  const at = marks.findIndex((item) => item.messageId === mark.messageId)
  if (at < 0) return [...marks, mark]
  const next = marks.slice()
  next[at] = mark
  return next
}

/**
 * 每条消息所在的轮：它之前最近的轮开头消息；已加载内容的开头不是轮开头时
 * 用服务端给的 firstMessageTurnId。不在任何轮里的消息（缺口、摘要之前的内容）不登记。
 */
export function turnIdsByMessage(
  messages: readonly { id: string; gap?: unknown }[],
  turns: readonly ConversationTurn[],
  firstMessageTurnId: string | undefined,
): Map<string, string> {
  const starts = new Set(turns.map((turn) => turn.id))
  const result = new Map<string, string>()
  let current = firstMessageTurnId && starts.has(firstMessageTurnId) ? firstMessageTurnId : undefined
  for (const message of messages) {
    if (message.gap) continue
    if (starts.has(message.id)) current = message.id
    if (current) result.set(message.id, current)
  }
  return result
}
