// 滚动控制器对外的接口：状态、生命周期、跟随、跳转动画、定位与订阅。
import type { ScrollSnapshot, ScrollState, ScrollWriteOptions } from './scrollState'

export interface ConversationScroll {
  readonly state: ScrollState
  /** `keepJump`：这个视图自己的跳转还没结算时保留它（只放弃别的视图的）。 */
  attach(box: HTMLElement, content: HTMLElement, key: string, keepJump?: boolean): void
  detachDom(): void
  destroy(): void
  /** 打开 / 切换到另一个会话：同步贴底，之后随内容增高贴底；keepJump 同上。 */
  open(key: string, keepJump?: boolean): void
  /** 挂载的这段是否到线尾：贴底跟随只在线尾生效，窗口中间不是线尾。 */
  setTail(tail: boolean): void
  /** 回到底部；smooth 时自己缓动（原生 smooth 的中间帧无法记账）。 */
  follow(opts?: { smooth?: boolean }): void
  /** 跳到目标：每帧从 getGoal 取落点，maxMs 后写精确落点并停止。 */
  animateTo(opts: ScrollWriteOptions): void
  cancelJump(): void
  /** 把某个元素带进视口（审批卡）；写入留在滚动模块里。 */
  reveal(el: HTMLElement): void
  /** 状态或「回到底部」按钮显示变化时通知。 */
  subscribe(listener: () => void): () => void
  /** 跳转结束（到达 / 被替换 / 被用户打断）：参数是这次跳转的 token。 */
  onJumpEnd(listener: (token: number) => void): () => void
  snapshot(): ScrollSnapshot
  showFollowButton(): boolean
}

export type { ScrollState, ScrollWriteOptions, ScrollSnapshot }
