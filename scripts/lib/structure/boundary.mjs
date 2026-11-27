/**
 * R4 边界：已治理目录只能经入口文件被目录外的非测试源码引用（入）；
 * 目录里的文件只能引用目录内、Node 内置模块与 imports 里登记的包名或仓库路径前缀（出）。
 */
import { builtinModules } from 'node:module'
import path from 'node:path'
import { astOf, governedSources, importsOf, outsideSources, packageDirs, readText } from './facts.mjs'

const inside = (rel, dirPath) => rel === dirPath || rel.startsWith(`${dirPath}/`)
const segmentPrefix = (rel, prefix) => rel === prefix || rel.startsWith(`${prefix}/`)

/** workspace 包名 → 仓库目录（packages/<目录>）。 */
function workspacePackages(root) {
  const out = []
  for (const dir of packageDirs(root)) {
    const text = readText(path.join(root, dir, 'package.json'))
    if (!text.trim()) continue
    try {
      const pkg = JSON.parse(text)
      if (typeof pkg.name === 'string' && pkg.name) out.push({ name: pkg.name, dir })
    } catch {}
  }
  return out.sort((a, b) => b.name.length - a.name.length)
}

/** 相对模块名解析出的候选仓库路径：`.js`/`.jsx` 后缀对应 `.ts/.tsx` 源文件，目录补 index。 */
function relativeCandidates(fromRel, specifier) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), specifier))
  const stripped = base.replace(/\.(?:js|jsx)$/, '')
  return [...new Set(['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map((suffix) => stripped + suffix))]
}

/** 包名解析出的候选仓库路径：@tandem/x → packages/x/src/index.ts，包内子路径按相对路径展开。 */
function bareCandidates(specifier, packages) {
  const pkg = packages.find((item) => specifier === item.name || specifier.startsWith(`${item.name}/`))
  if (!pkg) return []
  const sub = specifier.slice(pkg.name.length + 1)
  if (!sub) return [`${pkg.dir}/src/index.ts`, `${pkg.dir}/src/index.tsx`]
  return relativeCandidates(`${pkg.dir}/src/entry.ts`, `./${sub}`)
}

function checkInbound(ctx, dir, outside, packages) {
  const expected = dir.entries.map((entry) => `${dir.path}/${entry}`)
  for (const rel of outside) {
    if (inside(rel, dir.path)) continue
    for (const imported of importsOf(astOf(ctx.root, rel))) {
      const candidates = imported.specifier.startsWith('.')
        ? relativeCandidates(rel, imported.specifier)
        : bareCandidates(imported.specifier, packages)
      if (!candidates.some((candidate) => inside(candidate, dir.path))) continue
      if (candidates.some((candidate) => expected.includes(candidate))) continue
      ctx.error(
        `${rel}:${imported.line}：${dir.path} 是已治理目录，外部只能引用入口 ${dir.entries.join('、')}（这里引用的是 ${imported.specifier}）`,
      )
    }
  }
}

/** imports 里以仓库目录开头的是路径前缀，其余是包名。 */
const isPathEntry = (entry) => /^(?:packages|scripts|e2e|docs|product)\//.test(entry)

function allowedOutbound(imported, rel, dir, packages) {
  const specifier = imported.specifier
  if (specifier.startsWith('node:') || builtinModules.includes(specifier)) return true
  if (specifier.startsWith('.')) {
    const candidates = relativeCandidates(rel, specifier)
    if (candidates.every((candidate) => inside(candidate, dir.path))) return true
    return dir.imports
      .filter(isPathEntry)
      .some((entry) => candidates.some((candidate) => segmentPrefix(candidate, entry)))
  }
  for (const entry of dir.imports) {
    if (!isPathEntry(entry) && segmentPrefix(specifier, entry)) return true
  }
  const candidates = bareCandidates(specifier, packages)
  return dir.imports
    .filter(isPathEntry)
    .some((entry) => candidates.some((candidate) => segmentPrefix(candidate, entry)))
}

function checkOutbound(ctx, dir, packages) {
  for (const rel of governedSources(ctx.root, dir.path)) {
    for (const imported of importsOf(astOf(ctx.root, rel))) {
      if (allowedOutbound(imported, rel, dir, packages)) continue
      const escaping = imported.specifier.startsWith('.') ? '越过已治理目录边界' : '未在 imports 登记'
      ctx.error(
        `${rel}:${imported.line}：${dir.path} 只能引用目录内、Node 内置模块与 imports 登记的包（${imported.specifier} ${escaping}，在 scripts/governed.json 的 imports 里补）`,
      )
    }
  }
}

export function checkBoundary(ctx) {
  if (ctx.registry.governed.length === 0) return
  const outside = outsideSources(ctx.root)
  const packages = workspacePackages(ctx.root)
  for (const dir of ctx.registry.governed) {
    checkInbound(ctx, dir, outside, packages)
    checkOutbound(ctx, dir, packages)
  }
}
