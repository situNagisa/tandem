import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { CornerUpLeft, Send } from 'lucide-react'
import { useIsMobile } from '../../lib/hooks'
import { cn } from '../../lib/cn'
import { portalLayer } from '../../lib/overlay'
import { useUiStore } from '../../store/useUiStore'
import { Button, IconButton } from '../ui/Button'
import { popoverSurfaceClass } from '../ui/Popover'

const GAP = 8
const MARGIN = 8

interface SelectionState {
  text: string
  top: number
  bottom: number
  left: number
  right: number
  center: number
}

interface PanelPosition {
  left: number
  top: number
  side: 'top' | 'bottom'
}

function replyRegionOf(node: Node | null): Element | null {
  const el = node instanceof Element ? node : (node?.parentElement ?? null)
  return el?.closest('[data-conv-reply-region]') ?? null
}

/**
 * 会话正文划词「回复」（product/conversation.md CONV-1…7）：
 * 松开鼠标后在选区旁出现「回复」，点开原位写一句回复，确认后作为条目挂到输入框草稿上。
 * 移动端不触发；只在传入的消息列 ref 内生效（分屏时各窗格互不干扰）。
 */
export function ConvReplyToolbar({
  sessionKey,
  containerRef,
}: {
  sessionKey: string | null
  /** 本窗格的消息列；只在它里面的选区生效。 */
  containerRef: RefObject<HTMLElement | null>
}) {
  const isMobile = useIsMobile()
  const [selection, setSelection] = useState<SelectionState | null>(null)
  const [open, setOpen] = useState(false)
  const [reply, setReply] = useState('')
  const [pos, setPos] = useState<PanelPosition | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const mouseDownRef = useRef(false)
  const openRef = useRef(false)
  openRef.current = open
  const hasSelectionRef = useRef(false)
  hasSelectionRef.current = !!selection

  const close = useCallback(() => {
    setSelection(null)
    setOpen(false)
    setReply('')
    setPos(null)
  }, [])

  const readSelection = useCallback((): SelectionState | null => {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
    const text = sel.toString().trim()
    const range = sel.getRangeAt(0)
    const anchorRegion = replyRegionOf(sel.anchorNode)
    const container = containerRef.current
    if (
      !text ||
      !anchorRegion ||
      anchorRegion !== replyRegionOf(sel.focusNode) ||
      !container?.contains(anchorRegion)
    ) {
      return null
    }
    const box = range.getBoundingClientRect()
    if (box.width <= 0 || box.height <= 0) return null
    return {
      text,
      top: box.top,
      bottom: box.bottom,
      left: box.left,
      right: box.right,
      center: box.left + box.width / 2,
    }
  }, [containerRef])

  // 换会话、切到移动端时收起。
  useEffect(() => {
    close()
  }, [sessionKey, close])

  useEffect(() => {
    if (!isMobile) return
    close()
  }, [isMobile, close])

  useEffect(() => {
    if (isMobile) return

    // 选的过程中不出现：只在松开鼠标后才把选区变成按钮。
    const onSelectionChange = () => {
      if (openRef.current) return
      const next = mouseDownRef.current ? null : readSelection()
      if (!next) {
        if (hasSelectionRef.current) setSelection(null)
        return
      }
      if (hasSelectionRef.current) setSelection(next)
    }
    const onMouseUp = () => {
      mouseDownRef.current = false
      if (openRef.current) return
      setSelection(readSelection())
    }
    const onPointerDown = (e: PointerEvent) => {
      mouseDownRef.current = true
      if (panelRef.current?.contains(e.target as Node)) return
      close()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !panelRef.current) return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    const onViewportChange = () => {
      if (openRef.current) close()
    }

    document.addEventListener('selectionchange', onSelectionChange)
    document.addEventListener('mouseup', onMouseUp, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onViewportChange)
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('mouseup', onMouseUp, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onViewportChange)
    }
  }, [isMobile, readSelection, close])

  // 打开浮层后输入框自动聚焦。
  useEffect(() => {
    if (!open) return
    inputRef.current?.focus()
  }, [open])

  // 量尺寸后再定位：按钮在选区上方居中；空间不够时放到下方。浮层与选区保持间距，不遮住原文。
  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!selection || !panel) return
    const { width, height } = panel.getBoundingClientRect()
    const left = Math.min(
      Math.max(MARGIN, selection.center - width / 2),
      window.innerWidth - MARGIN - width,
    )
    const above = selection.top - GAP - height
    if (above >= MARGIN) {
      setPos({ left, top: above, side: 'top' })
    } else {
      setPos({ left, top: selection.bottom + GAP, side: 'bottom' })
    }
  }, [selection, open])

  const confirm = () => {
    if (!selection) return
    const text = selection.text
    const answer = reply.trim()
    close()
    window.getSelection()?.removeAllRanges()
    useUiStore.getState().sendConvReply(text, sessionKey, answer || undefined)
  }

  if (isMobile || !selection) return null

  const panel = (
    <div
      ref={panelRef}
      {...portalLayer('conv-reply')}
      data-side={pos?.side ?? 'top'}
      data-conv-reply-popover={open ? '' : undefined}
      role={open ? 'dialog' : undefined}
      aria-label={open ? '引用回复' : undefined}
      className={cn(
        popoverSurfaceClass,
        'fixed z-40 flex items-center p-0.5',
        open
          ? 'w-[420px] max-w-[calc(100vw-16px)] flex-col items-stretch gap-2 p-2.5'
          : 'flex items-center',
      )}
      style={{
        left: pos?.left ?? 0,
        top: pos?.top ?? 0,
        visibility: pos ? 'visible' : 'hidden',
      }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {open ? (
        <>
          <div
            data-conv-reply-source=""
            className="max-w-full truncate whitespace-nowrap border-l-2 border-border-strong pl-2 text-[12px] leading-5 text-muted"
            data-tip={selection.text}
          >
            {selection.text}
          </div>
          <div className="flex items-center gap-1.5">
            <input
              ref={inputRef}
              data-conv-reply-input=""
              value={reply}
              placeholder="回复或询问…"
              aria-label="回复或询问"
              className="h-8 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-[13px] text-text outline-none placeholder:text-muted focus:border-border-strong"
              onChange={(e) => setReply(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  e.stopPropagation()
                  confirm()
                }
              }}
            />
            <IconButton
              size="sm"
              data-conv-reply-submit=""
              label="提交回复"
              tooltip="提交回复"
              onClick={confirm}
            >
              <Send size={14} />
            </IconButton>
          </div>
        </>
      ) : (
        <Button
          variant="secondary"
          size="inline"
          icon={<CornerUpLeft size={13} aria-hidden />}
          data-conv-reply-button=""
          onClick={() => setOpen(true)}
        >
          回复
        </Button>
      )}
    </div>
  )

  return createPortal(panel, document.body)
}
