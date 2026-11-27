// 窗口接续：视口离窗口某一端不到 2.5 屏时接上相邻的一段；快滚时一次接不上就在落地后再接。
import { useEffect } from 'react'
import type { Conversation } from './useConversation'
import { WINDOW_INITIAL_ROWS, WINDOW_MAX_ROWS } from './window'

/**
 * 滚到窗口边缘时接上相邻的一段：视口离边缘不到 2.5 屏、那一端不是线尽头时取一段。
 * 触发不只靠滚动事件——视口已经贴在窗口末端时滚轮不会再改变位置，所以滚轮也要查；
 * 每次接上之后再查一次（快速滚动时连接几段），贴在窗口两端时也照样查。
 */
export function useWindowEdges(options: {
  box: HTMLElement | null
  conversation: Conversation
  /** 窗口变了（接续落地）时重查一次边缘。 */
  version: string
  /** 跳转途中不接续（换窗口由跳转自己做，接续会改变正在滑动的落点）。 */
  paused?: boolean
}): void {
  const { box, conversation, version } = options
  const paused = options.paused === true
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
      let firstId: string | undefined
      let lastId: string | undefined
      for (const row of rows) {
        const rect = row.getBoundingClientRect()
        if (firstId === undefined && rect.bottom > boxTop + 1) firstId = row.dataset.messageId
        if (rect.top < boxTop + box.clientHeight - 1) lastId = row.dataset.messageId
      }
      const list = conversation.messages
      const first = firstId === undefined ? -1 : list.findIndex((m) => m.id === firstId)
      const last = lastId === undefined ? -1 : list.findIndex((m) => m.id === lastId)
      const count = Math.min(over, 40)
      if (first >= 120) windowApi.trim('start', count)
      else if (last >= 0 && list.length - 1 - last >= 120) windowApi.trim('end', count)
    }
    const check = () => {
      frame = 0
      if (busy || stopped || paused) return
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
    schedule()
    return () => {
      stopped = true
      if (frame) cancelAnimationFrame(frame)
      box.removeEventListener('scroll', schedule)
      box.removeEventListener('wheel', schedule)
    }
  }, [box, windowApi, conversation.hasEarlier, conversation.hasLater, conversation.fill, conversation.messages.length, paused, version])
}

