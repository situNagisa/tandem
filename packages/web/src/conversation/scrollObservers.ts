// 消息区的 DOM 观察：滚动事件、内容高度变化、滚动区尺寸变化。只报告，不写位置。

export interface ScrollObserverHost {
  onScroll(): void
  contentChanged(): void
  boxResized(): void
}

export function observeScroll(
  box: HTMLElement,
  content: HTMLElement,
  host: ScrollObserverHost,
): () => void {
  box.addEventListener('scroll', host.onScroll, { passive: true })
  let ro: ResizeObserver | null = null
  let boxRo: ResizeObserver | null = null
  let mo: MutationObserver | null = null
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => host.contentChanged())
    ro.observe(content)
    boxRo = new ResizeObserver(() => host.boxResized())
    boxRo.observe(box)
  }
  if (typeof MutationObserver !== 'undefined') {
    mo = new MutationObserver(() => host.contentChanged())
    mo.observe(content, { childList: true, subtree: true })
  }
  return () => {
    box.removeEventListener('scroll', host.onScroll)
    ro?.disconnect()
    boxRo?.disconnect()
    mo?.disconnect()
  }
}
