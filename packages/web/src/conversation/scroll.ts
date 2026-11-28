// 消息区滚动：唯一写 scrollTop 的地方。跟随 / 贴底由控制器写，阅读按视口首行保持位置，
// 跳转只做定长缓动。
import { isJumpPending } from './jump'
import { JumpMotion } from './jumpMotion'
import { ScrollAnchor, pinLanding } from './scrollAnchor'
import { bindScrollInput, revealElement } from './scrollInput'
import { observeScroll } from './scrollObservers'
import type { ConversationScroll } from './scrollApi'
import {
  atBottom,
  classifyScroll,
  maxTop,
  showFollowButton,
  springTop,
  type ScrollInputHost,
  type ScrollSample,
  type ScrollSnapshot,
  type ScrollState,
  type ScrollWriteOptions,
  type SpringRun,
  type WriteMark,
} from './scrollState'

class ScrollImpl implements ConversationScroll, ScrollInputHost {
  state: ScrollState = { kind: 'idle' }

  private box: HTMLElement | null = null
  private content: HTMLElement | null = null
  private key: string | null = null
  private listeners = new Set<() => void>()
  private jumpEndListeners = new Set<(token: number) => void>()

  private prev: ScrollSample = { top: 0, height: 0, client: 0 }
  private mark: WriteMark = { top: 0, height: 0 }
  private lastHeight = -1
  private heightAtFrame = -1
  private boxSize = ''
  private buttonShown = false

  private writes = 0
  private lastWriteAt = 0

  private raf = 0
  private settleFrames = 0
  private spring: SpringRun | null = null
  private motion: JumpMotion | null = null
  private landing: { id: string; offset: number } | null = null
  private anchor = new ScrollAnchor({ box: () => this.box, write: (top) => this.write(top) })
  /** 打开会话总是线尾一页，所以先按线尾处理；视图随后按窗口两端标记校正。 */
  private tail = true
  private intent: 'up' | 'down' | null = null

  private unobserve: (() => void) | null = null
  private unbindInput: (() => void) | null = null

  attach(box: HTMLElement, content: HTMLElement, key: string): void {
    if (this.box === box && this.content === content) {
      if (this.key !== key) this.open(key)
      return
    }
    this.teardown()
    this.box = box
    this.content = content
    this.prev = this.sample()
    this.mark = { top: this.prev.top, height: this.prev.height }
    this.lastHeight = -1
    this.boxSize = `${box.clientWidth}x${box.clientHeight}`
    this.anchor.clear()
    this.spring = null
    this.bind()
    if (this.key !== key) this.open(key)
    else if (this.state.kind === 'following' || this.state.kind === 'settling') {
      this.writeBottom()
      this.schedule()
    }
  }

  detachDom(): void {
    this.teardown()
    this.box = null
    this.content = null
  }

  destroy(): void {
    this.detachDom()
    this.listeners.clear()
    this.jumpEndListeners.clear()
    this.state = { kind: 'idle' }
  }

  open(key: string): void {
    this.key = key
    this.lastHeight = -1
    this.heightAtFrame = -1
    this.anchor.clear()
    this.spring = null
    // 这个视图自己的跳转还没结算（打开另一个会话后立刻跳到某一轮）时保留它，只放弃别的视图的。
    if (!isJumpPending(key)) this.abandonJump()
    this.settleFrames = 0
    this.setState({ kind: 'settling' })
    this.writeBottom()
    this.schedule()
  }

  setTail(tail: boolean): void {
    this.tail = tail
  }

  follow(opts?: { smooth?: boolean }): void {
    this.anchor.release()
    this.abandonJump()
    if (!this.box) return
    const to = maxTop(this.sample())
    if (opts?.smooth === true && Math.abs(to - this.box.scrollTop) > 1) {
      this.setState({ kind: 'settling' })
      this.spring = { from: this.box.scrollTop, to, at: performance.now() }
      this.settleFrames = 0
      this.schedule()
      return
    }
    this.setState({ kind: 'settling' })
    this.settleFrames = 0
    this.writeBottom()
    this.schedule()
  }

  animateTo(opts: ScrollWriteOptions): void {
    const box = this.box
    if (!box) return
    this.anchor.release()
    this.spring = null
    const goal = opts.getGoal()
    const from = opts.initial !== undefined ? opts.initial : box.scrollTop
    // 起跳距离以第一帧要写的位置算：内容还没渲染的那些行不影响随后每帧的量。
    this.motion = new JumpMotion(
      { token: opts.token, getGoal: opts.getGoal, distance: from - goal, maxMs: opts.maxMs },
      performance.now(),
    )
    this.landing = opts.landing ?? null
    if (opts.initial !== undefined) this.writeJump(from)
    this.setState({ kind: 'jumping' })
    this.schedule()
  }

  cancelJump(): void {
    const motion = this.motion
    if (!motion) return
    this.motion = null
    this.landing = null
    this.setState({ kind: 'detached' })
    this.anchor.capture()
    this.emitJumpEnd(motion.token)
  }

  reveal(el: HTMLElement): void {
    if (this.box) revealElement(this.box, el)
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  onJumpEnd(listener: (token: number) => void): () => void {
    this.jumpEndListeners.add(listener)
    return () => void this.jumpEndListeners.delete(listener)
  }

  snapshot(): ScrollSnapshot {
    const view = this.sample()
    return { ...view, atBottom: atBottom(view), writes: this.writes, lastWriteAt: this.lastWriteAt }
  }

  showFollowButton(): boolean {
    return this.box ? showFollowButton(this.sample()) : false
  }

  setIntent(intent: 'up' | 'down' | null): void {
    this.intent = intent
  }
  userTakeover(): void {
    if (this.motion) {
      this.cancelJump()
      return
    }
    if (this.intent === 'up') this.leaveFollow()
  }

  private bind(): void {
    const box = this.box
    const content = this.content
    if (!box || !content) return
    this.unobserve = observeScroll(box, content, {
      onScroll: this.onScroll,
      contentChanged: () => this.onContentResize(),
      boxResized: () => this.onBoxResize(),
    })
    this.unbindInput = bindScrollInput(box, this)
  }

  private teardown(): void {
    this.unobserve?.()
    this.unobserve = null
    this.unbindInput?.()
    this.unbindInput = null
    this.stopFrames()
    this.anchor.clear()
    this.spring = null
  }

  private onScroll = (): void => {
    const box = this.box
    if (!box) return
    const sample = this.sample()
    const cause = classifyScroll(this.prev, sample, this.mark)
    this.prev = sample
    if (cause === 'user') {
      // 跳转途中的位置变化来自布局与钳制（刚换窗口、落点那几行排版），用户输入
      // 由 userTakeover 结束跳转；这里继续按落点写，不把它当成用户接管。
      if (this.motion) return
      this.anchor.release()
      this.anchor.capture()
      if (this.tail && atBottom(sample) && this.intent === 'down') {
        this.setState({ kind: 'following' })
      } else {
        this.setState({ kind: 'detached' })
        this.anchor.refreshLater(() => this.state.kind === 'detached')
      }
    }
    this.updateButton()
  }

  /** 用户接管：退出跟随（跳转由 cancelJump 单独结算）。 */
  private leaveFollow(): void {
    const box = this.box
    if (!box || (this.state.kind !== 'following' && this.state.kind !== 'settling')) return
    this.anchor.release()
    this.spring = null
    this.setState({ kind: 'detached' })
    this.anchor.refreshLater(() => this.state.kind === 'detached')
    this.updateButton()
  }

  private onContentResize(): void {
    const box = this.box
    if (!box) return
    const height = box.scrollHeight
    // 跳转途中按运动重写一次：目标到落点的距离保持 d0 × (1 − eased)，上方内容
    // 变成真实高度也不把它推开；写在绘制前，这一帧画出来的就是稳定的画面。
    if (this.motion) {
      this.lastHeight = height
      this.writeJump(this.motion.position(performance.now()).top)
      return
    }
    if (height === this.lastHeight) return
    this.lastHeight = height
    if (this.state.kind === 'following' || this.state.kind === 'settling') {
      // 缓动在跑时目标跟着新的底部走，不同时写底（两处写入会把它拽回去）。
      if (this.spring) this.spring.to = maxTop(this.sample())
      else this.writeBottom()
      this.settleFrames = 0
      this.schedule()
    } else if (this.state.kind === 'detached') {
      // 阅读时由这里的首行对齐保持位置：上方内容变成真实高度、接续插入、远端收回都在绘制前补回。
      if (this.anchor.hasAnchor()) this.anchor.compensateNow()
      else this.anchor.capture()
    }
  }

  private onBoxResize(): void {
    const box = this.box
    if (!box) return
    const size = `${box.clientWidth}x${box.clientHeight}`
    if (size === this.boxSize) return
    this.boxSize = size
    if (this.state.kind === 'detached') {
      this.anchor.begin()
      this.schedule()
    } else if (this.state.kind === 'following' || this.state.kind === 'settling') {
      this.writeBottom()
      this.settleFrames = 0
      this.schedule()
    }
  }

  private write(top: number): void {
    const box = this.box
    if (!box) return
    box.scrollTop = top
    this.mark = { top: box.scrollTop, height: box.scrollHeight }
    this.prev = this.sample()
    this.writes += 1
    this.lastWriteAt = performance.now()
  }

  /** 跳转途中的写入：不读 scrollHeight / scrollTop（读会让整段内容重新布局）。 */
  private writeJump(top: number): void {
    const box = this.box
    if (!box) return
    box.scrollTop = top
    this.mark = { top, height: this.mark.height }
    this.prev = { top, height: this.prev.height, client: this.prev.client }
    this.writes += 1
    this.lastWriteAt = performance.now()
  }

  private writeBottom(): void {
    const box = this.box
    if (box) this.write(box.scrollHeight)
  }

  private sample(): ScrollSample {
    const box = this.box
    return box ? { top: box.scrollTop, height: box.scrollHeight, client: box.clientHeight } : { top: 0, height: 0, client: 0 }
  }

  private setState(next: ScrollState): void {
    if (this.state.kind === next.kind) return
    this.state = next
    this.notify()
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener()
  }

  private emitJumpEnd(token: number): void {
    for (const listener of [...this.jumpEndListeners]) listener(token)
  }

  /** 会话切换 / 回到底部时放弃在途跳转并通知调用方。 */
  private abandonJump(): void {
    const motion = this.motion
    if (!motion) return
    this.motion = null
    this.landing = null
    this.emitJumpEnd(motion.token)
  }

  private updateButton(): void {
    if (!this.box) return
    const shown = showFollowButton(this.sample())
    if (shown === this.buttonShown) return
    this.buttonShown = shown
    this.notify()
  }

  private schedule(): void {
    if (this.raf) return
    this.raf = requestAnimationFrame(this.tick)
  }

  private stopFrames(): void {
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
  }

  private tick = (now: number): void => {
    this.raf = 0
    const box = this.box
    if (!box) return
    // 跳转途中不读内容高度：每一次读都会让浏览器把整段已展开的内容重新布局一遍。
    const measure = this.motion === null
    const height = measure ? box.scrollHeight : this.heightAtFrame
    const heightChanged = measure && height !== this.heightAtFrame
    if (measure) this.heightAtFrame = height
    if (this.spring) {
      const step = springTop(this.spring, now)
      this.write(step.top)
      if (step.done) {
        this.spring = null
        this.settleFrames = 0
      }
    }
    if (this.motion) {
      const step = this.motion.tick(now)
      this.writeJump(step.top)
      if (step.done) {
        const token = this.motion.token
        this.motion = null
        this.setState({ kind: 'detached' })
        pinLanding(this.anchor, this.landing)
        this.landing = null
        this.emitJumpEnd(token)
      }
    } else if (this.state.kind === 'settling') {
      if (heightChanged) this.settleFrames = 0
      else this.settleFrames += 1
      if (this.settleFrames >= 2 && this.tail && atBottom(this.sample())) this.setState({ kind: 'following' })
    }
    const anchoring = this.anchor.onFrame(heightChanged)
    if (this.motion || this.spring || this.state.kind === 'settling' || anchoring) this.schedule()
  }
}

export function createConversationScroll(): ConversationScroll {
  return new ScrollImpl()
}
