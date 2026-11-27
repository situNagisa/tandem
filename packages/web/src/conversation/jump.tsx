// 跳转：目标是什么（贴在顶部还是居中）、谁在等这次跳转、落点怎么算、高亮怎么挂。
// 滚动由滚动控制器完成；这里只发布请求与算落点，不写 scrollTop。
import { useEffect, useRef, useState } from 'react'
import type { ConversationScroll } from './scrollApi'
import { JUMP_MS } from './scrollState'
import type { WindowApi } from './useConversation'

export type JumpAlign = 'start' | 'center'

export interface JumpTarget {
  messageId?: string
  toolUseId?: string
  /** 跳到一轮（贴顶）不加高亮；跳到一条消息或一次工具调用才短暂高亮（CONV-29）。 */
  highlight?: boolean
}

export interface JumpRequest {
  /** 目标所在的会话视图（与 useConversation 的 key 相同）。 */
  key: string
  token: number
  target: JumpTarget
  align: JumpAlign
}

/** 消息跳转的会话键：普通会话是 hostId:sessionId，只读视图由视图自己给出。 */
export function sessionJumpKey(hostId: string, sessionId: string): string {
  return `${hostId}:${sessionId}`
}

/** 每次跳转发一次的窗口事件（观察者据此知道正在跳转）。 */
export const JUMP_EVENT = 'tandem-jump-message'
/** 高亮停留时长（CONV-29 要求短暂高亮）。 */
const HIGHLIGHT_MS = 1200

let seq = 0
let active: JumpRequest | null = null
let expireTimer = 0
const listeners = new Set<(request: JumpRequest | null) => void>()

function publish(): void {
  for (const listener of [...listeners]) listener(active)
}

/** 发布一次跳转：新的一次直接替换上一次（连点时最终停在后一个）。 */
export function jumpTo(target: JumpTarget, options: { key: string; align?: JumpAlign }): void {
  if (!target.messageId && !target.toolUseId) return
  const token = ++seq
  active = {
    key: options.key,
    token,
    target: { ...target, highlight: target.highlight === true },
    align: options.align === 'start' ? 'start' : 'center',
  }
  window.dispatchEvent(
    new CustomEvent(JUMP_EVENT, {
      detail: { key: options.key, token, messageId: target.messageId, toolUseId: target.toolUseId },
    }),
  )
  if (expireTimer) window.clearTimeout(expireTimer)
  // 目标一直挂不上（网络失败、视图已切走）：自动失效，别让下一次挂载去领旧跳转。
  expireTimer = window.setTimeout(() => {
    if (active && active.token === token) {
      active = null
      publish()
    }
  }, 15_000)
  publish()
}

/** 定位完成（或放弃）：之后的挂载不再领取这次跳转。 */
export function settleJump(token: number): void {
  if (!active || active.token !== token) return
  active = null
  if (expireTimer) window.clearTimeout(expireTimer)
  expireTimer = 0
  publish()
}

export function isJumpCurrent(token: number): boolean {
  return active !== null && active.token === token
}

/** 这个视图正在等一次跳转：窗口接续在此期间让位（换窗口由跳转自己取段）。 */
export function isJumpPending(key: string): boolean {
  return active !== null && active.key === key
}

/** 订阅跳转；挂载时先交付仍在进行的那一次（从搜索/收件箱跨路由进来时列表还没挂载）。 */
export function subscribeJump(listener: (request: JumpRequest | null) => void): () => void {
  listeners.add(listener)
  listener(active)
  return () => {
    listeners.delete(listener)
  }
}

/** 这个视图正在等的跳转（只认自己的 key）。 */
export function useJumpRequest(key: string | null): JumpRequest | null {
  const [request, setRequest] = useState<JumpRequest | null>(null)
  useEffect(() => {
    if (!key) {
      setRequest(null)
      return
    }
    return subscribeJump((next) => setRequest(next && next.key === key ? next : null))
  }, [key])
  return request
}

/** 目标行 / 工具卡该落的 scrollTop：贴顶留 16px；比视口还高的行也贴顶；其余居中。 */
export function goalOf(box: HTMLElement, el: HTMLElement, align: JumpAlign): number {
  const boxTop = box.getBoundingClientRect().top
  const rect = el.getBoundingClientRect()
  const rowTop = box.scrollTop + rect.top - boxTop
  const gap = align === 'start' || rect.height >= box.clientHeight - 32 ? 16 : (box.clientHeight - rect.height) / 2
  const max = Math.max(0, box.scrollHeight - box.clientHeight)
  return Math.min(max, Math.max(0, rowTop - gap))
}

/** 目标元素：消息行或工具卡（先展开折叠的工具行，落点按展开后的高度算）。 */
export function targetElement(box: HTMLElement, target: JumpTarget): HTMLElement | null {
  if (target.toolUseId) {
    const el = box.querySelector<HTMLElement>(`[data-tool-use-id="${CSS.escape(target.toolUseId)}"]`)
    el?.querySelector<HTMLElement>('.tool-row[aria-expanded="false"]')?.click()
    return el
  }
  if (target.messageId) return box.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(target.messageId)}"]`)
  return null
}

/** 跳到一条消息 / 一张工具卡：短暂高亮目标行（CONV-29）。 */
export function markJumpTarget(el: HTMLElement): void {
  const row = el.closest<HTMLElement>('[data-message-id]')
  if (!row) return
  row.classList.add('msg-jump-hit')
  window.setTimeout(() => row.classList.remove('msg-jump-hit'), HIGHLIGHT_MS)
}

/**
 * 跳转的执行者：只订阅本视图的跳转请求并驱动滚动，自己渲染空内容，
 * 所以一次跳转不会牵动消息列表重新渲染。
 *
 * 目标已挂在 DOM 里时只滚动：一屏半以内滑过去；更远时第一帧就把目标放到落点前
 * 一小段再滑完（视口外的行本来就不参与布局）。只有目标不在窗口里才取目标附近的
 * 一段换窗口（先只挂载目标前后一屏多），换完重跑一次。
 */
export function JumpRunner({
  conversationKey,
  windowApi,
  box,
  scroll,
  version,
  onTarget,
}: {
  conversationKey: string
  windowApi: WindowApi | null
  box: HTMLElement | null
  scroll: ConversationScroll | null
  /** 窗口变了（条数 / 首条 / 末条）时重跑这次跳转。 */
  version: string
  /** 一次跳转开始时告知目标消息：目标是一轮的开头时，调用方把它记为当前轮（CONV-27）。 */
  onTarget: (messageId: string) => void
}): null {
  const request = useJumpRequest(conversationKey)
  // 这次请求换过窗口没有：只在找不到目标时换一次，换完还找不到就结束。
  const phase = useRef<{ token: number; replaced: boolean } | null>(null)

  useEffect(() => {
    if (!scroll) return
    return scroll.onJumpEnd((token) => {
      if (phase.current && phase.current.token === token) phase.current = null
      settleJump(token)
    })
  }, [scroll])

  useEffect(() => {
    if (!request) {
      phase.current = null
      return
    }
    if (!box || !scroll) return
    const id = request.target.messageId
    if (!phase.current || phase.current.token !== request.token) {
      phase.current = { token: request.token, replaced: false }
      if (id) onTarget(id)
    }
    const current = phase.current
    const el = targetElement(box, request.target)
    if (!el || !el.isConnected) {
      if (windowApi && !current.replaced) {
        current.replaced = true
        void (id ? windowApi.around(id) : windowApi.tail())
        return
      }
      settleJump(request.token)
      return
    }
    const goal = goalOf(box, el, request.align)
    const far = Math.abs(goal - box.scrollTop) > box.clientHeight * 1.5
    const initial = far ? goal + (request.align === 'start' ? 24 : 36) : undefined
    // 每帧按目标元素当前的位置算落点：远跳时视口外的行参与布局后位置会变。
    scroll.animateTo({
      token: request.token,
      getGoal: () => {
        const live = targetElement(box, request.target)
        const next = live && live.isConnected ? goalOf(box, live, request.align) : goal
        return next
      },
      maxMs: JUMP_MS + 80,
      ...(initial !== undefined ? { initial } : {}),
    })
    if (request.target.highlight === true) markJumpTarget(el)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, box, scroll, windowApi, version])
  return null
}
