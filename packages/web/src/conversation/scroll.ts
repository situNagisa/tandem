// 消息区滚动：唯一写 scrollTop 的地方。跟随输出 / 贴底由控制器写；阅读（detached）时不写，
// 交给浏览器的滚动锚定；跳转只做定长缓动，动画结束即停止写入。
import { ScrollAnchor } from './scrollAnchor'
import { bindScrollInput } from './scrollInput'
import { observeScroll } from './scrollObservers'
import type { ConversationScroll } from './scrollApi'
import {
  FOLLOW_MS,
  atBottom,
  classifyScroll,
  easeOut,
  maxTop,
  showFollowButton,
  type ScrollInputHost,
  type ScrollSample,
  type ScrollSnapshot,
  type ScrollState,
  type ScrollWriteOptions,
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
  private lastFrameAt = 0
  private settleFrames = 0
  private spring: { from: number; to: number; at: number } | null = null
  private jump: (ScrollWriteOptions & { from: number; at: number }) | null = null
  private anchor = new ScrollAnchor({ box: () => this.box, write: (top) => this.write(top) })
  private intent: 'up' | 'down' | null = null

  private unobserve: (() => void) | null = null
  private unbindInput: (() => void) | null = null

  /* ---------------------------------------------------------- 生命周期 */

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
    this.teardown()
    this.box = null
    this.content = null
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
    this.abandonJump()
    this.settleFrames = 0
    this.setState({ kind: 'settling' })
    this.applyAnchoring()
    this.writeBottom()
    this.schedule()
  }

  follow(opts?: { smooth?: boolean }): void {
    this.anchor.release()
    this.abandonJump()
    this.applyAnchoring()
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
    if (!this.box) return
    this.anchor.release()
    this.spring = null
    const from = opts.initial !== undefined ? opts.initial : this.box.scrollTop
    if (opts.initial !== undefined) this.write(from)
    this.setState({ kind: 'jumping' })
    this.applyAnchoring()
    this.jump = { ...opts, from: this.box.scrollTop, at: performance.now() }
    this.schedule()
  }

  cancelJump(): void {
    const jump = this.jump
    if (!jump) return
    this.jump = null
    this.setState({ kind: 'detached' })
    this.applyAnchoring()
    this.emitJumpEnd(jump.token)
  }

  reveal(el: HTMLElement): void {
    const box = this.box
    if (!box) return
    const b = box.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    const margin = 12
    if (r.top >= b.top + margin && r.bottom <= b.bottom - margin) return
    const delta = r.top < b.top + margin ? r.top - b.top - margin : r.bottom - b.bottom + margin
    box.scrollTo({ top: box.scrollTop + delta, behavior: 'smooth' })
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  onJumpEnd(listener: (token: number) => void): () => void {
    this.jumpEndListeners.add(listener)
    return () => {
      this.jumpEndListeners.delete(listener)
    }
  }

  snapshot(): ScrollSnapshot {
    const view = this.sample()
    return { ...view, atBottom: atBottom(view), writes: this.writes, lastWriteAt: this.lastWriteAt }
  }

  showFollowButton(): boolean {
    return this.box ? showFollowButton(this.sample()) : false
  }

  /* --------------------------------------------------------- 输入 */

  setIntent(intent: 'up' | 'down' | null): void {
    this.intent = intent
  }

  userTakeover(): void {
    if (this.jump) {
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
      this.anchor.release()
      this.anchor.capture()
      if (this.jump) {
        this.cancelJump()
      } else if (atBottom(sample) && this.intent === 'down') {
        this.setState({ kind: 'following' })
        this.applyAnchoring()
      } else {
        this.setState({ kind: 'detached' })
        this.applyAnchoring()
        this.anchor.refreshLater(() => this.state.kind === 'detached')
      }
    }
    this.updateButton()
  }

  /** 用户接管：退出跟随（跳转由 cancelJump 单独结算）。 */
  private leaveFollow(): void {
    if (!this.box) return
    if (this.state.kind !== 'following' && this.state.kind !== 'settling') return
    this.anchor.release()
    this.spring = null
    this.setState({ kind: 'detached' })
    this.applyAnchoring()
    this.anchor.refreshLater(() => this.state.kind === 'detached')
    this.updateButton()
  }

  /* --------------------------------------------------------- 观察器 */

  private onContentResize(): void {
    const box = this.box
    if (!box) return
    const height = box.scrollHeight
    if (height === this.lastHeight) return
    this.lastHeight = height
    if (this.state.kind === 'following' || this.state.kind === 'settling') {
      this.writeBottom()
      this.settleFrames = 0
      this.schedule()
    } else if (this.state.kind === 'detached') {
      this.anchor.refreshLater(() => this.state.kind === 'detached')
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

  /* --------------------------------------------------------- 写入 */

  private write(top: number): void {
    const box = this.box
    if (!box) return
    box.scrollTop = top
    this.mark = { top: box.scrollTop, height: box.scrollHeight }
    this.prev = this.sample()
    this.writes += 1
    this.lastWriteAt = performance.now()
  }

  private writeBottom(): void {
    const box = this.box
    if (!box) return
    this.write(box.scrollHeight)
  }

  private sample(): ScrollSample {
    const box = this.box
    if (!box) return { top: 0, height: 0, client: 0 }
    return { top: box.scrollTop, height: box.scrollHeight, client: box.clientHeight }
  }

  private applyAnchoring(): void {
    const box = this.box
    if (!box) return
    box.style.overflowAnchor = this.state.kind === 'detached' ? 'auto' : 'none'
  }

  private setState(next: ScrollState): void {
    if (this.state.kind === next.kind) return
    this.state = next
    for (const listener of [...this.listeners]) listener()
  }

  private emitJumpEnd(token: number): void {
    for (const listener of [...this.jumpEndListeners]) listener(token)
  }

  /** 会话切换 / 回到底部时放弃在途跳转：不再写，通知调用方这次跳转结束。 */
  private abandonJump(): void {
    const jump = this.jump
    if (!jump) return
    this.jump = null
    this.emitJumpEnd(jump.token)
  }

  private updateButton(): void {
    if (!this.box) return
    const shown = showFollowButton(this.sample())
    if (shown === this.buttonShown) return
    this.buttonShown = shown
    for (const listener of [...this.listeners]) listener()
  }

  /* --------------------------------------------------------- 帧循环 */

  private schedule(): void {
    if (this.raf) return
    this.lastFrameAt = performance.now()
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
    this.lastFrameAt = now
    const height = box.scrollHeight
    const heightChanged = height !== this.heightAtFrame
    this.heightAtFrame = height
    if (this.spring) {
      const t = (now - this.spring.at) / FOLLOW_MS
      const eased = easeOut(t)
      if (eased >= 1) {
        this.write(this.spring.to)
        this.spring = null
        this.settleFrames = 0
      } else {
        this.write(this.spring.from + (this.spring.to - this.spring.from) * eased)
      }
    }
    if (this.jump) {
      const jump = this.jump
      const goal = jump.getGoal()
      const eased = easeOut((now - jump.at) / jump.maxMs)
      if (eased >= 1) {
        this.jump = null
        this.write(goal)
        this.setState({ kind: 'detached' })
        this.applyAnchoring()
        this.emitJumpEnd(jump.token)
      } else {
        const raw = jump.from + (goal - jump.from) * eased
        this.write(goal >= jump.from ? Math.min(raw, goal) : Math.max(raw, goal))
      }
    } else if (this.state.kind === 'settling') {
      if (heightChanged) this.settleFrames = 0
      else this.settleFrames += 1
      if (this.settleFrames >= 2 && atBottom(this.sample())) this.setState({ kind: 'following' })
    }
    const anchoring = this.anchor.onFrame(heightChanged)
    if (this.jump || this.spring || this.state.kind === 'settling' || anchoring) this.schedule()
  }
}

export function createConversationScroll(): ConversationScroll {
  return new ScrollImpl()
}
