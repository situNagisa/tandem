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
 * 原线段（kind = 'line'）这一步不画：接在它上面的分叉按没有接入节点处理。
 */
export function graphFromTree(tree: SessionGraphTree, sessionId = tree.sessionId): GraphTreeInput {
  const drawable = tree.sessions.filter((session) => session.kind !== 'line')
  const ids = new Set(drawable.map((session) => session.id))
  return {
    sessionId,
    sessions: drawable.map((session) => ({
      id: session.id,
      title: session.title,
      kind: session.kind === 'subagent' ? 'subagent' : session.kind === 'fork' ? 'fork' : 'root',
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
      })),
    })),
  }
}
