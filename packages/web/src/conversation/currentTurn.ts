// 当前轮（CONV-27）：视口顶部所在的轮；刚跳转完是跳转目标，直到用户自己滚动；
// 滚到最底是最后一轮。
import { useEffect, type RefObject } from 'react'
import type { ConversationTurn } from './model'
import { useTurnNav } from './progress'

const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '])

/** 视口顶部所在的轮号：贴底是最后一轮；顶部在所有块之前时是第一轮。 */
export function currentTurnNo(options: {
  topTurnNo: number | null
  total: number
  atBottom: boolean
}): number {
  const { topTurnNo, total, atBottom } = options
  if (total <= 0) return 0
  if (atBottom) return total
  // 顶部在第一轮之前时是第一轮（CONV-27）。
  const no = topTurnNo ?? 1
  return Math.min(total, Math.max(1, no))
}

/** 视口顶部之上（含顶部）最后一个块的轮号：轮开头消息行或缺口条标注的轮范围。 */
export function topTurnNoAt(
  root: HTMLElement,
  turnNoById: ReadonlyMap<string, number>,
): number | null {
  const boxTop = root.getBoundingClientRect().top
  let top: number | null = null
  for (const el of root.querySelectorAll<HTMLElement>('[data-turn-id],[data-turn-from]')) {
    if (el.getBoundingClientRect().top - boxTop > 2) continue
    const id = el.dataset.turnId
    const no = id ? turnNoById.get(id) : Number(el.dataset.turnFrom)
    if (no && Number.isFinite(no)) top = no
  }
  return top
}

/** 轮次导航自身的操作（点一行、按 Home/End）不是用户滚动视口。 */
function isTurnNavTarget(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('.turn-rail, .turn-sheet-root')
}

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable
  )
}

/**
 * 量视口顶部所在的轮并写进这个视图的轮次导航状态。
 * 滚轮、触摸、拖动滚动条与滚动类按键视为用户接管：当前轮重新跟随视口。
 */
export function useCurrentTurnTracking(options: {
  scopeKey: string
  turns: readonly ConversationTurn[]
  scrollRef: RefObject<HTMLElement | null>
}): void {
  const { scopeKey, turns, scrollRef } = options
  useEffect(() => {
    return () => useTurnNav.getState().clear(scopeKey)
  }, [scopeKey])
  useEffect(() => {
    const root = scrollRef.current
    if (!root) return
    if (turns.length === 0) {
      useTurnNav.getState().clear(scopeKey)
      return
    }
    const turnNoById = new Map(turns.map((turn) => [turn.id, turn.no]))
    let frame = 0
    const measure = () => {
      frame = 0
      const store = useTurnNav.getState()
      if (store.progress[scopeKey]?.sticky) return
      const distance = root.scrollHeight - root.scrollTop - root.clientHeight
      const no = currentTurnNo({
        topTurnNo: topTurnNoAt(root, turnNoById),
        total: turns.length,
        atBottom: distance < 40,
      })
      const turn = turns[no - 1]
      if (!turn) return
      store.setProgress(scopeKey, {
        currentId: turn.id,
        currentNo: turn.no,
        total: turns.length,
        sticky: false,
      })
    }
    const schedule = () => {
      if (frame) return
      frame = requestAnimationFrame(measure)
    }
    const onUserScroll = () => {
      useTurnNav.getState().markUserScroll(scopeKey)
      schedule()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (!SCROLL_KEYS.has(event.key) || isTyping(event.target) || isTurnNavTarget(event.target)) return
      onUserScroll()
    }
    const existing = useTurnNav.getState().progress[scopeKey]
    const fresh = !existing || !turns.some((turn) => turn.id === existing.currentId)
    if (fresh) {
      // 打开会话时先在底部：当前轮是最后一轮，滚动后再按视口顶部量。
      const last = turns[turns.length - 1]!
      useTurnNav.getState().setProgress(scopeKey, {
        currentId: last.id,
        currentNo: last.no,
        total: turns.length,
        sticky: false,
      })
    }
    root.addEventListener('scroll', schedule, { passive: true })
    root.addEventListener('wheel', onUserScroll, { passive: true })
    root.addEventListener('touchstart', onUserScroll, { passive: true })
    root.addEventListener('pointerdown', onUserScroll, { passive: true })
    document.addEventListener('keydown', onKeyDown)
    if (!fresh) schedule()
    return () => {
      if (frame) cancelAnimationFrame(frame)
      root.removeEventListener('scroll', schedule)
      root.removeEventListener('wheel', onUserScroll)
      root.removeEventListener('touchstart', onUserScroll)
      root.removeEventListener('pointerdown', onUserScroll)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [scopeKey, turns, scrollRef])
}
