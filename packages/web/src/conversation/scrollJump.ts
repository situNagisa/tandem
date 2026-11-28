// 跳转的启动、每帧推进、中途按落点重写、结束与打断。位置由 host 写（唯一写 scrollTop 的地方在滚动控制器）。
import { JumpMotion } from './jumpMotion'
import type { ScrollWriteOptions } from './scrollState'

export interface Landing {
  id: string
  offset: number
}

export interface JumpHost {
  box(): HTMLElement | null
  /** 跳转途中的写入：不读 scrollHeight / scrollTop（读会让整段内容重新布局）。 */
  jumpWrite(top: number): void
  /** 一次跳转结束（到达、被打断、被替换）：landing 是落定时要钉住的行；pin 为假时不重记首行。 */
  jumpEnded(token: number, landing: Landing | null, pin: boolean): void
  schedule(): void
}

export class ScrollJump {
  private motion: JumpMotion | null = null
  private landing: Landing | null = null
  private readonly host: JumpHost

  constructor(host: JumpHost) {
    this.host = host
  }

  get active(): boolean {
    return this.motion !== null
  }

  /** 起跳：第一帧直接写到 initial（给了的话），之后每帧按「落点 + 起跳距离 × 剩余进度」推进。 */
  start(opts: ScrollWriteOptions): void {
    const box = this.host.box()
    if (!box) return
    const goal = opts.getGoal()
    const from = opts.initial !== undefined ? opts.initial : box.scrollTop
    // 起跳距离以第一帧要写的位置算：内容还没渲染的那些行不影响随后每帧的量。
    this.motion = new JumpMotion(
      { token: opts.token, getGoal: opts.getGoal, distance: from - goal, maxMs: opts.maxMs },
      performance.now(),
    )
    this.landing = opts.landing ?? null
    if (opts.initial !== undefined) this.host.jumpWrite(from)
    this.host.schedule()
  }

  /** 每帧一次：写这一帧的位置；到点后把落点钉住并结束。 */
  frame(now: number): void {
    const motion = this.motion
    if (!motion) return
    const step = motion.tick(now)
    this.host.jumpWrite(step.top)
    if (!step.done) return
    this.motion = null
    const landing = this.landing
    this.landing = null
    this.host.jumpEnded(motion.token, landing, true)
  }

  /** 内容高度变化：按同一个式子重写一次，写在绘制前这一帧画出来的就是稳定的画面。 */
  rewrite(): void {
    const motion = this.motion
    if (!motion) return
    this.host.jumpWrite(motion.position(performance.now()).top)
  }

  /** 用户接管：结束在途跳转，当前位置归用户。 */
  cancel(): void {
    const motion = this.motion
    if (!motion) return
    this.motion = null
    this.landing = null
    this.host.jumpEnded(motion.token, null, true)
  }

  /** 换窗口 / 回到底部：放弃在途跳转并通知订阅者。 */
  abandon(): void {
    const motion = this.motion
    if (!motion) return
    this.motion = null
    this.landing = null
    this.host.jumpEnded(motion.token, null, false)
  }
}
