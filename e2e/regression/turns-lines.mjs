#!/usr/bin/env node
/**
 * 轮、当前轮与压缩成线的界面回归（CONV-26、CONV-27、TREE-30）。
 *
 * 期望值只来自 product/features/turn-jump.md 与 product/features/compaction-line.md：
 * 轮的列表以服务端 turns 为准；当前轮是视口顶部所在的那一轮（刚跳转完是跳转目标，
 * 滚到最底是最后一轮）；压缩开新线，对话区首行是摘要、轮次图只列当前线。
 *
 * 用例由 e2e/regression.mjs 统一调度（同一临时 Host、同一组浏览器上下文）；
 * 夹具与页面助手见 ./lib/。
 */
import assert from 'node:assert/strict'
import { api } from './lib/seeds.mjs'

export const feature = 'turns-lines'
export const order = [260, 261, 262, 263, 264, 265, 266, 267, 268, 269, 270, 271]

const COUNT_RE = /第\s*(\d+)\s*\/\s*(\d+)\s*轮/

/** 界面上与「当前轮」有关的指示：顶栏计数、轮次图的当前行、会话图的高亮、视口顶部所在轮。 */
function readIndicators(page) {
  return page.evaluate(() => {
    const text = (el) => (el?.textContent ?? '').trim()
    const countEl = document.querySelector('.turn-count')
    const topbarEl = [...document.querySelectorAll('button[aria-label="打开轮次大纲"] span')].find((el) =>
      /第\s*\d+\s*\/\s*\d+\s*轮/.test(text(el)),
    )
    const hit = document.querySelector('.turn-hit')
    const root = document.querySelector('.chat-scroll')
    const rows = [...(root?.querySelectorAll('.msg-row[data-turn-id]') ?? [])].map((el) => ({
      id: el.getAttribute('data-turn-id'),
      top: el.getBoundingClientRect().top - root.getBoundingClientRect().top,
    }))
    const activeNodes = [...document.querySelectorAll('[data-group="graph"] [data-graph-turn-id][data-active="true"]')]
    return {
      countText: countEl ? text(countEl) : topbarEl ? text(topbarEl) : null,
      railNow: hit?.getAttribute('aria-valuenow') ?? null,
      railText: hit?.getAttribute('aria-valuetext') ?? null,
      graphActive: activeNodes.map((el) => el.getAttribute('data-graph-turn-id')),
      graphNodes: document.querySelectorAll('[data-group="graph"] [data-graph-turn-id]').length,
      topTurnId: rows.filter((row) => row.top <= 1).at(-1)?.id ?? null,
      atBottom: root ? root.scrollTop + root.clientHeight >= root.scrollHeight - 2 : false,
      mountedTurnRows: rows.map((row) => row.id),
      summaryRows: [...document.querySelectorAll('[data-compaction-notice]')].map((el) => el.getAttribute('data-message-id')),
    }
  })
}

const parseCount = (text) => {
  const match = text?.match(COUNT_RE)
  return match ? { no: Number(match[1]), total: Number(match[2]) } : null
}

/** 当前线没有轮时：顶栏不显示「第 N / M 轮」、轮次图当前行不存在、对话区没有轮开头行。 */
function assertNoTurns(indicators, label) {
  assert.equal(indicators.countText, null, `${label}：没有轮的线上仍显示「第 N / M 轮」（${indicators.countText}）`)
  assert.equal(indicators.railNow, null, `${label}：没有轮的线上轮次图仍有当前行（${indicators.railNow}）`)
  assert.equal(indicators.mountedTurnRows.length, 0, `${label}：没有轮的线上对话区出现了轮开头行`)
}

/** 把某一轮的开头行贴到对话区顶部：反复校正，直到偏差 ≤1px（加载/锚定会改变上方高度）。 */
async function scrollTurnToTop(page, messageId) {
  let offset = null
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const delta = await page.evaluate((id) => {
      const root = document.querySelector('.chat-scroll')
      const el = root?.querySelector(`[data-turn-id="${CSS.escape(id)}"]`)
      if (!el) return null
      const d = el.getBoundingClientRect().top - root.getBoundingClientRect().top
      root.scrollTop += d
      return d
    }, messageId)
    if (delta === null) throw new Error(`对话区里找不到这一轮的开头行：${messageId}`)
    await page.waitForTimeout(320)
    offset = await page.evaluate((id) => {
      const root = document.querySelector('.chat-scroll')
      const el = root?.querySelector(`[data-turn-id="${CSS.escape(id)}"]`)
      return el ? el.getBoundingClientRect().top - root.getBoundingClientRect().top : null
    }, messageId)
    if (Math.abs(offset ?? 999) <= 1) return true
  }
  return false
}

/**
 * 把某一轮带到视口顶部。内容不足一屏时第一轮之前的摘要行贴着顶部、无法再往上滚，
 * 此时停在对话区顶部；其余轮必须真的贴到顶部。
 */
async function bringTurnToTop(page, messageId, isFirst) {
  if (await scrollTurnToTop(page, messageId)) return
  if (!isFirst) throw new Error(`无法把这一轮贴到视口顶部：${messageId}`)
  await page.evaluate(() => {
    const root = document.querySelector('.chat-scroll')
    if (root) root.scrollTop = 0
  })
  await page.waitForTimeout(500)
}

async function scrollToBottom(page) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await page.evaluate(() => {
      const root = document.querySelector('.chat-scroll')
      if (root) root.scrollTop = root.scrollHeight
    })
    await page.waitForTimeout(200)
    const atBottom = await page.evaluate(() => {
      const root = document.querySelector('.chat-scroll')
      return root ? root.scrollTop + root.clientHeight >= root.scrollHeight - 2 : false
    })
    if (atBottom) break
  }
  await page.waitForTimeout(400)
}

/**
 * 能贴到视口顶部的轮号：最后几轮下方内容不足一屏时无法贴顶，此时以滚到最底时顶部那一轮为上限。
 */
async function reachableTurnNos(page, turns) {
  await scrollToBottom(page)
  const indicators = await readIndicators(page)
  const maxNo = turns.findIndex((turn) => turn.messageId === indicators.topTurnId) + 1
  const wanted = [1, Math.ceil(turns.length / 2), turns.length - 1]
  const sorted = [...new Set(wanted.filter((no) => no >= 1 && no <= (maxNo || turns.length)))].sort((a, b) => a - b)
  assert.ok(sorted.length > 0, '滚到最底后找不到视口顶部所在的轮')
  return sorted
}

async function reloadSession(page) {
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => /\/s\/|\/x\//.test(window.location.hash), null, { timeout: 20_000 })
  await page.locator('.msg-row').first().waitFor({ timeout: 25_000 })
  await page.waitForTimeout(500)
}

/** 会话的轮（服务端唯一来源）。 */
async function sessionTurns(base, token, sessionId) {
  const payload = await api(base, token, `/api/sessions/${sessionId}/turns`)
  return payload.turns
}

/**
 * 三处指示同一轮：顶栏计数、轮次图当前行（桌面）、会话图高亮（桌面有图时）。
 * no 是轮号（从 1 起），turns 是服务端给出的当前线大纲。
 */
function assertCurrentTurn(indicators, turns, no, label, { checkTop = false, allowSingle = false, skipGraph = false } = {}) {
  // 桌面上只有一轮时不显示轮次图，也就没有「第 N / M 轮」；此时以会话图高亮与视口顶部核对。
  if (turns.length === 1 && allowSingle) {
    assert.equal(no, 1, `${label}：单轮会话的当前轮只能是第 1 轮（${no}）`)
    if (indicators.graphNodes > 0) {
      assert.deepEqual(
        indicators.graphActive,
        [turns[0].messageId],
        `${label}：单轮会话的会话图高亮不是这一轮（${indicators.graphActive.join('、')}）`,
      )
    }
    if (checkTop) {
      assert.equal(indicators.topTurnId, turns[0].messageId, `${label}：视口顶部不在这一轮上`)
    }
    return
  }
  const count = parseCount(indicators.countText)
  assert.ok(count, `${label}：顶栏没有「第 N / M 轮」，实际 ${JSON.stringify(indicators.countText)}`)
  assert.equal(count.total, turns.length, `${label}：顶栏的总轮数 M 与接口不一致（${count.total} / ${turns.length}）`)
  assert.equal(count.no, no, `${label}：顶栏指向第 ${count.no} 轮，期望第 ${no} 轮`)
  if (indicators.railNow !== null) {
    assert.equal(Number(indicators.railNow), no, `${label}：轮次图当前行是第 ${indicators.railNow} 轮，期望第 ${no} 轮`)
    assert.ok(
      (indicators.railText ?? '').includes(`第 ${no} / ${turns.length} 轮`),
      `${label}：轮次图当前行读屏文本不是第 ${no} 轮（${indicators.railText}）`,
    )
  }
  if (!skipGraph && indicators.graphNodes > 0) {
    assert.equal(
      indicators.graphActive.length,
      1,
      `${label}：会话图同时高亮 ${indicators.graphActive.length} 个节点（${indicators.graphActive.join('、')}）`,
    )
    assert.equal(
      indicators.graphActive[0],
      turns[no - 1]?.messageId,
      `${label}：会话图高亮的是 ${indicators.graphActive[0]}，期望第 ${no} 轮（${turns[no - 1]?.messageId}）`,
    )
  }
  if (checkTop) {
    assert.equal(
      indicators.topTurnId,
      turns[no - 1]?.messageId,
      `${label}：视口顶部所在的是 ${indicators.topTurnId}，期望第 ${no} 轮（${turns[no - 1]?.messageId}）`,
    )
  }
}

/** 轮次图每一行（轮号 + 预览）与服务端 turns 对应；换会话时旧行可能暂留，只比对可见行。 */
async function assertRailMatchesTurns(page, turns, label) {
  await page.waitForFunction(
    (total) => document.querySelectorAll('[data-testid="turn-readout"] li').length === total,
    turns.length,
    { timeout: 10_000 },
  )
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll('.turn-item[data-turn-no]')]
      .filter((el) => Number(getComputedStyle(el).opacity) > 0.5)
      .map((el) => ({
        no: Number(el.getAttribute('data-turn-no')),
        label: el.getAttribute('aria-label') ?? '',
      })),
  )
  const current = rows.filter((row) => row.no >= 1 && row.no <= turns.length)
  for (const row of current) {
    const turn = turns[row.no - 1]
    assert.ok(
      row.label.startsWith(`第 ${row.no} 轮：${turn.preview}`),
      `${label}：轮次图第 ${row.no} 行是「${row.label}」，期望第 ${row.no} 轮（${turn.preview}）`,
    )
  }
  return current.length
}

/** 轮次大纲的读屏全文（含全部轮，按顺序）。 */
async function readoutLabels(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="turn-readout"] li')].map((li) => (li.textContent ?? '').trim()),
  )
}

async function assertReadoutMatchesTurns(page, turns, label) {
  const labels = await readoutLabels(page)
  assert.equal(labels.length, turns.length, `${label}：轮次图列出 ${labels.length} 行，接口有 ${turns.length} 轮`)
  labels.forEach((text, index) => {
    const turn = turns[index]
    assert.ok(
      text.startsWith(`第 ${turn.turn} 轮：${turn.preview}`),
      `${label}：轮次图第 ${index + 1} 行是「${text}」，期望第 ${turn.turn} 轮（${turn.preview}）`,
    )
  })
}

/** 对话区里轮开头行的顺序 = 接口 turns 的消息 id 顺序。 */
async function assertTurnRowsMatchTurns(page, turns, label) {
  const ids = await page.evaluate(() =>
    [...document.querySelectorAll('.msg-row[data-turn-id]')].map((el) => el.getAttribute('data-turn-id')),
  )
  assert.deepEqual(ids, turns.map((turn) => turn.messageId), `${label}：对话区里轮开头行的消息 id 与接口不一致`)
}

function openGraphIfNeeded(page) {
  return page.evaluate(() => !!document.querySelector('[data-group="graph"]'))
}

async function ensureGraph(page) {
  if (await openGraphIfNeeded(page)) return
  await page.getByRole('button', { name: '切换信息面板' }).first().click()
  await page.locator('[data-group="graph"] [data-graph-turn-id]').first().waitFor({ timeout: 15_000 })
}

/** 信息面板里的分组卡片可能被前面的用例收起了：收起时点标题行展开。 */
async function expandGroup(page, id) {
  const card = page.locator(`[data-group="${id}"]`).first()
  await card.waitFor({ state: 'attached', timeout: 15_000 })
  if ((await card.getAttribute('data-collapsed')) === 'true') {
    await card.locator(`[data-card-toggle="${id}"]`).click()
    await page.waitForTimeout(200)
  }
}

/**
 * 会话图卡片的状态（TREE-30）：卡片在不在、摘要节点、原线段节点、普通轮节点各几个。
 * 摘要节点带 data-summary；原线段的节点 data-kind 为 line。
 */
async function readGraphState(page) {
  return page.evaluate(() => {
    const group = document.querySelector('[data-group="graph"]')
    const nodes = [...(group?.querySelectorAll('[data-graph-turn-id]') ?? [])]
    return {
      card: !!group,
      nodes: nodes.length,
      summary: nodes.filter((el) => el.getAttribute('data-summary') === 'true').length,
      line: nodes.filter((el) => el.getAttribute('data-kind') === 'line').length,
      turns: nodes.filter(
        (el) => el.getAttribute('data-summary') !== 'true' && el.getAttribute('data-kind') !== 'line',
      ).length,
    }
  })
}

/** 等会话图卡片进入期望状态；超时返回最后一次读到的状态，由调用方报出实际值。 */
async function waitGraphState(page, ok, timeout = 10_000) {
  const started = Date.now()
  let last = await readGraphState(page)
  while (!ok(last)) {
    if (Date.now() - started > timeout) return last
    await page.waitForTimeout(150)
    last = await readGraphState(page)
  }
  return last
}

/**
 * 上下文卡片里「对话」那一项的占用：图例行是「对话 + 格式化后的 token 数」。
 * 返回原文与换算后的数值（k / m 后缀）。
 */
async function readConversationTokens(page) {
  return page.evaluate(() => {
    const card =
      document.querySelector('[data-group="context"] [data-context-card]') ??
      document.querySelector('[data-context-card]')
    if (!card) return null
    const row = [...card.querySelectorAll('[data-context-legend="true"] > div')].find((el) =>
      (el.textContent ?? '').trim().startsWith('对话'),
    )
    if (!row) return { text: null, tokens: null }
    const text = (row.textContent ?? '').replace(/\s+/g, ' ').trim()
    const match = text.match(/([\d.]+)\s*([km]?)\s*$/)
    if (!match) return { text, tokens: null }
    const value = Number(match[1])
    const scale = match[2] === 'k' ? 1_000 : match[2] === 'm' ? 1_000_000 : 1
    return { text, tokens: Math.round(value * scale) }
  })
}

/** 轮次图展开（悬停命中区），返回可见行的中心坐标。 */
async function openRail(page) {
  const hit = page.locator('.turn-hit')
  await hit.waitFor({ state: 'attached', timeout: 10_000 })
  const box = await hit.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForFunction(() => document.querySelector('nav[aria-label="轮次导航"]')?.getAttribute('data-open') === 'true', null, {
    timeout: 8_000,
  })
  await page.waitForTimeout(500)
  return page.evaluate(() => {
    const clip = document.querySelector('.turn-clip').getBoundingClientRect()
    return [...document.querySelectorAll('.turn-item')]
      .map((el) => {
        const rect = el.getBoundingClientRect()
        return {
          no: Number(el.getAttribute('data-turn-no')),
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          visible:
            rect.top >= clip.top - 2 &&
            rect.bottom <= clip.bottom + 2 &&
            Number(getComputedStyle(el).opacity) > 0.5,
        }
      })
      .sort((a, b) => a.y - b.y)
      .filter((row) => row.visible && Number.isInteger(row.no) && row.no >= 1)
  })
}

/** 等三处指示稳定到某一轮（跳转有动画）。 */
async function waitForCurrentTurn(page, no, label = '', timeout = 12_000) {
  const started = Date.now()
  let last = null
  while (Date.now() - started < timeout) {
    last = await readIndicators(page)
    const count = parseCount(last.countText)
    const railOk = last.railNow === null || Number(last.railNow) === no
    if (railOk && count?.no === no) {
      await page.waitForTimeout(400)
      return
    }
    await page.waitForTimeout(150)
  }
  throw new Error(
    `${label}：等当前轮变成第 ${no} 轮超时（顶栏 ${last?.countText}，轮次图 ${last?.railNow}，会话图 ${(last?.graphActive ?? []).join('、')}）`,
  )
}

export function register(checks, ctx) {
  const { desktop, mobile, openSession, gotoSession, openExternal, base, token, repo } = ctx

  desktop('[CONV-26] 界面上的轮与服务端 turns 一致（普通、工具、插队、压缩、连续压缩、手动压缩、外部会话）', async (page) => {
    const steps = [
      { id: 'turns-long', label: '普通长会话', expected: Array.from({ length: 40 }, (_, i) => `tl${i + 1}`) },
      { id: 'turns4', label: '含工具调用的会话', expected: ['t41', 't44', 't46', 't48'] },
      { id: 'turns-steer', label: '含已送达插队消息的会话', expected: ['ts1', 'ts6'] },
      { id: 'compact', label: '压缩过一次的会话', compressed: true, expected: ['cu2', 'ck1'] },
      { id: 'compact2', label: '连续压缩两次的会话', compressed: true, expected: ['c2k3'] },
    ]
    for (const step of steps) {
      const turns = await sessionTurns(base, token, step.id)
      assert.deepEqual(
        turns.map((turn) => turn.messageId),
        step.expected,
        `${step.label}：服务端给的轮与规格不符（工具结果、已送达插队消息、摘要都不开轮）`,
      )
      await openSession(page, step.id)
      await assertReadoutMatchesTurns(page, turns, step.label)
      await assertTurnRowsMatchTurns(page, turns, step.label)
      const railRows = await assertRailMatchesTurns(page, turns, step.label)
      assert.ok(
        railRows > 0 || turns.length === 1,
        `${step.label}：多轮会话的轮次图没有任何一行`,
      )
      if (step.compressed) {
        assert.equal(turns[0]?.turn, 1, `${step.label}：压缩过的会话轮号没有从 1 起（${turns[0]?.turn}）`)
        const summaryIds = (await api(base, token, `/api/sessions/${step.id}`)).messages
          .filter((message) => message.compaction)
          .map((message) => message.id)
        assert.ok(summaryIds.length >= 1, `${step.label}：当前线里没有摘要消息`)
        const summaryTurns = turns.filter((turn) => summaryIds.includes(turn.messageId))
        assert.equal(summaryTurns.length, 0, `${step.label}：摘要被当成了一轮（${summaryTurns.map((t) => t.messageId)}）`)
        const rowIds = await page.evaluate(() =>
          [...document.querySelectorAll('.chat-scroll .msg-row[data-turn-id]')].map((el) => el.getAttribute('data-turn-id')),
        )
        for (const summaryId of summaryIds) {
          assert.equal(rowIds.includes(summaryId), false, `${step.label}：摘要行带了轮开头标记（${summaryId}）`)
        }
      }
    }

    // 手动压缩不保留轮：当前线只有摘要，界面不该有轮。
    const manual = await api(base, token, '/api/sessions/compact-manual')
    assert.equal(manual.turns.length, 0, '手动压缩不保留轮的会话接口给出了轮')
    await gotoSession(page, 'compact-manual')
    await page.locator('[data-compaction-notice]').first().waitFor({ state: 'visible', timeout: 15_000 })
    assert.equal(await page.locator('.msg-row[data-turn-id]').count(), 0, '不保留轮的手动压缩会话里出现了轮')
    assert.equal(await page.locator('[data-testid="turn-readout"] li').count(), 0, '不保留轮的手动压缩会话的轮次图里出现了行')

    // 外部会话（只读）同样以服务端载荷的 turns 为准。
    const external = [
      { source: 'claude-code', id: 'reg-external', label: 'Claude Code 外部会话', expected: ['eu1', 'eu3'] },
      { source: 'codex', id: globalThis.__regCodexId, label: 'Codex 外部会话', expected: ['真实第一轮：检查 npm 构建', '真实第二轮：继续处理'] },
    ]
    for (const item of external) {
      const payload = await api(base, token, `/api/external-sessions/${item.source}/${item.id}`)
      assert.ok(payload.turns?.length >= 1, `${item.label}：载荷里没有 turns`)
      await openExternal(page, item.source, item.id)
      await assertReadoutMatchesTurns(page, payload.turns, item.label)
      await assertTurnRowsMatchTurns(page, payload.turns, item.label)
      await assertRailMatchesTurns(page, payload.turns, item.label)
      if (item.source === 'claude-code') {
        assert.deepEqual(
          payload.turns.map((turn) => turn.messageId),
          item.expected,
          `${item.label}：轮与真实用户发言不符（工具结果与注入内容不开轮）`,
        )
      } else {
        assert.deepEqual(
          payload.turns.map((turn) => turn.preview),
          item.expected,
          `${item.label}：轮与真实用户发言不符（注入内容不开轮）`,
        )
      }
    }
  })

  desktop('[CONV-27] 视口顶部所在的轮：顶栏与轮次图（普通会话、压缩会话）', async (page) => {
    const longTurns = await sessionTurns(base, token, 'turns-long')
    assert.equal(longTurns.length, 40, `turns-long 会话轮数不是 40（${longTurns.length}）`)
    await openSession(page, 'turns-long')
    for (const no of await reachableTurnNos(page, longTurns)) {
      await bringTurnToTop(page, longTurns[no - 1].messageId, no === 1)
      const indicators = await readIndicators(page)
      assertCurrentTurn(indicators, longTurns, no, `普通会话第 ${no} 轮贴顶`, { checkTop: true, skipGraph: true })
    }
    await scrollToBottom(page)
    let indicators = await readIndicators(page)
    assert.ok(indicators.atBottom, '普通会话没有滚到最底')
    assertCurrentTurn(indicators, longTurns, longTurns.length, '普通会话滚到最底', { skipGraph: true })

    // 顶部在第一轮之前：滚到最顶时是第 1 轮。
    await page.evaluate(() => {
      const root = document.querySelector('.chat-scroll')
      if (root) root.scrollTop = 0
    })
    await page.waitForTimeout(500)
    indicators = await readIndicators(page)
    assertCurrentTurn(indicators, longTurns, 1, '普通会话滚到最顶', { skipGraph: true })

    const compactTurns = await sessionTurns(base, token, 'compact-long')
    assert.ok(compactTurns.length >= 3, `压缩后保留多轮的会话不是多于两轮（${compactTurns.length}）`)
    await openSession(page, 'compact-long')
    for (const no of await reachableTurnNos(page, compactTurns)) {
      await bringTurnToTop(page, compactTurns[no - 1].messageId, no === 1)
      const state = await readIndicators(page)
      assertCurrentTurn(state, compactTurns, no, `压缩会话第 ${no} 轮贴顶`, { checkTop: true, skipGraph: true })
    }
    await scrollToBottom(page)
    indicators = await readIndicators(page)
    assertCurrentTurn(indicators, compactTurns, compactTurns.length, '压缩会话滚到最底', { skipGraph: true })
  })

  desktop('[CONV-27] 视口顶部所在的轮：会话图高亮同一轮（普通会话、压缩会话）', async (page) => {
    const problems = []
    const check = async (label, fn) => {
      try {
        await fn()
      } catch (error) {
        problems.push(error instanceof Error ? error.message : String(error))
      }
    }

    const longTurns = await sessionTurns(base, token, 'turns-long')
    await openSession(page, 'turns-long')
    await ensureGraph(page)
    for (const no of await reachableTurnNos(page, longTurns)) {
      await check(`普通会话第 ${no} 轮`, async () => {
        await bringTurnToTop(page, longTurns[no - 1].messageId, no === 1)
        const indicators = await readIndicators(page)
        assertCurrentTurn(indicators, longTurns, no, `普通会话第 ${no} 轮贴顶（会话图）`, { checkTop: true })
      })
    }
    await check('普通会话滚到最底', async () => {
      await scrollToBottom(page)
      await waitForCurrentTurn(page, longTurns.length, '普通会话滚到最底')
      const indicators = await readIndicators(page)
      assertCurrentTurn(indicators, longTurns, longTurns.length, '普通会话滚到最底（会话图）')
    })

    const compactTurns = await sessionTurns(base, token, 'compact-long')
    await openSession(page, 'compact-long')
    await ensureGraph(page)
    for (const no of await reachableTurnNos(page, compactTurns)) {
      await check(`压缩会话第 ${no} 轮`, async () => {
        await bringTurnToTop(page, compactTurns[no - 1].messageId, no === 1)
        const state = await readIndicators(page)
        assertCurrentTurn(state, compactTurns, no, `压缩会话第 ${no} 轮贴顶（会话图）`, { checkTop: true })
      })
    }
    if (problems.length) throw new Error(`会话图高亮与当前轮不一致：\n${problems.join('\n')}`)
  })

  desktop('[CONV-27] 点轮次图一行跳转后，滚轮改按视口顶部', async (page) => {
    const turns = await sessionTurns(base, token, 'turns-long')
    await openSession(page, 'turns-long')
    await ensureGraph(page)
    await scrollToBottom(page)
    const visible = await openRail(page)
    assert.ok(visible.length >= 4, `轮次图展开后可见行不足（${visible.length}）`)
    const target = visible[1]
    await page.mouse.click(target.x, target.y)
    await waitForCurrentTurn(page, target.no, '点轮次图一行')
    // 刚跳转完：三处都是跳转目标，不管视口顶部落在哪一轮。
    let indicators = await readIndicators(page)
    assertCurrentTurn(indicators, turns, target.no, `点轮次图第 ${target.no} 轮后`)

    // 鼠标移到对话区再滚轮：当前轮改按视口顶部所在的轮。
    const box = await page.locator('.chat-scroll').boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, 420)
    await page.waitForTimeout(900)
    indicators = await readIndicators(page)
    // 滚到最底时按 CONV-27 是最后一轮；否则按视口顶部所在的轮。
    const topNo = indicators.atBottom
      ? turns.length
      : turns.findIndex((turn) => turn.messageId === indicators.topTurnId) + 1
    assert.ok(topNo >= 1, `滚动后视口顶部所在的行不是任何一轮的开头：${indicators.topTurnId}`)
    assert.notEqual(topNo, target.no, '滚轮后当前轮仍停在跳转目标上，没有按视口顶部更新')
    assertCurrentTurn(indicators, turns, topNo, '滚轮后', { checkTop: !indicators.atBottom })
  })

  desktop('[CONV-27] 点会话图节点跳转：三处都指被点的那一轮', async (page) => {
    const turns = await sessionTurns(base, token, 'turns-long')
    await openSession(page, 'turns-long')
    await ensureGraph(page)
    const nodes = page.locator('[data-group="graph"] [data-graph-turn-id]')
    const count = await nodes.count()
    assert.ok(count >= 5, `会话图节点不足（${count}）`)
    const picks = [
      { index: count - 1, label: '最后一个节点' },
      { index: count - 2, label: '倒数第二个节点' },
      { index: Math.floor(count / 2), label: '中间一个节点' },
    ]
    for (const pick of picks) {
      const node = nodes.nth(pick.index)
      const messageId = await node.getAttribute('data-graph-turn-id')
      const no = turns.findIndex((turn) => turn.messageId === messageId) + 1
      assert.ok(no >= 1, `会话图节点 ${messageId} 不在接口的轮里`)
      await node.click()
      await waitForCurrentTurn(page, no, `点会话图第 ${no} 轮`)
      const indicators = await readIndicators(page)
      assertCurrentTurn(indicators, turns, no, `点会话图${pick.label}（第 ${no} 轮）`)
    }
  })

  mobile('[CONV-27] 手机顶栏：视口顶部与最底', async (page) => {
    const turns = await sessionTurns(base, token, 'turns-long')
    await openSession(page, 'turns-long')
    for (const no of await reachableTurnNos(page, turns)) {
      await bringTurnToTop(page, turns[no - 1].messageId, no === 1)
      const indicators = await readIndicators(page)
      assertCurrentTurn(indicators, turns, no, `手机第 ${no} 轮贴顶`, { checkTop: true })
    }
    await scrollToBottom(page)
    const indicators = await readIndicators(page)
    assert.ok(indicators.atBottom, '手机上滚到了最底')
    assertCurrentTurn(indicators, turns, turns.length, '手机滚到最底')
  })

  desktop('[CONV-27] 运行中新增一轮：M 加一、贴底时当前轮是最后一轮', async (page) => {
    await gotoSession(page, 'live-turn')
    await scrollToBottom(page)
    const before = await sessionTurns(base, token, 'live-turn')
    const input = page.locator('[aria-label="消息输入框"]')
    await input.waitFor({ timeout: 15_000 })
    await input.fill('新增一轮：请回复一句')
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      (total) => {
        const count = document.querySelector('.turn-count')?.textContent ?? ''
        return new RegExp(`第 ${total} / ${total} 轮`).test(count)
      },
      before.length + 1,
      { timeout: 30_000 },
    )
    const after = await sessionTurns(base, token, 'live-turn')
    assert.equal(after.length, before.length + 1, `运行中新增一轮后接口轮数没有加一（${before.length} → ${after.length}）`)
    await page.waitForTimeout(400)
    const indicators = await readIndicators(page)
    assert.ok(indicators.atBottom, '新增一轮后没有停在底部')
    assertCurrentTurn(indicators, after, after.length, '运行中新增一轮后（贴底）')
  })

  desktop('[TREE-30] 压缩过的会话：摘要行在首行、只列当前线的轮、摘要可展开', async (page) => {
    const session = await api(base, token, '/api/sessions/compact')
    const turns = session.turns
    const summaryId = session.lines.at(-1)?.summaryId
    assert.ok(summaryId, '压缩过的会话没有原线')
    const summaryText = session.messages.find((message) => message.id === summaryId)?.compaction?.summary
    assert.ok(summaryText, '摘要消息里没有摘要全文')
    await openSession(page, 'compact')

    const firstRow = await page.evaluate(() => {
      const row = document.querySelector('.chat-scroll .msg-row[data-message-id]')
      return row
        ? {
            id: row.getAttribute('data-message-id'),
            summary: row.getAttribute('data-compaction-notice'),
            turn: row.getAttribute('data-turn-id'),
          }
        : null
    })
    assert.ok(firstRow, '对话区里没有任何消息行')
    assert.equal(firstRow.id, summaryId, `对话区第一行不是摘要行（${firstRow.id}）`)
    assert.equal(firstRow.summary, 'true', '摘要行没有摘要标记')
    assert.equal(firstRow.turn, null, '摘要行带了轮开头标记')

    await assertReadoutMatchesTurns(page, turns, '压缩过的会话')
    await assertTurnRowsMatchTurns(page, turns, '压缩过的会话')
    await assertRailMatchesTurns(page, turns, '压缩过的会话')
    assert.equal(turns[0].turn, 1, '压缩后当前线的轮号没有从 1 起')

    const notice = page.locator(`[data-compaction-notice][data-message-id="${summaryId}"]`)
    await notice.getByRole('button', { name: '展开摘要' }).click()
    await notice.getByText(summaryText, { exact: false }).first().waitFor({ timeout: 8_000 })

    await reloadSession(page)
    await assertReadoutMatchesTurns(page, turns, '压缩过的会话（刷新后）')
    await assertTurnRowsMatchTurns(page, turns, '压缩过的会话（刷新后）')
    const reloadedFirst = await page.evaluate(() => document.querySelector('.chat-scroll .msg-row[data-message-id]')?.getAttribute('data-message-id'))
    assert.equal(reloadedFirst, summaryId, '刷新后对话区第一行不再是摘要行')
  })

  desktop('[TREE-30] 界面上触发压缩：不刷新页面变成摘要行 + 保留轮，三处一致', async (page) => {
    const created = await api(base, token, '/api/sessions', {
      method: 'POST',
      body: JSON.stringify({
        cwd: repo,
        profileId: 'p-main',
        groupId: 'g1',
        model: 'mock-1',
        permissionMode: 'bypassPermissions',
        title: '压缩成线回归',
      }),
    })
    try {
      await gotoSession(page, created.id)
      const input = page.locator('[aria-label="消息输入框"]')
      await input.waitFor({ timeout: 15_000 })
      for (const text of ['第一轮：整理需求', '第二轮：开始实现', '第三轮：补测试']) {
        const before = (await sessionTurns(base, token, created.id)).length
        await input.fill(text)
        await page.keyboard.press('Enter')
        await page.waitForFunction(
          (want) => document.querySelectorAll('.chat-scroll .msg-row[data-turn-id]').length >= want,
          before + 1,
          { timeout: 30_000 },
        )
        await page.waitForTimeout(300)
      }
      const beforeCompact = await sessionTurns(base, token, created.id)
      assert.equal(beforeCompact.length, 3, `压缩前接口只有 ${beforeCompact.length} 轮`)

      const meter = page.locator('button[aria-label^="上下文"], button[aria-label="暂无上下文数据"]').first()
      await meter.waitFor({ timeout: 20_000 })
      await meter.click()
      await page.getByRole('button', { name: '压缩上下文（/compact）' }).click()
      const dialog = page.getByRole('dialog', { name: '压缩上下文' })
      await dialog.waitFor()
      await dialog.getByRole('button', { name: '压缩上下文', exact: true }).click()
      await page.locator('[data-compaction-notice]').first().waitFor({ state: 'visible', timeout: 60_000 })
      await page.waitForTimeout(800)

      // 不刷新页面：接口、对话区、轮次图、三处当前轮同时变成压缩后的样子。
      const afterCompact = await api(base, token, `/api/sessions/${created.id}`)
      const turns = afterCompact.turns
      const summaryId = afterCompact.lines.at(-1)?.summaryId
      assert.ok(summaryId, '压缩后没有原线')
      const firstRow = await page.evaluate(() => {
        const row = document.querySelector('.chat-scroll .msg-row[data-message-id]')
        return { id: row?.getAttribute('data-message-id'), summary: row?.getAttribute('data-compaction-notice') }
      })
      assert.equal(firstRow.id, summaryId, `压缩后对话区第一行不是摘要行（${firstRow.id}）`)
      assert.equal(firstRow.summary, 'true', '压缩后摘要行没有摘要标记')
      await assertReadoutMatchesTurns(page, turns, '界面触发压缩后')
      await assertTurnRowsMatchTurns(page, turns, '界面触发压缩后')
      await assertRailMatchesTurns(page, turns, '界面触发压缩后')
      const indicators = await readIndicators(page)
      assert.equal(indicators.summaryRows.length, 1, `压缩后摘要行数量不是 1（${indicators.summaryRows.length}）`)
      // 手动压缩不保留轮：当前线只剩摘要，三处都不再指示任何一轮。
      if (turns.length === 0) assertNoTurns(indicators, '界面触发压缩后')
      else assertCurrentTurn(indicators, turns, turns.length, '界面触发压缩后（停在底部）')

      await reloadSession(page)
      await assertReadoutMatchesTurns(page, turns, '界面触发压缩后（刷新）')
      const reloaded = await page.evaluate(() => ({
        first: document.querySelector('.chat-scroll .msg-row[data-message-id]')?.getAttribute('data-message-id'),
        summary: document.querySelectorAll('[data-compaction-notice]').length,
      }))
      assert.equal(reloaded.first, summaryId, '刷新后对话区第一行不再是摘要行')
      assert.equal(reloaded.summary, 1, `刷新后摘要行数量不是 1（${reloaded.summary}）`)
    } finally {
      await api(base, token, `/api/sessions/${created.id}?deleteWorktree=false`, { method: 'DELETE' }).catch(() => {})
    }
  })

  desktop('[TREE-30] 撤销压缩：摘要行消失、回到压缩前的线（含连续两次）', async (page) => {
    const undoLatest = async () => {
      const notice = page.locator('[data-compaction-notice]').first()
      await notice.waitFor({ state: 'visible', timeout: 20_000 })
      await notice.getByTestId('compaction-undo').click()
      const dialog = page.getByRole('dialog', { name: '撤销压缩' })
      await dialog.waitFor()
      await dialog.getByRole('button', { name: '撤销压缩', exact: true }).click()
      await page.waitForTimeout(500)
    }

    // 压缩过一次：撤销后摘要行消失，原线内容回到当前线。
    await openSession(page, 'compact-undo')
    const before = (await api(base, token, '/api/sessions/compact-undo')).turns
    assert.equal(before.length, 2, `压缩会话撤销前不是 2 轮（${before.length}）`)
    await undoLatest()
    await page.waitForFunction(
      () => document.querySelectorAll('[data-compaction-notice]').length === 0,
      null,
      { timeout: 25_000 },
    )
    const restored = await api(base, token, '/api/sessions/compact-undo')
    assert.equal(await page.locator('[data-compaction-notice]').count(), 0, '撤销后摘要行没有消失')
    await assertReadoutMatchesTurns(page, restored.turns, '撤销压缩后')
    await assertTurnRowsMatchTurns(page, restored.turns, '撤销压缩后')
    assert.ok(restored.turns.length > before.length, `撤销后轮数没有恢复（${before.length} → ${restored.turns.length}）`)
    const restoredText = await page.locator('.chat-scroll').innerText()
    assert.match(restoredText, /旧轮一：改造登录/, '撤销后原线被压掉的内容没有回到当前线')
    await reloadSession(page)
    await assertReadoutMatchesTurns(page, restored.turns, '撤销压缩后（刷新）')
    assert.equal(await page.locator('[data-compaction-notice]').count(), 0, '刷新后摘要行又出现了')

    // 连续压缩两次：每次撤销后只剩最近一次压缩的摘要行，且它带撤销入口。
    await openSession(page, 'compact-undo2')
    assert.equal((await api(base, token, '/api/sessions/compact-undo2')).lines.length, 2, '连续压缩两次的会话没有两条原线')
    assert.equal(await page.locator('[data-compaction-notice]').count(), 1, '连续压缩两次后摘要行不是 1 条')
    await undoLatest()
    await page.waitForFunction(
      () => document.querySelectorAll('[data-compaction-notice]').length === 1,
      null,
      { timeout: 25_000 },
    )
    const afterFirst = await api(base, token, '/api/sessions/compact-undo2')
    await assertReadoutMatchesTurns(page, afterFirst.turns, '连续两次压缩撤销一次后')
    const remaining = await page.evaluate(() =>
      [...document.querySelectorAll('[data-compaction-notice]')].map((el) => ({
        id: el.getAttribute('data-message-id'),
        undo: !!el.querySelector('[data-testid="compaction-undo"]'),
      })),
    )
    assert.equal(remaining.length, 1, `撤销一次后应只剩 1 条摘要行（${remaining.length}）`)
    assert.equal(remaining[0].id, 'uo2-summary-1', `撤销一次后剩下的摘要行不是线 1 的摘要（${remaining[0].id}）`)
    assert.equal(remaining[0].undo, true, '撤销一次后剩下的摘要行没有撤销入口')
    await assertReadoutMatchesTurns(page, afterFirst.turns, '连续两次压缩撤销一次后')
    await undoLatest()
    await page.waitForFunction(
      () => document.querySelectorAll('[data-compaction-notice]').length === 0,
      null,
      { timeout: 25_000 },
    )
    const afterSecond = await api(base, token, '/api/sessions/compact-undo2')
    await assertReadoutMatchesTurns(page, afterSecond.turns, '连续两次压缩都撤销后')
    await assertTurnRowsMatchTurns(page, afterSecond.turns, '连续两次压缩都撤销后')
    assert.equal(afterSecond.turns.length, 4, `两次撤销后轮数不是 4（${afterSecond.turns.length}）`)
    await reloadSession(page)
    assert.equal(await page.locator('[data-compaction-notice]').count(), 0, '刷新后两次撤销的摘要行又出现了')
    await assertReadoutMatchesTurns(page, afterSecond.turns, '连续两次压缩都撤销后（刷新）')
  })

  desktop('[TREE-30] [CONV-26] [CONV-27] 真实流程：发几轮、压缩、再发一轮、撤销，全程轮与当前轮一致', async (page) => {
    const created = await api(base, token, '/api/sessions', {
      method: 'POST',
      body: JSON.stringify({
        cwd: repo,
        profileId: 'p-main',
        groupId: 'g1',
        model: 'mock-1',
        permissionMode: 'bypassPermissions',
        title: '真实流程回归',
      }),
    })
    try {
      await gotoSession(page, created.id)
      const input = page.locator('[aria-label="消息输入框"]')
      await input.waitFor({ timeout: 15_000 })
      const sendTurn = async (text) => {
        const before = (await sessionTurns(base, token, created.id)).length
        await scrollToBottom(page)
        await input.fill(text)
        await page.keyboard.press('Enter')
        await page.waitForFunction(
          (want) => document.querySelectorAll('.chat-scroll .msg-row[data-turn-id]').length >= want,
          before + 1,
          { timeout: 30_000 },
        )
        await page.waitForTimeout(500)
        const turns = await sessionTurns(base, token, created.id)
        if (turns.length > 1) await waitForCurrentTurn(page, turns.length, '真实流程贴底')
        await scrollToBottom(page)
        const indicators = await readIndicators(page)
        assertCurrentTurn(indicators, turns, turns.length, `真实流程第 ${turns.length} 轮（贴底）`, { allowSingle: true })
        return turns
      }

      let turns = await sendTurn('真实流程第一轮：读一下 README')
      assert.equal(turns.length, 1, '真实流程第一轮后接口轮数不是 1')
      turns = await sendTurn('真实流程第二轮：跑一下测试')
      turns = await sendTurn('真实流程第三轮：总结结果')
      assert.equal(turns.length, 3, '真实流程三轮后接口轮数不是 3')

      // 界面上触发压缩，不刷新页面。
      const meter = page.locator('button[aria-label^="上下文"], button[aria-label="暂无上下文数据"]').first()
      await meter.waitFor({ timeout: 20_000 })
      await meter.click()
      await page.getByRole('button', { name: '压缩上下文（/compact）' }).click()
      const dialog = page.getByRole('dialog', { name: '压缩上下文' })
      await dialog.waitFor()
      await dialog.getByRole('button', { name: '压缩上下文', exact: true }).click()
      await page.locator('[data-compaction-notice]').first().waitFor({ state: 'visible', timeout: 60_000 })
      await page.waitForTimeout(800)
      const compacted = await api(base, token, `/api/sessions/${created.id}`)
      await assertReadoutMatchesTurns(page, compacted.turns, '真实流程压缩后')
      await assertTurnRowsMatchTurns(page, compacted.turns, '真实流程压缩后')
      await scrollToBottom(page)
      let indicators = await readIndicators(page)
      if (compacted.turns.length === 0) assertNoTurns(indicators, '真实流程压缩后')
      else
        assertCurrentTurn(indicators, compacted.turns, compacted.turns.length, '真实流程压缩后（贴底）', {
          allowSingle: true,
        })

      // 压缩后再发一轮：接在新线上，轮数加一。
      const afterMore = await sendTurn('真实流程第四轮：继续收尾')
      assert.equal(afterMore.length, compacted.turns.length + 1, '压缩后再发一轮接口轮数没有加一')
      assert.equal(await page.locator('[data-compaction-notice]').count(), 1, '压缩后再发一轮后摘要行数量变了')
      await assertReadoutMatchesTurns(page, afterMore, '压缩后再发一轮')
      await assertTurnRowsMatchTurns(page, afterMore, '压缩后再发一轮')

      // 撤销：回到压缩前那条线的内容，之后新增的那一轮仍在。
      const notice = page.locator('[data-compaction-notice]').first()
      await notice.getByTestId('compaction-undo').click()
      const undoDialog = page.getByRole('dialog', { name: '撤销压缩' })
      await undoDialog.waitFor()
      await undoDialog.getByRole('button', { name: '撤销压缩', exact: true }).click()
      await page.waitForFunction(
        () => document.querySelectorAll('[data-compaction-notice]').length === 0,
        null,
        { timeout: 25_000 },
      )
      await page.waitForTimeout(600)
      const undone = await api(base, token, `/api/sessions/${created.id}`)
      assert.equal(undone.turns.length, 4, `撤销后轮数不是 4（${undone.turns.length}）`)
      await assertReadoutMatchesTurns(page, undone.turns, '真实流程撤销后')
      await assertTurnRowsMatchTurns(page, undone.turns, '真实流程撤销后')
      const text = await page.locator('.chat-scroll').innerText()
      assert.match(text, /真实流程第一轮/, '撤销后压缩前的内容没有回到当前线')
      assert.match(text, /真实流程第四轮/, '撤销后压缩后新增的那一轮不在了')
      await scrollToBottom(page)
      indicators = await readIndicators(page)
      assertCurrentTurn(indicators, undone.turns, undone.turns.length, '真实流程撤销后（贴底）', { allowSingle: true })

      await reloadSession(page)
      await assertReadoutMatchesTurns(page, undone.turns, '真实流程撤销后（刷新）')
      assert.equal(await page.locator('[data-compaction-notice]').count(), 0, '刷新后撤销掉的摘要行又出现了')
    } finally {
      await api(base, token, `/api/sessions/${created.id}?deleteWorktree=false`, { method: 'DELETE' }).catch(() => {})
    }
  })

  desktop('[TREE-30] 界面上手动压缩后会话图卡片仍在（摘要节点 + 原线段）、上下文对话占用变小；撤销后都恢复', async (page) => {
    // 专属种子（tree30-graph）：它在种子里带着上一次请求校准后的上下文（对话 233），
    // 用例会压缩、撤销这条会话，不碰共享种子；重试前先用接口把它撤销回压缩前。
    const sessionId = 'tree30-graph'
    const problems = []
    const sessionOf = () => api(base, token, `/api/sessions/${sessionId}`)

    let seeded = await sessionOf()
    while (seeded.lines.length > 0) {
      const latest = seeded.lines[seeded.lines.length - 1]
      const undo = await api(
        base,
        token,
        `/api/sessions/${sessionId}/compaction/${encodeURIComponent(latest.summaryId)}/undo`,
        { method: 'POST' },
      )
      if (!undo) break
      seeded = await sessionOf()
    }
    assert.equal(seeded.turns.length, 3, `夹具不对：种子会话不是 3 轮（${seeded.turns.length}）`)

    await openSession(page, sessionId)
    // 打开信息面板，展开会话图与上下文两张卡片。
    if (!(await page.locator('[data-group="graph"]').count())) {
      await page.getByRole('button', { name: '切换信息面板' }).first().click()
    }
    await expandGroup(page, 'graph')
    await expandGroup(page, 'context')
    await page.locator('[data-group="graph"] [data-graph-turn-id]').first().waitFor({ timeout: 15_000 })
    await page.locator('[data-group="context"] [data-context-card]').first().waitFor({ timeout: 15_000 })

    const beforeGraph = await readGraphState(page)
    const beforeConv = await readConversationTokens(page)
    if (beforeGraph.turns !== 3) {
      problems.push(`压缩前会话图的轮节点是 ${beforeGraph.turns} 个，期望 3 个`)
    }
    if (!beforeConv || beforeConv.tokens === null || beforeConv.tokens <= 0) {
      problems.push(`压缩前上下文面板读不到「对话」占用（${JSON.stringify(beforeConv)}）`)
    }

    // 界面上手动压缩（不保留轮）：圆环 → 压缩上下文（/compact） → 对话框确认。
    const meter = page.locator('button[aria-label^="上下文"], button[aria-label="暂无上下文数据"]').first()
    await meter.waitFor({ timeout: 20_000 })
    await meter.click()
    await page.getByRole('button', { name: '压缩上下文（/compact）' }).click()
    const dialog = page.getByRole('dialog', { name: '压缩上下文' })
    await dialog.waitFor()
    await dialog.getByRole('button', { name: '压缩上下文', exact: true }).click()
    await page.locator('[data-compaction-notice]').first().waitFor({ state: 'visible', timeout: 60_000 })
    await page.waitForTimeout(1_000)

    const compacted = await sessionOf()
    if (compacted.turns.length !== 0) {
      problems.push(`手动压缩不保留轮，当前线却还有 ${compacted.turns.length} 轮`)
    }
    if (compacted.lines.length !== 1) {
      problems.push(`压缩后原线不是 1 条（${compacted.lines.length}）`)
    }

    // 会话图卡片仍在，里面有摘要节点与原线段（TREE-30：压缩在会话图上开出一条新线）。
    const afterGraph = await waitGraphState(
      page,
      (state) => state.card && state.summary >= 1 && state.line >= 1,
      12_000,
    )
    if (!afterGraph.card) {
      problems.push('压缩后右栏的会话图卡片不见了（[data-group="graph"] 不在）')
    } else {
      if (afterGraph.summary < 1) {
        problems.push(
          `压缩后会话图里没有摘要节点（节点 ${afterGraph.nodes} 个：轮 ${afterGraph.turns}、原线 ${afterGraph.line}）`,
        )
      }
      if (afterGraph.line < 1) {
        problems.push(
          `压缩后会话图里没有原线段（节点 ${afterGraph.nodes} 个：摘要 ${afterGraph.summary}、轮 ${afterGraph.turns}）`,
        )
      }
    }

    const afterConv = await readConversationTokens(page)
    if (!afterConv || afterConv.tokens === null) {
      problems.push(`压缩后上下文面板读不到「对话」占用（${JSON.stringify(afterConv)}）`)
    } else if (!(afterConv.tokens < beforeConv.tokens)) {
      problems.push(
        `压缩后上下文面板的「对话」占用没有变小（压缩前「${beforeConv.text}」，压缩后「${afterConv.text}」）`,
      )
    }

    // 摘要行上撤销压缩（有确认就确认），全程不刷新页面。
    const notice = page.locator('[data-compaction-notice]').first()
    await notice.getByTestId('compaction-undo').click()
    const undoDialog = page.getByRole('dialog', { name: '撤销压缩' })
    await undoDialog.waitFor()
    await undoDialog.getByRole('button', { name: '撤销压缩', exact: true }).click()
    await page.waitForFunction(() => document.querySelectorAll('[data-compaction-notice]').length === 0, null, {
      timeout: 25_000,
    })
    await page.waitForTimeout(1_000)

    const undone = await sessionOf()
    if (undone.lines.length !== 0) problems.push(`撤销后仍有 ${undone.lines.length} 条原线`)
    if (undone.turns.length !== 3) problems.push(`撤销后当前线是 ${undone.turns.length} 轮，期望 3 轮`)

    // 会话图重新取数：没有摘要节点与原线段，轮的节点数回到压缩前。
    const restoredGraph = await waitGraphState(
      page,
      (state) => state.summary === 0 && state.line === 0 && state.turns === 3,
      12_000,
    )
    if (restoredGraph.summary > 0) problems.push(`撤销后会话图里仍有 ${restoredGraph.summary} 个摘要节点`)
    if (restoredGraph.line > 0) problems.push(`撤销后会话图里仍有 ${restoredGraph.line} 个原线段节点`)
    if (restoredGraph.turns !== 3) {
      problems.push(`撤销后会话图的轮节点是 ${restoredGraph.turns} 个，期望 3 个`)
    }

    // 「回到压缩前相当」：压缩前是上一次请求校准后的实测，撤销后是重新估算，只要求同一量级。
    const restoredConv = await readConversationTokens(page)
    if (!restoredConv || restoredConv.tokens === null) {
      problems.push(`撤销后上下文面板读不到「对话」占用（${JSON.stringify(restoredConv)}）`)
    } else if (beforeConv && beforeConv.tokens > 0) {
      const low = Math.round(beforeConv.tokens * 0.4)
      const high = Math.round(beforeConv.tokens * 2.5)
      if (restoredConv.tokens < low || restoredConv.tokens > high) {
        problems.push(
          `撤销后上下文面板的「对话」占用与压缩前相差过大（压缩前「${beforeConv.text}」，撤销后「${restoredConv.text}」）`,
        )
      }
    }

    assert.equal(problems.length, 0, `界面上的压缩与撤销不满足 TREE-30：\n- ${problems.join('\n- ')}`)
  })

}
