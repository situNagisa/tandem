// 消息区的输入：滚轮、触摸、指针按下滚动条、滚动类按键。只报告意图，不写位置。
import { KEY_DOWN, KEY_UP, type ScrollInputHost } from './scrollState'

export function bindScrollInput(box: HTMLElement, host: ScrollInputHost): () => void {
  let touchY: number | null = null

  const onWheel = (event: WheelEvent): void => {
    if (event.deltaY === 0) return
    host.setIntent(event.deltaY < 0 ? 'up' : 'down')
    host.userTakeover()
  }

  const onTouchStart = (event: TouchEvent): void => {
    const at = event.touches[0]
    touchY = at ? at.clientY : null
  }

  const onTouchMove = (event: TouchEvent): void => {
    const at = event.touches[0]
    if (touchY === null || !at) return
    if (Math.abs(at.clientY - touchY) < 2) return
    host.setIntent(at.clientY > touchY ? 'up' : 'down')
    host.userTakeover()
  }

  const onPointerDown = (event: PointerEvent): void => {
    if (event.target !== box) return
    host.setIntent(null)
    host.userTakeover()
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!KEY_UP.has(event.key) && !KEY_DOWN.has(event.key)) return
    host.setIntent(KEY_UP.has(event.key) ? 'up' : 'down')
    host.userTakeover()
  }

  box.addEventListener('wheel', onWheel, { passive: true })
  box.addEventListener('touchstart', onTouchStart, { passive: true })
  box.addEventListener('touchmove', onTouchMove, { passive: true })
  box.addEventListener('pointerdown', onPointerDown)
  box.addEventListener('keydown', onKeyDown)
  return () => {
    box.removeEventListener('wheel', onWheel)
    box.removeEventListener('touchstart', onTouchStart)
    box.removeEventListener('touchmove', onTouchMove)
    box.removeEventListener('pointerdown', onPointerDown)
    box.removeEventListener('keydown', onKeyDown)
  }
}

/** 把元素带进视口（审批卡出现时）：只用一行写入，读位置与写 scrollTop 都在本模块里。 */
export function revealElement(box: HTMLElement, el: HTMLElement): void {
  const b = box.getBoundingClientRect()
  const r = el.getBoundingClientRect()
  const margin = 12
  if (r.top >= b.top + margin && r.bottom <= b.bottom - margin) return
  const delta = r.top < b.top + margin ? r.top - b.top - margin : r.bottom - b.bottom + margin
  box.scrollTo({ top: box.scrollTop + delta, behavior: 'smooth' })
}
