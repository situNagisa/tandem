#!/usr/bin/env node
/**
 * 窗口与跳转（CONV-28…33）。
 *
 * 全部通过界面断言：消息行用 `data-message-id`、轮开头行用 `data-turn-id`、对话滚动区用
 * `.chat-scroll`、轮次图用 `.turn-hit` / `.turn-item`、会话图用 `[data-group="graph"] [data-graph-turn-id]`。
 * 程序写 scrollTop 的次数与时间、每帧位置、滚轮与指针事件在页面里插桩记录（包住 scrollTop 的
 * setter、scrollTo / scrollBy / scrollIntoView，rAF 逐帧采样，PerformanceObserver(longtask)），
 * 不读实现内部对象。计时类断言每个场景跑 3 次取最好的一次；位置类断言每次都成立。
 *
 * 种子：`varied`（25 轮、200 条消息，全在首屏快照里）、`varied-huge`（300 轮，早期轮不在快照里）。
 * 工具卡与思考块保持默认折叠（用例不展开）。[CONV-30] 的每次尝试都重新打开会话：
 * 浏览器会把上一次强制渲染过的行的布局缓存起来，同一会话里连点同一个目标测不到首跳的开销。
 * [CONV-30] 只断言应用自己的开销：点击到第一次程序写 scrollTop 的延迟、跳转期间主线程的最长任务
 * （PerformanceObserver 的 longtask；无头浏览器的帧间隔里有软件光栅与目标那一屏的首次布局，
 * 不作断言，只打在日志里）。[CONV-33] 向下滚过 4 次接续即可，线尾用界面的「回到底部」到达。
 * 视口 1440×900。
 */
import assert from 'node:assert/strict'
import { sleep } from './lib/common.mjs'
import { checkSettle, checkTailButtonHidden, installSettleProbe, resetSettle, tailButtonFrames, waitQuiet } from './lib/settle.mjs'

export const feature = 'turn-jump'
// 排在全部用例之后：这组用例慢，且各自建独立页面，不影响共享上下文。
export const order = [401, 402, 403, 404, 405, 406]

// 落点：这一轮开头那一行的顶部到对话区顶部的距离（CONV-28：0–24px，彼此相差 ≤2px）。
const LAND_MIN = 0
const LAND_MAX = 24
const LAND_SPREAD = 2
const CHAT = '.chat-scroll'

const turnNo = (id) => Number(String(id).replace(/\D/g, ''))

/** 打开会话并等轮次图给出总轮数。 */
async function openJumpSession(page, openSession, id, total, { settle = 700 } = {}) {
  await openSession(page, id)
  await page.waitForFunction(
    (count) => new RegExp(`第\\s*\\d+\\s*/\\s*${count}\\s*轮`).test(document.querySelector('.turn-count')?.textContent ?? ''),
    total,
    { timeout: 25_000 },
  )
  // 首次挂载会异步给代码块上高亮：等它落定，避免把初始渲染算进跳转的帧。
  if (settle > 0) await page.waitForTimeout(settle)
}

/** 插桩：程序写 scrollTop、滚轮、pointerdown、每帧位置与视口内的轮。只装一次。 */
async function installProbe(page, name, options = {}) {
  await page.evaluate(
    ({ name, watchIds, collectTurns, trackRows }) => {
      const probes = (window.__jumpProbes = window.__jumpProbes ?? [])
      let probe = probes.find((item) => item.name === name)
      if (!probe) {
        probe = { name, on: true, watchIds: [], collectTurns: false, writes: [], wheels: [], inputs: [], pointerdowns: [], frames: [], longtasks: [] }
        probes.push(probe)
      }
      probe.watchIds = watchIds ?? []
      probe.collectTurns = !!collectTurns
      probe.writes = []
      probe.wheels = []
      probe.inputs = []
      probe.pointerdowns = []
      probe.frames = []
      probe.longtasks = []
      if (window.__jumpProbePatched) return
      window.__jumpProbePatched = true
      const isChat = (el) => !!el && el.classList && el.classList.contains('chat-scroll')
      const pushWrite = (kind, el, value) => {
        const t = performance.now()
        // 第一次写入之后才开始量途中画面（4a/4b 很重，不能压在点击到首次写入这一段上）。
        for (const item of window.__jumpProbes) item.trackUntil = t + 1500
        for (const item of window.__jumpProbes) item.writes.push({ t, kind, value: value ?? null, top: el ? el.scrollTop : null })
      }
      const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
      const originalSet = desc.set
      Object.defineProperty(Element.prototype, 'scrollTop', {
        configurable: true,
        get: desc.get,
        set(value) {
          if (isChat(this)) pushWrite('scrollTop', this, Number(value))
          originalSet.call(this, value)
        },
      })
      for (const method of ['scrollTo', 'scrollBy']) {
        const original = Element.prototype[method]
        if (typeof original !== 'function') continue
        Element.prototype[method] = function (...args) {
          if (isChat(this)) pushWrite(method, this)
          return original.apply(this, args)
        }
      }
      const originalInto = Element.prototype.scrollIntoView
      if (typeof originalInto === 'function') {
        Element.prototype.scrollIntoView = function (...args) {
          const box = this.closest?.('.chat-scroll')
          if (box) pushWrite('scrollIntoView', box)
          return originalInto.apply(this, args)
        }
      }
      for (const kind of ['pointerdown', 'pointerup', 'click']) {
        document.addEventListener(
          kind,
          (event) => {
            const t = performance.now()
            for (const item of window.__jumpProbes) {
              item.inputs.push({ t, kind })
              if (kind === 'pointerdown') item.pointerdowns.push({ t, x: event.clientX, y: event.clientY })
            }
          },
          true,
        )
      }
      document.addEventListener(
        'wheel',
        (event) => {
          const t = performance.now()
          for (const item of window.__jumpProbes) item.wheels.push({ t, dy: event.deltaY })
        },
        { capture: true, passive: true },
      )
      const rowKey = (el) => {
        if (!el.__rowKey) {
          window.__jumpRowKey = (window.__jumpRowKey ?? 0) + 1
          el.__rowKey = window.__jumpRowKey
        }
        return el.__rowKey
      }
      const tick = () => {
        requestAnimationFrame(tick)
        // 采样放到本帧画完之后的任务里（rAF 里排一个 setTimeout(0)，它在渲染步骤之后执行）：
        // 量到的是画出来的那一帧——content-visibility: auto 在这一帧里有没有被跳过已经定了。
        setTimeout(sample, 0)
      }
      const sample = () => {
        const t = performance.now()
        const box = document.querySelector('.chat-scroll')
        for (const probe of window.__jumpProbes) {
          const frame = { t, top: null, visibleRows: 0, rows: 0, bands: 0, gapButtons: 0 }
          if (box) {
            const b = box.getBoundingClientRect()
            frame.top = box.scrollTop
            frame.client = box.clientHeight
            frame.height = box.scrollHeight
            const rows = box.querySelectorAll('.msg-row')
            frame.rows = rows.length
            let first = null
            let unrendered = 0
            let intersecting = 0
            let placeholder = 0
            const skipped = []
            const seq = []
            for (const row of rows) {
              const r = row.getBoundingClientRect()
              if (!(r.height > 0 && r.bottom > b.top + 1 && r.top < b.bottom - 1)) continue
              frame.visibleRows += 1
              if (!first) first = row
              if (probe.trackRows && probe.trackUntil && t <= probe.trackUntil) seq.push({ k: rowKey(row), top: r.top - b.top })
              // 贴边进来的行这一帧可能还没排版（content-visibility: auto 要按相交判相关），
              // 只要求完全落在视口里的行已渲染。
              if (!(r.top >= b.top + 8 && r.bottom <= b.bottom - 8)) continue
              intersecting += 1
              if (!probe.trackRows || !(probe.trackUntil && t <= probe.trackUntil)) continue
              const inner = row.firstElementChild
              if (inner && typeof inner.checkVisibility === 'function' && !inner.checkVisibility({ contentVisibilityAuto: true })) {
                unrendered += 1
                // 占位：被跳过、高度等于估计值（contain-intrinsic-size，缺省 96px）的行。
                // 96px 是虚拟列表给没排版的行用的估计高度（样式里读不到时按它比，±1）。
                const raw = getComputedStyle(inner).containIntrinsicSize || getComputedStyle(row).containIntrinsicSize || ''
                const estimate = Number((raw.match(/(\d+(?:\.\d+)?)px/) ?? [])[1] ?? 96)
                const isPlaceholder = Math.abs(r.height - estimate) <= 1
                if (isPlaceholder) placeholder += 1
                if (skipped.length < 3) {
                  skipped.push({
                    top: Math.round(r.top - b.top),
                    height: Math.round(r.height),
                    estimate: Math.round(estimate),
                    placeholder: isPlaceholder,
                    id: row.dataset.messageId ?? null,
                  })
                }
              }
            }
            frame.intersecting = intersecting
            frame.unrendered = unrendered
            frame.placeholder = placeholder
            // 4b：相邻两帧里都在视口内、且两帧里都相邻的两行，间距变化（行高变化）的极值。
            if (probe.prevSeq) {
              const prevIndex = new Map(probe.prevSeq.map((item, i) => [item.k, i]))
              for (let i = 1; i < seq.length; i++) {
                const a = seq[i - 1]
                const c = seq[i]
                const ia = prevIndex.get(a.k)
                const ic = prevIndex.get(c.k)
                if (ia === undefined || ic === undefined || ic !== ia + 1) continue
                const before = probe.prevSeq[ic].top - probe.prevSeq[ia].top
                const after = c.top - a.top
                const jump = Math.abs(after - before)
                if (jump > (probe.gapWorst ?? 0)) {
                  probe.gapWorst = jump
                  probe.gapAt = { t, jump: Math.round(jump), from: Math.round(before), to: Math.round(after), top: Math.round(a.top) }
                }
              }
            }
            probe.prevSeq = seq
            if (unrendered > 0) frame.skipped = skipped
            if (first) {
              frame.firstId = first.dataset.messageId
              frame.firstTop = first.getBoundingClientRect().top - b.top
            }
            if (probe.watchIds.length) {
              const offsets = {}
              for (const id of probe.watchIds) {
                const row = box.querySelector(`.msg-row[data-message-id="${CSS.escape(id)}"]`)
                if (!row) continue
                offsets[id] = row.getBoundingClientRect().top - b.top
                // 目标行与它后面第二行之间的距离：内容在途中突然位移时这个差会突变。
                let after = row
                for (let step = 0; step < 2; step++) {
                  after = after?.nextElementSibling
                  while (after && !after.classList?.contains('msg-row')) after = after.nextElementSibling
                }
                if (after) frame.tailGap = Math.round(after.getBoundingClientRect().top - row.getBoundingClientRect().top)
              }
              frame.offsets = offsets
            }
            frame.bands = box.querySelectorAll('.msg-gap-band').length
            frame.gapButtons = box.querySelectorAll('.msg-gap-band button').length
            if (probe.collectTurns) {
              const turns = []
              for (const row of box.querySelectorAll('[data-turn-id]')) {
                const r = row.getBoundingClientRect()
                if (r.height > 0 && r.bottom > b.top + 1 && r.top < b.bottom - 1) turns.push(row.dataset.turnId)
              }
              frame.turns = turns
            }
          }
          probe.frames.push(frame)
        }
      }
      requestAnimationFrame(tick)
      if (typeof PerformanceObserver !== 'undefined' && !window.__jumpLongTaskObserver) {
        try {
          window.__jumpLongTaskObserver = new PerformanceObserver((list) => {
            const t = performance.now()
            for (const entry of list.getEntries()) {
              for (const item of window.__jumpProbes) item.longtasks.push({ t, s: entry.startTime, d: entry.duration })
            }
          })
          window.__jumpLongTaskObserver.observe({ type: 'longtask' })
        } catch {
          /* 不支持 longtask 时只用逐帧间隔 */
        }
      }
    },
    { name, watchIds: options.watchIds ?? [], collectTurns: options.collectTurns ?? false, trackRows: options.trackRows ?? false },
  )
}

async function resetProbe(page, name, options = {}) {
  await page.evaluate(
    ({ name, watchIds, collectTurns, trackRows }) => {
      const probe = (window.__jumpProbes ?? []).find((item) => item.name === name)
      if (!probe) throw new Error(`probe ${name} 未安装`)
      probe.writes = []
      probe.wheels = []
      probe.inputs = []
      probe.pointerdowns = []
      probe.frames = []
      probe.longtasks = []
      probe.watchIds = watchIds ?? []
      probe.collectTurns = !!collectTurns
      probe.trackRows = !!trackRows
      probe.prevSeq = null
      probe.gapWorst = 0
      probe.gapAt = null
      probe.trackUntil = 0
    },
    { name, watchIds: options.watchIds ?? [], collectTurns: options.collectTurns ?? false, trackRows: options.trackRows ?? false },
  )
}

/** 等 scrollTop 的写入与位置都静止 quiet 毫秒；还没开始为最后一次点击写 scrollTop 时继续等。 */
async function waitSettled(page, name, { quiet = 500, timeout = 12_000 } = {}) {
  const started = Date.now()
  let lastCount = -1
  let lastTop = null
  let lastAt = Date.now()
  while (Date.now() - started < timeout) {
    const snapshot = await page.evaluate((key) => {
      const probe = (window.__jumpProbes ?? []).find((item) => item.name === key)
      const box = document.querySelector('.chat-scroll')
      const writes = probe?.writes ?? []
      const clicks = probe?.pointerdowns ?? []
      return {
        writes: writes.length,
        lastWrite: writes.length ? writes[writes.length - 1].t : null,
        lastClick: clicks.length ? clicks[clicks.length - 1].t : null,
        top: box ? box.scrollTop : null,
      }
    }, name)
    const now = Date.now()
    // 最后一次点击之后还没写过 scrollTop：跳转还没开始（未加载的目标要先取段），继续等。
    const pending = snapshot.lastClick !== null && (snapshot.lastWrite === null || snapshot.lastWrite < snapshot.lastClick)
    const moved = lastTop !== null && snapshot.top !== null && Math.abs(snapshot.top - lastTop) > 0.5
    if (pending || snapshot.writes !== lastCount || moved) {
      lastCount = snapshot.writes
      lastAt = now
    }
    lastTop = snapshot.top
    if (now - lastAt >= quiet) return { at: await page.evaluate(() => performance.now()), writes: snapshot.writes, top: snapshot.top }
    await sleep(40)
  }
  throw new Error(`跳转在 ${timeout}ms 内没有停住（scrollTop 仍在变，或点击后没有开始跳转）`)
}

/** 一轮开头那一行到对话区顶部的距离。 */
async function measureTurn(page, turnId) {
  return page.evaluate((id) => {
    const box = document.querySelector('.chat-scroll')
    if (!box) return null
    const row = box.querySelector(`[data-turn-id="${CSS.escape(id)}"]`)
    if (!row) return null
    const b = box.getBoundingClientRect()
    const r = row.getBoundingClientRect()
    return {
      offset: r.top - b.top,
      height: r.height,
      top: box.scrollTop,
      maxTop: box.scrollHeight - box.clientHeight,
      client: box.clientHeight,
    }
  }, turnId)
}

/** 跳到目标后等停住并返回落点；目标没挂上时给出明确错误。 */
async function landedTurn(page, name, turnId, options) {
  await waitSettled(page, name, options)
  const landed = await measureTurn(page, turnId)
  assert.ok(landed, `目标轮 ${turnId} 停住后不在 DOM 里`)
  return landed
}

/** 轮次图：展开面板、空闲时把目标轮滚进可点区域，返回该行的中心坐标（等弹簧停下再取）。 */
async function railPoint(page, no) {
  const hit = page.locator('.turn-hit')
  const hb = await hit.boundingBox()
  assert.ok(hb, '轮次条命中区不存在')
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
  let opened = false
  for (let step = 0; step < 25 && !opened; step++) {
    await page.waitForTimeout(100)
    opened = (await page.locator('.turn-rail').getAttribute('data-open')) === 'true'
  }
  assert.ok(opened, '悬停后轮次图没有展开')
  const find = () =>
    page.evaluate((wanted) => {
      const clip = document.querySelector('.turn-clip')?.getBoundingClientRect()
      if (!clip) return null
      for (const item of document.querySelectorAll('.turn-item')) {
        if (item.dataset.turnNo !== String(wanted)) continue
        const r = item.getBoundingClientRect()
        if (r.top < clip.top - 1 || r.bottom > clip.bottom + 1) continue
        if (Number(getComputedStyle(item).opacity) < 0.5) continue
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      }
      return null
    }, no)
  for (let step = 0; step < 420; step++) {
    const point = await find()
    if (point) {
      // 面板滚动带弹簧：等它停下，两次读到同一位置才去点，否则点到的会是滚过去的另一行。
      await page.waitForTimeout(200)
      const settled = await find()
      if (settled && Math.abs(settled.y - point.y) <= 1 && Math.abs(settled.x - point.x) <= 1) return settled
      continue
    }
    const current = Number(await hit.getAttribute('aria-valuenow'))
    await page.mouse.wheel(0, no < current ? -100 : 100)
    await page.waitForTimeout(18)
  }
  throw new Error(`轮次图里滚不到第 ${no} 轮`)
}

async function clickRailTurn(page, no) {
  const point = await railPoint(page, no)
  await page.mouse.click(point.x, point.y)
  await page
    .waitForFunction(
      (wanted) => document.querySelector('.turn-hit')?.getAttribute('aria-valuenow') === String(wanted),
      no,
      { timeout: 3_000 },
    )
    .catch(() => {})
  const selected = await page.locator('.turn-hit').getAttribute('aria-valuenow')
  assert.equal(selected, String(no), `轮次图点击后选中的是第 ${selected} 轮，不是第 ${no} 轮`)
}

/** 会话图：按节点 id 在虚拟列表里滚动找它，返回节点中心；找不到（不在当前渲染范围）返回 null。 */
async function graphPoint(page, turnId) {
  const scroller = page.locator('[data-group="graph"] [data-graph-height]').first()
  await scroller.waitFor({ timeout: 10_000 })
  await page.waitForFunction(
    () => Number(document.querySelector('[data-group="graph"] [data-graph-count]')?.getAttribute('data-graph-count') ?? 0) > 0,
    null,
    { timeout: 15_000 },
  )
  await scroller.evaluate((el) => {
    el.scrollTop = 0
  })
  await page.waitForTimeout(80)
  for (let step = 0; step < 160; step++) {
    const point = await page.evaluate((id) => {
      const root = document.querySelector('[data-group="graph"]')
      if (!root) return null
      const node = root.querySelector(`[data-graph-turn-id="${CSS.escape(id)}"]`)
      if (!node) return null
      const pane = node.closest('[data-graph-height]')
      if (!pane) return null
      const paneRect = pane.getBoundingClientRect()
      const r = node.getBoundingClientRect()
      if (r.top < paneRect.top + 1 || r.bottom > paneRect.bottom - 1) return null
      return { x: r.left + 40, y: r.top + r.height / 2 }
    }, turnId)
    if (point) return point
    const moved = await scroller.evaluate((el) => {
      const before = el.scrollTop
      el.scrollTop = before + el.clientHeight - 30
      return el.scrollTop > before
    })
    if (!moved) break
    await page.waitForTimeout(60)
  }
  return null
}

async function tryClickGraphTurn(page, turnId) {
  const point = await graphPoint(page, turnId)
  if (!point) return false
  await page.mouse.click(point.x, point.y)
  return true
}

/** 一次跳转的时序与过程统计（在页面里算，不搬运逐帧数据）。 */
async function jumpStats(page, name) {
  return page.evaluate((key) => {
    const probe = (window.__jumpProbes ?? []).find((item) => item.name === key)
    if (!probe || probe.writes.length === 0) return { missing: '没有记载到程序写 scrollTop' }
    const pointer = probe.pointerdowns[probe.pointerdowns.length - 1]
    if (!pointer) return { missing: '没有 pointerdown（计时起点）' }
    const own = probe.writes.filter((write) => write.t >= pointer.t - 0.5)
    if (!own.length) return { missing: '点击之后没有程序写 scrollTop' }
    const first = own[0]
    const last = own[own.length - 1]
    // 计时起点：第一次写入之前最近的输入事件（pointerdown / pointerup / click）。
    // 产品在 click 上触发跳转，pointerdown 到 click 之间是测试工具按下到抬起的间隔。
    const inputs = (probe.inputs ?? []).filter((item) => item.t <= first.t + 0.5)
    const click = inputs[inputs.length - 1] ?? pointer
    const before = [...probe.frames].reverse().find((frame) => frame.t <= click.t) ?? probe.frames[0]
    const after = probe.frames.find((frame) => frame.t > last.t) ?? null
    const during = probe.frames.filter((frame) => frame.t >= click.t && frame.t <= (after?.t ?? last.t + 2))
    if (before && during[0] !== before) during.unshift(before)
    if (after && during[during.length - 1] !== after) during.push(after)
    let longest = 0
    let longestAt = 0
    for (let i = 1; i < during.length; i++) {
      const gap = during[i].t - during[i - 1].t
      if (gap > longest) {
        longest = gap
        longestAt = during[i].t
      }
    }
    const direction = Math.sign((last.top ?? 0) - (before?.top ?? 0))
    let reverse = 0
    let reverseAt = null
    for (let i = 1; i < during.length; i++) {
      const prev = during[i - 1].top
      const cur = during[i].top
      if (prev === null || prev === undefined || cur === null || cur === undefined) continue
      const away = direction >= 0 ? prev - cur : cur - prev
      if (away > reverse) {
        reverse = away
        reverseAt = { t: during[i].t, from: prev, to: cur }
      }
    }
    const blankFrames = during.filter(
      (frame) => frame.visibleRows === 0 && frame.bands === 0,
    ).length
    const emptyContentFrames = during.filter((frame) => frame.visibleRows === 0).length
    // 主线程的长任务（≥50ms 才会上报）：与 [点击, 停住] 区间有重叠的，取最长的一个。
    const tasks = (probe.longtasks ?? []).filter((task) => {
      const start = task.s ?? task.t
      return start + task.d >= click.t && start <= last.t + 300
    })
    const longestTask = tasks.reduce((max, task) => Math.max(max, task.d), 0)
    const nextFrame = probe.frames.find((frame) => frame.t > click.t)
    return {
      click: click.t,
      clickKind: click.kind ?? 'pointerdown',
      fromPointerdown: first.t - pointer.t,
      firstWrite: first.t,
      clickToWrite: first.t - click.t,
      firstFrame: nextFrame ? nextFrame.t - click.t : null,
      longestTask,
      longTasks: tasks.length,
      lastWrite: last.t,
      duration: last.t - click.t,
      longest,
      longestAt,
      direction,
      reverse,
      reverseAt,
      blankFrames,
      emptyContentFrames,
      frames: during.length,
      writes: own.length,
      startTop: before?.top ?? null,
      endTop: last.top,
    }
  }, name)
}

/**
 * 跳转途中的画面，按目标在画面上的位置量：目标到落点的距离逐帧怎么走、与视口相交的行有没有
 * 还没渲染的。目标行还没挂载的帧（未加载的轮在取数期间）不计入距离，但挂上之后就要满足。
 * finalOffset 是停住后目标行到对话区顶部的距离（居中的目标就是它居中时的偏移）。
 */
async function flightStats(page, name, finalOffset) {
  return page.evaluate(
    ({ key, finalOffset }) => {
      const probe = (window.__jumpProbes ?? []).find((item) => item.name === key)
      const id = probe.watchIds[0]
      if (!probe.writes.length) return { missing: '没有记载到程序写 scrollTop' }
      const first = probe.writes[0]
      const last = probe.writes[probe.writes.length - 1]
      const inputs = (probe.inputs ?? []).filter((item) => item.t <= first.t + 0.5)
      const start = inputs[inputs.length - 1] ?? probe.pointerdowns[probe.pointerdowns.length - 1]
      if (!start) return { missing: '没有输入事件（计时起点）' }
      const before = [...probe.frames].reverse().find((frame) => frame.t <= start.t) ?? null
      const frames = probe.frames.filter((frame) => frame.t >= start.t && frame.t <= last.t + 400)
      // 起点之前没有采样帧时（重置后立刻点了），用起点之后的第一帧当基准。
      const baseTop = before?.top ?? frames.find((frame) => frame.top !== null)?.top ?? null
      // 滚动位置第一次变化的那一帧。
      let changeAt = null
      let baseId = before?.firstId ?? null
      for (const frame of frames) {
        const movedTop = baseTop !== null && frame.top !== null && Math.abs(frame.top - baseTop) > 0.5
        // 未加载的目标换的是窗口：位置可能一点没变、视口里的内容换了，也算开始。
        const movedContent = baseId !== null && frame.firstId !== undefined && frame.firstId !== baseId
        if (movedTop || movedContent) {
          changeAt = frame.t
          break
        }
        if (baseId === null && frame.firstId !== undefined) baseId = frame.firstId
      }
      const flight = changeAt === null ? [] : frames.filter((frame) => frame.t >= changeAt)
      const series = flight.map((frame) => ({
        t: frame.t,
        top: frame.top,
        offset: frame.offsets && frame.offsets[id] !== undefined ? frame.offsets[id] : null,
        unrendered: frame.unrendered ?? 0,
        placeholder: frame.placeholder ?? 0,
        intersecting: frame.intersecting ?? 0,
      }))
      const known = series.filter((item) => item.offset !== null)
      const distances = known.map((item) => Math.abs(item.offset - finalOffset))
      let violation = null
      for (let i = 1; i < distances.length; i++) {
        if (distances[i] > distances[i - 1] + 2) {
          violation = {
            t: known[i].t,
            from: Math.round(distances[i - 1]),
            to: Math.round(distances[i]),
            offset: Math.round(known[i].offset),
          }
          break
        }
      }
      const unrenderedFrames = series.filter((item) => item.unrendered > 0)
      const moved = last.top !== null && baseTop !== null ? last.top - baseTop : null
      return {
        startKind: start.kind ?? 'pointerdown',
        frames: series.length,
        known: known.length,
        firstDistances: distances.slice(0, 8).map((value) => Math.round(value)),
        firstFrameDistance: distances.length ? Math.round(distances[0]) : null,
        firstOffset: known.length ? Math.round(known[0].offset) : null,
        approach: known.length ? Math.sign(known[0].offset - finalOffset) : null,
        movedUp: moved === null ? null : moved < 0,
        violation,
        worstDistance: distances.length ? Math.round(Math.max(...distances)) : null,
        unrenderedWorst: series.reduce((max, item) => Math.max(max, item.unrendered), 0),
        placeholderWorst: series.reduce((max, item) => Math.max(max, item.placeholder ?? 0), 0),
        placeholderAt: (() => {
          const frame = series.find((item) => (item.placeholder ?? 0) > 0)
          return frame ? { t: frame.t, rows: frame.placeholder } : null
        })(),
        gapWorst: probe.gapWorst ?? 0,
        gapAt: probe.gapAt ?? null,
        skippedFirst: (flight.find((frame) => (frame.unrendered ?? 0) > 0) ?? {}).skipped ?? [],
        tailGapJump: (() => {
          const gaps = flight.map((frame) => frame.tailGap).filter((value) => typeof value === 'number')
          let worst = 0
          for (let i = 1; i < gaps.length; i++) worst = Math.max(worst, Math.abs(gaps[i] - gaps[i - 1]))
          return worst
        })(),
        unrenderedFrames: unrenderedFrames.length,
        unrenderedAt: unrenderedFrames[0] ? { t: unrenderedFrames[0].t, rows: unrenderedFrames[0].unrendered } : null,
        intersectingMin: series.reduce((min, item) => Math.min(min, item.intersecting), Number.POSITIVE_INFINITY),
      }
    },
    { key: name, finalOffset },
  )
}

/** 停住后 holdMs 内目标行的位置极差（CONV-28：2 秒内 ≤1px）。 */
async function holdStats(page, name, fromT, holdMs) {
  const started = await page.evaluate(() => performance.now())
  await page.waitForTimeout(holdMs)
  return page.evaluate(
    ({ key, from, to }) => {
      const probe = (window.__jumpProbes ?? []).find((item) => item.name === key)
      const id = probe.watchIds[0]
      const values = probe.frames
        .filter((frame) => frame.t >= from && frame.t <= to && frame.offsets && frame.offsets[id] !== undefined)
        .map((frame) => frame.offsets[id])
      if (!values.length) return { frames: 0, id }
      return {
        id,
        frames: values.length,
        min: Math.min(...values),
        max: Math.max(...values),
        range: Math.max(...values) - Math.min(...values),
      }
    },
    { key: name, from: started, to: started + holdMs + 200 },
  )
}

/** 滚轮之后没有滚轮的相邻两帧之间，视口首行（同一条消息）的位置变化。 */
async function anchorStats(page, name, fromT) {
  return page.evaluate(
    ({ key, from }) => {
      const probe = (window.__jumpProbes ?? []).find((item) => item.name === key)
      const frames = probe.frames.filter((frame) => frame.t >= from)
      const wheels = probe.wheels.filter((wheel) => wheel.t >= from)
      let worst = 0
      let worstAt = null
      let compared = 0
      let wheelPaused = 0
      for (let i = 1; i < frames.length; i++) {
        const a = frames[i - 1]
        const b = frames[i]
        const wheelBetween = wheels.some((wheel) => wheel.t > a.t && wheel.t <= b.t + 0.5)
        // 滚轮自己的位移可能晚一帧才提交：最近 3 帧内有过滚轮的帧也不算“没有滚轮输入”。
        const back = frames[Math.max(0, i - 3)]
        const from = Math.max(back.t, b.t - 50)
        const wheelRecent = wheels.some((wheel) => wheel.t > from && wheel.t <= b.t + 0.5)
        if (wheelBetween || wheelRecent) {
          wheelPaused += 1
          continue
        }
        if (!a.firstId || a.firstId !== b.firstId) continue
        compared += 1
        const delta = Math.abs((b.firstTop ?? 0) - (a.firstTop ?? 0))
        if (delta > worst) {
          worst = delta
          worstAt = { t: b.t, id: a.firstId, from: a.firstTop, to: b.firstTop }
        }
      }
      return { worst, worstAt, compared, wheelPaused, frames: frames.length, wheels: wheels.length }
    },
    { key: name, from: fromT },
  )
}

/**
 * 只靠滚轮走一段：逐轮的可见集合必须连续、顺序与大纲一致，并且不能出现占位条。
 * direction：-1 向上、1 向下。
 */
async function journeyStats(page, name, fromT, { total, direction, to = null }) {
  return page.evaluate(
    ({ key, from, total, direction, to }) => {
      const probe = (window.__jumpProbes ?? []).find((item) => item.name === key)
      const indexOf = (id) => {
        const match = /^v(\d+)u$/.exec(id ?? '')
        return match ? Number(match[1]) : null
      }
      const frames = probe.frames.filter((frame) => frame.t >= from && (to == null || frame.t <= to) && Array.isArray(frame.turns))
      const wheels = probe.wheels.filter((wheel) => wheel.t >= from).length
      const pointerdowns = probe.pointerdowns.filter((item) => item.t >= from).length
      const observed = new Set()
      let contiguousViolations = 0
      let firstViolation = null
      let orderViolations = 0
      let orderAt = null
      let bandFrames = 0
      let gapButtons = 0
      // 空白帧：视口里没有任何已渲染的消息内容（msg-row）。一轮很长、视口里没有轮开头行是正常的。
      let emptyFrames = 0
      let noTurnStartFrames = 0
      let prevTop = null
      let reachedFirst = false
      let reachedLast = false
      // 接续：窗口里的消息行数一次多出 5 行以上（自动接上了相邻的一段）。
      let attachEvents = 0
      let prevRows = null
      for (const frame of frames) {
        const rows = frame.rows ?? 0
        if (prevRows !== null && rows > prevRows + 5) attachEvents += 1
        if (prevRows === null || rows > prevRows) prevRows = rows
        if ((frame.bands ?? 0) > 0 || (frame.gapButtons ?? 0) > 0) {
          bandFrames += 1
          gapButtons += frame.gapButtons ?? 0
        }
        if ((frame.visibleRows ?? 0) === 0) {
          emptyFrames += 1
          continue
        }
        const indexes = [...new Set(frame.turns.map(indexOf).filter((n) => n !== null))].sort((a, b) => a - b)
        if (indexes.length === 0) {
          noTurnStartFrames += 1
          continue
        }
        for (const n of indexes) observed.add(n)
        if (indexes.includes(1)) reachedFirst = true
        if (indexes.includes(total)) reachedLast = true
        const span = indexes[indexes.length - 1] - indexes[0] + 1
        if (span !== indexes.length) {
          contiguousViolations += 1
          if (!firstViolation) firstViolation = { t: frame.t, from: indexes[0], to: indexes[indexes.length - 1], count: indexes.length }
        }
        if (prevTop !== null) {
          const bad = direction < 0 ? indexes[0] > prevTop : indexes[0] < prevTop
          if (bad) {
            orderViolations += 1
            if (!orderAt) orderAt = { t: frame.t, prev: prevTop, next: indexes[0] }
          }
        }
        prevTop = indexes[0]
      }
      const missing = []
      for (let n = 1; n <= total; n++) if (!observed.has(n)) missing.push(n)
      const seen = [...observed].sort((a, b) => a - b)
      const gaps = []
      for (let n = (seen[0] ?? 1); n <= (seen[seen.length - 1] ?? 0); n++) if (!observed.has(n)) gaps.push(n)
      return {
        frames: frames.length,
        wheels,
        pointerdowns,
        contiguousViolations,
        firstViolation,
        orderViolations,
        orderAt,
        bandFrames,
        gapButtons,
        emptyFrames,
        noTurnStartFrames,
        reachedFirst,
        reachedLast,
        attachEvents,
        missing: missing.slice(0, 20),
        missingCount: missing.length,
        gaps: gaps.slice(0, 20),
        gapsCount: gaps.length,
        observedFirst: [...observed].sort((a, b) => a - b)[0] ?? null,
        observedLast: [...observed].sort((a, b) => a - b).pop() ?? null,
      }
    },
    { key: name, from: fromT, total, direction, to },
  )
}

/** 把对话区直接放到底部（下一次尝试的起点）。 */
async function resetToBottom(page) {
  await page.evaluate(() => {
    const box = document.querySelector('.chat-scroll')
    if (box) box.scrollTop = box.scrollHeight
  })
  await page.waitForTimeout(250)
}

function assertLanding(landed, label) {
  assert.ok(
    landed.offset >= LAND_MIN && landed.offset <= LAND_MAX,
    `${label}：这一轮开头那一行距对话区顶部 ${landed.offset.toFixed(1)}px，应在 ${LAND_MIN}–${LAND_MAX}px`,
  )
}

/**
 * 途中画面（CONV-30 / CONV-32 / CONV-29 共用）：目标到落点的距离逐帧不增（容差 2px）；
 * 远跳与未加载时目标第一次挂上的那一帧距落点 ≤80px、相对落点的方向与来向一致；
 * 途中每一帧与视口相交的消息行都已渲染。
 */
function checkFlight(label, flight, far, problems, approach = null) {
  if (flight.missing) {
    problems.push(`${label}：${flight.missing}`)
    return
  }
  const list = JSON.stringify(flight.firstDistances)
  if (flight.frames < 2 || flight.known < 2) {
    // 4 倍节流下整个跳转只有一两帧，采样量不到过程：只记录。
    console.log(`[CAL-FLIGHT] ${label}：途中可量的帧太少（${flight.frames} 帧，目标挂上 ${flight.known} 帧），跳过途中断言`)
    return
  }
  if (flight.violation) {
    problems.push(
      `${label}：目标到落点的距离往回走了（${flight.violation.from} → ${flight.violation.to}px，${JSON.stringify(flight.violation)}），前 8 帧的距离 ${list}`,
    )
  }
  if (far && flight.firstFrameDistance !== null && flight.firstFrameDistance > 80) {
    problems.push(`${label}：目标第一次挂上的那一帧距落点 ${flight.firstFrameDistance}px（应 ≤80px），前 8 帧的距离 ${list}`)
  }
  if (far && approach !== null && flight.approach !== null && flight.approach !== 0 && flight.approach !== approach) {
    problems.push(
      `${label}：最后一段从反方向进入（${approach < 0 ? '去更早的轮，应从落点上方落下' : '去更晚的轮，应从落点下方升起'}，目标第一次出现在落点${flight.approach < 0 ? '上方' : '下方'}），前 8 帧的距离 ${list}`,
    )
  }
  // 4a：视口里不能有按估计高度占着位、还没渲染的行。
  if (flight.placeholderWorst > 0) {
    problems.push(
      `${label}：途中视口里有 ${flight.placeholderWorst} 行按估计高度占位、还没渲染（第一次在 ${JSON.stringify(flight.placeholderAt)}；被跳过的行 ${JSON.stringify(flight.skippedFirst)}）`,
    )
  }
  // 4b：途中的相邻两帧里，都在视口内且都相邻的两行，间距不能突变。
  if (flight.gapWorst > 2) {
    problems.push(`${label}：途中视口里相邻两行的间距突变 ${flight.gapWorst}px：${JSON.stringify(flight.gapAt)}`)
  }
  console.log(
    `[CAL-FLIGHT] ${label}：占位行最多 ${flight.placeholderWorst}，相邻行间距最大突变 ${flight.gapWorst}px，未渲染行最多 ${flight.unrenderedWorst}，被跳过的行 ${JSON.stringify(flight.skippedFirst)}（仅记录）`,
  )
}

export function register(checks, ctx) {
  const { newPage, openSession } = ctx
  // 与 fbAdjust 相同的注册方式：每条用例一个独立的 1440×900 深色窗口。
  // 用 check(...) 而不是别名，product-check 才能把编号挂到测试名上。
  const check = (name, fn) => checks.push({ name, viewport: 'desktop', context: 'fb-adjust', fn })

  // 已加载的目标（varied）里用于落点比较的轮：远的、近的、行很矮的、行很高的。
  // 都在最后一屏之前，目标之后的内容超过一屏（不会因为滚到底而被夹住）。
  const LAND_TARGETS = [
    { id: 'v15u', label: '远的轮（第 15 轮）' },
    { id: 'v25u', label: '近的轮（第 25 轮，最后一轮）' },
    { id: 'v3u', label: '行很矮的轮（第 3 轮，行 75px）' },
    { id: 'v12u', label: '行很高的轮（第 12 轮，行 570px）' },
  ]

  check('[CONV-28] 跳到一轮：落点贴顶、不同轮相差 ≤2px、轮次图与会话图相同、到位后不回弹', async (page) => {
    await openJumpSession(page, openSession, 'varied', 25)
    await installProbe(page, '__j28')
    // 收集所有不满足项，一次报出来（单条断言只能看到第一处）。
    const problems = []
    const lands = []
    const railOffsets = []
    const graphCompared = []
    for (const target of LAND_TARGETS) {
      // 轮次图的一行
      await resetProbe(page, '__j28', { watchIds: [target.id] })
      await clickRailTurn(page, turnNo(target.id))
      const rail = await landedTurn(page, '__j28', target.id)
      assert.ok(
        rail.top < rail.maxTop - 40,
        `${target.label}：已经滚到底部，落点被夹住（${rail.top.toFixed(0)} / ${rail.maxTop.toFixed(0)}），该轮不适合测落点`,
      )
      // 停住后 2 秒内目标位置变化 ≤1px。
      const hold = await holdStats(page, '__j28', await page.evaluate(() => performance.now()), 2000)
      if (hold.frames <= 30) problems.push(`${target.label}：停住后 2 秒里的采样帧太少（${hold.frames}）`)
      if (hold.range > 1) {
        problems.push(`${target.label}：停住后 2 秒内目标位置变化 ${hold.range.toFixed(1)}px（${hold.min.toFixed(1)} → ${hold.max.toFixed(1)}）`)
      }
      railOffsets.push(rail.offset)
      lands.push({ ...target, via: '轮次图', offset: rail.offset })

      // 会话图的一个节点：图只在当前渲染窗口里给节点，能找的轮都点一遍。
      await page.mouse.move(8, 8)
      await page.waitForTimeout(200)
      await resetProbe(page, '__j28', { watchIds: [target.id] })
      if (await tryClickGraphTurn(page, target.id)) {
        const graph = await landedTurn(page, '__j28', target.id)
        lands.push({ ...target, via: '会话图', offset: graph.offset })
        graphCompared.push(target.id)
        if (Math.abs(graph.offset - rail.offset) > LAND_SPREAD) {
          problems.push(
            `${target.label}：会话图落点 ${graph.offset.toFixed(1)}px 与轮次图 ${rail.offset.toFixed(1)}px 相差 ${Math.abs(graph.offset - rail.offset).toFixed(1)}px（>${LAND_SPREAD}px）`,
          )
        }
      }
    }
    if (graphCompared.length < 3) {
      problems.push(`会话图只比较了 ${graphCompared.length} 个节点（${graphCompared.join('、')}）`)
    }
    const turnSpread = Math.max(...railOffsets) - Math.min(...railOffsets)
    if (turnSpread > LAND_SPREAD) {
      problems.push(
        `不同轮的落点相差 ${turnSpread.toFixed(1)}px：${LAND_TARGETS.map((target, index) => `${target.label} ${railOffsets[index].toFixed(1)}px`).join('；')}`,
      )
    }
    for (const item of lands) {
      if (item.offset < LAND_MIN || item.offset > LAND_MAX) {
        problems.push(`${item.label}（${item.via}）距对话区顶部 ${item.offset.toFixed(1)}px，应在 ${LAND_MIN}–${LAND_MAX}px`)
      }
    }

    // 到位后向上滚：上方的行这时才渲染出真实高度；无滚轮输入的相邻两帧之间，同一行位置变化 ≤2px。
    await page.mouse.move(8, 8)
    await page.waitForTimeout(200)
    await resetProbe(page, '__j28', { watchIds: ['v22u'] })
    await clickRailTurn(page, 22)
    await landedTurn(page, '__j28', 'v22u')
    const from = await page.evaluate(() => performance.now())
    const box = await page.locator(CHAT).boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 14; i++) {
      await page.mouse.wheel(0, -100)
      await page.waitForTimeout(90)
    }
    await page.waitForTimeout(400)
    const anchor = await anchorStats(page, '__j28', from)
    if (anchor.wheels < 10) problems.push(`向上滚的滚轮事件太少：${anchor.wheels}`)
    if (anchor.compared < 20) problems.push(`可比较的无滚轮帧太少：${anchor.compared}`)
    if (anchor.worst > 2) {
      problems.push(`向上滚时同一行在两帧间移动了 ${anchor.worst.toFixed(1)}px：${JSON.stringify(anchor.worstAt)}`)
    }
    assert.equal(
      problems.length,
      0,
      `落点与回弹不满足 CONV-28：\n- ${problems.join('\n- ')}`,
    )
  })

  // 高亮标记沿用现有回归里约定的 `.msg-jump-hit`（当前实现只有「跳转后不应有高亮」的断言，
  // 跳到消息时的短暂高亮还没有出现）；用例需要这个类出现在目标消息行上并在短时间内消失。
  check('[CONV-29] 跳到一条消息：停在对话区中间，并出现短暂高亮', async (page) => {
    await openJumpSession(page, openSession, 'varied', 25)
    await installProbe(page, '__j29')
    await page.keyboard.press('Control+k')
    const input = page.getByRole('textbox', { name: '搜索会话、命令与设置' })
    await input.waitFor({ state: 'visible', timeout: 8_000 })
    await input.fill('跳转定位短语')
    const hit = page.locator('[data-search-hit]').filter({ hasText: '行高差异会话' }).first()
    await hit.waitFor({ state: 'visible', timeout: 12_000 })
    await resetProbe(page, '__j29')
    await hit.click()
    // 跳到 v31a：轮次大纲外的一条消息，落点居中。
    const target = 'v25a1'
    await page.locator(`[data-message-id="${target}"]`).waitFor({ state: 'attached', timeout: 20_000 })
    await waitSettled(page, '__j29')
    const centered = await page.evaluate((id) => {
      const box = document.querySelector('.chat-scroll')
      const row = box?.querySelector(`.msg-row[data-message-id="${CSS.escape(id)}"]`)
      if (!box || !row) return null
      const b = box.getBoundingClientRect()
      const r = row.getBoundingClientRect()
      return {
        offset: r.top + r.height / 2 - (b.top + box.clientHeight / 2),
        height: r.height,
        client: box.clientHeight,
      }
    }, target)
    assert.ok(centered, `目标消息 ${target} 没有挂载`)
    assert.ok(
      centered.height < centered.client - 32,
      `目标消息高 ${centered.height.toFixed(0)}px，视口 ${centered.client}px：行比视口还高，无法按 CONV-29 居中`,
    )
    assert.ok(
      Math.abs(centered.offset) <= 40,
      `目标消息中点距对话区中线 ${centered.offset.toFixed(1)}px（应 ≤40px）`,
    )

    // 高亮：出现（目标行上有 .msg-jump-hit）后在短时间内消失（元素没了，或样子恢复）。
    const readHighlight = () =>
      page.evaluate((id) => {
        const row = document.querySelector(`.msg-row[data-message-id="${CSS.escape(id)}"]`)
        if (!row) return null
        const marked = row.matches('.msg-jump-hit') ? row : row.querySelector('.msg-jump-hit')
        if (!marked) return null
        const style = (el, pseudo) => {
          const s = getComputedStyle(el, pseudo)
          return [s.backgroundColor, s.backgroundImage, s.boxShadow, s.outlineColor, s.outlineWidth, s.opacity, s.color].join('|')
        }
        return { signature: [style(marked), style(marked, '::before'), style(marked, '::after')].join('||') }
      }, target)
    let appeared = null
    const appearStart = Date.now()
    while (Date.now() - appearStart < 1500) {
      appeared = await readHighlight()
      if (appeared) break
      await sleep(30)
    }
    assert.ok(appeared, `跳转后目标消息上一直没有高亮（.msg-jump-hit）`)
    // 等淡入结束再记下高亮时的样子。
    await sleep(180)
    const peak = (await readHighlight()) ?? appeared
    let gone = false
    let last = peak
    const goneStart = Date.now()
    while (Date.now() - goneStart < 4000) {
      last = await readHighlight()
      if (!last || last.signature !== peak.signature) {
        gone = true
        break
      }
      await sleep(50)
    }
    assert.ok(
      gone,
      `高亮出现后 4 秒内没有消失（样式仍是 ${JSON.stringify(last?.signature ?? peak.signature)}）`,
    )

    // 远处的居中目标：同一条搜索入口，跳到第 19 轮第一步那条消息（目标从没渲染过，上方一屏半以内
    // 有第 18 轮一千多像素高的回答行）。途中画面按目标在画面上的位置断言。
    await resetProbe(page, '__j29', { watchIds: ['v19a1'], trackRows: true })
    await page.keyboard.press('Control+k')
    const farInput = page.getByRole('textbox', { name: '搜索会话、命令与设置' })
    await farInput.waitFor({ state: 'visible', timeout: 8_000 })
    await farInput.fill('远处的定位短语')
    const farHit = page.locator('[data-search-hit]').filter({ hasText: '行高差异会话' }).first()
    await farHit.waitFor({ state: 'visible', timeout: 12_000 })
    await farHit.click()
    await page.locator('[data-message-id="v19a1"]').waitFor({ state: 'attached', timeout: 20_000 })
    await waitSettled(page, '__j29')
    const farCentered = await page.evaluate(() => {
      const box = document.querySelector('.chat-scroll')
      const row = box?.querySelector('.msg-row[data-message-id="v19a1"]')
      if (!box || !row) return null
      const b = box.getBoundingClientRect()
      const r = row.getBoundingClientRect()
      return {
        topOffset: r.top - b.top,
        offset: r.top + r.height / 2 - (b.top + box.clientHeight / 2),
        height: r.height,
        client: box.clientHeight,
      }
    })
    assert.ok(farCentered, '远处的居中目标 v19a1 没有挂载')
    assert.ok(
      Math.abs(farCentered.offset) <= 40,
      `远处的居中目标中点距对话区中线 ${farCentered.offset.toFixed(1)}px（应 ≤40px）`,
    )
    const farFlight = await flightStats(page, '__j29', farCentered.topOffset)
    console.log(
      `[CAL29] 远处的居中目标：目标距离前8帧=${JSON.stringify(farFlight.firstDistances)} 未渲染帧=${farFlight.unrenderedFrames}/${farFlight.frames}`,
    )
    const flightProblems = []
    checkFlight('远处的居中目标（第 19 轮）', farFlight, true, flightProblems, -1)
    assert.equal(flightProblems.length, 0, `远处的居中跳转途中画面不满足 CONV-30：\n- ${flightProblems.join('\n- ')}`)
  })

  // 只量应用自己的开销：计时起点之前的最近一个输入事件到第一次程序写滚动位置、跳转期间主线程的
  // 最长任务；途中画面按目标在画面上的位置量（距离逐帧不增、远跳第一帧就在落点附近、方向与来向一致、
  // 相交的行都已渲染）。帧间隔不作断言（无头浏览器的软件光栅、目标那一屏首次布局都算在里面），只打日志。
  check('[CONV-30] 跳转过程：首次写入 ≤50ms（4 倍节流 ≤200ms）、主线程最长任务 <50ms（4 倍节流 ≤200ms）、≤400ms；途中只朝目标移动、换到落点附近、没有未渲染的相交行', async (page) => {
    const attempts = 3
    // 打开会话后立刻跳与空闲 2 秒后再跳各一组：打开后会在空闲时向上补消息，刚打开的那一瞬更忙。
    const scenarios = [
      { id: 'v25u', label: '近（一屏半以内）· 打开后立刻跳', throttle: 1, settle: 0, far: false },
      { id: 'v25u', label: '近（一屏半以内）· 空闲 2 秒后跳', throttle: 1, settle: 2000, far: false },
      { id: 'v25u', label: '近（一屏半以内）· 打开后立刻跳', throttle: 4, settle: 0, far: false },
      { id: 'v8u', label: '远（去更早的轮）', throttle: 1, settle: 700, far: true, approach: -1 },
      { id: 'v20u', via: 'v2u', label: '远（去更晚的轮）', throttle: 1, settle: 700, far: true, approach: 1 },
    ]
    // 每次尝试都重新打开会话：浏览器会把上一轮布局过的行缓存起来，同一会话里连点测不到首跳的开销。
    const fresh = async (settle) => {
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.locator('[aria-label="消息输入框"], button:has-text("新会话")').first().waitFor({ timeout: 25_000 })
      await openJumpSession(page, openSession, 'varied', 25, { settle })
      await installProbe(page, '__j30')
    }
    const problems = []
    for (const scenario of scenarios) {
      const suffix = scenario.throttle > 1 ? `（CPU ${scenario.throttle} 倍节流）` : '（不节流）'
      const results = []
      const cdp = scenario.throttle > 1 ? await page.context().newCDPSession(page) : null
      try {
        if (cdp) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {})
        for (let attempt = 1; attempt <= attempts; attempt++) {
          await fresh(scenario.settle)
          if (cdp) await cdp.send('Emulation.setCPUThrottlingRate', { rate: scenario.throttle })
          // 去更晚的轮：先从线尾跳到更早的第 5 轮，再往下跳到第 19 轮。
          if (scenario.via) {
            await resetProbe(page, '__j30')
            await clickRailTurn(page, turnNo(scenario.via))
            await landedTurn(page, '__j30', scenario.via)
          }
          await resetProbe(page, '__j30', { watchIds: [scenario.id], trackRows: true })
          await clickRailTurn(page, turnNo(scenario.id))
          const landed = await landedTurn(page, '__j30', scenario.id)
          const stats = await jumpStats(page, '__j30')
          const flight = await flightStats(page, '__j30', landed.offset)
          const label = `${scenario.label}${suffix} 第 ${attempt} 次`
          if (stats.missing) {
            problems.push(`${label}：${stats.missing}`)
            continue
          }
          console.log(
            `[CAL30] ${label}: 起于${stats.clickKind} 首次写入=${stats.clickToWrite.toFixed(1)}ms（距 pointerdown ${stats.fromPointerdown.toFixed(1)}ms） 最长任务=${stats.longestTask.toFixed(0)}ms 总时长=${stats.duration.toFixed(0)}ms 落点=${landed.offset.toFixed(1)}px 首帧=${stats.firstFrame === null ? 'null' : stats.firstFrame.toFixed(0)}ms 最长帧=${stats.longest.toFixed(0)}ms 目标距离前8帧=${JSON.stringify(flight.firstDistances)} 未渲染帧=${flight.unrenderedFrames}/${flight.frames}（后四项仅记录）`,
          )
          // 位置类断言：每次都成立。
          if (landed.offset < LAND_MIN || landed.offset > LAND_MAX) {
            problems.push(`${label}：落点 ${landed.offset.toFixed(1)}px，应在 ${LAND_MIN}–${LAND_MAX}px`)
          }
          checkFlight(label, flight, scenario.far, problems, scenario.approach ?? null)
          results.push(stats)
        }
      } finally {
        if (cdp) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {})
      }
      if (results.length === 0) continue
      // 计时类取三次的中位数：冷页第一跳每次重建页面，单次波动大。
      const med = (key) => {
        const values = results.map((item) => item[key]).sort((a, b) => a - b)
        return values[Math.floor(values.length / 2)]
      }
      const numbers = results
        .map((item, index) => `第${index + 1}次 首次写入 ${item.clickToWrite.toFixed(1)}ms（起于${item.clickKind}）/ 最长任务 ${item.longestTask.toFixed(0)}ms / 总时长 ${item.duration.toFixed(0)}ms`)
        .join('，')
      // 输入处理不超过 50ms 才能在 100ms 内给出可见反馈（4 倍节流按 4 倍）。
      const writeLimit = scenario.throttle === 1 ? 50 : 200
      if (med('clickToWrite') > writeLimit) {
        problems.push(`${scenario.label}${suffix}：第一次程序写 scrollTop 距它之前最近的输入事件超过 ${writeLimit}ms：${numbers}`)
      }
      if (scenario.throttle === 1) {
        if (med('longestTask') >= 50) {
          problems.push(`${scenario.label}${suffix}：跳转期间主线程有 ≥50ms 的任务：${numbers}`)
        }
        if (med('duration') > 400) {
          problems.push(`${scenario.label}${suffix}：从点击到最后一次写 scrollTop 超过 400ms：${numbers}`)
        }
      } else if (med('longestTask') > 200) {
        problems.push(`${scenario.label}${suffix}：跳转期间主线程最长任务超过 200ms：${numbers}`)
      }
    }
    assert.equal(problems.length, 0, `跳转过程不满足 CONV-30：\n- ${problems.join('\n- ')}`)
  })

  check('[CONV-31] 跳转途中滚轮立即结束跳转；连点两个目标停在后一个', async (page) => {
    await openJumpSession(page, openSession, 'varied', 25)
    await installProbe(page, '__j31')

    // 途中滚轮：滚轮之后的下一帧起不再有程序写入，视口只按滚轮移动。
    await resetToBottom(page)
    await resetProbe(page, '__j31')
    await clickRailTurn(page, 8)
    await page.waitForTimeout(120)
    const box = await page.locator(CHAT).boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 6; i++) {
      await page.mouse.wheel(0, 120)
      await page.waitForTimeout(70)
    }
    await page.waitForTimeout(500)
    const wheel = await page.evaluate(() => {
      const probe = (window.__jumpProbes ?? []).find((item) => item.name === '__j31')
      const wheels = probe.wheels.filter((item) => item.dy > 0)
      if (!wheels.length) return { missing: '没有滚轮事件' }
      const firstWheel = wheels[0]
      const late = probe.writes.filter((write) => write.t > firstWheel.t)
      const after = probe.frames.filter((frame) => frame.t > firstWheel.t && frame.top !== null)
      return {
        wheels: wheels.length,
        late: late.slice(0, 3),
        lateCount: late.length,
        firstWheel: firstWheel.t,
        topFrom: after[0]?.top ?? null,
        topTo: after[after.length - 1]?.top ?? null,
      }
    })
    if (wheel.missing) assert.fail(wheel.missing)
    assert.equal(
      wheel.lateCount,
      0,
      `滚轮之后仍有 ${wheel.lateCount} 次程序写 scrollTop：${JSON.stringify(wheel.late)}`,
    )
    assert.ok(wheel.topFrom !== null && wheel.topTo !== null, '滚轮后没有采样到滚动位置')
    assert.ok(
      wheel.topTo > wheel.topFrom + 100,
      `滚轮向下后视口没有按滚轮移动：${wheel.topFrom} → ${wheel.topTo}`,
    )

    // 连点两个目标：最终停在后一个（按 CONV-28 的落点），第一个的跳转不再产生写入。
    // 用会话图的两个节点：节点位置不随点击变化，80ms 内的第二次点击才点得准。
    await resetToBottom(page)
    const first = await graphPoint(page, 'v21u')
    const second = await graphPoint(page, 'v23u')
    assert.ok(first && second, `会话图里找不到两个目标节点（${JSON.stringify({ first, second })}）`)
    await resetProbe(page, '__j31', { watchIds: ['v23u'] })
    await page.mouse.click(first.x, first.y)
    await page.waitForTimeout(80)
    await page.mouse.click(second.x, second.y)
    const landed = await landedTurn(page, '__j31', 'v23u')
    assertLanding(landed, '连点两个目标后（后一个：第 27 轮）')
    const stats = await jumpStats(page, '__j31')
    assert.ok(!stats.missing, `连点两个目标：${stats.missing}`)
    // 停住后 600ms 内不再有写入：第一个目标的跳转已经被替换，不会再来纠正。
    const quiet = await page.evaluate(async () => {
      const probe = (window.__jumpProbes ?? []).find((item) => item.name === '__j31')
      const before = probe.writes.length
      await new Promise((resolve) => setTimeout(resolve, 600))
      return { before, after: probe.writes.length }
    })
    assert.equal(quiet.after, quiet.before, `停住后仍有 ${quiet.after - quiet.before} 次程序写 scrollTop（旧跳转没有结束）`)
  })

  check('[CONV-32] 跳到未加载的轮：落点与已加载相同、≤600ms、途中只朝目标移动、换到落点附近、没有未渲染的相交行', async (page) => {
    // 目标轮与从哪一轮跳过去：方向决定最后一段应从哪一侧进入。
    const targets = [
      { id: 'v8u', approach: -1 },
      { id: 'v120u', approach: 1 },
      { id: 'v200u', approach: 1 },
    ]
    const openSessionPage = async () => {
      await openJumpSession(page, openSession, 'varied-huge', 300)
      await installProbe(page, '__j32')
    }
    // 三个目标都在首屏快照（尾部 200 条）之外；每次取到的片段离别的目标足够远，仍是未加载。
    const runUnloaded = async (rate) => {
      const cdp = rate > 1 ? await page.context().newCDPSession(page) : null
      const results = []
      try {
        if (cdp) await cdp.send('Emulation.setCPUThrottlingRate', { rate })
        for (const [index, spec] of targets.entries()) {
          const target = spec.id
          assert.equal(
            await page.locator(`[data-message-id="${target}"]`).count(),
            0,
            `${target} 已经加载，无法再测未加载的跳转${index === 0 ? '（首屏快照不应包含早期轮）' : ''}`,
          )
          await resetProbe(page, '__j32', { watchIds: [target], trackRows: true })
          await clickRailTurn(page, turnNo(target))
          const landed = await landedTurn(page, '__j32', target)
          const stats = await jumpStats(page, '__j32')
          const flight = await flightStats(page, '__j32', landed.offset)
          console.log(`[CAL32] 未加载的第 ${turnNo(target)} 轮${rate > 1 ? '（4 倍节流）' : ''}：目标距离前8帧=${JSON.stringify(flight.firstDistances)} 未渲染帧=${flight.unrenderedFrames}/${flight.frames}`)
          results.push({ target, landed, stats, flight, approach: spec.approach })
        }
      } finally {
        if (cdp) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {})
      }
      return results
    }
    const problems = []
    const checkRun = (results, rate) => {
      const suffix = rate > 1 ? '（CPU 4 倍节流）' : ''
      for (const item of results) {
        const label = `未加载的第 ${turnNo(item.target)} 轮${suffix}`
        if (item.stats.missing) {
          problems.push(`${label}：${item.stats.missing}`)
          continue
        }
        if (item.landed.offset < LAND_MIN || item.landed.offset > LAND_MAX) {
          problems.push(`${label}：落点 ${item.landed.offset.toFixed(1)}px，应在 ${LAND_MIN}–${LAND_MAX}px`)
        }
        if (item.stats.blankFrames > 0) {
          problems.push(`${label}：途中 ${item.stats.blankFrames} 帧既没有消息也没有占位（共 ${item.stats.frames} 帧）`)
        }
        checkFlight(label, item.flight, true, problems, item.approach)
      }
      const offsets = results.filter((item) => !item.stats.missing).map((item) => item.landed.offset)
      if (offsets.length > 1) {
        const spread = Math.max(...offsets) - Math.min(...offsets)
        if (spread > LAND_SPREAD) {
          problems.push(`未加载的轮落点相差 ${spread.toFixed(1)}px：${offsets.map((value) => value.toFixed(1)).join('，')}`)
        }
      }
    }
    const numbersOf = (results) =>
      results
        .map((item) => `${item.target} ${item.stats.duration.toFixed(0)}ms / 最长帧 ${item.stats.longest.toFixed(0)}ms`)
        .join('，')

    await openSessionPage()
    const fast = await runUnloaded(1)
    checkRun(fast, 1)
    const fastNumbers = numbersOf(fast)
    // 帧间隔不作断言（无头浏览器的软件光栅会算进去），只记录；时长按契约 ≤600ms。
    console.log(`[CAL32] 未加载的轮（不节流）：${fastNumbers}`)
    const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
    if (median(fast.map((item) => item.stats.duration)) > 600) {
      problems.push(`未加载的轮：从 pointerdown 到停住三次都超过 600ms：${fastNumbers}`)
    }

    // 与已加载的轮相同：在同一会话里再跳一个已加载的尾部轮。
    await resetToBottom(page)
    await resetProbe(page, '__j32')
    await clickRailTurn(page, 280)
    const loaded = await landedTurn(page, '__j32', 'v280u')
    if (loaded.offset < LAND_MIN || loaded.offset > LAND_MAX) {
      problems.push(`已加载的第 280 轮：落点 ${loaded.offset.toFixed(1)}px，应在 ${LAND_MIN}–${LAND_MAX}px`)
    }
    const withLoaded = [...fast.filter((item) => !item.stats.missing).map((item) => item.landed.offset), loaded.offset]
    const mixedSpread = Math.max(...withLoaded) - Math.min(...withLoaded)
    if (mixedSpread > LAND_SPREAD) {
      problems.push(`未加载与已加载的落点相差 ${mixedSpread.toFixed(1)}px：${withLoaded.map((value) => value.toFixed(1)).join('，')}`)
    }

    // 4 倍节流：重新打开会话（取到的片段被丢弃），三个目标又都未加载。
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('[aria-label="消息输入框"], button:has-text("新会话")').first().waitFor({ timeout: 25_000 })
    await openSessionPage()
    const slow = await runUnloaded(4)
    checkRun(slow, 4)
    console.log(`[CAL32] 未加载的轮（CPU 4 倍节流）：${numbersOf(slow)}`)

    // 打开一个线尾一页很长的会话（25 轮、150 行、总高上万像素、多行长代码）：打开后 1.5 秒内逐帧，
    // 凡是距底 ≤4px 的帧「回到底部」都不能可见（显示量不能按挂载那一刻的位置现算）。
    await installSettleProbe(page)
    const openSince = await page.evaluate(() => performance.now())
    await openSession(page, 'varied')
    await page.locator('[data-turn-id]').first().waitFor({ timeout: 25_000 })
    await page.waitForTimeout(1700)
    const tailFrames = await tailButtonFrames(page, { since: openSince, holdMs: 1500 })
    if (tailFrames.tight < 5) {
      problems.push(`打开会话后 1.5 秒里贴底的帧太少（${tailFrames.tight}/${tailFrames.frames}），测不到「回到底部」的显示量`)
    }
    for (const frame of tailFrames.shownAtEnd) {
      problems.push(
        `打开会话后 ${frame.t}ms 时已贴底（距底 ${frame.dist}px），但「回到底部」可见（opacity ${frame.jump?.op}，pointer-events ${frame.jump?.pe}，挂载 ${frame.rows} 行，scrollHeight ${frame.height} / clientHeight ${frame.client}）`,
      )
    }
    console.log(`[CAL-OPEN] 打开会话：${tailFrames.frames} 帧，贴底 ${tailFrames.tight} 帧（最近 ${tailFrames.minDist}px，首次贴底 ${tailFrames.firstTightAt}ms），按钮可见 ${tailFrames.shownAtEnd.length} 帧`)
    // 300 轮的会话：打开后贴底要跨很多帧才稳定（窗口就在最末端，距底因为远端的估计高度仍然很大）。
    // 这段时间里按钮同样不能出现在界面上。
    await resetSettle(page)
    const hugeSince = await page.evaluate(() => performance.now())
    await openSession(page, 'varied-huge')
    await page.locator('[data-turn-id]').first().waitFor({ timeout: 25_000 })
    await page.waitForTimeout(1700)
    const hugeFrames = await tailButtonFrames(page, { since: hugeSince, holdMs: 1500 })
    if (hugeFrames.frames < 5) problems.push(`打开 300 轮的会话后只采到 ${hugeFrames.frames} 帧，测不到「回到底部」的显示量`)
    for (const frame of hugeFrames.shownAtEnd) {
      problems.push(
        `打开 300 轮的会话后 ${frame.t}ms 时「回到底部」可见（距底 ${frame.dist}px，挂载 ${frame.rows} 行，scrollHeight ${frame.height} / clientHeight ${frame.client}）`,
      )
    }
    const hugeShown = await page.evaluate(() => {
      const jump = document.querySelector('.chat-jump')
      if (!jump) return null
      const style = getComputedStyle(jump)
      return { op: Number(style.opacity), pe: style.pointerEvents, dist: Math.round(document.querySelector('.chat-scroll').scrollHeight - document.querySelector('.chat-scroll').scrollTop - document.querySelector('.chat-scroll').clientHeight) }
    })
    if (hugeShown && hugeShown.op > 0.5 && hugeShown.pe !== 'none') {
      problems.push(`打开 300 轮的会话 1.7 秒后「回到底部」仍可见（距底 ${hugeShown.dist}px）——窗口就在最末端，不该显示`)
    }
    console.log(`[CAL-OPEN] 打开 300 轮的会话：${hugeFrames.frames} 帧，最近距底 ${hugeFrames.minDist}px，按钮可见 ${hugeFrames.shownAtEnd.length} 帧，1.7 秒后 ${JSON.stringify(hugeShown)}`)

    // 从线尾跳到未加载的第 1 轮（工具段并成一行的 32 轮会话，形态按真实会话）：落定那一刻不额外
    // 等待，三处当前轮就是第 1 轮、窗口不在线尾时「回到底部」可见、视口底部被已渲染的行盖满；
    // 之后 1.5 秒内逐帧一直成立。打开就停在线尾时按钮不显示；点「回到底部」回到线尾后也不显示。
    await installSettleProbe(page)
    await openJumpSession(page, openSession, 'jump-tools', 32)
    await checkTailButtonHidden(page, '工具段会话打开时（停在线尾）', problems)
    assert.equal(
      await page.locator('[data-message-id="jt1u"]').count(),
      0,
      '工具段会话的第 1 轮已经加载，测不到从线尾跳到未加载的轮（首屏快照不该包含它）',
    )
    await resetSettle(page, { targetId: 'jt1u' })
    const toolSince = await page.evaluate(() => performance.now())
    await page.mouse.move(8, 8)
    await page.waitForTimeout(200)
    await page.locator('.turn-hit').focus()
    await page.keyboard.press('Home')
    await page.locator('[data-turn-id="jt1u"]').waitFor({ state: 'attached', timeout: 25_000 })
    await checkSettle(page, {
      since: toolSince,
      turn: 1,
      total: 32,
      targetId: 'jt1u',
      label: '工具段会话从线尾跳到第 1 轮',
      problems,
    })
    // 点界面的「回到底部」：回到线尾后按钮不显示。
    const backButton = page.getByRole('button', { name: '回到底部' }).first()
    if (!(await backButton.count())) problems.push('工具段会话：界面上没有「回到底部」按钮')
    else {
      await resetSettle(page)
      await backButton.click()
      await waitQuiet(page)
      await page.waitForTimeout(400)
      await checkTailButtonHidden(page, '工具段会话点「回到底部」后', problems)
    }
    assert.equal(problems.length, 0, `未加载的跳转不满足 CONV-32：\n- ${problems.join('\n- ')}`)
  })

  // 口径：空白帧 = 视口里没有任何已渲染的消息内容（不是「没有轮的开头行」，一轮很长时后者是正常的）；
  // 滚轮按人的速度（每 16ms 一次、每次 200px），滚到两端为止（每段总时长上限 90 秒）；
  // 窗口边缘还没接上时暂时不动允许，8 秒不动才算自动接上没有发生；接上的帧里同一行位移 ≤2px
  // （滚轮自己的位移可能晚一帧提交，最近 50ms 有过滚轮的帧不算“没有滚轮输入”）。
  check('[CONV-33] 跳到早期的轮后只用滚轮滚到两端：接上、顺序连续、没有占位条，回到底部到线尾', async (page) => {
    await openJumpSession(page, openSession, 'varied-huge', 300)
    await installProbe(page, '__j33', { collectTurns: true, watchIds: [] })

    // 跳到早期的轮：轮次条 Home 到第 1 轮，再逐轮到第 20 轮（只用界面输入，不点占位条）。
    await page.locator('.turn-hit').focus()
    await page.keyboard.press('Home')
    await page.locator('[data-turn-id="v1u"]').waitFor({ state: 'attached', timeout: 25_000 })
    await waitSettled(page, '__j33', { quiet: 700, timeout: 20_000 })
    for (let i = 0; i < 19; i++) {
      await page.keyboard.press('ArrowDown')
      await page.waitForTimeout(30)
    }
    await page.locator('[data-turn-id="v20u"]').waitFor({ state: 'attached', timeout: 25_000 })
    await waitSettled(page, '__j33', { quiet: 700, timeout: 20_000 })
    assert.ok(await measureTurn(page, 'v20u'), '跳转后第 20 轮不在 DOM 里')

    const box = await page.locator(CHAT).boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)

    const problems = []
    // 单靠滚轮走一段，滚到目标为止（总时长上限 90 秒），不是固定次数。
    // 速度按人：每 16ms 一次滚轮、每次 200px（约 12 500px/s，已经是很快的连续滚动）。
    // 到了窗口边缘、下一段还没接上时滚轮暂时不动是允许的；8 秒还不动才算自动接上没有发生。
    const walk = async (direction, atGoal) => {
      const deadline = Date.now() + 90_000
      let lastTop = null
      let lastMoveAt = Date.now()
      let count = 0
      let stalled = false
      while (Date.now() < deadline) {
        if (await atGoal()) break
        const top = await page.evaluate(() => document.querySelector('.chat-scroll')?.scrollTop ?? null)
        const now = Date.now()
        if (top === null || top !== lastTop) lastMoveAt = now
        lastTop = top
        if (now - lastMoveAt > 8_000) {
          stalled = true
          break
        }
        const started = Date.now()
        await page.mouse.wheel(0, direction * 200)
        count += 1
        const rest = 16 - (Date.now() - started)
        if (rest > 0) await sleep(rest)
      }
      return { count, stalled }
    }

    // 向上：一路滚到第 1 轮。
    await resetProbe(page, '__j33', { collectTurns: true })
    const upFrom = await page.evaluate(() => performance.now())
    const upStartedAt = Date.now()
    const upWalk = await walk(-1, () =>
      page.evaluate(() => {
        const el = document.querySelector('.chat-scroll')
        return !!el && el.scrollTop <= 2 && !!document.querySelector('[data-turn-id="v1u"]')
      }),
    )
    await page.waitForTimeout(500)
    const up = await journeyStats(page, '__j33', upFrom, { total: 300, direction: -1 })
    if (!up.reachedFirst) {
      problems.push(`向上滚没有到达第 1 轮（滚轮 ${upWalk.count} 次、${Math.round((Date.now() - upStartedAt) / 1000)}s，停在可见轮 ${up.observedFirst}–${up.observedLast}${upWalk.stalled ? '，8 秒滚不动' : '，90 秒用完没到'}）`)
    }
    if (up.pointerdowns > 0) problems.push(`向上滚的途中出现了 ${up.pointerdowns} 次点击`)
    if (up.contiguousViolations > 0) {
      problems.push(`向上滚时视口里的轮不连续 ${up.contiguousViolations} 帧：${JSON.stringify(up.firstViolation)}`)
    }
    if (up.orderViolations > 0) {
      problems.push(`向上滚时轮的顺序与大纲不一致 ${up.orderViolations} 帧：${JSON.stringify(up.orderAt)}`)
    }
    if (up.gapButtons > 0) {
      problems.push(`向上滚时出现 ${up.gapButtons} 个需要点击才继续的占位条按钮（${up.bandFrames} 帧带占位条）`)
    }
    if (up.emptyFrames > 0) problems.push(`向上滚时 ${up.emptyFrames} 帧视口里没有任何已渲染的消息内容（空白帧，共 ${up.frames} 帧）`)

    // 向下：滚轮滚过至少 4 次接续（或至少 40 轮，取先到者），每一步经过的轮与大纲一致、没有缺漏；
    // 再用界面的「回到底部」到线尾。第 20 轮到第 300 轮按真实高度约 90 万像素，滚轮滚不完。
    await resetProbe(page, '__j33', { collectTurns: true })
    const downFrom = await page.evaluate(() => performance.now())
    const downStartedAt = Date.now()
    // 向上那一趟已经滚到第 1 轮，向下的起点就是第 1 轮。
    const START_TURN = 1
    const progress = () =>
      page.evaluate((from) => {
        const probe = (window.__jumpProbes ?? []).find((item) => item.name === '__j33')
        const frames = probe.frames.filter((frame) => frame.t >= from)
        let attachEvents = 0
        let prevRows = null
        const turns = new Set()
        for (const frame of frames) {
          const rows = frame.rows ?? 0
          if (prevRows !== null && rows > prevRows + 5) attachEvents += 1
          if (prevRows === null || rows > prevRows) prevRows = rows
          for (const id of frame.turns ?? []) {
            const match = /^v(\d+)u$/.exec(id)
            if (match) turns.add(Number(match[1]))
          }
        }
        const seen = [...turns].sort((a, b) => a - b)
        return {
          attachEvents,
          lastTurn: seen[seen.length - 1] ?? null,
          top: document.querySelector('.chat-scroll')?.scrollTop ?? null,
        }
      }, downFrom)

    let state = await progress()
    let lastTop = null
    let lastMoveAt = Date.now()
    let downCount = 0
    let downStalled = false
    const downDeadline = Date.now() + 90_000
    while (Date.now() < downDeadline) {
      if (state.attachEvents >= 4) break
      if (state.lastTurn !== null && state.lastTurn - START_TURN >= 40) break
      if (state.top !== null && state.top !== lastTop) lastMoveAt = Date.now()
      lastTop = state.top
      if (Date.now() - lastMoveAt > 8_000) {
        downStalled = true
        break
      }
      for (let i = 0; i < 4; i++) {
        const started = Date.now()
        await page.mouse.wheel(0, 200)
        downCount += 1
        const rest = 16 - (Date.now() - started)
        if (rest > 0) await sleep(rest)
      }
      // 每 4 次滚轮停一下：滚轮的提交延迟是 3 帧，连续滚时没有“没有滚轮输入”的帧可比。
      await sleep(140)
      state = await progress()
    }
    const downEnd = await page.evaluate(() => performance.now())
    await page.waitForTimeout(400)
    const down = await journeyStats(page, '__j33', downFrom, { total: 300, direction: 1, to: downEnd })
    console.log(`[CAL33] 向下：滚轮 ${downCount} 次 / ${Math.round((Date.now() - downStartedAt) / 1000)}s，接续 ${down.attachEvents} 次，可见轮 ${down.observedFirst}–${down.observedLast}，帧 ${down.frames}`)
    const passedTurns = down.observedLast === null ? 0 : down.observedLast - START_TURN
    const downSeconds = Math.round((Date.now() - downStartedAt) / 1000)
    if (down.attachEvents < 4 && passedTurns < 40) {
      problems.push(
        `向下滚既没有 4 次接续，也没有滚过 40 轮（滚轮 ${downCount} 次、${downSeconds}s，接续 ${down.attachEvents} 次，可见轮 ${down.observedFirst}–${down.observedLast}${downStalled ? '，8 秒滚不动' : ''}）`,
      )
    }
    if (down.pointerdowns > 0) problems.push(`向下滚的途中出现了 ${down.pointerdowns} 次点击`)
    if (down.contiguousViolations > 0) {
      problems.push(`向下滚时视口里的轮不连续 ${down.contiguousViolations} 帧：${JSON.stringify(down.firstViolation)}`)
    }
    if (down.orderViolations > 0) {
      problems.push(`向下滚时轮的顺序与大纲不一致 ${down.orderViolations} 帧：${JSON.stringify(down.orderAt)}`)
    }
    if (down.gapButtons > 0) {
      problems.push(`向下滚时出现 ${down.gapButtons} 个需要点击才继续的占位条按钮（${down.bandFrames} 帧带占位条）`)
    }
    if (down.emptyFrames > 0) problems.push(`向下滚时 ${down.emptyFrames} 帧视口里没有任何已渲染的消息内容（空白帧，共 ${down.frames} 帧）`)
    if (down.gapsCount > 0) {
      problems.push(`向下滚时在第 ${down.observedFirst}–${down.observedLast} 轮之间跳过了 ${down.gapsCount} 轮：${down.gaps.join('、')}`)
    }

    // 界面的「回到底部」到线尾：距底部 0、最后一条消息可见、三处当前轮指示是最后一轮，此后贴底。
    // 不断言最后一轮开头在视口里：这一轮的回答比视口高时它必然在视口上方。
    const toBottom = page.locator('.chat-jump')
    if ((await toBottom.count()) === 0) {
      problems.push('离开底部后界面上没有「回到底部」入口')
    } else {
      await toBottom.click()
      const reached = await page
        .waitForFunction(
          () => {
            const el = document.querySelector('.chat-scroll')
            return !!el && el.scrollHeight - el.scrollTop - el.clientHeight <= 1
          },
          null,
          { timeout: 20_000 },
        )
        .then(() => true)
        .catch(() => false)
      if (!reached) problems.push('点「回到底部」后 20 秒内没有滚到线尾')
      await page.waitForTimeout(600)
      const tail = await page.evaluate(() => {
        const el = document.querySelector('.chat-scroll')
        const last = document.querySelector('.msg-row[data-message-id="v300a"]')
        const b = el?.getBoundingClientRect()
        const r = last?.getBoundingClientRect()
        return {
          distance: el ? el.scrollHeight - el.scrollTop - el.clientHeight : null,
          lastVisible: !!b && !!r && r.bottom > b.top + 1 && r.top < b.bottom - 1,
        }
      })
      if (tail.distance === null || tail.distance > 1) {
        problems.push(`点「回到底部」后距底部 ${tail.distance === null ? 'null' : tail.distance.toFixed(1)}px（应贴底）`)
      }
      if (!tail.lastVisible) problems.push('点「回到底部」后最后一条消息不在视口里')
      await page.evaluate(() => {
        const list = document.querySelector('[data-group="graph"] [data-graph-height]')
        if (list) list.scrollTop = list.scrollHeight
      })
      await page.waitForTimeout(400)
      const indicators = await page.evaluate(() => {
        const countText = document.querySelector('.turn-count')?.textContent ?? ''
        const railNow = document.querySelector('.turn-hit')?.getAttribute('aria-valuenow') ?? null
        const graphActive = [...document.querySelectorAll('[data-group="graph"] [data-graph-turn-id][data-active="true"]')].map(
          (el) => el.dataset.graphTurnId ?? el.getAttribute('data-graph-turn-id'),
        )
        const graphNodes = document.querySelectorAll('[data-group="graph"] [data-graph-turn-id]').length
        return { countText, railNow, graphActive, graphNodes }
      })
      if (!/第\s*300\s*\/\s*300\s*轮/.test(indicators.countText)) {
        problems.push(`点「回到底部」后顶栏不是第 300 / 300 轮（${JSON.stringify(indicators.countText)}）`)
      }
      if (indicators.railNow !== '300') {
        problems.push(`点「回到底部」后轮次图当前行是 ${indicators.railNow}，期望第 300 轮`)
      }
      if (indicators.graphNodes > 0 && indicators.graphActive.length > 0 && indicators.graphActive[0] !== 'v300u') {
        problems.push(`点「回到底部」后会话图高亮是 ${indicators.graphActive.join('、') || '空'}，期望 v300u`)
      }
      const distances = []
      for (let i = 0; i < 4; i++) {
        await page.waitForTimeout(250)
        distances.push(
          await page.evaluate(() => {
            const el = document.querySelector('.chat-scroll')
            return el ? el.scrollHeight - el.scrollTop - el.clientHeight : null
          }),
        )
      }
      if (distances.some((value) => value === null || value > 1)) {
        problems.push(
          `点「回到底部」后没有贴底：距底部 ${distances.map((value) => (value === null ? 'null' : value.toFixed(0))).join(', ')}px`,
        )
      }
    }

    assert.equal(problems.length, 0, `只用滚轮滚动不满足 CONV-33：\n- ${problems.join('\n- ')}`)
  })
}
