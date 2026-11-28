// 消息区滚动的纯函数：滚动来源分类、贴底判定、缓动曲线。不碰 DOM，不写位置。

export interface ScrollSample {
  top: number
  height: number
  client: number
}

/** 控制器最后一次写入后的真实位置（被浏览器夹紧后也记真实值）。 */
export interface WriteMark {
  top: number
  height: number
}

export type ScrollCause = 'programmatic' | 'clamp' | 'user'
export type ScrollKind = 'idle' | 'following' | 'settling' | 'detached' | 'jumping'
export interface ScrollState {
  kind: ScrollKind
}

/** 贴底判定的严格阈值：距底部 ≤2px 才算贴底。 */
export const BOTTOM_EPSILON = 2
/** 80px 只用于「回到底部」按钮的显示，不参与跟随判定。 */
export const BUTTON_SHOW_DISTANCE = 80
/** 回到底部的缓动时长。 */
export const FOLLOW_MS = 220
/** 跳转的默认缓动时长。 */
export const JUMP_MS = 220

export function maxTop(view: { height: number; client: number }): number {
  return Math.max(0, view.height - view.client)
}

export function bottomDistance(view: ScrollSample): number {
  return view.height - view.top - view.client
}

export function atBottom(view: ScrollSample): boolean {
  return bottomDistance(view) <= BOTTOM_EPSILON
}

export function showFollowButton(view: ScrollSample): boolean {
  return bottomDistance(view) > BUTTON_SHOW_DISTANCE
}

/** 这次 scroll 事件是谁引起的：与最后一次写入一致算程序写入；内容收缩被夹算 clamp。 */
export function classifyScroll(prev: ScrollSample, next: ScrollSample, mark: WriteMark): ScrollCause {
  const max = maxTop(next)
  if (next.height < prev.height) {
    if (next.top === max) return 'clamp'
    if (next.top === 0 && mark.top === Math.max(0, mark.height - prev.client)) return 'clamp'
  }
  if (mark.top > max && next.top === max) return 'programmatic'
  if (Math.abs(next.top - mark.top) <= 1) return 'programmatic'
  return 'user'
}

/** 缓动曲线：单调、无过冲，t ∈ [0,1]。 */
export function easeOut(t: number): number {
  const clamped = t <= 0 ? 0 : t >= 1 ? 1 : t
  return 1 - (1 - clamped) ** 3
}

export interface ScrollSnapshot extends ScrollSample {
  atBottom: boolean
  /** 累计写 scrollTop 的次数（回归据此断言跳转结束后的写入次数不变）。 */
  writes: number
  lastWriteAt: number
}

export interface ScrollWriteOptions {
  token: number
  /** 每帧取一次落点：按目标元素当前的位置算，元素动了落点跟着动。 */
  getGoal: () => number
  /** 从开始动画算起的最长时长；到点写精确落点并停止。 */
  maxMs: number
  /** 换窗口之后的第一帧就写到这里（目标出现在落点前一小段），再滑到落点。 */
  initial?: number
  /** 落定后钉住的那一行与它应有的位置：落点按内容变化重算后，目标行仍在落点上。 */
  landing?: { id: string; offset: number }
}

/** 控制器交给输入处理的最小接口：方向意图与「用户接管」。 */
export interface ScrollInputHost {
  setIntent(intent: 'up' | 'down' | null): void
  /** 用户真的滚动 / 触摸 / 按键：跳转立即结束，否则退出跟随。 */
  userTakeover(): void
}

export const KEY_UP = new Set(['PageUp', 'ArrowUp', 'Home'])
export const KEY_DOWN = new Set(['PageDown', 'ArrowDown', 'End', ' '])

/** 回到底部的缓动一帧：单调收敛到目标，t 到 1 时落在目标上。 */
export interface SpringRun {
  from: number
  to: number
  at: number
}

export function springTop(run: SpringRun, now: number): { top: number; done: boolean } {
  const eased = easeOut((now - run.at) / FOLLOW_MS)
  return { top: run.from + (run.to - run.from) * eased, done: eased >= 1 }
}
