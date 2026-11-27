// 跳转的运动：位置 = 此刻的落点 + 起跳距离 × (1 − 缓动进度)。
// 落点每次从目标元素此刻的位置算，所以上方内容变成真实高度时，目标到落点的距离
// 只按起跳距离单调缩小（CONV-30）。
import { easeOut } from './scrollState'

export interface JumpRun {
  token: number
  /** 这一刻目标该落在的位置（scrollTop）。 */
  getGoal: () => number
  /** 起跳位置减去起跳时的落点；正数表示起跳时视口在落点下面。 */
  distance: number
  /** 从起跳算起的最长时长；到点后停在落点。 */
  maxMs: number
}

export interface JumpPosition {
  top: number
}

/** 到点后落点还在变时最多再跟这么久，等视口外的行排版落定。 */
const SETTLE_MS = 300

export class JumpMotion {
  private readonly run: JumpRun
  private readonly at: number
  private lastTop = NaN

  constructor(run: JumpRun, at: number) {
    this.run = run
    this.at = at
  }

  get token(): number {
    return this.run.token
  }

  /** 这一刻要写的位置：起跳距离按剩余进度缩小，落点取目标此刻的位置。 */
  position(now: number): { top: number; easedDown: boolean } {
    const goal = this.run.getGoal()
    const eased = easeOut((now - this.at) / this.run.maxMs)
    return { top: goal + this.run.distance * (1 - eased), easedDown: eased >= 1 }
  }

  /**
   * 每帧一次：到点后落点还在变（视口外的行刚排版完）就继续跟到它稳下来，
   * 免得目标在停住之后被上方内容的真实高度推走。
   */
  tick(now: number): { top: number; done: boolean } {
    const step = this.position(now)
    const stable = Math.abs(step.top - this.lastTop) < 1
    this.lastTop = step.top
    const done = step.easedDown && (stable || now - this.at >= this.run.maxMs + SETTLE_MS)
    return { top: step.top, done }
  }
}
