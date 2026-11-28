// 跳转：目标是什么（贴在顶部还是居中）、谁在等这次跳转、落点怎么算、高亮怎么挂。
// 滚动由滚动控制器完成；这里只发布请求与算落点，不写 scrollTop。
import { useEffect, useRef, useState } from 'react'
import type { ConversationScroll } from './scrollApi'
import { JUMP_MS } from './scrollState'
import { JUMP_ROWS_ABOVE, JUMP_ROWS_ABOVE_START, JUMP_ROWS_BELOW } from './window'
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
/** 远跳前把落点视口里会露出的行标上这个属性：样式让它按真实内容渲染。 */
export const LANDING_ATTR = 'data-jump-render'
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
export function goalWanted(box: HTMLElement, el: HTMLElement, align: JumpAlign): number {
  const boxTop = box.getBoundingClientRect().top
  const rect = el.getBoundingClientRect()
  const rowTop = box.scrollTop + rect.top - boxTop
  const gap = align === 'start' || rect.height >= box.clientHeight - 32 ? 16 : (box.clientHeight - rect.height) / 2
  return Math.max(0, rowTop - gap)
}

/** 目标该落到的位置：按内容高度夹到能滚到的范围里。 */
export function goalOf(box: HTMLElement, el: HTMLElement, align: JumpAlign): number {
  const max = Math.max(0, box.scrollHeight - box.clientHeight)
  return Math.min(max, goalWanted(box, el, align))
}

/** 首次取目标附近一段时挂载的行数：贴顶只要目标上方那一小条，居中要盖住上半屏；下方够盖满视口。 */
export function landingRows(align: JumpAlign): { above: number; below: number } {
  return { above: align === 'start' ? JUMP_ROWS_ABOVE_START : JUMP_ROWS_ABOVE, below: JUMP_ROWS_BELOW }
}

/** 落点时目标顶端到对话区顶端的距离：贴顶留 16px；比视口还高的行也贴顶；其余居中。 */
export function landingOffset(box: HTMLElement, el: HTMLElement, align: JumpAlign): number {
  const height = el.getBoundingClientRect().height
  return align === 'start' || height >= box.clientHeight - 32 ? 16 : (box.clientHeight - height) / 2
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

/**
 * 远跳之前把落点视口里会露出的行按真实内容渲染：从目标行起向后盖满视口下沿、
 * 向前盖住视口上沿（贴顶时是目标上方露出的那一条，居中时是上半屏），两端各多留
 * 第一帧那一小段（margin）。每轮按当前排版算出要盖住的范围（只走到范围边界），
 * 把范围内还没标的一次全标上，然后量一次（这一轮唯一的强制排版）；标上后行变成
 * 真实高度、范围里又露出没标的行就再来一轮，没有新行可标就结束。
 * 返回按真实高度算的落点。
 */
export function renderLanding(box: HTMLElement, el: HTMLElement, align: JumpAlign, margin = 0): number {
  clearLanding(box)
  // 落点视口里露出的行都要按真实内容渲染：没有 data-message-id 的行（路由说明、通知、
  // 审批卡等）同样占位，所以按全部 .msg-row 取。
  const rows = [...box.querySelectorAll<HTMLElement>('.msg-row')]
  const targetRow = el.closest<HTMLElement>('.msg-row')
  const index = targetRow ? rows.indexOf(targetRow) : -1
  if (!targetRow || index < 0) return goalOf(box, el, align)
  let start = index
  let end = index
  for (;;) {
    const goal = goalOf(box, el, align)
    const base = box.scrollTop - box.getBoundingClientRect().top
    const bottom = goal + box.clientHeight + margin
    let from = start
    let to = end
    while (to + 1 < rows.length && rows[to]!.getBoundingClientRect().bottom + base < bottom) to += 1
    while (from > 0 && rows[from]!.getBoundingClientRect().top + base > goal - margin) from -= 1
    let added = false
    for (let i = from; i <= to; i += 1) {
      if (rows[i]!.hasAttribute(LANDING_ATTR)) continue
      rows[i]!.setAttribute(LANDING_ATTR, '')
      added = true
    }
    start = from
    end = to
    if (added) continue
    // 真实高度已知后，只丢「第一帧视口」到「最终落点视口」这一段都不沾的行（两端各留 margin，
    // 第一帧可能停在这一小段里）：多标一行就多一整行重排，而这一段里的行在两帧画面里都要。
    const keepTop = goal - margin
    const keepBottom = goal + box.clientHeight + margin
    let trimmed = false
    while (end > index && rows[end]!.getBoundingClientRect().top + base >= keepBottom) {
      rows[end]!.removeAttribute(LANDING_ATTR)
      end -= 1
      trimmed = true
    }
    const top = goalOf(box, el, align)
    while (start < index && rows[start]!.getBoundingClientRect().bottom + base <= top - margin) {
      rows[start]!.removeAttribute(LANDING_ATTR)
      start += 1
      trimmed = true
    }
    return trimmed ? goalOf(box, el, align) : goal
  }
}

/** 跳转结束（到达、被打断、被替换）后去掉落点渲染标记；contain-intrinsic-size 会记住真实高度。 */
export function clearLanding(box: HTMLElement | null): void {
  if (!box) return
  for (const row of box.querySelectorAll(`[${LANDING_ATTR}]`)) row.removeAttribute(LANDING_ATTR)
}

/** 跳到一条消息 / 一张工具卡：短暂高亮目标行（CONV-29）。 */
export function markJumpTarget(el: HTMLElement): void {
  const row = el.closest<HTMLElement>('[data-message-id]')
  if (!row) return
  row.classList.add('msg-jump-hit')
  window.setTimeout(() => row.classList.remove('msg-jump-hit'), HIGHLIGHT_MS)
}

/** 一次跳转的定位与起跳：目标不在窗口里先取段，落点被窗口线尾钳住先多取一页。 */
function locateAndJump(options: {
  box: HTMLElement
  scroll: ConversationScroll
  windowApi: WindowApi | null
  request: JumpRequest
  phase: { token: number; replaced: boolean; extended: number; direction: number }
  attempt: { current: () => void }
}): void {
  const { box, scroll, windowApi, request, phase, attempt } = options
  const current = phase
  const run = () => {
    const el = targetElement(box, request.target)
    if (!el || !el.isConnected) {
      if (windowApi && !current.replaced) {
        current.replaced = true
        void (request.target.messageId ? windowApi.around(request.target.messageId, landingRows(request.align)) : windowApi.tail())
        return
      }
      settleJump(request.token)
      return
    }
    const segment = request.align === 'start' ? 24 : 36
    // 目标行被 content-visibility 跳过时它的位置只是估计：先把落点会露出的行按真实内容
    // 渲染，落点才可信（视口高度、贴底钳制都按真实高度算）。
    const skipped = !!el.checkVisibility && !el.checkVisibility({ contentVisibilityAuto: true })
    const wanted = goalWanted(box, el, request.align)
    const max = Math.max(0, box.scrollHeight - box.clientHeight)
    // 刚换过窗口时这一段的行都还是估计高度：先把落点会露出的行渲染出来，下面的覆盖才按真实高度量。
    let goal =
      skipped || current.replaced || wanted > max + 0.5
        ? renderLanding(box, el, request.align, segment)
        : Math.min(max, wanted)
    // 落点下面已挂载的内容要盖满视口（按量到的真实高度，不按行数）：没盖满而后面还有
    // 内容，就再接一段再起跳；接不到（到线尾了）按当前窗口的末端走。
    const covered = goalWanted(box, el, request.align) <= Math.max(0, box.scrollHeight - box.clientHeight) + 0.5
    if (!covered && windowApi && current.extended < 3) {
      current.extended += 1
      void windowApi.extendLater().then((ok) => {
        if (!ok) attempt.current()
      })
      return
    }
    // 换过窗口的那一次没有「起跳位置」可言：一律从落点前一小段开始，方向按发起时的来向。
    const far = current.replaced || Math.abs(goal - box.scrollTop) > box.clientHeight * 1.5
    let initial: number | undefined
    if (far) {
      // 第一帧停在来向那一侧的一小段之前，之后滑到位：去更晚的轮从下往上，去更早的轮从上往下。
      goal = renderLanding(box, el, request.align, segment)
      initial = goal - (current.direction < 0 ? -1 : 1) * segment
    }
    const landingId = request.target.messageId
    scroll.animateTo({
      token: request.token,
      getGoal: () => {
        const live = targetElement(box, request.target)
        const next = live && live.isConnected ? goalOf(box, live, request.align) : goal
        return next
      },
      maxMs: JUMP_MS + 80,
      ...(initial !== undefined ? { initial } : {}),
      ...(landingId ? { landing: { id: landingId, offset: landingOffset(box, el, request.align) } } : {}),
    })
    if (request.target.highlight === true) markJumpTarget(el)
  }
  attempt.current = run
  run()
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
  directionOf,
}: {
  conversationKey: string
  windowApi: WindowApi | null
  box: HTMLElement | null
  scroll: ConversationScroll | null
  /** 窗口变了（条数 / 首条 / 末条）时重跑这次跳转。 */
  version: string
  /** 一次跳转开始时告知目标消息：目标是一轮的开头时，调用方把它记为当前轮（CONV-27）。 */
  onTarget: (messageId: string) => void
  /** 这次跳转在线上往哪个方向走：正数去更晚的轮（向下），负数去更早的轮。发起跳转时定一次。 */
  directionOf: (messageId: string) => number
}): null {
  const request = useJumpRequest(conversationKey)
  // 这次请求换过窗口没有：只在找不到目标时换一次，换完还找不到就结束。
  // direction 在发起跳转（还没换窗口）时定下来，换窗口后 scrollTop 与旧内容没有可比性。
  const phase = useRef<{ token: number; replaced: boolean; extended: number; direction: number } | null>(null)
  // 多取一页没取到时重跑一次（这时按当前窗口的线尾钳住走）。
  const attempt = useRef<() => void>(() => {})

  useEffect(() => {
    if (!scroll) return
    return scroll.onJumpEnd((token) => {
      if (phase.current && phase.current.token === token) phase.current = null
      clearLanding(box)
      settleJump(token)
    })
  }, [scroll, box])

  useEffect(() => {
    if (!request) {
      phase.current = null
      return
    }
    if (!box || !scroll) return
    if (!phase.current || phase.current.token !== request.token) {
      const id = request.target.messageId
      phase.current = { token: request.token, replaced: false, extended: 0, direction: id ? directionOf(id) : 1 }
      if (id) onTarget(id)
    }
    locateAndJump({ box, scroll, windowApi, request, phase: phase.current, attempt })
  }, [request, box, scroll, windowApi, version])
  return null
}
