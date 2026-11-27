// 视口首行：阅读时上方内容变成真实高度、视口尺寸变化都会让正文重排，
// 按首行（用户停下的那一眼看到的顶行）补回原位。

export interface AnchorHost {
  box(): HTMLElement | null
  write(top: number): void
}

export interface RowAnchor {
  id: string
  offset: number
}

/** 跳转落定后把目标行钉在落点上（之后上方内容再变也留在原地）；没有目标行就按视口首行。 */
export function pinLanding(anchor: ScrollAnchor, landing: RowAnchor | null): void {
  if (!landing) {
    anchor.capture()
    return
  }
  anchor.captureAt(landing)
  anchor.compensateNow()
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

  /** 直接指定对齐行与它应有的位置（跳转落定后把目标行钉在落点上）。 */
  captureAt(anchor: RowAnchor): void {
    this.row = { id: anchor.id, offset: anchor.offset }
    this.temp = null
    this.frames = 0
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

  /** 有没有可以对齐的首行（用户滚动后或跳转落定后才会有）。 */
  hasAnchor(): boolean {
    return this.row !== null || this.temp !== null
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
    const anchor = this.temp ?? this.row
    if (!box || !anchor) return
    const row = box.querySelector<HTMLElement>(`.msg-row[data-message-id="${CSS.escape(anchor.id)}"]`)
    if (!row) {
      // 对齐的那一行离开了窗口：换成此刻的视口首行，下一帧继续对齐。
      this.temp = null
      this.frames = 0
      this.row = this.read()
      return
    }
    const offset = row.getBoundingClientRect().top - box.getBoundingClientRect().top
    const delta = offset - anchor.offset
    if (Math.abs(delta) >= 1) this.host.write(box.scrollTop + delta)
  }

  private read(): RowAnchor | null {
    const box = this.host.box()
    if (!box) return null
    const rows = box.querySelectorAll<HTMLElement>('.msg-row[data-message-id]')
    const boxTop = box.getBoundingClientRect().top
    // 行按位置排列，二分找第一条底边进入视口的行（窗口最大 400 行，逐条量会让滚轮每个事件都付一次全表）。
    let lo = 0
    let hi = rows.length - 1
    let found = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const rect = rows[mid]!.getBoundingClientRect()
      if (rect.bottom > boxTop + 1) {
        found = mid
        hi = mid - 1
      } else {
        lo = mid + 1
      }
    }
    if (found < 0) return null
    const row = rows[found]!
    const id = row.dataset.messageId
    return id ? { id, offset: row.getBoundingClientRect().top - boxTop } : null
  }
}
