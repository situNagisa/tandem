import type { SessionGraphTree, SessionTurnMark } from '@tandem/protocol'
import type { GraphTreeInput, GraphTurn } from './layout'

/**
 * 只读会话图（外部会话）：只有一条链，没有分叉与子代理。外部会话的日志里没有 Tandem 的树关系，
 * 轮由服务端给出，会话图只画主线轮次。
 */
export function graphFromTurns(
  turns: readonly SessionTurnMark[],
  options: { sessionId?: string; title?: string } = {},
): GraphTreeInput {
  const id = options.sessionId ?? 'external'
  return {
    sessionId: id,
    sessions: [
      {
        id,
        title: options.title?.trim() || '当前会话',
        kind: 'root',
        turns: turns.map((turn, index) => ({
          id: turn.messageId,
          no: index + 1,
          preview: turn.preview,
        })),
      },
    ],
  }
}

/**
 * 服务端下发的会话树作为布局输入。
 * `sessionId` 决定主线：右栏传当前打开的会话；悬停浮层传树内正在查看的会话。
 * 原线段（kind = 'line'）是一条独立的泳道，汇入它的摘要节点；节点带所属的线（TREE-30）。
 */
export function graphFromTree(tree: SessionGraphTree, sessionId = tree.sessionId): GraphTreeInput {
  const ids = new Set(tree.sessions.map((session) => session.id))
  return {
    sessionId,
    sessions: tree.sessions.map((session) => ({
      id: session.id,
      title: session.title,
      kind: session.kind,
      ...(session.lineId ? { lineId: session.lineId } : {}),
      ...(session.joinTurnId ? { joinTurnId: session.joinTurnId } : {}),
      ...(session.parentId && ids.has(session.parentId) ? { parentId: session.parentId } : {}),
      ...(session.attachSessionId &&
      session.attachTurnId &&
      ids.has(session.attachSessionId)
        ? { attachSessionId: session.attachSessionId, attachTurnId: session.attachTurnId }
        : {}),
      ...(session.running ? { running: true } : {}),
      ...(session.waiting ? { waiting: true } : {}),
      turns: session.turns.map((turn, index): GraphTurn => ({
        id: turn.id,
        no: index + 1,
        preview: turn.preview,
        ...(turn.pinned ? { pinned: true } : {}),
        ...(turn.summary ? { summary: true } : {}),
      })),
    })),
  }
}
