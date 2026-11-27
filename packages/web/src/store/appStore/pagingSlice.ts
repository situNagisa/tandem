import type { StoreApi } from 'zustand'
import {
  JUMP_ROWS_ABOVE,
  JUMP_ROWS_BELOW,
  WINDOW_INITIAL_ROWS,
  dropFromEnd,
  dropFromStart,
  narrowAround,
  sessionSource,
  tailWindow,
  turnStartSet,
  withEarlier,
  withLater,
  windowAround,
  windowFields,
  windowOf,
} from '../../conversation'
import type { SessionTarget } from '../../lib/types'
import { collectToolResults, toast, viewKeyOf } from './helpers'
import type { SessionCore } from './sessionCore'
import type { AppState } from './types'

export type PagingSlice = Pick<
  AppState,
  | 'extendWindowEarlier'
  | 'extendWindowLater'
  | 'jumpWindowAround'
  | 'jumpWindowTail'
  | 'narrowWindow'
  | 'trimWindow'
>

/**
 * 窗口的取数与接续：向前 / 向后各取一段、按目标取段、取线尾、就地收窄。
 * 每个视图同一时刻只取一段（fetching），后来的请求直接返回 false，由调用方在落地后重试。
 */
export function createPagingSlice(
  _set: StoreApi<AppState>['setState'],
  get: StoreApi<AppState>['getState'],
  core: SessionCore,
): PagingSlice {
  const { getHost, patchView } = core
  const viewOf = (target?: SessionTarget | null) =>
    target ? get().sessionViews[viewKeyOf(target.hostId, target.sessionId)] : get().active

  /** 取一段并写回窗口；beforeId / afterId 用来判断等待期间窗口有没有换过位置。 */
  const extend = async (target: SessionTarget | undefined, dir: 'earlier' | 'later'): Promise<boolean> => {
    const view = viewOf(target)
    if (!view) return false
    if (view.fetching) return false
    if (dir === 'earlier' && (!view.hasEarlier || view.messages.length === 0)) return false
    if (dir === 'later' && (!view.hasLater || view.messages.length === 0)) return false
    const host = getHost(view.hostId)
    if (!host) return false
    const source = sessionSource(host, view.sessionId)
    const from = dir === 'earlier' ? view.messages[0]!.id : view.messages[view.messages.length - 1]!.id
    patchView(view.hostId, view.sessionId, (active) => ({ ...active, fetching: dir }))
    try {
      const page = dir === 'earlier' ? await source.earlier(from) : await source.later(from)
      patchView(view.hostId, view.sessionId, (active) => {
        const edge =
          dir === 'earlier'
            ? active.messages[0]?.id
            : active.messages[active.messages.length - 1]?.id
        // 等待期间换了窗口（跳转、快照）：这一页属于旧位置，丢弃。
        if (edge !== from) return { ...active, fetching: null }
        const turnStarts = turnStartSet(active.turns)
        const merged = dir === 'earlier' ? withEarlier(windowOf(active), page) : withLater(windowOf(active), page)
        return {
          ...active,
          ...windowFields(merged),
          firstMessageId: merged.messages[0]?.id,
          fetching: null,
          windowFilled:
            active.windowFilled || !merged.hasEarlier || merged.messages.length >= WINDOW_INITIAL_ROWS,
          toolResults: collectToolResults(page.messages, active.toolResults),
        }
      })
      return true
    } catch (err) {
      patchView(view.hostId, view.sessionId, (active) => ({ ...active, fetching: null }))
      toast(err instanceof Error ? err.message : '加载这一段对话失败', 'error')
      return false
    }
  }

  const jumpWindowAround = async (hostId: string, sessionId: string, messageId: string): Promise<boolean> => {
    const key = viewKeyOf(hostId, sessionId)
    const view = get().sessionViews[key]
    if (!view) return false
    if (view.messages.some((message) => message.id === messageId)) return true
    // 打开会话的补数据 / 另一方向的接续在跑：等它落地再看目标是否已经进来，别把这次跳转直接丢掉。
    if (view.fetching) {
      for (let i = 0; i < 40 && get().sessionViews[key]?.fetching; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      const settled = get().sessionViews[key]
      if (!settled) return false
      if (settled.messages.some((message) => message.id === messageId)) return true
      if (settled.fetching) return false
    }
    const host = getHost(hostId)
    if (!host) return false
    patchView(hostId, sessionId, (active) => ({ ...active, fetching: 'around' }))
    try {
      const page = await sessionSource(host, sessionId).around(messageId)
      const current = get().sessionViews[key]
      if (!current) return false
      const turnStarts = turnStartSet(current.turns)
      const next = windowAround(page, messageId, turnStarts, { above: JUMP_ROWS_ABOVE, below: JUMP_ROWS_BELOW })
      patchView(hostId, sessionId, (active) => ({
        ...active,
        ...windowFields(next),
        firstMessageId: next.messages[0]?.id,
        fetching: null,
        // 跳转换过窗口：打开时的那次向上补不再继续（会把落点推走）。
        windowFilled: true,
        toolResults: collectToolResults(page.messages, active.toolResults),
      }))
      return true
    } catch (err) {
      patchView(hostId, sessionId, (active) => ({ ...active, fetching: null }))
      toast(err instanceof Error ? err.message : '加载该轮消息失败', 'error')
      return false
    }
  }

  const jumpWindowTail = async (target?: SessionTarget): Promise<boolean> => {
    const view = viewOf(target)
    if (!view) return false
    if (view.fetching) return false
    const host = getHost(view.hostId)
    if (!host) return false
    patchView(view.hostId, view.sessionId, (active) => ({ ...active, fetching: 'later' }))
    try {
      const page = await sessionSource(host, view.sessionId).tail()
      const current = get().sessionViews[viewKeyOf(view.hostId, view.sessionId)]
      if (!current) return false
      const next = tailWindow(
        {
          messages: page.messages,
          totalMessages: page.totalMessages,
          hasEarlier: page.hasEarlier,
          ...(page.firstMessageTurnId ? { firstMessageTurnId: page.firstMessageTurnId } : {}),
        },
        WINDOW_INITIAL_ROWS,
        turnStartSet(current.turns),
      )
      patchView(view.hostId, view.sessionId, (active) => ({
        ...active,
        ...windowFields(next),
        firstMessageId: next.messages[0]?.id,
        fetching: null,
        windowFilled: true,
        toolResults: collectToolResults(page.messages, active.toolResults),
      }))
      return true
    } catch (err) {
      patchView(view.hostId, view.sessionId, (active) => ({ ...active, fetching: null }))
      toast(err instanceof Error ? err.message : '加载最新消息失败', 'error')
      return false
    }
  }

  /**
   * 超过上限时从远端收回：只在远端离视口很远（调用方按挂载的行判断）时调用，
   * 这样删掉的行不会改变视口里的内容。
   */
  const trimWindow = (target: SessionTarget, side: 'start' | 'end', count: number): void => {
    if (count <= 0) return
    const key = viewKeyOf(target.hostId, target.sessionId)
    const view = get().sessionViews[key]
    if (!view) return
    const turnStarts = turnStartSet(view.turns)
    const next =
      side === 'start'
        ? dropFromStart(windowOf(view), count, turnStarts)
        : dropFromEnd(windowOf(view), count)
    patchView(target.hostId, target.sessionId, (active) => ({
      ...active,
      ...windowFields(next),
      firstMessageId: next.messages[0]?.id,
    }))
  }

  const narrowWindow = (target: SessionTarget, messageId: string): boolean => {
    const key = viewKeyOf(target.hostId, target.sessionId)
    const view = get().sessionViews[key]
    if (!view) return false
    if (!view.messages.some((message) => message.id === messageId)) return false
    const turnStarts = turnStartSet(view.turns)
    const next = narrowAround(windowOf(view), messageId, turnStarts, { above: JUMP_ROWS_ABOVE, below: JUMP_ROWS_BELOW })
    if (
      next.messages.length === view.messages.length &&
      next.messages[0]?.id === view.messages[0]?.id &&
      next.messages[next.messages.length - 1]?.id === view.messages[view.messages.length - 1]?.id
    ) {
      return false
    }
    patchView(target.hostId, target.sessionId, (active) => ({
      ...active,
      ...windowFields(next),
      firstMessageId: next.messages[0]?.id,
      windowFilled: true,
    }))
    return true
  }

  return {
    extendWindowEarlier: (target) => extend(target, 'earlier'),
    extendWindowLater: (target) => extend(target, 'later'),
    jumpWindowAround,
    jumpWindowTail,
    narrowWindow,
    trimWindow,
  }
}
