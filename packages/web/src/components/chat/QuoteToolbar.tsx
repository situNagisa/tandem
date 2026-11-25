import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { TextQuote } from 'lucide-react'
import { useIsMobile } from '../../lib/hooks'
import { cn } from '../../lib/cn'
import { portalLayer } from '../../lib/overlay'
import type { SessionTarget } from '../../lib/types'
import { useUiStore } from '../../store/useUiStore'
import { Button } from '../ui/Button'
import { popoverSurfaceClass } from '../ui/Popover'

const GAP = 8
const MARGIN = 8

interface SelectionState {
  text: string
  top: number
  bottom: number
  center: number
}

interface PanelPosition {
  left: number
  top: number
  side: 'top' | 'bottom'
}

function quoteSource(node: Node | null): Element | null {
  const el = node instanceof Element ? node : (node?.parentElement ?? null)
  return el?.closest('[data-quote-source]') ?? null
}

/**
 * 会话正文划词浮层（反馈1125#01）：选区上方居中的「引用到输入框」，
 * 把选中文字按 Markdown 引用块插入输入框光标处。移动端不弹。
 */
export function QuoteToolbar({
  target,
  sessionKey,
  containerRef,
}: {
  target: SessionTarget | null
  sessionKey: string | null
  /** 本窗格的消息列；只在它里面的选区生效（分屏时各窗格互不干扰）。 */
  containerRef: RefObject<HTMLElement | null>
}) {
  const isMobile = useIsMobile()
  const [selection, setSelection] = useState<SelectionState | null>(null)
  const [pos, setPos] = useState<PanelPosition | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  // 浮层打开时 Esc 由浮层自己消费，避免同时触发「中断本轮」等全局快捷键。
  const openRef = useRef(false)
  openRef.current = !!selection
  // 单窗格没有作用域 target，此时引用请求发给当前唯一的输入框。
  const quoteKey = target ? sessionKey : null

  const close = useCallback(() => {
    setSelection(null)
    setPos(null)
  }, [])

  // 换会话时收起。
  useEffect(() => {
    close()
  }, [sessionKey, close])

  useEffect(() => {
    if (!isMobile) return
    close()
  }, [isMobile, close])

  useEffect(() => {
    if (isMobile) return

    const readSelection = () => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        close()
        return
      }
      const text = sel.toString().trim()
      const range = sel.getRangeAt(0)
      const anchorSource = quoteSource(sel.anchorNode)
      const container = containerRef.current
      if (
        !text ||
        !anchorSource ||
        anchorSource !== quoteSource(sel.focusNode) ||
        !container?.contains(anchorSource)
      ) {
        close()
        return
      }
      const box = range.getBoundingClientRect()
      if (box.width <= 0 || box.height <= 0) {
        close()
        return
      }
      setSelection({
        text,
        top: box.top,
        bottom: box.bottom,
        center: box.left + box.width / 2,
      })
    }

    const onPointerDown = (e: PointerEvent) => {
      if (panelRef.current?.contains(e.target as Node)) return
      close()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !openRef.current) return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    const onViewportChange = () => close()

    document.addEventListener('selectionchange', readSelection)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('scroll', onViewportChange, true)
    window.addEventListener('resize', onViewportChange)
    return () => {
      document.removeEventListener('selectionchange', readSelection)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('scroll', onViewportChange, true)
      window.removeEventListener('resize', onViewportChange)
    }
  }, [isMobile, close])

  // 首次渲染后再量尺寸，定位在绘制前完成（不闪）。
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
  }, [selection])

  const quote = () => {
    if (!selection) return
    const { text } = selection
    close()
    window.getSelection()?.removeAllRanges()
    useUiStore.getState().quoteToComposer(text, quoteKey)
  }

  if (isMobile || !selection) return null

  return createPortal(
    <div
      ref={panelRef}
      {...portalLayer('quote-toolbar')}
      role="toolbar"
      aria-label="引用选中文字"
      data-quote-toolbar=""
      data-side={pos?.side ?? 'top'}
      className={cn(popoverSurfaceClass, 'fixed z-40 flex items-center p-0.5')}
      style={{
        left: pos?.left ?? 0,
        top: pos?.top ?? 0,
        visibility: pos ? 'visible' : 'hidden',
      }}
      // 点按钮不抢焦点、不清掉选区。
      onMouseDown={(e) => e.preventDefault()}
    >
      <Button
        variant="ghost"
        size="md"
        icon={<TextQuote size={14} aria-hidden />}
        onClick={quote}
      >
        引用到输入框
      </Button>
    </div>,
    document.body,
  )
}
