// 回到底部：窗口不在线尾时先换成线尾一页，再停到最后一条并进入贴底跟随（CONV-33）；
// 已经在线尾就是平滑回到底部。
import { useTurnNav } from './progress'
import type { ConversationScroll } from './scrollApi'

export interface BackToBottomOptions {
  scroll: ConversationScroll | null
  /** 窗口终点之后还有消息（不在线尾）。 */
  hasLater: boolean
  /** 把窗口换成线尾一页；不在线尾时用。 */
  tail: () => Promise<boolean>
  /** 这个视图的轮次导航键：点了回到底部是用户自己移动视图，放开跳转记下的当前轮。 */
  key: string
}

export function backToBottom(options: BackToBottomOptions): void {
  const { scroll } = options
  if (!scroll) return
  useTurnNav.getState().markUserScroll(options.key)
  if (!options.hasLater) {
    scroll.follow({ smooth: true })
    return
  }
  void landTail(options).then((landed) => {
    if (landed) scroll.follow()
  })
}

/** 换窗口：另一个方向的接续还在取时等它落地再试一次，两次都没换成就不动。 */
async function landTail(options: BackToBottomOptions): Promise<boolean> {
  if (await options.tail()) return true
  await new Promise((resolve) => setTimeout(resolve, 300))
  return options.tail()
}
