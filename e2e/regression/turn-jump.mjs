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
 * 视口 1440×900。
 */
import assert from 'node:assert/strict'
import { sleep } from './lib/common.mjs'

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
async function openJumpSession(page, openSession, id, total) {
  await openSession(page, id)
  await page.waitForFunction(
    (count) => new RegExp(`第\\s*\\d+\\s*/\\s*${count}\\s*轮`).test(document.querySelector('.turn-count')?.textContent ?? ''),
    total,
    { timeout: 25_000 },
  )
  // 首次挂载会异步给代码块上高亮：等它落定，避免把初始渲染算进跳转的帧。
  await page.waitForTimeout(700)
}

/** 插桩：程序写 scrollTop、滚轮、pointerdown、每帧位置与视口内的轮。只装一次。 */
async function installProbe(page, name, options = {}) {
  await page.evaluate(
    ({ name, watchIds, collectTurns }) => {
      const probes = (window.__jumpProbes = window.__jumpProbes ?? [])
      let probe = probes.find((item) => item.name === name)
      if (!probe) {
        probe = { name, on: true, watchIds: [], collectTurns: false, writes: [], wheels: [], pointerdowns: [], frames: [], longtasks: [] }
        probes.push(probe)
      }
      probe.watchIds = watchIds ?? []
      probe.collectTurns = !!collectTurns
      probe.writes = []
      probe.wheels = []
      probe.pointerdowns = []
      probe.frames = []
      probe.longtasks = []
      if (window.__jumpProbePatched) return
      window.__jumpProbePatched = true
      const isChat = (el) => !!el && el.classList && el.classList.contains('chat-scroll')
      const pushWrite = (kind, el, value) => {
        const t = performance.now()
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
      document.addEventListener(
        'pointerdown',
        (event) => {
          const t = performance.now()
          for (const item of window.__jumpProbes) item.pointerdowns.push({ t, x: event.clientX, y: event.clientY })
        },
        true,
      )
      document.addEventListener(
        'wheel',
        (event) => {
          const t = performance.now()
          for (const item of window.__jumpProbes) item.wheels.push({ t, dy: event.deltaY })
        },
        { capture: true, passive: true },
      )
      const tick = () => {
        requestAnimationFrame(tick)
        const t = performance.now()
        const box = document.querySelector('.chat-scroll')
        for (const probe of window.__jumpProbes) {
          const frame = { t, top: null, visibleRows: 0, bands: 0, gapButtons: 0 }
          if (box) {
            const b = box.getBoundingClientRect()
            frame.top = box.scrollTop
            frame.client = box.clientHeight
            frame.height = box.scrollHeight
            const rows = box.querySelectorAll('.msg-row[data-message-id]')
            let first = null
            for (const row of rows) {
              const r = row.getBoundingClientRect()
              if (!(r.height > 0 && r.bottom > b.top + 1 && r.top < b.bottom - 1)) continue
              frame.visibleRows += 1
              if (!first) first = row
            }
            if (first) {
              frame.firstId = first.dataset.messageId
              frame.firstTop = first.getBoundingClientRect().top - b.top
            }
            if (probe.watchIds.length) {
              const offsets = {}
              for (const id of probe.watchIds) {
                const row = box.querySelector(`.msg-row[data-message-id="${CSS.escape(id)}"]`)
                if (row) offsets[id] = row.getBoundingClientRect().top - b.top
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
      if (typeof PerformanceObserver !== 'undefined') {
        try {
          const observer = new PerformanceObserver((list) => {
            const t = performance.now()
            for (const entry of list.getEntries()) {
              for (const item of window.__jumpProbes) item.longtasks.push({ t, d: entry.duration })
            }
          })
          observer.observe({ type: 'longtask' })
        } catch {
          /* 不支持 longtask 时只用逐帧间隔 */
        }
      }
    },
    { name, watchIds: options.watchIds ?? [], collectTurns: options.collectTurns ?? false },
  )
}

async function resetProbe(page, name, options = {}) {
  await page.evaluate(
    ({ name, watchIds, collectTurns }) => {
      const probe = (window.__jumpProbes ?? []).find((item) => item.name === name)
      if (!probe) throw new Error(`probe ${name} 未安装`)
      probe.writes = []
      probe.wheels = []
      probe.pointerdowns = []
      probe.frames = []
      probe.longtasks = []
      probe.watchIds = watchIds ?? []
      probe.collectTurns = !!collectTurns
    },
    { name, watchIds: options.watchIds ?? [], collectTurns: options.collectTurns ?? false },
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
  await page.waitForTimeout(420)
  assert.equal(await page.locator('.turn-rail').getAttribute('data-open'), 'true', '悬停后轮次图没有展开')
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
    const first = probe.writes[0]
    const last = probe.writes[probe.writes.length - 1]
    const clicks = probe.pointerdowns.filter((item) => item.t <= first.t + 1)
    const click = clicks[clicks.length - 1] ?? probe.pointerdowns[0]
    if (!click) return { missing: '没有 pointerdown（计时起点）' }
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
    return {
      click: click.t,
      firstWrite: first.t,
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
      writes: probe.writes.length,
      startTop: before?.top ?? null,
      endTop: last.top,
    }
  }, name)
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
        if (wheelBetween) {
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
async function journeyStats(page, name, fromT, { total, direction }) {
  return page.evaluate(
    ({ key, from, total, direction }) => {
      const probe = (window.__jumpProbes ?? []).find((item) => item.name === key)
      const indexOf = (id) => {
        const match = /^v(\d+)u$/.exec(id ?? '')
        return match ? Number(match[1]) : null
      }
      const frames = probe.frames.filter((frame) => frame.t >= from && Array.isArray(frame.turns))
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
      for (const frame of frames) {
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
        missing: missing.slice(0, 20),
        missingCount: missing.length,
        observedFirst: [...observed].sort((a, b) => a - b)[0] ?? null,
        observedLast: [...observed].sort((a, b) => a - b).pop() ?? null,
      }
    },
    { key: name, from: fromT, total, direction },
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
  })

  check('[CONV-30] 跳转过程：已加载的目标 ≤400ms、最长帧 ≤50ms（4 倍节流 ≤200ms）、单调且无空白', async (page) => {
    const attempts = 3
    const scenarios = [
      { id: 'v25u', label: '近（一屏半以内）', throttle: 1 },
      { id: 'v15u', label: '远', throttle: 1 },
      { id: 'v25u', label: '近（一屏半以内）', throttle: 4 },
      { id: 'v15u', label: '远', throttle: 4 },
    ]
    // 每次尝试都重新打开会话：浏览器会把上一次强制渲染过的行的布局缓存起来，
    // 同一会话里连点同一个目标测不到首跳的布局开销。
    const fresh = async () => {
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.locator('[aria-label="消息输入框"], button:has-text("新会话")').first().waitFor({ timeout: 25_000 })
      await openJumpSession(page, openSession, 'varied', 25)
      await installProbe(page, '__j30')
    }
    const problems = []
    for (const scenario of scenarios) {
      const results = []
      const cdp = scenario.throttle > 1 ? await page.context().newCDPSession(page) : null
      try {
        if (cdp) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {})
        for (let attempt = 1; attempt <= attempts; attempt++) {
          await fresh()
          if (cdp) await cdp.send('Emulation.setCPUThrottlingRate', { rate: scenario.throttle })
          await resetToBottom(page)
          await resetProbe(page, '__j30')
          await clickRailTurn(page, turnNo(scenario.id))
          const landed = await landedTurn(page, '__j30', scenario.id)
          const stats = await jumpStats(page, '__j30')
          const label = `${scenario.label}${scenario.throttle > 1 ? '（4 倍节流）' : ''} 第 ${attempt} 次`
          if (stats.missing) {
            problems.push(`${label}：${stats.missing}`)
            continue
          }
          // 位置类断言：每次都成立。
          if (landed.offset < LAND_MIN || landed.offset > LAND_MAX) {
            problems.push(`${label}：落点 ${landed.offset.toFixed(1)}px，应在 ${LAND_MIN}–${LAND_MAX}px`)
          }
          if (stats.reverse > 1) {
            problems.push(`${label}：途中 scrollTop 朝反方向移动了 ${stats.reverse.toFixed(1)}px（${JSON.stringify(stats.reverseAt)}）`)
          }
          if (stats.blankFrames > 0) {
            problems.push(`${label}：途中 ${stats.blankFrames} 帧视口里没有消息内容（共 ${stats.frames} 帧）`)
          }
          results.push(stats)
        }
      } finally {
        if (cdp) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {})
      }
      if (results.length === 0) continue
      const durations = results.map((item) => item.duration)
      const longest = results.map((item) => item.longest)
      const numbers = results
        .map((item, index) => `第${index + 1}次 ${item.duration.toFixed(0)}ms / 最长帧 ${item.longest.toFixed(0)}ms`)
        .join('，')
      if (scenario.throttle === 1) {
        if (Math.min(...longest) > 50) {
          problems.push(`${scenario.label}（不节流）：途中最长帧三次都超过 50ms：${numbers}`)
        }
        if (Math.min(...durations) > 400) {
          problems.push(`${scenario.label}（不节流）：从 pointerdown 到最后一次写 scrollTop 三次都超过 400ms：${numbers}`)
        }
      } else if (Math.min(...longest) > 200) {
        problems.push(`${scenario.label}（CPU ${scenario.throttle} 倍节流）：途中最长帧三次都超过 200ms：${numbers}`)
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

  check('[CONV-32] 跳到未加载的轮：落点与已加载相同、≤600ms、最长帧 1×≤100ms / 4×≤400ms、无空白帧', async (page) => {
    const targets = ['v8u', 'v120u', 'v200u']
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
        for (const [index, target] of targets.entries()) {
          assert.equal(
            await page.locator(`[data-message-id="${target}"]`).count(),
            0,
            `${target} 已经加载，无法再测未加载的跳转${index === 0 ? '（首屏快照不应包含早期轮）' : ''}`,
          )
          await resetProbe(page, '__j32')
          await clickRailTurn(page, turnNo(target))
          const landed = await landedTurn(page, '__j32', target)
          const stats = await jumpStats(page, '__j32')
          results.push({ target, landed, stats })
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
    if (Math.min(...fast.map((item) => item.stats.longest)) > 100) {
      problems.push(`未加载的轮（不节流）：从 pointerdown 到停住的最长帧三次都超过 100ms：${fastNumbers}`)
    }
    if (Math.min(...fast.map((item) => item.stats.duration)) > 600) {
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
    const slowNumbers = numbersOf(slow)
    if (Math.min(...slow.map((item) => item.stats.longest)) > 400) {
      problems.push(`未加载的轮（CPU 4 倍节流）：从 pointerdown 到停住的最长帧三次都超过 400ms：${slowNumbers}`)
    }
    assert.equal(problems.length, 0, `未加载的跳转不满足 CONV-32：\n- ${problems.join('\n- ')}`)
  })

  // 口径：空白帧 = 视口里没有任何已渲染的消息内容（不是「没有轮的开头行」，一轮很长时后者是正常的）；
  // 滚轮按人的速度（每 16ms 一次、每次 200px），滚到两端为止（每段总时长上限 90 秒）；
  // 窗口边缘还没接上时暂时不动允许，8 秒不动才算自动接上没有发生；接上的帧里同一行位移 ≤2px。
  check('[CONV-33] 跳到早期的轮后只用滚轮滚到两端：自动接上、顺序连续、没有占位条', async (page) => {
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

    // 向下：一路滚到最后一轮。
    await resetProbe(page, '__j33', { collectTurns: true })
    const downFrom = await page.evaluate(() => performance.now())
    const downStartedAt = Date.now()
    const downWalk = await walk(1, () =>
      page.evaluate(() => {
        const el = document.querySelector('.chat-scroll')
        if (!el) return false
        const last = document.querySelector('[data-turn-id="v300u"]')
        if (!last) return false
        const b = el.getBoundingClientRect()
        const r = last.getBoundingClientRect()
        return r.bottom > b.top + 1 && r.top < b.bottom - 1 && el.scrollTop + el.clientHeight >= el.scrollHeight - 4
      }),
    )
    await page.waitForTimeout(500)
    const down = await journeyStats(page, '__j33', downFrom, { total: 300, direction: 1 })
    if (!down.reachedLast) {
      problems.push(`向下滚没有到达最后一轮（滚轮 ${downWalk.count} 次、${Math.round((Date.now() - downStartedAt) / 1000)}s，停在可见轮 ${down.observedFirst}–${down.observedLast}${downWalk.stalled ? '，8 秒滚不动' : '，90 秒用完没到'}）`)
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
    if (down.missingCount > 0) problems.push(`向下滚时跳过了 ${down.missingCount} 轮：${down.missing.join('、')}`)
    const anchor = await anchorStats(page, '__j33', downFrom)
    if (anchor.compared < 30) {
      problems.push(`向下滚时无滚轮的可比较帧太少：${anchor.compared}`)
    } else if (anchor.worst > 2) {
      problems.push(`向下滚时同一行在两帧间移动了 ${anchor.worst.toFixed(1)}px（内容接上时视口跳了）：${JSON.stringify(anchor.worstAt)}`)
    }
    assert.equal(problems.length, 0, `只用滚轮滚动不满足 CONV-33：\n- ${problems.join('\n- ')}`)
  })
}
