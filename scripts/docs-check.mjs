#!/usr/bin/env node
/**
 * 文档治理检查（快速步骤，接入 scripts/check.mjs）：
 * 1. docs/ 根目录只允许本页与现行文档，其余放进 features/、test-guides/、contracts/；
 * 2. Markdown 里的相对链接/图片必须存在；
 * 3. 行内代码里以 packages/、scripts/、e2e/、docs/、product/ 开头的仓库路径必须存在
 *    （带 *、<、…、{ 的模式串跳过；a.ts:123 去掉行号再查）；contracts/ 写的是目标状态，不查这一条；
 * 4. 行数上限：design ≤150、每份 features ≤80、每份 contracts ≤150、HANDOFF ≤60、AGENTS ≤50；
 * 5. contracts/ 放进行中步骤的接口与行为契约：每份必须被 product/ROLLOUT.md 或 docs/HANDOFF.md 引用，
 *    步骤合入后删除。
 *
 * 用法：node scripts/docs-check.mjs
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(new URL('..', import.meta.url).pathname)
const DOCS = path.join(ROOT, 'docs')

// docs/ 根目录允许的现行文件；新文件必须归入 features/、test-guides/、contracts/。
const ROOT_ALLOW = new Set([
  'README.md',
  'HANDOFF.md',
  'design.md',
  'architecture.md',
  'workstation.md',
])
const ROOT_ALLOW_DIRS = new Set(['features', 'test-guides', 'contracts'])
const CONTRACTS = path.join(DOCS, 'contracts')

// 行内代码里的仓库路径：按前缀识别，模式串与带行号的写法各有处理。
const PATH_PREFIX = /^(packages|scripts|e2e|docs|product)\//
const PATH_PATTERN = /[*<…{}]/

const errors = []
const warnings = []

function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else if (name.endsWith('.md')) out.push(full)
  }
  return out
}

// 1. 根目录白名单
for (const name of readdirSync(DOCS)) {
  const full = path.join(DOCS, name)
  if (statSync(full).isDirectory()) {
    if (!ROOT_ALLOW_DIRS.has(name)) errors.push(`docs/${name}/：根目录只允许 features/、test-guides/、contracts/ 三个子目录`)
  } else if (!ROOT_ALLOW.has(name)) {
    errors.push(`docs/${name}：现行文档请放进 features/，代测步骤放进 test-guides/，进行中步骤的契约放进 contracts/`)
  }
}

// 2. 相对链接
const files = [...walk(DOCS), path.join(ROOT, 'README.md'), path.join(ROOT, 'AGENTS.md')]
const LINK = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g
for (const file of files) {
  if (!existsSync(file)) continue
  const raw = readFileSync(file, 'utf8')
  // 去掉围栏代码块与行内代码，避免把示例链接当成真链接
  const text = raw.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '')
  for (const match of text.matchAll(LINK)) {
    const href = match[1]
    if (!href || /^(https?:|mailto:|tel:|data:|#|\/)/i.test(href)) continue
    if (/[{}*$<>]/.test(href)) continue
    const target = href.split('#')[0].split('?')[0]
    if (!target) continue
    let decoded = target
    try {
      decoded = decodeURIComponent(target)
    } catch {
      // 保留原样
    }
    const resolved = path.resolve(path.dirname(file), decoded)
    if (!existsSync(resolved)) {
      errors.push(`${path.relative(ROOT, file)}：链接目标不存在 → ${href}`)
    }
  }
}

// 3. 行内代码里的仓库路径必须存在（契约写的是目标状态，路径可以尚不存在）
for (const file of walk(DOCS)) {
  if (file.startsWith(`${CONTRACTS}${path.sep}`)) continue
  const rel = path.relative(ROOT, file)
  const body = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '')
  body.split('\n').forEach((line, index) => {
    for (const match of line.matchAll(/`([^`\n]+)`/g)) {
      let target = match[1].trim()
      if (!PATH_PREFIX.test(target) || PATH_PATTERN.test(target)) continue
      target = target.replace(/:\d+(?:-\d+)?$/, '').replace(/\/$/, '')
      if (existsSync(path.join(ROOT, target))) continue
      errors.push(`${rel}:${index + 1}：路径不存在 → ${match[1]}`)
    }
  })
}

// 4. 现行文档行数上限：防止按反馈批次无限堆积；新事实写原则/检查，不写流水。
const MAX_LINES = {
  'docs/design.md': 150,
  'docs/HANDOFF.md': 60,
  'AGENTS.md': 50,
}
const FEATURE_MAX_LINES = 80
const CONTRACT_MAX_LINES = 150
const lineCount = (file) => readFileSync(file, 'utf8').split('\n').length
for (const [rel, max] of Object.entries(MAX_LINES)) {
  const full = path.join(ROOT, rel)
  if (!existsSync(full)) continue
  const count = lineCount(full)
  if (count > max) errors.push(`${rel}：${count} 行，超过上限 ${max} 行（写原则/检查，不写流水）`)
}
for (const file of walk(path.join(DOCS, 'features'))) {
  const count = lineCount(file)
  if (count > FEATURE_MAX_LINES) {
    errors.push(`${path.relative(ROOT, file)}：${count} 行，超过上限 ${FEATURE_MAX_LINES} 行`)
  }
}

// 5. 契约：行数上限；必须被进度表或交接页引用（步骤合入后删除契约）
if (existsSync(CONTRACTS)) {
  const referrers = ['product/ROLLOUT.md', 'docs/HANDOFF.md']
    .map((rel) => path.join(ROOT, rel))
    .filter((file) => existsSync(file))
    .map((file) => readFileSync(file, 'utf8'))
  for (const file of walk(CONTRACTS)) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/')
    const count = lineCount(file)
    if (count > CONTRACT_MAX_LINES) errors.push(`${rel}：${count} 行，超过上限 ${CONTRACT_MAX_LINES} 行`)
    if (!referrers.some((text) => text.includes(rel))) {
      errors.push(`${rel}：没有被 product/ROLLOUT.md 或 docs/HANDOFF.md 引用（对应的步骤合入后删除契约）`)
    }
  }
}

for (const warning of warnings) console.log(`警告 ${warning}`)
for (const error of errors) console.log(`错误 ${error}`)
if (errors.length) {
  console.log(`\ndocs-check: ${errors.length} 个错误，${warnings.length} 个警告`)
  process.exit(1)
}
console.log(`\ndocs-check: 通过（${warnings.length} 个警告）`)
