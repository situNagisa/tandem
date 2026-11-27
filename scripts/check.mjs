#!/usr/bin/env node
/**
 * 提交前检查：文档治理 → 产品定义 → 结构 → 构建（含远端执行器）→ 调试产物 → UI 原语审计 → 用户决定 → 单元测试
 * → 端到端冒烟 → 回归走查 → 发布风味构建与扫描。
 *
 * 用法：
 *   node scripts/check.mjs                    全量
 *   node scripts/check.mjs --skip-smoke       跳过端到端冒烟（子代理最低要求）
 *   node scripts/check.mjs --skip-regression  跳过回归走查
 *   node scripts/check.mjs --skip-release     跳过发布风味构建与扫描
 *   node scripts/check.mjs --skip-build       已有构建产物：跳过 build 与 release 构建
 *   node scripts/check.mjs --skip-docs        跳过文档治理检查
 *   node scripts/check.mjs --skip-product     跳过产品定义落地检查
 *   node scripts/check.mjs --keep-going       某一步失败后仍继续后续步骤
 *   node scripts/check.mjs --changed          回归只跑与改动相关的功能文件（未命中映射则全量）
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const ROOT = path.resolve(new URL('..', import.meta.url).pathname)
const WITH_TMP = path.join(ROOT, 'scripts/with-tmp.mjs')
const args = new Set(process.argv.slice(2))
const skipSmoke = args.has('--skip-smoke')
const skipRegression = args.has('--skip-regression')
const skipRelease = args.has('--skip-release')
const skipBuild = args.has('--skip-build')
const skipDocs = args.has('--skip-docs')
const skipProduct = args.has('--skip-product')
const keepGoing = args.has('--keep-going')
const changed = args.has('--changed')

const steps = [
  {
    name: 'docs',
    command: process.execPath,
    args: ['scripts/docs-check.mjs'],
    skip: skipDocs,
  },
  {
    name: 'case',
    command: process.execPath,
    args: ['scripts/case-check.mjs'],
  },
  {
    name: 'product',
    command: process.execPath,
    args: ['scripts/product-check.mjs'],
    skip: skipProduct,
  },
  {
    name: 'structure',
    command: process.execPath,
    args: ['scripts/structure-check.mjs'],
  },
  {
    name: 'build',
    command: 'npm',
    args: ['run', 'build'],
    skip: skipBuild,
  },
  {
    name: 'build-executor',
    command: process.execPath,
    args: ['scripts/build-executor.mjs', '--if-stale'],
  },
  {
    name: 'debug-artifacts',
    command: process.execPath,
    args: ['scripts/check-debug.mjs'],
  },
  {
    name: 'ui-audit',
    command: process.execPath,
    args: ['scripts/ui-audit.mjs'],
  },
  {
    name: 'decisions',
    command: process.execPath,
    args: ['scripts/decisions-check.mjs'],
  },
  {
    name: 'test',
    command: 'npm',
    args: ['test'],
  },
  {
    name: 'smoke',
    command: 'npm',
    args: ['run', 'smoke'],
    skip: skipSmoke,
  },
  {
    name: 'regression',
    command: 'npm',
    args: changed ? ['run', 'regression', '--', '--changed'] : ['run', 'regression'],
    skip: skipRegression,
  },
  {
    name: 'release',
    command: process.execPath,
    args: ['scripts/check-release.mjs'],
    // --skip-build 已声明复用现有产物，而 release 步骤必然会重新构建（release + debug）。
    skip: skipRelease || skipBuild,
  },
]

const results = []
let failed = false
for (const step of steps) {
  if (failed && !keepGoing) {
    results.push({ name: step.name, status: 'skipped', ms: 0 })
    continue
  }
  if (step.skip) {
    results.push({ name: step.name, status: 'skipped', ms: 0 })
    continue
  }
  console.log(`\n=== check: ${step.name} ===`)
  const started = Date.now()
  // 单测 / 冒烟 / 回归 / 发布检查统一套临时目录包装，跑完删掉本次运行建的东西。
  const tmpWrapped = ['test', 'smoke', 'regression', 'release'].includes(step.name)
  const child = spawnSync(
    tmpWrapped ? process.execPath : step.command,
    tmpWrapped ? [WITH_TMP, step.command, ...step.args] : step.args,
    {
      cwd: ROOT,
      stdio: 'inherit',
      env: process.env,
      shell: process.platform === 'win32',
    },
  )
  const ms = Date.now() - started
  const ok = child.status === 0
  results.push({ name: step.name, status: ok ? 'pass' : 'fail', ms })
  if (!ok) failed = true
}

console.log('\n=== check 汇总 ===')
for (const result of results) {
  const mark = result.status === 'pass' ? '✓' : result.status === 'fail' ? '✗' : '–'
  const label =
    result.status === 'pass' ? '通过' : result.status === 'fail' ? '失败' : '跳过'
  console.log(`${mark} ${result.name.padEnd(10)} ${label}${result.ms ? `  ${(result.ms / 1000).toFixed(1)}s` : ''}`)
}
if (failed) {
  console.log('\ncheck: 未通过')
  process.exitCode = 1
} else {
  console.log('\ncheck: 全部通过')
}
