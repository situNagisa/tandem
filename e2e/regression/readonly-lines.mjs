#!/usr/bin/env node
/**
 * 只读视图的跳转、点别的会话的节点与看原线（CONV-34、TREE-33、TREE-31）。
 *
 * 期望值来自 product/features/turn-jump.md、product/features/compaction-line.md、
 * product/features/session-graph.md：只读视图里的跳转与普通会话相同（CONV-28 落点按
 * 0–24px、彼此相差 ≤2px）；点别的会话的节点打开那个会话并跳到那一轮；轮次图与对话区
 * 显示正在看的那条线，点原线段的节点就看那条线并跳到那一轮。
 *
 * 定位只用稳定标记：`data-turn-id`、`data-message-id`、`data-graph-turn-id`、
 * `data-line-id`、只读视图根的 `data-readonly-view`、「查看原线」「回到当前线」的可访问名称。
 * 种子见 lib/seeds.mjs（`line-tree`、`line-tree-fork`、`line-tree-child`、`line-tree-two`、
 * `line-tree-undo`）；外部会话夹具在本文件里写进临时 HOME。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { api } from './lib/seeds.mjs'
import { checkSettle, checkTailButtonHidden, installSettleProbe, readTailButton, resetSettle, tailButtonFrames, waitQuiet } from './lib/settle.mjs'

export const feature = 'readonly-lines'
export const order = [501, 502, 503, 504, 505, 506, 507, 508, 509, 510]

const CHAT = '.chat-scroll'

/** 对话区里已挂载的全部文字：视口外的行浏览器不排版，按 DOM 文本读，才与滚动位置无关。 */
async function chatText(page) {
  return (await page.locator(CHAT).textContent()) ?? ''
}
const COUNT_RE = /第\s*(\d+)\s*\/\s*(\d+)\s*轮/
const LAND_MIN = 0
const LAND_MAX = 24
const LAND_SPREAD = 2
const EXTERNAL_SOURCE = 'claude-code'
const EXTERNAL_ID = 'reg-lines-external'

const parseCount = (text) => {
  const match = text?.match(COUNT_RE)
  return match ? { no: Number(match[1]), total: Number(match[2]) } : null
}

/**
 * 外部会话夹具：23 轮，形状按真实外部会话（claude-code）——每轮「用户消息（2–4 行）→ 三条
 * 只含工具调用的短行与工具结果 → 一条 60px 左右的短回答」，行高加起来使目标附近十几条消息
 * 渲染出来总高 700–900px（只比视口多一点，第一次挂载到不了落点）。
 */
function writeExternalFixture(home) {
  const dir = path.join(home, 'home', '.claude', 'projects', '-tmp-reg-lines')
  mkdirSync(dir, { recursive: true })
  const lines = []
  // 第 1 轮开头之前还有一行（真实会话里先有一段说明），它不开轮。
  lines.push({
    type: 'assistant',
    uuid: 'lxa0',
    cwd: '/tmp/reg-lines-external',
    timestamp: '2026-11-12T00:31:00.000Z',
    message: {
      id: 'lxam0',
      role: 'assistant',
      model: 'claude-sonnet-4-5-20250929',
      content: [{ type: 'text', text: '好，先看 `package.json`。\n入口有 build 与 build:debug 两个。' }],
      usage: { input_tokens: 900, output_tokens: 60, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  })
  for (let n = 1; n <= 23; n++) {
    const hour = String(Math.floor((n - 1) / 4) + 1).padStart(2, '0')
    const minute = String(((n - 1) % 4) * 10).padStart(2, '0')
    const stamp = `2026-11-12T${hour}:${minute}:00.000Z`
    lines.push({
      type: 'user',
      uuid: `lxu${n}`,
      cwd: '/tmp/reg-lines-external',
      timestamp: stamp,
      message: { role: 'user', content: `外部会话第 ${n} 轮：检查第 ${n} 项\n第二行：看日志` },
    })
    // 每轮 5 次工具调用（10 条消息）：整条线 276 条，超过首屏快照，跳第 1 轮要换窗口。
    for (let step = 1; step <= 5; step++) {
      const toolId = `lxt${n}-${step}`
      lines.push({
        type: 'assistant',
        uuid: `lxat${n}-${step}`,
        cwd: '/tmp/reg-lines-external',
        timestamp: stamp.replace(':00.000Z', `:${String(step).padStart(2, '0')}.100Z`),
        message: {
          id: `lxamt${n}-${step}`,
          role: 'assistant',
          model: 'claude-sonnet-4-5-20250929',
          content: [
            {
              type: 'tool_use',
              id: toolId,
              name: step === 2 ? 'Read' : 'Bash',
              input: step === 2 ? { file_path: `第${n}项.log` } : { command: `npm run check -- ${n}-${step}` },
            },
          ],
          usage: { input_tokens: 2000, output_tokens: 40, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        },
      })
      lines.push({
        type: 'user',
        uuid: `lxr${n}-${step}`,
        cwd: '/tmp/reg-lines-external',
        timestamp: stamp.replace(':00.000Z', `:${String(step).padStart(2, '0')}.300Z`),
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: `第 ${n} 项第 ${step} 步：通过` }] },
      })
    }
    lines.push({
      type: 'assistant',
      uuid: `lxa${n}`,
      cwd: '/tmp/reg-lines-external',
      timestamp: stamp.replace(':00.000Z', ':50.000Z'),
      message: {
        id: `lxam${n}`,
        role: 'assistant',
        model: 'claude-sonnet-4-5-20250929',
        content: [{ type: 'text', text: `第 ${n} 项做完了，命令都通过。` }],
        usage: { input_tokens: 1000 + n, output_tokens: 40, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    })
  }
  writeFileSync(path.join(dir, `${EXTERNAL_ID}.jsonl`), `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
}

/** 长外部会话：40 轮、640 条消息，行短（工具行、短回答），线尾一页 80 行以上、总高 1 万像素以上。 */
function writeLongExternalFixture(home) {
  const dir = path.join(home, 'home', '.claude', 'projects', '-tmp-reg-lines')
  mkdirSync(dir, { recursive: true })
  const lines = []
  const body = (n) =>
    `第 ${n} 项检查完：\n\n\`\`\`bash\n${Array.from({ length: 6 }, (_, i) => `step-${n}-${i + 1}: npm run check -- ${n}-${i + 1}`).join('\n')}\n\`\`\`\n\n命令都通过。`
  for (let n = 1; n <= 40; n++) {
    const hour = String(Math.floor((n - 1) / 4) + 1).padStart(2, '0')
    const minute = String(((n - 1) % 4) * 10).padStart(2, '0')
    const stamp = `2026-11-13T${hour}:${minute}:00.000Z`
    lines.push({
      type: 'user',
      uuid: `lyu${n}`,
      cwd: '/tmp/reg-lines-external',
      timestamp: stamp,
      message: { role: 'user', content: `长外部会话第 ${n} 轮：检查第 ${n} 项` },
    })
    for (let step = 1; step <= 7; step++) {
      const toolId = `lyt${n}-${step}`
      lines.push({
        type: 'assistant',
        uuid: `lyat${n}-${step}`,
        cwd: '/tmp/reg-lines-external',
        timestamp: stamp.replace(':00.000Z', `:${String(step).padStart(2, '0')}.100Z`),
        message: {
          id: `lyamt${n}-${step}`,
          role: 'assistant',
          model: 'claude-sonnet-4-5-20250929',
          content: [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command: `npm run check -- ${n}-${step}` } }],
          usage: { input_tokens: 2000, output_tokens: 40, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        },
      })
      lines.push({
        type: 'user',
        uuid: `lyr${n}-${step}`,
        cwd: '/tmp/reg-lines-external',
        timestamp: stamp.replace(':00.000Z', `:${String(step).padStart(2, '0')}.300Z`),
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: `第 ${n} 项第 ${step} 步：通过` }] },
      })
    }
    lines.push({
      type: 'assistant',
      uuid: `lya${n}`,
      cwd: '/tmp/reg-lines-external',
      timestamp: stamp.replace(':00.000Z', ':50.000Z'),
      message: {
        id: `lyam${n}`,
        role: 'assistant',
        model: 'claude-sonnet-4-5-20250929',
        content: [{ type: 'text', text: body(n) }],
        usage: { input_tokens: 1000 + n, output_tokens: 60, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    })
  }
  writeFileSync(path.join(dir, 'reg-lines-external-long.jsonl'), `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
}

/** 顶栏计数、轮次图当前行与会话图高亮。 */
function readIndicators(page) {
  return page.evaluate(() => {
    const text = (el) => (el?.textContent ?? '').trim()
    const countEl = document.querySelector('.turn-count')
    const hit = document.querySelector('.turn-hit')
    const root = document.querySelector('.chat-scroll')
    const rows = [...(root?.querySelectorAll('.msg-row[data-turn-id]') ?? [])].map((el) => ({
      id: el.getAttribute('data-turn-id'),
      top: el.getBoundingClientRect().top - root.getBoundingClientRect().top,
    }))
    return {
      countText: countEl ? text(countEl) : null,
      railNow: hit?.getAttribute('aria-valuenow') ?? null,
      railText: hit?.getAttribute('aria-valuetext') ?? null,
      graphActive: [...document.querySelectorAll('[data-group="graph"] [data-graph-turn-id][data-active="true"]')].map((el) =>
        el.getAttribute('data-graph-turn-id'),
      ),
      graphNodes: document.querySelectorAll('[data-group="graph"] [data-graph-turn-id]').length,
      topTurnId: rows.filter((row) => row.top <= 1).at(-1)?.id ?? null,
      turnRows: rows.map((row) => row.id),
      readonly: [...document.querySelectorAll('[data-readonly-view]')].map((el) => ({
        view: el.getAttribute('data-readonly-view'),
        lineId: el.getAttribute('data-line-id'),
      })),
      input: !!document.querySelector('[aria-label="消息输入框"]'),
    }
  })
}

/** 服务端给的轮（不带 line 即当前线）。 */
async function turnsOf(base, token, sessionId, lineId = null) {
  const query = lineId ? `?line=${encodeURIComponent(lineId)}` : ''
  return (await api(base, token, `/api/sessions/${sessionId}/turns${query}`)).turns
}

/** 等会话图出现在右栏。 */
async function ensureGraph(page) {
  await page.waitForTimeout(400)
  if (await page.locator('[data-group="graph"] [data-graph-turn-id]').count()) return
  const group = page.locator('[data-group="graph"]')
  if (!(await group.count())) {
    // 右下角的提示（登录、升级导览）会盖住顶栏按钮：先关掉，实在盖着就强制点。
    await page
      .locator('[aria-label="关闭提示"], [aria-label="暂时关闭新功能提示"]')
      .first()
      .click({ timeout: 1000 })
      .catch(() => {})
    const toggle = page.getByRole('button', { name: '切换信息面板' }).first()
    if (!(await toggle.count())) {
      // 页面没起来时没有任何按钮：把当前状态打出来，省得以后只看到定位超时。
      const diag = await page.evaluate(() => ({
        hash: window.location.hash,
        turnRows: document.querySelectorAll('[data-turn-id]').length,
        buttons: [...document.querySelectorAll('button')].length,
      }))
      throw new Error(`顶栏没有「切换信息面板」按钮：${JSON.stringify(diag)}`)
    }
    await toggle.click({ timeout: 5000 }).catch(() => toggle.click({ force: true }))
  }
  await page.locator('[data-group="graph"] [data-graph-turn-id]').first().waitFor({ timeout: 15_000 })
  await page.waitForTimeout(300)
}

/** 滚动停止：scrollTop 连续 300ms 不变。 */
async function settle(page) {
  let last = null
  let stable = 0
  for (let i = 0; i < 50; i += 1) {
    const top = await page.evaluate(() => document.querySelector('.chat-scroll')?.scrollTop ?? null)
    if (top === last) stable += 1
    else stable = 0
    last = top
    if (stable >= 3) return
    await page.waitForTimeout(100)
  }
}

/** 一轮开头那一行到对话区顶部的距离。 */
async function measureTurn(page, turnId) {
  return page.evaluate((id) => {
    const root = document.querySelector('.chat-scroll')
    const row = root?.querySelector(`[data-turn-id="${CSS.escape(id)}"]`)
    if (!root || !row) return null
    return {
      offset: row.getBoundingClientRect().top - root.getBoundingClientRect().top,
      height: row.getBoundingClientRect().height,
      client: root.clientHeight,
      top: root.scrollTop,
      maxTop: root.scrollHeight - root.clientHeight,
    }
  }, turnId)
}

async function landing(page, turnId, label, problems) {
  await settle(page)
  const state = await measureTurn(page, turnId)
  if (!state) {
    problems.push(`${label}：目标轮 ${turnId} 停住后不在对话区里`)
    return null
  }
  if (state.offset < LAND_MIN || state.offset > LAND_MAX) {
    problems.push(`${label}：这一轮开头距对话区顶部 ${state.offset.toFixed(1)}px，应在 ${LAND_MIN}–${LAND_MAX}px`)
  }
  return state
}

/** 轮次图：展开面板并点第 no 轮。 */
async function clickRail(page, no, label, problems) {
  const hit = page.locator('.turn-hit')
  try {
    const box = await hit.boundingBox()
    assert.ok(box, '没有轮次条')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.waitForTimeout(420)
    const find = () =>
      page.evaluate((wanted) => {
        const clip = document.querySelector('.turn-clip')?.getBoundingClientRect()
        if (!clip) return null
        for (const item of document.querySelectorAll('.turn-item')) {
          if (item.dataset.turnNo !== String(wanted)) continue
          const rect = item.getBoundingClientRect()
          if (rect.top < clip.top - 1 || rect.bottom > clip.bottom + 1) continue
          if (Number(getComputedStyle(item).opacity) < 0.5) continue
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
        }
        return null
      }, no)
    for (let step = 0; step < 420; step += 1) {
      const point = await find()
      if (point) {
        await page.waitForTimeout(200)
        const settled = await find()
        if (settled && Math.abs(settled.y - point.y) <= 1 && Math.abs(settled.x - point.x) <= 1) {
          await page.mouse.click(settled.x, settled.y)
          await page.waitForTimeout(200)
          return true
        }
        continue
      }
      const current = Number((await hit.getAttribute('aria-valuenow')) ?? 0)
      await page.mouse.wheel(0, no < current ? -100 : 100)
      await page.waitForTimeout(18)
    }
    problems.push(`${label}：轮次图里滚不到第 ${no} 轮`)
    return false
  } catch (error) {
    problems.push(`${label}：点轮次图第 ${no} 轮失败（${error.message}）`)
    return false
  }
}

/** 会话图：在虚拟列表里滚到目标节点并点它。 */
/**
 * 只读视图里的「回到底部」：离开底部后界面上要有可见的这个按钮，点了到线尾
 * （距底部 0、最后一条消息可见、当前轮是最后一轮）。
 */
async function checkBackToBottom(page, turns, label, problems) {
  const button = page.getByRole('button', { name: '回到底部' }).first()
  if (!(await button.count())) {
    problems.push(`${label}：离开底部后界面上没有「回到底部」的按钮`)
    return
  }
  const shown = await button
    .evaluate((el) => {
      const style = getComputedStyle(el)
      const rect = el.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0 && Number(style.opacity) > 0.5 && style.pointerEvents !== 'none'
    })
    .catch(() => false)
  if (!shown) {
    problems.push(`${label}：「回到底部」的按钮在界面上不可见`)
    return
  }
  await button.click()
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
  if (!reached) problems.push(`${label}：点「回到底部」后 20 秒内没有到线尾`)
  await page.waitForTimeout(600)
  const tail = await page.evaluate(() => {
    const el = document.querySelector('.chat-scroll')
    const rows = [...(el?.querySelectorAll('.msg-row') ?? [])]
    const last = rows[rows.length - 1]
    const box = el?.getBoundingClientRect()
    const rect = last?.getBoundingClientRect()
    return {
      distance: el ? el.scrollHeight - el.scrollTop - el.clientHeight : null,
      lastVisible: !!box && !!rect && rect.bottom > box.top + 1 && rect.top < box.bottom - 1,
    }
  })
  if (tail.distance === null || tail.distance > 1) {
    problems.push(`${label}：点「回到底部」后距底部 ${tail.distance === null ? 'null' : tail.distance.toFixed(1)}px（应贴底）`)
  }
  if (!tail.lastVisible) problems.push(`${label}：点「回到底部」后最后一条消息不在视口里`)
  await assertCurrentNow(page, turns, turns.length, `${label}点「回到底部」后`, problems)
}

/** 会话图只渲染滚动窗口里的节点：滚到目标节点，让它渲染出来并落在面板里。 */
async function revealGraph(page, turnId) {
  const pane = page.locator('[data-group="graph"] [data-graph-height]').first()
  if (!(await pane.count())) return false
  const seen = async () =>
    page.evaluate((id) => {
      const el = document.querySelector(`[data-group="graph"] [data-graph-turn-id="${CSS.escape(id)}"]`)
      if (!el) return false
      const box = el.closest('[data-graph-height]')
      if (!box) return false
      const b = box.getBoundingClientRect()
      const r = el.getBoundingClientRect()
      return r.top >= b.top + 1 && r.bottom <= b.bottom - 1
    }, turnId)
  if (await seen()) return true
  await pane.evaluate((el) => {
    el.scrollTop = 0
  })
  await page.waitForTimeout(120)
  for (let step = 0; step < 12; step += 1) {
    if (await seen()) return true
    const moved = await pane.evaluate((el) => {
      const before = el.scrollTop
      el.scrollTop = before + el.clientHeight - 40
      return el.scrollTop > before
    })
    if (!moved) break
    await page.waitForTimeout(100)
  }
  return seen()
}

async function clickGraph(page, turnId, label, problems, attempt = 0) {
  const scroller = page.locator('[data-group="graph"] [data-graph-height]').first()
  try {
    await scroller.waitFor({ timeout: 10_000 })

    // 节点已经渲染出来时直接点（外部会话图只有几行，虚拟列表不用滚）。
    const node = page.locator(`[data-group="graph"] [data-graph-turn-id="${turnId}"]`).first()
    if (await node.count()) {

      await node.scrollIntoViewIfNeeded()

      await node.click()

      await page.waitForTimeout(200)
      return true
    }

    await page.waitForFunction(
      () => Number(document.querySelector('[data-group="graph"] [data-graph-count]')?.getAttribute('data-graph-count') ?? 0) > 0,
      null,
      { timeout: 15_000 },
    )
    await scroller.evaluate((el) => {
      el.scrollTop = 0
    })
    await page.waitForTimeout(80)
    for (let step = 0; step < 160; step += 1) {
      const point = await page.evaluate((id) => {
        const root = document.querySelector('[data-group="graph"]')
        const node = root?.querySelector(`[data-graph-turn-id="${CSS.escape(id)}"]`)
        if (!node) return null
        const pane = node.closest('[data-graph-height]')
        if (!pane) return null
        const paneRect = pane.getBoundingClientRect()
        const rect = node.getBoundingClientRect()
        if (rect.top < paneRect.top + 1 || rect.bottom > paneRect.bottom - 1) return null
        return { x: rect.left + 40, y: rect.top + rect.height / 2 }
      }, turnId)
      if (point) {
        await page.mouse.click(point.x, point.y)
        await page.waitForTimeout(200)
        return true
      }
      const moved = await scroller.evaluate((el) => {
        const before = el.scrollTop
        el.scrollTop = before + el.clientHeight - 30
        return el.scrollTop > before
      })
      if (!moved) break
      await page.waitForTimeout(60)
    }
    if (attempt < 1) {
      await page.waitForTimeout(700)
      return clickGraph(page, turnId, label, problems, attempt + 1)
    }
    problems.push(`${label}：会话图里找不到节点 ${turnId}`)
    return false
  } catch (error) {
    problems.push(`${label}：点会话图节点 ${turnId} 失败（${error.message}）`)
    return false
  }
}

/** 会话图的高亮节点不在渲染窗口里时，先把它滚出来，再读一次三处指示。 */
async function assertCurrentNow(page, turns, no, label, problems, options = {}) {
  const before = await readIndicators(page)
  if (!options.skipGraph && before.graphNodes > 0 && before.graphActive.length === 0) {
    const target = turns[no - 1]?.messageId
    if (target) await revealGraph(page, target)
  }
  assertCurrent(await readIndicators(page), turns, no, label, problems, options)
}

/** 三处指示同一轮：顶栏计数、轮次图当前行、会话图高亮。 */
function assertCurrent(indicators, turns, no, label, problems, { skipGraph = false, allowSingle = false } = {}) {
  const fail = (message) => problems.push(`${label}：${message}`)
  if (turns.length === 1 && allowSingle) {
    if (no !== 1) fail(`单轮视图的当前轮只能是第 1 轮（${no}）`)
    if (!skipGraph && indicators.graphNodes > 0) {
      const expected = turns[0]?.messageId
      if (indicators.graphActive.length !== 1 || indicators.graphActive[0] !== expected) {
        fail(`会话图高亮是 ${indicators.graphActive.join('、') || '空'}，期望 ${expected}`)
      }
    }
    return
  }
  const count = parseCount(indicators.countText)
  if (!count) return fail(`顶栏没有「第 N / M 轮」（${JSON.stringify(indicators.countText)}）`)
  if (count.total !== turns.length) fail(`顶栏总轮数 ${count.total} 与接口 ${turns.length} 不一致`)
  if (count.no !== no) fail(`顶栏是第 ${count.no} 轮，期望第 ${no} 轮`)
  if (indicators.railNow === null) fail('轮次图没有当前行')
  else {
    if (Number(indicators.railNow) !== no) fail(`轮次图当前行是第 ${indicators.railNow} 轮，期望第 ${no} 轮`)
    if (!(indicators.railText ?? '').includes(`第 ${no} / ${turns.length} 轮`)) {
      fail(`轮次图当前行读屏文本不是第 ${no} 轮（${indicators.railText}）`)
    }
  }
  if (!skipGraph && indicators.graphNodes > 0) {
    const expected = turns[no - 1]?.messageId
    if (indicators.graphActive.length !== 1 || indicators.graphActive[0] !== expected) {
      fail(`会话图高亮是 ${indicators.graphActive.join('、') || '空'}，期望第 ${no} 轮（${expected}）`)
    }
  }
}

/** 一段落点的极差 ≤2px。 */
function assertSpread(offsets, label, problems) {
  const values = offsets.filter((value) => value !== null)
  if (values.length < 2) return
  const spread = Math.max(...values) - Math.min(...values)
  if (spread > LAND_SPREAD) {
    problems.push(`${label}：不同轮的落点相差 ${spread.toFixed(1)}px（${values.map((v) => v.toFixed(1)).join('，')}）`)
  }
}

/** 等只读视图根出现并返回它的 data-line-id；没有时记问题。 */
async function expectReadonlyRoot(page, view, label, problems, lineId = null) {
  const root = page.locator(`[data-readonly-view="${view}"]`).first()
  try {
    await root.waitFor({ state: 'attached', timeout: 8_000 })
  } catch {
    problems.push(`${label}：找不到只读视图根 [data-readonly-view="${view}"]`)
    return false
  }
  if (lineId !== null) {
    const actual = await root.getAttribute('data-line-id')
    if (actual !== lineId) problems.push(`${label}：只读视图根的 data-line-id 是 ${actual}，期望 ${lineId}`)
  }
  const input = await page.locator('[aria-label="消息输入框"]').count()
  if (input > 0) problems.push(`${label}：只读视图里出现了输入框`)
  return true
}

async function expectNoReadonly(page, label, problems) {
  const count = await page.locator('[data-readonly-view]').count()
  if (count > 0) problems.push(`${label}：仍停留在只读视图（${count} 个根）`)
}

export function register(checks, ctx) {
  const { desktop, openSession, openExternal, home, configDir, base, token } = ctx

  desktop('[CONV-34] 外部会话的只读视图：轮次图与会话图的跳转、当前轮与刷新', async (page) => {
    writeExternalFixture(home)
    const problems = []
    const preview = await api(base, token, `/api/external-sessions/${EXTERNAL_SOURCE}/${EXTERNAL_ID}`)
    const turns = preview.turns
    assert.equal(turns.length, 23, `外部会话夹具不是 23 轮（${turns.length}）`)
    await openExternal(page, EXTERNAL_SOURCE, EXTERNAL_ID)
    await ensureGraph(page)
    await installSettleProbe(page)
    // 打开就停在线尾：这时「回到底部」不显示。
    await checkTailButtonHidden(page, '外部会话打开时（停在线尾）', problems)
    const openRows = await page.locator(`${CHAT} .msg-row`).count()
    // 从线尾跳到未加载的第 1 轮：落定那一刻不额外等待，就断言三处当前轮、「回到底部」与视口覆盖；
    // 之后 1.5 秒内逐帧一直成立。
    await resetSettle(page, { targetId: turns[0].messageId })
    const jumpSince = await page.evaluate(() => performance.now())
    if (await clickRail(page, 1, '外部会话从线尾跳到第 1 轮', problems)) {
      await checkSettle(page, {
        since: jumpSince,
        turn: 1,
        total: turns.length,
        targetId: turns[0].messageId,
        label: '外部会话从线尾跳到第 1 轮',
        problems,
      })
    }
    // 会话图的一个节点：在只读视图里点它，落在那一轮（不是最后一轮，下方还有内容）。
    const graphTarget = turns[11].messageId
    if (await clickGraph(page, graphTarget, '外部会话第 12 轮（会话图）', problems)) {
      const state = await landing(page, graphTarget, '外部会话第 12 轮（会话图）', problems)
      if (state && (state.offset < LAND_MIN || state.offset > LAND_MAX)) {
        problems.push(`外部会话第 12 轮（会话图）：落点 ${state.offset.toFixed(1)}px，应在 ${LAND_MIN}–${LAND_MAX}px`)
      }
      await assertCurrentNow(page, turns, 12, '外部会话点会话图第 12 轮', problems)
    }
    // 点「回到底部」：回到线尾，当前轮是最后一轮，按钮不显示，挂载的行数与刚打开时差不多（线尾一页）。
    const backToBottom = page.getByRole('button', { name: '回到底部' }).first()
    if (!(await backToBottom.count())) problems.push('外部会话：窗口不在线尾时没有「回到底部」按钮')
    else {
      await backToBottom.click()
      await waitQuiet(page)
      await page.waitForTimeout(600)
      await checkTailButtonHidden(page, '外部会话点「回到底部」后', problems)
      const tail = await page.evaluate(() => {
        const el = document.querySelector('.chat-scroll')
        return { dist: el ? el.scrollHeight - el.scrollTop - el.clientHeight : null, rows: el ? el.querySelectorAll('.msg-row').length : 0 }
      })
      if (tail.dist === null || tail.dist > 1) problems.push(`外部会话：点「回到底部」后距底部 ${tail.dist}px（应贴底）`)
      if (tail.rows > openRows + 20) {
        problems.push(`外部会话：点「回到底部」后挂载 ${tail.rows} 行，刚打开会话时是 ${openRows} 行（线尾一页）`)
      }
      await assertCurrentNow(page, turns, turns.length, '外部会话点「回到底部」后', problems)
    }
    const indicators = await readIndicators(page)
    if (indicators.input) problems.push('外部会话的只读视图里有输入框')
    await expectReadonlyRoot(page, 'external', '外部会话', problems)

    // 刷新：仍是这个外部会话的只读视图，轮不变。
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('[data-turn-id]').first().waitFor({ timeout: 25_000 })
    await page.waitForTimeout(600)
    const reloaded = await readIndicators(page)
    if (!/\/x\//.test(await page.evaluate(() => window.location.hash))) problems.push('刷新外部会话后地址不再是只读预览')
    if (reloaded.input) problems.push('刷新外部会话后出现了输入框')
    // 窗口是线尾那一页（不一定一次挂 32 轮）：最后几轮要在，当前轮是最后一轮。
    if (!reloaded.turnRows.includes(turns[22].messageId)) {
      problems.push(`刷新外部会话后对话区里没有最后一轮（${reloaded.turnRows.length} 轮：${reloaded.turnRows.slice(-3).join('、')}）`)
    }
    const reloadedCount = parseCount(reloaded.countText)
    if (!reloadedCount || reloadedCount.total !== 23 || reloadedCount.no !== 23) {
      problems.push(`刷新外部会话后顶栏是 ${JSON.stringify(reloaded.countText)}，期望「第 23 / 23 轮」`)
    }
    await expectReadonlyRoot(page, 'external', '刷新后的外部会话', problems)
    assert.equal(problems.length, 0, `外部会话的只读视图不满足 CONV-34：\n- ${problems.join('\n- ')}`)
  })

  desktop('[CONV-34] 子代理会话的只读视图：轮次图与会话图的跳转、当前轮与刷新', async (page) => {
    const problems = []
    const turns = await turnsOf(base, token, 'line-tree-child')
    assert.equal(turns.length, 4, `子代理种子不是 4 轮（${turns.length}）`)
    await openSession(page, 'line-tree')
    await ensureGraph(page)
    if (!(await clickGraph(page, turns[1].messageId, '从主会话的会话图打开子代理', problems))) {
      assert.fail(problems.join('\n'))
    }
    await page.locator('[data-agent-breadcrumb]').waitFor({ timeout: 10_000 })
    await page.locator(`[data-turn-id="${turns[1].messageId}"]`).waitFor({ state: 'attached', timeout: 20_000 })
    await page.waitForTimeout(500)
    for (const no of [1, 2, 3]) {
      if (!(await clickRail(page, no, `子代理第 ${no} 轮（轮次图）`, problems))) continue
      await landing(page, turns[no - 1].messageId, `子代理第 ${no} 轮（轮次图）`, problems)
      await assertCurrentNow(page, turns, no, `子代理点轮次图第 ${no} 轮`, problems)
    }
    const offsets = []
    for (const no of [1, 2, 3]) {
      if (!(await clickGraph(page, turns[no - 1].messageId, `子代理第 ${no} 轮（会话图）`, problems))) continue
      const state = await landing(page, turns[no - 1].messageId, `子代理第 ${no} 轮（会话图）`, problems)
      if (state) offsets.push(state.offset)
      await assertCurrentNow(page, turns, no, `子代理点会话图第 ${no} 轮`, problems)
    }
    assertSpread(offsets, '子代理会话图的落点', problems)
    await expectReadonlyRoot(page, 'subagent', '子代理会话', problems)

    // 刷新：回到当前线（子代理视图不是路由），输入框回来，当前线是主会话。
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('[aria-label="消息输入框"]').waitFor({ timeout: 25_000 })
    await page.waitForTimeout(800)
    const reloaded = await readIndicators(page)
    if (!/\/s\/line-tree/.test(await page.evaluate(() => window.location.hash))) problems.push('刷新子代理视图后没有回到主会话')
    if (!reloaded.input) problems.push('刷新子代理视图后没有回到当前线（输入框不在）')
    const currentTurns = await turnsOf(base, token, 'line-tree')
    if (JSON.stringify(reloaded.turnRows) !== JSON.stringify(currentTurns.map((turn) => turn.messageId))) {
      problems.push(`刷新子代理视图后对话区不是当前线（${reloaded.turnRows.join('、')}）`)
    }
    await expectNoReadonly(page, '刷新后的子代理视图', problems)
    assert.equal(problems.length, 0, `子代理会话的只读视图不满足 CONV-34：\n- ${problems.join('\n- ')}`)
  })

  desktop('[TREE-33] 点会话图分叉会话的节点：打开那个会话并跳到那一轮；点子代理节点：只读打开并落在那一轮', async (page) => {
    const problems = []
    const forkTurns = await turnsOf(base, token, 'line-tree-fork')
    assert.ok(forkTurns.length >= 3, `分叉会话的轮不足（${forkTurns.length}）`)
    await openSession(page, 'line-tree')
    await ensureGraph(page)
    const forkTarget = forkTurns[2].messageId
    if (!(await clickGraph(page, forkTarget, '点分叉会话的节点', problems))) assert.fail(problems.join('\n'))
    await page.waitForFunction((id) => window.location.hash.includes(`/s/${id}`), 'line-tree-fork', { timeout: 12_000 })
    await page.locator(`[data-turn-id="${forkTarget}"]`).waitFor({ state: 'attached', timeout: 20_000 })
    await page.waitForTimeout(600)
    await landing(page, forkTarget, '分叉会话的目标轮', problems)
    await page
      .waitForFunction(
        () => document.querySelector('[data-group="graph"] [data-graph-turn-id][data-active="true"]'),
        null,
        { timeout: 12_000 },
      )
      .catch(() => {})
    await revealGraph(page, forkTarget)
    const forkGraphInfo = await page.evaluate(() => {
      const nodes = [...document.querySelectorAll('[data-group="graph"] [data-graph-turn-id]')].map((el) => ({
        id: el.getAttribute('data-graph-turn-id'),
        active: el.getAttribute('data-active'),
        top: Math.round(el.getBoundingClientRect().top),
      }))
      const pane = document.querySelector('[data-group="graph"] [data-graph-height]')
      return {
        hash: window.location.hash,
        count: document.querySelector('[data-group="graph"] [data-graph-count]')?.getAttribute('data-graph-count') ?? null,
        nodes: nodes.slice(0, 8),
        total: nodes.length,
        pane: pane ? { top: Math.round(pane.getBoundingClientRect().top), height: Math.round(pane.getBoundingClientRect().height), scrollTop: pane.scrollTop } : null,
      }
    })
    console.log(`[CAL-GRAPH] 分叉会话：${JSON.stringify(forkGraphInfo)}`)
    await assertCurrentNow(page, forkTurns, 3, '点分叉会话的节点后', problems)
    const forkIndicators = await readIndicators(page)
    if (!forkIndicators.input) problems.push('打开分叉会话后没有输入框（分叉是普通会话）')

    // 别的会话里比视口还高的最后一轮：点它的节点，开始那一轮的开头停在顶部
    // （与同会话内跳转相同的落点范围）；三处当前轮指示都是这一轮。
    await openSession(page, 'line-tree')
    await page.locator('[aria-label="消息输入框"]').waitFor({ timeout: 25_000 })
    await ensureGraph(page)
    const tallTurns = await turnsOf(base, token, 'line-tree-tall')
    assert.ok(tallTurns.length >= 3, `高轮会话的轮数太少（${tallTurns.length}）`)
    const tallTarget = tallTurns[tallTurns.length - 1].messageId
    // 落定那一刻不额外等待就断言，之后 2 秒内逐帧一直成立：三处当前轮都是这一轮（真实会话里
    // 上面这些行落定后才渲染出真实高度，指示不能先显示前一轮再改过来）。
    await installSettleProbe(page)
    await resetSettle(page)
    const tallSince = await page.evaluate(() => performance.now())
    if (!(await clickGraph(page, tallTarget, '点高轮会话的节点', problems))) {
      assert.equal(problems.length, 0, `点会话图节点失败：\n- ${problems.join('\n- ')}`)
    }
    await page.waitForFunction((id) => window.location.hash.includes(`/s/${id}`), 'line-tree-tall', { timeout: 12_000 })
    await page.locator(`[data-turn-id="${tallTarget}"]`).waitFor({ state: 'attached', timeout: 20_000 })
    await checkSettle(page, {
      since: tallSince,
      turn: tallTurns.length,
      total: tallTurns.length,
      targetId: tallTarget,
      label: '点高轮会话的节点后',
      problems,
      holdMs: 2000,
    })
    await revealGraph(page, tallTarget)
    const tallGraphActive = await page.evaluate(() => {
      return [...document.querySelectorAll('[data-group="graph"] [data-graph-turn-id][data-active="true"]')].map((el) =>
        el.getAttribute('data-graph-turn-id'),
      )
    })
    if (tallGraphActive.length !== 1 || tallGraphActive[0] !== tallTarget) {
      problems.push(`高轮会话：滚到最后一轮的节点后，会话图高亮是 ${tallGraphActive.join('、') || '空'}，期望 ${tallTarget}`)
    }
    const tallState = await landing(page, tallTarget, '高轮会话的最后一轮（比视口高）', problems)
    // 这一轮比视口高：它开头到线尾的高度（最后一轮，线尾就是这轮的结尾）大于视口。
    const tallHeight = await page.evaluate((id) => {
      const root = document.querySelector('.chat-scroll')
      const row = root?.querySelector(`[data-turn-id="${CSS.escape(id)}"]`)
      if (!root || !row) return null
      const offset = row.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop
      return { turnHeight: root.scrollHeight - offset, client: root.clientHeight }
    }, tallTarget)
    if (tallState && tallHeight && tallHeight.turnHeight <= tallHeight.client) {
      problems.push(
        `高轮会话的最后一轮从开头到线尾只有 ${tallHeight.turnHeight.toFixed(0)}px，视口 ${tallHeight.client}px：种子没有比视口高，用例测不到这个情形`,
      )
    }
    await assertCurrentNow(page, tallTurns, tallTurns.length, '点高轮会话的节点后', problems)


    // 子代理：从主会话的会话图点它的一个节点（不是最后一轮），以只读视图打开并落在那一轮。
    await openSession(page, 'line-tree')
    await ensureGraph(page)
    const childTurns = await turnsOf(base, token, 'line-tree-child')
    const childTarget = childTurns[1].messageId
    if (!(await clickGraph(page, childTarget, '点子代理的节点', problems))) {
      assert.equal(problems.length, 0, `点会话图节点失败：\n- ${problems.join('\n- ')}`)
    }
    await page.locator('[data-agent-breadcrumb]').waitFor({ timeout: 10_000 })
    await page.locator(`[data-turn-id="${childTarget}"]`).waitFor({ state: 'attached', timeout: 20_000 })
    await page.waitForTimeout(600)
    await landing(page, childTarget, '子代理的目标轮', problems)
    await assertCurrentNow(page, childTurns, 2, '点子代理的节点后', problems)
    await expectReadonlyRoot(page, 'subagent', '点会话图子代理节点后', problems)

    // 刷新分叉会话：仍是那个会话的当前线，输入框在。
    await openSession(page, 'line-tree-fork')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('[aria-label="消息输入框"]').waitFor({ timeout: 25_000 })
    const reloaded = await readIndicators(page)
    if (!(await page.evaluate(() => window.location.hash.includes('/s/line-tree-fork')))) {
      problems.push('刷新分叉会话后地址不再是那个会话')
    }
    if (!reloaded.input) problems.push('刷新分叉会话后没有输入框')
    assert.equal(problems.length, 0, `TREE-33 不满足：\n- ${problems.join('\n- ')}`)
  })

  desktop('[TREE-31] 摘要行的「查看原线」：只读视图、按原线的轮、回到当前线、刷新', async (page) => {
    const problems = []
    const session = await api(base, token, '/api/sessions/line-tree')
    const line = session.lines.find((item) => item.id === 'lt-line-1')
    assert.ok(line, 'line-tree 没有原线 lt-line-1')
    const lineTurns = await turnsOf(base, token, 'line-tree', 'lt-line-1')
    assert.ok(lineTurns.length >= 4, `原线 lt-line-1 的轮太少（${lineTurns.length}）`)
    await openSession(page, 'line-tree')
    await ensureGraph(page)

    const notice = page.locator(`[data-compaction-notice][data-message-id="${line.summaryId}"]`)
    await notice.waitFor({ state: 'visible', timeout: 10_000 })
    const openLine = notice.getByRole('button', { name: '查看原线' })
    if (!(await openLine.count())) {
      assert.fail('摘要行上没有「查看原线」')
    }
    await openLine.click()
    const root = page.locator('[data-readonly-view="line"]').first()
    try {
      await root.waitFor({ state: 'attached', timeout: 10_000 })
    } catch {
      assert.fail('点「查看原线」后没有出现 [data-readonly-view="line"]')
    }
    if ((await root.getAttribute('data-line-id')) !== 'lt-line-1') {
      problems.push(`只读视图的 data-line-id 是 ${await root.getAttribute('data-line-id')}，期望 lt-line-1`)
    }
    if (await page.locator('[aria-label="消息输入框"]').count()) problems.push('看原线时仍显示输入框')
    const lineText = await chatText(page)
    for (const text of ['原线第一轮：梳理价格页', '原线第二轮：派子代理检查前端', '原线第二轮补：再看空态']) {
      if (!lineText.includes(text)) problems.push(`原线的对话区里看不到「${text}」`)
    }
    if (lineText.includes('此前对话摘要')) problems.push('原线的对话区里混进了摘要')
    const indicators = await readIndicators(page)
    const count = parseCount(indicators.countText)
    if (!count) problems.push(`看原线时顶栏没有「第 N / M 轮」（${JSON.stringify(indicators.countText)}）`)
    else if (count.total !== lineTurns.length) problems.push(`看原线时 M 是 ${count.total}，期望 ${lineTurns.length}`)
    if (JSON.stringify(indicators.turnRows) !== JSON.stringify(lineTurns.map((turn) => turn.messageId))) {
      problems.push(`看原线时对话区里的轮是 ${indicators.turnRows.join('、')}，期望 ${lineTurns.map((t) => t.messageId).join('、')}`)
    }
    for (const no of [4, 3, 1]) {
      if (!(await clickRail(page, no, `看原线第 ${no} 轮`, problems))) continue
      await landing(page, lineTurns[no - 1].messageId, `看原线第 ${no} 轮`, problems)
      await assertCurrentNow(page, lineTurns, no, `看原线点轮次图第 ${no} 轮`, problems)
    }
    // 只读视图里的「回到底部」：看原线时也是同一条规则。
    await checkBackToBottom(page, lineTurns, '看原线', problems)

    // 刷新：规格没有要求记住「正在看原线」，回到当前线。
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('[aria-label="消息输入框"]').waitFor({ timeout: 25_000 })
    await page.waitForTimeout(800)
    const reloaded = await readIndicators(page)
    if (!reloaded.input) problems.push('刷新后没有回到当前线（输入框不在）')
    if (reloaded.readonly.length) problems.push(`刷新后仍是只读视图（${JSON.stringify(reloaded.readonly)}）`)
    const currentTurns = await turnsOf(base, token, 'line-tree')
    if (JSON.stringify(reloaded.turnRows) !== JSON.stringify(currentTurns.map((turn) => turn.messageId))) {
      problems.push(`刷新后对话区不是当前线（${reloaded.turnRows.join('、')}）`)
    }

    // 再进原线，点「回到当前线」。
    const noticeAgain = page.locator(`[data-compaction-notice][data-message-id="${line.summaryId}"]`)
    await noticeAgain.getByRole('button', { name: '查看原线' }).click()
    await page.locator('[data-readonly-view="line"]').first().waitFor({ state: 'attached', timeout: 10_000 })
    const back = page.getByRole('button', { name: '回到当前线' }).first()
    if (!(await back.count())) {
      assert.fail('看原线时没有「回到当前线」')
    }
    await back.click()
    await page.waitForFunction(() => !document.querySelector('[data-readonly-view="line"]'), null, { timeout: 10_000 })
    await page.waitForTimeout(500)
    const backIndicators = await readIndicators(page)
    if (!backIndicators.input) problems.push('回到当前线后输入框没有回来')
    if (!(await page.locator(`[data-compaction-notice][data-message-id="${line.summaryId}"]`).count())) {
      problems.push('回到当前线后摘要行不在了')
    }
    const backTurns = await turnsOf(base, token, 'line-tree')
    if (JSON.stringify(backIndicators.turnRows) !== JSON.stringify(backTurns.map((turn) => turn.messageId))) {
      problems.push(`回到当前线后对话区不是当前线（${backIndicators.turnRows.join('、')}）`)
    }
    assert.equal(problems.length, 0, `摘要行的「查看原线」不满足 TREE-31：\n- ${problems.join('\n- ')}`)
  })

  desktop('[TREE-31] 会话图原线段的节点：看那条线并跳到那一轮；两条原线各自的内容不混', async (page) => {
    const problems = []
    const lineTurns = await turnsOf(base, token, 'line-tree', 'lt-line-1')
    await openSession(page, 'line-tree')
    await ensureGraph(page)
    if (!(await clickGraph(page, lineTurns[1].messageId, '点原线段第二轮的节点', problems))) {
      assert.fail(problems.join('\n'))
    }
    try {
      await page.locator('[data-readonly-view="line"]').first().waitFor({ state: 'attached', timeout: 10_000 })
    } catch {
      assert.fail('点原线段的节点后没有进入那条原线的只读视图')
    }
    const lineId = await page.locator('[data-readonly-view="line"]').first().getAttribute('data-line-id')
    if (lineId !== 'lt-line-1') problems.push(`点原线段后 data-line-id 是 ${lineId}，期望 lt-line-1`)
    await landing(page, lineTurns[1].messageId, '点原线段第二轮后', problems)
    await assertCurrentNow(page, lineTurns, 2, '点原线段第二轮后', problems)

    // 连续压缩两次：点更早那条原线段的节点，进入的是那一条线，内容不混。
    const twoTurns1 = await turnsOf(base, token, 'line-tree-two', 'lw-line-1')
    const twoTurns2 = await turnsOf(base, token, 'line-tree-two', 'lw-line-2')
    await openSession(page, 'line-tree-two')
    await ensureGraph(page)
    if (!(await clickGraph(page, twoTurns1[0].messageId, '点更早的原线段', problems))) {
      assert.fail(problems.join('\n'))
    }
    await page.locator('[data-readonly-view="line"]').first().waitFor({ state: 'attached', timeout: 10_000 })
    const firstId = await page.locator('[data-readonly-view="line"]').first().getAttribute('data-line-id')
    if (firstId !== 'lw-line-1') problems.push(`更早的原线段打开的是 ${firstId}，期望 lw-line-1`)
    await landing(page, twoTurns1[0].messageId, '更早的原线段', problems)
    await assertCurrentNow(page, twoTurns1, 1, '更早的原线段', problems)
    const firstText = await chatText(page)
    if (!firstText.includes('两压线一：第一轮')) problems.push('更早的原线里看不到它自己的第一轮')
    if (firstText.includes('两压线二：保留轮')) problems.push('更早的原线里混进了后一条线的内容')

    // 后一条原线：内容与更早的那条不同。
    await openSession(page, 'line-tree-two')
    await ensureGraph(page)
    if (!(await clickGraph(page, twoTurns2[0].messageId, '点后一条原线段', problems))) {
      assert.fail(problems.join('\n'))
    }
    await page.locator('[data-readonly-view="line"]').first().waitFor({ state: 'attached', timeout: 10_000 })
    const secondId = await page.locator('[data-readonly-view="line"]').first().getAttribute('data-line-id')
    if (secondId !== 'lw-line-2') problems.push(`后一条原线段打开的是 ${secondId}，期望 lw-line-2`)
    await landing(page, twoTurns2[0].messageId, '后一条原线段', problems)
    await assertCurrentNow(page, twoTurns2, 1, '后一条原线段', problems, { allowSingle: true })
    const secondText = await chatText(page)
    if (!secondText.includes('两压线二：保留轮')) problems.push('后一条原线里看不到它自己的保留轮')
    if (secondText.includes('两压线一：第一轮')) problems.push('后一条原线里混进了更早那条线的内容')
    assert.equal(problems.length, 0, `会话图原线段的跳转不满足 TREE-31：\n- ${problems.join('\n- ')}`)
  })

  desktop('[TREE-31] 看原线时切到别的会话再回来：看到当前线', async (page) => {
    const problems = []
    const session = await api(base, token, '/api/sessions/line-tree')
    const line = session.lines.find((item) => item.id === 'lt-line-1')
    await openSession(page, 'line-tree')
    await ensureGraph(page)
    await page
      .locator(`[data-compaction-notice][data-message-id="${line.summaryId}"]`)
      .getByRole('button', { name: '查看原线' })
      .click()
    await page.locator('[data-readonly-view="line"]').first().waitFor({ state: 'attached', timeout: 10_000 })

    await openSession(page, 'compact')
    await openSession(page, 'line-tree')
    await page.waitForTimeout(600)
    const indicators = await readIndicators(page)
    if (!indicators.input) problems.push('切回会话后没有回到当前线（输入框不在）')
    if (indicators.readonly.length) problems.push(`切回会话后仍是只读视图（${JSON.stringify(indicators.readonly)}）`)
    const currentTurns = await turnsOf(base, token, 'line-tree')
    if (JSON.stringify(indicators.turnRows) !== JSON.stringify(currentTurns.map((turn) => turn.messageId))) {
      problems.push(`切回会话后对话区不是当前线（${indicators.turnRows.join('、')}）`)
    }
    if (!(await page.locator(`[data-compaction-notice][data-message-id="${line.summaryId}"]`).count())) {
      problems.push('切回会话后摘要行不在了')
    }
    assert.equal(problems.length, 0, `看原线后切换会话不满足 TREE-31：\n- ${problems.join('\n- ')}`)
  })

  desktop('[TREE-31] 撤销压缩后那条原线不再能进入：摘要行与原线段都没有', async (page) => {
    const problems = []
    const before = await api(base, token, '/api/sessions/line-tree-undo')
    const line = before.lines.find((item) => item.id === 'lu-line-1')
    // 撤销不可逆：同一轮里重跑时，第一次已经撤销过，直接核对撤销后的状态。
    if (line) {
      await openSession(page, 'line-tree-undo')
      await ensureGraph(page)
      const notice = page.locator(`[data-compaction-notice][data-message-id="${line.summaryId}"]`)
      await notice.waitFor({ state: 'visible', timeout: 10_000 })
      await notice.getByTestId('compaction-undo').click()
      const dialog = page.getByRole('dialog', { name: '撤销压缩' })
      await dialog.waitFor()
      await dialog.getByRole('button', { name: '撤销压缩', exact: true }).click()
      await page.waitForFunction(() => document.querySelectorAll('[data-compaction-notice]').length === 0, null, {
        timeout: 25_000,
      })
      // 撤销后刷新，按撤销后的会话重新读会话图（重跑时会话已是撤销后的状态）。
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.locator('[aria-label="消息输入框"]').waitFor({ timeout: 25_000 })
      await openSession(page, 'line-tree-undo')
      await ensureGraph(page)
    } else {
      await openSession(page, 'line-tree-undo')
      await ensureGraph(page)
    }
    const after = await api(base, token, '/api/sessions/line-tree-undo')
    if (after.lines.length !== 0) problems.push(`撤销后仍有 ${after.lines.length} 条原线`)
    if (after.turns.length !== 2) problems.push(`撤销后当前线是 ${after.turns.length} 轮，期望 2 轮`)
    if (!after.messages.some((message) => message.id === 'lu1u')) problems.push('撤销后原线里被压缩的一轮没有回到当前线')
    const gone = await page.evaluate((lineId) => {
      const graph = document.querySelector('[data-group="graph"]')
      return {
        lineNodes: graph?.querySelectorAll('[data-kind="line"][data-graph-turn-id]').length ?? 0,
        lineId: !!graph?.querySelector(`[data-line-id="${CSS.escape(lineId)}"]`),
        lineView: !!document.querySelector('[data-readonly-view="line"]'),
        actions: [...document.querySelectorAll('button')].filter((el) => el.textContent?.includes('查看原线')).length,
        summaries: document.querySelectorAll('[data-compaction-notice]').length,
      }
    }, 'lu-line-1')
    if (gone.summaries > 0) problems.push('撤销后摘要行还在')
    if (gone.lineNodes > 0 || gone.lineId) problems.push('撤销后会话图上仍有这条原线段的节点')
    if (gone.lineView) problems.push('撤销后仍停在原线的只读视图')
    if (gone.actions > 0) problems.push('撤销后界面仍提供「查看原线」')
    const res = await fetch(`${base}/api/sessions/line-tree-undo/lines/lu-line-1`, {
      headers: { authorization: `Bearer ${token}` },
    })
    if (res.status !== 404) problems.push(`撤销后原线接口返回 ${res.status}，期望 404`)
    assert.equal(problems.length, 0, `撤销压缩后的原线不满足 TREE-31：\n- ${problems.join('\n- ')}`)
  })

  // 长原线（32 轮）在只读视图里从线尾跳到第 1 轮：落定那一刻不额外等待，三处当前轮就是第 1 轮、
  // 窗口不在线尾时「回到底部」可见、视口底部被已渲染的行盖满；之后 1.5 秒内逐帧一直成立。
  // 打开会话（停在线尾）与点「回到底部」回到线尾后，按钮都不显示。
  desktop('[TREE-31] 长原线上从线尾跳到第 1 轮：落定那一刻的当前轮、「回到底部」与视口覆盖', async (page) => {
    const problems = []
    const session = await api(base, token, '/api/sessions/line-tree-long')
    const line = (session.lines ?? []).find((item) => item.id === 'lgl-line-1')
    if (!line) assert.fail('line-tree-long 没有原线 lgl-line-1')
    const lineTurns = await turnsOf(base, token, 'line-tree-long', 'lgl-line-1')
    assert.equal(lineTurns.length, 32, `长原线的轮不是 32（${lineTurns.length}）`)
    await openSession(page, 'line-tree-long')
    await ensureGraph(page)
    await installSettleProbe(page)
    await checkTailButtonHidden(page, '长原线会话打开时（停在线尾）', problems)
    const notice = page.locator(`[data-compaction-notice][data-message-id="${line.summaryId}"]`)
    await notice.waitFor({ state: 'visible', timeout: 10_000 })
    await notice.getByRole('button', { name: '查看原线' }).click()
    await page.locator('[data-readonly-view="line"]').first().waitFor({ state: 'attached', timeout: 10_000 })
    await page.locator(`[data-turn-id="${lineTurns[0].messageId}"]`).waitFor({ state: 'attached', timeout: 20_000 })
    await page.waitForTimeout(400)
    await checkTailButtonHidden(page, '看长原线时（停在线尾）', problems)
    await resetSettle(page)
    const since = await page.evaluate(() => performance.now())
    if (!(await clickRail(page, 1, '长原线从线尾跳到第 1 轮', problems))) {
      assert.fail(problems.join('\n'))
    }
    await checkSettle(page, {
      since,
      turn: 1,
      total: lineTurns.length,
      targetId: lineTurns[0].messageId,
      label: '长原线从线尾跳到第 1 轮',
      problems,
    })
    const back = page.getByRole('button', { name: '回到底部' }).first()
    if (!(await back.count())) problems.push('长原线：窗口不在线尾时没有「回到底部」按钮')
    else {
      await back.click()
      await waitQuiet(page)
      await page.waitForTimeout(400)
      await checkTailButtonHidden(page, '长原线点「回到底部」后', problems)
    }
    assert.equal(problems.length, 0, `长原线的跳转不满足 TREE-31：\n- ${problems.join('\n- ')}`)
  })

  // 只读视图的线尾一页（长外部会话）：打开时「回到底部」不显示（显示量不能按挂载那一刻的位置现算）；
  // 从第 1 轮点「回到底部」要换到线尾一页（挂载行数与刚打开时相同，不是一路接过去的几百行）。
  desktop('[CONV-34] 只读视图的线尾一页：打开时「回到底部」不显示、从第 1 轮「回到底部」换到线尾一页', async (page) => {
    const problems = []
    writeLongExternalFixture(home)
    const preview = await api(base, token, `/api/external-sessions/${EXTERNAL_SOURCE}/reg-lines-external-long`)
    const turns = preview.turns
    assert.equal(turns.length, 40, `长外部会话夹具不是 40 轮（${turns.length}）`)
    await installSettleProbe(page)
    const openSince = await page.evaluate(() => performance.now())
    await openExternal(page, EXTERNAL_SOURCE, 'reg-lines-external-long')
    await page.locator('[data-turn-id]').first().waitFor({ timeout: 25_000 })
    await page.waitForFunction(
      (count) => new RegExp(`第\\s*\\d+\\s*/\\s*${count}\\s*轮`).test(document.querySelector('.turn-count')?.textContent ?? ''),
      turns.length,
      { timeout: 25_000 },
    )
    // 打开后 1.5 秒内逐帧：距底 ≤4px 的帧按钮都不能可见。
    await page.waitForTimeout(1600)
    const tailFrames = await tailButtonFrames(page, { since: openSince, holdMs: 1500 })
    if (tailFrames.tight < 5) {
      problems.push(`长外部会话：打开后 1.5 秒里贴底的帧太少（${tailFrames.tight}/${tailFrames.frames}），测不到按钮的显示量`)
    }
    for (const frame of tailFrames.shownAtEnd) {
      problems.push(
        `长外部会话：打开后 ${frame.t}ms 时已贴底（距底 ${frame.dist}px），但「回到底部」可见（opacity ${frame.jump?.op}，pointer-events ${frame.jump?.pe}，挂载 ${frame.rows} 行，scrollHeight ${frame.height} / clientHeight ${frame.client}）`,
      )
    }
    const openRows = await page.locator(`${CHAT} .msg-row`).count()
    const openState = await readTailButton(page)
    if (openState.dist === null || openState.dist > 1) {
      problems.push(`长外部会话：打开后不在线尾（距底部 ${openState.dist}px）`)
    }
    // 跳到未加载的第 1 轮：落定那一刻落点就在 0–24px（不能先钳在 32px 外再被边缘接续纠正）。
    await resetSettle(page, { targetId: turns[0].messageId })
    await ensureGraph(page)
    const jumpSince = await page.evaluate(() => performance.now())
    if (!(await clickRail(page, 1, '长外部会话从线尾跳到第 1 轮', problems))) {
      assert.fail(problems.join('\n'))
    }
    await checkSettle(page, {
      since: jumpSince,
      turn: 1,
      total: turns.length,
      targetId: turns[0].messageId,
      label: '长外部会话从线尾跳到第 1 轮',
      problems,
    })
    // 从第 1 轮点「回到底部」：换到线尾一页，挂载行数与刚打开时相同。
    const back = page.getByRole('button', { name: '回到底部' }).first()
    if (!(await back.count())) problems.push('长外部会话：窗口不在线尾时没有「回到底部」按钮')
    else {
      await back.click()
      await waitQuiet(page)
      await page.waitForTimeout(800)
      const after = await readTailButton(page)
      if (after.dist === null || after.dist > 1) problems.push(`长外部会话：点「回到底部」后距底部 ${after.dist}px（应贴底）`)
      if (after.present && after.op > 0.5 && after.pe !== 'none') {
        problems.push(`长外部会话：点「回到底部」后按钮仍可见（opacity ${after.op}，pointer-events ${after.pe}）`)
      }
      const backRows = await page.locator(`${CHAT} .msg-row`).count()
      if (backRows > openRows + 20) {
        problems.push(
          `长外部会话：点「回到底部」后挂载 ${backRows} 行，刚打开会话时是 ${openRows} 行（线尾一页；一路接过去才会是几百行）`,
        )
      }
      const tailRows = await page.evaluate(() => [...document.querySelectorAll('.chat-scroll .msg-row[data-turn-id]')].map((el) => el.dataset.turnId))
      if (!tailRows.includes('lyu40')) problems.push(`长外部会话：点「回到底部」后对话区里不是线尾（${tailRows.length} 轮，最后是 ${tailRows.at(-1)}）`)
    }
    assert.equal(problems.length, 0, `只读视图的线尾一页不满足 CONV-34：\n- ${problems.join('\n- ')}`)
  })

  // 现象 A 的形状：在分叉会话里点会话图上根的最后一轮（根 14 轮、44 条消息、总高约 1.4 万像素，
  // 最后一轮比视口高）。目标会话打开时会先贴到线尾，之后才滑到目标：贴底不能把记下的跳转目标
  // 放开（CONV-27），落定那一刻三处当前轮就是最后一轮、落点在 0–24px，之后 2 秒内一直成立。
  desktop('[TREE-33] 在分叉会话里点会话图上根的最后一轮：落定那一刻的当前轮、落点与「回到底部」', async (page) => {
    const problems = []
    const rootTurns = await turnsOf(base, token, 'line-tree-a')
    assert.equal(rootTurns.length, 14, `根会话不是 14 轮（${rootTurns.length}）`)
    const target = rootTurns[rootTurns.length - 1].messageId
    await openSession(page, 'line-tree-a-fork')
    await ensureGraph(page)
    await installSettleProbe(page)
    await resetSettle(page, { targetId: target })
    const since = await page.evaluate(() => performance.now())
    if (!(await clickGraph(page, target, '点根的最后一轮', problems))) assert.fail(problems.join('\n'))
    await page.waitForFunction((id) => window.location.hash.includes(`/s/${id}`), 'line-tree-a', { timeout: 12_000 })
    await checkSettle(page, {
      since,
      turn: rootTurns.length,
      total: rootTurns.length,
      targetId: target,
      label: '点根的最后一轮后',
      problems,
      holdMs: 2000,
    })
    // 落定后不在线尾（这一轮比视口高）：窗口里要有「回到底部」。
    const state = await readTailButton(page)
    if (state.dist !== null && state.dist > 1 && (!state.present || state.op <= 0.5 || state.pe === 'none')) {
      problems.push(`点根的最后一轮后：窗口不在线尾（距底部 ${state.dist.toFixed(0)}px），但「回到底部」不可见`)
    }
    assert.equal(problems.length, 0, `分叉会话里点根的最后一轮不满足 TREE-33：\n- ${problems.join('\n- ')}`)
  })
}
