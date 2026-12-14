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

export const feature = 'model-accounts'
// 拆分前的全局用例序号：入口据此排序，保证全量执行顺序与拆分前完全一致。
export const order = [21, 22, 23, 34, 35, 37, 80, 81, 82, 83, 91, 114, 115, 220, 220.5, 221, 222, 223, 224, 225, 226, 227, 228, 236, 239, 241, 250, 251, 252, 260, 260.5, 280, 281, 282, 320, 321, 322, 323, 324, 325, 326, 327, 328, 329]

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

/** 找到包含某段文字的模型行，返回整行文字（向上找同时含金额与「输入/输出」的容器）。 */
async function modelRowText(scope, pattern) {
  const label = scope.getByText(pattern).first()
  if ((await label.count()) === 0) return ''
  return label.evaluate((el) => {
    let node = el
    for (let depth = 0; depth < 5 && node.parentElement; depth += 1) {
      node = node.parentElement
      const text = node.innerText ?? ''
      if (/\$|未知单价/.test(text) && /输入|输出/.test(text)) return text
    }
    return node.innerText ?? ''
  })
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

/** 打开分组编辑（分组行铅笔），返回编辑界面与「{模型} 的输出上限」输入框。 */
async function openGroupLimitEditor(page, dialog, groupId, groupName) {
  const card = dialog.locator(`[data-group-card="${groupId}"]`)
  await card.waitFor({ timeout: 10_000 })
  await card.getByRole('button', { name: `编辑分组 ${groupName}`, exact: true }).click()
  const editor = dialog.locator('[data-group-editor]').first()
  await editor.waitFor({ state: 'visible', timeout: 5_000 })
  const input = (model) => editor.locator(`input[aria-label="${model} 的输出上限"]`).first()
  return { editor, input, card }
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

desktop('思考强度档位来自模型能力，名称用厂商叫法（#7-05）', async (page) => {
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

      // 反馈2121#01：Anthropic adaptive 型号按官方 effort 表，不再显示 2K/8K/16K/32K 预算标签。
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

      // 选「只用 200K」后分母变 200k。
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
      await switchContext('只用 200K')
      assert.match(await card.innerText(), /61k \/ 200k/, '选只用 200K 后分母没有变化')
      assert.equal(
        (await api(base, token, '/api/sessions/claude-legacy')).context?.contextWindow,
        200_000,
        '选只用 200K 后快照分母没有落成 200K',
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

desktop('模型菜单：单价未设置时可跳到该账号的单价覆盖', async (page) => {
      // 用未被其它用例改过模型的会话，保证看到内置表里没有的 mock-1。
      await openSession(page, 'nockpt')
      await waitModelReady(page)
      // 最近使用记录会让菜单主体改列别的分组模型（决策 menu-recent-models），
      // 清掉才会回退到当前分组的 mock-1。
      await page.evaluate(() => localStorage.removeItem('tandem.recentModels.v1'))
      const modelButton = page.locator('button[aria-label^="选择模型"]').first()
      await modelButton.click()
      const menu = page.locator('[role="menu"][aria-label="选择模型"]').first()
      await menu.waitFor()
      // 反馈 #15：设置单价只在行尾悬停时出现，模型行保持单行。
      const row = menu.locator('[role="menuitem"]').filter({ hasText: 'mock-1' }).first()
      await row.hover()
      const setup = row.getByRole('button', { name: /设置单价/ }).first()
      await setup.waitFor({ timeout: 10_000 })
      assert.equal(await menu.getByText('单价未知', { exact: false }).count(), 0, '仍在显示「单价未知」')
      await setup.click()
      await menu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {})
      const dialog = page.getByRole('dialog', { name: '设置' })
      await dialog.waitFor({ state: 'visible', timeout: 10_000 })
      const prices = dialog.locator('[data-setting-id="profiles.prices"]')
      await prices.waitFor({ state: 'visible', timeout: 10_000 })
      assert.ok(await dialog.getByText('自定义单价').first().isVisible(), '没有定位到单价覆盖区')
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
              defaultModel: 'gpt-4o-mini',
              multiplier: 0.8,
              // 表外模型名：官方模型表里没有它的最大输出与上下文长度，分组上显式写出。
              modelCapabilities: { 'gpt-4o-mini': { maxOutputTokens: 64000, contextWindow: 200_000 } },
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
      // 单价模型输入是可输入的候选列表（ui/Combobox）：自定义单价在分组里设置。
      await dialog.getByRole('button', { name: /编辑 多代模型账号/ }).first().click()
      await page.waitForTimeout(300)
      await page.getByRole('button', { name: /编辑分组 aws/ }).first().click()
      await page.waitForTimeout(400)
      const priceInput = page.getByRole('combobox', { name: '自定义单价模型' })
      await priceInput.focus()
      await page.waitForTimeout(400)
      assert.equal(await priceInput.getAttribute('aria-expanded'), 'true', '单价候选列表没有打开')
      assert.ok((await page.getByRole('menuitem').count()) > 0, '单价候选列表为空')
      await page.screenshot({ path: path.join(shots, 'fb10-after/06.png') })
      await page.keyboard.press('Escape')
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
      // 用测试自己写入的模型断言「最大输出」列：一个有官方值、一个官方没有公布。
      const table = await api(base, token, '/api/model-prices')
      assert.equal(table.defaultMaxOutputTokens, 1048576, '价格表接口没有下发全局默认输出上限 1,048,576')
      const targetVendor = table.vendors.find((item) => /anthropic/i.test(`${item.id} ${item.label}`)) ?? table.vendors[0]
      await api(base, token, `/api/model-prices/vendors/${encodeURIComponent(targetVendor.id)}/apply`, {
        method: 'POST',
        body: JSON.stringify({
          models: [
            ...targetVendor.models,
            {
              model: 'e2e-max-output-model',
              input: 9,
              output: 9,
              cacheWrite5m: 1,
              cacheRead: 0.5,
              maxOutputTokens: 131072,
            },
            { model: 'e2e-no-max-output-model', input: 8, output: 8 },
          ],
        }),
      })
      const dialog = await openModelPrices(page)
      const content = dialog.locator('[data-settings-page-content]').first()
      await content.waitFor({ state: 'visible', timeout: 10_000 })
      const text = await content.innerText()
      for (const vendor of table.vendors.map((item) => item.label)) {
        assert.ok(text.includes(vendor), `「模型价格」没有按厂商分组列出 ${vendor}：${text.slice(0, 400)}`)
      }
      for (const header of ['输入', '输出', '缓存写', '缓存读', '最大输出']) {
        assert.ok(text.includes(header), `「模型价格」没有列出「${header}」列：${text.slice(0, 400)}`)
      }

      // 测试写入的模型能看到四种官方单价（输入 $9 / 输出 $9 / 缓存写 $1 / 缓存读 $0.5）。
      const pricedRow = await modelRowText(content, /e2e-max-output-model/)
      assert.ok(pricedRow, '「模型价格」里没有 e2e-max-output-model 这一行')
      assert.doesNotMatch(pricedRow, /e2e-no-max-output-model/, `定位到的不是单个模型行：${pricedRow}`)
      assert.match(pricedRow, /\$9(?:\.0+)?(?![\d.])/, `输入/输出单价没有显示：${pricedRow}`)
      assert.match(pricedRow, /\$1(?![\d.])/, `缓存写单价没有显示：${pricedRow}`)
      assert.match(pricedRow, /\$0\.5(?![\d])/, `缓存读单价没有显示：${pricedRow}`)

      // 有官方最大输出的模型显示数值、格子不标默认值；官方没有公布的显示全局默认值 1.05m
      // 并标明是默认值（该格带 data-max-output-default="true"）。
      const rowOf = async (model) => {
        const row = content.locator('tr').filter({ hasText: model }).first()
        await row.waitFor({ timeout: 10_000 })
        return row
      }
      // 「最大输出」的列号按表头文字定位，不依赖固定列序（表格在「模型」之后新增了「思考档位」等列）。
      const maxOutputColumn = (row) =>
        row.evaluate((tr) => {
          const owner = tr.closest('table')
          if (!owner) return -1
          return [...owner.querySelectorAll('thead th')].findIndex((th) =>
            (th.textContent ?? '').includes('最大输出'),
          )
        })
      const officialRow = await rowOf('e2e-max-output-model')
      const officialIndex = await maxOutputColumn(officialRow)
      assert.ok(officialIndex >= 0, '「模型价格」表头里没有「最大输出」列')
      const officialMaxCell = officialRow.locator('td').nth(officialIndex)
      assert.match(
        await officialMaxCell.innerText(),
        /131[,\s]*072|131\s*K/i,
        `有官方最大输出的模型没有显示数值：${await officialMaxCell.innerText()}`,
      )
      assert.equal(
        await officialMaxCell.getAttribute('data-max-output-default'),
        null,
        '有官方最大输出的格子不应标成默认值',
      )

      const defaultRow = await rowOf('e2e-no-max-output-model')
      assert.ok(defaultRow, '「模型价格」里没有 e2e-no-max-output-model 这一行')
      const defaultIndex = await maxOutputColumn(defaultRow)
      assert.ok(defaultIndex >= 0, '「模型价格」表头里没有「最大输出」列')
      const defaultMaxCell = defaultRow.locator('td').nth(defaultIndex)
      const defaultMaxText = await defaultMaxCell.innerText()
      assert.match(defaultMaxText, /1\.05\s*m/i, `官方没有最大输出的格子没有显示全局默认值 1.05m：${defaultMaxText}`)
      assert.match(defaultMaxText, /默认/, `官方没有最大输出的格子没有标明是默认值：${defaultMaxText}`)
      assert.equal(
        await defaultMaxCell.getAttribute('data-max-output-default'),
        'true',
        '官方没有最大输出的格子没有带 data-max-output-default="true"',
      )

      // 来源链接与更新时间必须看得见、可核对。
      const links = await content.locator('a[href]').evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute('href') ?? ''),
      )
      const sourceHost = new URL(targetVendor.source).host
      assert.ok(
        links.some((href) => href.includes(sourceHost)),
        `「模型价格」没有厂商官方来源链接（${sourceHost}）：${JSON.stringify(links.slice(0, 10))}`,
      )
      assert.match(text, /\d{4}[-/年]\s*\d{1,2}[-/月]\s*\d{1,2}/, '「模型价格」没有显示更新时间')
      await closeSettings(page)
    })

desktop('[MODEL-6] 定价页地址与解析规则可编辑；刷新先预览差异、确认后写入；失败保留旧价', async (page) => {
      // 解析规则是 JSON 数组（每条写明 url 与取哪些字段）；JSON 页面里的 `models` 数组每项
      // { id, input, output, cacheWrite, cacheRead, maxOutputTokens }。刷新用的服务都在回环
      // 随机端口，不访问公网。
      const good = http.createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            source: `http://127.0.0.1:${req.socket.localPort}/pricing`,
            updatedAt: '2026-11-18T00:00:00.000Z',
            models: [
              { model: 'claude-opus-5-5', input: 4.37, output: 21.9, cacheWrite5m: 5.43, cacheRead: 0.237, maxOutputTokens: 64000 },
              { model: 'claude-haiku-test', input: 1.07, output: 2.13, cacheWrite5m: 0.57, cacheRead: 0.11, maxOutputTokens: 32000 },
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
      try {
        const dialog = await openModelPrices(page)
        const content = dialog.locator('[data-settings-page-content]').first()
        await content.waitFor({ state: 'visible', timeout: 10_000 })

        const vendorSection = async () => {
          const section = content
            .locator('[data-price-vendor], section, details, tr')
            .filter({ hasText: 'Anthropic' })
            .first()
          return (await section.count()) ? section : content
        }
        const openVendorEditor = async () => {
          const section = await vendorSection()
          const edit = section
            .getByRole('button', { name: /配置|编辑|获取方式|定价页|来源/ })
            .first()
          if (await edit.count()) await edit.click()
          else await section.getByText('Anthropic', { exact: true }).first().click()
          await page.waitForTimeout(200)
          return section
        }
        const field = (section, label, fallback) =>
          section.getByLabel(label).or(section.locator(fallback)).first()
        const setSource = async (url) => {
          const section = await openVendorEditor()
          const urlInput = field(
            section,
            /定价页地址|价格页地址|来源地址/,
            'input[placeholder*="定价页"], input[placeholder*="地址"], input[placeholder*="URL"]',
          )
          await urlInput.waitFor({ timeout: 10_000 })
          await urlInput.fill(url)
          const rule = field(section, /解析规则|解析方式/, 'textarea[placeholder*="解析"], input[placeholder*="解析"]')
          await rule.waitFor({ timeout: 10_000 })
          const rules = [{ type: 'json', url, path: 'models' }]
          await rule.fill(JSON.stringify(rules))
          const save = section.getByRole('button', { name: /保存|应用/ }).first()
          if (await save.count()) await save.click()
          await page.waitForTimeout(300)
          // 重开编辑：规则编辑框里是 JSON 数组。
          await openVendorEditor()
          const savedRule = field(section, /解析规则|解析方式/, 'textarea[placeholder*="解析"], input[placeholder*="解析"]')
          await savedRule.waitFor({ timeout: 10_000 })
          const raw = await savedRule.inputValue()
          assert.ok(Array.isArray(JSON.parse(raw)), `规则编辑框里不是 JSON 数组：${raw}`)
        }

        // 改定价页地址与解析规则，刷新后先看到差异预览，确认前表格不变。
        await setSource(`http://127.0.0.1:${goodPort}/pricing`)
        let section = await vendorSection()
        const refreshButton = async (scope) => {
          const scoped = scope.getByRole('button', { name: /刷新/ }).first()
          return (await scoped.count()) ? scoped : content.getByRole('button', { name: /刷新/ }).first()
        }
        await (await refreshButton(section)).click()

        const preview = page
          .locator('[role="dialog"]:not([aria-label="设置"])')
          .filter({ hasText: /差异|预览|变更|待确认/ })
          .last()
        await preview.waitFor({ state: 'visible', timeout: 10_000 })
        const previewText = await preview.innerText()
        assert.match(previewText, /claude-haiku-test|claude-opus-5-5/, `差异预览没有列出变更模型：${previewText}`)
        assert.match(previewText, /4\.37|21\.9|0\.237/, `差异预览没有列出新单价：${previewText}`)
        assert.match(previewText, /64\s*,?\s*000|64\s*K|32000|32\s*K/i, `差异预览没有列出最大输出的差异：${previewText}`)
        assert.doesNotMatch(
          await content.innerText(),
          /claude-haiku-test/,
          '差异预览阶段已经把新价格写进表格',
        )
        const confirm = preview.getByRole('button', { name: /确认|写入|应用/ }).first()
        assert.ok(await confirm.count(), '差异预览没有确认按钮')
        await confirm.click()
        await preview.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {})
        await page.waitForTimeout(400)
        let tableText = await content.innerText()
        assert.match(tableText, /claude-haiku-test/, '确认后表格没有写入新模型')
        assert.match(tableText, /4\.37/, '确认后表格没有写入新单价')

        // 模拟刷新失败：如实显示原因，旧价格保留。
        await setSource(`http://127.0.0.1:${badPort}/pricing`)
        const errorPattern = /刷新失败|请求失败|无法|不可达|超时|500/
        assert.equal(
          await dialog.getByText(errorPattern).count(),
          0,
          '刷新失败前页面已经显示错误提示',
        )
        section = await vendorSection()
        await (await refreshButton(section)).click()
        await dialog.getByText(errorPattern).first().waitFor({ timeout: 10_000 })
        const failureText = await content.innerText()
        assert.match(failureText, errorPattern, '刷新失败没有显示原因')
        tableText = await content.innerText()
        assert.match(tableText, /4\.37/, '刷新失败后旧价格被清掉')
        assert.match(tableText, /claude-haiku-test/, '刷新失败后旧模型行被清掉')
        await closeSettings(page)
      } finally {
        good.close()
        bad.close()
      }
    })

desktop('[MODEL-6] HTML 表格定价页：按表格选择器与列映射解析，刷新预览后写入', async (page) => {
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
            <tr><td>e2e-html-model-a</td><td>$4.63 / MTok</td><td>$23.7 / MTok</td><td>$5.79 / MTok</td><td>$0.463 / MTok</td><td>64000</td></tr>
            <tr><td>e2e-html-model-b</td><td>$1.13 / MTok</td><td>$6.7 / MTok</td><td>$1.41 / MTok</td><td>$0.113 / MTok</td><td>128K</td></tr>
            <tr><td>e2e-html-skip-row</td><td>$1 / MTok</td><td>$2 / MTok</td><td>$1 / MTok</td><td>$0.1 / MTok</td><td>8000 / 16000</td></tr>
          </tbody>
        </table>
      </body></html>`
      const server = http.createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(html)
      })
      const port = await listen(server)
      try {
        const dialog = await openModelPrices(page)
        const content = dialog.locator('[data-settings-page-content]').first()
        await content.waitFor({ state: 'visible', timeout: 10_000 })
        const vendor = 'OpenAI'
        const sectionFor = async () => {
          const section = content
            .locator('[data-price-vendor], section, details, tr')
            .filter({ hasText: vendor })
            .first()
          return (await section.count()) ? section : content
        }
        const openEditor = async () => {
          const section = await sectionFor()
          const edit = section
            .getByRole('button', { name: /配置|编辑|获取方式|定价页|来源/ })
            .first()
          if (await edit.count()) await edit.click()
          else await section.getByText(vendor, { exact: true }).first().click()
          await page.waitForTimeout(200)
          return section
        }
        const field = (section, label, fallback) =>
          section.getByLabel(label).or(section.locator(fallback)).first()

        let section = await openEditor()
        const urlInput = field(
          section,
          /定价页地址|价格页地址|来源地址/,
          'input[placeholder*="定价页"], input[placeholder*="地址"], input[placeholder*="URL"]',
        )
        await urlInput.waitFor({ timeout: 10_000 })
        await urlInput.fill(`http://127.0.0.1:${port}/pricing`)
        const rule = field(
          section,
          /解析规则|解析方式/,
          'textarea[placeholder*="解析"], input[placeholder*="解析"]',
        )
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

        section = await sectionFor()
        const refresh = section.getByRole('button', { name: /刷新/ }).first()
        await ((await refresh.count()) ? refresh : content.getByRole('button', { name: /刷新/ }).first()).click()

        const preview = page
          .locator('[role="dialog"]:not([aria-label="设置"])')
          .filter({ hasText: /差异|预览|变更|待确认/ })
          .last()
        await preview.waitFor({ state: 'visible', timeout: 10_000 })
        const previewText = await preview.innerText()
        assert.match(previewText, /e2e-html-model-a/, `HTML 定价页没有解析出新模型：${previewText}`)
        assert.match(previewText, /e2e-html-model-b/, `HTML 定价页没有解析出第二个新模型：${previewText}`)
        assert.match(previewText, /4\.63|23\.7|0\.463/, `HTML 定价页没有解析出表格中的单价：${previewText}`)
        assert.match(previewText, /128\s*,?\s*000|128\s*K/i, `HTML 定价页没有解析出最大输出：${previewText}`)
        assert.match(previewText, /8000\s*\/\s*16000/, `预览没有列出 skipped 行的原文：${previewText}`)
        assert.match(
          previewText,
          /取不出|无法|不确定|多个|歧义|不是数字|缺少/,
          `预览没有列出 skipped 行的原因：${previewText}`,
        )
        assert.doesNotMatch(
          await content.innerText(),
          /e2e-html-model-a/,
          '差异预览阶段已经把 HTML 表格的新价格写进表格',
        )
        const confirm = preview.getByRole('button', { name: /确认|写入|应用/ }).first()
        assert.ok(await confirm.count(), 'HTML 刷新预览没有确认按钮')
        await confirm.click()
        await preview.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {})
        await page.waitForTimeout(400)
        const tableText = await content.innerText()
        assert.match(tableText, /e2e-html-model-a/, '确认后表格没有写入 HTML 定价页的新模型')
        assert.match(tableText, /4\.63/, '确认后表格没有写入 HTML 表格的单价')
        assert.match(tableText, /128\s*,?\s*000|128\s*K/i, '确认后表格没有写入最大输出')
        assert.doesNotMatch(tableText, /e2e-html-skip-row/, '取不出数值的行被写进了表格')
        await closeSettings(page)
      } finally {
        server.close()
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
      assert.ok(text.includes('去设置'), '未知单价没有给出去设置单价的入口')

      const usage = await api(base, token, '/api/sessions/price-rows/usage')
      assert.equal(usage.prices['future-model-x'], undefined, '服务端给未收录模型下发了单价')
      // 已收录模型下发的单价与「模型价格」表里的一致（不钉快照里的具体数字）。
      const table = await api(base, token, '/api/model-prices')
      const official = table.vendors.flatMap((item) => item.models).find((item) => item.model === 'claude-opus-5-5')
      if (official) {
        assert.equal(usage.prices['claude-opus-5-5']?.input, official.input, '已收录模型没有下发官方表里的单价')
      }

      await card.getByRole('button', { name: '去设置' }).first().click()
      const dialog = page.getByRole('dialog', { name: '设置' })
      await dialog.waitFor({ state: 'visible', timeout: 10_000 })
      const profiles = dialog.locator('[data-settings-page-content="profiles"]')
      if ((await profiles.count()) === 0) {
        await dialog.getByText('自定义单价').first().waitFor({ timeout: 10_000 })
      } else {
        await profiles.getByText('自定义单价').first().waitFor({ timeout: 10_000 })
      }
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

desktop('Combobox 点一次输入框就展开候选，选中写入（反馈1126#05 映射与单价）', async (page) => {
      await openSession(page, 'model-map')
      await waitModelReady(page)
      const dialog = await openSettings(page, '账号与模型', 'desktop')
      await dialog.getByRole('button', { name: /编辑 映射账号/ }).first().click()
      await page.waitForTimeout(300)
      await page.getByRole('button', { name: /编辑分组 中转/ }).first().click()
      await page.waitForTimeout(300)
      await page.getByRole('button', { name: /自动拉取模型/ }).click()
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

      // 自定义单价：同样点一次输入框就展开，点候选写入。
      const priceInput = page.getByRole('combobox', { name: '自定义单价模型' })
      await priceInput.click()
      await page.waitForTimeout(200)
      assert.equal(await priceInput.getAttribute('aria-expanded'), 'true', '点自定义单价输入框没有展开候选')
      const priceOptions = page.getByRole('menuitem')
      assert.ok((await priceOptions.count()) > 0, '自定义单价候选列表为空')
      const picked = (await priceOptions.first().innerText()).trim()
      await priceOptions.first().click()
      await page.waitForTimeout(200)
      assert.equal(await priceInput.inputValue(), picked, '选中候选没有写进自定义单价模型')
      assert.equal(await priceInput.getAttribute('aria-expanded'), 'false', '自定义单价选中后下拉没有收起')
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
        price: group.price,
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

desktop('[MODEL-18] 分组编辑里设置模型的输出上限，保存后读回一致，新会话请求使用该值', async (page) => {
      // 约定（供实现者对照）：设置 → 账号与模型 → 展开「输出上限账号」→ 点分组行铅笔
      // 「编辑分组 上限编辑」；在「自定义单价」同一区域为每个已选模型提供输出上限输入框
      // （token、正整数），aria-label 为「{模型} 的输出上限」；点「保存分组」写进该分组的
      // ProfileGroupInput.modelCapabilities[model].maxOutputTokens。夹具 p-limit / g-limit-a。
      // 假上游（Anthropic /v1/messages）记录请求体，断言新会话的这一轮 max_tokens=20000。
      const dialog = await openSettings(page, '账号与模型', 'desktop')
      const accountRow = dialog.locator('button[aria-expanded]').filter({ hasText: '输出上限账号' }).first()
      await accountRow.waitFor({ timeout: 10_000 })
      if ((await accountRow.getAttribute('aria-expanded')) !== 'true') await accountRow.click()

      const opened = await openGroupLimitEditor(page, dialog, 'g-limit-a', '上限编辑')
      const limitInput = opened.input('claude-sonnet-5-5')
      await limitInput.waitFor({ state: 'visible', timeout: 5_000 })
      await limitInput.fill('20000')
      await opened.editor.getByRole('button', { name: /^保存/ }).first().click()
      await opened.editor.waitFor({ state: 'hidden', timeout: 5_000 })

      const saved = (await api(wsBase, token, '/api/workstation/profiles')).profiles
        .find((item) => item.id === 'p-limit')
        ?.groups?.find((item) => item.id === 'g-limit-a')
      assert.equal(
        saved?.modelCapabilities?.['claude-sonnet-5-5']?.maxOutputTokens,
        20000,
        '保存分组没有写入输出上限',
      )

      const reopened = await openGroupLimitEditor(page, dialog, 'g-limit-a', '上限编辑')
      const reopenedInput = reopened.input('claude-sonnet-5-5')
      await reopenedInput.waitFor({ state: 'visible', timeout: 5_000 })
      assert.equal(await reopenedInput.inputValue(), '20000', '重开分组编辑没有回显输出上限')
      await reopened.editor.getByRole('button', { name: '取消', exact: true }).click()
      await reopened.editor.waitFor({ state: 'hidden', timeout: 5_000 })
      await closeSettings(page)
      await page.waitForTimeout(1500)

      const created = await api(base, token, '/api/sessions', {
        method: 'POST',
        body: JSON.stringify({
          cwd: repo,
          profileId: 'p-limit',
          groupId: 'g-limit-a',
          model: 'claude-sonnet-5-5',
          title: '输出上限编辑',
        }),
      })
      const before = provider.anthropicRequests.length
      await gotoSession(page, created.id)
      await waitModelReady(page)
      const box = page.locator('[aria-label="消息输入框"]').first()
      await box.fill('检查输出上限是否生效')
      await box.press('Enter')
      await page.getByText('回归回复。', { exact: true }).first().waitFor({ timeout: 20_000 })
      const requests = provider.anthropicRequests
        .slice(before)
        .filter((body) => !isTitleRequest(body) && lastAnthropicUserText(body).includes('检查输出上限是否生效'))
      assert.ok(requests.length >= 1, '假上游没有收到这一轮请求')
      assert.equal(requests[0].max_tokens, 20000, '新请求没有使用分组设置的输出上限')
    })

desktop('[MODEL-19] 模型菜单与会话信息显示当前模型的输出上限，分组覆盖后两处同步', async (page) => {
      // 约定（供实现者对照）：模型芯片打开的菜单里，当前模型那一行
      // （[role="menuitem"][data-selected]）的可见文字或 tooltip（行内 hidden Tip 的文本，
      // 用 textContent 读）出现「128K / 128,000 / 128000」；右栏上下文卡 [data-context-card]
      // 里出现 [data-output-limit] 元素，文本同样带上限。分组覆盖为 20000 后两处都显示
      // 20K/20,000/20000（夹具 p-limit，先看默认 g-limit-b=128K，再改成分组覆盖 20000）。
      // 表里没有、分组也没设置的模型（运行期新建的账号）两处都显示「未知」；模型菜单只列最近
      // 使用的模型，先发一条让它进入最近列表（这一轮因上限未知报错）。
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

      const readMenuLimit = async () => {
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

      const menuText = await readMenuLimit()
      assert.match(menuText, /128\s*,?\s*000|128\s*K/i, `模型菜单当前行没有输出上限：${menuText}`)

      if (!(await page.locator('[data-group]').count())) {
        await page.getByRole('button', { name: '切换信息面板' }).first().click()
      }
      const contextCard = page.locator('[data-group="context"] [data-context-card]').first()
      await contextCard.waitFor({ state: 'visible', timeout: 15_000 })
      const limitLine = contextCard.locator('[data-output-limit]').first()
      await limitLine.waitFor({ state: 'visible', timeout: 10_000 })
      assert.match(await limitLine.innerText(), /128\s*,?\s*000|128\s*K/i, '会话信息里没有输出上限')

      const dialog = await openSettings(page, '账号与模型', 'desktop')
      const accountRow = dialog.locator('button[aria-expanded]').filter({ hasText: '输出上限账号' }).first()
      await accountRow.waitFor({ timeout: 10_000 })
      if ((await accountRow.getAttribute('aria-expanded')) !== 'true') await accountRow.click()
      const opened = await openGroupLimitEditor(page, dialog, 'g-limit-b', '上限展示')
      const input = opened.input('claude-sonnet-5-5')
      await input.waitFor({ state: 'visible', timeout: 5_000 })
      await input.fill('20000')
      await opened.editor.getByRole('button', { name: /^保存/ }).first().click()
      await opened.editor.waitFor({ state: 'hidden', timeout: 5_000 })
      await closeSettings(page)
      await page.waitForTimeout(1500)

      await waitUntil('模型菜单显示 20K', async () => /20\s*,?\s*000|20\s*K/i.test(await readMenuLimit()), 20_000)
      const updatedMenu = await readMenuLimit()
      assert.doesNotMatch(updatedMenu, /128\s*,?\s*000|128\s*K/i, '覆盖后模型菜单仍显示 128K')
      await waitUntil(
        '会话信息显示 20K',
        async () => /20\s*,?\s*000|20\s*K/i.test(await limitLine.innerText().catch(() => '')),
        20_000,
      )

      // 表里没有、分组也没设置的模型：两处都显示「未知」。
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
        const unknownMenu = await readMenuLimit()
        assert.match(unknownMenu, /未知/, `上限未知时模型菜单没有显示「未知」：${unknownMenu}`)
        const unknownCard = page.locator('[data-group="context"] [data-context-card]').first()
        await unknownCard.waitFor({ state: 'visible', timeout: 15_000 })
        const unknownLine = unknownCard.locator('[data-output-limit]').first()
        await unknownLine.waitFor({ state: 'visible', timeout: 10_000 })
        assert.match(await unknownLine.innerText(), /未知/, '上限未知时会话信息没有显示「未知」')
      } finally {
        await api(wsBase, token, `/api/workstation/profiles/${unknownProfile.id}`, { method: 'DELETE' }).catch(
          () => undefined,
        )
      }
    })

desktop('[MODEL-19] 官方没有公布最大输出的模型：菜单与会话信息显示 1.05m（默认），分组编辑占位符 1.05m，填入后同步', async (page) => {
      // 官方模型表里有 minimax-m4、官方没有最大输出 → 全局默认值 1,048,576，显示为「1.05m（默认）」
      // （MODEL-17、MODEL-19）。分组编辑里没设置时占位符也是 1.05m；填入 20000 后菜单与会话信息同步为分组值。
      const priceTable = await api(base, token, '/api/model-prices')
      const official = priceTable.vendors.flatMap((vendor) => vendor.models).find((item) => item.model === 'minimax-m4')
      assert.ok(official, '官方模型表里没有 minimax-m4，换一个官方模型表里有的型号')
      assert.equal(
        official.maxOutputTokens,
        undefined,
        'minimax-m4 现在有官方最大输出，换一个官方没有公布最大输出的型号',
      )
      const profile = await api(wsBase, token, '/api/workstation/profiles', {
        method: 'POST',
        body: JSON.stringify({
          name: '默认上限账号',
          kind: 'openai-compatible',
          baseUrl: `http://127.0.0.1:${mockPort}/v1`,
          apiKey: 'reg-key-default-limit',
          models: ['minimax-m4'],
          defaultModel: 'minimax-m4',
          groups: [
            {
              id: 'g-default-limit',
              name: '默认上限',
              apiKey: 'reg-key-default-limit-group',
              models: ['minimax-m4'],
              defaultModel: 'minimax-m4',
            },
          ],
        }),
      })
      try {
        const created = await api(base, token, '/api/sessions', {
          method: 'POST',
          body: JSON.stringify({
            cwd: repo,
            profileId: profile.id,
            groupId: 'g-default-limit',
            model: 'minimax-m4',
            title: '默认上限展示',
          }),
        })
        // 账号是通过 API 新建的：刷新一次让客户端拉到最新账号列表。
        await page.reload({ waitUntil: 'domcontentloaded' })
        await gotoSession(page, created.id)
        await waitModelReady(page)
        const box = page.locator('[aria-label="消息输入框"]').first()
        await box.fill('展示默认输出上限')
        await box.press('Enter')
        await page.getByText('回归回复。', { exact: true }).first().waitFor({ timeout: 20_000 })

        const menuText = await readSelectedModelRow(page)
        assert.match(menuText, /1\.05\s*m（默认）/, `模型菜单当前行没有显示默认输出上限：${menuText}`)

        const contextCard = await readContextCard(page)
        const limitLine = contextCard.locator('[data-output-limit]').first()
        await limitLine.waitFor({ state: 'visible', timeout: 10_000 })
        assert.match(await limitLine.innerText(), /1\.05\s*m（默认）/, '会话信息里没有显示默认输出上限')

        // 分组编辑：没有为这个模型设置时，占位符就是它生效的值 1.05m。
        const dialog = await openSettings(page, '账号与模型', 'desktop')
        const accountRow = dialog.locator('button[aria-expanded]').filter({ hasText: '默认上限账号' }).first()
        await accountRow.waitFor({ timeout: 10_000 })
        if ((await accountRow.getAttribute('aria-expanded')) !== 'true') await accountRow.click()
        const opened = await openGroupLimitEditor(page, dialog, 'g-default-limit', '默认上限')
        const input = opened.input('minimax-m4')
        await input.waitFor({ state: 'visible', timeout: 5_000 })
        assert.equal(
          await input.getAttribute('placeholder'),
          '1.05m',
          '分组编辑里没有为这个模型设置时，占位符不是默认值 1.05m',
        )

        // 填入分组值后，菜单与会话信息同步为分组值。
        await input.fill('20000')
        await opened.editor.getByRole('button', { name: /^保存/ }).first().click()
        await opened.editor.waitFor({ state: 'hidden', timeout: 5_000 })
        await closeSettings(page)
        await page.waitForTimeout(1500)

        await waitUntil('模型菜单显示 20K', async () => /20\s*,?\s*000|20\s*K/i.test(await readSelectedModelRow(page)), 20_000)
        const updatedMenu = await readSelectedModelRow(page)
        assert.doesNotMatch(updatedMenu, /1\.05\s*m/, '分组设置后模型菜单仍显示默认值')
        assert.match(updatedMenu, /（分组）/, `分组设置后模型菜单没有标明来源是分组：${updatedMenu}`)
        await waitUntil(
          '会话信息显示 20K',
          async () => /20\s*,?\s*000|20\s*K/i.test(await limitLine.innerText().catch(() => '')),
          20_000,
        )
        assert.match(await limitLine.innerText(), /（分组）/, '分组设置后会话信息没有标明来源是分组')

        // 官方模型表里没有这个模型、分组也没设置：分组编辑的输出上限占位符仍是「未知」。
        const unknown = await api(wsBase, token, '/api/workstation/profiles', {
          method: 'POST',
          body: JSON.stringify({
            name: '上限未知编辑账号',
            kind: 'openai-compatible',
            baseUrl: `http://127.0.0.1:${mockPort}/v1`,
            apiKey: 'reg-key-default-limit-unknown',
            models: ['e2e-output-limit-unknown'],
            defaultModel: 'e2e-output-limit-unknown',
            groups: [
              {
                id: 'g-output-limit-unknown',
                name: '上限未知',
                apiKey: 'reg-key-default-limit-unknown-group',
                models: ['e2e-output-limit-unknown'],
                defaultModel: 'e2e-output-limit-unknown',
              },
            ],
          }),
        })
        try {
          await page.reload({ waitUntil: 'domcontentloaded' })
          const unknownDialog = await openSettings(page, '账号与模型', 'desktop')
          const unknownRow = unknownDialog
            .locator('button[aria-expanded]')
            .filter({ hasText: '上限未知编辑账号' })
            .first()
          await unknownRow.waitFor({ timeout: 10_000 })
          if ((await unknownRow.getAttribute('aria-expanded')) !== 'true') await unknownRow.click()
          const unknownOpened = await openGroupLimitEditor(page, unknownDialog, 'g-output-limit-unknown', '上限未知')
          const unknownInput = unknownOpened.input('e2e-output-limit-unknown')
          await unknownInput.waitFor({ state: 'visible', timeout: 5_000 })
          assert.equal(
            await unknownInput.getAttribute('placeholder'),
            '未知',
            '官方模型表里没有这个模型时，输出上限占位符没有显示「未知」',
          )
          await unknownOpened.editor.getByRole('button', { name: '取消', exact: true }).click()
          await unknownOpened.editor.waitFor({ state: 'hidden', timeout: 5_000 })
          await closeSettings(page)
        } finally {
          await api(wsBase, token, `/api/workstation/profiles/${unknown.id}`, { method: 'DELETE' }).catch(
            () => undefined,
          )
        }
      } finally {
        await api(wsBase, token, `/api/workstation/profiles/${profile.id}`, { method: 'DELETE' }).catch(
          () => undefined,
        )
      }
    })

desktop('[MODEL-17] 用上限未知的模型发消息 → 对话里出现错误行，包含模型名，模拟上游没有收到请求', async (page) => {
      // 待实现者提供：错误行仍用现有的 [role="status"] + [data-tip="回合出错"]；
      // 文案包含模型名。模型不在官方表里、分组也没设置输出上限。
      const unknownProfile = await api(wsBase, token, '/api/workstation/profiles', {
        method: 'POST',
        body: JSON.stringify({
          name: '上限未知发送账号',
          kind: 'openai-compatible',
          baseUrl: `http://127.0.0.1:${mockPort}/v1`,
          apiKey: 'reg-key-limit-unknown-send',
          models: ['e2e-unknown-send-model'],
          defaultModel: 'e2e-unknown-send-model',
        }),
      })
      try {
        const created = await api(base, token, '/api/sessions', {
          method: 'POST',
          body: JSON.stringify({
            cwd: repo,
            profileId: unknownProfile.id,
            model: 'e2e-unknown-send-model',
            title: '上限未知发送',
          }),
        })
        await gotoSession(page, created.id)
        await waitModelReady(page)
        const seenBefore = provider.seenUserTexts.length
        const box = page.locator('[aria-label="消息输入框"]').first()
        await box.fill('[#unknown-limit] 请回答')
        await box.press('Enter')
        const capsule = page.locator('[role="status"]').filter({ has: page.locator('[data-tip="回合出错"]') }).first()
        await capsule.waitFor({ state: 'visible', timeout: 30_000 })
        await waitUntil(
          '错误行写明模型名',
          async () => (await capsule.innerText().catch(() => '')).includes('e2e-unknown-send-model'),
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
      } finally {
        await api(wsBase, token, `/api/workstation/profiles/${unknownProfile.id}`, { method: 'DELETE' }).catch(
          () => undefined,
        )
      }

    })

// ---------- MODEL-5/6：上下文长度列 ----------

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
  const table = await api(base, token, '/api/model-prices')
  const targetVendor =
    table.vendors.find((item) => /anthropic/i.test(`${item.id} ${item.label}`)) ?? table.vendors[0]
  try {
    await api(base, token, `/api/model-prices/vendors/${encodeURIComponent(targetVendor.id)}/apply`, {
      method: 'POST',
      body: JSON.stringify({
        models: [
          ...targetVendor.models,
          { model: 'e2e-ctx-window-model', input: 9, output: 9, contextWindow: 1000000 },
          { model: 'e2e-no-ctx-window-model', input: 8, output: 8 },
        ],
      }),
    })
    const dialog = await openModelPrices(page)
    const content = dialog.locator('[data-settings-page-content]').first()
    await content.waitFor({ state: 'visible', timeout: 10_000 })
    const text = await content.innerText()
    assert.ok(text.includes('上下文长度'), `「模型价格」没有列出「上下文长度」列：${text.slice(0, 400)}`)

    const withContext = await modelRowText(content, /e2e-ctx-window-model/)
    assert.ok(withContext, '「模型价格」里没有 e2e-ctx-window-model 这一行')
    assert.ok(showsTokens(withContext, 1_000_000), `有上下文长度的模型没有显示数值：${withContext}`)
    const withoutContext = await modelRowText(content, /e2e-no-ctx-window-model/)
    assert.ok(withoutContext, '「模型价格」里没有 e2e-no-ctx-window-model 这一行')
    assert.match(withoutContext, /—/, `没有上下文长度的模型没有显示「—」：${withoutContext}`)
    await closeSettings(page)
  } finally {
    await api(base, token, `/api/model-prices/vendors/${encodeURIComponent(targetVendor.id)}/apply`, {
      method: 'POST',
      body: JSON.stringify({ models: targetVendor.models }),
    }).catch(() => undefined)
  }
})

// ---------- MODEL-24：分组编辑里的上下文长度 ----------

async function openContextEditor(page) {
  const dialog = await openSettings(page, '账号与模型', 'desktop')
  const accountRow = dialog.locator('button[aria-expanded]').filter({ hasText: '输出上限账号' }).first()
  await accountRow.waitFor({ timeout: 10_000 })
  if ((await accountRow.getAttribute('aria-expanded')) !== 'true') await accountRow.click()
  const opened = await openGroupLimitEditor(page, dialog, 'g-context-a', '上下文编辑')
  const input = opened.editor.locator('input[aria-label="claude-sonnet-5-5 的上下文长度"]').first()
  return { dialog, ...opened, input }
}

desktop('[MODEL-24] 分组编辑里每个模型有上下文长度输入：没填时占位官方值或「未知」，保存后重开仍在', async (page) => {
  // 官方值由测试自己写进官方模型表（不用快照里的具体数字）。
  const official = 555000
  const table = await api(base, token, '/api/model-prices')
  const targetVendor =
    table.vendors.find((item) => /anthropic/i.test(`${item.id} ${item.label}`)) ?? table.vendors[0]
  try {
    await api(base, token, `/api/model-prices/vendors/${encodeURIComponent(targetVendor.id)}/apply`, {
      method: 'POST',
      body: JSON.stringify({
        models: [
          ...targetVendor.models.filter((item) => item.model !== 'claude-sonnet-5-5'),
          { model: 'claude-sonnet-5-5', input: 3, output: 15, contextWindow: official },
        ],
      }),
    })
    const info = await api(
      base,
      token,
      '/api/models/capabilities?profileId=p-limit&groupId=g-context-a&model=claude-sonnet-5-5',
    )
    assert.equal(
      info.inheritedContextWindow,
      official,
      `官方模型表里没有写入 claude-sonnet-5-5 的上下文长度：${JSON.stringify(info)}`,
    )

    const opened = await openContextEditor(page)
    await opened.input.waitFor({ state: 'visible', timeout: 5_000 })
    // 官方值由能力接口异步取回，占位符会先显示「未知」再换成官方值。
    await waitUntil(
      '占位符显示官方上下文长度',
      async () => showsTokens(await opened.input.getAttribute('placeholder'), official),
      10_000,
    )
    await opened.input.fill('300000')
    await opened.editor.getByRole('button', { name: /^保存/ }).first().click()
    await opened.editor.waitFor({ state: 'hidden', timeout: 5_000 })

    const saved = (await api(wsBase, token, '/api/workstation/profiles')).profiles
      .find((item) => item.id === 'p-limit')
      ?.groups?.find((item) => item.id === 'g-context-a')
    assert.equal(
      saved?.modelCapabilities?.['claude-sonnet-5-5']?.contextWindow,
      300000,
      '保存分组没有写入上下文长度',
    )

    const reopened = await openGroupLimitEditor(page, opened.dialog, 'g-context-a', '上下文编辑')
    const reopenedInput = reopened.editor
      .locator('input[aria-label="claude-sonnet-5-5 的上下文长度"]')
      .first()
    await reopenedInput.waitFor({ state: 'visible', timeout: 5_000 })
    assert.equal(await reopenedInput.inputValue(), '300000', '重开分组编辑没有回显上下文长度')
    await reopened.editor.getByRole('button', { name: '取消', exact: true }).click()
    await reopened.editor.waitFor({ state: 'hidden', timeout: 5_000 })
    await closeSettings(page)
  } finally {
    await api(base, token, `/api/model-prices/vendors/${encodeURIComponent(targetVendor.id)}/apply`, {
      method: 'POST',
      body: JSON.stringify({ models: targetVendor.models }),
    }).catch(() => undefined)
  }

  // 官方也没有的模型：占位显示「未知」。用运行期新建的专用账号/分组，不碰别的用例。
  const unknownProfile = await api(wsBase, token, '/api/workstation/profiles', {
    method: 'POST',
    body: JSON.stringify({
      name: '上下文未知编辑账号',
      kind: 'openai-compatible',
      baseUrl: `http://127.0.0.1:${mockPort}/v1`,
      apiKey: 'reg-key-ctx-unknown-edit',
      models: ['e2e-ctx-unknown-edit'],
      defaultModel: 'e2e-ctx-unknown-edit',
      groups: [
        {
          name: '未知上下文分组',
          apiKey: 'reg-key-ctx-unknown-edit-group',
          models: ['e2e-ctx-unknown-edit'],
          defaultModel: 'e2e-ctx-unknown-edit',
        },
      ],
    }),
  })
  try {
    const groupId = unknownProfile.groups?.[0]?.id
    assert.ok(groupId, '运行期账号没有建出分组')
    // 账号由 API 直接建在工作站上，客户端的账号列表里还没有它；刷新一次再打开设置。
    await page.reload({ waitUntil: 'domcontentloaded' })
    const dialog = await openSettings(page, '账号与模型', 'desktop')
    const accountRow = dialog.locator('button[aria-expanded]').filter({ hasText: '上下文未知编辑账号' }).first()
    await accountRow.waitFor({ timeout: 10_000 })
    if ((await accountRow.getAttribute('aria-expanded')) !== 'true') await accountRow.click()
    const openedUnknown = await openGroupLimitEditor(page, dialog, groupId, '未知上下文分组')
    const unknownInput = openedUnknown.editor
      .locator('input[aria-label="e2e-ctx-unknown-edit 的上下文长度"]')
      .first()
    await unknownInput.waitFor({ state: 'visible', timeout: 5_000 })
    assert.equal(
      await unknownInput.getAttribute('placeholder'),
      '未知',
      '官方也没有时占位没有显示「未知」',
    )
    await openedUnknown.editor.getByRole('button', { name: '取消', exact: true }).click()
    await openedUnknown.editor.waitFor({ state: 'hidden', timeout: 5_000 })
    await closeSettings(page)
  } finally {
    await api(wsBase, token, `/api/workstation/profiles/${unknownProfile.id}`, { method: 'DELETE' }).catch(
      () => undefined,
    )
  }
})

// ---------- MODEL-23：上下文长度未知 ----------

desktop('[MODEL-23] 用上下文长度未知的模型发消息：错误行包含模型名、上游没有收到请求，菜单与会话信息显示「未知」', async (page) => {
  // 待实现者提供：模型菜单当前行与会话信息（右栏上下文卡）里上下文长度未知时显示「未知」。
  // 输出上限显式给出，本轮只因上下文长度未知而失败。
  const unknownProfile = await api(wsBase, token, '/api/workstation/profiles', {
    method: 'POST',
    body: JSON.stringify({
      name: '上下文未知发送账号',
      kind: 'openai-compatible',
      baseUrl: `http://127.0.0.1:${mockPort}/v1`,
      apiKey: 'reg-key-ctx-unknown-send',
      models: ['e2e-ctx-unknown-send'],
      defaultModel: 'e2e-ctx-unknown-send',
      modelCapabilities: { 'e2e-ctx-unknown-send': { maxOutputTokens: 64000 } },
    }),
  })
  try {
    // 账号由 API 直接建在工作站上，客户端启动时的账号列表里没有它；刷新一次让模型菜单看到这个账号。
    await page.reload({ waitUntil: 'domcontentloaded' })
    const created = await api(base, token, '/api/sessions', {
      method: 'POST',
      body: JSON.stringify({
        cwd: repo,
        profileId: unknownProfile.id,
        model: 'e2e-ctx-unknown-send',
        title: '上下文未知发送',
      }),
    })
    await gotoSession(page, created.id)
    await waitModelReady(page)
    const seenBefore = provider.seenUserTexts.length
    const box = page.locator('[aria-label="消息输入框"]').first()
    await box.fill('[#unknown-context] 请回答')
    await box.press('Enter')
    const capsule = page.locator('[role="status"]').filter({ has: page.locator('[data-tip="回合出错"]') }).first()
    await capsule.waitFor({ state: 'visible', timeout: 30_000 })
    await waitUntil(
      '错误行写明模型名',
      async () => (await capsule.innerText().catch(() => '')).includes('e2e-ctx-unknown-send'),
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
  } finally {
    await api(wsBase, token, `/api/workstation/profiles/${unknownProfile.id}`, { method: 'DELETE' }).catch(
      () => undefined,
    )
  }
})

// ---------- MODEL-25：同一个值 ----------

desktop('[MODEL-25] 模型菜单、会话信息、上下文占用的分母显示同一个上下文长度', async (page) => {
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
  assert.ok(info.contextWindow, '能力接口没有给出上下文长度')
  assert.equal(breakdown.contextWindow, info.contextWindow, '占用分母与能力接口的值不同')

  await waitUntil(
    '上下文卡显示同一个值',
    async () => showsTokens(await (await readContextCard(page)).innerText(), info.contextWindow),
    15_000,
  )
  await waitUntil(
    '模型菜单显示同一个值',
    async () => showsTokens(await readSelectedModelRow(page), info.contextWindow),
    15_000,
  )
  const menuText = await readSelectedModelRow(page)
  const cardText = await (await readContextCard(page)).innerText()
  assert.ok(showsTokens(menuText, info.contextWindow), `模型菜单的上下文长度与接口不同：${menuText}`)
  assert.ok(showsTokens(cardText, info.contextWindow), `会话信息的上下文长度与接口不同：${cardText}`)
})

// ---------- MODEL-26：只用 200K ----------

desktop('[MODEL-26] 超过 200K 的模型可以选择只用 200K，选了之后占用分母变 200K；不超过的没有这个选择', async (page) => {
  // 待实现者提供：模型菜单「上下文」子菜单的两个选择命名为「跟随模型」与「只用 200K」。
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
  assert.equal(
    await submenu.getByRole('menuitemradio', { name: /跟随模型/ }).count(),
    1,
    '上下文选择缺少「跟随模型」',
  )
  assert.equal(
    await submenu.getByRole('menuitemradio', { name: /只用 200K/ }).count(),
    1,
    `上下文选择缺少「只用 200K」：${await submenu.innerText()}`,
  )
  assert.equal(await submenu.getByRole('menuitemradio', { name: '1M' }).count(), 0, '不应再有 1M 的选择')
  await submenu.getByRole('menuitemradio', { name: /只用 200K/ }).click()
  await menu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {})

  const stored = await api(base, token, '/api/sessions/ctx-long')
  assert.equal(stored.longContext, false, '选只用 200K 没有写入会话')
  const breakdown = await api(base, token, '/api/sessions/ctx-long/context')
  assert.equal(breakdown.contextWindow, 200_000, '选了只用 200K 后占用分母不是 200K')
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

desktop('[MODEL-27] 模型菜单显示官方模型表里的思考档位：只显示官方收录的档位，没有的不显示', async (page) => {
  // 官方模型表里给两个型号写入档位：一个有（anthropic 协议的 low/high/max，默认 max），
  // 一个没有。模型菜单只对前者显示「思考强度」，且只列出官方收录的档位。
  const table = await api(base, token, '/api/model-prices')
  const targetVendor =
    table.vendors.find((item) => /anthropic/i.test(`${item.id} ${item.label}`)) ?? table.vendors[0]
  const created = []
  try {
    await api(base, token, `/api/model-prices/vendors/${encodeURIComponent(targetVendor.id)}/apply`, {
      method: 'POST',
      body: JSON.stringify({
        models: [
          ...targetVendor.models,
          {
            model: 'e2e-effort-official-model',
            input: 1,
            output: 2,
            maxOutputTokens: 64000,
            contextWindow: 200000,
            efforts: { anthropic: { levels: ['low', 'high', 'max'], defaultEffort: 'max' } },
          },
          { model: 'e2e-effort-plain-model', input: 1, output: 2, maxOutputTokens: 64000, contextWindow: 200000 },
        ],
      }),
    })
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

    // 官方模型表里有档位：只显示 low / high / max 三档。
    const officialMenu = await openModelMenu('e2e-effort-official-model', '官方档位账号')
    const trigger = officialMenu.getByRole('menuitem', { name: /思考强度/ }).first()
    await trigger.waitFor({ timeout: 10_000 })
    // 能力接口返回前先用离线兜底档位，等官方默认档出现再断言。
    await waitUntil(
      '模型菜单读到官方默认档',
      async () => (await trigger.innerText().catch(() => '')).includes('默认（最高）'),
      10_000,
    )
    await trigger.hover()
    const submenu = page.locator('[role="menu"][aria-label="思考强度"]').first()
    await submenu.waitFor({ state: 'visible', timeout: 5_000 })
    await waitUntil(
      '官方收录的档位生效',
      async () => (await submenu.getByRole('menuitemradio', { name: '中', exact: true }).count()) === 0,
      10_000,
    )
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
    assert.match(await trigger.innerText(), /默认（最高）/, '模型菜单没有显示官方默认档')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    // 官方模型表里没有档位的型号：不显示思考强度。
    const plainMenu = await openModelMenu('e2e-effort-plain-model', '无档位账号')
    await waitUntil(
      '没有官方档位的型号不显示思考强度',
      async () => (await plainMenu.getByRole('menuitem', { name: /思考强度/ }).count()) === 0,
      20_000,
    )
    await page.keyboard.press('Escape')
  } finally {
    await api(base, token, `/api/model-prices/vendors/${encodeURIComponent(targetVendor.id)}/apply`, {
      method: 'POST',
      body: JSON.stringify({ models: targetVendor.models }),
    }).catch(() => undefined)
    for (const id of created) {
      await api(wsBase, token, `/api/workstation/profiles/${id}`, { method: 'DELETE' }).catch(() => undefined)
    }
  }
})

desktop('[MODEL-30] 模型价格页列出每个模型的思考档位：两种协议分别列出档位与默认档，没有收录的显示「—」', async (page) => {
  const table = await api(base, token, '/api/model-prices')
  const targetVendor =
    table.vendors.find((item) => /anthropic/i.test(`${item.id} ${item.label}`)) ?? table.vendors[0]
  try {
    await api(base, token, `/api/model-prices/vendors/${encodeURIComponent(targetVendor.id)}/apply`, {
      method: 'POST',
      body: JSON.stringify({
        models: [
          ...targetVendor.models,
          {
            model: 'e2e-efforts-model',
            input: 9,
            output: 9,
            efforts: {
              anthropic: { levels: ['low', 'medium', 'high'], defaultEffort: 'medium' },
              openai: { levels: ['minimal', 'low', 'high'], defaultEffort: 'high' },
            },
          },
          { model: 'e2e-no-efforts-model', input: 8, output: 8 },
        ],
      }),
    })
    const dialog = await openModelPrices(page)
    const content = dialog.locator('[data-settings-page-content]').first()
    await content.waitFor({ state: 'visible', timeout: 10_000 })
    await waitUntil(
      '「模型价格」页加载出测试模型',
      async () => (await content.innerText()).includes('e2e-efforts-model'),
      20_000,
    )
    const pageText = await content.innerText()
    assert.ok(pageText.includes('思考档位'), `「模型价格」没有「思考档位」列：${pageText.slice(0, 400)}`)

    const rowOf = async (model) => {
      const row = content.locator('tr').filter({ hasText: model }).first()
      await row.waitFor({ timeout: 10_000 })
      return row
    }
    const effortsRow = await rowOf('e2e-efforts-model')
    const effortsText = await effortsRow.innerText()
    for (const level of ['minimal', 'low', 'medium', 'high']) {
      assert.ok(effortsText.includes(level), `「思考档位」列没有列出档位 ${level}：${effortsText}`)
    }
    assert.match(effortsText, /Anthropic|output_config/i, `没有分别列出 anthropic 协议：${effortsText}`)
    assert.match(effortsText, /OpenAI|reasoning_effort/i, `没有分别列出 openai 协议：${effortsText}`)
    const effortDefaults = await effortsRow.locator('[data-effort-default="true"]').allInnerTexts()
    assert.deepStrictEqual(effortDefaults, ['medium', 'high'], `没有标出两种协议各自的默认档：${effortsText}`)

    const noneText = await (await rowOf('e2e-no-efforts-model')).innerText()
    assert.match(noneText, /—/, `没有收录档位的模型没有显示「—」：${noneText}`)
    await closeSettings(page)
  } finally {
    await api(base, token, `/api/model-prices/vendors/${encodeURIComponent(targetVendor.id)}/apply`, {
      method: 'POST',
      body: JSON.stringify({ models: targetVendor.models }),
    }).catch(() => undefined)
  }
})

desktop('[MODEL-26] 有分段价的模型在「只用 200K」旁显示阈值', async (page) => {
  const table = await api(base, token, '/api/model-prices')
  const targetVendor =
    table.vendors.find((item) => /anthropic/i.test(`${item.id} ${item.label}`)) ?? table.vendors[0]
  try {
    await api(base, token, `/api/model-prices/vendors/${encodeURIComponent(targetVendor.id)}/apply`, {
      method: 'POST',
      body: JSON.stringify({
        models: [
          ...targetVendor.models,
          {
            model: 'e2e-ctx-threshold-model',
            input: 1,
            output: 2,
            maxOutputTokens: 64000,
            contextWindow: 1000000,
            longPrompt: { threshold: 150000, rates: { input: 2, output: 8 } },
          },
        ],
      }),
    })
    const info = await api(
      base,
      token,
      '/api/models/capabilities?profileId=p-limit&groupId=g-context-threshold&model=e2e-ctx-threshold-model',
    )
    assert.equal(info.longContext?.threshold, 150000, '能力接口没有给出分段价阈值')

    await openSession(page, 'ctx-threshold')
    await waitModelReady(page)
    await page.locator('button[aria-label^="选择模型"]').first().click()
    const menu = page.locator('[role="menu"][aria-label="选择模型"]').first()
    await menu.waitFor()
    // 分组名「上下文分段价」也含「上下文」，只认底部的上下文子菜单触发器。
    const trigger = menu.getByRole('menuitem', { name: /^上下文 (完整|200K)/ }).first()
    await trigger.waitFor({ timeout: 10_000 })
    await trigger.hover()
    const submenu = page.locator('[role="menu"][aria-label="上下文"]').first()
    await submenu.waitFor({ state: 'visible', timeout: 5_000 })
    const text = await submenu.innerText()
    assert.ok(
      showsTokens(text, 150000),
      `上下文选择旁没有显示分段价阈值：${text}`,
    )
    await page.keyboard.press('Escape')
  } finally {
    await api(base, token, `/api/model-prices/vendors/${encodeURIComponent(targetVendor.id)}/apply`, {
      method: 'POST',
      body: JSON.stringify({ models: targetVendor.models }),
    }).catch(() => undefined)
  }
})

desktop('[MODEL-37] 模型价格页：官方缺的最大输出与上下文长度显示 LiteLLM 的值，标来源、条目键与取数日期；仅 LiteLLM 的型号另列', async (page) => {
  const table = await api(base, token, '/api/model-prices')
  const targetVendor =
    table.vendors.find((item) => /anthropic/i.test(`${item.id} ${item.label}`)) ?? table.vendors[0]
  try {
    // 官方表里有这一行，但官方没有最大输出与上下文长度；值由 LiteLLM 夹具补上。
    await api(base, token, `/api/model-prices/vendors/${encodeURIComponent(targetVendor.id)}/apply`, {
      method: 'POST',
      body: JSON.stringify({
        models: [...targetVendor.models, { model: 'e2e-litellm-partial-model', input: 8, output: 8 }],
      }),
    })
    const view = await api(
      base,
      token,
      `/api/model-prices/litellm?vendorId=${encodeURIComponent(targetVendor.id)}`,
    )
    assert.ok(
      view.matches?.['e2e-litellm-partial-model'],
      `接口没有给出官方型号的 LiteLLM 条目：${JSON.stringify(view.matches)}`,
    )

    const dialog = await openModelPrices(page)
    const content = dialog.locator('[data-settings-page-content]').first()
    await content.waitFor({ state: 'visible', timeout: 10_000 })
    // 「只在 LiteLLM 里有的型号」折叠列出：先把折叠区块展开（details 或 aria-expanded 按钮）。
    for (const details of await content.locator('details').all()) {
      await details.evaluate((el) => {
        el.open = true
      }).catch(() => undefined)
    }
    for (const button of await content.locator('[aria-expanded="false"]').all()) {
      const label = (await button.innerText().catch(() => '')) || ''
      if (/LiteLLM|只在|其它|其他|更多|型号/i.test(label)) await button.click().catch(() => undefined)
    }

    const row = content.locator('tr').filter({ hasText: 'e2e-litellm-partial-model' }).first()
    await row.waitFor({ timeout: 10_000 })
    const rowText = await row.innerText()
    assert.match(rowText, /LiteLLM/, `LiteLLM 补上的值旁边没有标「LiteLLM」：${rowText}`)
    assert.ok(showsTokens(rowText, 55555), `最大输出没有显示 LiteLLM 的值：${rowText}`)
    assert.ok(showsTokens(rowText, 333000), `上下文长度没有显示 LiteLLM 的值：${rowText}`)

    const text = await content.innerText()
    assert.ok(text.includes('LiteLLM'), `「模型价格」页没有出现「LiteLLM」：${text.slice(0, 400)}`)
    assert.ok(
      text.includes('e2e-litellm-only-model'),
      `只在 LiteLLM 里有的型号没有另列：${text.slice(0, 800)}`,
    )
    // 取数日期与文件地址以接口返回的为准（前面的刷新用例可能刚更新过副本）。
    const fetched = new Date(view.fetchedAt)
    const fetchedText = `${fetched.getFullYear()}-${String(fetched.getMonth() + 1).padStart(2, '0')}-${String(fetched.getDate()).padStart(2, '0')}`
    assert.ok(text.includes(fetchedText), `页面没有写明 LiteLLM 数据的取数日期（${fetchedText}）：${text.slice(0, 400)}`)
    assert.ok(text.includes(view.url), `页面没有写明 LiteLLM 数据文件地址（${view.url}）`)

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
      `${text}\n${hints.join('\n')}`.includes('anthropic/e2e-litellm-partial-model'),
      '看不到 LiteLLM 条目键',
    )
    await closeSettings(page)
  } finally {
    await api(base, token, `/api/model-prices/vendors/${encodeURIComponent(targetVendor.id)}/apply`, {
      method: 'POST',
      body: JSON.stringify({ models: targetVendor.models }),
    }).catch(() => undefined)
  }
})

// ---------- MODEL-35：单价未知不能发送 ----------

desktop('[MODEL-35] 单价未知的模型发送时报错：错误行写明模型名与两种补法，上游没有收到请求', async (page) => {
  const unknownProfile = await api(wsBase, token, '/api/workstation/profiles', {
    method: 'POST',
    body: JSON.stringify({
      name: '单价未知发送账号',
      kind: 'openai-compatible',
      baseUrl: `http://127.0.0.1:${mockPort}/v1`,
      apiKey: 'reg-key-price-unknown-send',
      models: ['e2e-price-unknown-send'],
      defaultModel: 'e2e-price-unknown-send',
      // 输出上限与上下文长度显式给出：本轮只因单价未知而失败。
      modelCapabilities: { 'e2e-price-unknown-send': { maxOutputTokens: 64000, contextWindow: 200000 } },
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
    await waitUntil(
      '错误行写明模型名与两种补法',
      async () => {
        const text = await capsule.innerText().catch(() => '')
        return text.includes('e2e-price-unknown-send') && /单价/.test(text) && /模型价格/.test(text) && /分组/.test(text)
      },
      15_000,
    )
    await waitUntil(
      '回合结束',
      async () => (await api(base, token, `/api/sessions/${created.id}`)).status !== 'running',
      15_000,
    )
    assert.equal(
      provider.seenUserTexts.slice(seenBefore).some((text) => text.includes('[#unknown-price]')),
      false,
      '单价未知时仍向上游发了请求',
    )
  } finally {
    await api(wsBase, token, `/api/workstation/profiles/${unknownProfile.id}`, { method: 'DELETE' }).catch(
      () => undefined,
    )
  }
})

}
