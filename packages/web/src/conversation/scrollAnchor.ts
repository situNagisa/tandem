// 视口首行：viewport 尺寸变化会让正文重排，浏览器滚动锚定不覆盖这种情况，按首行补回原位。

export interface AnchorHost {
  box(): HTMLElement | null
  write(top: number): void
}

interface RowAnchor {
  id: string
  offset: number
}

export class ScrollAnchor {
  private row: RowAnchor | null = null
  private temp: RowAnchor | null = null
  private frames = 0
  private raf = 0
  private readonly host: AnchorHost

  constructor(host: AnchorHost) {
    this.host = host
  }

  /** 记下当前视口首行（用户滚动后、内容变化后调用）。 */
  capture(): void {
    this.row = this.read()
  }

  /** 尺寸变化：以首行为锚点补回原偏移，连续两帧高度不变后释放。 */
  begin(): void {
    if (!this.host.box()) return
    this.temp = this.temp ? this.temp : this.row ? this.row : this.read()
    this.frames = 0
    this.compensate()
  }

  /** 每帧：返回是否还在按锚点补偿。 */
  onFrame(heightChanged: boolean): boolean {
    if (!this.temp) return false
    if (heightChanged) this.frames = 0
    else this.frames += 1
    if (this.frames >= 2) {
      this.temp = null
      this.frames = 0
      return false
    }
    this.compensate()
    return true
  }

  active(): boolean {
    return this.temp !== null
  }

  /** 内容重排时立刻补一次（尺寸变化会连续触发几次，每次都在下一次绘制前补回）。 */
  compensateNow(): void {
    this.compensate()
  }

  release(): void {
    this.temp = null
    this.frames = 0
  }

  /** 延后一帧刷新首行快照：此时重排已经落定，看到的就是用户此刻的画面。 */
  refreshLater(isDetached: () => boolean): void {
    if (this.raf) return
    this.raf = requestAnimationFrame(() => {
      this.raf = 0
      if (isDetached() && !this.temp) this.row = this.read()
    })
  }

  clear(): void {
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
    this.row = null
    this.temp = null
    this.frames = 0
  }

  private compensate(): void {
    const box = this.host.box()
    const anchor = this.temp
    if (!box || !anchor) return
    const row = box.querySelector<HTMLElement>(`.msg-row[data-message-id="${CSS.escape(anchor.id)}"]`)
    if (!row) {
      this.temp = null
      this.frames = 0
      return
    }
    const offset = row.getBoundingClientRect().top - box.getBoundingClientRect().top
    const delta = offset - anchor.offset
    if (Math.abs(delta) >= 1) this.host.write(box.scrollTop + delta)
  }

  private read(): RowAnchor | null {
    const box = this.host.box()
    if (!box) return null
    const boxTop = box.getBoundingClientRect().top
    for (const row of box.querySelectorAll<HTMLElement>('.msg-row[data-message-id]')) {
      const rect = row.getBoundingClientRect()
      if (rect.bottom <= boxTop + 1) continue
      const id = row.dataset.messageId
      return id ? { id, offset: rect.top - boxTop } : null
    }
    return null
  }
}
