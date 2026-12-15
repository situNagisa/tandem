#!/usr/bin/env node
/**
 * 账号、分组与模型（Key、倍率、模型菜单、思考强度、上下文、额度交接）。
 *
 * 用例由 e2e/regression.mjs 统一调度（同一临时 Host、同一组浏览器上下文）；
 * 夹具与页面助手见 ./lib/。用例顺序按拆分前的全局顺序排列。
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { AxeBuilder } from '@axe-core/playwright'
import WebSocket from 'ws'
import { DESKTOP, HOST_ENTRY, MOBILE, ROOT, SMALL, listen, sleep } from './lib/common.mjs'
import { createMockProvider, isTitleRequest, lastAnthropicUserText } from './lib/mock-provider.mjs'
import {
  api,
  auditA11y,
  assertNoOverflow,
  freeTcpPort,
  importSeededProfiles,
  seedData,
  seedEvals,
  seedPreviewApp,
  seedRepo,
  seedWiki,
  startHost,
  startWorkstation,
  waitAnimations,
  waitForValue,
  withinViewport,
  writeJson,
  wsInboxSnapshot,
  wsSessionSnapshot,
} from './lib/seeds.mjs'
import { runWorkstationCheck } from '../workstation-check.mjs'
import { killExecutorsUnder, runExecutorCheck } from '../executor-check.mjs'

/** 官方模型表数据文件的格式版本，唯一出处是协议包。 */
const { MODEL_PRICE_TABLE_VERSION } = await import(
  pathToFileURL(path.join(ROOT, 'packages/protocol/dist/model-prices.js')).href
)

/** 写测试自己的型号进官方模型表用的厂商：内置快照里它没有档位与分段价，回环 JSON 定价页能原样写回。 */
const FIXTURE_VENDOR = 'kimi'

export const feature = 'model-accounts'
// 拆分前的全局用例序号：入口据此排序，保证全量执行顺序与拆分前完全一致。
export const order = [21, 22, 23, 34, 35, 37, 80, 81, 82, 83, 91, 114, 115, 220, 220.5, 221, 222, 223, 224, 225, 226, 227, 228, 236, 239, 241, 250, 251, 252, 260, 323, 324, 330, 331, 332, 333, 334, 335, 336, 337, 338, 339, 340, 341, 342, 343, 344, 345]

/** 打开设置里的「模型价格」页：导航分组可折叠，先全部展开，再按页面名点开。 */
async function openModelPrices(page) {
  const dialog = page.getByRole('dialog', { name: '设置' })
  if (!(await dialog.isVisible().catch(() => false))) {
    await page.locator('aside').getByRole('button', { name: '设置', exact: true }).click()
  }
  await dialog.waitFor({ state: 'visible', timeout: 10_000 })
  const nav = dialog.getByRole('navigation', { name: '设置页签' })
  const collapsed = nav.locator('[data-settings-group] > button[aria-expanded="false"]')
  for (let index = 0; index < 10 && (await collapsed.count()) > 0; index += 1) {
    await collapsed.first().click()
  }
  const direct = nav.getByRole('button', { name: '模型价格', exact: true }).first()
  if (await direct.count()) {
    await direct.click()
  } else {
    // 实现也可能把它放在「账号与模型」页的子页签里。
    await nav.getByRole('button', { name: '账号与模型', exact: true }).first().click()
    await dialog.getByRole('button', { name: '模型价格', exact: true }).first().click()
  }
  await page.waitForTimeout(250)
  return dialog
}

/** 用量明细里按模型拆行：模型名（data-tip 是原始模型 id）到下一次出现金额/次数的容器。 */
async function usageRows(card) {
  return card.evaluate((root) =>
    [...root.querySelectorAll('[data-tip]')].map((el) => {
      let node = el
      while (node && node !== root && !/\d+\s*次/.test(node.innerText ?? '')) node = node.parentElement
      return {
        model: el.getAttribute('data-tip') ?? '',
        text: (node?.innerText ?? '').trim(),
      }
    }),
  )
}

export function register(checks, ctx) {
  const {
    desktop,
    mobile,
    small,
    fb2102,
    fbAdjust,
    fbAdjustMobile,
    newPage,
    openSession,
    gotoSession,
    withNonGitSession,
    openExternal,
    waitOnline,
    waitModelReady,
    openSettings,
    closeSettings,
    openWorkstationPanel,
    withViewport,
    setTheme,
    clientHostIdOf,
    fix1323Shots,
    shot1323,
    useLightTheme,
    shotDir,
    boardCall,
    waitUntil,
    openBoardPage,
    boardColumn,
    boardCardIn,
    home,
    wsHome,
    configDir,
    repo,
    shots,
    hostId,
    token,
    wsBase,
    provider,
    mockPort,
    previewApp,
    today,
    dayString,
    browser,
    base,
    appUrl,
    seeded,
    host,
  } = ctx

  // ---------- 「模型价格」页：测试自己的官方表条目、手填格子与界面定位 ----------

  const priceApi = (pathname, init) => api(base, token, `/api/model-prices${pathname}`, init)
  const vendorApi = (id, suffix = '', init) =>
    api(base, token, `/api/model-prices/vendors/${encodeURIComponent(id)}${suffix}`, init)
  /** 手填 / 清空一个格子（清空传 null）。 */
  const setCell = (model, cell, value) =>
    priceApi('/custom/cell', { method: 'PUT', body: JSON.stringify({ model, cell, value }) })
  const customFor = async (model) => (await priceApi('')).custom?.models?.[model]

  /** 回环定价页：/pricing 是 JSON 规则读的 models，/efforts 是思考档位规则读的正文。 */
  const serveFixturePages = async ({ models, effortsText }) => {
    let payload = { models, effortsText }
    const server = http.createServer((req, res) => {
      if (req.url.startsWith('/efforts')) {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
        res.end(payload.effortsText ?? '')
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ models: payload.models }))
    })
    const port = await listen(server)
    const origin = `http://127.0.0.1:${port}`
    return {
      url: `${origin}/pricing`,
      effortsUrl: `${origin}/efforts`,
      /** 换掉页面上的内容：用例里分几步刷新时用。 */
      set: (next) => {
        payload = { ...payload, ...next }
      },
      close: () => server.close(),
    }
  }

  const pointVendorAt = (id, url, rules) =>
    vendorApi(id, '', {
      method: 'PUT',
      body: JSON.stringify({ source: url, rules: rules ?? [{ type: 'json', url, path: 'models' }] }),
    })
  const refreshVendor = async (id) => (await vendorApi(id, '/refresh', { method: 'POST', body: '{}' })).preview
  const applyPreview = (id, previewId, choices = []) =>
    vendorApi(id, '/apply', { method: 'POST', body: JSON.stringify({ previewId, choices }) })

  const restoreVendorConfig = (vendor) =>
    vendorApi(vendor.id, '', {
      method: 'PUT',
      body: JSON.stringify({ source: vendor.source, rules: vendor.rules ?? [] }),
    })

  /**
   * 把厂商的来源指向回环定价页并跑 fn：页面在 fn 期间一直提供（用例里可以再点刷新），跑完还原来源与规则。
   */
  const withVendorPointedAt = async (vendor, { models, efforts, effortsText }, fn) => {
    const pages = await serveFixturePages({ models, effortsText })
    try {
      const rules = [{ type: 'json', url: pages.url, path: 'models' }]
      if (efforts) rules.push({ type: 'efforts', url: pages.effortsUrl, items: efforts })
      await pointVendorAt(vendor.id, pages.url, rules)
      return await fn(pages)
    } finally {
      await restoreVendorConfig(vendor).catch(() => undefined)
      pages.close()
    }
  }

  const fixtureVendor = async () => {
    const table = await priceApi('')
    const vendor = table.vendors.find((item) => item.id === FIXTURE_VENDOR) ?? table.vendors[0]
    assert.ok(vendor, '官方模型表里没有厂商')
    return vendor
  }

  /**
   * 恢复厂商的值：先清掉这一页的手填内容（否则恢复写入时会被当成冲突），再按用例开始时的型号与数值写回。
   * 刷新删不掉型号，用例加进去的型号会留在官方表里。
   */
  const restoreVendor = async (vendor) => {
    await priceApi(`/custom/vendors/${encodeURIComponent(vendor.id)}`, { method: 'DELETE' })
    const preview = await withVendorPointedAt(vendor, { models: vendor.models }, () => refreshVendor(vendor.id))
    await applyPreview(vendor.id, preview.previewId, [])
  }
  const restoreVendorAtEnd = (vendor) =>
    restoreVendor(vendor).catch((error) => {
      console.warn(`regression: 厂商「${vendor.label}」的值在用例结束后没有恢复：${error.message}`)
    })

  /**
   * 把测试型号写进官方模型表（保留该厂商原有型号），跑完恢复值。
   * 写入后立刻还原来源与规则，用例里看到的是厂商的官方来源。型号删不掉，所以每条用例要用自己的型号名：
   * 官方表里已有的同名型号，取值不同的字段不会被这次刷新改掉。
   */
  const withOfficialModels = async (models, fn, options = {}) => {
    const vendor = await fixtureVendor()
    for (const entry of models) {
      const existing = vendor.models.find((item) => item.model === entry.model)
      const changed =
        existing && Object.keys(entry).some((key) => JSON.stringify(existing[key]) !== JSON.stringify(entry[key]))
      assert.ok(!changed, `夹具型号 ${entry.model} 已在官方模型表里且取值不同：刷新改不掉它，请给这条用例换一个型号名`)
    }
    const preview = await withVendorPointedAt(vendor, { models: [...vendor.models, ...models], ...options }, () =>
      refreshVendor(vendor.id),
    )
    await applyPreview(vendor.id, preview.previewId, [])
    try {
      return await fn(vendor)
    } finally {
      await restoreVendorAtEnd(vendor)
    }
  }

  const openPrices = async (page) => {
    const dialog = await openModelPrices(page)
    const content = dialog.locator('[data-settings-page-content]').first()
    await content.waitFor({ state: 'visible', timeout: 10_000 })
    return { dialog, content }
  }
  const showVendor = async (content, vendor) => {
    const section = content.locator(`[data-price-vendor="${vendor.id}"]`).first()
    if (!(await section.isVisible().catch(() => false))) {
      await content.locator('[data-price-vendor-tabs]').getByText(vendor.label, { exact: true }).first().click()
    }
    await section.waitFor({ state: 'visible', timeout: 10_000 })
    return section
  }
  const vendorOf = async (model) => {
    const table = await priceApi('')
    const vendor = table.vendors.find((item) => item.models.some((entry) => entry.model === model))
    assert.ok(vendor, `官方模型表里没有 ${model}`)
    return vendor
  }
  const modelRow = async (content, model) => {
    const section = await showVendor(content, await vendorOf(model))
    const row = section.locator('tr').filter({ hasText: model }).first()
    await row.waitFor({ timeout: 10_000 })
    return row
  }
  /** 某个型号占的全部行：模型名单元格跨几行，这个型号就占几行。 */
  const modelRows = async (content, model) => {
    const section = await showVendor(content, await vendorOf(model))
    const count = await section.locator('tr').evaluateAll((rows, name) => {
      const start = rows.findIndex((row) => (row.textContent ?? '').includes(name))
      if (start < 0) return 0
      const span = Number(rows[start].querySelector('td')?.getAttribute('rowspan') ?? 1)
      let marked = 0
      for (const row of rows.slice(start, start + span)) {
        row.setAttribute('data-e2e-model', name)
        marked += 1
      }
      return marked
    }, model)
    assert.ok(count > 0, `「模型价格」里没有 ${model} 这一行`)
    return section.locator(`tr[data-e2e-model="${model}"]`)
  }
  const priceCell = (scope, field, tier) =>
    scope
      .locator(`td[data-price-cell="${field}"]${tier ? `[data-price-tier="${tier}"]` : ':not([data-price-tier])'}`)
      .first()
  const customMark = (scope) => scope.locator('span[data-price-custom="true"]')
  /** 点开一个数值格：进入编辑后输入框在格子里；提交空内容即清空手填。 */
  const editCell = async (cell, value) => {
    await cell.click()
    const input = cell.locator('input').first()
    await input.waitFor({ state: 'visible', timeout: 5_000 })
    await input.fill(value)
    await input.press('Enter')
    await input.waitFor({ state: 'detached', timeout: 5_000 }).catch(() => {})
  }
  const EFFORT_BY = { anthropic: '（Anthropic）', openai: '（OpenAI）' }
  /**
   * 思考档位格的菜单：页面级按 aria-label 定位（菜单打开时设置弹窗的其余部分被标成 aria-hidden；
   * 预设二级菜单的读屏名取自「选择预设」，所以不用 role + 名称）。
   */
  const openEffortMenu = async (page, select, model, protocol) => {
    await select.click()
    const menu = page.locator(`[role="menu"][aria-label="${model} 的默认思考档位${EFFORT_BY[protocol] ?? ''}"]`)
    await menu.waitFor({ state: 'visible', timeout: 5_000 })
    return menu
  }
  /** 展开档位菜单里的「选择预设」。 */
  const openPresetMenu = async (page, menu, model, protocol) => {
    await menu.locator('[role="menuitem"][aria-haspopup="menu"]').filter({ hasText: /^选择预设/ }).hover()
    const presets = page.locator(`[role="menu"][aria-label="${model} 的思考档位预设${EFFORT_BY[protocol] ?? ''}"]`)
    await presets.waitFor({ state: 'visible', timeout: 5_000 })
    return presets
  }
  /** 关掉打开的菜单（子菜单逐层关）。 */
  const closeMenus = async (page) => {
    for (let index = 0; index < 4 && (await page.locator('[role="menu"]:visible').count()) > 0; index += 1) {
      await page.keyboard.press('Escape')
      await page.waitForTimeout(150)
    }
    assert.equal(await page.locator('[role="menu"]:visible').count(), 0, '菜单没有关掉')
  }
  /** 悬停提示的文字：标准 tooltip 或 title / data-tip / aria-label。 */
  const hintText = async (page, locator) => {
    await locator.hover()
    await page.waitForTimeout(300)
    const tip = page.locator('#tandem-tooltip[data-open]')
    const open = (await tip.count()) ? await tip.first().innerText() : ''
    const attrs = await locator.evaluate((el) =>
      [el, el.parentElement, el.closest('td')]
        .filter(Boolean)
        .map((node) => ['title', 'data-tip', 'aria-label'].map((name) => node.getAttribute(name) ?? '').join(' '))
        .join(' '),
    )
    return `${open}\n${attrs}`
  }

desktop('配额将尽时交接卡可切换备用分组', async (page) => {
      await openSession(page, 'quota')
      await waitOnline(page)
      await waitModelReady(page)
      const box = page.locator('[aria-label="消息输入框"]').first()
      await box.fill('第二轮：继续实现')
      await box.press('Enter')
      await page.getByText('配额主分组回复：第二次请求完成。').first().waitFor({ timeout: 20_000 })

      // 用量卡显示按当前速度的预估（受限于 Key 限流）
      const quotaLine = page.locator('[data-quota-line="usage"]')
      await quotaLine.waitFor({ state: 'visible', timeout: 10_000 })
      assert.match(await quotaLine.innerText(), /按当前速度约可再跑 \d+ 轮（受限于：Key 限流）/)

      // 主分组下一次请求 429：出现交接卡（默认策略「询问」）
      await box.fill('第三轮：继续实现')
      await box.press('Enter')
      const card = page.locator('[data-handoff-card="true"]')
      await card.waitFor({ state: 'visible', timeout: 20_000 })
      const cardText = await card.innerText()
      assert.match(cardText, /额度将尽/)
      assert.match(cardText, /切换到 .*备用分组/, `交接卡缺少备用分组：${cardText}`)
      await page.screenshot({ path: path.join(shots, 'quota-handoff-card.png') })

      await card.getByRole('button', { name: /^切换到 / }).click()
      await page.getByText(/已从 .* 交接到 /).first().waitFor({ timeout: 20_000 })
      await page.getByText('配额备用分组回复：已继续。').first().waitFor({ timeout: 20_000 })
      await page.screenshot({ path: path.join(shots, 'quota-handoff-switched.png') })

      const after = await api(base, token, '/api/sessions/quota')
      assert.equal(after.groupId, 'g-quota-backup', '切换后会话应使用备用分组')
      assert.equal(after.model, 'quota-backup-model', '切换后应使用备用分组的默认模型')
      assert.equal(after.handoff?.status, 'done', '交接状态应为 done')
      assert.ok(after.handoff?.checkpointId, '切换前应保存检查点')
      const checkpoints = await api(base, token, '/api/sessions/quota/checkpoints')
      assert.ok(
        checkpoints.some((item) => item.id === after.handoff.checkpointId),
        '检查点列表里找不到交接检查点',
      )
      const quotaAfter = page.locator('[data-quota-line="usage"]')
      assert.match(await quotaAfter.innerText(), /按当前速度约可再跑 \d+ 轮/)
    })

desktop('反馈0220#02：额度将尽时可继续使用当前分组跑完本轮', async (page) => {
      const outDir = path.join(shots, 'fix-0220c/regression')
      mkdirSync(outDir, { recursive: true })
      await openSession(page, 'quota-continue')
      await page.evaluate(() => document.documentElement.classList.add('dark'))
      await waitOnline(page)
      await waitModelReady(page)
      const box = page.locator('[aria-label="消息输入框"]').first()
      await box.fill('第二轮：用当前分组继续')
      await box.press('Enter')

      const card = page.locator('[data-handoff-card="true"]')
      await card.waitFor({ state: 'visible', timeout: 20_000 })
      const cardText = await card.innerText()
      assert.match(cardText, /额度将尽/, `交接卡缺少额度提示：${cardText}`)
      assert.match(cardText, /没有备用分组/, `交接卡不应有备用分组：${cardText}`)
      const firstButton = (await card.getByRole('button').first().innerText()).trim()
      assert.equal(firstButton, '继续使用当前分组', `继续按钮不在第一位：${firstButton}`)
      await page.screenshot({ path: path.join(outDir, 'handoff-continue-card.png') })

      await card.getByRole('button', { name: '继续使用当前分组' }).click()
      await page.getByText('继续使用当前分组后完成。').first().waitFor({ timeout: 20_000 })
      await page.screenshot({ path: path.join(outDir, 'handoff-continue-done.png') })

      const after = await api(base, token, '/api/sessions/quota-continue')
      assert.equal(after.handoff?.status, 'done', '继续后交接状态应为 done')
      assert.equal(after.groupId, 'g-continue', '继续使用当前分组不应切换分组')
      assert.equal(after.model, 'quota-continue-model', '继续使用当前分组不应切换模型')
      await page.waitForTimeout(300)
      assert.equal(await page.locator('[data-handoff-card="true"]').count(), 0, '继续后交接卡应消失')

      // 本会话后续同类提醒不再拦截：第 3 次请求仍 429，直接重试成功，不再弹卡。
      await box.fill('第三轮：继续用当前分组')
      await box.press('Enter')
      await page.getByText('继续后第三轮完成。').first().waitFor({ timeout: 20_000 })
      await page.waitForTimeout(300)
      assert.equal(await page.locator('[data-handoff-card="true"]').count(), 0, '继续后同类提醒不应再弹交接卡')
      await page.screenshot({ path: path.join(outDir, 'handoff-continue-next-turn.png') })
    })

desktop('反馈0220#02：关闭额度交接后不再出现交接卡', async (page) => {
      const outDir = path.join(shots, 'fix-0220c/regression')
      mkdirSync(outDir, { recursive: true })
      const original = await api(base, token, '/api/settings')
      try {
        await api(base, token, '/api/settings', {
          method: 'PUT',
          body: JSON.stringify({ handoff: { policy: 'off' } }),
        })
        await openSession(page, 'quota-off')
        await page.evaluate(() => document.documentElement.classList.add('dark'))
        await waitOnline(page)
        await waitModelReady(page)
        const box = page.locator('[aria-label="消息输入框"]').first()
        await box.fill('第二轮：关闭交接后继续')
        await box.press('Enter')
        await page.getByText('关闭交接后本轮完成。').first().waitFor({ timeout: 20_000 })
        await page.waitForTimeout(300)
        assert.equal(await page.locator('[data-handoff-card="true"]').count(), 0, '关闭交接后不应出现交接卡')
        const after = await api(base, token, '/api/sessions/quota-off')
        assert.notEqual(after.handoff?.status, 'pending', '关闭交接后不应产生待处理交接')
        await page.screenshot({ path: path.join(outDir, 'handoff-off-done.png') })
      } finally {
        await api(base, token, '/api/settings', {
          method: 'PUT',
          body: JSON.stringify({ handoff: original.handoff ?? { policy: 'ask' } }),
        })
      }
    })

desktop('模型菜单级联（账号 → 分组 → 模型）逐级飞出且不越界（#7-04）', async (page) => {
      await openSession(page, 'long')
      await waitModelReady(page)
      await page.getByRole('button', { name: '选择模型' }).first().click()
      const rootMenu = page.locator('[role="menu"]').first()
      await rootMenu.waitFor()
      withinViewport(await rootMenu.boundingBox(), DESKTOP, '模型菜单')
      assert.match(await rootMenu.innerText(), /切换账号/, '主菜单缺少「切换账号」级联入口')
      const accountTrigger = rootMenu.getByRole('menuitem', { name: /切换账号/ }).first()
      await accountTrigger.hover()
      const accountMenu = page.locator('[role="menu"][aria-label="切换账号"]').first()
      await accountMenu.waitFor({ state: 'visible' })
      withinViewport(await accountMenu.boundingBox(), DESKTOP, '切换账号子菜单')
      // 反馈 #7-04：悬停账号 → 右侧飞出分组，不允许在原地替换或出现返回行。
      assert.equal(
        await accountMenu.getByText(/返回|‹/).count(),
        0,
        '账号子菜单出现了「返回」式原地导航',
      )
      const mainAccount = accountMenu.getByRole('menuitem', { name: /主力账号/ }).first()
      await mainAccount.hover()
      const groupMenu = page.locator('[role="menu"][aria-label="主力账号"]').first()
      await groupMenu.waitFor({ state: 'visible', timeout: 5_000 })
      withinViewport(await groupMenu.boundingBox(), DESKTOP, '分组子菜单')
      assert.equal(
        await groupMenu.getByText(/返回|‹/).count(),
        0,
        '分组子菜单出现了「返回」式原地导航',
      )
      const backup = groupMenu.getByRole('menuitem', { name: /备用/ }).first()
      await backup.hover()
      const modelMenu = page.locator('[role="menu"][aria-label="主力账号 · 备用"]').first()
      await modelMenu.waitFor({ state: 'visible', timeout: 5_000 })
      withinViewport(await modelMenu.boundingBox(), DESKTOP, '模型子菜单')
      assert.ok((await modelMenu.getByRole('menuitem', { name: /O3/i }).count()) >= 1, '模型子菜单没有列出模型')
      const response = page.waitForResponse(
        (res) => res.url().includes('/api/sessions/long') && res.request().method() === 'PATCH',
        { timeout: 10_000 },
      )
      await modelMenu.getByRole('menuitem', { name: /O3/i }).click()
      await response
      await rootMenu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {})
      assert.match(await page.getByRole('button', { name: '选择模型' }).first().innerText(), /O3/, '选择后模型按钮未更新')
      const stored = await api(base, token, '/api/sessions/long')
      assert.equal(stored.model, 'o3', '会话模型未落库')
      assert.equal(stored.groupId, 'g2', '会话分组未落库')
    })

desktop('思考强度档位来自模型价格页选中的预设，名称用厂商叫法（#7-05）', async (page) => {
      // 档位来自「模型价格」页里选中的预设（升级时按旧规则选好）：o3 → openai-reasoning。
      await openSession(page, 'priced')
      await waitModelReady(page)
      await page.locator('button[aria-label^="选择模型"]').first().click()
      const menu = page.locator('[role="menu"][aria-label="选择模型"]').first()
      await menu.waitFor()
      const effortTrigger = menu.getByRole('menuitem', { name: /思考强度/ }).first()
      await effortTrigger.hover()
      const submenu = page.locator('[role="menu"][aria-label="思考强度"]').first()
      await submenu.waitFor({ state: 'visible', timeout: 5_000 })
      const text = await submenu.innerText()
      assert.match(text, /低 · low/, `o3 档位没有使用 reasoning_effort 原名：${text}`)
      assert.match(text, /中 · medium/, `o3 档位缺少 medium：${text}`)
      assert.match(text, /高 · high/, `o3 档位缺少 high：${text}`)
      assert.equal(await submenu.getByRole('menuitemradio', { name: '关', exact: true }).count(), 0, 'o3 不应出现「关」档位')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')

      // 升级时按旧规则给官方模型表里的型号一次性选好了预设：Sonnet 5.5 用 anthropic-adaptive
      // （档位按预设，没有 token 预算标签）。
      await openSession(page, 'claude-effort')
      await waitModelReady(page)
      await page.locator('button[aria-label^="选择模型"]').first().click()
      const claudeMenu = page.locator('[role="menu"][aria-label="选择模型"]').first()
      await claudeMenu.waitFor()
      const claudeEffortTrigger = claudeMenu.getByRole('menuitem', { name: /思考强度/ }).first()
      await claudeEffortTrigger.hover()
      const claudeSubmenu = page.locator('[role="menu"][aria-label="思考强度"]').first()
      await claudeSubmenu.waitFor({ state: 'visible', timeout: 5_000 })
      const claudeText = await claudeSubmenu.innerText()
      for (const label of ['低 · low', '中 · medium', '高 · high', '超高 · xhigh', '最高 · max']) {
        assert.ok(claudeText.includes(label), `Sonnet 5.5 缺少档位 ${label}：${claudeText}`)
      }
      assert.doesNotMatch(claudeText, /\d+K/, `adaptive 型号仍显示 token 预算标签：${claudeText}`)
      assert.equal(
        await claudeSubmenu.getByRole('menuitemradio', { name: '关', exact: true }).count(),
        0,
        'Sonnet 5.5 不能关闭思考，不应出现「关」',
      )
      assert.match(await claudeEffortTrigger.innerText(), /最高 · max/, '当前档位没有显示厂商原名')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')

      // 不支持思考的模型隐藏整个「思考强度」项。
      await openSession(page, 'nockpt')
      await waitModelReady(page)
      await page.locator('button[aria-label^="选择模型"]').first().click()
      const plainMenu = page.locator('[role="menu"][aria-label="选择模型"]').first()
      await plainMenu.waitFor()
      assert.equal(
        await plainMenu.getByRole('menuitem', { name: /思考强度/ }).count(),
        0,
        '未知/不支持思考的模型仍显示思考强度',
      )
      await page.keyboard.press('Escape')
    })

desktop('旧上下文快照的分母按当前型号与上下文选择实时计算', async (page) => {
      // 升级前落库的快照分母是 200K、longContext 缺省；Sonnet 5.5 官方 1M，初次打开就应是 1M。
      const legacy = await api(base, token, '/api/sessions/claude-legacy')
      assert.equal(legacy.context?.contextWindow, 1_000_000, '读取旧快照时分母没有按型号的上下文长度重算')
      await openSession(page, 'claude-legacy')
      if (!(await page.locator('[data-group]').count())) {
        await page.getByRole('button', { name: '切换信息面板' }).first().click()
      }
      const group = page.locator('[data-group="context"]').first()
      await group.waitFor({ state: 'visible', timeout: 15_000 })
      const card = group.locator('[data-context-card]').first()
      await card.waitFor({ state: 'visible', timeout: 15_000 })
      assert.match(await card.innerText(), /61k \/ 1\.00m/, '旧快照初次打开的分母不是 1M')

      // 选「200K」后分母变 200k。
      const switchContext = async (label) => {
        await page.locator('button[aria-label^="选择模型"]').first().click()
        const menu = page.locator('[role="menu"][aria-label="选择模型"]').first()
        await menu.waitFor()
        // 触发器右侧显示当前选择（完整 / 200K），分组名也含「上下文」，用行首锚定。
        await menu.getByRole('menuitem', { name: /^上下文 (完整|200K)/ }).first().hover()
        const submenu = page.locator('[role="menu"][aria-label="上下文"]').first()
        await submenu.waitFor({ state: 'visible', timeout: 5_000 })
        await submenu.getByRole('menuitemradio', { name: label }).click()
        await menu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {})
      }
      await switchContext('200K')
      assert.match(await card.innerText(), /61k \/ 200k/, '选 200K 后分母没有变化')
      assert.equal(
        (await api(base, token, '/api/sessions/claude-legacy')).context?.contextWindow,
        200_000,
        '选 200K 后快照分母没有落成 200K',
      )

      // 再选「跟随模型」分母回到 1M，刷新页面后保持。
      await switchContext('跟随模型')
      assert.match(await card.innerText(), /61k \/ 1\.00m/, '选跟随模型后分母没有回到 1M')
      await page.reload()
      await page.locator('[data-turn-id]').first().waitFor({ timeout: 20_000 })
      if (!(await page.locator('[data-group]').count())) {
        await page.getByRole('button', { name: '切换信息面板' }).first().click()
      }
      const reloaded = page.locator('[data-context-card]').first()
      await reloaded.waitFor({ state: 'visible', timeout: 15_000 })
      assert.match(await reloaded.innerText(), /61k \/ 1\.00m/, '刷新后上下文卡分母不是 1M')
    })

desktop('模型菜单：单价未知的模型给出到「模型价格」页的入口', async (page) => {
      // 表外型号哪里都没有单价：行尾的入口跳到「模型价格」页（不再去分组的自定义单价）。
      const profile = await api(wsBase, token, '/api/workstation/profiles', {
        method: 'POST',
        body: JSON.stringify({
          name: '单价未知菜单账号',
          kind: 'openai-compatible',
          baseUrl: `http://127.0.0.1:${mockPort}/v1`,
          apiKey: 'reg-key-price-unknown-menu',
          models: ['e2e-price-unknown-menu'],
          defaultModel: 'e2e-price-unknown-menu',
        }),
      })
      try {
        const session = await api(base, token, '/api/sessions', {
          method: 'POST',
          body: JSON.stringify({
            cwd: repo,
            profileId: profile.id,
            model: 'e2e-price-unknown-menu',
            title: '单价未知菜单',
          }),
        })
        await page.reload({ waitUntil: 'domcontentloaded' })
        await gotoSession(page, session.id)
        await waitModelReady(page)
        // 最近使用记录会让菜单主体改列别的分组模型（决策 menu-recent-models），清掉才回退到当前分组的模型。
        await page.evaluate(() => localStorage.removeItem('tandem.recentModels.v1'))
        await page.locator('button[aria-label^="选择模型"]').first().click()
        const menu = page.locator('[role="menu"][aria-label="选择模型"]').first()
        await menu.waitFor()
        const row = menu.locator('[role="menuitem"]').filter({ hasText: 'e2e-price-unknown-menu' }).first()
        await row.waitFor({ timeout: 10_000 })
        await row.hover()
        const setup = row.getByRole('button').first()
        await setup.waitFor({ timeout: 10_000 })
        await setup.click()
        await menu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {})
        const dialog = page.getByRole('dialog', { name: '设置' })
        await dialog.waitFor({ state: 'visible', timeout: 10_000 })
        await dialog
          .locator('[data-price-vendor], [data-price-vendor-tabs]')
          .first()
          .waitFor({ state: 'visible', timeout: 10_000 })
        assert.equal(await dialog.getByText('自定义单价').count(), 0, '仍跳到分组的自定义单价')
        await closeSettings(page)
      } finally {
        await api(wsBase, token, `/api/workstation/profiles/${profile.id}`, { method: 'DELETE' }).catch(() => undefined)
      }
    })

desktop('模型菜单：内置价格表命中时显示「参考价」（R08）', async (page) => {
      await openSession(page, 'priced')
      await waitModelReady(page)
      await page.locator('button[aria-label^="选择模型"]').first().click()
      const menu = page.locator('[role="menu"][aria-label="选择模型"]').first()
      await menu.waitFor()
      // 反馈 #15：单价放 tooltip；悬停模型行后读取标准 tooltip。
      const row = menu.locator('[role="menuitem"]').filter({ hasText: 'O3' }).first()
      await row.hover()
      const tip = page.locator('#tandem-tooltip[data-open]')
      await tip.waitFor({ timeout: 10_000 })
      assert.match(await tip.innerText(), /参考价 · 输入 \$2 · 输出 \$8/, '内置参考价没有标注来源')
    })

desktop('模型菜单与用量卡：Opus 5.5 显示官方价 $4/$20，不再出现「估算」（R65）', async (page) => {
      await openSession(page, 'opus-price')
      await waitModelReady(page)
      await page.evaluate(() => localStorage.removeItem('tandem.recentModels.v1'))
      await page.locator('button[aria-label^="选择模型"]').first().click()
      const menu = page.locator('[role="menu"][aria-label="选择模型"]').first()
      await menu.waitFor()
      const row = menu.locator('[role="menuitem"]').filter({ hasText: 'Opus 5.5' }).first()
      await row.hover()
      const tip = page.locator('#tandem-tooltip[data-open]')
      await tip.waitFor({ timeout: 10_000 })
      const tipText = await tip.innerText()
      assert.match(tipText, /参考价 · 输入 \$4 · 输出 \$20/, `Opus 5.5 单价不是官方价：${tipText}`)
      assert.equal(tipText.includes('估算'), false, `菜单仍在显示估算：${tipText}`)
      const menuText = await menu.innerText()
      assert.equal(menuText.includes('估算'), false, `模型菜单仍有估算字样：${menuText}`)
      await page.keyboard.press('Escape')

      const total = page.locator('[data-usage-total]').first()
      await total.waitFor()
      await total.hover()
      const card = page.locator('[data-usage-breakdown]').first()
      await card.waitFor({ state: 'visible', timeout: 10_000 })
      const cardText = await card.innerText()
      assert.match(cardText, /\$4\.00(?!\d)/, `用量卡金额不是按 $4 记账：${cardText}`)
      assert.equal(cardText.includes('估算'), false, `用量卡仍有估算字样：${cardText}`)
    })

desktop('分组倍率在模型菜单注明、不展示乘出来的单价（MODEL-3）', async (page) => {
      // 倍率只属于分组：账号创建时不带倍率，分组倍率 0.8 生效。
      const account = await api(wsBase, token, '/api/workstation/profiles', {
        method: 'POST',
        body: JSON.stringify({
          name: '倍率回归账号',
          kind: 'openai-compatible',
          baseUrl: `http://127.0.0.1:${mockPort}/v1`,
          apiKey: 'reg-key-multiplier',
          models: ['gpt-4o-mini'],
          defaultModel: 'gpt-4o-mini',
          groups: [
            {
              name: '低价渠道',
              apiKey: 'reg-key-multiplier-group',
              models: ['gpt-4o-mini'],
              defaultModel: 'gpt-4o-mini',          multiplier: 0.8,
},
          ],
        }),
      })
      const groupId = account.groups?.[0]?.id
      assert.ok(groupId, '倍率账号没有创建分组')
      let session
      try {
        session = await api(base, token, '/api/sessions', {
          method: 'POST',
          body: JSON.stringify({
            cwd: repo,
            profileId: account.id,
            groupId,
            model: 'gpt-4o-mini',
            permissionMode: 'bypassPermissions',
            title: '倍率回归会话',
          }),
        })
        // 账号是通过 API 新建的：刷新一次让客户端拉到最新账号列表。
        await page.reload({ waitUntil: 'domcontentloaded' })
        await page
          .locator('[aria-label="消息输入框"], button:has-text("新会话")')
          .first()
          .waitFor({ timeout: 20_000 })
        const clientHostId = await page.evaluate(
          () => JSON.parse(localStorage.getItem('tandem.hosts.v1') ?? '[]')[0]?.id ?? null,
        )
        await page.evaluate(
          (hash) => {
            window.location.hash = hash
          },
          `#/h/${clientHostId}/s/${session.id}`,
        )
        await page.waitForFunction(
          (id) => window.location.hash.includes(`/s/${id}`),
          session.id,
          { timeout: 10_000 },
        )
        await page.locator('[aria-label="消息输入框"]').waitFor({ timeout: 20_000 })
        await waitModelReady(page)
        // 主菜单优先显示最近使用模型；清掉记录让当前分组的模型回退显示（价格 tooltip 用例）。
        await page.evaluate(() => localStorage.removeItem('tandem.recentModels.v1'))
        await page.locator('button[aria-label^="选择模型"]').first().click()
        const menu = page.locator('[role="menu"][aria-label="选择模型"]').first()
        await menu.waitFor()
        const row = menu.locator('[role="menuitem"]').filter({ hasText: /4o/i }).first()
        await row.hover()
        const tip = page.locator('#tandem-tooltip[data-open]')
        await tip.waitFor({ timeout: 10_000 })
        const text = await tip.innerText()
        assert.match(
          text,
          /官方 \$0\.15 · 输出 \$0\.6 \/ 百万 tok × 分组 0\.8/,
          `模型菜单没有显示官方价与分组倍率：${text}`,
        )
        assert.doesNotMatch(text, /=\s*\$/, `模型菜单展示了乘出来的单价：${text}`)
        await page.keyboard.press('Escape')

        // 发一条消息：用量明细要注明「分组倍率」，记账金额乘倍率。
        const box = page.locator('[aria-label="消息输入框"]').first()
        await box.fill('倍率回归：发一条消息')
        await box.press('Enter')
        await page.getByText('回归回复。').first().waitFor({ timeout: 20_000 })
        const total = page.locator('[data-usage-total]').first()
        await total.waitFor({ timeout: 10_000 })
        await total.hover()
        const card = page.locator('[data-usage-breakdown]').first()
        await card.waitFor({ state: 'visible', timeout: 10_000 })
        const cardText = await card.innerText()
        assert.match(cardText, /分组倍率 0\.8(?!\d)/, `用量明细没有显示倍率：${cardText}`)
        const usage = await api(base, token, `/api/sessions/${session.id}/usage`)
        const usageRow = usage.rows.find((item) => item.model === 'gpt-4o-mini')
        assert.ok(usageRow, `用量明细里没有 gpt-4o-mini：${JSON.stringify(usage.rows)}`)
        const expected = (usageRow.inputTokens * 0.12 + usageRow.outputTokens * 0.48) / 1e6
        assert.ok(
          Math.abs(usageRow.costUsd - expected) < 1e-8,
          `记账金额没有乘分组倍率：${usageRow.costUsd} != ${expected}`,
        )
        assert.equal(usage.prices['gpt-4o-mini']?.accountMultiplier, undefined, '明细仍带账号倍率')
        assert.equal(usage.prices['gpt-4o-mini']?.groupMultiplier, 0.8, '明细缺少分组倍率')
      } finally {
        if (session?.id) {
          await api(base, token, `/api/sessions/${session.id}?deleteWorktree=false`, {
            method: 'DELETE',
          }).catch(() => {})
        }
        await api(wsBase, token, `/api/workstation/profiles/${account.id}`, { method: 'DELETE' }).catch(() => {})
      }
    })

desktop('自定义兼容账号显示「自定义接口」而不是 DeepSeek', async (page) => {
      const dialog = await openSettings(page, '账号与模型', 'desktop')
      await dialog.getByText('自建端点').waitFor()
      await dialog.getByRole('button', { name: '编辑 自建端点' }).click()
      const editor = page.getByRole('dialog')
      await editor.getByText('自定义接口').first().waitFor({ state: 'visible', timeout: 5_000 })
      assert.equal(await editor.getByText('DeepSeek').count(), 0, '自定义端点被误标为 DeepSeek')
      await page.keyboard.press('Escape')
    })

desktop('账号编辑：Key 掩码不回传、拉取模型只选最新、无原生下拉（反馈10#04 #05 #06 R43/R42/R37）', async (page) => {
      const created = { id: 'p-versioned' }
      const dialog = await openSettings(page, '账号与模型')
      await dialog.getByRole('button', { name: '刷新账号' }).click()
      await page.waitForTimeout(600)
      await dialog.getByRole('button', { name: /编辑 多代模型账号/ }).first().click()
      await page.waitForTimeout(400)
      await page.getByRole('button', { name: /编辑分组 aws/ }).first().click()
      await page.waitForTimeout(300)
      const keyBox = dialog.locator('.setting-row').filter({ hasText: '分组 Key' }).first()
      const keyMask = keyBox.locator('[data-group-key-mask]').first()
      await keyMask.waitFor({ state: 'visible', timeout: 5_000 })
      assert.match((await keyMask.innerText()).trim(), /^sk-r.*ghij$/, 'Key 没有显示掩码')
      const editorText = await dialog.innerText()
      assert.doesNotMatch(editorText, /已保存|更换 Key/, `分组编辑界面仍有「已保存 / 更换 Key」：${editorText.slice(-300)}`)
      assert.equal(
        await keyBox.locator('input[type="password"]').count(),
        0,
        '已有 Key 时仍渲染可编辑的密码输入框',
      )
      await page.screenshot({ path: path.join(shots, 'fb10-after/05.png') })

      // 拉取模型：默认只勾选每个系列的最新一代（反馈10#04）。
      await page.getByRole('button', { name: /自动拉取模型/ }).click()
      await page.waitForTimeout(1200)
      const checked = await page.evaluate(() =>
        [...document.querySelectorAll('label')]
          .filter((label) => label.querySelector('input[type="checkbox"]')?.checked)
          .map((label) => label.innerText.replace(/\s*默认.*/, '').trim())
          .filter((text) => text.startsWith('claude-')),
      )
      assert.deepEqual(
        checked,
        ['claude-fable-5-1', 'claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5'],
        `拉取后默认勾选不对：${checked.join(', ')}`,
      )
      await page.screenshot({ path: path.join(shots, 'fb10-after/04.png') })

      // 改分组倍率后保存，Key 不能被清空。
      await dialog.locator('[id^="group-multiplier-"]').fill('0.5')
      await page.getByRole('button', { name: '保存分组' }).click()
      await page.waitForTimeout(300)
      await page.getByRole('button', { name: /下一步/ }).click()
      await page.waitForTimeout(300)
      await page.getByRole('button', { name: /保存账号/ }).click()
      await page.waitForTimeout(1200)
      const stored = (await api(wsBase, token, '/api/workstation/profiles')).profiles.find((p) => p.id === created.id)
      assert.equal(stored?.groups?.[0]?.apiKeyMasked, 'sk-r****ghij', '编辑后 Key 被清空或改写')
      assert.equal(stored?.groups?.[0]?.multiplier, 0.5, '分组倍率没有保存')

      // 原生下拉全部迁移：页面里不能出现 select / datalist / input[list]。
      const native = await page.evaluate(() => ({
        select: document.querySelectorAll('select').length,
        datalist: document.querySelectorAll('datalist').length,
        list: document.querySelectorAll('input[list]').length,
      }))
      assert.deepEqual(native, { select: 0, datalist: 0, list: 0 }, `仍有浏览器自带下拉：${JSON.stringify(native)}`)
      await closeSettings(page)
    })

desktop('菜单行文字行高不被裁切（反馈10#07 R44）', async (page) => {
      await openSession(page, 'long')
      await page.locator('button[aria-label^="选择模型"]').first().click()
      const modelMenu = page.locator('[role="menu"][aria-label="选择模型"]').first()
      await modelMenu.waitFor()
      await modelMenu.getByRole('menuitem', { name: /切换账号|切换分组|全部模型/ }).first().hover()
      const submenu = page.locator('[role="menu"][aria-label="切换账号"]').first()
      await submenu.waitFor({ timeout: 5_000 })
      const clipped = await page.evaluate(() => {
        const rows = [...document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menuitemradio"]')]
        return rows
          .map((el) => {
            const text = el.querySelector('span.truncate') ?? el
            return {
              label: (text.textContent ?? '').trim(),
              scroll: text.scrollHeight,
              client: text.clientHeight,
              lineHeight: getComputedStyle(text).lineHeight,
            }
          })
          .filter((row) => row.label && row.scroll > row.client + 1)
      })
      assert.deepEqual(clipped, [], `菜单/选项卡文字被裁切：${JSON.stringify(clipped)}`)
      await page.screenshot({ path: path.join(shots, 'fb10-after/07.png') })
      await page.keyboard.press('Escape')
    })

fb2102('反馈1323#02：分组只显示一个 Key，无拖动/故障切换/轮询/添加 Key', async (page) => {
      mkdirSync(fix1323Shots, { recursive: true })
      const dialog = await openSettings(page, '账号与模型', 'desktop')
      const accountRow = dialog.locator('button[aria-expanded]').filter({ hasText: '主力账号' }).first()
      await accountRow.waitFor({ timeout: 10_000 })
      if ((await accountRow.getAttribute('aria-expanded')) !== 'true') await accountRow.click()
      const card = dialog.locator('[data-group-card="g1"]')
      await card.waitFor({ timeout: 10_000 })
      const cardText = await card.innerText()
      assert.doesNotMatch(cardText, /拖动 Key|故障切换|轮询|添加 Key/, `分组卡仍有旧 Key 管理文案：${cardText}`)
      assert.doesNotMatch(cardText, /\d+ 个? ?Key|\d+ 个模型/, `分组卡仍显示 Key/模型数量：${cardText}`)
      const keys = card.locator('[data-key-masked]')
      assert.equal(await keys.count(), 1, '每个分组只应显示一个 Key')
      assert.match((await keys.first().innerText()).trim(), /^reg-\*{4}/, 'Key 掩码不对')
      assert.match(cardText, /可用/, 'Key 状态没有显示')
      const cardBox = await card.boundingBox()
      assert.ok(cardBox && cardBox.height <= 40, `分组卡不是单行紧凑排版：${cardBox?.height}`)
      await page.screenshot({ path: shot1323('02-group-single-key-dark.png') })
      await useLightTheme(page)
      await page.screenshot({ path: shot1323('02-group-single-key-light.png') })

      const groupOf = async () => {
        const profiles = (await api(wsBase, token, '/api/workstation/profiles')).profiles
        return profiles.find((item) => item.id === 'p-main')?.groups?.find((item) => item.id === 'g1')
      }
      assert.equal((await groupOf())?.keys?.length, 2, '夹具应有两个旧 Key')

      // 分组行铅笔打开分组编辑，点 Key 掩码输入新 Key、回车确认，再保存分组：
      // 只改显示的那个，旧数据里另一个 Key 保留（不显示也不删除）。
      await card.getByRole('button', { name: '编辑分组 生产', exact: true }).click()
      const groupEditor = dialog.locator('[data-group-editor]').first()
      await groupEditor.waitFor({ state: 'visible', timeout: 5_000 })
      await groupEditor.locator('[data-group-key-mask]').first().click()
      const keyInput = groupEditor.locator('input[type="password"]').first()
      await keyInput.waitFor({ state: 'visible', timeout: 5_000 })
      await keyInput.fill('sk-new-reg-key-1234')
      await keyInput.press('Enter')
      await page.waitForTimeout(200)
      await groupEditor.getByRole('button', { name: /^保存/ }).first().click()
      await groupEditor.waitFor({ state: 'hidden', timeout: 5_000 })
      await waitUntil('分组 Key 更换生效', async () => {
        const group = await groupOf()
        return group?.keys?.[0]?.id === 'k-g1-a' && /^sk-n/.test(group?.keys?.[0]?.apiKeyMasked ?? '')
      })
      const replaced = await groupOf()
      assert.equal(replaced.keys.length, 2, '更换 Key 不应删除旧数据里的其他 Key')
      assert.equal(replaced.keys[1].id, 'k-g1-b', '隐藏的旧 Key 被改动')
      await card.locator('[data-key-masked]').first().waitFor({ timeout: 5_000 })
      assert.equal(await card.locator('[data-key-masked]').count(), 1, '更换后仍只显示一个 Key')

      // 删除显示的 Key 后，下一个旧 Key 接着显示。
      await card.locator('[data-key-delete]').click()
      await waitUntil('删除 Key 后显示下一个', async () => {
        const group = await groupOf()
        return group?.keys?.length === 1 && group.keys[0].id === 'k-g1-b'
      })
      await page.waitForFunction(
        () => {
          const el = document.querySelector('[data-group-card="g1"] [data-key-masked]')
          return !!el && (el.textContent ?? '').startsWith('reg-')
        },
        null,
        { timeout: 5_000 },
      )
      assert.equal(await card.locator('[data-key-masked]').count(), 1, '删除后仍只显示一个 Key')
      assert.match((await card.locator('[data-key-masked]').first().innerText()).trim(), /^reg-\*{4}/, '删除后没有显示剩下的旧 Key')
      await closeSettings(page)
    })

desktop('[MODEL-21] 数据文件被重建时，「模型价格」页顶部显示那条说明', async (page) => {
      // 待实现者提供：页面顶部的说明元素 [data-model-prices-notice]，文字含原文件的新名字
      // 与重建原因。夹具在 Host 启动前往数据目录写了一份读不出来的 model-prices.json。
      const dialog = await openModelPrices(page)
      const content = dialog.locator('[data-settings-page-content]').first()
      await content.waitFor({ state: 'visible', timeout: 10_000 })
      const notice = content.locator('[data-model-prices-notice]').first()
      await notice.waitFor({ state: 'visible', timeout: 10_000 })
      const text = await notice.innerText()
      assert.match(text, /重建|model-prices\.(unreadable|v1)-/, `说明没有写明数据文件被重建：${text}`)
      const table = await api(base, token, '/api/model-prices')
      assert.equal(table.version, MODEL_PRICE_TABLE_VERSION, '重建后的数据文件版本号不是 MODEL_PRICE_TABLE_VERSION')
      assert.ok(table.notice, '接口没有下发 notice')
      await closeSettings(page)
    })

desktop('[MODEL-5] 设置「模型价格」按厂商列出官方单价、来源链接与更新时间', async (page) => {
  // 用测试自己写进官方模型表的型号断言各列：一个官方值齐全，一个官方没有公布最大输出与上下文长度。
  await withOfficialModels(
    [
      { model: 'kimi-e2e-full', input: 9, output: 9, cacheWrite5m: 1, cacheRead: 0.5, maxOutputTokens: 131072, contextWindow: 1000000 },
      { model: 'kimi-e2e-nomax', input: 8, output: 8 },
    ],
    async (vendor) => {
      const { content } = await openPrices(page)
      const text = await content.innerText()
      const table = await priceApi('')
      for (const item of table.vendors) {
        assert.ok(text.includes(item.label), `「模型价格」没有按厂商分组列出 ${item.label}：${text.slice(0, 400)}`)
      }
      for (const header of ['输入', '输出', '缓存写', '缓存读', '最大输出', '上下文长度', '思考档位']) {
        assert.ok(text.includes(header), `「模型价格」没有列出「${header}」列：${text.slice(0, 400)}`)
      }

      const row = await modelRow(content, 'kimi-e2e-full')
      assert.match(await priceCell(row, 'input').innerText(), /\$9(?:\.0+)?(?![\d.])/, '输入单价没有显示')
      assert.match(await priceCell(row, 'output').innerText(), /\$9(?:\.0+)?(?![\d.])/, '输出单价没有显示')
      assert.match(await priceCell(row, 'cacheWrite5m').innerText(), /\$1(?![\d.])/, '缓存写单价没有显示')
      assert.match(await priceCell(row, 'cacheRead').innerText(), /\$0\.5(?![\d])/, '缓存读单价没有显示')
      assert.match(
        await priceCell(row, 'maxOutputTokens').innerText(),
        /131[,\s]*072|131\s*K/i,
        '有官方最大输出的模型没有显示数值',
      )
      assert.equal(await customMark(row).count(), 0, '没有手填的格子不应标「自定义」')
      assert.equal(await row.getByText('默认').count(), 0, '最大输出仍显示「默认」标记')

      // 官方没有公布的格子显示「—」，没有全局默认值。
      const sparse = await modelRow(content, 'kimi-e2e-nomax')
      assert.match(await priceCell(sparse, 'maxOutputTokens').innerText(), /—/, '官方没有最大输出的格子没有显示「—」')
      assert.match(await priceCell(sparse, 'contextWindow').innerText(), /—/, '官方没有上下文长度的格子没有显示「—」')
      assert.equal(await sparse.locator('[data-max-output-default]').count(), 0, '仍带 data-max-output-default')

      // 来源链接与更新时间必须看得见、可核对。
      const links = await content.locator('a[href]').evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute('href') ?? ''),
      )
      const sourceHost = new URL(vendor.source).host
      assert.ok(
        links.some((href) => href.includes(sourceHost)),
        `「模型价格」没有厂商官方来源链接（${sourceHost}）：${JSON.stringify(links.slice(0, 10))}`,
      )
      assert.match(text, /\d{4}[-/年]\s*\d{1,2}[-/月]\s*\d{1,2}/, '「模型价格」没有显示更新时间')
      await closeSettings(page)
    },
  )
})

desktop('[MODEL-6] 定价页地址与解析规则可编辑；刷新先预览差异、确认后写入；失败保留旧价', async (page) => {
  // 解析规则是 JSON 数组（每条写明 url 与取哪些字段）；JSON 页面里的 `models` 数组每项
  // { model, input, output, cacheWrite5m, cacheRead, maxOutputTokens }。刷新用的服务都在回环
  // 随机端口，不访问公网。
  const good = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        source: `http://127.0.0.1:${req.socket.localPort}/pricing`,
        updatedAt: '2026-11-18T00:00:00.000Z',
        models: [
          { model: 'kimi-e2e-refresh', input: 4.37, output: 21.9, cacheWrite5m: 5.43, cacheRead: 0.237, maxOutputTokens: 64000 },
          { model: 'kimi-e2e-refresh-small', input: 1.07, output: 2.13, cacheWrite5m: 0.57, cacheRead: 0.11, maxOutputTokens: 32000 },
        ],
      }),
    )
  })
  const bad = http.createServer((req, res) => {
    res.writeHead(500, { 'content-type': 'text/plain' })
    res.end('pricing unavailable')
  })
  const goodPort = await listen(good)
  const badPort = await listen(bad)
  const vendor = await fixtureVendor()
  try {
    const { dialog, content } = await openPrices(page)
    const section = await showVendor(content, vendor)
    const field = (label, fallback) => section.getByLabel(label).or(section.locator(fallback)).first()
    const setSource = async (url) => {
      const edit = section.getByRole('button', { name: /配置|编辑|获取方式|定价页|来源/ }).first()
      if (await edit.count()) await edit.click()
      await page.waitForTimeout(200)
      const urlInput = field(
        /定价页地址|价格页地址|来源地址/,
        'input[placeholder*="定价页"], input[placeholder*="地址"], input[placeholder*="URL"]',
      )
      await urlInput.waitFor({ timeout: 10_000 })
      await urlInput.fill(url)
      const rule = field(/解析规则|解析方式/, 'textarea[placeholder*="解析"], input[placeholder*="解析"]')
      await rule.waitFor({ timeout: 10_000 })
      await rule.fill(JSON.stringify([{ type: 'json', url, path: 'models' }]))
      const save = section.getByRole('button', { name: /保存|应用/ }).first()
      if (await save.count()) await save.click()
      await page.waitForTimeout(300)
      // 重开编辑：规则编辑框里是 JSON 数组。
      const reopen = section.getByRole('button', { name: /配置|编辑|获取方式|定价页|来源/ }).first()
      if (await reopen.count()) await reopen.click()
      await page.waitForTimeout(200)
      const savedRule = field(/解析规则|解析方式/, 'textarea[placeholder*="解析"], input[placeholder*="解析"]')
      await savedRule.waitFor({ timeout: 10_000 })
      const raw = await savedRule.inputValue()
      assert.ok(Array.isArray(JSON.parse(raw)), `规则编辑框里不是 JSON 数组：${raw}`)
    }

    // 改定价页地址与解析规则，刷新后先看到差异预览，确认前表格不变。
    await setSource(`http://127.0.0.1:${goodPort}/pricing`)
    await section.getByRole('button', { name: /刷新/ }).first().click()
    const preview = page
      .locator('[role="dialog"]:not([aria-label="设置"])')
      .filter({ hasText: /差异|预览|变更|待确认/ })
      .last()
    await preview.waitFor({ state: 'visible', timeout: 10_000 })
    const previewText = await preview.innerText()
    assert.match(previewText, /kimi-e2e-refresh/, `差异预览没有列出变更模型：${previewText}`)
    assert.match(previewText, /4\.37|21\.9|0\.237/, `差异预览没有列出新单价：${previewText}`)
    assert.match(previewText, /64\s*,?\s*000|64\s*K|32000|32\s*K/i, `差异预览没有列出最大输出的差异：${previewText}`)
    assert.equal(await preview.locator('[data-price-conflict]').count(), 0, '没有手填值时不应有冲突')
    assert.doesNotMatch(await content.innerText(), /kimi-e2e-refresh/, '差异预览阶段已经把新价格写进表格')
    const apply = preview.locator('[data-price-apply]').first()
    assert.equal(await apply.count(), 1, '差异预览没有「写入」按钮')
    await apply.click()
    await preview.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {})
    await page.waitForTimeout(400)
    let tableText = await content.innerText()
    assert.match(tableText, /kimi-e2e-refresh/, '确认后表格没有写入新模型')
    assert.match(tableText, /4\.37/, '确认后表格没有写入新单价')

    // 模拟刷新失败：如实显示原因，旧价格保留。
    await setSource(`http://127.0.0.1:${badPort}/pricing`)
    const errorPattern = /刷新失败|请求失败|无法|不可达|超时|500/
    assert.equal(await dialog.getByText(errorPattern).count(), 0, '刷新失败前页面已经显示错误提示')
    await section.getByRole('button', { name: /刷新/ }).first().click()
    await dialog.getByText(errorPattern).first().waitFor({ timeout: 10_000 })
    assert.match(await content.innerText(), errorPattern, '刷新失败没有显示原因')
    tableText = await content.innerText()
    assert.match(tableText, /4\.37/, '刷新失败后旧价格被清掉')
    assert.match(tableText, /kimi-e2e-refresh/, '刷新失败后旧模型行被清掉')
    await closeSettings(page)
  } finally {
    good.close()
    bad.close()
    await restoreVendorAtEnd(vendor)
  }
})

desktop('[MODEL-6] HTML 表格定价页：按表格选择器与列映射解析；别家型号不收，刷新预览后写入', async (page) => {
  // 解析规则约定（HTML 定价页）：JSON 数组，一条规则
  // [{ "type":"html-table", "url":…, "table":"table#pricing",
  //    "columns":{"model":0,"input":1,"output":2,"cacheWrite":3,"cacheRead":4,"maxOutputTokens":5} }]
  // 表格列：模型名 | 输入 | 输出 | 缓存写 | 缓存读 | 最大输出；单价单元格写成 "$x / MTok"。
  // 定价页由回环随机端口提供，不访问公网。
  const html = `<!doctype html><html><body>
        <h1>Pricing</h1>
        <table id="pricing">
          <thead><tr><th>模型</th><th>输入</th><th>输出</th><th>缓存写</th><th>缓存读</th><th>最大输出</th></tr></thead>
          <tbody>
            <tr><td>kimi-e2e-html-a</td><td>$4.63 / MTok</td><td>$23.7 / MTok</td><td>$5.79 / MTok</td><td>$0.463 / MTok</td><td>64000</td></tr>
            <tr><td>kimi-e2e-html-b</td><td>$1.13 / MTok</td><td>$6.7 / MTok</td><td>$1.41 / MTok</td><td>$0.113 / MTok</td><td>128K</td></tr>
            <tr><td>kimi-e2e-html-skip-row</td><td>$1 / MTok</td><td>$2 / MTok</td><td>$1 / MTok</td><td>$0.1 / MTok</td><td>8000 / 16000</td></tr>
            <tr><td>deepseek-flash</td><td>$1 / MTok</td><td>$2 / MTok</td><td>$1 / MTok</td><td>$0.1 / MTok</td><td>8000</td></tr>
          </tbody>
        </table>
      </body></html>`
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(html)
  })
  const port = await listen(server)
  const vendor = await fixtureVendor()
  try {
    const { content } = await openPrices(page)
    const section = await showVendor(content, vendor)
    const edit = section.getByRole('button', { name: /配置|编辑|获取方式|定价页|来源/ }).first()
    if (await edit.count()) await edit.click()
    await page.waitForTimeout(200)
    const field = (label, fallback) => section.getByLabel(label).or(section.locator(fallback)).first()
    const urlInput = field(
      /定价页地址|价格页地址|来源地址/,
      'input[placeholder*="定价页"], input[placeholder*="地址"], input[placeholder*="URL"]',
    )
    await urlInput.waitFor({ timeout: 10_000 })
    await urlInput.fill(`http://127.0.0.1:${port}/pricing`)
    const rule = field(/解析规则|解析方式/, 'textarea[placeholder*="解析"], input[placeholder*="解析"]')
    await rule.waitFor({ timeout: 10_000 })
    await rule.fill(
      JSON.stringify([
        {
          type: 'html-table',
          url: `http://127.0.0.1:${port}/pricing`,
          table: 'table#pricing',
          columns: { model: 0, input: 1, output: 2, cacheWrite: 3, cacheRead: 4, maxOutputTokens: 5 },
        },
      ]),
    )
    const save = section.getByRole('button', { name: /保存|应用/ }).first()
    if (await save.count()) await save.click()
    await page.waitForTimeout(300)

    await section.getByRole('button', { name: /刷新/ }).first().click()
    const preview = page
      .locator('[role="dialog"]:not([aria-label="设置"])')
      .filter({ hasText: /差异|预览|变更|待确认/ })
      .last()
    await preview.waitFor({ state: 'visible', timeout: 10_000 })
    const previewText = await preview.innerText()
    assert.match(previewText, /kimi-e2e-html-a/, `HTML 定价页没有解析出新模型：${previewText}`)
    assert.match(previewText, /kimi-e2e-html-b/, `HTML 定价页没有解析出第二个新模型：${previewText}`)
    assert.match(previewText, /4\.63|23\.7|0\.463/, `HTML 定价页没有解析出表格中的单价：${previewText}`)
    assert.match(previewText, /128\s*,?\s*000|128\s*K/i, `HTML 定价页没有解析出最大输出：${previewText}`)
    assert.match(previewText, /8000\s*\/\s*16000/, `预览没有列出 skipped 行的原文：${previewText}`)
    assert.match(previewText, /取不出|无法|不确定|多个|歧义|不是数字|缺少/, `预览没有列出 skipped 行的原因：${previewText}`)
    // 厂商页上列出的第三方模型不收（MODEL-43）。
    assert.match(previewText, /deepseek-flash/, `预览没有列出别家型号：${previewText}`)
    assert.match(previewText, /不是.*的模型/, `预览没有写明别家型号不收：${previewText}`)
    assert.match(previewText, /第三方模型不收/, `预览没有写明第三方模型不收：${previewText}`)
    assert.doesNotMatch(await content.innerText(), /kimi-e2e-html-a/, '差异预览阶段已经把 HTML 表格的新价格写进表格')
    const apply = preview.locator('[data-price-apply]').first()
    assert.equal(await apply.count(), 1, 'HTML 刷新预览没有「写入」按钮')
    await apply.click()
    await preview.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {})
    await page.waitForTimeout(400)
    const tableText = await content.innerText()
    assert.match(tableText, /kimi-e2e-html-a/, '确认后表格没有写入 HTML 定价页的新模型')
    assert.match(tableText, /4\.63/, '确认后表格没有写入 HTML 表格的单价')
    assert.match(tableText, /128\s*,?\s*000|128\s*K/i, '确认后表格没有写入最大输出')
    assert.doesNotMatch(tableText, /kimi-e2e-html-skip-row/, '取不出数值的行被写进了表格')
    assert.doesNotMatch(tableText, /deepseek-flash/, '别家型号被写进了表格')
    await closeSettings(page)
  } finally {
    server.close()
    await restoreVendorAtEnd(vendor)
  }
})

desktop('[MODEL-2] 未收录单价的模型显示「未知单价」与去设置入口，不显示 $0', async (page) => {
      await openSession(page, 'price-rows')
      const total = page.locator('[data-usage-total]').first()
      await total.waitFor()
      await total.hover()
      const card = page.locator('[data-usage-breakdown]').first()
      await card.waitFor({ state: 'visible', timeout: 10_000 })
      const text = await card.innerText()
      assert.match(text, /未知单价/, `未收录单价的模型没有显示「未知单价」：${text}`)
      assert.doesNotMatch(text, /\$0\.00/, `未收录单价的模型显示了 $0：${text}`)

      const row = (await usageRows(card)).find((item) => item.model === 'future-model-x')
      assert.ok(row, '用量明细没有 future-model-x 行')
      assert.match(row.text, /未知单价/, `未知单价行显示不对：${row.text}`)
      assert.doesNotMatch(row.text, /\$0(?:\.00)?(?!\d)/, `未知单价行出现 $0：${row.text}`)
      assert.ok((await card.getByRole('button').count()) >= 1, '未知单价没有给出去「模型价格」页的入口')

      const usage = await api(base, token, '/api/sessions/price-rows/usage')
      assert.equal(usage.prices['future-model-x'], undefined, '服务端给未收录模型下发了单价')
      // 已收录模型下发的单价与「模型价格」表里的一致（不钉快照里的具体数字）。
      const table = await api(base, token, '/api/model-prices')
      const official = table.vendors.flatMap((item) => item.models).find((item) => item.model === 'claude-opus-5-5')
      if (official) {
        assert.equal(usage.prices['claude-opus-5-5']?.input, official.input, '已收录模型没有下发官方表里的单价')
      }

      await card.getByRole('button').first().click()
      const dialog = page.getByRole('dialog', { name: '设置' })
      await dialog.waitFor({ state: 'visible', timeout: 10_000 })
      // 入口去的是「模型价格」页，不是分组的自定义单价。
      await dialog.locator('[data-price-vendor], [data-price-vendor-tabs]').first().waitFor({ state: 'visible', timeout: 10_000 })
      assert.equal(await dialog.getByText('自定义单价').count(), 0, '仍跳到分组的自定义单价')
      await closeSettings(page)
    })

desktop('[MODEL-8] 用量明细每个模型一行金额，次要行只有调用次数与 token', async (page) => {
      await openSession(page, 'price-rows')
      const total = page.locator('[data-usage-total]').first()
      await total.waitFor()
      await total.hover()
      const card = page.locator('[data-usage-breakdown]').first()
      await card.waitFor({ state: 'visible', timeout: 10_000 })
      const rows = await usageRows(card)
      assert.equal(rows.length, 3, `用量明细应每个模型一行：${JSON.stringify(rows)}`)
      for (const row of rows) {
        const lines = row.text
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
        const amountLines = lines.filter((line) => line.includes('$') || line.includes('未知单价'))
        assert.equal(amountLines.length, 1, `${row.model} 应只有一行金额：${row.text}`)
        const amount = amountLines[0]
        assert.doesNotMatch(
          amount.replace(/Opus 5\.5|Sonnet 5\.5|Future Model X/g, ''),
          /次|输入|输出|缓存/,
          `${row.model} 的金额行混入了次要信息：${row.text}`,
        )
        const detail = lines.filter((line) => /\d+\s*次/.test(line))
        assert.equal(detail.length, 1, `${row.model} 应有一行次数与 token：${row.text}`)
        assert.doesNotMatch(detail[0], /\$/, `${row.model} 的次要行出现金额：${detail[0]}`)
        assert.match(detail[0], /输入|输出/, `${row.model} 的次要行没有 token：${detail[0]}`)
      }
      const text = await card.innerText()
      assert.doesNotMatch(text, /\$\s*\d+(?:\.\d+)?\s*\/\s*M/, `用量明细出现单价数字：${text}`)
      assert.doesNotMatch(text, /倍率/, `没有分组倍率时不应出现倍率说明：${text}`)
    })

desktop('[MODEL-8] 用了分组倍率时注明倍率，不展示乘出来的单价', async (page) => {
      await openSession(page, 'mult-price')
      const total = page.locator('[data-usage-total]').first()
      await total.waitFor()
      await total.hover()
      const card = page.locator('[data-usage-breakdown]').first()
      await card.waitFor({ state: 'visible', timeout: 10_000 })
      const text = await card.innerText()
      assert.match(text, /分组倍率\s*0\.5(?!\d)/, `用量明细没有注明分组倍率：${text}`)
      // 金额是记账时的值；这里不重算，只核对与接口返回的记账金额一致。
      const usage = await api(base, token, '/api/sessions/mult-price/usage')
      const recorded = usage.rows.find((row) => row.model === 'claude-opus-5-5')
      assert.ok(recorded, `用量明细接口没有 Opus 5.5 行：${JSON.stringify(usage.rows)}`)
      assert.match(
        text,
        new RegExp(`\\$${recorded.costUsd.toFixed(2)}`),
        `用量明细金额不是记账值：${text}`,
      )
      assert.doesNotMatch(text, /\$\s*\d+(?:\.\d+)?\s*\/\s*M/, `用量明细出现单价数字：${text}`)
      assert.doesNotMatch(text, /\$\s*2(?:\.0+)?\s*\/\s*M/, `用量明细展示了乘出来的单价：${text}`)
      await page.screenshot({ path: path.join(shots, 'model-8-multiplier.png') })
    })

desktop('[MODEL-10] 模型菜单、芯片与用量明细只出现模型名 deepseek-chat，不出现上游 id', async (page) => {
      await openSession(page, 'model-map')
      await waitModelReady(page)
      // 模型芯片按模型名显示（prettyModel 只做大小写/分隔符美化，仍是同一个模型名）。
      const compact = (text) => text.replace(/[^a-zA-Z0-9]/g, '').toLowerCase()
      const chip = page.locator('button[aria-label^="选择模型"]').first()
      assert.equal(compact(await chip.innerText()), 'deepseekreasoner', '芯片没有显示当前模型名')

      // 清掉最近使用记录，让菜单回退到当前分组的模型名列表。
      await page.evaluate(() => localStorage.removeItem('tandem.recentModels.v1'))
      await chip.click()
      const rootMenu = page.locator('[role="menu"]').first()
      await rootMenu.waitFor()
      const menuText = (await page.locator('[role="menu"]').allInnerTexts()).join('\n')
      assert.match(menuText, /deepseek\s*chat/i, `模型菜单没有列出模型名：${menuText}`)
      assert.doesNotMatch(menuText, /claude-sonnet-5-5|Sonnet 5\.5/i, `模型菜单出现了上游 id：${menuText}`)

      const response = page.waitForResponse(
        (res) => res.url().includes('/api/sessions/model-map') && res.request().method() === 'PATCH',
        { timeout: 10_000 },
      )
      await rootMenu.locator('[role="menuitem"]').filter({ hasText: /deepseek\s*chat/i }).first().click()
      await response
      await rootMenu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {})

      // 选中后芯片仍是模型名，不是上游 id。
      const selected = await chip.innerText()
      assert.equal(compact(selected), 'deepseekchat', `选择后芯片没有显示模型名：${selected}`)
      assert.doesNotMatch(selected, /claude-sonnet-5-5|Sonnet 5\.5/i, `芯片出现了上游 id：${selected}`)
      const stored = await api(base, token, '/api/sessions/model-map')
      assert.equal(stored.model, 'deepseek-chat', '会话没有按模型名落库')

      // 用量明细同样只出现模型名。
      const total = page.locator('[data-usage-total]').first()
      await total.waitFor()
      await total.hover()
      const card = page.locator('[data-usage-breakdown]').first()
      await card.waitFor({ state: 'visible', timeout: 10_000 })
      const cardText = await card.innerText()
      assert.doesNotMatch(cardText, /claude-sonnet-5-5|Sonnet 5\.5/i, `用量明细出现了上游 id：${cardText}`)
      const row = (await usageRows(card)).find((item) => item.model === 'deepseek-chat')
      assert.ok(row, `用量明细没有 deepseek-chat 行：${cardText}`)
      assert.match(row.text, /deepseek\s*chat/i, `用量明细没有显示模型名：${row.text}`)
      assert.doesNotMatch(row.text, /claude-sonnet-5-5|Sonnet 5\.5/i, `用量明细出现了上游 id：${row.text}`)
    })

desktop('[MODEL-11] 映射表是拉取列表下方单独的一张表，保存重开仍在，界面只用模型名', async (page) => {
      // 约定（供实现者对照）：拉取出来的模型列表保持原样（勾选 + 上游 id，行内没有输入）；
      // 下方是单独的映射列表 [data-model-map-list]，「添加映射」按钮加一项，每项 [data-model-map-item]
      // 两列：左 input[aria-label="上游 id"]（datalist 列出拉取到的模型，也可手写），
      // 右 input[aria-label="模型名"]；删除按钮名「删除映射」。有映射的项自动进入分组。
      const SONNET = 'claude-sonnet-5-5'
      const OPUS = 'claude-opus-5-5'
      const compact = (text) => text.replace(/[^a-zA-Z0-9]/g, '').toLowerCase()

      await openSession(page, 'model-map')
      await waitModelReady(page)
      const dialog = await openSettings(page, '账号与模型', 'desktop')
      await dialog.getByRole('button', { name: /编辑 映射账号/ }).first().click()
      await page.waitForTimeout(300)
      await page.getByRole('button', { name: /编辑分组 中转/ }).first().click()
      await page.waitForTimeout(300)

      // 先拉取上游模型：假上游返回 claude-sonnet-5-5 / claude-opus-5-5。
      await page.getByRole('button', { name: /自动拉取模型/ }).click()
      await dialog.getByText(SONNET, { exact: true }).first().waitFor({ timeout: 15_000 })
      await dialog.getByText(OPUS, { exact: true }).first().waitFor()

      // 拉取出来的行保持原样：勾选 + 上游 id，行里没有「对应的模型名」这类输入。
      assert.equal(
        await dialog.getByLabel(/ 对应的模型名$/).count(),
        0,
        '拉取列表的行里仍有「对应的模型名」输入框',
      )

      // 种子里已有一条 sonnet→deepseek-chat 的映射：先删掉，下面按新形式重新加。
      for (let index = 0; index < 10; index += 1) {
        const remove = dialog.getByRole('button', { name: '删除映射' })
        if ((await remove.count()) === 0) break
        await remove.first().click()
        await page.waitForTimeout(100)
      }

      // 只勾 opus；sonnet 行不勾，靠下面的映射进分组。
      const checkedRows = () => dialog.locator('label:has(input[type="checkbox"]:checked)')
      for (let index = 0; index < 40 && (await checkedRows().count()) > 0; index += 1) {
        await checkedRows().first().locator('span.font-mono').first().click()
      }
      assert.equal(await checkedRows().count(), 0, '取消勾选失败')
      const opusRow = dialog.locator('label').filter({ hasText: OPUS }).first()
      await opusRow.locator('span.font-mono').first().click()
      assert.equal(await opusRow.locator('input[type="checkbox"]').isChecked(), true, 'opus 行没有勾上')

      // 添加一条映射：上游 id 选 sonnet，模型名 deepseek-v4-pro。
      await dialog.getByRole('button', { name: '添加映射' }).click()
      const mapList = dialog.locator('[data-model-map-list]')
      await mapList.waitFor()
      const item = dialog.locator('[data-model-map-item]').first()
      await item.getByLabel('上游 id').fill(SONNET)
      await item.getByLabel('模型名').fill('deepseek-v4-pro')
      await page.screenshot({ path: path.join(shots, 'model-11-map-row.png') })

      await page.getByRole('button', { name: '保存分组' }).click()
      await page.waitForTimeout(500)
      await page.getByRole('button', { name: /下一步/ }).click()
      await page.waitForTimeout(300)
      await page.getByRole('button', { name: /保存账号/ }).click()
      await page.waitForTimeout(1200)

      // 落库仍是「模型名 → 上游 id」：映射项自动进分组，sonnet 不再以自身名字保存。
      const stored = (await api(wsBase, token, '/api/workstation/profiles')).profiles.find((p) => p.id === 'p-map')
      const group = stored?.groups?.find((g) => g.id === 'g-map')
      assert.ok(group, '分组没有保存')
      assert.deepEqual(
        [...(group.models ?? [])].sort(),
        [OPUS, 'deepseek-v4-pro'],
        `保存的分组模型不对：${JSON.stringify(group.models)}`,
      )
      assert.deepEqual(
        group.modelMap,
        { 'deepseek-v4-pro': SONNET },
        `映射表不对：${JSON.stringify(group.modelMap)}`,
      )

      // 重新打开该分组（不再拉取）：映射项仍在上游 id 与模型名都回显。
      await page.getByRole('button', { name: /编辑 映射账号/ }).first().click()
      await page.waitForTimeout(300)
      await page.getByRole('button', { name: /编辑分组 中转/ }).first().click()
      await page.waitForTimeout(300)
      const savedItems = await dialog.locator('[data-model-map-item]').evaluateAll((els) =>
        els.map((el) => ({
          upstream: el.querySelector('[aria-label="上游 id"]')?.value ?? '',
          name: el.querySelector('[aria-label="模型名"]')?.value ?? '',
        })),
      )
      assert.deepEqual(
        savedItems,
        [{ upstream: SONNET, name: 'deepseek-v4-pro' }],
        `重开后映射项没有回显：${JSON.stringify(savedItems)}`,
      )
      assert.equal(
        await dialog.locator('label').filter({ hasText: SONNET }).count(),
        0,
        '重开后被映射的上游 id 仍作为独立勾选行出现',
      )
      await page.screenshot({ path: path.join(shots, 'model-11-map-reopen.png') })

      await closeSettings(page)
      for (let index = 0; index < 3; index += 1) {
        if (!(await page.getByRole('dialog', { name: '设置' }).isVisible().catch(() => false))) break
        await page.keyboard.press('Escape')
        await page.waitForTimeout(200)
      }

      // 回到会话：菜单与芯片只用模型名，不出现被映射掉的上游 id。
      await page.reload({ waitUntil: 'domcontentloaded' })
      await waitModelReady(page)
      await page.evaluate(() => localStorage.removeItem('tandem.recentModels.v1'))
      const chip = page.locator('button[aria-label^="选择模型"]').first()
      await chip.click()
      const menu = page.locator('[role="menu"]').first()
      await menu.waitFor()
      const menuItem = menu.locator('[role="menuitem"]').filter({ hasText: /deepseek\s*v4\s*pro/i }).first()
      await menuItem.waitFor({ timeout: 10_000 })
      const menuText = (await page.locator('[role="menu"]').allInnerTexts()).join('\n')
      assert.match(menuText, /deepseek\s*v4\s*pro/i, `模型菜单没有列出映射的模型名：${menuText}`)
      assert.match(menuText, /claude\s*opus\s*5\.5/i, `模型菜单没有列出已勾选的上游名：${menuText}`)
      assert.doesNotMatch(menuText, new RegExp(SONNET), `模型菜单出现了上游 id：${menuText}`)
      assert.doesNotMatch(menuText, /Sonnet 5\.5/i, `模型菜单出现了上游 id：${menuText}`)

      const response = page.waitForResponse(
        (res) => res.url().includes('/api/sessions/model-map') && res.request().method() === 'PATCH',
        { timeout: 10_000 },
      )
      await menuItem.click()
      await response
      await menu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {})
      assert.equal(compact(await chip.innerText()), 'deepseekv4pro', '芯片没有显示映射的模型名')
      const current = await api(base, token, '/api/sessions/model-map')
      assert.equal(current.model, 'deepseek-v4-pro', '会话没有按模型名落库')
      const visible = await page.evaluate(() => document.body.innerText)
      assert.doesNotMatch(visible, new RegExp(SONNET), `会话界面出现了上游 id：${visible.slice(0, 600)}`)
    })

desktop('分组编辑器：重新拉取保留已存映射；两项填同一个模型名时保存报冲突、不静默丢模型', async (page) => {
      // 评审 MODEL-11 实现时发现的边界（非登记用例）：重新拉取不丢已写的映射项；
      // 两项填同一个模型名时保存要报冲突。入口约定同 [MODEL-11]。
      const SONNET = 'claude-sonnet-5-5'
      const OPUS = 'claude-opus-5-5'
      await openSession(page, 'model-map')
      await waitModelReady(page)
      const dialog = await openSettings(page, '账号与模型', 'desktop')
      await dialog.getByRole('button', { name: /编辑 映射账号/ }).first().click()
      await page.waitForTimeout(300)
      await page.getByRole('button', { name: /编辑分组 中转/ }).first().click()
      await page.waitForTimeout(300)

      // 清掉种子里的映射，先加一条 sonnet → keep-name。
      for (let index = 0; index < 10; index += 1) {
        const remove = dialog.getByRole('button', { name: '删除映射' })
        if ((await remove.count()) === 0) break
        await remove.first().click()
        await page.waitForTimeout(100)
      }
      const itemOf = (index) => dialog.locator('[data-model-map-item]').nth(index)
      await dialog.getByRole('button', { name: '添加映射' }).click()
      await itemOf(0).getByLabel('上游 id').fill(SONNET)
      await itemOf(0).getByLabel('模型名').fill('keep-name')

      // 重新拉取：已存的映射项与填好的名字都保留。
      await page.getByRole('button', { name: /自动拉取模型/ }).click()
      await dialog.getByText(OPUS, { exact: true }).first().waitFor({ timeout: 15_000 })
      assert.equal(await itemOf(0).getByLabel('上游 id').inputValue(), SONNET, '重新拉取后上游 id 丢了')
      assert.equal(await itemOf(0).getByLabel('模型名').inputValue(), 'keep-name', '重新拉取后模型名丢了')

      // 再加一项 opus，模型名也填 keep-name：两项同名，保存要报冲突且编辑器不关。
      await dialog.getByRole('button', { name: '添加映射' }).click()
      await itemOf(1).getByLabel('上游 id').fill(OPUS)
      await itemOf(1).getByLabel('模型名').fill('keep-name')
      await page.getByRole('button', { name: '保存分组' }).click()
      await page.waitForTimeout(400)
      const text = await dialog.innerText()
      assert.match(text, /keep-name.*同时对应|请改成不同的模型名/, `两项同名没有提示冲突：${text.slice(-300)}`)
      assert.equal(
        await dialog.locator('[data-model-map-item]').count(),
        2,
        '冲突后映射项被静默丢掉或编辑器被关闭',
      )
    })

desktop('分组编辑器：删光映射项保存后，重开不再出现、存储里的映射表也清掉', async (page) => {
      // 评审 MODEL-11 实现时发现的边界（非登记用例）：映射表清空时要显式清掉旧表，不能沿用。
      await openSession(page, 'model-map')
      await waitModelReady(page)
      const dialog = await openSettings(page, '账号与模型', 'desktop')
      const reopen = async () => {
        await dialog.getByRole('button', { name: /编辑 映射账号/ }).first().click()
        await page.waitForTimeout(300)
        await page.getByRole('button', { name: /编辑分组 中转/ }).first().click()
        await page.waitForTimeout(300)
      }
      await reopen()
      const itemOf = (index) => dialog.locator('[data-model-map-item]').nth(index)
      for (let index = 0; index < 10; index += 1) {
        if ((await dialog.getByRole('button', { name: '删除映射' }).count()) === 0) break
        await dialog.getByRole('button', { name: '删除映射' }).first().click()
        await page.waitForTimeout(100)
      }
      await dialog.getByRole('button', { name: '添加映射' }).click()
      await itemOf(0).getByLabel('上游 id').fill('claude-sonnet-5-5')
      await itemOf(0).getByLabel('模型名').fill('temp-name')
      await page.getByRole('button', { name: '保存分组' }).click()
      await page.waitForTimeout(400)
      await page.getByRole('button', { name: /下一步/ }).click()
      await page.waitForTimeout(300)
      await page.getByRole('button', { name: /保存账号/ }).click()
      await page.waitForTimeout(1200)
      const stored = async () =>
        (await api(wsBase, token, '/api/workstation/profiles')).profiles
          .find((p) => p.id === 'p-map')
          ?.groups?.find((g) => g.id === 'g-map')
      assert.deepEqual((await stored())?.modelMap, { 'temp-name': 'claude-sonnet-5-5' }, '先决条件：映射没有保存')

      // 重开，删光映射项，保存。
      await reopen()
      assert.equal(await dialog.locator('[data-model-map-item]').count(), 1, '重开后映射项数量不对')
      await dialog.getByRole('button', { name: '删除映射' }).first().click()
      await page.getByRole('button', { name: '保存分组' }).click()
      await page.waitForTimeout(400)
      await page.getByRole('button', { name: /下一步/ }).click()
      await page.waitForTimeout(300)
      await page.getByRole('button', { name: /保存账号/ }).click()
      await page.waitForTimeout(1200)
      const group = await stored()
      assert.ok(!group?.modelMap || Object.keys(group.modelMap).length === 0, `映射表没有清掉：${JSON.stringify(group?.modelMap)}`)
      assert.ok(!(group?.models ?? []).includes('temp-name'), `models 里还留着被删映射的名字：${JSON.stringify(group?.models)}`)
      await reopen()
      assert.equal(await dialog.locator('[data-model-map-item]').count(), 0, '重开后被删的映射项又出现了')
    })

desktop('Combobox 点一次输入框就展开候选，选中写入（反馈1126#05 映射）', async (page) => {
      await openSession(page, 'model-map')
      await waitModelReady(page)
      const dialog = await openSettings(page, '账号与模型', 'desktop')
      await dialog.getByRole('button', { name: /编辑 映射账号/ }).first().click()
      await page.waitForTimeout(300)
      await page.getByRole('button', { name: /编辑分组 中转/ }).first().click()
      await page.waitForTimeout(300)
      await dialog.getByRole('button', { name: /自动拉取模型/ }).click()
      await dialog.getByText('claude-sonnet-5-5', { exact: true }).first().waitFor({ timeout: 15_000 })

      // 映射表的上游 id：点一次输入框就展开候选（不靠聚焦或方向键）。
      await dialog.getByRole('button', { name: '添加映射' }).click()
      const upstream = dialog.locator('[data-model-map-item]').first().getByLabel('上游 id')
      await upstream.click()
      await page.waitForTimeout(200)
      assert.equal(await upstream.getAttribute('aria-expanded'), 'true', '点上游 id 输入框没有展开候选')
      assert.ok((await page.getByRole('menuitem').count()) > 0, '上游 id 候选列表为空')
      // 已展开时再点不应收起。
      await upstream.click()
      await page.waitForTimeout(200)
      assert.equal(await upstream.getAttribute('aria-expanded'), 'true', '已展开时再点输入框把候选收起了')
      await page.getByRole('menuitem', { name: 'claude-sonnet-5-5', exact: true }).click()
      await page.waitForTimeout(200)
      assert.equal(await upstream.inputValue(), 'claude-sonnet-5-5', '选中候选没有写进上游 id')
      assert.equal(await upstream.getAttribute('aria-expanded'), 'false', '选中候选后下拉没有收起')
      assert.equal(await page.locator('.popover-panel').count(), 0, '选中候选后候选面板还挂着')
      assert.ok(await upstream.evaluate((el) => el === document.activeElement), '选中候选后焦点不在输入框')
      await page.keyboard.press('Escape')
      await closeSettings(page)
    })

desktop('[MODEL-14] 分组行的铅笔直接打开分组编辑：没有下一步/保存账号，取消回到分组列表', async (page) => {
      // 约定（供实现者对照）：设置 → 账号与模型，展开账号后每个分组行沿用 [data-group-card=<分组 id>]，
      // 行上的铅笔按钮 aria-label 为「编辑分组 {分组名}」（与账号编辑里的同名按钮不会同时出现：
      // 一个在账号列表、一个在账号编辑里）；点击后打开的分组编辑界面根节点带 [data-group-editor]，
      // 界面里是分组名称、协议类型、分组 Key、模型映射区，底部是「取消」与「保存分组」。
      // 分组行显示 Key 掩码与可用状态，并有测试、删除按钮；没有「更换」按钮。
      // 夹具见 e2e/regression/lib/seeds.mjs 的 p-groups（渠道甲/乙/丙）。
      const dialog = await openSettings(page, '账号与模型', 'desktop')
      const accountRow = dialog.locator('button[aria-expanded]').filter({ hasText: '分组编辑账号' }).first()
      await accountRow.waitFor({ timeout: 10_000 })
      if ((await accountRow.getAttribute('aria-expanded')) !== 'true') await accountRow.click()
      const card = dialog.locator('[data-group-card="g-groups-a"]')
      await card.waitFor({ timeout: 10_000 })

      const rowText = await card.innerText()
      assert.match(rowText, /sk-e[^\s]*4321/, `分组行没有显示 Key 掩码：${rowText}`)
      assert.match(rowText, /可用/, `分组行没有显示可用状态：${rowText}`)
      assert.ok((await card.getByRole('button', { name: /测试/ }).count()) >= 1, '分组行没有测试按钮')
      assert.ok((await card.getByRole('button', { name: /删除/ }).count()) >= 1, '分组行没有删除按钮')
      assert.equal(
        await card.getByRole('button', { name: '更换', exact: true }).count(),
        0,
        '分组行仍有「更换」按钮',
      )

      const pencil = card.getByRole('button', { name: '编辑分组 渠道甲', exact: true })
      assert.equal(await pencil.count(), 1, '分组行没有「编辑分组 渠道甲」铅笔按钮')

      const puts = []
      const onRequest = (req) => {
        if (req.method() === 'PUT' && req.url().includes('/api/workstation/profiles/p-groups')) puts.push(req)
      }
      page.on('request', onRequest)
      await pencil.click()
      const editor = dialog.locator('[data-group-editor]').first()
      await editor.waitFor({ state: 'visible', timeout: 5_000 })

      const nameRow = editor.locator('.setting-row').filter({ hasText: '分组名称' }).first()
      assert.equal(await nameRow.locator('input').first().inputValue(), '渠道甲', '分组编辑界面没有回显分组名称')
      assert.ok(
        (await editor.locator('.setting-row').filter({ hasText: '协议类型' }).first().getByRole('combobox').count()) >= 1,
        '分组编辑界面没有协议类型',
      )
      assert.ok(
        (await editor.locator('.setting-row').filter({ hasText: '分组 Key' }).count()) >= 1,
        '分组编辑界面没有分组 Key',
      )
      await editor.locator('[data-model-map-list]').first().waitFor({ state: 'visible', timeout: 5_000 })

      // 只是分组编辑：不进入账号的「下一步 / 保存账号」，也不出现账号名称与账号 Base URL 输入。
      // 分组自己的可选 Base URL 属于同一个分组编辑界面，标题带「可选」，不算账号级 Base URL。
      assert.equal(await dialog.getByRole('button', { name: /下一步/ }).count(), 0, '分组编辑界面出现了「下一步」')
      assert.equal(await dialog.getByRole('button', { name: /保存账号/ }).count(), 0, '分组编辑界面出现了「保存账号」')
      const exactRowLabel = (text) =>
        dialog.evaluate(
          (root, target) =>
            [...root.querySelectorAll('.setting-row-label')].filter(
              (el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim() === target,
            ).length,
          text,
        )
      assert.equal(await exactRowLabel('账号名称'), 0, '分组编辑界面出现了账号名称输入')
      // 账号 Base URL 输入打开时会预填账号 URL；分组自己的可选 Base URL（这里为空）不算账号级输入。
      const accountBaseUrl = (await api(wsBase, token, '/api/workstation/profiles')).profiles.find(
        (p) => p.id === 'p-groups',
      )?.baseUrl
      assert.ok(accountBaseUrl, '夹具账号缺少 baseUrl')
      const prefilledAccountUrl = await dialog.evaluate(
        (root, url) => [...root.querySelectorAll('input')].filter((el) => el.value === url).length,
        accountBaseUrl,
      )
      assert.equal(prefilledAccountUrl, 0, '分组编辑界面出现了账号 Base URL 输入')

      await editor.getByRole('button', { name: '取消', exact: true }).click()
      await editor.waitFor({ state: 'hidden', timeout: 5_000 })
      assert.equal(puts.length, 0, '取消分组编辑时仍发出了保存请求')
      assert.equal(
        await card.getByRole('button', { name: '编辑分组 渠道甲', exact: true }).count(),
        1,
        '取消后没有回到分组列表',
      )
      page.off('request', onRequest)
      await closeSettings(page)
    })

desktop('[MODEL-15] 分组编辑里 Key 默认掩码：点击才输入、回车替换、Esc/点外面放弃、未改不回传', async (page) => {
      // 约定（供实现者对照）：分组编辑界面里已有的 Key 显示为 [data-group-key-mask]（文本形如
      // sk-e****4321）；点击掩码出现聚焦的 input[type="password"]；回车或点确认后掩码/界面反映新 Key，
      // 按 Esc 或点到 Key 编辑区外恢复原掩码；页面上没有「已保存」「更换 Key」字样；没有改动 Key 时
      // 点「保存」发出的 PUT /api/workstation/profiles/<id> 里该分组没有 apiKey 字段。
      const ORIGINAL = 'sk-e****4321'
      const dialog = await openSettings(page, '账号与模型', 'desktop')
      const accountRow = dialog.locator('button[aria-expanded]').filter({ hasText: '分组编辑账号' }).first()
      await accountRow.waitFor({ timeout: 10_000 })
      if ((await accountRow.getAttribute('aria-expanded')) !== 'true') await accountRow.click()
      const card = dialog.locator('[data-group-card="g-groups-a"]')
      await card.waitFor({ timeout: 10_000 })
      const pencil = card.getByRole('button', { name: '编辑分组 渠道甲', exact: true })
      assert.equal(await pencil.count(), 1, '分组行没有「编辑分组 渠道甲」铅笔按钮')

      await pencil.click()
      let editor = dialog.locator('[data-group-editor]').first()
      await editor.waitFor({ state: 'visible', timeout: 5_000 })
      const mask = editor.locator('[data-group-key-mask]').first()
      await mask.waitFor({ state: 'visible', timeout: 5_000 })
      const originalMask = (await mask.innerText()).trim()
      assert.match(originalMask, /^sk-e.*4321$/, `Key 没有显示为掩码：${originalMask}`)
      assert.doesNotMatch(originalMask, /edit-main/, `Key 掩码里出现了明文：${originalMask}`)
      const editorText = await dialog.innerText()
      assert.doesNotMatch(editorText, /已保存|更换 Key/, `分组编辑界面仍有「已保存 / 更换 Key」：${editorText.slice(-300)}`)

      // 点击掩码：出现密码输入框并聚焦。
      await mask.click()
      let keyInput = editor.locator('input[type="password"]').first()
      await keyInput.waitFor({ state: 'visible', timeout: 5_000 })
      assert.ok(await keyInput.evaluate((el) => el === document.activeElement), '点击掩码后密码输入框没有聚焦')

      // 输入一半按 Esc：恢复原掩码。
      await keyInput.fill('sk-half-written')
      await keyInput.press('Escape')
      await page.waitForTimeout(200)
      assert.equal(await editor.locator('input[type="password"]').count(), 0, '按 Esc 后仍停留在输入状态')
      assert.equal((await mask.innerText()).trim(), originalMask, '按 Esc 后没有恢复原掩码')

      // 输入一半点到 Key 编辑区外：同样恢复原掩码。
      await mask.click()
      keyInput = editor.locator('input[type="password"]').first()
      await keyInput.waitFor({ state: 'visible', timeout: 5_000 })
      await keyInput.fill('sk-half-written')
      await editor.locator('.setting-row').filter({ hasText: '分组名称' }).first().locator('.setting-row-label').first().click()
      await page.waitForTimeout(200)
      assert.equal(await editor.locator('input[type="password"]').count(), 0, '点到编辑区外后仍停留在输入状态')
      assert.equal((await mask.innerText()).trim(), originalMask, '点到编辑区外后没有恢复原掩码')

      // 输入新 Key 后回车：掩码或界面反映新 Key（不再停留在输入状态）。
      await mask.click()
      keyInput = editor.locator('input[type="password"]').first()
      await keyInput.waitFor({ state: 'visible', timeout: 5_000 })
      await keyInput.fill('sk-edit-new-9876')
      await keyInput.press('Enter')
      await page.waitForTimeout(300)
      assert.equal(await editor.locator('input[type="password"]').count(), 0, '回车后没有退出输入状态')
      const replacedText = await editor.innerText()
      assert.ok(/9876/.test(replacedText) || /待保存|新 Key/.test(replacedText), `回车后界面没有反映新 Key：${replacedText.slice(-300)}`)

      // 取消：新 Key 不落库。
      await editor.getByRole('button', { name: '取消', exact: true }).click()
      await editor.waitFor({ state: 'hidden', timeout: 5_000 })

      // 重新打开：全程没有改动 Key，点保存。
      await pencil.click()
      editor = dialog.locator('[data-group-editor]').first()
      await editor.waitFor({ state: 'visible', timeout: 5_000 })
      const reopenedMask = (await editor.locator('[data-group-key-mask]').first().innerText()).trim()
      assert.equal(reopenedMask, ORIGINAL, '取消后 Key 掩码没有回到原值')

      const requestPromise = page.waitForRequest(
        (req) => req.method() === 'PUT' && req.url().includes('/api/workstation/profiles/p-groups'),
        { timeout: 10_000 },
      )
      await editor.getByRole('button', { name: /^保存/ }).first().click()
      const request = await requestPromise
      const body = request.postDataJSON()
      const group = (body.groups ?? []).find((item) => item.id === 'g-groups-a')
      assert.ok(group, `保存请求里没有目标分组：${JSON.stringify((body.groups ?? []).map((item) => item.id))}`)
      assert.equal(group.apiKey, undefined, '没有改动 Key 时保存仍回传了 apiKey')
      for (const key of group.apiKeys ?? []) {
        assert.equal(key.apiKey, undefined, '没有改动 Key 时保存仍回传了 Key 明文')
      }
      assert.doesNotMatch(JSON.stringify(body), /edit-main-4321/, '保存请求里带了原 Key 明文')
      await editor.waitFor({ state: 'hidden', timeout: 5_000 })

      const stored = (await api(wsBase, token, '/api/workstation/profiles')).profiles.find((p) => p.id === 'p-groups')
      const saved = stored?.groups?.find((g) => g.id === 'g-groups-a')
      assert.equal(saved?.apiKeyMasked, ORIGINAL, '没有改动 Key 时保存把 Key 改掉了')
      await closeSettings(page)
    })

desktop('[MODEL-16] 从分组行铅笔改倍率保存：编辑器关闭、只改这个分组，其它分组与账号不变', async (page) => {
      // 约定同 [MODEL-14]：分组行铅笔 aria-label「编辑分组 {分组名}」，编辑界面根节点 [data-group-editor]，
      // 底部「保存分组」只提交这一个分组；保存后编辑器关闭，不需要再点账号级的保存按钮。
      const dialog = await openSettings(page, '账号与模型', 'desktop')
      const accountRow = dialog.locator('button[aria-expanded]').filter({ hasText: '分组编辑账号' }).first()
      await accountRow.waitFor({ timeout: 10_000 })
      if ((await accountRow.getAttribute('aria-expanded')) !== 'true') await accountRow.click()
      const card = dialog.locator('[data-group-card="g-groups-b"]')
      await card.waitFor({ timeout: 10_000 })

      const snapshotOf = async () =>
        (await api(wsBase, token, '/api/workstation/profiles')).profiles.find((p) => p.id === 'p-groups')
      const before = await snapshotOf()
      const beforeGroup = before.groups.find((g) => g.id === 'g-groups-b')
      assert.equal(beforeGroup?.multiplier, 0.8, '夹具的渠道乙倍率应为 0.8')

      const pencil = card.getByRole('button', { name: '编辑分组 渠道乙', exact: true })
      assert.equal(await pencil.count(), 1, '分组行没有「编辑分组 渠道乙」铅笔按钮')
      await pencil.click()
      const editor = dialog.locator('[data-group-editor]').first()
      await editor.waitFor({ state: 'visible', timeout: 5_000 })

      // 倍率输入沿用分组编辑器的 id 约定（group-multiplier-<分组 id>），与账号编辑里的同一个界面一致。
      const multiplier = editor.locator('[id^="group-multiplier-"]').first()
      assert.equal(await multiplier.count(), 1, '分组编辑界面没有倍率输入')
      await multiplier.fill('1.6')

      const puts = []
      const onRequest = (req) => {
        if (req.method() === 'PUT' && req.url().includes('/api/workstation/profiles/p-groups')) puts.push(req)
      }
      page.on('request', onRequest)
      const requestPromise = page.waitForRequest(
        (req) => req.method() === 'PUT' && req.url().includes('/api/workstation/profiles/p-groups'),
        { timeout: 10_000 },
      )
      await editor.getByRole('button', { name: /^保存/ }).first().click()
      await requestPromise
      await editor.waitFor({ state: 'hidden', timeout: 5_000 })
      assert.equal(
        await dialog.getByRole('button', { name: /保存账号|下一步/ }).count(),
        0,
        '保存分组后还需要再点账号级保存按钮',
      )
      assert.equal(
        await card.getByRole('button', { name: '编辑分组 渠道乙', exact: true }).count(),
        1,
        '保存后没有回到分组列表',
      )
      await page.waitForTimeout(800)
      page.off('request', onRequest)
      assert.equal(puts.length, 1, `保存分组只应发出一次保存请求，实际 ${puts.length} 次`)

      const after = await snapshotOf()
      const afterGroup = after.groups.find((g) => g.id === 'g-groups-b')
      assert.equal(afterGroup?.multiplier, 1.6, '分组倍率没有保存')
      assert.equal(afterGroup?.price, undefined, '分组仍带自定义单价')
      assert.equal(after.name, before.name, '保存分组改动了账号名称')
      assert.equal(after.baseUrl, before.baseUrl, '保存分组改动了账号 Base URL')
      assert.deepEqual(after.models, before.models, '保存分组改动了账号的模型列表')
      assert.equal(after.defaultModel, before.defaultModel, '保存分组改动了账号默认模型')
      const pick = (group) => ({
        name: group.name,
        kind: group.kind,
        apiKeyMasked: group.apiKeyMasked,
        models: group.models,
        defaultModel: group.defaultModel,
        multiplier: group.multiplier,
        modelMap: group.modelMap,
      })
      for (const id of ['g-groups-a', 'g-groups-c']) {
        assert.deepEqual(
          pick(after.groups.find((g) => g.id === id)),
          pick(before.groups.find((g) => g.id === id)),
          `同一账号下的其它分组 ${id} 被改动`,
        )
      }
      await closeSettings(page)
    })

desktop('分组编辑：更换 Key 只改分组行显示的那个，没有 Key 的分组直接进入输入', async (page) => {
      // 旧数据里一个分组有多个 Key 时，分组行显示第一个未停用的（反馈1323#02）；分组编辑里更换的也是
      // 这一个，停用的那个掩码不变、仍停用，Key 数量不变。没有 Key 的分组点铅笔后「分组 Key」处
      // 直接是输入框，不出现空的可点击框。夹具见 e2e/regression/lib/seeds.mjs 的 p-keypick。
      const dialog = await openSettings(page, '账号与模型', 'desktop')
      const accountRow = dialog.locator('button[aria-expanded]').filter({ hasText: 'Key 选择账号' }).first()
      await accountRow.waitFor({ timeout: 10_000 })
      if ((await accountRow.getAttribute('aria-expanded')) !== 'true') await accountRow.click()
      const card = dialog.locator('[data-group-card="g-keypick-mixed"]')
      await card.waitFor({ timeout: 10_000 })
      const rowMask = (await card.locator('[data-key-masked]').first().innerText()).trim()
      assert.equal(rowMask, 'sk-k****7777', `分组行没有显示启用的那个 Key：${rowMask}`)

      const groupOf = async () =>
        (await api(wsBase, token, '/api/workstation/profiles')).profiles
          .find((item) => item.id === 'p-keypick')
          ?.groups?.find((item) => item.id === 'g-keypick-mixed')
      const before = await groupOf()
      assert.deepEqual(
        before?.keys?.map((key) => [key.id, key.disabled]),
        [
          ['k-keypick-off', true],
          ['k-keypick-live', undefined],
        ],
        '夹具应是第一个 Key 停用、第二个启用',
      )

      await card.getByRole('button', { name: '编辑分组 停用在前', exact: true }).click()
      const editor = dialog.locator('[data-group-editor]').first()
      await editor.waitFor({ state: 'visible', timeout: 5_000 })
      await editor.locator('[data-group-key-mask]').first().click()
      const keyInput = editor.locator('input[type="password"]').first()
      await keyInput.waitFor({ state: 'visible', timeout: 5_000 })
      await keyInput.fill('sk-keypick-new-8888')
      await keyInput.press('Enter')
      await page.waitForTimeout(200)
      await editor.getByRole('button', { name: /^保存/ }).first().click()
      await editor.waitFor({ state: 'hidden', timeout: 5_000 })

      const after = await groupOf()
      assert.equal(after?.keys?.length, 2, '更换 Key 后 Key 数量变了')
      const live = after.keys.find((key) => key.id === 'k-keypick-live')
      const off = after.keys.find((key) => key.id === 'k-keypick-off')
      assert.equal(live?.apiKeyMasked, 'sk-k****8888', '启用的那个 Key 没有换成新 Key')
      assert.equal(live?.disabled, undefined, '显示的 Key 被停用了')
      assert.equal(off?.apiKeyMasked, 'reg-****-off', '停用的 Key 被改掉了')
      assert.equal(off?.disabled, true, '停用的 Key 被重新启用')

      // 没有 Key 的分组：点铅笔后直接是输入框，没有空的可点击框。
      const emptyCard = dialog.locator('[data-group-card="g-keypick-empty"]')
      await emptyCard.waitFor({ timeout: 10_000 })
      await emptyCard.getByRole('button', { name: '编辑分组 无 Key', exact: true }).click()
      const emptyEditor = dialog.locator('[data-group-editor]').first()
      await emptyEditor.waitFor({ state: 'visible', timeout: 5_000 })
      assert.equal(
        await emptyEditor.locator('[data-group-key-mask]').count(),
        0,
        '没有 Key 时仍出现可点击的 Key 框',
      )
      const emptyInput = emptyEditor.locator('input[type="password"]').first()
      await emptyInput.waitFor({ state: 'visible', timeout: 5_000 })
      assert.ok(await emptyInput.evaluate((el) => el === document.activeElement), '没有 Key 时输入框没有聚焦')
      await emptyEditor.getByRole('button', { name: '取消', exact: true }).click()
      await emptyEditor.waitFor({ state: 'hidden', timeout: 5_000 })
      await closeSettings(page)
    })

// ---------- 输出上限：展示、未知、手填（MODEL-17 / 19） ----------

desktop('[MODEL-19] 模型菜单与会话信息显示当前模型的输出上限并注明来源；价格页手填后两处同步，清空后回到官方值', async (page) => {
      // 官方值由接口读出（不钉快照里的数字）；手填走「模型价格」页的格子，菜单与会话信息注明「自定义」。
      const created = await api(base, token, '/api/sessions', {
        method: 'POST',
        body: JSON.stringify({
          cwd: repo,
          profileId: 'p-limit',
          groupId: 'g-limit-b',
          model: 'claude-sonnet-5-5',
          title: '输出上限展示',
        }),
      })
      await gotoSession(page, created.id)
      await waitModelReady(page)
      const box = page.locator('[aria-label="消息输入框"]').first()
      await box.fill('展示输出上限')
      await box.press('Enter')
      await page.getByText('回归回复。', { exact: true }).first().waitFor({ timeout: 20_000 })

      const info = await api(
        base,
        token,
        '/api/models/capabilities?profileId=p-limit&groupId=g-limit-b&model=claude-sonnet-5-5',
      )
      const official = info.maxOutputTokens
      assert.ok(official, `官方模型表里 claude-sonnet-5-5 没有最大输出：${JSON.stringify(info)}`)
      assert.equal(info.maxOutputTokensSource, 'official', '没有手填时来源应是官方')

      const menuText = await readSelectedModelRow(page)
      assert.ok(showsTokens(menuText, official), `模型菜单当前行没有输出上限：${menuText}`)
      assert.match(menuText, /官方/, `模型菜单没有注明来源是官方：${menuText}`)
      const limitLine = (await readContextCard(page)).locator('[data-output-limit]').first()
      await limitLine.waitFor({ state: 'visible', timeout: 10_000 })
      assert.ok(showsTokens(await limitLine.innerText(), official), '会话信息里没有输出上限')

      try {
        const { content } = await openPrices(page)
        const row = await modelRow(content, 'claude-sonnet-5-5')
        const cell = priceCell(row, 'maxOutputTokens')
        await editCell(cell, '20000')
        await waitUntil('手填后格子标「自定义」', async () => (await customMark(cell).count()) === 1, 10_000)
        await closeSettings(page)

        // 模型菜单与会话信息在重新载入会话后按最新的手填值显示。
        const reloadSession = async () => {
          await page.reload({ waitUntil: 'domcontentloaded' })
          await gotoSession(page, created.id)
          await waitModelReady(page)
        }
        await reloadSession()
        await waitUntil('模型菜单显示 20K', async () => showsTokens(await readSelectedModelRow(page), 20_000), 20_000)
        const updatedMenu = await readSelectedModelRow(page)
        assert.ok(!showsTokens(updatedMenu, official), `手填后模型菜单仍显示官方值：${updatedMenu}`)
        assert.match(updatedMenu, /自定义/, `手填后模型菜单没有注明来源：${updatedMenu}`)
        const customLine = (await readContextCard(page)).locator('[data-output-limit]').first()
        await customLine.waitFor({ state: 'visible', timeout: 10_000 })
        await waitUntil(
          '会话信息显示 20K',
          async () => showsTokens(await customLine.innerText().catch(() => ''), 20_000),
          20_000,
        )
        assert.match(await customLine.innerText(), /自定义/, '手填后会话信息没有注明来源')

        // 提交空内容即清空这一格的手填值，回到官方值。
        const reopened = await openPrices(page)
        const reopenedCell = priceCell(await modelRow(reopened.content, 'claude-sonnet-5-5'), 'maxOutputTokens')
        await editCell(reopenedCell, '')
        await waitUntil(
          '清空后格子回到官方值',
          async () =>
            (await customMark(reopenedCell).count()) === 0 && showsTokens(await reopenedCell.innerText(), official),
          10_000,
        )
        await closeSettings(page)
        await reloadSession()
        await waitUntil('模型菜单回到官方值', async () => showsTokens(await readSelectedModelRow(page), official), 20_000)
      } finally {
        await setCell('claude-sonnet-5-5', { field: 'maxOutputTokens' }, null).catch(() => undefined)
      }

      // 哪里都没有输出上限的表外模型：两处都显示「未知」。
      const unknownProfile = await api(wsBase, token, '/api/workstation/profiles', {
        method: 'POST',
        body: JSON.stringify({
          name: '上限未知账号',
          kind: 'openai-compatible',
          baseUrl: `http://127.0.0.1:${mockPort}/v1`,
          apiKey: 'reg-key-limit-unknown',
          models: ['e2e-unknown-limit-model'],
          defaultModel: 'e2e-unknown-limit-model',
        }),
      })
      try {
        const unknownSession = await api(base, token, '/api/sessions', {
          method: 'POST',
          body: JSON.stringify({
            cwd: repo,
            profileId: unknownProfile.id,
            model: 'e2e-unknown-limit-model',
            title: '输出上限未知',
          }),
        })
        await page.reload({ waitUntil: 'domcontentloaded' })
        await gotoSession(page, unknownSession.id)
        await waitModelReady(page)
        // 模型菜单只列最近使用的模型：先发一条让它进入最近列表（这一轮因上限未知报错）。
        const unknownBox = page.locator('[aria-label="消息输入框"]').first()
        await unknownBox.fill('未知上限展示')
        await unknownBox.press('Enter')
        await waitUntil(
          '未知上限的回合结束',
          async () => (await api(base, token, `/api/sessions/${unknownSession.id}`)).status !== 'running',
          15_000,
        )
        const unknownMenu = await readSelectedModelRow(page)
        assert.match(unknownMenu, /未知/, `上限未知时模型菜单没有显示「未知」：${unknownMenu}`)
        const unknownLine = (await readContextCard(page)).locator('[data-output-limit]').first()
        await unknownLine.waitFor({ state: 'visible', timeout: 10_000 })
        assert.match(await unknownLine.innerText(), /未知/, '上限未知时会话信息没有显示「未知」')
      } finally {
        await api(wsBase, token, `/api/workstation/profiles/${unknownProfile.id}`, { method: 'DELETE' }).catch(
          () => undefined,
        )
      }
    })

desktop('[MODEL-17] 用上限未知的模型发消息 → 错误行写明模型名与补法，上游没有收到请求', async (page) => {
      // 两种文案：模型在官方模型表里 → 去价格页手填这一格；不在官方模型表里 → 去价格页刷新对应厂商。
      const send = async (model, title) => {
        const profile = await api(wsBase, token, '/api/workstation/profiles', {
          method: 'POST',
          body: JSON.stringify({
            name: title,
            kind: 'openai-compatible',
            baseUrl: `http://127.0.0.1:${mockPort}/v1`,
            apiKey: `reg-key-${title}`,
            models: [model],
            defaultModel: model,
          }),
        })
        try {
          const created = await api(base, token, '/api/sessions', {
            method: 'POST',
            body: JSON.stringify({ cwd: repo, profileId: profile.id, model, title }),
          })
          await page.reload({ waitUntil: 'domcontentloaded' })
          await gotoSession(page, created.id)
          await waitModelReady(page)
          const seenBefore = provider.seenUserTexts.length
          const box = page.locator('[aria-label="消息输入框"]').first()
          await box.fill(`[#unknown-limit] ${model}`)
          await box.press('Enter')
          const capsule = page.locator('[role="status"]').filter({ has: page.locator('[data-tip="回合出错"]') }).first()
          await capsule.waitFor({ state: 'visible', timeout: 30_000 })
          await waitUntil(
            '错误行写明模型名',
            async () => (await capsule.innerText().catch(() => '')).includes(model),
            15_000,
          )
          await waitUntil(
            '回合结束',
            async () => (await api(base, token, `/api/sessions/${created.id}`)).status !== 'running',
            15_000,
          )
          assert.equal(
            provider.seenUserTexts.slice(seenBefore).some((text) => text.includes('[#unknown-limit]')),
            false,
            '上限未知时仍向上游发了请求',
          )
          // 胶囊上只有第一句，补法在「详情」里。
          await capsule.getByRole('button', { name: '详情' }).click()
          return (await capsule.innerText()).replace(/\s+/g, '')
        } finally {
          await api(wsBase, token, `/api/workstation/profiles/${profile.id}`, { method: 'DELETE' }).catch(
            () => undefined,
          )
        }
      }

      // 官方模型表里有这个型号（单价、上下文长度都有，只缺最大输出）。
      await withOfficialModels([{ model: 'kimi-e2e-send-nomax', input: 8, output: 8, contextWindow: 200000 }], async () => {
        const text = await send('kimi-e2e-send-nomax', '上限未知发送账号')
        assert.match(
          text,
          /单次输出上限未知，无法发送请求。请到.模型价格.页为这个模型手填.最大输出.。/,
          `官方模型表里的型号没有给「手填最大输出」的补法：${text}`,
        )
        assert.doesNotMatch(text, /它不在官方模型表里/, `两种文案互相引用了：${text}`)
      })

      // 表外型号：价格页没有这一行，手填不到。
      const outside = await send('e2e-unknown-send-model', '上限未知表外账号')
      assert.match(
        outside,
        /单次输出上限未知，无法发送请求。它不在官方模型表里，请到.模型价格.页刷新对应厂商的官方数据/,
        `表外型号没有给「刷新对应厂商」的补法：${outside}`,
      )
      assert.match(outside, /官方页面上没有这个型号时无法使用/, `表外型号没有写明官方页面上没有时无法使用：${outside}`)
      assert.match(outside, /手填不到/, `表外型号没有写明价格页没有这一行：${outside}`)
      assert.doesNotMatch(outside, /为这个模型手填/, `两种文案互相引用了：${outside}`)
    })

// ---------- MODEL-5：上下文长度列 ----------

/** 模型菜单当前行 / 会话信息里显示 token 数时可接受的写法。 */
function tokenTexts(n) {
  const out = new Set([String(n), String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')])
  if (n >= 1_000_000) {
    out.add(`${n / 1_000_000}M`)
    out.add(`${n / 1_000_000}m`)
    out.add(`${(n / 1_000_000).toFixed(2)}m`)
  } else if (n >= 1000) {
    out.add(`${n / 1000}k`)
    out.add(`${n / 1000}K`)
    out.add(`${(n / 1000).toFixed(1)}k`)
  }
  return [...out]
}

function showsTokens(text, n) {
  return tokenTexts(n).some((value) => String(text ?? '').includes(value))
}

/** 模型菜单当前模型那一行的文字（含隐藏的 tooltip 文本）。 */
async function readSelectedModelRow(page) {
  await page.locator('button[aria-label^="选择模型"]').first().click()
  const menu = page.locator('[role="menu"][aria-label="选择模型"]').first()
  await menu.waitFor()
  const row = menu.locator('[role="menuitem"][data-selected]').first()
  await row.waitFor({ timeout: 10_000 })
  const text = await row.evaluate((el) => el.textContent ?? '')
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {})
  return text
}

/** 右栏上下文卡（会话信息）。 */
async function readContextCard(page) {
  if (!(await page.locator('[data-group]').count())) {
    await page.getByRole('button', { name: '切换信息面板' }).first().click()
  }
  const card = page.locator('[data-group="context"] [data-context-card]').first()
  await card.waitFor({ state: 'visible', timeout: 15_000 })
  return card
}

desktop('[MODEL-5] 「模型价格」页有「上下文长度」列：有值显示数值，没有显示「—」', async (page) => {
  await withOfficialModels(
    [
      { model: 'kimi-e2e-full', input: 9, output: 9, contextWindow: 1000000 },
      { model: 'kimi-e2e-nomax', input: 8, output: 8 },
    ],
    async () => {
      const { content } = await openPrices(page)
      assert.ok((await content.innerText()).includes('上下文长度'), '「模型价格」没有列出「上下文长度」列')
      const withContext = priceCell(await modelRow(content, 'kimi-e2e-full'), 'contextWindow')
      assert.ok(showsTokens(await withContext.innerText(), 1_000_000), '有上下文长度的模型没有显示数值')
      const withoutContext = priceCell(await modelRow(content, 'kimi-e2e-nomax'), 'contextWindow')
      assert.match(await withoutContext.innerText(), /—/, '没有上下文长度的模型没有显示「—」')
      await closeSettings(page)
    },
  )
})

// ---------- MODEL-23：上下文长度未知 ----------

desktop('[MODEL-23] 用上下文长度未知的模型发消息：错误行写明模型名与补法，上游没有收到请求，菜单与会话信息显示「未知」', async (page) => {
  const send = async (model, title) => {
    const profile = await api(wsBase, token, '/api/workstation/profiles', {
      method: 'POST',
      body: JSON.stringify({
        name: title,
        kind: 'openai-compatible',
        baseUrl: `http://127.0.0.1:${mockPort}/v1`,
        apiKey: `reg-key-${title}`,
        models: [model],
        defaultModel: model,
      }),
    })
    try {
      const created = await api(base, token, '/api/sessions', {
        method: 'POST',
        body: JSON.stringify({ cwd: repo, profileId: profile.id, model, title }),
      })
      await page.reload({ waitUntil: 'domcontentloaded' })
      await gotoSession(page, created.id)
      await waitModelReady(page)
      const seenBefore = provider.seenUserTexts.length
      const box = page.locator('[aria-label="消息输入框"]').first()
      await box.fill(`[#unknown-context] ${model}`)
      await box.press('Enter')
      const capsule = page.locator('[role="status"]').filter({ has: page.locator('[data-tip="回合出错"]') }).first()
      await capsule.waitFor({ state: 'visible', timeout: 30_000 })
      await waitUntil(
        '错误行写明模型名',
        async () => (await capsule.innerText().catch(() => '')).includes(model),
        15_000,
      )
      await waitUntil(
        '回合结束',
        async () => (await api(base, token, `/api/sessions/${created.id}`)).status !== 'running',
        15_000,
      )
      assert.equal(
        provider.seenUserTexts.slice(seenBefore).some((text) => text.includes('[#unknown-context]')),
        false,
        '上下文长度未知时仍向上游发了请求',
      )
      const menuText = await readSelectedModelRow(page)
      assert.match(menuText, /未知/, `上下文长度未知时模型菜单没有显示「未知」：${menuText}`)
      const card = await readContextCard(page)
      assert.match(await card.innerText(), /未知/, '上下文长度未知时会话信息没有显示「未知」')
      // 胶囊上只有第一句，补法在「详情」里。
      await capsule.getByRole('button', { name: '详情' }).click()
      return (await capsule.innerText()).replace(/\s+/g, '')
    } finally {
      await api(wsBase, token, `/api/workstation/profiles/${profile.id}`, { method: 'DELETE' }).catch(
        () => undefined,
      )
    }
  }

  // 官方模型表里有这个型号（单价、最大输出都有，只缺上下文长度）。
  await withOfficialModels([{ model: 'kimi-e2e-noctx', input: 8, output: 8, maxOutputTokens: 64000 }], async () => {
    const text = await send('kimi-e2e-noctx', '上下文未知发送账号')
    assert.match(
      text,
      /上下文长度未知，无法发送请求。请到.模型价格.页为这个模型手填.上下文长度.。/,
      `官方模型表里的型号没有给「手填上下文长度」的补法：${text}`,
    )
    assert.doesNotMatch(text, /它不在官方模型表里/, `两种文案互相引用了：${text}`)
  })

  const outside = await send('e2e-ctx-unknown-send', '上下文未知表外账号')
  assert.match(outside, /它不在官方模型表里/, `表外型号没有写明不在官方模型表里：${outside}`)
  assert.match(outside, /请到.模型价格.页刷新对应厂商的官方数据/, `表外型号没有给「刷新对应厂商」的补法：${outside}`)
})

// ---------- MODEL-25：同一个值 ----------

desktop('[MODEL-25] 模型菜单、会话信息、上下文占用的分母显示同一个上下文长度（价格页手填的值）', async (page) => {
  await setCell('claude-sonnet-5-5', { field: 'contextWindow' }, 300000)
  try {
    await openSession(page, 'ctx-same')
    await waitModelReady(page)
    const box = page.locator('[aria-label="消息输入框"]').first()
    await box.fill('[#ctx-same] 显示上下文长度')
    await box.press('Enter')
    await page.getByText('回归回复。', { exact: true }).first().waitFor({ timeout: 20_000 })

    const info = await api(
      base,
      token,
      '/api/models/capabilities?profileId=p-limit&groupId=g-context-b&model=claude-sonnet-5-5',
    )
    const breakdown = await api(base, token, '/api/sessions/ctx-same/context')
    assert.equal(info.contextWindow, 300000, '能力接口没有给出手填的上下文长度')
    assert.equal(info.contextWindowSource, 'custom', '能力接口没有注明来源是手填')
    assert.equal(breakdown.contextWindow, 300000, '占用分母与能力接口的值不同')

    await waitUntil(
      '上下文卡显示同一个值',
      async () => showsTokens(await (await readContextCard(page)).innerText(), 300000),
      15_000,
    )
    await waitUntil('模型菜单显示同一个值', async () => showsTokens(await readSelectedModelRow(page), 300000), 15_000)
    const menuText = await readSelectedModelRow(page)
    const cardText = await (await readContextCard(page)).innerText()
    assert.ok(showsTokens(menuText, 300000), `模型菜单的上下文长度与接口不同：${menuText}`)
    assert.ok(showsTokens(cardText, 300000), `会话信息的上下文长度与接口不同：${cardText}`)
  } finally {
    await setCell('claude-sonnet-5-5', { field: 'contextWindow' }, null).catch(() => undefined)
  }
})

// ---------- MODEL-26：200K ----------

desktop('[MODEL-26] 超过 200K 的模型可以选择 200K，选了之后占用分母变 200K；不超过的没有这个选择', async (page) => {
  // 模型菜单「上下文」子菜单的两个选择命名为「跟随模型」与「200K」。
  await openSession(page, 'ctx-long')
  await waitModelReady(page)
  const box = page.locator('[aria-label="消息输入框"]').first()
  await box.fill('[#ctx-long] 显示上下文长度')
  await box.press('Enter')
  await page.getByText('回归回复。', { exact: true }).first().waitFor({ timeout: 20_000 })

  await page.locator('button[aria-label^="选择模型"]').first().click()
  const menu = page.locator('[role="menu"][aria-label="选择模型"]').first()
  await menu.waitFor()
  // 分组名以「上下文」开头，切换账号那一行也会带出分组名；只认底部的上下文子菜单触发器。
  const trigger = menu.getByRole('menuitem', { name: /^上下文 (完整|200K)/ }).first()
  assert.equal(await trigger.count(), 1, `超过 200K 的模型缺少上下文选择：${await menu.innerText()}`)
  await trigger.hover()
  const submenu = page.locator('[role="menu"][aria-label="上下文"]').first()
  await submenu.waitFor({ state: 'visible', timeout: 5_000 })
  const submenuText = await submenu.innerText()
  assert.equal(await submenu.getByRole('menuitemradio', { name: /跟随模型/ }).count(), 1, '上下文选择缺少「跟随模型」')
  assert.equal(await submenu.getByRole('menuitemradio', { name: /200K/ }).count(), 1, `上下文选择缺少「200K」：${submenuText}`)
  assert.doesNotMatch(submenuText, /只用 200K/, `上下文选择仍写「只用 200K」：${submenuText}`)
  assert.equal(await submenu.getByRole('menuitemradio', { name: '1M' }).count(), 0, '不应再有 1M 的选择')
  await submenu.getByRole('menuitemradio', { name: /200K/ }).click()
  await menu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {})

  const stored = await api(base, token, '/api/sessions/ctx-long')
  assert.equal(stored.longContext, false, '选 200K 没有写入会话')
  const breakdown = await api(base, token, '/api/sessions/ctx-long/context')
  assert.equal(breakdown.contextWindow, 200_000, '选了 200K 后占用分母不是 200K')
  await waitUntil(
    '上下文卡分母变成 200K',
    async () => showsTokens(await (await readContextCard(page)).innerText(), 200_000),
    15_000,
  )

  // 不超过 200K 的模型没有这个选择。
  await openSession(page, 'ctx-short')
  await waitModelReady(page)
  await page.locator('button[aria-label^="选择模型"]').first().click()
  const shortMenu = page.locator('[role="menu"][aria-label="选择模型"]').first()
  await shortMenu.waitFor()
  assert.equal(
    await shortMenu.getByRole('menuitem', { name: /^上下文 (完整|200K)/ }).count(),
    0,
    '不超过 200K 的模型不应出现上下文选择',
  )
  await page.keyboard.press('Escape')
  await shortMenu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {})
})

desktop('[MODEL-26] 有分段价的模型在「200K」旁注明：提示长度档阈值、时间档高峰与低谷', async (page) => {
  await withOfficialModels(
    [
      {
        model: 'kimi-e2e-threshold',
        maxOutputTokens: 64000,
        contextWindow: 1000000,
        tiers: [
          { kind: 'prompt', id: 'prompt:0', from: 0, to: 150000, rates: { input: 1, output: 2 } },
          { kind: 'prompt', id: 'prompt:150000', from: 150000, rates: { input: 2, output: 8 } },
        ],
      },
      {
        model: 'kimi-e2e-time-tiers',
        maxOutputTokens: 64000,
        contextWindow: 1000000,
        tiers: [
          {
            kind: 'time',
            id: 'time:peak',
            label: '高峰',
            timezone: 'UTC',
            windows: [
              { start: '01:00', end: '04:00' },
              { start: '06:00', end: '10:00' },
            ],
            weekdays: [1, 2, 3, 4, 5],
            rates: { input: 2, output: 8 },
          },
          { kind: 'time', id: 'time:offpeak', label: '低谷', timezone: 'UTC', otherwise: true, rates: { input: 1, output: 2 } },
        ],
      },
    ],
    async () => {
      const readNote = async (model, groupId) => {
        const profile = await api(wsBase, token, '/api/workstation/profiles', {
          method: 'POST',
          body: JSON.stringify({
            name: `分段价提示账号 ${model}`,
            kind: 'openai-compatible',
            baseUrl: `http://127.0.0.1:${mockPort}/v1`,
            apiKey: `reg-key-note-${model}`,
            models: [model],
            defaultModel: model,
          }),
        })
        const info = await api(
          base,
          token,
          `/api/models/capabilities?profileId=${profile.id}&model=${model}`,
        )
        const session = await api(base, token, '/api/sessions', {
          method: 'POST',
          body: JSON.stringify({ cwd: repo, profileId: profile.id, model, title: `分段价提示 ${model}` }),
        })
        await page.reload({ waitUntil: 'domcontentloaded' })
        await gotoSession(page, session.id)
        await waitModelReady(page)
        await page.locator('button[aria-label^="选择模型"]').first().click()
        const menu = page.locator('[role="menu"][aria-label="选择模型"]').first()
        await menu.waitFor()
        // 分组名也含「上下文」，只认底部的上下文子菜单触发器。
        const trigger = menu.getByRole('menuitem', { name: /^上下文 (完整|200K)/ }).first()
        await trigger.waitFor({ timeout: 10_000 })
        await trigger.hover()
        const submenu = page.locator('[role="menu"][aria-label="上下文"]').first()
        await submenu.waitFor({ state: 'visible', timeout: 5_000 })
        const text = await submenu.innerText()
        await page.keyboard.press('Escape')
        await page.keyboard.press('Escape')
        return { info, text }
      }

      const prompt = await readNote('kimi-e2e-threshold', 'g-context-threshold')
      assert.equal(prompt.info.longContext?.threshold, 150000, '能力接口没有给出提示长度档阈值')
      assert.ok(showsTokens(prompt.text, 150000), `上下文选择旁没有显示分段价阈值：${prompt.text}`)
      assert.match(prompt.text, /超过/, `上下文选择旁没有写明「超过多少」：${prompt.text}`)
      assert.match(prompt.text, /更高的价格/, `上下文选择旁没有写明按更高的价格计费：${prompt.text}`)

      const timed = await readNote('kimi-e2e-time-tiers', 'g-context-threshold')
      assert.equal(timed.info.longContext?.timeTiers, true, '能力接口没有给出时间档标记')
      assert.match(timed.text, /高峰与低谷/, `上下文选择旁没有注明高峰与低谷价格不同：${timed.text}`)
    },
  )
})

// ---------- MODEL-27 / 30 / 46：思考档位 ----------

/** 思考档位规则：正文里的句子，套用到这次刷新产出的型号上。 */
const EFFORT_SENTENCES = [
  'kimi-e2e-efforts: output_config.effort levels: low, medium, high; default: medium',
  'kimi-e2e-efforts: reasoning_effort levels: minimal, low, high; default: high',
  'kimi-e2e-effort-official: output_config.effort levels: low, high, max; default: max',
].join('\n')

const effortItems = (models) =>
  models.map(([model, protocol, field]) => ({
    protocol,
    models: [model],
    field: `${model}: ${field.replace('.', '\\.')}`,
    levels: `${model}: ${field.replace('.', '\\.')} levels: ([a-z, ]+);`,
    default: `${model}: ${field.replace('.', '\\.')} levels: [a-z, ]+; default: (\\w+)`,
  }))

const EFFORT_ITEMS = [
  ...effortItems([['kimi-e2e-efforts', 'anthropic', 'output_config.effort'], ['kimi-e2e-efforts', 'openai', 'reasoning_effort']]),
  ...effortItems([['kimi-e2e-effort-official', 'anthropic', 'output_config.effort']]),
]

const EFFORT_MODELS = [
  { model: 'kimi-e2e-efforts', input: 9, output: 9 },
  { model: 'kimi-e2e-no-efforts', input: 8, output: 8 },
  { model: 'kimi-e2e-effort-official', input: 1, output: 2, maxOutputTokens: 64000, contextWindow: 200000 },
  { model: 'kimi-e2e-effort-plain', input: 1, output: 2, maxOutputTokens: 64000, contextWindow: 200000 },
]

desktop('[MODEL-27] 模型菜单显示官方模型表里的思考档位：只显示官方收录的档位，没有的不显示', async (page) => {
  // 官方模型表里给两个型号写入档位：一个有（anthropic 协议的 low/high/max，默认 max），一个没有。
  await withOfficialModels(
    EFFORT_MODELS,
    async () => {
      const created = []
      const openModelMenu = async (model, title) => {
        const profile = await api(wsBase, token, '/api/workstation/profiles', {
          method: 'POST',
          body: JSON.stringify({
            name: title,
            kind: 'anthropic',
            baseUrl: `http://127.0.0.1:${mockPort}`,
            apiKey: `reg-key-${title}`,
            models: [model],
            defaultModel: model,
          }),
        })
        created.push(profile.id)
        const session = await api(base, token, '/api/sessions', {
          method: 'POST',
          body: JSON.stringify({ cwd: repo, profileId: profile.id, model, title }),
        })
        await page.reload({ waitUntil: 'domcontentloaded' })
        await gotoSession(page, session.id)
        await waitModelReady(page)
        await page.locator('button[aria-label^="选择模型"]').first().click()
        const menu = page.locator('[role="menu"][aria-label="选择模型"]').first()
        await menu.waitFor()
        return menu
      }
      try {
        // 官方模型表里有档位：只显示 low / high / max 三档，默认档是 max。
        const officialMenu = await openModelMenu('kimi-e2e-effort-official', '官方档位账号')
        const trigger = officialMenu.getByRole('menuitem', { name: /思考强度/ }).first()
        await trigger.waitFor({ timeout: 10_000 })
        await waitUntil('模型菜单读到官方默认档', async () => /最高/.test(await trigger.innerText().catch(() => '')), 10_000)
        await trigger.hover()
        const submenu = page.locator('[role="menu"][aria-label="思考强度"]').first()
        await submenu.waitFor({ state: 'visible', timeout: 5_000 })
        for (const label of ['低', '高', '最高']) {
          assert.equal(
            await submenu.getByRole('menuitemradio', { name: label, exact: true }).count(),
            1,
            `官方档位缺少 ${label}：${await submenu.innerText()}`,
          )
        }
        for (const label of ['中', '极低', '超高']) {
          assert.equal(
            await submenu.getByRole('menuitemradio', { name: label, exact: true }).count(),
            0,
            `官方没有收录 ${label} 却显示了：${await submenu.innerText()}`,
          )
        }
        await page.keyboard.press('Escape')
        await page.keyboard.press('Escape')

        // 官方模型表里没有档位的型号：不显示思考强度。
        const plainMenu = await openModelMenu('kimi-e2e-effort-plain', '无档位账号')
        await waitUntil(
          '没有官方档位的型号不显示思考强度',
          async () => (await plainMenu.getByRole('menuitem', { name: /思考强度/ }).count()) === 0,
          20_000,
        )
        await page.keyboard.press('Escape')
      } finally {
        for (const id of created) {
          await api(wsBase, token, `/api/workstation/profiles/${id}`, { method: 'DELETE' }).catch(() => undefined)
        }
      }
    },
    { efforts: EFFORT_ITEMS, effortsText: EFFORT_SENTENCES },
  )
})

desktop('[MODEL-30] 模型价格页的思考档位格：下拉选默认档、新增与删除档位、选择预设，两种协议各一格', async (page) => {
  await withOfficialModels(
    EFFORT_MODELS,
    async () => {
      const { content } = await openPrices(page)
      const row = await modelRow(content, 'kimi-e2e-efforts')
      const anthropic = row.locator('td[data-effort-cell][data-effort-protocol="anthropic"]').first()
      const openai = row.locator('td[data-effort-cell][data-effort-protocol="openai"]').first()
      await anthropic.waitFor({ timeout: 10_000 })
      await openai.waitFor({ timeout: 10_000 })
      const anthropicSelect = anthropic.locator('[data-effort-select]').first()
      const openaiSelect = openai.locator('[data-effort-select]').first()
      // 没选预设时官方档位没有显示名，下拉里显示的是档位原名。
      assert.match(await anthropicSelect.innerText(), /medium/, `Anthropic 格没有显示官方默认档 medium：${await anthropic.innerText()}`)
      assert.match(await openaiSelect.innerText(), /high/, `OpenAI 格没有显示官方默认档 high：${await openai.innerText()}`)

      // 两种协议都没有收录档位的型号：一个下拉，停在「—」。
      const none = (await modelRow(content, 'kimi-e2e-no-efforts')).locator('td[data-effort-cell][data-effort-protocol="both"]').first()
      await none.waitFor({ timeout: 10_000 })
      assert.match(await none.locator('[data-effort-select]').first().innerText(), /—/, '没有收录档位的型号没有显示「—」')

      // 下拉：选项是官方收录的档位；选别的档位后下拉停在它上面，会话没单独选时按它发送。
      const menu = await openEffortMenu(page, anthropicSelect, 'kimi-e2e-efforts', 'anthropic')
      assert.deepEqual(
        (await menu.locator('[role="menuitemradio"]').allInnerTexts()).map((text) => text.trim()),
        ['low', 'medium', 'high'],
        '下拉选项不是官方收录的三档',
      )
      await menu.locator('[role="menuitemradio"]').filter({ hasText: /^low$/ }).click()
      await closeMenus(page)
      await waitUntil(
        '手填默认档写进手填值',
        async () =>
          (await customFor('kimi-e2e-efforts'))?.efforts?.anthropic?.defaultEffort === 'low' &&
          /low/.test(await anthropicSelect.innerText()),
        10_000,
      )
      assert.match(await anthropicSelect.innerText(), /low/, '下拉没有停在手动选的档位')

      // 新增档位：名字手写（不限六个官方名字），下拉里出现；新增的可以删。
      const addMenu = await openEffortMenu(page, anthropicSelect, 'kimi-e2e-efforts', 'anthropic')
      await addMenu.locator('[data-effort-add]').click()
      const nameInput = anthropic.locator('input').first()
      await nameInput.waitFor({ state: 'visible', timeout: 5_000 })
      await nameInput.fill('none')
      await nameInput.press('Enter')
      await waitUntil('新增档位写进手填值', async () => (await customFor('kimi-e2e-efforts'))?.efforts?.anthropic?.addedLevels?.includes('none') === true, 10_000)
      const withAdded = await openEffortMenu(page, anthropicSelect, 'kimi-e2e-efforts', 'anthropic')
      // 这一项里嵌着删除按钮，文字是「<档位> 删除档位 <档位>」。
      const addedItem = withAdded.locator('[role="menuitemradio"]').filter({ hasText: /^none/ })
      await addedItem.waitFor({ state: 'visible', timeout: 5_000 })
      await addedItem.hover()
      const remove = addedItem.locator('button[aria-label="删除档位 none"]')
      assert.equal(await remove.count(), 1, '新增的档位没有删除按钮')
      await remove.click()
      await waitUntil('新增档位被删掉', async () => !(await customFor('kimi-e2e-efforts'))?.efforts?.anthropic?.addedLevels?.includes('none'), 10_000)
      await closeMenus(page)

      // 选择预设：只列形状与当前协议相符的预设；选中后档位换成预设的档位。
      const presetMenu = await openEffortMenu(page, anthropicSelect, 'kimi-e2e-efforts', 'anthropic')
      const presets = await openPresetMenu(page, presetMenu, 'kimi-e2e-efforts', 'anthropic')
      const presetNames = (await presets.locator('[data-effort-preset]').allInnerTexts()).map((text) => text.trim())
      assert.ok(presetNames.includes('anthropic'), `Anthropic 格没有列出 anthropic 预设：${presetNames}`)
      assert.ok(presetNames.includes('anthropic-adaptive'), `Anthropic 格没有列出 anthropic-adaptive 预设：${presetNames}`)
      assert.ok(!presetNames.includes('openai-minimal'), `Anthropic 格列出了 OpenAI 形状的预设：${presetNames}`)
      assert.equal(await presets.locator('[role="menuitem"]').filter({ hasText: /^不使用预设$/ }).count(), 1, '没有「不使用预设」')
      await presets.locator('[data-effort-preset="anthropic-adaptive"]').click()
      await closeMenus(page)
      await waitUntil('预设写进手填值', async () => (await customFor('kimi-e2e-efforts'))?.efforts?.anthropic?.presetId === 'anthropic-adaptive', 10_000)
      const presetLevels = await openEffortMenu(page, anthropicSelect, 'kimi-e2e-efforts', 'anthropic')
      const levelNames = (await presetLevels.locator('[role="menuitemradio"]').allInnerTexts()).map((text) => text.trim())
      assert.deepEqual(levelNames, ['low', 'medium', 'high', 'xhigh', 'max'], `档位没有换成预设的档位：${levelNames}`)
      await closeMenus(page)

      // OpenAI 格列的是 OpenAI 形状的预设。
      const openaiMenu = await openEffortMenu(page, openaiSelect, 'kimi-e2e-efforts', 'openai')
      const openaiPresets = await openPresetMenu(page, openaiMenu, 'kimi-e2e-efforts', 'openai')
      const openaiNames = (await openaiPresets.locator('[data-effort-preset]').allInnerTexts()).map((text) => text.trim())
      assert.ok(openaiNames.includes('openai-minimal') && openaiNames.includes('openai-reasoning'), `OpenAI 格没有列出 OpenAI 形状的预设：${openaiNames}`)
      assert.ok(!openaiNames.includes('anthropic'), `OpenAI 格列出了 Anthropic 形状的预设：${openaiNames}`)
      await closeMenus(page)

      // 取消预设：回到官方档位。
      const cancelMenu = await openEffortMenu(page, anthropicSelect, 'kimi-e2e-efforts', 'anthropic')
      const cancelPresets = await openPresetMenu(page, cancelMenu, 'kimi-e2e-efforts', 'anthropic')
      await cancelPresets.locator('[role="menuitem"]').filter({ hasText: /^不使用预设$/ }).click()
      await closeMenus(page)
      await waitUntil('预设被取消', async () => (await customFor('kimi-e2e-efforts'))?.efforts?.anthropic?.presetId === undefined, 10_000)
      await closeSettings(page)
    },
    { efforts: EFFORT_ITEMS, effortsText: EFFORT_SENTENCES },
  )
})


desktop('[MODEL-46] 内置七份预设可查；新增预设只填名字、只出现在形状相符的协议下；改预设与删预设的接口列出受影响的模型', async (page) => {
  await withOfficialModels(
    EFFORT_MODELS,
    async () => {
      const acquire = async () => {
        const { content } = await openPrices(page)
        const row = await modelRow(content, 'kimi-e2e-efforts')
        const anthropic = row.locator('td[data-effort-cell][data-effort-protocol="anthropic"]').first()
        const openai = row.locator('td[data-effort-cell][data-effort-protocol="openai"]').first()
        await anthropic.waitFor({ timeout: 10_000 })
        return {
          openai,
          anthropicSelect: anthropic.locator('[data-effort-select]').first(),
          openaiSelect: openai.locator('[data-effort-select]').first(),
        }
      }
      const presetMenuOf = async (select, protocol) => {
        const menu = await openEffortMenu(page, select, 'kimi-e2e-efforts', protocol)
        return openPresetMenu(page, menu, 'kimi-e2e-efforts', protocol)
      }
      let cells = await acquire()
      let added
      let preset
      try {
        // 内置七份预设：两格的「选择预设」里合起来正好是随安装带来的七份。
        const anthropicNames = (await (await presetMenuOf(cells.anthropicSelect, 'anthropic')).locator('[data-effort-preset]').allInnerTexts()).map((text) => text.trim())
        await closeMenus(page)
        const openaiNames = (await (await presetMenuOf(cells.openaiSelect, 'openai')).locator('[data-effort-preset]').allInnerTexts()).map((text) => text.trim())
        await closeMenus(page)
        const builtIn = [...anthropicNames, ...openaiNames].sort()
        assert.deepEqual(
          builtIn,
          ['anthropic', 'anthropic-adaptive', 'gemini', 'grok', 'grok-mini', 'openai-minimal', 'openai-reasoning'],
          `两格里列出的内置预设不是随安装带来的七份：${builtIn}`,
        )

        // 新增预设：只填名字，提交即新增；新预设只出现在形状相符的协议下，档位先为空。
        const created = page.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith('/api/effort-presets'))
        await (await presetMenuOf(cells.openaiSelect, 'openai')).locator('[role="menuitem"]').filter({ hasText: /^新增预设$/ }).click()
        const dialog = page.getByRole('dialog', { name: '新增预设' })
        await dialog.waitFor({ state: 'visible', timeout: 5_000 })
        await dialog.locator('#new-preset-name').fill('e2e 预设')
        await dialog.locator('[data-new-preset-confirm]').click()
        added = (await (await created).json()).preset
        assert.ok(added?.id, '新增预设没有返回预设')
        await dialog.waitFor({ state: 'hidden', timeout: 5_000 })
        const addedItem = `[data-effort-preset="${added.id}"]`
        const openaiPresets = await presetMenuOf(cells.openaiSelect, 'openai')
        assert.equal(await openaiPresets.locator(addedItem).count(), 1, '新增的预设没有出现在 OpenAI 格')
        await openaiPresets.locator(addedItem).hover()
        const preview = page.locator(`[role="menu"][aria-label="预设 ${added.name} 的档位"]`)
        await preview.waitFor({ state: 'visible', timeout: 5_000 })
        assert.match(await preview.innerText(), /还没有档位/, `空预设的预览不是「还没有档位」：${await preview.innerText()}`)
        await closeMenus(page)
        const anthropicPresets = await presetMenuOf(cells.anthropicSelect, 'anthropic')
        assert.equal(await anthropicPresets.locator(addedItem).count(), 0, 'OpenAI 形状的预设出现在了 Anthropic 格')
        await closeMenus(page)

        // 选中它：这一格的档位只有自己新增的那些。
        await (await presetMenuOf(cells.openaiSelect, 'openai')).locator(addedItem).click()
        await closeMenus(page)
        await waitUntil('预设写进手填值', async () => (await customFor('kimi-e2e-efforts'))?.efforts?.openai?.presetId === added.id, 10_000)
        const emptyMenu = await openEffortMenu(page, cells.openaiSelect, 'kimi-e2e-efforts', 'openai')
        assert.equal(await emptyMenu.locator('[role="menuitemradio"]').count(), 0, '空预设下这一格还有别的档位')
        await emptyMenu.locator('[data-effort-add]').click()
        const nameInput = cells.openai.locator('input').first()
        await nameInput.waitFor({ state: 'visible', timeout: 5_000 })
        await nameInput.fill('ultra')
        await nameInput.press('Enter')
        await waitUntil(
          '新增档位写进手填值并成为默认档',
          async () => {
            const efforts = (await customFor('kimi-e2e-efforts'))?.efforts?.openai
            return efforts?.addedLevels?.includes('ultra') === true && efforts?.defaultEffort === 'ultra'
          },
          10_000,
        )
        const addedMenu = await openEffortMenu(page, cells.openaiSelect, 'kimi-e2e-efforts', 'openai')
        const addedLevels = (await addedMenu.locator('[role="menuitemradio"]').allInnerTexts()).map((text) => text.trim())
        assert.equal(addedLevels.length, 1, `这一格的档位不只是自己新增的那一档：${addedLevels}`)
        assert.match(addedLevels[0], /^ultra/, `下拉里没有新增的档位：${addedLevels}`)
        await addedMenu.locator('[role="menuitemradio"]').filter({ hasText: /^ultra/ }).hover()
        await addedMenu.locator('button[aria-label="删除档位 ultra"]').click()
        await waitUntil('新增档位被删掉', async () => !(await customFor('kimi-e2e-efforts'))?.efforts?.openai?.addedLevels?.includes('ultra'), 10_000)
        await closeMenus(page)

        // 改预设、删预设：接口列出受影响的模型。预设带档位、手填默认档 ultra；改预设把 ultra 去掉 → 默认档失效。
        ;({ preset } = await api(base, token, '/api/effort-presets', {
          method: 'POST',
          body: JSON.stringify({
            name: 'e2e 预设 2',
            shape: 'openai',
            levels: ['low', 'ultra'],
            labels: { low: '低 · low', ultra: '极高 · ultra' },
          }),
        }))
        const presetItem = `[data-effort-preset="${preset.id}"]`
        // 页面上的预设列表是打开「模型价格」时取的：重新载入后再看接口新增的预设。
        await page.reload({ waitUntil: 'domcontentloaded' })
        cells = await acquire()
        await (await presetMenuOf(cells.openaiSelect, 'openai')).locator(presetItem).click()
        await closeMenus(page)
        await waitUntil('预设写进手填值', async () => (await customFor('kimi-e2e-efforts'))?.efforts?.openai?.presetId === preset.id, 10_000)
        const levelMenu = await openEffortMenu(page, cells.openaiSelect, 'kimi-e2e-efforts', 'openai')
        await levelMenu.locator('[role="menuitemradio"]').filter({ hasText: /^ultra/ }).click()
        await closeMenus(page)
        await waitUntil('手填默认档写进手填值', async () => (await customFor('kimi-e2e-efforts'))?.efforts?.openai?.defaultEffort === 'ultra', 10_000)

        const changed = await api(base, token, `/api/effort-presets/${encodeURIComponent(preset.id)}`, {
          method: 'PUT',
          body: JSON.stringify({ levels: ['low'], labels: { low: '低 · low' } }),
        })
        assert.ok(
          changed.affected?.some((item) => item.model === 'kimi-e2e-efforts' && item.protocol === 'openai' && item.reason === 'default-removed'),
          `改预设后没有列出默认档失效的模型：${JSON.stringify(changed.affected)}`,
        )

        // 删预设：接口列出引用它的模型，预设引用一并清掉。
        const removed = await api(base, token, `/api/effort-presets/${encodeURIComponent(preset.id)}`, { method: 'DELETE' })
        assert.ok(
          removed.affected?.some((item) => item.model === 'kimi-e2e-efforts' && item.protocol === 'openai' && item.reason === 'preset-removed'),
          `删预设后没有列出引用它的模型：${JSON.stringify(removed.affected)}`,
        )
        assert.equal((await customFor('kimi-e2e-efforts'))?.efforts?.openai?.presetId, undefined, '删预设后引用没有清掉')
      } finally {
        if (added?.id) await api(base, token, `/api/effort-presets/${encodeURIComponent(added.id)}`, { method: 'DELETE' }).catch(() => undefined)
        if (preset?.id) await api(base, token, `/api/effort-presets/${encodeURIComponent(preset.id)}`, { method: 'DELETE' }).catch(() => undefined)
        await closeSettings(page).catch(() => undefined)
      }
    },
    { efforts: EFFORT_ITEMS, effortsText: EFFORT_SENTENCES },
  )
})

// ---------- MODEL-37：LiteLLM ----------

desktop('[MODEL-37] 模型价格页：官方缺的最大输出与上下文长度显示 LiteLLM 的值，标来源、条目键与取数日期', async (page) => {
  await withOfficialModels([{ model: 'kimi-e2e-litellm-partial', input: 8, output: 8 }], async (vendor) => {
    const view = await api(base, token, `/api/model-prices/litellm?vendorId=${encodeURIComponent(vendor.id)}`)
    assert.ok(
      view.matches?.['kimi-e2e-litellm-partial'],
      `接口没有给出官方型号的 LiteLLM 条目：${JSON.stringify(view.matches)}`,
    )
    assert.equal(view.others, undefined, '接口仍返回只在 LiteLLM 里有的型号')

    const { content } = await openPrices(page)
    const row = await modelRow(content, 'kimi-e2e-litellm-partial')
    for (const [field, value] of [
      ['maxOutputTokens', 56000],
      ['contextWindow', 333000],
    ]) {
      const cell = priceCell(row, field)
      // 页面先画官方表，LiteLLM 的视图随后才到：等这一格标上来源再读。
      await cell.locator('[data-litellm]').first().waitFor({ state: 'attached', timeout: 10_000 })
      assert.equal(await cell.locator('[data-litellm]').count(), 1, `${field} 格子没有标「LiteLLM」`)
      assert.ok(showsTokens(await cell.innerText(), value), `${field} 没有显示 LiteLLM 的值`)
    }

    const text = await content.innerText()
    assert.equal(await content.locator('[data-litellm-others]').count(), 0, '页面仍有「只在 LiteLLM 里有的型号」区块')
    // 取数日期与文件地址以接口返回的为准（前面的刷新用例可能刚更新过副本）。
    const fetched = new Date(view.fetchedAt)
    const fetchedText = `${fetched.getFullYear()}-${String(fetched.getMonth() + 1).padStart(2, '0')}-${String(fetched.getDate()).padStart(2, '0')}`
    assert.ok(text.includes(fetchedText), `页面没有写明 LiteLLM 数据的取数日期（${fetchedText}）：${text.slice(0, 400)}`)
    assert.ok(text.includes(view.url), '页面没有写明 LiteLLM 数据文件地址')

    const links = await content.locator('a[href]').evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('href') ?? ''),
    )
    assert.ok(
      links.some((href) => href.includes('example.test/litellm/partial')),
      `看不到 LiteLLM 条目的来源链接：${JSON.stringify(links.slice(0, 10))}`,
    )
    const hints = await content
      .locator('[title], [data-tip], [aria-label]')
      .evaluateAll((nodes) =>
        nodes.map((node) =>
          `${node.getAttribute('title') ?? ''} ${node.getAttribute('data-tip') ?? ''} ${node.getAttribute('aria-label') ?? ''}`,
        ),
      )
    assert.ok(
      `${text}\n${hints.join('\n')}`.includes('moonshot/kimi-e2e-litellm-partial'),
      '看不到 LiteLLM 条目键',
    )
    await closeSettings(page)
  })
})

// ---------- MODEL-35：单价未知不能发送 ----------

desktop('[MODEL-35] 单价未知的模型发送时报错：错误行写明模型名与补法，上游没有收到请求', async (page) => {
  const unknownProfile = await api(wsBase, token, '/api/workstation/profiles', {
    method: 'POST',
    body: JSON.stringify({
      name: '单价未知发送账号',
      kind: 'openai-compatible',
      baseUrl: `http://127.0.0.1:${mockPort}/v1`,
      apiKey: 'reg-key-price-unknown-send',
      models: ['e2e-price-unknown-send'],
      defaultModel: 'e2e-price-unknown-send',
    }),
  })
  try {
    const created = await api(base, token, '/api/sessions', {
      method: 'POST',
      body: JSON.stringify({
        cwd: repo,
        profileId: unknownProfile.id,
        model: 'e2e-price-unknown-send',
        title: '单价未知发送',
      }),
    })
    await gotoSession(page, created.id)
    await waitModelReady(page)
    const seenBefore = provider.seenUserTexts.length
    const box = page.locator('[aria-label="消息输入框"]').first()
    await box.fill('[#unknown-price] 请回答')
    await box.press('Enter')
    const capsule = page.locator('[role="status"]').filter({ has: page.locator('[data-tip="回合出错"]') }).first()
    await capsule.waitFor({ state: 'visible', timeout: 30_000 })
    // 胶囊上只有第一句，补法在「详情」里。
    await capsule.getByRole('button', { name: '详情' }).click()
    await waitUntil(
      '错误行写明模型名与补法',
      async () => {
        const text = (await capsule.innerText().catch(() => '')).replace(/\s+/g, '')
        return text.includes('e2e-price-unknown-send') && /单价未知，无法发送请求。它不在官方模型表里，请到.模型价格.页刷新对应厂商的官方数据/.test(text)
      },
      15_000,
    )
    const text = (await capsule.innerText()).replace(/\s+/g, '')
    assert.match(text, /官方页面上没有这个型号时无法使用/, `错误行没有写明官方页面上没有时无法使用：${text}`)
    assert.match(text, /手填不到/, `错误行没有写明价格页没有这一行：${text}`)
    await waitUntil(
      '回合结束',
      async () => (await api(base, token, `/api/sessions/${created.id}`)).status !== 'running',
      15_000,
    )
    assert.equal(
      provider.seenUserTexts.slice(seenBefore).some((item) => item.includes('[#unknown-price]')),
      false,
      '单价未知时仍向上游发了请求',
    )
  } finally {
    await api(wsBase, token, `/api/workstation/profiles/${unknownProfile.id}`, { method: 'DELETE' }).catch(
      () => undefined,
    )
  }
})

// ---------- MODEL-38 / 39 / 40：格子手填与清空 ----------

desktop('[MODEL-38/39] 每个数值格点击进入编辑：手填后标「自定义」并全局生效，Esc 放弃，提交空内容即清空', async (page) => {
  await withOfficialModels(
    [
      { model: 'kimi-e2e-full', input: 9, output: 9, cacheWrite5m: 1, cacheRead: 0.5, maxOutputTokens: 131072, contextWindow: 1000000 },
      {
        model: 'kimi-e2e-prompt-tiers',
        contextWindow: 2000000,
        tiers: [
          { kind: 'prompt', id: 'prompt:0', from: 0, to: 512000, rates: { input: 1, output: 2 } },
          { kind: 'prompt', id: 'prompt:512000', from: 512000, to: 1000000, rates: { input: 2, output: 8 } },
          { kind: 'prompt', id: 'prompt:1000000', from: 1000000, rates: { input: 4, output: 16 } },
        ],
      },
    ],
    async () => {
      const { content } = await openPrices(page)
      const row = await modelRow(content, 'kimi-e2e-full')
      const input = priceCell(row, 'input')
      assert.equal(await customMark(input).count(), 0, '没有手填的格子不应标「自定义」')

      // Esc 放弃：值不变。
      await input.click()
      const editor = input.locator('input').first()
      await editor.waitFor({ state: 'visible', timeout: 5_000 })
      await editor.fill('7.5')
      await editor.press('Escape')
      await editor.waitFor({ state: 'detached', timeout: 5_000 }).catch(() => {})
      assert.match(await input.innerText(), /\$9(?:\.0+)?(?![\d.])/, 'Esc 之后格子被改掉了')
      assert.equal(await customMark(input).count(), 0, 'Esc 之后格子标了「自定义」')

      // 手填：值后标「自定义」，写进手填值文件。
      await editCell(input, '7.5')
      await waitUntil(
        '格子显示手填值并标「自定义」',
        async () => /\$7\.5(?![\d])/.test(await input.innerText()) && (await customMark(input).count()) === 1,
        10_000,
      )
      assert.equal((await customFor('kimi-e2e-full'))?.input, 7.5, '手填值没有写进手填值文件')

      // 分段价的每一档单价也能手填。
      const tierCell = content.locator('td[data-price-cell="input"][data-price-tier="prompt:512000"]').first()
      await tierCell.waitFor({ timeout: 10_000 })
      await editCell(tierCell, '3.25')
      await waitUntil('档位单价手填后标「自定义」', async () => (await customMark(tierCell).count()) === 1, 10_000)
      assert.equal((await customFor('kimi-e2e-prompt-tiers'))?.tiers?.['prompt:512000']?.input, 3.25, '档位单价没有写进手填值文件')

      // 全局生效：刷新页面后仍在。
      await page.reload({ waitUntil: 'domcontentloaded' })
      const reopened = await openPrices(page)
      const reopenedCell = priceCell(await modelRow(reopened.content, 'kimi-e2e-full'), 'input')
      assert.match(await reopenedCell.innerText(), /\$7\.5(?![\d])/, '刷新页面后手填值丢了')
      assert.equal(await customMark(reopenedCell).count(), 1, '刷新页面后「自定义」标记丢了')

      // 提交空内容即清空这一格的手填值。
      await editCell(reopenedCell, '')
      await waitUntil(
        '清空后格子回到官方值',
        async () =>
          (await customMark(reopenedCell).count()) === 0 && /\$9(?:\.0+)?(?![\d.])/.test(await reopenedCell.innerText()),
        10_000,
      )
      assert.equal((await customFor('kimi-e2e-full'))?.input, undefined, '清空后手填值文件里还在')
      await closeSettings(page)
    },
  )
})

desktop('[MODEL-40] 厂商页顶部「清空手填值」：先弹确认，确认后这一页的手填内容全部清掉', async (page) => {
  await withOfficialModels(
    [{ model: 'kimi-e2e-full', input: 9, output: 9, maxOutputTokens: 131072, contextWindow: 1000000 }],
    async (vendor) => {
      await setCell('kimi-e2e-full', { field: 'input' }, 7.5)
      await setCell('kimi-e2e-full', { field: 'maxOutputTokens' }, 20000)
      const { content } = await openPrices(page)
      const section = await showVendor(content, vendor)
      const row = await modelRow(content, 'kimi-e2e-full')
      assert.equal(await customMark(row).count(), 2, '两格手填没有都标「自定义」')

      // 取消：什么都不清。
      const clear = section.locator('[data-price-custom-clear]').first()
      await clear.click()
      const confirmDialog = page.locator('[role="dialog"]:not([aria-label="设置"])').last()
      await confirmDialog.waitFor({ state: 'visible', timeout: 10_000 })
      assert.match(await confirmDialog.innerText(), /手填/, `确认弹窗没有说明清掉的是什么：${await confirmDialog.innerText()}`)
      await page.keyboard.press('Escape')
      await confirmDialog.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {})
      assert.equal(await customMark(row).count(), 2, '取消后手填值被清掉了')

      // 确认：这一页全部清掉。
      await clear.click()
      await page.locator('[role="dialog"]:not([aria-label="设置"])').last().locator('[data-price-custom-clear-confirm]').first().click()
      await waitUntil('手填标记全部消失', async () => (await section.locator('span[data-price-custom="true"]').count()) === 0, 10_000)
      assert.equal(await customFor('kimi-e2e-full'), undefined, '手填值文件里这一页的内容没有清掉')
      assert.match(await priceCell(row, 'input').innerText(), /\$9(?:\.0+)?(?![\d.])/, '清空后没有回到官方值')
      await closeSettings(page)
    },
  )
})

// ---------- MODEL-41：刷新预览里的冲突与选择 ----------

desktop('[MODEL-41] 刷新预览：手填格远端值变了才列为冲突；保留手填 / 采用远端；没选完不能写入；预览过期要重新刷新', async (page) => {
  const vendor = await fixtureVendor()
  const models = [
    ...vendor.models,
    { model: 'kimi-e2e-full', input: 9, output: 9, maxOutputTokens: 131072, contextWindow: 1000000 },
  ]
  const changed = models.map((item) => (item.model === 'kimi-e2e-full' ? { ...item, input: 9.5 } : item))
  const changedAgain = models.map((item) => (item.model === 'kimi-e2e-full' ? { ...item, input: 9.9 } : item))
  const changedLimit = changedAgain.map((item) =>
    item.model === 'kimi-e2e-full' ? { ...item, maxOutputTokens: 131073 } : item,
  )
  await withVendorPointedAt(vendor, { models }, async (pages) => {
    const first = await refreshVendor(vendor.id)
    await applyPreview(vendor.id, first.previewId, [])
    try {
      await setCell('kimi-e2e-full', { field: 'input' }, 7.5)
      await setCell('kimi-e2e-full', { field: 'output' }, 9)

      // 远端 input 变了（9 → 9.5）：input 列为冲突；output 没变（9 → 9）且与手填值相等：不列。
      pages.set({ models: changed })
      const { content } = await openPrices(page)
      const section = await showVendor(content, vendor)
      await section.getByRole('button', { name: /刷新/ }).first().click()
      const preview = page.locator('[role="dialog"]:not([aria-label="设置"])').last()
      await preview.waitFor({ state: 'visible', timeout: 10_000 })
      const conflicts = preview.locator('[data-price-conflicts]').first()
      await conflicts.waitFor({ state: 'visible', timeout: 10_000 })
      const conflict = conflicts.locator('[data-price-conflict="kimi-e2e-full|input"]').first()
      await conflict.waitFor({ timeout: 10_000 })
      const conflictText = await conflict.innerText()
      assert.match(conflictText, /7\.5/, `冲突没有展示手填值：${conflictText}`)
      assert.match(conflictText, /9\.5/, `冲突没有展示远端值：${conflictText}`)
      assert.match(conflictText, /官方/, `冲突没有写明远端来源：${conflictText}`)
      assert.equal(await conflicts.locator('[data-price-conflict="kimi-e2e-full|output"]').count(), 0, '远端没变的格子被列成了冲突')
      const apply = preview.locator('[data-price-apply]').first()
      assert.equal(await apply.isDisabled(), true, '还有冲突没选定时「写入」应不可用')

      // 保留手填：写入后手填值还在。
      await conflict.locator('[data-price-choice="keep"]').first().click()
      assert.equal(await apply.isDisabled(), false, '选完之后「写入」应可用')
      await apply.click()
      await preview.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {})
      assert.equal((await customFor('kimi-e2e-full'))?.input, 7.5, '保留手填后手填值丢了')
      const row = await modelRow(content, 'kimi-e2e-full')
      assert.match(await priceCell(row, 'input').innerText(), /\$7\.5(?![\d])/, '保留手填后格子没有显示手填值')
      assert.equal(await customMark(priceCell(row, 'input')).count(), 1, '保留手填后格子没有标「自定义」')

      // 采用远端：清掉这一格的手填值。
      pages.set({ models: changedAgain })
      await section.getByRole('button', { name: /刷新/ }).first().click()
      const second = page.locator('[role="dialog"]:not([aria-label="设置"])').last()
      await second.waitFor({ state: 'visible', timeout: 10_000 })
      const secondConflict = second.locator('[data-price-conflict="kimi-e2e-full|input"]').first()
      await secondConflict.waitFor({ timeout: 10_000 })
      await secondConflict.locator('[data-price-choice="remote"]').first().click()
      await second.locator('[data-price-apply]').first().click()
      await second.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {})
      assert.equal((await customFor('kimi-e2e-full'))?.input, undefined, '采用远端后手填值没有清掉')
      const afterRow = await modelRow(content, 'kimi-e2e-full')
      assert.match(await priceCell(afterRow, 'input').innerText(), /\$9\.9(?![\d])/, '采用远端后格子没有显示远端值')
      assert.equal(await customMark(priceCell(afterRow, 'input')).count(), 0, '采用远端后格子仍标「自定义」')

      // 预览之后手填值被改过：旧预览作废，关掉预览并提示重新刷新。
      pages.set({ models: changedLimit })
      await section.getByRole('button', { name: /刷新/ }).first().click()
      const stale = page.locator('[role="dialog"]:not([aria-label="设置"])').last()
      await stale.waitFor({ state: 'visible', timeout: 10_000 })
      await setCell('kimi-e2e-full', { field: 'output' }, 8.5)
      await stale.locator('[data-price-apply]').first().click()
      await stale.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {})
      await page.getByText(/预览已过期，请重新刷新/).first().waitFor({ state: 'visible', timeout: 10_000 })
      await closeSettings(page)
    } finally {
      await restoreVendorAtEnd(vendor)
    }
  })
})


desktop('[MODEL-41] 手填默认档在刷新后不在官方档位里：列为冲突，保留则转为新增档位', async (page) => {
  const vendor = await fixtureVendor()
  const official = [
    ...vendor.models,
    { model: 'kimi-e2e-effort-official', input: 1, output: 2, maxOutputTokens: 64000, contextWindow: 200000 },
  ]
  const before = {
    models: official,
    efforts: effortItems([['kimi-e2e-effort-official', 'anthropic', 'output_config.effort']]),
    effortsText: 'kimi-e2e-effort-official: output_config.effort levels: low, high, max; default: max',
  }
  const after = {
    models: official,
    efforts: effortItems([['kimi-e2e-effort-official', 'anthropic', 'output_config.effort']]),
    effortsText: 'kimi-e2e-effort-official: output_config.effort levels: high, max; default: max',
  }
  await withVendorPointedAt(vendor, before, async (pages) => {
    const first = await refreshVendor(vendor.id)
    await applyPreview(vendor.id, first.previewId, [])
    try {
      await setCell('kimi-e2e-effort-official', { effort: 'anthropic', defaultEffort: true }, 'low')
      pages.set(after)
      const { content } = await openPrices(page)
      const section = await showVendor(content, vendor)
      await section.getByRole('button', { name: /刷新/ }).first().click()
      const preview = page.locator('[role="dialog"]:not([aria-label="设置"])').last()
      await preview.waitFor({ state: 'visible', timeout: 10_000 })
      const conflict = preview.locator('[data-price-conflict="kimi-e2e-effort-official|effort:anthropic"]').first()
      await conflict.waitFor({ timeout: 10_000 })
      const text = await conflict.innerText()
      assert.match(text, /low/, `默认档冲突没有展示手填默认档：${text}`)
      assert.match(text, /max/, `默认档冲突没有展示远端默认档：${text}`)
      assert.match(text, /转为新增档位/, `保留旁没有写明转为新增档位：${text}`)
      await conflict.locator('[data-price-choice="keep"]').first().click()
      await preview.locator('[data-price-apply]').first().click()
      await preview.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {})
      const custom = (await customFor('kimi-e2e-effort-official'))?.efforts?.anthropic
      assert.equal(custom?.defaultEffort, 'low', '保留后手填默认档丢了')
      assert.deepEqual(custom?.addedLevels, ['low'], '保留后没有把它转成新增档位')
      await closeSettings(page)
    } finally {
      await restoreVendorAtEnd(vendor)
    }
  })
})


// ---------- MODEL-44 / 45：分段价的多行展示 ----------

desktop('[MODEL-44/45] 有分段价的型号占多行：提示长度档标区间，时间档标高峰 / 低谷并悬停显示时段', async (page) => {
  await withOfficialModels(
    [
      {
        model: 'kimi-e2e-prompt-tiers',
        contextWindow: 2000000,
        tiers: [
          { kind: 'prompt', id: 'prompt:0', from: 0, to: 512000, rates: { input: 1, output: 2 } },
          { kind: 'prompt', id: 'prompt:512000', from: 512000, to: 1000000, rates: { input: 2, output: 8 } },
          { kind: 'prompt', id: 'prompt:1000000', from: 1000000, rates: { input: 4, output: 16 } },
        ],
      },
      {
        model: 'kimi-e2e-prompt-tiers-noctx',
        tiers: [
          { kind: 'prompt', id: 'prompt:0', from: 0, to: 256000, rates: { input: 1, output: 2 } },
          { kind: 'prompt', id: 'prompt:256000', from: 256000, rates: { input: 2, output: 8 } },
        ],
      },
      {
        model: 'kimi-e2e-time-tiers',
        contextWindow: 1000000,
        tiers: [
          {
            kind: 'time',
            id: 'time:peak',
            label: '高峰',
            timezone: 'UTC',
            windows: [
              { start: '01:00', end: '04:00' },
              { start: '06:00', end: '10:00' },
            ],
            weekdays: [1, 2, 3, 4, 5],
            rates: { input: 2, output: 8 },
          },
          { kind: 'time', id: 'time:offpeak', label: '低谷', timezone: 'UTC', otherwise: true, rates: { input: 1, output: 2 } },
        ],
      },
    ],
    async (vendor) => {
      // 接口里每一档都收进来了。
      const table = await priceApi('')
      const stored = table.vendors.find((item) => item.id === vendor.id)?.models ?? []
      const prompt = stored.find((item) => item.model === 'kimi-e2e-prompt-tiers')
      assert.deepEqual(prompt?.tiers?.map((tier) => tier.id), ['prompt:0', 'prompt:512000', 'prompt:1000000'], '提示长度档没有按档收录')
      const timed = stored.find((item) => item.model === 'kimi-e2e-time-tiers')
      assert.deepEqual(timed?.tiers?.map((tier) => tier.id), ['time:peak', 'time:offpeak'], '时间档没有按档收录')

      const { content } = await openPrices(page)
      const rows = await modelRows(content, 'kimi-e2e-prompt-tiers')
      assert.equal(await rows.count(), 3, `有分段价的型号应占三行：${await rows.allInnerTexts()}`)
      const labels = await rows.locator('[data-price-tier-label]').allInnerTexts()
      assert.match(labels[0], /\[\s*0\s*~\s*512\s*k\s*\]/i, `第一档区间不对：${labels[0]}`)
      assert.match(labels[1], /\[\s*512\s*k\s*~\s*1\s*M\s*\]/i, `第二档区间不对：${labels[1]}`)
      assert.match(labels[2], /\[\s*1\s*M\s*~\s*2\s*M\s*\]/i, `最后一档的上限不是该模型的上下文长度：${labels[2]}`)
      // 每一档有自己的单价格。
      assert.match(
        await content.locator('td[data-price-cell="input"][data-price-tier="prompt:512000"]').first().innerText(),
        /\$2(?:\.0+)?(?![\d.])/,
        '第二档的输入单价不对',
      )
      // 模型名、最大输出、上下文长度跨行：只在第一行出现一次。
      assert.equal(await rows.locator('td[data-price-cell="contextWindow"]').count(), 1, '上下文长度没有跨行')

      // 没有上下文长度的型号：最后一档的上限写 -。
      const noctx = await modelRows(content, 'kimi-e2e-prompt-tiers-noctx')
      const noctxLabels = await noctx.locator('[data-price-tier-label]').allInnerTexts()
      assert.match(noctxLabels[0], /\[\s*0\s*~\s*256\s*k\s*\]/i, `第一档区间不对：${noctxLabels[0]}`)
      assert.match(noctxLabels[1], /\[\s*256\s*k\s*~\s*-\s*\]/i, `没有上下文长度时最后一档上限不是 -：${noctxLabels[1]}`)

      // 时间档：标「高峰」「低谷」，悬停显示时区、星期与时间窗。
      const peak = content.locator('tr[data-price-tier-row="time:peak"]').first()
      const offpeak = content.locator('tr[data-price-tier-row="time:offpeak"]').first()
      await peak.waitFor({ timeout: 10_000 })
      assert.match(await peak.locator('[data-price-tier-label]').first().innerText(), /高峰/, '高峰档没有标「高峰」')
      assert.match(await offpeak.locator('[data-price-tier-label]').first().innerText(), /低谷/, '低谷档没有标「低谷」')
      const peakHint = await hintText(page, peak.locator('[data-price-tier-label]').first())
      assert.match(peakHint, /UTC/, `高峰档提示没有时区：${peakHint}`)
      assert.match(peakHint, /01:00/, `高峰档提示没有时间窗：${peakHint}`)
      assert.match(peakHint, /10:00/, `高峰档提示没有时间窗：${peakHint}`)
      assert.match(peakHint, /法定节假日产品无法判断，按工作日计/, `高峰档提示没有写明法定节假日：${peakHint}`)
      const offpeakHint = await hintText(page, offpeak.locator('[data-price-tier-label]').first())
      assert.match(offpeakHint, /其余时间/, `低谷档提示没有写明其余时间：${offpeakHint}`)
      await closeSettings(page)
    },
  )
})

// ---------- MODEL-42：分组只留倍率 ----------

desktop('[MODEL-42] 分组只保存倍率：编辑界面没有自定义单价与每个模型的输出上限、上下文长度，旧数据里的这些字段直接丢弃', async (page) => {
  const profiles = (await api(wsBase, token, '/api/workstation/profiles')).profiles
  for (const [profileId, groupId] of [
    ['p-groups', 'g-groups-b'],
    ['p-limit', 'g-limit-a'],
  ]) {
    const group = profiles.find((item) => item.id === profileId)?.groups?.find((item) => item.id === groupId)
    assert.ok(group, `夹具里没有 ${profileId}/${groupId}`)
    assert.equal(group.price, undefined, `${groupId} 仍带旧数据的自定义单价`)
    assert.equal(group.modelCapabilities, undefined, `${groupId} 仍带旧数据的模型能力覆盖`)
  }

  const dialog = await openSettings(page, '账号与模型', 'desktop')
  const accountRow = dialog.locator('button[aria-expanded]').filter({ hasText: '分组编辑账号' }).first()
  await accountRow.waitFor({ timeout: 10_000 })
  if ((await accountRow.getAttribute('aria-expanded')) !== 'true') await accountRow.click()
  const card = dialog.locator('[data-group-card="g-groups-b"]')
  await card.waitFor({ timeout: 10_000 })
  await card.getByRole('button', { name: '编辑分组 渠道乙', exact: true }).click()
  const editor = dialog.locator('[data-group-editor]').first()
  await editor.waitFor({ state: 'visible', timeout: 5_000 })
  assert.equal(await editor.getByText('自定义单价').count(), 0, '分组编辑里仍有「自定义单价」')
  assert.equal(
    await editor.locator('input[aria-label$=" 的输出上限"], input[aria-label$=" 的上下文长度"]').count(),
    0,
    '分组编辑里仍有每个模型的输出上限或上下文长度输入',
  )
  assert.doesNotMatch(await editor.innerText(), /只用 200K/, '分组编辑的新会话默认仍写「只用 200K」')

  // 保存后写出去的分组同样不带这些字段。
  const requestPromise = page.waitForRequest(
    (req) => req.method() === 'PUT' && req.url().includes('/api/workstation/profiles/p-groups'),
    { timeout: 10_000 },
  )
  await editor.getByRole('button', { name: /^保存/ }).first().click()
  const request = await requestPromise
  const sent = JSON.parse(request.postData() ?? '{}')
  const sentGroup = (sent.groups ?? []).find((item) => item.id === 'g-groups-b')
  assert.ok(sentGroup, '保存请求里没有这个分组')
  assert.equal(sentGroup.price, undefined, '保存请求里带了自定义单价')
  assert.equal(sentGroup.modelCapabilities, undefined, '保存请求里带了模型能力覆盖')
  await editor.waitFor({ state: 'hidden', timeout: 5_000 })
  await closeSettings(page)
})

}
