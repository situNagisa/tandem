// 只读会话视图：外部会话、子代理会话与看原线共用同一套消息列表、轮次图、窗口与跳转；
// 三种来源只在顶部说明、数据来源与底部区域上不同。没有输入框。
import { useCallback, useRef, useState, type ReactNode } from 'react'
import type { SessionTurnMark } from '@tandem/protocol'
import { cn } from '../../lib/cn'
import { useIsMobile } from '../../lib/hooks'
import type { ToolResultBlock, UiMessage } from '../../lib/types'
import { ChatScrollScope, backToBottom, useConversationScroll, type WindowApi } from '../../conversation'
import { BackToBottom } from '../chat/BackToBottom'
import { MessageList } from '../MessageList'
import { TurnRail } from '../chat/TurnRail'

export type ReadOnlyViewKind = 'external' | 'subagent' | 'line'

export interface ReadOnlySessionData {
  /** 这个视图的键（当前轮、跳转与滚动都按它分开）。 */
  key: string
  messages: UiMessage[]
  turns: SessionTurnMark[]
  loading?: boolean
  emptyText?: string
  toolResults?: Record<string, ToolResultBlock>
  cwd?: string
  subagentId?: string
  /** 消息已在外面切成一段时传入窗口操作（看原线按需接续）。 */
  window?: WindowApi
  hasEarlier?: boolean
  hasLater?: boolean
  firstMessageTurnId?: string
}

/** 只读视图的稳定标记：`data-readonly-view` 是来源；看原线时根上另有 `data-line-id`。 */
export function ReadOnlySessionView({
  view,
  lineId,
  header,
  data,
  footer,
  panel,
}: {
  view: ReadOnlyViewKind
  lineId?: string
  header?: ReactNode
  data: ReadOnlySessionData
  footer?: ReactNode
  /** 右侧信息面板（外部会话）。 */
  panel?: ReactNode
}) {
  const isMobile = useIsMobile()
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const scroll = useConversationScroll(scrollRef, contentRef, data.key)
  const loading = data.loading === true
  const hasMessages = data.messages.length > 0
  // 窗口在消息列表里（外部会话、子代理在自己的内存里切）：列表报上来，「回到底部」换窗口要用。
  const [win, setWin] = useState<{ api: WindowApi; hasEarlier: boolean; hasLater: boolean } | null>(null)
  const onWindow = useCallback(
    (api: WindowApi | null, state: { hasEarlier: boolean; hasLater: boolean }) => {
      setWin(api ? { api, ...state } : null)
    },
    [],
  )
  const hasLater = win?.hasLater ?? data.hasLater === true
  const hasEarlier = win?.hasEarlier ?? data.hasEarlier === true

  return (
    <ChatScrollScope scroll={scroll}>
      <div
        className="flex min-h-0 min-w-0 flex-1"
        data-readonly-view={view}
        {...(lineId ? { 'data-line-id': lineId } : {})}
      >
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {header}
          <div className="relative flex min-h-0 flex-1">
            <div ref={scrollRef} className="chat-scroll h-full w-full overflow-y-auto overscroll-contain">
              <div
                ref={contentRef}
                className={cn(
                  'mx-auto flex min-h-full w-full max-w-[808px] flex-col pb-8',
                  isMobile ? 'px-2.5 pt-2' : 'px-4 pt-3 md:px-6 md:pt-5',
                )}
              >
                <div className="flex flex-1 flex-col">
                  {loading && !hasMessages ? (
                    <MessageList showSkeleton />
                  ) : hasMessages ? (
                    <MessageList
                      messages={data.messages}
                      turns={data.turns}
                      conversationKey={data.key}
                      readOnly
                      onWindow={onWindow}
                      {...(data.toolResults ? { toolResults: data.toolResults } : {})}
                      {...(data.cwd ? { cwd: data.cwd } : {})}
                      {...(data.subagentId ? { subagentId: data.subagentId } : {})}
                      {...(data.window ? { window: data.window } : {})}
                      {...(data.window
                        ? {
                            hasEarlier: data.hasEarlier === true,
                            hasLater: data.hasLater === true,
                          }
                        : {})}
                      {...(data.firstMessageTurnId
                        ? { firstMessageTurnId: data.firstMessageTurnId }
                        : {})}
                    />
                  ) : (
                    <p className="py-12 text-center text-[12px] text-muted">
                      {data.emptyText ?? '这个会话没有可显示的消息。'}
                    </p>
                  )}
                </div>
              </div>
            </div>
            {hasMessages && (
              <BackToBottom
                scroll={scroll}
                hasLater={hasLater}
                onPress={() =>
                  backToBottom({
                    scroll,
                    hasLater,
                    key: data.key,
                    tail: win ? () => win.api.tail() : () => Promise.resolve(false),
                  })
                }
              />
            )}
            {!isMobile && hasMessages && (
              <TurnRail
                scrollRef={scrollRef}
                sessionId={data.key}
                conversationKey={data.key}
                messages={data.messages}
                turns={data.turns}
                {...(data.firstMessageTurnId ? { firstMessageTurnId: data.firstMessageTurnId } : {})}
                hasEarlier={hasEarlier}
                hasLater={hasLater}
                readOnly
                alwaysActive
              />
            )}
          </div>
          {footer}
        </div>
        {!isMobile && panel}
      </div>
    </ChatScrollScope>
  )
}
