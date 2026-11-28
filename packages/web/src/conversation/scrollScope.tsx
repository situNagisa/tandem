// 滚动控制器的 React 绑定：每个消息区一个实例，子树通过作用域拿同一个控制器。
import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { isJumpPending } from './jump'
import { createConversationScroll } from './scroll'
import type { ConversationScroll } from './scrollApi'

const ScrollContext = createContext<ConversationScroll | null>(null)

/**
 * 消息区的控制器。`key`（会话 id）变化时调 `open` 重新贴底；
 * 滚动区节点挂在 `boxRef` / `contentRef` 上，节点被卸载时停掉观察。
 */
export function useConversationScroll(
  boxRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
  key: string | null,
): ConversationScroll {
  const [scroll] = useState(createConversationScroll)
  useLayoutEffect(() => {
    const box = boxRef.current
    const content = contentRef.current
    if (box && content) {
      const id = key ? key : ''
      scroll.attach(box, content, id, isJumpPending(id))
    }
    else scroll.detachDom()
  })
  useLayoutEffect(() => {
    // 调试版暴露控制器，回归据此断言跳转结束后 scrollTop 的写入次数不变。
    if (!__TANDEM_DEBUG__) return
    const scope = window as Window & { __tandemChatScroll?: ConversationScroll }
    scope.__tandemChatScroll = scroll
    return () => {
      if (scope.__tandemChatScroll === scroll) delete scope.__tandemChatScroll
    }
  }, [scroll])
  useLayoutEffect(() => () => scroll.destroy(), [scroll])
  return scroll
}

export function ChatScrollScope({
  scroll,
  children,
}: {
  scroll: ConversationScroll
  children: ReactNode
}) {
  return <ScrollContext.Provider value={scroll}>{children}</ScrollContext.Provider>
}

/** 子树读控制器；不在消息区作用域内（独立滚动容器）时为 null。 */
export function useChatScroll(): ConversationScroll | null {
  return useContext(ScrollContext)
}
