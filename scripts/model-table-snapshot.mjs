#!/usr/bin/env node
/**
 * 生成内置快照。
 *
 * 官方模型表 packages/server/src/model/seed.generated.ts：用刷新所用的同一套代码
 * （model/refresh.ts 的 fetchVendorModels）逐条抓取厂商官方页面、解析、按模型名合并；抓取成功的
 * 厂商，快照里的模型就是各条规则合并后的结果。抓取或解析失败的厂商保留快照里的数据与日期，
 * 脚本以非零退出并列出原因；不手填任何数字。
 *
 * LiteLLM 汇总数据 packages/server/src/model/litellm.generated.ts（--litellm）：抓取同一份地址，
 * 用 model/litellm-parse.ts 的 parseLitellm 过滤，写出 LITELLM_SNAPSHOT。
 *
 * 用法：
 *   node scripts/model-table-snapshot.mjs                # 全部厂商
 *   node scripts/model-table-snapshot.mjs --vendor glm   # 只刷新一个厂商
 *   node scripts/model-table-snapshot.mjs --litellm      # 只抓 LiteLLM 汇总数据
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const ROOT = path.resolve(new URL('..', import.meta.url).pathname)
const SELF = new URL(import.meta.url).pathname

// 服务端的解析代码是 TypeScript：没有 tsx 时自己用 tsx 重新执行一遍。
if (!process.env.TANDEM_SNAPSHOT_TSX) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', SELF, ...process.argv.slice(2)], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, TANDEM_SNAPSHOT_TSX: '1' },
  })
  process.exit(result.status ?? 1)
}

// 抓取走工作站同一套代理设置（环境变量 HTTP_PROXY / HTTPS_PROXY / NO_PROXY）。
const { configureProxy } = await import(path.join(ROOT, 'packages/server/src/net/proxy.ts'))
configureProxy()

const { writeFileSync } = await import('node:fs')

const argv = process.argv.slice(2)

// 只抓 LiteLLM：先于 model/index.ts 载入解析模块，首次生成快照时不会因缺少 litellm.generated.ts 失败。
if (argv.includes('--litellm')) {
  const { LITELLM_URL, parseLitellm } = await import(
    path.join(ROOT, 'packages/server/src/model/litellm-parse.ts')
  )
  let res
  try {
    res = await fetch(LITELLM_URL, {
      headers: { 'user-agent': 'tandem-price-refresh/1.0 (+https://localhost)', accept: 'application/json' },
      signal: AbortSignal.timeout(60_000),
    })
  } catch (err) {
    console.error(`抓取 ${LITELLM_URL} 失败：${err.message}`)
    process.exit(1)
  }
  if (!res.ok) {
    console.error(`抓取 ${LITELLM_URL} 失败：HTTP ${res.status}`)
    process.exit(1)
  }
  let raw
  try {
    raw = await res.json()
  } catch (err) {
    console.error(`解析 ${LITELLM_URL} 失败：不是合法 JSON（${err.message}）`)
    process.exit(1)
  }
  const entries = parseLitellm(raw)
  if (!entries.length) {
    console.error('LiteLLM 解析结果为空，未写入快照')
    process.exit(1)
  }
  const table = { url: LITELLM_URL, fetchedAt: new Date().toISOString(), entries }
  const file = path.join(ROOT, 'packages/server/src/model/litellm.generated.ts')
  const body = [
    '// LiteLLM 汇总数据的内置快照：由 scripts/model-table-snapshot.mjs --litellm 抓取并解析生成。',
    '// 只用自有渠道的对话模型条目；字段含义见 model/litellm-parse.ts（MODEL-33）。',
    "import type { LitellmTable } from '@tandem/protocol';",
    '',
    '/** 安装包自带的一份：工作站没有本地副本时用它（MODEL-36）。 */',
    `export const LITELLM_SNAPSHOT: LitellmTable = ${JSON.stringify(table, null, 2)};`,
    '',
  ].join('\n')
  writeFileSync(file, body, 'utf8')
  console.log(`LiteLLM：${entries.length} 条（${LITELLM_URL}，${table.fetchedAt}）`)
  console.log(`已写入 ${path.relative(ROOT, file)}（${Buffer.byteLength(body)} 字节）`)
  process.exit(0)
}

const { fetchVendorModels, defaultVendors } = await import(
  path.join(ROOT, 'packages/server/src/model/index.ts')
)

const onlyIndex = argv.indexOf('--vendor')
const only = onlyIndex >= 0 ? argv[onlyIndex + 1] : undefined
if (onlyIndex >= 0 && !only) {
  console.error('用法：node scripts/model-table-snapshot.mjs [--vendor <id>] [--litellm]')
  process.exit(2)
}

const today = () => {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

const vendors = defaultVendors()
const failures = []
let changed = 0
for (const vendor of vendors) {
  if (only && vendor.id !== only) continue
  if (!vendor.rules.length) {
    failures.push(`${vendor.id}（${vendor.label}）：没有配置解析规则，保留现有快照`)
    continue
  }
  try {
    const result = await fetchVendorModels(vendor)
    vendor.models = result.models
    vendor.updatedAt = today()
    changed++
    console.log(`${vendor.id}: ${result.models.length} 个型号来自官方页面`)
    for (const row of result.skipped) {
      console.log(`  跳过（第 ${row.rule} 条规则）：${row.text} —— ${row.reason}`)
    }
  } catch (err) {
    failures.push(`${vendor.id}（${vendor.label}）：${err.message}；保留现有快照`)
  }
}

if (changed === 0 && failures.length === 0) {
  console.error('没有可刷新的厂商（检查 --vendor 的值）')
  process.exit(2)
}

const file = path.join(ROOT, 'packages/server/src/model/seed.generated.ts')
const body = [
  '// 内置厂商数据：官方模型表的内置快照，由 scripts/model-table-snapshot.mjs 抓取官方页面生成。',
  '// 每个厂商记录来源、解析规则与抓取日期（updatedAt）；页面没有给出最大输出的型号没有 maxOutputTokens。',
  "import type { ModelPriceVendor } from '@tandem/protocol';",
  '',
  '/** 首次启动写入价格表的内容：来源与抓取日期见各厂商的 source / updatedAt。 */',
  `export const DEFAULT_VENDORS: ModelPriceVendor[] = ${JSON.stringify(vendors, null, 2)};`,
  '',
].join('\n')
writeFileSync(file, body, 'utf8')
console.log(`已写入 ${path.relative(ROOT, file)}（${changed} 个厂商刷新成功）`)

if (failures.length) {
  console.error('\n以下厂商刷新失败（快照保留原数据）：')
  for (const failure of failures) console.error(`- ${failure}`)
  process.exit(1)
}
