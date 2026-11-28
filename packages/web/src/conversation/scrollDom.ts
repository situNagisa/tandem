// 消息区的 DOM：滚动区与内容节点、滚动 / 内容高度 / 尺寸变化的观察、滚轮与触摸输入的绑定。
import { bindScrollInput } from './scrollInput'
import { observeScroll } from './scrollObservers'
import type { ScrollInputHost } from './scrollState'

export interface DomObservers {
  onScroll(): void
  contentChanged(): void
  boxResized(): void
}

export class ScrollDom {
  box: HTMLElement | null = null
  content: HTMLElement | null = null
  private unobserve: (() => void) | null = null
  private unbindInput: (() => void) | null = null

  /** 换节点：解绑旧节点、绑定新节点；返回节点是否换了。同一个节点重复挂载什么也不做。 */
  attach(box: HTMLElement, content: HTMLElement, observers: DomObservers, input: ScrollInputHost): boolean {
    if (this.box === box && this.content === content) return false
    this.release()
    this.box = box
    this.content = content
    this.unobserve = observeScroll(box, content, observers)
    this.unbindInput = bindScrollInput(box, input)
    return true
  }

  detach(): void {
    this.release()
    this.box = null
    this.content = null
  }

  /** 只解绑，节点留着（切换会话时重新挂载用）。 */
  release(): void {
    this.unobserve?.()
    this.unobserve = null
    this.unbindInput?.()
    this.unbindInput = null
  }
}
