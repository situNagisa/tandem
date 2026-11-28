// 「回到底部」：普通会话与只读视图（外部会话、子代理、看原线）共用同一个入口与外观。
// 窗口不在线尾时先换成线尾一页再跟随（conversation/backToBottom），已经在线尾平滑回到底部。
import { useEffect, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { ConversationScroll } from '../../conversation'
import { cn } from '../../lib/cn'
import { IconButton } from '../ui/Button'

export function BackToBottom({
  scroll,
  hasLater,
  running = false,
  onPress,
}: {
  scroll: ConversationScroll | null
  /** 窗口终点之后还有消息（不在线尾）：入口一直显示。 */
  hasLater: boolean
  /** 正在输出且窗口不在线尾时显示运行中的小圆点。 */
  running?: boolean
  onPress: () => void
}) {
  const [showFollow, setShowFollow] = useState(() => (scroll ? scroll.showFollowButton() : false))
  useEffect(() => {
    if (!scroll) return
    setShowFollow(scroll.showFollowButton())
    return scroll.subscribe(() => setShowFollow(scroll.showFollowButton()))
  }, [scroll])
  return (
    <IconButton
      onClick={onPress}
      label="回到底部"
      tooltipSide="top"
      className={cn(
        'chat-jump absolute bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-full border border-border bg-surface text-text-soft shadow-md hover:text-text max-md:size-11',
        showFollow || hasLater
          ? 'pointer-events-auto translate-y-0 opacity-100'
          : 'pointer-events-none opacity-0',
      )}
    >
      <ChevronDown size={16} />
      {running && hasLater && (
        <span
          className="absolute right-1 top-1 size-1.5 rounded-full bg-text-secondary running-dot"
          data-tip="运行中"
        />
      )}
    </IconButton>
  )
}
