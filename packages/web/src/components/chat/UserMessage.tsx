import { memo, useEffect, useRef, useState, type TouchEvent as ReactTouchEvent } from 'react'
import type { ContentBlock } from '@tandem/protocol'
import { Check, Copy, GitFork, MoreHorizontal, PencilLine, Pin, SendHorizontal, Undo2 } from 'lucide-react'
import { useAppStore } from '../../store/useAppStore'
import { useUiStore } from '../../store/useUiStore'
import { useSessionTarget, useSessionView } from '../session/SessionScope'
import { cn } from '../../lib/cn'
import { formatCost, formatTokens } from '../../lib/format'
import { useCopy } from '../../lib/useCopy'
import { estimateInputTokens } from '../../lib/tokens'
import type { UiMessage } from '../../lib/types'
import { RewindDialog } from '../RewindDialog'
import { Menu } from '../ui/Menu'
import { Button, IconButton } from '../ui/Button'
import { Markdown } from '../Markdown'
import { dataUrl } from './MessageNotes'
import { MessageTime, UsageLine } from './UsageLine'

export const UserMessage = memo(function UserMessage({
  message,
  animate,
  readOnly = false,
}: {
  message: UiMessage
  animate: boolean
  readOnly?: boolean
}) {
  const { copied, copy } = useCopy()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [editWidth, setEditWidth] = useState<number | null>(null)
  const [rewindOpen, setRewindOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const pressTimer = useRef<number | null>(null)
  const pressReady = useRef(false)
  const pressStart = useRef<{ x: number; y: number } | null>(null)
  const scopeTarget = useSessionTarget() ?? undefined
  const running = useSessionView((s) => s?.running ?? false)
  const pinnedTurns = useSessionView((s) => s?.summary?.pinnedTurns)
  const pinned = !!pinnedTurns?.includes(message.id)
  const editRef = useRef<HTMLTextAreaElement>(null)
  const bubbleRef = useRef<HTMLDivElement>(null)
  const blocks = message.content.filter((b) => b.type !== 'tool_result')
  const quotes = message.quotes ?? []
  const images = blocks.filter(
    (b): b is Extract<ContentBlock, { type: 'image' }> => b.type === 'image',
  )
  const text = blocks
    .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('\n\n')
  // 新消息由 Host 在发送时记录本次输入的估算 token 与费用；旧消息按同一口径在本地估算，
  // 没有单价信息时只显示 token（反馈14#05/#06）。
  const estimatedTokens =
    message.usage?.inputTokens ?? estimateInputTokens({ text, attachments: images.length })
  const tokens = estimatedTokens > 0 ? estimatedTokens : 0
  const cost = message.usage?.costUsd
  const hasTime = typeof message.createdAt === 'number' && Number.isFinite(message.createdAt)

  useEffect(
    () => () => {
      if (pressTimer.current) window.clearTimeout(pressTimer.current)
    },
    [],
  )

  useEffect(() => {
    if (!editing) return
    const el = editRef.current
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [editing])

  // 编辑框高度随内容自适应，宽度沿用原气泡（不改尺寸，避免跳变）。 */
  useEffect(() => {
    if (!editing) return
    const el = editRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [editing, draft])

  if (!text.trim() && images.length === 0 && quotes.length === 0) return null

  const startPress = (e: ReactTouchEvent) => {
    if (readOnly || editing) return
    if (pressTimer.current) window.clearTimeout(pressTimer.current)
    pressStart.current = { x: e.touches[0]?.clientX ?? 0, y: e.touches[0]?.clientY ?? 0 }
    pressReady.current = false
    // 只标记已长按，等手指抬起再打开：否则菜单会出现在手指下，抬手的那一下会误触菜单项。
    pressTimer.current = window.setTimeout(() => {
      pressReady.current = true
    }, 480)
  }
  const endPress = () => {
    if (pressTimer.current) window.clearTimeout(pressTimer.current)
    pressTimer.current = null
    if (!pressReady.current) return
    pressReady.current = false
    // 延迟到本次触摸产生的合成 click 结束后再开菜单，避免抬手那一下点中菜单第一项。
    window.setTimeout(() => setMenuOpen(true), 120)
  }
  const cancelPress = () => {
    if (pressTimer.current) window.clearTimeout(pressTimer.current)
    pressTimer.current = null
    pressReady.current = false
    pressStart.current = null
  }
  const movePress = (e: ReactTouchEvent) => {
    const start = pressStart.current
    if (!start) return
    const touch = e.touches[0]
    if (!touch) return
    if (Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 10) cancelPress()
  }

  const copyTextAll = () => void copy(text)

  const togglePin = () => {
    const state = useAppStore.getState()
    const view = scopeTarget
      ? state.sessionViews[`${scopeTarget.hostId}:${scopeTarget.sessionId}`]
      : state.active
    if (!view?.summary) return
    const current = view.summary.pinnedTurns ?? []
    const next = current.includes(message.id)
      ? current.filter((id) => id !== message.id)
      : [...current, message.id]
    void state.updateSession(view.hostId, view.sessionId, { pinnedTurns: next })
  }

  const forkFromHere = () => {
    const state = useAppStore.getState()
    const view = scopeTarget
      ? state.sessionViews[`${scopeTarget.hostId}:${scopeTarget.sessionId}`]
      : state.active
    if (!view) return
    void state.forkSession(view.hostId, view.sessionId, message.id)
  }

  const startEdit = () => {
    const width = bubbleRef.current?.getBoundingClientRect().width
    if (width) setEditWidth(Math.round(width))
    setDraft(text)
    setEditing(true)
  }

  // 插队消息的气泡操作：复制 / 取消并编辑 / 立即插队（CONV-9、12、13）。
  const cancelAndEdit = async () => {
    const removed = await useAppStore.getState().cancelPending(scopeTarget, message.id)
    if (!removed) return
    const removedText = removed.content
      .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('\n\n')
    const images = removed.content
      .filter((b): b is Extract<ContentBlock, { type: 'image' }> => b.type === 'image')
      .map((b) => ({ mediaType: b.mediaType, dataBase64: b.dataBase64 }))
    useUiStore.getState().seedPrompt(removedText, {
      ...(images.length ? { images } : {}),
      ...(removed.quotes?.length ? { quotes: removed.quotes } : {}),
    })
  }

  const sendNow = () => {
    useAppStore.getState().sendPendingNow(scopeTarget, message.id)
  }

  const submitEdit = () => {
    const next = draft.trim()
    if (!next) return
    if (next === text.trim()) {
      setEditing(false)
      return
    }
    if (useAppStore.getState().send([{ type: 'text', text: next }], scopeTarget)) {
      setEditing(false)
    }
  }

  return (
    <div className={cn('msg-group flex justify-end', animate && 'chat-msg-enter')}>
      <div
        className="relative min-w-0 max-w-[80%]"
        onTouchStart={startPress}
        onTouchMove={movePress}
        onTouchEnd={endPress}
        onTouchCancel={cancelPress}
        onContextMenu={(e) => {
          if (readOnly) return
          // 触屏长按由 touch 逻辑处理，避免 contextmenu 在手指未抬起时弹出菜单造成误触。
          if (window.matchMedia('(pointer: coarse)').matches) return
          e.preventDefault()
          setMenuOpen(true)
        }}
      >
        {pinned && (
          <span
            role="img"
            aria-label="已固定到轮次大纲"
            data-tip="已固定到轮次大纲"
            className="pointer-events-none absolute right-full top-2 mr-1.5 flex size-5 items-center justify-center text-accent-text"
          >
            <Pin size={12} fill="currentColor" />
          </span>
        )}
        {quotes.length > 0 && (
          <div className="mb-1.5 flex flex-col items-end gap-1">
            {quotes.map((quote, i) => (
              <div
                key={i}
                data-conv-reply-quote=""
                className="max-w-full rounded-lg border border-border bg-surface-2 px-3 py-1.5 text-left text-[13px] leading-5"
              >
                <div className="line-clamp-3 whitespace-pre-wrap break-words text-text-soft">
                  {quote.text}
                </div>
                {quote.reply ? (
                  <div className="mt-0.5 flex items-start gap-1.5 text-text">
                    <span className="mt-0.5 shrink-0 rounded bg-[var(--t-bg-active)] px-1 text-[11px] leading-4 text-muted">
                      回复
                    </span>
                    <span className="min-w-0 whitespace-pre-wrap break-words">{quote.reply}</span>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
        {images.length > 0 && (
          <div className="mb-1.5 flex flex-wrap justify-end gap-1.5">
            {images.map((img, i) => (
              <img
                key={i}
                src={dataUrl(img)}
                alt={`图片 ${i + 1}`}
                className="max-h-64 max-w-full rounded-[14px] border border-border object-contain"
              />
            ))}
          </div>
        )}
        {editing ? (
          <div
            className="min-w-0 max-w-full rounded-[14px] bg-surface-2 px-4 py-2.5 text-left"
            style={editWidth ? { width: `${editWidth}px` } : undefined}
          >
            <textarea
              ref={editRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setEditing(false)
                } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault()
                  submitEdit()
                }
              }}
              rows={1}
              aria-label="编辑并重发"
              className="block w-full resize-none overflow-hidden bg-transparent text-[15px] leading-[1.65] text-text outline-none"
            />
            <div className="mt-1 flex items-center justify-end gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                取消
              </Button>
              <Button size="sm" variant="primary" onClick={submitEdit} disabled={!draft.trim()}>
                编辑并重发
              </Button>
            </div>
          </div>
        ) : (
          text.trim() && (
            <div
              ref={bubbleRef}
              data-msg-bubble=""
              className="ml-auto w-fit max-w-full break-words rounded-[14px] bg-surface-2 px-4 py-2.5 text-[15px] leading-[1.65] text-text"
            >
              <Markdown text={text} variant="user" />
            </div>
          )
        )}
        {text.trim() && !editing && message.delivery !== 'pending-steer' && (
          <>
            <div className="mt-0.5 flex h-7 items-center justify-end gap-1">
              <div className="msg-actions flex items-center gap-0.5">
              <IconButton
                size="sm"
                onClick={copyTextAll}
                label={copied ? '已复制' : '复制消息'}
                tooltip={copied ? '已复制' : '复制'}
                className="[&_svg]:size-[12.5px]"
              >
                {copied ? <Check size={12.5} className="text-success" /> : <Copy size={12.5} />}
              </IconButton>
              {!readOnly && (
                <>
                  <IconButton
                    size="sm"
                    onClick={togglePin}
                    label={pinned ? '取消固定此轮' : '固定此轮'}
                    tooltip={pinned ? '取消固定此轮' : '固定此轮（轮次大纲中特殊显示）'}
                    className={cn('[&_svg]:size-[12.5px]', pinned && 'text-accent-text')}
                  >
                    <Pin size={12.5} fill={pinned ? 'currentColor' : 'none'} />
                  </IconButton>
                  <IconButton
                    size="sm"
                    onClick={forkFromHere}
                    label="从这里分叉"
                    tooltip="从这里分叉（复制到这条消息为止）"
                    className="[&_svg]:size-[12.5px]"
                  >
                    <GitFork size={12.5} />
                  </IconButton>
                  <IconButton
                    size="sm"
                    onClick={startEdit}
                    label="编辑并重发"
                    className="[&_svg]:size-[12.5px]"
                  >
                    <PencilLine size={12.5} />
                  </IconButton>
                  <IconButton
                    size="sm"
                    onClick={() => setRewindOpen(true)}
                    disabled={running}
                    label="回退到此处"
                    tooltip={running ? '运行中，结束后可回退' : '回退到此处'}
                    className="[&_svg]:size-[12.5px]"
                  >
                    <Undo2 size={12.5} />
                  </IconButton>
                </>
              )}
              </div>
              <UsageLine kind="user">
                <MessageTime createdAt={message.createdAt} />
                {tokens > 0 && (
                  <span>
                    {hasTime ? ' · ' : ''}
                    ~{formatTokens(tokens)} tok
                  </span>
                )}
                {typeof cost === 'number' && (
                  <span>
                    {(hasTime || tokens > 0) ? ' · ' : ''}
                    {formatCost(cost)}
                  </span>
                )}
              </UsageLine>
            </div>
            <div className="msg-more mt-0.5 h-7 justify-end max-md:h-11">
              {readOnly ? (
                <IconButton
                  onClick={copyTextAll}
                  label={copied ? '已复制' : '复制消息'}
                  className="[&_svg]:size-[13px] max-md:size-11 max-md:border max-md:border-border max-md:bg-[var(--t-bg-subtle)] [&_svg]:max-md:size-[17px]"
                >
                  {copied ? <Check size={13} className="text-success" /> : <Copy size={13} />}
                </IconButton>
              ) : (
              <Menu
                aria-label="消息操作"
                align="right"
                side="top"
                open={menuOpen}
                onOpenChange={setMenuOpen}
                trigger={({ open }) => (
                  <IconButton label="消息操作" tooltip={open ? '' : undefined} className="[&_svg]:size-[15px] max-md:size-11 max-md:border max-md:border-border max-md:bg-[var(--t-bg-subtle)] [&_svg]:max-md:size-[17px]">
                    <MoreHorizontal size={15} />
                  </IconButton>
                )}
              >
                <>
                    <Menu.Item
                      icon={<Copy />}
                      onSelect={copyTextAll}
                    >
                      {copied ? '已复制' : '复制消息'}
                    </Menu.Item>
                    <Menu.Item
                      icon={<Pin />}
                      onSelect={() => {
                        togglePin()
                      }}
                    >
                      {pinned ? '取消固定此轮' : '固定此轮'}
                    </Menu.Item>
                    <Menu.Item
                      icon={<GitFork />}
                      onSelect={() => {
                        forkFromHere()
                      }}
                    >
                      从这里分叉
                    </Menu.Item>
                    <Menu.Item
                      icon={<PencilLine />}
                      onSelect={() => {
                        startEdit()
                      }}
                    >
                      编辑并重发
                    </Menu.Item>
                    <Menu.Item
                      icon={<Undo2 />}
                      disabled={running}
                      disabledReason={running ? '运行中，结束后可回退' : undefined}
                      onSelect={() => {
                        setRewindOpen(true)
                      }}
                    >
                      回退到此处
                    </Menu.Item>
</>
              </Menu>
              )}
            </div>
          </>
        )}
        {message.delivery === 'pending-steer' && (
          <div className="mt-0.5 flex h-7 items-center justify-end gap-0.5" data-conv-steer-actions="">
            <IconButton
              size="sm"
              onClick={copyTextAll}
              label="复制"
              tooltip={copied ? '已复制' : '复制'}
              className="[&_svg]:size-[12px]"
            >
              {copied ? <Check size={12} className="text-success" /> : <Copy size={12} />}
            </IconButton>
            <IconButton
              size="sm"
              onClick={() => void cancelAndEdit()}
              label="取消并编辑"
              tooltip="取消并编辑"
              className="[&_svg]:size-[12px]"
            >
              <PencilLine size={12} />
            </IconButton>
            <IconButton
              size="sm"
              onClick={sendNow}
              label="立即插队"
              tooltip="立即插队"
              className="[&_svg]:size-[12px]"
            >
              <SendHorizontal size={12} />
            </IconButton>
          </div>
        )}
        {message.delivery === 'steered' && (
          <div className="mt-1 text-right text-[12px] text-muted" data-conv-steer-delivered="">
            已插队
          </div>
        )}
      </div>
      {rewindOpen && (
        <RewindDialog message={message} onClose={() => setRewindOpen(false)} />
      )}
    </div>
  )
})
