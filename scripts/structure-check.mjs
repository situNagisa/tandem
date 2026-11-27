#!/usr/bin/env node
/**
 * 结构检查（快速步骤，接在 scripts/check.mjs 的 product 之后）：守住四类问题——一个概念多处实现、
 * 查不到就悄悄用默认值、文件越写越大、文档里记错题。登记在 scripts/governed.json：
 * 只对名单里的目录按错误处理，名单随治理推进逐步加长。
 *
 * R1 措辞：docs 列出的 .md（docsExclude 除外）与已治理目录里的注释只写现状。
 * R2 兜底写法：已治理目录的源码不用列表第一个元素兜底、不用非空字面量兜底（同一行或上一行注释里
 *    有产品规格编号的除外）、catch 后不直接返回字面量。
 * R3 体积：已治理目录的文件 ≤400 行、函数 ≤100 行。
 * R4 边界：已治理目录外部只能经入口文件引用它；目录内只能引用目录内、Node 内置模块与 imports 登记的包。
 * R5 概念唯一：concepts 登记的识别特征只出现在 home 里（enforced: true 报错，false 警告）。
 *
 * 用法：node scripts/structure-check.mjs [--root <dir>]
 */
import path from 'node:path'
import { readProduct } from './lib/product.mjs'
import { checkBoundary } from './lib/structure/boundary.mjs'
import { checkConcepts } from './lib/structure/concept.mjs'
import { loadRegistry } from './lib/structure/config.mjs'
import { checkFallback } from './lib/structure/fallback.mjs'
import { governedSources, packageSources, readText } from './lib/structure/facts.mjs'
import { checkSize } from './lib/structure/size.mjs'
import { checkWording } from './lib/structure/wording.mjs'

const ROOT = path.resolve(new URL('..', import.meta.url).pathname)
const argv = process.argv.slice(2)
const argValue = (name) => {
  const index = argv.indexOf(name)
  return index >= 0 ? argv[index + 1] : undefined
}
const root = path.resolve(argValue('--root') ?? ROOT)

const errors = []
const warnings = []
const notes = []
const problems = []
const registry = loadRegistry(root, problems)
for (const problem of problems) errors.push(problem)

const product = readProduct(root)
const sourcesCache = new Map()
const ctx = {
  root,
  registry,
  error: (message) => errors.push(message),
  warn: (message) => warnings.push(message),
  note: (message) => notes.push(message),
  ids: new Set(product.ids.keys()),
  domains: new Set(product.domains.map((domain) => domain.id)),
  sourcesOf: (dirPath) => {
    if (!sourcesCache.has(dirPath)) sourcesCache.set(dirPath, governedSources(root, dirPath))
    return sourcesCache.get(dirPath)
  },
  packageSources: () => packageSources(root),
}

checkWording(ctx)
checkFallback(ctx)
checkSize(ctx)
checkBoundary(ctx)
checkConcepts(ctx)

const governedLines = registry.governed.reduce(
  (sum, dir) => sum + ctx.sourcesOf(dir.path).reduce((count, rel) => count + readText(path.join(root, rel)).split('\n').length, 0),
  0,
)
const totalLines = packageSources(root, { tests: true }).reduce(
  (sum, rel) => sum + readText(path.join(root, rel)).split('\n').length,
  0,
)
const percent = totalLines === 0 ? 0 : Math.round((governedLines / totalLines) * 100)

for (const note of notes) console.log(`提示 ${note}`)
for (const warning of warnings) console.log(`警告 ${warning}`)
for (const error of errors) console.log(`错误 ${error}`)
if (errors.length > 0) {
  console.log(`\nstructure-check: ${errors.length} 个错误，${warnings.length} 个警告`)
  process.exitCode = 1
} else {
  console.log(`\nstructure-check: 通过（${warnings.length} 个警告）`)
}
console.log(`已治理 ${registry.governed.length} 个目录，${governedLines} 行 / 全部源码 ${totalLines} 行（${percent}%）`)
