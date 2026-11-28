// 消息区滚动的行为：打开 / 跟随 / 跳转 / 事件分发。写入与状态在 scrollCore，
// 贴底跟随在 scrollFollow，跳转在 scrollJump，阅读按视口首行保持位置在 scrollAnchor。
import { ScrollAnchor, pinLanding } from './scrollAnchor'
import { ScrollCore } from './scrollCore'
import { ScrollFollow, type FollowHost } from './scrollFollow'
import { revealElement } from './scrollInput'
import { ScrollJump, type JumpHost, type Landing } from './scrollJump'
import type { ConversationScroll } from './scrollApi'
import {
  atBottom,
  classifyScroll,
  type ScrollInputHost,
  type ScrollKind,
  type ScrollWriteOptions,
} from './scrollState'

class ScrollImpl extends ScrollCore implements ConversationScroll, ScrollInputHost {
  private key: string | null = null
  private anchor = new ScrollAnchor({ box: () => this.box, write: (top) => this.write(top) })
  private jump: ScrollJump
  private followRun: ScrollFollow
  /** 打开会话总是线尾一页，所以先按线尾处理；视图随后按窗口两端标记校正。 */
  private tail = true
  private intent: 'up' | 'down' | null = null

  constructor() {
    super()
    const followHost: FollowHost = {
      box: () => this.box,
      write: (top) => this.write(top),
      writeBottom: () => this.writeBottom(),
      sample: () => this.sample(),
      setState: (kind) => this.setState({ kind }),
      schedule: () => this.schedule(),
      atTail: () => this.tail,
      updateButton: () => this.updateButton(),
    }
    this.followRun = new ScrollFollow(followHost)
    const jumpHost: JumpHost = {
      box: () => this.box,
      jumpWrite: (top) => this.writeJump(top),
      jumpEnded: (token, landing, pin) => this.jumpEnded(token, landing, pin),
      schedule: () => this.schedule(),
    }
    this.jump = new ScrollJump(jumpHost)
  }

  attach(box: HTMLElement, content: HTMLElement, key: string, keepJump = false): void {
    const changed = this.dom.attach(
      box,
      content,
      { onScroll: this.onScroll, contentChanged: () => this.onContentResize(), boxResized: () => this.onBoxResize() },
      this,
    )
    if (!changed) {
      if (this.key !== key) this.open(key, keepJump)
      return
    }
    this.stopFrames()
    this.anchor.clear()
    this.followRun.stop()
    this.prev = this.sample()
    this.mark = { top: this.prev.top, height: this.prev.height }
    this.lastHeight = -1
    this.boxSize = `${box.clientWidth}x${box.clientHeight}`
    if (this.key !== key) this.open(key, keepJump)
    else if (this.state.kind === 'following' || this.state.kind === 'settling') {
      this.writeBottom()
      this.schedule()
    }
    this.updateButton()
  }

  detachDom(): void {
    this.dom.detach()
    this.stopFrames()
    this.anchor.clear()
    this.followRun.stop()
  }

  destroy(): void {
    this.detachDom()
    this.listeners.clear()
    this.jumpEndListeners.clear()
    this.state = { kind: 'idle' }
  }

  /**
   * 打开 / 切换到另一个会话：贴底并进入落定。
   * `keepJump` 为真时保留这个视图自己的在途跳转（打开会话后立刻跳到某一轮），只放弃别的视图的。
   */
  open(key: string, keepJump = false): void {
    this.key = key
    this.lastHeight = -1
    this.heightAtFrame = -1
    this.anchor.clear()
    this.followRun.stop()
    if (!keepJump) this.jump.abandon()
    this.followRun.open()
    this.updateButton()
  }

  setTail(tail: boolean): void {
    this.tail = tail
  }

  follow(opts?: { smooth?: boolean }): void {
    this.anchor.release()
    this.jump.abandon()
    this.followRun.follow(opts?.smooth === true)
  }

  animateTo(opts: ScrollWriteOptions): void {
    if (!this.box) return
    this.anchor.release()
    this.followRun.stop()
    this.jump.start(opts)
    this.setState({ kind: 'jumping' })
    this.schedule()
  }

  cancelJump(): void {
    this.jump.cancel()
  }

  reveal(el: HTMLElement): void {
    if (this.box) revealElement(this.box, el)
  }

  setIntent(intent: 'up' | 'down' | null): void {
    this.intent = intent
  }

  userTakeover(): void {
    if (this.jump.active) {
      this.cancelJump()
      return
    }
    if (this.intent === 'up') this.leaveFollow()
  }

  private onScroll = (): void => {
    const box = this.box
    if (!box) return
    const sample = this.sample()
    const cause = classifyScroll(this.prev, sample, this.mark)
    this.prev = sample
    if (cause === 'user') {
      // 跳转或回到底部的缓动途中，位置变化来自布局与钳制（刚换窗口、行排版、内容变高）；
      // 用户输入由 userTakeover 结束，这里不把它当成用户接管。
      if (this.jump.active || this.followRun.running) return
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
    this.followRun.stop()
    this.setState({ kind: 'detached' })
    this.anchor.refreshLater(() => this.state.kind === 'detached')
    this.updateButton()
  }

  private onContentResize(): void {
    const box = this.box
    if (!box) return
    const height = box.scrollHeight
    if (this.jump.active) {
      // 跳转途中按运动重写一次：目标到落点的距离保持起跳距离 × 剩余进度，
      // 上方内容变成真实高度也不把它推开；写在绘制前，这一帧画出来的就是稳定的画面。
      this.lastHeight = height
      this.jump.rewrite()
      return
    }
    if (height === this.lastHeight) return
    this.lastHeight = height
    if (this.state.kind === 'following' || this.state.kind === 'settling') {
      this.followRun.contentGrew()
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
      this.followRun.boxResized()
    }
  }

  /** 一次跳转结束：状态归阅读，落定时把目标行钉在落点上，然后通知订阅者。 */
  private jumpEnded(token: number, landing: Landing | null, pin: boolean): void {
    this.setState({ kind: 'detached' })
    if (pin) pinLanding(this.anchor, landing)
    for (const listener of [...this.jumpEndListeners]) listener(token)
  }

  private updateButton(): void {
    if (!this.box) return
    const shown = this.showFollowButton()
    if (shown === this.buttonShown) return
    this.buttonShown = shown
    this.notify()
  }

  protected override tick = (now: number): void => {
    this.raf = 0
    const box = this.box
    if (!box) return
    // 跳转途中不读内容高度：每一次读都会让浏览器把整段已展开的内容重新布局一遍。
    const measure = !this.jump.active
    const height = measure ? box.scrollHeight : this.heightAtFrame
    const heightChanged = measure && height !== this.heightAtFrame
    if (measure) this.heightAtFrame = height
    this.followRun.frame(now)
    if (this.jump.active) this.jump.frame(now)
    else if (this.state.kind === 'settling') this.followRun.settle(heightChanged)
    const anchoring = this.anchor.onFrame(heightChanged)
    if (this.jump.active || this.followRun.running || this.state.kind === 'settling' || anchoring) {
      this.schedule()
    }
  }
}

export function createConversationScroll(): ConversationScroll {
  return new ScrollImpl()
}
