// 跳转：目标是什么（贴在顶部还是居中）、谁在等这次跳转、落点怎么算、高亮怎么挂。
// 滚动由滚动控制器完成；这里只发布请求与算落点，不写 scrollTop。
import { useEffect, useState } from 'react'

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
