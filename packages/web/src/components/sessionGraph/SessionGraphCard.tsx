import { useCallback, useMemo } from 'react'
import type { SessionGraphTree, SessionTurnMark } from '@tandem/protocol'
import { EmptyState } from '../ui/EmptyState'
import { Button } from '../ui/Button'
import { useAppStore } from '../../store/useAppStore'
import { useUiStore } from '../../store/useUiStore'
import {
  jumpTo,
  leaveViewedLine,
  lineConversationKey,
  openViewedLine,
  sessionJumpKey,
  sessionKeyOf,
  useCurrentTurn,
  useTurnList,
  useTurnNav,
  useViewedLine,
} from '../../conversation'
import { useSessionView } from '../session/SessionScope'
import { graphFromTree, graphFromTurns } from './data'
import { graphCardHeight, layoutSessionGraph, type GraphNode } from './layout'
import { SessionGraphView } from './SessionGraphView'
import { GraphDirectionButton } from './GraphDirectionButton'
import { useSessionGraphTree } from './useGraphTree'
import { isExecutingStatus, isWaitingStatus } from '../../store/appStore/helpers'

function relationOf(tree: SessionGraphTree | null, sessionId: string): 'root' | 'fork' | 'subagent' {
  const kind = tree?.sessions.find((session) => session.id === sessionId)?.kind
  return kind === 'root' || kind === 'subagent' ? kind : 'fork'
}

/** 原线段节点的 sessionId 形如 `<会话id>#<线id>`：拆出所属会话与线 id。 */
function lineOwnerOf(node: GraphNode): { sessionId: string; lineId: string } {
  const at = node.sessionId.indexOf('#')
  const sessionId = at < 0 ? '' : node.sessionId.slice(0, at)
  const lineId = node.lineId ?? (at < 0 ? '' : node.sessionId.slice(at + 1))
  if (!sessionId || !lineId) {
    throw new Error(`会话图的原线段节点缺所属会话或线 id：${node.sessionId}`)
  }
  return { sessionId, lineId }
}

function kindOfOwner(ownerId: string): { sessionId: string; lineId: string } | null {
  const at = ownerId.indexOf('#')
  if (at < 0) return null
  return { sessionId: ownerId.slice(0, at), lineId: ownerId.slice(at + 1) }
}

/** 会话信息面板里的「会话图」卡片：整棵树共用一张拓扑，当前会话的祖先链是主线。 */
export function SessionGraphCard({
  full = false,
  onBack,
}: {
  full?: boolean
  onBack?: () => void
}) {
  const hostId = useAppStore((s) => s.active?.hostId ?? null)
  const sessionId = useAppStore((s) => s.active?.sessionId ?? null)
  const summary = useAppStore((s) => s.active?.summary ?? null)
  const openSession = useAppStore((s) => s.openSession)
  const openAgentSession = useUiStore((s) => s.openAgentSession)
  const closeAgentSession = useUiStore((s) => s.closeAgentSession)
  const agentSession = useUiStore((s) => s.agentSession)
  const conversation = useTurnList()
  const currentTurn = useCurrentTurn(conversation)
  const viewedLine = useViewedLine(hostId && sessionId ? sessionKeyOf(hostId, sessionId) : null)
  const viewingAgent = agentSession && agentSession.hostId === hostId ? agentSession : null
  // 只读视图（子代理、原线）里的高亮按那个视图的当前轮（CONV-27、CONV-34）。
  const readonlyKey = viewingAgent
    ? `agent:${viewingAgent.id}`
    : viewedLine && hostId && sessionId
      ? lineConversationKey(sessionKeyOf(hostId, sessionId), viewedLine.lineId)
      : null
  const readonlyTurnId = useTurnNav((s) => (readonlyKey ? (s.progress[readonlyKey]?.currentId ?? null) : null))
  const activeTurnId = readonlyKey ? (readonlyTurnId ?? undefined) : currentTurn?.id
  const running = isExecutingStatus(summary?.status)
  const waiting = isWaitingStatus(summary?.status)
  const tree = useSessionGraphTree(hostId, sessionId)
  const direction = useUiStore((s) => s.graphDirection)

  const input = useMemo(() => {
    if (!tree || !sessionId) return null
    return graphFromTree(tree, sessionId)
  }, [tree, sessionId])

  const layout = useMemo(
    () => (input ? layoutSessionGraph(input, { direction }) : null),
    [input, direction],
  )

  const openSessionNode = useCallback(
    (targetId: string) => {
      if (!hostId || !targetId || targetId === sessionId) return
      if (relationOf(tree, targetId) === 'subagent') openAgentSession(hostId, targetId)
      else openSession(hostId, targetId)
    },
    [hostId, sessionId, tree, openAgentSession, openSession],
  )

  /** 看一条原线：切到它的所属会话，再看这条线；给了轮就跳到那一轮（TREE-31）。 */
  const openLine = useCallback(
    (ownerId: string, lineId: string, turnId?: string) => {
      if (!hostId) return
      if (agentSession) closeAgentSession()
      if (ownerId !== sessionId) openSession(hostId, ownerId)
      openViewedLine(sessionKeyOf(hostId, ownerId), lineId)
      if (turnId) {
        jumpTo(
          { messageId: turnId, highlight: false },
          { key: lineConversationKey(sessionKeyOf(hostId, ownerId), lineId), align: 'start' },
        )
      }
    },
    [agentSession, closeAgentSession, hostId, openSession, sessionId],
  )

  const open = useCallback(
    (node: GraphNode) => {
      if (!hostId) return
      // 原线段：看那条线并跳到那一轮（TREE-31）。
      if (node.relation === 'line') {
        const owner = lineOwnerOf(node)
        openLine(owner.sessionId, owner.lineId, node.turnId)
        return
      }
      if (node.sessionId !== sessionId) {
        // 点别的会话的节点：打开那个会话并跳到那一轮（TREE-33）；子代理只读打开。
        const subagent = relationOf(tree, node.sessionId) === 'subagent'
        openSessionNode(node.sessionId)
        if (node.turnId) {
          jumpTo(
            { messageId: node.turnId, highlight: false },
            { key: subagent ? `agent:${node.sessionId}` : sessionJumpKey(hostId, node.sessionId), align: 'start' },
          )
        }
        return
      }
      if (!node.turnId) return
      // 反馈1926#03：在子代理只读视图里点主线节点，先退回主会话再定位该轮。
      if (agentSession) closeAgentSession()
      // 看原线时点当前线的节点：回到当前线再定位。
      if (viewedLine) leaveViewedLine()
      // 这一轮在本会话的大纲里：当前轮随之变成它，落点是这一轮的顶部（CONV-28）。
      if (conversation.turns.some((turn) => turn.id === node.turnId)) {
        conversation.jumpToTurn(node.turnId)
        return
      }
      if (hostId && sessionId) jumpTo({ messageId: node.turnId, highlight: false }, { key: sessionJumpKey(hostId, sessionId), align: 'start' })
    },
    [agentSession, closeAgentSession, conversation, hostId, openLine, openSessionNode, sessionId, tree, viewedLine],
  )

  /** 点连线：原线段的线看那条原线，其余打开该线归属的会话。 */
  const openOwner = useCallback(
    (ownerId: string) => {
      const line = kindOfOwner(ownerId)
      if (line) {
        openLine(line.sessionId, line.lineId)
        return
      }
      openSessionNode(ownerId)
    },
    [openLine, openSessionNode],
  )

  if (!layout) {
    return <p className="text-[12px] text-muted">打开会话后显示会话图</p>
  }

  return (
    <div className={full ? 'flex min-h-0 flex-1 flex-col' : undefined}>
      {full && (
        <div className="mb-2 flex shrink-0 items-center gap-2">
          <Button size="inline" variant="ghost" onClick={onBack}>
            ← 返回
          </Button>
          <span className="text-[12px] text-text-soft">会话图</span>
          <span className="flex-1" />
          <GraphDirectionButton />
        </div>
      )}
      {layout.nodes.length === 0 ? (
        <EmptyState variant="plain" title={<>还没有用户轮次</>} />
      ) : (
        <SessionGraphView
          layout={layout}
          activeTurnId={activeTurnId}
          running={running}
          waiting={waiting}
          onOpen={open}
          onOpenSession={openOwner}
          height={full ? 'full' : graphCardHeight(layout.rows)}
          className={full ? 'flex-1' : undefined}
        />
      )}
    </div>
  )
}

/** 只读会话图（外部会话、子代理内嵌视图）：只有一条链，点节点定位该轮。 */
export function ReadOnlySessionGraph({
  turns,
  title,
  sessionId = 'external',
  activeTurnId,
  onOpen: onOpenProp,
  height,
}: {
  turns: readonly SessionTurnMark[]
  title?: string
  sessionId?: string
  /** 这个只读视图的当前轮（CONV-27）：节点外圈高亮。 */
  activeTurnId?: string
  onOpen?: (node: GraphNode) => void
  height?: number
}) {
  const input = useMemo(
    () => graphFromTurns(turns, { sessionId, ...(title ? { title } : {}) }),
    [turns, sessionId, title],
  )
  const layout = useMemo(() => layoutSessionGraph(input), [input])
  const open = useCallback(
    (node: GraphNode) => {
      if (onOpenProp) {
        onOpenProp(node)
        return
      }
      // 反馈0220#01：外部会话等只读视图的节点点击也要能定位该轮。
      if (node.turnId) jumpTo({ messageId: node.turnId, highlight: false }, { key: sessionId, align: 'start' })
    },
    [onOpenProp],
  )
  if (layout.nodes.length === 0) return null
  return (
    <SessionGraphView
      layout={layout}
      {...(activeTurnId ? { activeTurnId } : {})}
      onOpen={open}
      height={height ?? graphCardHeight(layout.rows)}
    />
  )
}
