// 窗口接续：视口离窗口某一端不到 2.5 屏时接上相邻的一段；快滚时一次接不上就在落地后再接。
import { useEffect } from 'react'
import { isJumpPending, subscribeJump } from './jump'
import type { Conversation } from './useConversation'
import { WINDOW_INITIAL_ROWS, WINDOW_MAX_ROWS } from './window'

/** 按位置排好的行里，第一条 / 最后一条满足条件的下标（没有时 -1）。 */
function edgeIndex(
  rows: NodeListOf<HTMLElement>,
  match: (rect: DOMRect) => boolean,
  side: 'first' | 'last',
): number {
  let lo = 0
  let hi = rows.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (match(rows[mid]!.getBoundingClientRect())) {
      found = mid
      if (side === 'first') hi = mid - 1
      else lo = mid + 1
    } else if (side === 'first') {
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return found
}

/**
 * 滚到窗口边缘时接上相邻的一段：视口离边缘不到 2.5 屏、那一端不是线尽头时取一段。
 * 触发不只靠滚动事件——视口已经贴在窗口末端时滚轮不会再改变位置，所以滚轮也要查；
 * 每次接上之后再查一次（快速滚动时连接几段），贴在窗口两端时也照样查。
 * 跳转途中不接续（换窗口由跳转自己取段，接续会改变正在滑动的落点），落定后再查一次。
 */
export function useWindowEdges(options: {
  box: HTMLElement | null
  conversation: Conversation
  /** 窗口变了（接续落地）时重查一次边缘。 */
  version: string
}): void {
  const { box, conversation, version } = options
  const scopeKey = conversation.key
  const windowApi = conversation.window
  useEffect(() => {
    if (!box || !windowApi) return
    let frame = 0
    let busy = false
    let stopped = false
    /** 视口离某一端不到 1.5 屏（贴着窗口末端时距离为 0）；两端都近时补较近的那一端。 */
    const nearEnd = (): 'earlier' | 'later' | null => {
      const threshold = box.clientHeight * 1.5
      const top = box.scrollTop
      const bottom = box.scrollHeight - box.scrollTop - box.clientHeight
      const earlier = conversation.hasEarlier && top < threshold
      const later = conversation.hasLater && bottom < threshold
      if (earlier && later) return top <= bottom ? 'earlier' : 'later'
      if (earlier) return 'earlier'
      if (later) return 'later'
      return null
    }
    /**
     * 超过上限时从远端收回，只在远端离视口 ≥120 行（两屏以上）时收，
     * 收掉的行不在视口里，视口内容不动。
     */
    const trimIfDeep = () => {
      const over = conversation.messages.length - WINDOW_MAX_ROWS
      if (over <= 0) return
      const boxTop = box.getBoundingClientRect().top
      const rows = box.querySelectorAll<HTMLElement>('.msg-row[data-message-id]')
      // 行按位置排列：二分找视口里的第一条与最后一条，逐条量会让滚轮每个事件都付一次全表。
      const first = edgeIndex(rows, (rect) => rect.bottom > boxTop + 1, 'first')
      const lastFound = edgeIndex(rows, (rect) => rect.top < boxTop + box.clientHeight - 1, 'last')
      const list = conversation.messages
      const firstIndex = first < 0 ? -1 : list.findIndex((m) => m.id === rows[first]!.dataset.messageId)
      const lastIndex = lastFound < 0 ? -1 : list.findIndex((m) => m.id === rows[lastFound]!.dataset.messageId)
      const count = Math.min(over, 40)
      if (firstIndex >= 120) windowApi.trim('start', count)
      else if (lastIndex >= 0 && list.length - 1 - lastIndex >= 120) windowApi.trim('end', count)
    }
    const check = () => {
      frame = 0
      if (busy || stopped || isJumpPending(scopeKey)) return
      const wantFill =
        conversation.fill &&
        conversation.hasEarlier &&
        !conversation.hasLater &&
        conversation.messages.length < WINDOW_INITIAL_ROWS
      const dir = nearEnd() !== null ? nearEnd() : wantFill ? 'earlier' : null
      if (dir === null) {
        if (!wantFill) trimIfDeep()
        return
      }
      busy = true
      void (dir === 'later' ? windowApi.extendLater() : windowApi.extendEarlier())
        .catch(() => false)
        .finally(() => {
          busy = false
          if (!stopped) schedule()
        })
    }
    const schedule = () => {
      if (frame || stopped) return
      frame = requestAnimationFrame(check)
    }
    box.addEventListener('scroll', schedule, { passive: true })
    // 贴住窗口末端时滚轮不会改变位置、没有滚动事件：滚轮本身也要触发检查。
    box.addEventListener('wheel', schedule, { passive: true })
    // 跳转结束那一帧再查一次：跳转期间让位的接续要补上。
    const unsubscribe = subscribeJump(() => {
      if (!isJumpPending(scopeKey)) schedule()
    })
    schedule()
    return () => {
      stopped = true
      unsubscribe()
      if (frame) cancelAnimationFrame(frame)
      box.removeEventListener('scroll', schedule)
      box.removeEventListener('wheel', schedule)
    }
  }, [box, windowApi, scopeKey, conversation.hasEarlier, conversation.hasLater, conversation.fill, conversation.messages.length, version])
}

