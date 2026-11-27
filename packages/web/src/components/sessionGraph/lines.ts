import type { GraphEdge, GraphSession } from './layout'

/**
 * 原线段（压缩前的轮）：汇入摘要节点的连线与有接入轮时的分出连线。
 * 线段在自己的泳道上，末端汇入接替它的摘要节点（TREE-30）。
 */

/** 汇入同一个摘要节点的原线段，按传入顺序（压缩先后）。 */
export function lineJoins(sessions: readonly GraphSession[]): Map<string, GraphSession[]> {
  const joins = new Map<string, GraphSession[]>()
  for (const session of sessions) {
    if (session.kind !== 'line' || !session.joinTurnId) continue
    const list = joins.get(session.joinTurnId) ?? []
    list.push(session)
    joins.set(session.joinTurnId, list)
  }
  return joins
}

export interface LineConnectorInput {
  sessions: readonly GraphSession[]
  rowOf: ReadonlyMap<string, number>
  laneOf: ReadonlyMap<string, number>
  lastOfSession: ReadonlyMap<string, string>
}

export function lineConnectors({ sessions, rowOf, laneOf, lastOfSession }: LineConnectorInput): GraphEdge[] {
  const edges: GraphEdge[] = []
  for (const session of sessions) {
    if (session.kind !== 'line') continue
    const first = session.turns[0]
    if (first && session.attachTurnId) {
      const fromRow = rowOf.get(session.attachTurnId)
      const toRow = rowOf.get(first.id)
      if (fromRow !== undefined && toRow !== undefined) {
        edges.push({
          fromLane: laneOf.get(session.attachTurnId)!,
          fromRow,
          toLane: laneOf.get(first.id)!,
          toRow,
          kind: 'line',
          ownerId: session.id,
          label: session.title,
        })
      }
    }
    const last = lastOfSession.get(session.id)
    const joinId = session.joinTurnId
    const joinRow = joinId ? rowOf.get(joinId) : undefined
    if (!last || joinId === undefined || joinRow === undefined) continue
    const lane = laneOf.get(last)!
    const toLane = laneOf.get(joinId)!
    if (lane === toLane) continue
    edges.push({
      fromLane: lane,
      fromRow: rowOf.get(last)!,
      toLane,
      toRow: joinRow,
      kind: 'line',
      ownerId: session.id,
      label: session.title,
      merge: true,
    })
  }
  return edges
}
