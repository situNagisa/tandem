// structure-check 单测的共用夹具：在临时目录造一棵小树（scripts/governed.json、product/、可选源码），
// 用 --root 指过去跑检查。文件名不以 .test 结尾，node --test 不会把它当用例文件。
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const CHECK = path.resolve(new URL('../structure-check.mjs', import.meta.url).pathname)

/** 一个已治理目录：入口 index.ts，可以引用 @tandem/protocol 与 packages/server/src/util。 */
export const GOVERNED = {
  path: 'packages/server/src/model',
  entry: 'index.ts',
  imports: ['@tandem/protocol', 'packages/server/src/util'],
}

/** concepts 不能为空（空登记是错误）；样例里放一条永不命中的占位。 */
export const DUMMY_CONCEPT = {
  id: 'dummy',
  name: '占位概念',
  home: ['packages/web/src/lib/dummy'],
  features: [{ pattern: '__never_matches__' }],
  enforced: false,
}

/** 带一个已登记编号（MODEL-3）的最小 product/，供「注释里写编号」的规则使用。 */
export const productFiles = () => ({
  'product/README.md':
    '# 产品定义\n\n| 领域 | 拥有的概念 | 依赖 |\n|---|---|---|\n| MODEL 模型 | 价格 | — |\n',
  'product/features/pricing.md':
    '# 价格\n\n> 领域：MODEL\n> 状态：已确认\n\n- **MODEL-3** 倍率只属于分组（缺省 1）。\n',
})

/**
 * 造一棵树。files 是仓库相对路径 → 内容；governed/docs/docsExclude/concepts 写进 scripts/governed.json。
 */
export function fixture({
  governed = [],
  docs = ['product'],
  docsExclude = ['product/escapes.md'],
  concepts = [DUMMY_CONCEPT],
  files = {},
  product = true,
  registry = true,
} = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'tandem-structure-'))
  const write = (rel, content) => {
    const file = path.join(root, rel)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, content)
  }
  if (registry) write('scripts/governed.json', JSON.stringify({ governed, docs, docsExclude, concepts }))
  if (concepts.includes(DUMMY_CONCEPT)) mkdirSync(path.join(root, DUMMY_CONCEPT.home[0]), { recursive: true })
  if (product) for (const [rel, content] of Object.entries(productFiles())) write(rel, content)
  for (const [rel, content] of Object.entries(files)) write(rel, content)
  return root
}

export function runCheck(root) {
  const result = spawnSync(process.execPath, [CHECK, '--root', root], { encoding: 'utf8' })
  return { code: result.status, out: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

export function track(t, root) {
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
