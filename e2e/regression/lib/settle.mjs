/**
 * 跳转落定那一刻与之后 1.5 秒的界面状态（CONV-32、CONV-34、TREE-33 共用）。
 *
 * 「落定」= scrollTop 不再被程序写入的第一帧：探针包一层 `.chat-scroll` 的 scrollTop
 * setter（以及 scrollTo / scrollBy），逐帧记下 top、距底部、挂载的行数、最后一条与视口
 * 相交的行的底边、顶栏计数、轮次图当前行、会话图高亮、「回到底部」的 opacity /
 * pointer-events / 尺寸。
 *
 * 三种断言（普通会话与只读视图相同）：
 * 1. 三处当前轮是目标轮；
 * 2. 窗口不在线尾时「回到底部」在界面上可见（opacity 1、可点、有尺寸），在线尾时不显示；
 * 3. 窗口不在线尾时视口底部被已渲染的行盖满（最后一条与视口相交的行的底边不低于视口底边
 *    2px 以上）。
 */

const COUNT_RE = /第\s*(\d+)\s*\/\s*(\d+)\s*轮/

export async function installSettleProbe(page) {
  await page.evaluate(() => {
    if (window.__settleProbe && window.__settleProbe.on) return
    // active：只在用例要判的那几秒里采样（一直在采样加上每帧读样式会把页面主线程占满）。
    const state = (window.__settleProbe = { on: true, active: true, writes: [], frames: [], last: 0 })
    const isChat = (el) => !!el && el.classList && el.classList.contains('chat-scroll')
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
    const originalSet = desc.set
    Object.defineProperty(Element.prototype, 'scrollTop', {
      configurable: true,
      get: desc.get,
      set(value) {
        if (isChat(this)) state.writes.push(performance.now())
        originalSet.call(this, value)
      },
    })
    for (const method of ['scrollTo', 'scrollBy']) {
      const original = Element.prototype[method]
      if (typeof original !== 'function') continue
      Element.prototype[method] = function (...args) {
        if (isChat(this)) state.writes.push(performance.now())
        return original.apply(this, args)
      }
    }
    const sample = () => {
      const t = performance.now()
      const box = document.querySelector('.chat-scroll')
      const frame = { t }
      if (box) {
        const b = box.getBoundingClientRect()
        frame.top = box.scrollTop
        frame.height = box.scrollHeight
        frame.client = box.clientHeight
        frame.dist = frame.height - box.scrollTop - box.clientHeight
        if (state.targetId) {
          const row = box.querySelector(`[data-turn-id="${CSS.escape(state.targetId)}"]`)
          frame.targetTop = row ? Math.round(row.getBoundingClientRect().top - b.top) : null
        }
        const rows = box.querySelectorAll('.msg-row')
        frame.rows = rows.length
        // 最后一条与视口相交的行：从末尾往回找（它后面的行都在视口下方）。
        frame.tailBottom = null
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          const r = rows[i].getBoundingClientRect()
          if (r.top >= b.bottom) continue
          if (r.height > 0 && r.bottom > b.top + 1) frame.tailBottom = Math.round(r.bottom - b.bottom)
          break
        }
      }
      const count = document.querySelector('.turn-count')
      frame.count = count ? (count.textContent ?? '').trim() : null
      const hit = document.querySelector('.turn-hit')
      frame.rail = hit ? hit.getAttribute('aria-valuenow') : null
      frame.graph = [...document.querySelectorAll('[data-group="graph"] [data-graph-turn-id][data-active="true"]')]
        .map((el) => el.getAttribute('data-graph-turn-id'))
        .join('|')
      const jump = document.querySelector('.chat-jump')
      if (jump) {
        const style = getComputedStyle(jump)
        const rect = jump.getBoundingClientRect()
        frame.jump = {
          op: Math.round(Number(style.opacity) * 100) / 100,
          pe: style.pointerEvents,
          w: Math.round(rect.width),
          h: Math.round(rect.height),
        }
      } else frame.jump = null
      state.frames.push(frame)
    }
    // 每 50ms 采一次（每帧都强制排版会把应用的滚动拖慢，量到的反而是探针的开销）。
    const tick = () => {
      requestAnimationFrame(tick)
      if (!state.active) return
      const now = performance.now()
      if (now - (state.last ?? 0) < 100) return
      state.last = now
      setTimeout(sample, 0)
    }
    requestAnimationFrame(tick)
  })
}

export async function resetSettle(page, { targetId = null } = {}) {
  await installSettleProbe(page)
  await page.evaluate((target) => {
    window.__settleProbe.writes = []
    window.__settleProbe.frames = []
    window.__settleProbe.targetId = target
    window.__settleProbe.active = true
  }, targetId)
}

/**
 * 等跳转停住：400ms 内没有新的 scrollTop 写入（未加载的轮要先取一段，写入会晚到）。
 */
export async function waitQuiet(page, { quiet = 400, timeout = 15_000 } = {}) {
  const started = Date.now()
  let last = null
  while (Date.now() - started < timeout) {
    last = await page.evaluate(() => {
      const probe = window.__settleProbe
      const box = document.querySelector('.chat-scroll')
      const writes = probe?.writes ?? []
      return {
        now: performance.now(),
        lastWrite: writes.length ? writes[writes.length - 1] : null,
        writes: writes.length,
        frames: probe?.frames?.length ?? 0,
        top: box ? Math.round(box.scrollTop) : null,
        maxTop: box ? Math.round(box.scrollHeight - box.clientHeight) : null,
      }
    })
    if (last.lastWrite !== null && last.now - last.lastWrite >= quiet) return last
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(
    `等「scrollTop 不再被程序写入」超过 ${timeout}ms：共 ${last?.writes ?? 0} 次写入，最后一次在 ${last?.lastWrite === null ? '（没有写入）' : `${Math.round(last.now - last.lastWrite)}ms 前`}；scrollTop ${last?.top} / ${last?.maxTop}，采样 ${last?.frames ?? 0} 帧`,
  )
}

/** 现在这一刻的「回到底部」与距底部。 */
export function readTailButton(page) {
  return page.evaluate(() => {
    const box = document.querySelector('.chat-scroll')
    const jump = document.querySelector('.chat-jump')
    const dist = box ? box.scrollHeight - box.scrollTop - box.clientHeight : null
    if (!jump) return { dist, present: false }
    const style = getComputedStyle(jump)
    const rect = jump.getBoundingClientRect()
    return {
      dist,
      present: true,
      op: Math.round(Number(style.opacity) * 100) / 100,
      pe: style.pointerEvents,
      w: Math.round(rect.width),
      h: Math.round(rect.height),
    }
  })
}

/**
 * 落定那一刻与之后 holdMs 内的状态。
 * since：发起跳转前取的时间；turn / total：目标轮与总轮数；targetId：目标轮开头那条消息 id。
 */
export function settleReport(page, { since, turn, total, targetId = null, holdMs = 1500, landMin = 0, landMax = 24 }) {
  return page.evaluate(
    ({ since, turn, total, targetId, holdMs, landMin, landMax }) => {
      const state = window.__settleProbe
      const writes = (state?.writes ?? []).filter((t) => t >= since)
      const frames = (state?.frames ?? []).filter((frame) => frame.t >= since && frame.client !== undefined)
      if (!writes.length) return { missing: `跳转后没有任何程序写 scrollTop（${frames.length} 帧）` }
      const lastWrite = writes[writes.length - 1]
      const index = frames.findIndex((frame) => frame.t > lastWrite)
      if (index < 0) return { missing: `最后一次写 scrollTop 之后没有采样帧（写入 ${writes.length} 次，帧 ${frames.length}）` }
      const issuesOf = (frame) => {
        const issues = []
        if (frame.targetTop !== undefined && frame.targetTop !== null && landMax !== null) {
          if (frame.targetTop < landMin || frame.targetTop > landMax) {
            issues.push(`目标轮开头距对话区顶部 ${frame.targetTop}px，应在 ${landMin}–${landMax}px`)
          }
        }
        const match = /第\s*(\d+)\s*\/\s*(\d+)\s*轮/.exec(frame.count ?? '')
        if (!match) issues.push(`顶栏没有「第 N / M 轮」（${JSON.stringify(frame.count)}）`)
        else {
          if (Number(match[2]) !== total) issues.push(`顶栏是「第 ${match[1]} / ${match[2]} 轮」，期望总数 ${total}`)
          if (Number(match[1]) !== turn) issues.push(`顶栏是第 ${match[1]} 轮，期望第 ${turn} 轮`)
        }
        if (frame.rail === null) issues.push('轮次图没有当前行')
        else if (Number(frame.rail) !== turn) issues.push(`轮次图当前行是第 ${frame.rail} 轮，期望第 ${turn} 轮`)
        // 会话图只渲染滚动窗口里的节点：这一帧没有渲染任何高亮节点时不判（另有滚到目标节点再判的断言），
        // 渲染了但不是目标轮才算错。
        if (targetId !== null) {
          const active = String(frame.graph || '').split('|').filter(Boolean)
          if (active.length > 0 && (active.length !== 1 || active[0] !== targetId)) {
            issues.push(`会话图高亮是 ${active.join('、')}，期望 ${targetId}`)
          }
          if (active.length === 0) graphUnrendered += 1
        }
        const atEnd = frame.dist !== null && frame.dist <= 1
        if (atEnd) {
          if (frame.jump && frame.jump.op > 0.5 && frame.jump.pe !== 'none') issues.push('窗口已在线尾，但「回到底部」按钮可见')
        } else {
          if (!frame.jump) issues.push('界面上没有「回到底部」按钮')
          else if (!(frame.jump.op > 0.99 && frame.jump.pe !== 'none' && frame.jump.w > 0 && frame.jump.h > 0)) {
            issues.push(
              `窗口不在线尾，但「回到底部」不可见（opacity ${frame.jump.op}，pointer-events ${frame.jump.pe}，${frame.jump.w}×${frame.jump.h}）`,
            )
          }
          if (frame.tailBottom === null) issues.push('视口里没有已渲染的行')
          else if (frame.tailBottom < -gapAllow) {
            issues.push(
              `视口底部有 ${-frame.tailBottom}px 没有内容（最后一条与视口相交的行的底边在视口底边之上：${-frame.tailBottom}px，允许 ${Math.round(gapAllow)}px）`,
            )
          }
        }
        return issues
      }
      // 对话区底部有内边距（最后一页的内容就是停在它上面）：允许的距离 = 内边距 + 2px。
      const padOf = (el) => {
        if (!el) return 0
        const value = Number.parseFloat(getComputedStyle(el).paddingBottom)
        return Number.isFinite(value) ? value : 0
      }
      const rowParent = document.querySelector('.chat-scroll .msg-row')?.parentElement ?? null
      const gapAllow = padOf(rowParent) + padOf(document.querySelector('.chat-scroll')) + 2
      let graphUnrendered = 0
      const settle = frames[index]
      const shape = (frame) => ({
        t: Math.round(frame.t - settle.t),
        rows: frame.rows,
        height: frame.height,
        client: frame.client,
        dist: frame.dist === null ? null : Math.round(frame.dist),
        top: frame.top === null ? null : Math.round(frame.top),
        count: frame.count,
        rail: frame.rail,
        graph: frame.graph,
        jump: frame.jump,
        tailBottom: frame.tailBottom,
        targetTop: frame.targetTop ?? null,
      })
      const deadline = settle.t + holdMs
      const later = []
      for (const frame of frames) {
        if (frame.t <= settle.t || frame.t > deadline) continue
        const issues = issuesOf(frame)
        if (issues.length) later.push({ ...shape(frame), issues })
      }
      state.active = false
      const rowHeights = (() => {
        const box = document.querySelector('.chat-scroll')
        if (!box) return []
        const b = box.getBoundingClientRect()
        return [...box.querySelectorAll('.msg-row')]
          .map((row) => ({ h: Math.round(row.getBoundingClientRect().height), top: Math.round(row.getBoundingClientRect().top - b.top), id: row.dataset.messageId ?? null, turn: row.dataset.turnId ?? null }))
          .filter((item) => item.top < b.height)
          .slice(0, 14)
      })()
      return {
        graphUnrendered,
        rowHeights,
        writes: writes.length,
        settleAt: Math.round(settle.t),
        settle: { ...shape(settle), issues: issuesOf(settle) },
        frames: frames.filter((frame) => frame.t > settle.t && frame.t <= deadline).length,
        later,
        laterCount: later.length,
      }
    },
    { since, turn, total, targetId, holdMs, landMin, landMax },
  )
}

function describe(report, label, problems) {
  const detail = `挂载 ${report.rows} 行，scrollHeight ${report.height} / clientHeight ${report.client}，顶栏 ${JSON.stringify(report.count)}，轮次图 ${report.rail}，按钮 ${report.jump ? `opacity ${report.jump.op} / ${report.jump.pe} / ${report.jump.w}×${report.jump.h}` : '不在'}，距底部 ${report.dist}px，最后一条相交行的底边 ${report.tailBottom}px`
  for (const issue of report.issues) problems.push(`${label}：落定那一刻${issue}（${detail}）`)
}

/**
 * 落定那一刻与之后 holdMs 内一直成立：三处当前轮是目标轮；不在线尾时「回到底部」可见；
 * 不在线尾时视口底部被已渲染的行盖满。
 */
export async function checkSettle(page, { since, turn, total, targetId = null, label, problems, holdMs = 1500, landMin = 0, landMax = 24 }) {
  // 先等跳转停住，再等满 1.5 秒，落定那一刻与之后整段才都有帧可判。
  await waitQuiet(page)
  await page.waitForTimeout(holdMs + 100)
  const report = await settleReport(page, { since, turn, total, targetId, holdMs, landMin, landMax })
  if (report.missing) {
    problems.push(`${label}：${report.missing}`)
    return
  }
  describe(report.settle, label, problems)
  console.log(`[CAL-SETTLE] ${label}：落定映射 ${report.settle.rows} 行 / 总高 ${report.settle.height} / 视口 ${report.settle.client}，行高 ${JSON.stringify(report.rowHeights.map((item) => item.h))}`)
  if (report.laterCount > 0) {
    const first = report.later[0]
    const again = report.laterCount > 1 ? `；之后还有 ${report.laterCount - 1} 帧` : ''
    for (const issue of first.issues) {
      problems.push(`${label}：落定后 ${first.t}ms 起${issue}（挂载 ${first.rows} 行，scrollHeight ${first.height} / clientHeight ${first.client}，顶栏 ${JSON.stringify(first.count)}，按钮 opacity ${first.jump?.op ?? '无'}，距底部 ${first.dist}px，最后一条相交行的底边 ${first.tailBottom}px）${again}`)
    }
  }
  if (report.frames < 8) {
    console.log(`[CAL-SETTLE] ${label}：落定后 1.5 秒只采到 ${report.frames} 帧（写入 ${report.writes} 次）`)
  }
}

/** 在线尾时「回到底部」不显示。 */
export async function checkTailButtonHidden(page, label, problems) {
  const state = await readTailButton(page)
  if (state.dist === null) {
    problems.push(`${label}：找不到对话区，无法判断是否在线尾`)
    return
  }
  if (state.dist > 1) {
    problems.push(`${label}：不在线尾（距底部 ${state.dist.toFixed(1)}px），测不了「在线尾时按钮不显示」`)
    return
  }
  if (state.present && state.op > 0.5 && state.pe !== 'none') {
    problems.push(`${label}：已在线尾，但「回到底部」按钮可见（opacity ${state.op}，pointer-events ${state.pe}，${state.w}×${state.h}）`)
  }
}

/** 不在线尾时「回到底部」可见、可点。 */
export async function checkTailButtonVisible(page, label, problems) {
  const state = await readTailButton(page)
  if (state.dist === null) {
    problems.push(`${label}：找不到对话区`)
    return
  }
  if (state.dist <= 1) {
    problems.push(`${label}：已在线尾，测不了「不在线尾时按钮可见」`)
    return
  }
  if (!state.present) problems.push(`${label}：界面上没有「回到底部」按钮`)
  else if (!(state.op > 0.99 && state.pe !== 'none' && state.w > 0 && state.h > 0)) {
    problems.push(`${label}：「回到底部」不可见（opacity ${state.op}，pointer-events ${state.pe}，${state.w}×${state.h}）`)
  }
}

/**
 * 打开会话之后逐帧：凡是距底部 ≤4px 的帧，「回到底部」都不能可见（按钮的显示量不能按挂载那一刻
 * 的位置现算——内容还在长高时那一刻距底很远，按钮会一直亮着）。
 */
export function tailButtonFrames(page, { since, holdMs = 1500 }) {
  return page.evaluate(
    ({ since, holdMs }) => {
      const frames = (window.__settleProbe?.frames ?? []).filter((frame) => frame.t >= since && frame.client !== undefined)
      const tight = frames.filter((frame) => frame.dist !== null && frame.dist <= 4)
      const shaped = (frame) => ({
        t: Math.round(frame.t - since),
        dist: frame.dist === null ? null : Math.round(frame.dist),
        rows: frame.rows,
        height: frame.height,
        client: frame.client,
        jump: frame.jump,
      })
      if (window.__settleProbe) window.__settleProbe.active = false
      const dists = frames.map((frame) => (frame.dist === null ? null : Math.round(frame.dist))).filter((value) => value !== null)
      return {
        frames: frames.length,
        minDist: dists.length ? Math.min(...dists) : null,
        firstTightAt: (() => {
          const hit = frames.find((frame) => frame.dist !== null && frame.dist <= 4)
          return hit ? Math.round(hit.t - since) : null
        })(),
        tight: tight.length,
        shownAtEnd: tight.filter((frame) => frame.jump && frame.jump.op > 0.5 && frame.jump.pe !== 'none').map(shaped).slice(0, 4),
        late: frames.filter((frame) => frame.t > since + holdMs).length,
        window: Math.round(holdMs),
      }
    },
    { since, holdMs },
  )
}

/** 顶栏计数是否为目标轮（供不经过探针的情形使用）。 */
export function countOf(text) {
  const match = COUNT_RE.exec(text ?? '')
  return match ? { no: Number(match[1]), total: Number(match[2]) } : null
}
