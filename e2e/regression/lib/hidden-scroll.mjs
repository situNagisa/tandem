/**
 * 不变式：`overflow` 计算值为 `hidden` 的元素不该被滚动。
 *
 * 用户滚不动 `overflow: hidden` 的元素，但聚焦与 `scrollIntoView` 能把它滚动，
 * 而它没有滚动条、用户也滚不回来：面板整体错位的反馈就出在这里（反馈1201#01）。
 * 每条用例结束后检查一次，任何 `overflow:` 为 `hidden` 的轴上出现非零偏移即失败。
 *
 * `overflow: clip` 不是滚动容器（偏移恒为 0），无需判断。
 * 表单控件自身（输入/多行文本/下拉）的横向偏移来自光标，是本来的行为，只看它们的祖先。
 *
 * 有意用脚本滚动的隐藏容器（例如关掉滚动条的列表）在元素上标 `data-hidden-scroll-ok`，
 * 该元素与其后代的检查跳过；标记要在回报里逐个说明理由。
 */

/** 有意用脚本滚动的隐藏容器：元素自身或其后代在不变式里豁免。 */
export const HIDDEN_SCROLL_EXEMPT = 'data-hidden-scroll-ok'

/**
 * 返回页面上被滚动过的 `overflow: hidden` 元素；没有则返回空数组。
 * 每项带 `selector`、`axis`、`offset` 与（y 轴）`scrollHeight/clientHeight`。
 */
export async function hiddenScrollOffenders(page) {
  return page.evaluate((exempt) => {
    const describe = (el) => {
      const parts = [el.tagName.toLowerCase()]
      const id = el.getAttribute('id')
      if (id) parts.push(`#${id}`)
      const cls = (el.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 4)
      if (cls.length) parts.push(`.${cls.join('.')}`)
      for (const attr of el.getAttributeNames()) {
        if (!attr.startsWith('data-') || attr === exempt) continue
        const value = el.getAttribute(attr) ?? ''
        parts.push(`[${attr}${value && value.length <= 24 ? `="${value}"` : ''}]`)
      }
      return parts.join('')
    }
    const out = []
    for (const el of document.querySelectorAll('*')) {
      if (el.closest(`[${exempt}]`)) continue
      const tag = el.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') continue
      const style = getComputedStyle(el)
      if (style.overflowY === 'hidden' && el.scrollTop !== 0) {
        out.push({
          selector: describe(el),
          axis: 'y',
          offset: el.scrollTop,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
        })
      }
      if (style.overflowX === 'hidden' && el.scrollLeft !== 0) {
        out.push({
          selector: describe(el),
          axis: 'x',
          offset: el.scrollLeft,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        })
      }
    }
    return out
  }, HIDDEN_SCROLL_EXEMPT)
}

/** 用例结束时的断言：页面里没有 `overflow: hidden` 元素被滚动过。 */
export async function assertNoHiddenScroll(page) {
  const offenders = await hiddenScrollOffenders(page)
  if (offenders.length === 0) return
  const lines = offenders.map((item) =>
    item.axis === 'y'
      ? `  ${item.selector} scrollTop=${Math.round(item.offset)}（内容高 ${item.scrollHeight}，可见 ${item.clientHeight}）`
      : `  ${item.selector} scrollLeft=${Math.round(item.offset)}（内容宽 ${item.scrollWidth}，可见 ${item.clientWidth}）`,
  )
  throw new Error(
    `overflow: hidden 的元素被滚动了（聚焦或 scrollIntoView 会滚到没有滚动条的层，用户滚不回来）：\n${lines.join('\n')}`,
  )
}
