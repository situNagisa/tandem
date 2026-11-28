// 滚动控制器的核心：状态、写入（唯一写 scrollTop 的地方）、订阅与帧调度。
import { ScrollDom } from './scrollDom'
import type { ConversationScroll } from './scrollApi'
import {
  atBottom,
  showFollowButton,
  type ScrollSample,
  type ScrollSnapshot,
  type ScrollState,
  type WriteMark,
} from './scrollState'

export class ScrollCore {
  state: ScrollState = { kind: 'idle' }

  protected dom = new ScrollDom()
  protected listeners = new Set<() => void>()
  protected jumpEndListeners = new Set<(token: number) => void>()

  protected prev: ScrollSample = { top: 0, height: 0, client: 0 }
  protected mark: WriteMark = { top: 0, height: 0 }
  protected lastHeight = -1
  protected heightAtFrame = -1
  protected boxSize = ''
  protected buttonShown: boolean | null = null

  protected writes = 0
  protected lastWriteAt = 0
  protected raf = 0

  protected get box(): HTMLElement | null {
    return this.dom.box
  }

  /** 写入并记账：被浏览器夹紧后也记真实值，用来区分程序写入与用户滚动。 */
  protected write(top: number): void {
    const box = this.box
    if (!box) return
    box.scrollTop = top
    this.mark = { top: box.scrollTop, height: box.scrollHeight }
    this.prev = this.sample()
    this.writes += 1
    this.lastWriteAt = performance.now()
  }

  /** 跳转途中的写入：不读 scrollHeight / scrollTop（读会让整段内容重新布局）。 */
  protected writeJump(top: number): void {
    const box = this.box
    if (!box) return
    box.scrollTop = top
    this.mark = { top, height: this.mark.height }
    this.prev = { top, height: this.prev.height, client: this.prev.client }
    this.writes += 1
    this.lastWriteAt = performance.now()
  }

  protected writeBottom(): void {
    const box = this.box
    if (box) this.write(box.scrollHeight)
  }

  protected sample(): ScrollSample {
    const box = this.box
    return box
      ? { top: box.scrollTop, height: box.scrollHeight, client: box.clientHeight }
      : { top: 0, height: 0, client: 0 }
  }

  protected setState(next: ScrollState): void {
    if (this.state.kind === next.kind) return
    this.state = next
    this.notify()
  }

  protected notify(): void {
    for (const listener of [...this.listeners]) listener()
  }

  protected emitJumpEnd(token: number): void {
    for (const listener of [...this.jumpEndListeners]) listener(token)
  }

  protected schedule(): void {
    if (this.raf) return
    this.raf = requestAnimationFrame(this.tick)
  }

  protected stopFrames(): void {
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
  }

  /** 每帧一次；子类在 tick 里分发到跟随与跳转。 */
  protected tick(_now: number): void {}

  snapshot(): ScrollSnapshot {
    const view = this.sample()
    return { ...view, atBottom: atBottom(view), writes: this.writes, lastWriteAt: this.lastWriteAt }
  }

  /** 「回到底部」该不该显示：读上一次判断并通知过的值，订阅者与它读到的始终一致。 */
  showFollowButton(): boolean {
    return this.buttonShown === true
  }

  /** 按此刻的位置重新判断；值变了才通知。 */
  protected refreshFollowButton(): void {
    if (!this.box) return
    const shown = showFollowButton(this.sample())
    if (shown === this.buttonShown) return
    this.buttonShown = shown
    this.notify()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  onJumpEnd(listener: (token: number) => void): () => void {
    this.jumpEndListeners.add(listener)
    return () => void this.jumpEndListeners.delete(listener)
  }
}

export type ScrollCoreApi = Pick<ConversationScroll, 'snapshot' | 'showFollowButton' | 'subscribe' | 'onJumpEnd'>
