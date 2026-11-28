// 贴底跟随与「回到底部」的缓动：打开会话贴底、内容变高继续贴底、缓动目标跟着新的底部走、
// 落定两帧后进入跟随。位置由 host 写。
import {
  atBottom,
  maxTop,
  springTop,
  type ScrollKind,
  type ScrollSample,
  type SpringRun,
} from './scrollState'

export interface FollowHost {
  box(): HTMLElement | null
  write(top: number): void
  writeBottom(): void
  sample(): ScrollSample
  setState(kind: ScrollKind): void
  schedule(): void
  /** 这个视图是否到线尾：贴底跟随只在线尾生效。 */
  atTail(): boolean
  /** 位置可能贴到底了：「回到底部」按钮是否显示据此重判一次（判断只在滚动控制器里）。 */
  updateButton(): void
}

export class ScrollFollow {
  private spring: SpringRun | null = null
  private settleFrames = 0
  private readonly host: FollowHost

  constructor(host: FollowHost) {
    this.host = host
  }

  /** 缓动还在跑（每帧都要继续）。 */
  get running(): boolean {
    return this.spring !== null
  }

  /** 打开 / 切换到另一个会话：同步贴底，之后随内容增高贴底。 */
  open(): void {
    this.stop()
    this.host.setState('settling')
    this.host.writeBottom()
    this.host.schedule()
    this.host.updateButton()
  }

  /** 回到底部：smooth 时自己缓动（原生 smooth 的中间帧无法记账）。 */
  follow(smooth: boolean): void {
    this.stop()
    const box = this.host.box()
    if (!box) return
    const to = maxTop(this.host.sample())
    if (smooth && Math.abs(to - box.scrollTop) > 1) {
      this.host.setState('settling')
      this.spring = { from: box.scrollTop, to, at: performance.now() }
      this.settleFrames = 0
      this.host.schedule()
      return
    }
    this.host.setState('settling')
    this.settleFrames = 0
    this.host.writeBottom()
    this.host.schedule()
    this.host.updateButton()
  }

  /** 退出跟随 / 换窗口：停掉缓动。 */
  stop(): void {
    this.spring = null
    this.settleFrames = 0
  }

  /** 跟随或落定途中内容变高：缓动在跑时目标跟着新的底部走，不同时写底（两处写入会把它拽回去）。 */
  contentGrew(): void {
    if (this.spring) this.spring.to = maxTop(this.host.sample())
    else this.host.writeBottom()
    this.settleFrames = 0
    this.host.schedule()
    this.host.updateButton()
  }

  /** 视口尺寸变化：跟随中直接贴到新的底部。 */
  boxResized(): void {
    this.host.writeBottom()
    this.settleFrames = 0
    this.host.schedule()
    this.host.updateButton()
  }

  /** 每帧推进缓动。 */
  frame(now: number): void {
    const spring = this.spring
    if (!spring) return
    const step = springTop(spring, now)
    this.host.write(step.top)
    if (step.done) {
      this.spring = null
      this.settleFrames = 0
      this.host.updateButton()
    }
  }

  /** 落定中：高度连续两帧不变、且贴在线尾底部时进入跟随。 */
  settle(heightChanged: boolean): void {
    if (heightChanged) this.settleFrames = 0
    else this.settleFrames += 1
    if (this.settleFrames >= 2 && this.host.atTail() && atBottom(this.host.sample())) {
      this.host.setState('following')
      this.host.updateButton()
    }
  }
}
