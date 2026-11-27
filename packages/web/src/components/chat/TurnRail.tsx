import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'
import type { SessionTurnMark, TurnStats } from '@tandem/protocol'
import { useAppStore } from '../../store/useAppStore'
import { isTargetFocused, useSessionTarget, useSessionView } from '../session/SessionScope'
import { useUiStore } from '../../store/useUiStore'
import { useFeedbackStore } from '../../store/useFeedbackStore'
import { useIsMobile } from '../../lib/hooks'
import { nodeContains } from '../../lib/overlay'
import type { UiMessage } from '../../lib/types'
import { isMacPlatform } from '../../lib/format'
import { heatLabel, heatLevels, turnUsageLabel, turnWeight } from '../../lib/turnUsage'
import { hideTooltip, scheduleTooltip } from '../ui/Tooltip'
import {
  useConversation,
  useCurrentTurn,
  useCurrentTurnTracking,
  useTurnNav,
} from '../../conversation'
import { POOL, RailScene } from './turnRailScene'
import { TurnOutlineSheet } from './TurnOutlineSheet'

export interface TurnMark {
  id: string
  /** 面板里的行位置（1-based），「只看已固定」时是全部轮次里的位置。 */
  turn: number
  /** 这一轮在所在线上的序号，用于显示。 */
  no: number
  /** 行内显示的前 80 字。 */
  preview: string
  /** 首行全文，悬停/读屏用。 */
  full: string
  /** 服务端给的这一轮统计。 */
  stats?: TurnStats
  /** 用量档位（由当前着色依据计算）。 */
  heat?: number
}

const EMPTY_MESSAGES: UiMessage[] = []

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '])

/**
 * 轮次导航：静止时是一列刻度；靠近后刻度"长"成半透明的轮次大纲面板（同一批元素做 FLIP 形变）。
 * 悬停高亮、按下拖动 = 对话区跟手预览，松手确定；滚轮逐轮；Alt+↑/↓；手机端走底部抽屉。
 * 轮次图只列正在看的这条线的轮；当前轮来自 conversation 模块。
 */
export function TurnRail({
  scrollRef,
  sessionId,
  onBeforeJump,
  messages,
  turns: turnsProp,
  conversationKey,
  readOnly = false,
  alwaysActive = false,
}: {
  scrollRef: RefObject<HTMLDivElement | null>
  sessionId: string | null
  onBeforeJump?: () => void
  /** 传入时用这份消息（外部会话、子代理会话的只读预览），不读当前活动会话。 */
  messages?: UiMessage[]
  /** 只读预览的轮（外部会话、子代理会话由服务端给出）。 */
  turns?: SessionTurnMark[]
  /** 轮次导航状态的键；缺省按当前会话视图。 */
  conversationKey?: string
  /** 只读：不提供固定/取消固定（外部会话原文件不能改）。 */
  readOnly?: boolean
  /** 当前页面不是活动会话（如外部会话页）时也让 Alt+↑/↓ 生效。 */
  alwaysActive?: boolean
}) {
  const external = messages !== undefined
  const conversation = useConversation(
    external
      ? { messages, turns: turnsProp, ...(conversationKey ? { key: conversationKey } : {}) }
      : conversationKey
        ? { key: conversationKey }
        : {},
  )
  const turns = useMemo<TurnMark[]>(
    () =>
      conversation.turns.map((turn, index) => ({
        id: turn.id,
        turn: index + 1,
        no: turn.no,
        preview: turn.preview,
        full: turn.preview,
        stats: turn.stats,
      })),
    [conversation.turns],
  )
  const current = useCurrentTurn(conversation)
  useCurrentTurnTracking({ scopeKey: conversation.key, turns: conversation.turns, scrollRef })
  // 反馈8#07：着色固定表示上下文占用，不再提供「花费 / 上下文」切换。
  const weights = useMemo(() => turns.map((turn) => turnWeight(turn.stats)), [turns])
  const totalWeight = useMemo(() => weights.reduce((sum, value) => sum + value, 0), [weights])
  const shareOf = (mark: TurnMark | undefined): number => {
    if (!mark || totalWeight <= 0) return 0
    return Math.round((turnWeight(mark.stats) / totalWeight) * 100)
  }
  const scopeTarget = useSessionTarget()
  const pinnedTurns = useSessionView((s) => (readOnly ? undefined : s?.summary?.pinnedTurns))
  const storeMessages = useSessionView((s) => (external ? undefined : s?.messages))
  const [loadingTurnId, setLoadingTurnId] = useState<string | null>(null)
  const loadedIds = useMemo(
    () =>
      new Set(
        external
          ? (messages ?? []).map((message) => message.id)
          : (storeMessages ?? EMPTY_MESSAGES).filter((message) => !message.gap).map((message) => message.id),
      ),
    [external, messages, storeMessages],
  )
  const feedbackActive = useFeedbackStore((s) => s.active)

  // 反馈8#04：固定的轮按轮号排序列出，供 Alt/点击切换的仅固定视图使用。
  const pinnedMarks = useMemo(() => {
    const pinned = new Set(pinnedTurns ?? [])
    return turns.filter((turn) => pinned.has(turn.id)).sort((a, b) => a.no - b.no)
  }, [turns, pinnedTurns])
  const sceneTurns = useMemo(() => {
    const levels = heatLevels(weights)
    const pinned = new Set(pinnedTurns ?? [])
    return turns.map((turn, index) => {
      const unloaded = !external && !loadedIds.has(turn.id)
      return {
        ...turn,
        heat: levels[index] ?? 1,
        share: totalWeight > 0 ? Math.round((turnWeight(turn.stats) / totalWeight) * 100) : 0,
        ...(pinned.has(turn.id) ? { pinned: true } : {}),
        ...(external || readOnly ? { readOnly: true, hideUnknownCost: true } : {}),
        ...(unloaded ? { unloaded: true } : {}),
        ...(turn.id === loadingTurnId ? { loading: true } : {}),
      }
    })
  }, [turns, weights, pinnedTurns, totalWeight, external, readOnly, loadedIds, loadingTurnId])
  const total = turns.length
  const isMobile = useIsMobile()
  const railOn = total >= 2 && !isMobile
  const [open, setOpen] = useState(false)
  const [pressed, setPressed] = useState(false)
  const [pinnedOnly, setPinnedOnly] = useState(false)
  const [pinnedVia, setPinnedVia] = useState<'alt' | 'click'>('alt')
  const pinnedView = pinnedOnly && pinnedMarks.length > 0
  const viewTurns = useMemo(() => {
    if (!pinnedView) return sceneTurns
    const pinned = new Set(pinnedMarks.map((mark) => mark.id))
    return sceneTurns.filter((turn) => pinned.has(turn.id))
  }, [sceneTurns, pinnedView, pinnedMarks])

  const navRef = useRef<HTMLElement>(null)
  const bgRef = useRef<HTMLDivElement>(null)
  const indRef = useRef<HTMLDivElement>(null)
  const curRef = useRef<HTMLDivElement>(null)
  const hitRef = useRef<HTMLDivElement>(null)
  const hoverTipRef = useRef<number | null>(null)
  const hoverSyncRef = useRef<(turn: number | null) => void>(() => {})
  const itemRefs = useRef<(HTMLDivElement | null)[]>([])
  const sceneRef = useRef<RailScene | null>(null)

  const turnsRef = useRef(turns)
  turnsRef.current = turns
  const viewTurnsRef = useRef(viewTurns)
  viewTurnsRef.current = viewTurns
  const conversationRef = useRef(conversation)
  conversationRef.current = conversation
  const currentIdRef = useRef(current?.id)
  currentIdRef.current = current?.id
  const totalRef = useRef(total)
  totalRef.current = total
  const beforeJumpRef = useRef(onBeforeJump)
  beforeJumpRef.current = onBeforeJump
  const dragRef = useRef(false)
  const snapNext = useRef(true)
  const openTimer = useRef(0)
  const closeTimer = useRef(0)
  const wheelAcc = useRef({ sum: 0, at: 0 })
  // 「只看已固定」切换会改变面板高度，指针没动也会收到 pointerleave；
  // 用短暂守卫区分布局变化与真正移出，避免面板跟着收起。
  const shiftGuard = useRef(0)
  const shiftTimer = useRef(0)

  useEffect(() => {
    window.clearTimeout(openTimer.current)
    window.clearTimeout(closeTimer.current)
    return () => {
      window.clearTimeout(openTimer.current)
      window.clearTimeout(closeTimer.current)
    }
  }, [])

  useEffect(() => {
    snapNext.current = true
  }, [sessionId])

  // 跳转目标到达后收起「加载中」标记；长时间取不到就放弃（再点一次会重新取）。
  useEffect(() => {
    if (!loadingTurnId) return
    if (loadedIds.has(loadingTurnId)) {
      setLoadingTurnId(null)
      return
    }
    const timer = window.setTimeout(() => setLoadingTurnId(null), 10_000)
    return () => window.clearTimeout(timer)
  }, [loadingTurnId, loadedIds])

  // 视图位置（仅固定视图时是 1..pinned.length）与真实轮次位置（1..total）互转。
  const viewPosOf = (id: string | undefined): number => {
    if (!id) return 0
    return viewTurnsRef.current.findIndex((turn) => turn.id === id) + 1
  }
  const originalOf = (pos: number): number => viewTurnsRef.current[pos - 1]?.turn ?? pos

  const go = useCallback((turn: number, opts?: { recenter?: boolean }) => {
    const count = totalRef.current
    if (count < 1) return
    const target = clamp(Math.round(turn), 1, count)
    const mark = turnsRef.current[target - 1]
    if (!mark) return
    beforeJumpRef.current?.()
    conversationRef.current.jumpToTurn(mark.id)
    const scene = sceneRef.current
    const viewPos = viewPosOf(mark.id)
    if (viewPos > 0) {
      scene?.setActive(viewPos)
      if (opts?.recenter !== false) scene?.setCenter(viewPos)
    }
    setLoadingTurnId(loadedIds.has(mark.id) ? null : mark.id)
  }, [loadedIds])

  const goRef = useRef(go)
  goRef.current = go

  // 场景生命周期：DOM 池 + 弹簧；可用高度变化时重算窗口。
  useLayoutEffect(() => {
    const root = navRef.current
    const bg = bgRef.current
    const ind = indRef.current
    const cur = curRef.current
    if (!railOn || !root || !bg || !ind || !cur) return
    const items = itemRefs.current.slice(0, POOL).filter((el): el is HTMLDivElement => !!el)
    const scene = new RailScene({
      root,
      bg,
      ind,
      cur,
      items,
    })
    sceneRef.current = scene
    scene.onDragRow = (turn) => goRef.current(originalOf(turn), { recenter: false })
    scene.onHoverTurn = (turn) => hoverSyncRef.current(turn)
    scene.setData(viewTurnsRef.current, viewTurnsRef.current.length)
    const viewPos = viewPosOf(currentIdRef.current)
    scene.setActive(viewPos || 1, true)
    scene.setCenter(viewPos || 1, true)
    const parent = root.parentElement
    let ro: ResizeObserver | null = null
    if (parent) {
      scene.setAvail(parent.clientHeight)
      ro = new ResizeObserver(() => scene.setAvail(parent.clientHeight))
      ro.observe(parent)
    }
    return () => {
      ro?.disconnect()
      scene.destroy()
      sceneRef.current = null
    }
  }, [railOn])

  useLayoutEffect(() => {
    sceneRef.current?.setData(viewTurns, pinnedView ? viewTurns.length : total)
  }, [viewTurns, total, pinnedView])

  useLayoutEffect(() => {
    shiftGuard.current = 1
    window.clearTimeout(shiftTimer.current)
    shiftTimer.current = window.setTimeout(() => {
      shiftGuard.current = 0
    }, 280)
    return () => window.clearTimeout(shiftTimer.current)
  }, [pinnedView])

  useEffect(() => {
    const scene = sceneRef.current
    if (scene && current) {
      const viewPos = viewPosOf(current.id)
      // 当前轮不在「仅看已固定」里时不画当前轮指示，避免指到不存在的行。
      if (viewPos > 0) {
        scene.setActive(viewPos, snapNext.current)
        if (!dragRef.current) scene.setCenter(viewPos, snapNext.current)
      }
    }
    snapNext.current = false
  }, [current?.id, railOn, sessionId, pinnedView])

  // Alt+↑/↓：逐轮移动；其他滚动类按键视为用户接管滚动。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      if (!event.altKey && !event.ctrlKey && !event.metaKey && SCROLL_KEYS.has(event.key) && !typing) {
        return
      }
      if (!alwaysActive && !isTargetFocused(scopeTarget)) return
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      // 输入框获得焦点时也允许用 Alt+↑/↓ 翻轮；只排除消息编辑等其他输入区域。
      if (typing && !target?.closest('.composer-card')) return
      const ui = useUiStore.getState()
      if (ui.settingsOpen || ui.newSessionOpen || ui.searchOpen || ui.mobileSidebar) return
      const list = viewTurnsRef.current
      if (list.length === 0) return
      event.preventDefault()
      const down = event.key === 'ArrowDown'
      const currentPos = viewPosOf(currentIdRef.current) || (down ? 0 : list.length + 1)
      const nextPos = clamp(currentPos + (down ? 1 : -1), 1, list.length)
      if (nextPos !== currentPos) go(originalOf(nextPos))
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [go, scopeTarget, alwaysActive])

  const closePanel = useCallback(() => {
    window.clearTimeout(openTimer.current)
    window.clearTimeout(closeTimer.current)
    openTimer.current = 0
    closeTimer.current = 0
    hideTooltip()
    hoverTipRef.current = null
    setOpen(false)
    sceneRef.current?.setOpen(false)
    sceneRef.current?.setCenter(Math.max(1, viewPosOf(currentIdRef.current)))
  }, [])

  const openPanel = useCallback(() => {
    window.clearTimeout(closeTimer.current)
    closeTimer.current = 0
    setOpen(true)
    sceneRef.current?.setOpen(true)
  }, [])

  // 守卫期内指针真的移出大纲（有 pointermove 事件才算），立即收起。
  useEffect(() => {
    if (!open) return
    const onMove = (event: PointerEvent) => {
      if (!shiftGuard.current) return
      const target = document.elementFromPoint(event.clientX, event.clientY)
      const nav = navRef.current
      if (nav && target && nav.contains(target)) return
      shiftGuard.current = 0
      closePanel()
    }
    document.addEventListener('pointermove', onMove, { passive: true })
    return () => document.removeEventListener('pointermove', onMove)
  }, [open, closePanel])

  // 退出反馈模式后，如果指针早已不在大纲上，补一次收起（反馈模式的捕获层不会触发 pointerleave）。
  useEffect(() => {
    if (feedbackActive || !open) return
    const timer = window.setTimeout(() => {
      if (!dragRef.current && !navRef.current?.matches(':hover')) closePanel()
    }, 300)
    return () => window.clearTimeout(timer)
  }, [feedbackActive, open, closePanel])

  // 滚轮 = 预览式滚动大纲列表：不改变当前选中轮、不滚动对话区（反馈10#01）。
  // 点某一行才跳转；滚轮看完早期轮次不会被自动带离当前阅读位置。
  useEffect(() => {
    const hit = hitRef.current
    if (!railOn || !hit) return
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return
      event.preventDefault()
      let dy = event.deltaY
      if (event.deltaMode === 1) dy *= 16
      else if (event.deltaMode === 2) dy *= 300
      if (Math.abs(dy) < 1) return
      const now = performance.now()
      const acc = wheelAcc.current
      if (now - acc.at > 250) acc.sum = 0
      acc.at = now
      let steps = 0
      if (Math.abs(dy) >= 50) {
        steps = Math.sign(dy)
        acc.sum = 0
      } else {
        acc.sum += dy
        if (Math.abs(acc.sum) >= 36) {
          steps = Math.trunc(acc.sum / 36)
          acc.sum -= steps * 36
        }
      }
      if (!steps) return
      const scene = sceneRef.current
      if (!scene) return
      if (!scene.open) openPanel()
      scene.scrollBy(clamp(steps, -4, 4))
      // 列表移动后指针下的行变了：让悬停用量 tooltip 跟上（不触发跳转）。
      hoverSyncRef.current(scene.hoverTurn)
    }
    hit.addEventListener('wheel', onWheel, { passive: false })
    return () => hit.removeEventListener('wheel', onWheel)
  }, [railOn, openPanel])

  const pointerY = (event: ReactPointerEvent<HTMLElement>): number =>
    event.clientY - (navRef.current?.getBoundingClientRect().top ?? 0)

  /** 反馈6#01：悬停大纲行时用标准 tooltip 显示该轮用量，不再重复文字。 */
  const syncHoverTip = (turn: number | null) => {
    if (turn === hoverTipRef.current) return
    hoverTipRef.current = turn
    if (turn == null) {
      hideTooltip()
      return
    }
    const mark = viewTurnsRef.current[turn - 1]
    const label = turnUsageLabel(mark?.stats, {
      share: shareOf(mark),
      ...(external || readOnly ? { hideUnknownCost: true } : {}),
    })
    if (!label) {
      hideTooltip()
      return
    }
    const row = itemRefs.current.find((el) => el?.dataset.turnPos === String(turn))
    if (row) scheduleTooltip(row, label)
    else hideTooltip()
  }
  hoverSyncRef.current = syncHoverTip

  const onPointerEnter = (event: ReactPointerEvent<HTMLElement>) => {
    window.clearTimeout(closeTimer.current)
    closeTimer.current = 0
    if (event.pointerType === 'touch' || sceneRef.current?.open || openTimer.current) return
    // 路过滚动条/刻度时不要立刻展开
    openTimer.current = window.setTimeout(() => {
      openTimer.current = 0
      openPanel()
    }, 70)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const scene = sceneRef.current
    if (!scene) return
    const y = pointerY(event)
    scene.setPointer(y)
    if (event.pointerType !== 'touch') scene.setHoverEnabled(true)
    syncHoverTip(scene.hoverTurn)
  }

  const onPointerLeave = (event: ReactPointerEvent<HTMLElement>) => {
    window.clearTimeout(openTimer.current)
    openTimer.current = 0
    if (dragRef.current || useFeedbackStore.getState().active) return
    hideTooltip()
    hoverTipRef.current = null
    // 面板刚因「只看已固定」收缩/展开：这时的 pointerleave 是布局变化造成的，等真实的指针移动再判断。
    if (shiftGuard.current) return
    // 指针移到行尾图钉等面板内元素时，hit 也会收到 pointerleave，不应收起。
    // relatedTarget 可能是 Window（离开文档/浮层卸载），不能直接 contains。
    if (nodeContains(navRef.current, event.relatedTarget)) return
    sceneRef.current?.setPointer(null)
    window.clearTimeout(closeTimer.current)
    if (document.activeElement === hitRef.current && hitRef.current?.matches(':focus-visible')) return
    closeTimer.current = window.setTimeout(closePanel, event.pointerType === 'touch' ? 900 : 110)
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    const scene = sceneRef.current
    if (!scene || (event.pointerType === 'mouse' && event.button !== 0)) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    window.clearTimeout(openTimer.current)
    openTimer.current = 0
    const y = pointerY(event)
    scene.setPointer(y)
    const wasExpanded = scene.expanded
    if (!scene.open) openPanel()
    dragRef.current = true
    setPressed(true)
    scene.setDragging(true)
    // 触摸时面板还没展开：这一下只负责展开，随后拖动再选行
    if (event.pointerType === 'touch' && !wasExpanded) return
    go(originalOf(scene.rowAt(y)), { recenter: false })
  }

  const endDrag = (event: ReactPointerEvent<HTMLElement>, cancelled: boolean) => {
    if (!dragRef.current) return
    dragRef.current = false
    setPressed(false)
    const scene = sceneRef.current
    scene?.setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    if (!cancelled) {
      // 松手只把大纲居中到已选行；定位已经在按下/拖动时由跳转服务完成，不再发第二次跳转。
      const viewPos = viewPosOf(currentIdRef.current)
      if (viewPos > 0) sceneRef.current?.setCenter(viewPos)
    }
    const rect = event.currentTarget.getBoundingClientRect()
    const inside =
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom
    if (!inside || event.pointerType === 'touch') {
      scene?.setPointer(null)
      window.clearTimeout(closeTimer.current)
      closeTimer.current = window.setTimeout(closePanel, event.pointerType === 'touch' ? 900 : 110)
    }
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const count = viewTurnsRef.current.length
    const currentPos = viewPosOf(currentIdRef.current) || 1
    let next: number | null = null
    if (event.key === 'ArrowUp') next = currentPos - 1
    else if (event.key === 'ArrowDown') next = currentPos + 1
    else if (event.key === 'PageUp') next = currentPos - 10
    else if (event.key === 'PageDown') next = currentPos + 10
    else if (event.key === 'Home') next = 1
    else if (event.key === 'End') next = count
    else if (event.key === 'Escape') {
      closePanel()
      event.currentTarget.blur()
      return
    }
    if (next == null || event.altKey || count === 0) return
    event.preventDefault()
    event.stopPropagation()
    sceneRef.current?.setHoverEnabled(false)
    go(originalOf(clamp(next, 1, count)))
  }

  const sheetOpen = useTurnNav((s) => s.sheetOpen)
  const setSheetOpen = useTurnNav((s) => s.setSheetOpen)
  useEffect(() => {
    if (!isMobile && useTurnNav.getState().sheetOpen) setSheetOpen(false)
  }, [isMobile, setSheetOpen])

  const togglePinnedTurn = (messageId: string) => {
    if (!messageId || external || readOnly) return
    const state = useAppStore.getState()
    const active = state.active
    if (!active?.summary) return
    const current = active.summary.pinnedTurns ?? []
    const next = current.includes(messageId)
      ? current.filter((id) => id !== messageId)
      : [...current, messageId]
    void state.updateSession(active.hostId, active.sessionId, { pinnedTurns: next })
    // 固定 = 一定加载：没在内存里的轮次立刻取回，之后点击固定轮总能直接跳转。
    if (next.includes(messageId)) {
      const loaded = state.sessionViews[`${active.hostId}:${active.sessionId}`]?.messages.some(
        (message) => message.id === messageId,
      )
      if (!loaded) void state.loadTurnRange(active.hostId, active.sessionId, [messageId])
    }
  }

  // 反馈8#04：按住 Alt / 点下方提示，同一个大纲切换为「只看已固定」，松开 / 再点恢复全部。
  const altHeldRef = useRef(false)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Alt' ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.repeat ||
        event.isComposing
      ) {
        return
      }
      // 输入框聚焦时也响应：单独按 Alt/Option 不会输入字符（Option+字符的 key 不是 Alt）。
      event.preventDefault()
      altHeldRef.current = true
      setPinnedVia('alt')
      setPinnedOnly(true)
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== 'Alt') return
      altHeldRef.current = false
      setPinnedOnly(false)
    }
    const onBlur = () => {
      if (!altHeldRef.current) return
      altHeldRef.current = false
      setPinnedOnly(false)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  // 切换视图后旧行号可能失效，先收起用量 tooltip。
  useEffect(() => {
    hideTooltip()
    hoverTipRef.current = null
  }, [pinnedView])

  const togglePinnedView = () => {
    if (pinnedMarks.length === 0) return
    altHeldRef.current = false
    setPinnedVia('click')
    setPinnedOnly((value) => !value)
  }

  const currentPos = viewPosOf(current?.id) || 1
  const currentMark = turns.find((turn) => turn.id === current?.id)
  const currentHeat = currentMark?.heat ?? 1
  const altName = isMacPlatform ? 'Option' : 'Alt'
  const pinnedHint = pinnedView
    ? pinnedVia === 'alt'
      ? `已固定 ${pinnedMarks.length} 轮 · 松开 ${altName} 恢复全部`
      : `已固定 ${pinnedMarks.length} 轮 · 点此恢复全部`
    : `按住 ${altName} 只看已固定${pinnedMarks.length > 0 ? `（${pinnedMarks.length}）` : '（暂无）'}`

  return (
    <>
      {railOn && (
        <nav
          ref={navRef}
          className="turn-rail"
          aria-label="轮次导航"
          data-open={open ? 'true' : undefined}
          data-pressed={pressed ? 'true' : undefined}
          data-pinned-only={pinnedView ? 'true' : undefined}
          data-feedback={feedbackActive ? 'true' : undefined}
        >
          <div ref={bgRef} className="turn-bg" aria-hidden />
          <div
            className="turn-clip"
            aria-hidden
            onClick={(event) => {
              const pin = (event.target as HTMLElement).closest<HTMLElement>('.turn-item-p[data-turn]')
              if (!pin) return
              event.preventDefault()
              event.stopPropagation()
              togglePinnedTurn(pin.dataset.turn ?? '')
            }}
          >
            <div ref={indRef} className="turn-ind" />
            <div ref={curRef} className="turn-cur" />
            {Array.from({ length: POOL }, (_, i) => (
              <div
                key={i}
                ref={(el) => {
                  itemRefs.current[i] = el
                }}
                className="turn-item"
              >
                <span className="turn-item-n" />
                <span className="turn-item-t" />
                <span className="turn-item-k" />
                <span className="turn-item-r" />
                <span className="turn-item-p">
                  <svg viewBox="0 0 16 16" aria-hidden>
                    <path d="M9.9 1.6a1 1 0 0 0-1.5 0L7 3l-3.4.8a.85.85 0 0 0-.4 1.4L5 7 2.3 10.6a.7.7 0 0 0 .9.9L7 9l1.8 1.8a.85.85 0 0 0 1.4-.4L11 7l1.4-1.4a1 1 0 0 0 0-1.5z" />
                  </svg>
                </span>
                <span className="turn-item-d" />
                <span className="turn-item-c" />
              </div>
            ))}
          </div>
          <div
            ref={hitRef}
            className="turn-hit"
            role="slider"
            tabIndex={0}
            aria-label="切换轮次"
            aria-orientation="vertical"
            aria-valuemin={1}
            aria-valuemax={viewTurns.length}
            aria-valuenow={currentPos}
            aria-valuetext={`第 ${currentMark?.no ?? currentPos} / ${total} 轮${currentMark ? ` · ${currentMark.full}` : ''} · ${heatLabel(currentHeat)}`}
            onPointerEnter={onPointerEnter}
            onPointerMove={onPointerMove}
            onPointerLeave={onPointerLeave}
            onPointerDown={onPointerDown}
            onPointerUp={(e) => endDrag(e, false)}
            onPointerCancel={(e) => endDrag(e, true)}
            onKeyDown={onKeyDown}
            onFocus={(e) => {
              if (e.currentTarget.matches(':focus-visible')) openPanel()
            }}
            onBlur={() => {
              if (!dragRef.current) closePanel()
            }}
          />
          <span className="turn-count" aria-hidden>
            {pinnedView
              ? `仅看已固定 · ${pinnedMarks.length} 轮`
              : `第 ${currentMark?.no ?? currentPos} / ${total} 轮`}
          </span>
          {open && (
            <button data-raw-button
              type="button"
              className="turn-hint"
              data-testid="turn-pinned-hint"
              data-on={pinnedView ? 'true' : undefined}
              aria-pressed={pinnedView}
              onClick={togglePinnedView}
              onPointerEnter={() => {
                window.clearTimeout(closeTimer.current)
                closeTimer.current = 0
              }}
              onPointerLeave={onPointerLeave}
            >
              {pinnedHint}
            </button>
          )}
        </nav>
      )}
      {/* 读屏用的轮次全文：只依赖轮次本身，不随可视导航（轮数不足时收起）消失。 */}
      {turns.length > 0 && (
        <ol className="sr-only" data-testid="turn-readout" aria-label="轮次大纲全文">
          {turns.map((mark) => {
            const heat = sceneTurns[mark.turn - 1]?.heat ?? 1
            return (
              <li key={mark.id}>
                第 {mark.no} 轮：{mark.full}（{heatLabel(heat)}）
              </li>
            )
          })}
        </ol>
      )}
      {isMobile && (
        <TurnOutlineSheet
          open={sheetOpen && total >= 2}
          turns={sceneTurns}
          active={current?.id ?? null}
          onClose={() => setSheetOpen(false)}
          onPick={(turn) => {
            setSheetOpen(false)
            go(turn)
          }}
        />
      )}
    </>
  )
}
