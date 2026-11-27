// structure-check 的登记、措辞（R1）与兜底写法（R2）样例：每条规则既有违规样例也有合规样例，
// 证明规则真的会拦住，而不是只在正常仓库里打印「通过」。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GOVERNED, fixture, runCheck, track } from './structure-fixtures.mjs'

const INDEX = `${GOVERNED.path}/index.ts`

test('合规仓库通过，并打印治理进度', (t) => {
  const root = track(t, fixture())
  const { code, out } = runCheck(root)
  assert.equal(code, 0, out)
  assert.match(out, /structure-check: 通过/)
  assert.match(out, /已治理 0 个目录，0 行 \/ 全部源码 \d+ 行（0%）/)
})

test('治理进度：已治理目录的行数计入分母', (t) => {
  const root = track(t, fixture({ governed: [GOVERNED], files: { [INDEX]: 'export const a = 1\nexport const b = 2\n' } }))
  const { code, out } = runCheck(root)
  assert.equal(code, 0, out)
  assert.match(out, /已治理 1 个目录，3 行 \/ 全部源码 3 行（100%）/)
})

test('登记：已治理目录不存在即报错', (t) => {
  const root = track(t, fixture({ governed: [GOVERNED] }))
  const { code, out } = runCheck(root)
  assert.equal(code, 1, out)
  assert.match(out, /已治理目录 packages\/server\/src\/model 不存在/)
})

test('登记：governed.json 缺失即报错', (t) => {
  const root = track(t, fixture({ registry: false }))
  const { code, out } = runCheck(root)
  assert.equal(code, 1, out)
  assert.match(out, /scripts\/governed\.json 不存在/)
})

test('R1：文档里出现历史措辞即报错', (t) => {
  const root = track(
    t,
    fixture({ docs: ['docs/HANDOFF.md'], files: { 'docs/HANDOFF.md': '# 交接\n\n下拉不再抖。\n' } }),
  )
  const { code, out } = runCheck(root)
  assert.equal(code, 1, out)
  assert.match(out, /docs\/HANDOFF\.md:3：出现了「不再」：只写现在是什么/)
})

test('R1：只写现状的文档通过，docsExclude 里的路径不检查', (t) => {
  const root = track(
    t,
    fixture({
      docs: ['docs/HANDOFF.md', 'product'],
      docsExclude: ['product/escapes.md'],
      files: {
        'docs/HANDOFF.md': '# 交接\n\n下拉不抖。\n',
        'product/escapes.md': '- 检查全过但用户发现：下拉会抖（此前没写测试）。\n',
      },
    }),
  )
  const { code, out } = runCheck(root)
  assert.equal(code, 0, out)
})

test('R1：已治理目录的注释同样只写现状', (t) => {
  const bad = track(
    t,
    fixture({ governed: [GOVERNED], files: { [INDEX]: '// 这里原先有第二张表。\nexport const x = 1\n' } }),
  )
  const first = runCheck(bad)
  assert.equal(first.code, 1, first.out)
  assert.match(first.out, /packages\/server\/src\/model\/index\.ts:1：注释里出现了「原先」/)

  const good = track(t, fixture({ governed: [GOVERNED], files: { [INDEX]: '// 唯一实现：一张表。\nexport const x = 1\n' } }))
  const second = runCheck(good)
  assert.equal(second.code, 0, second.out)
})

test('R2a：拿列表第一个元素兜底即报错', (t) => {
  const root = track(
    t,
    fixture({
      governed: [GOVERNED],
      files: { [INDEX]: 'export const pick = (xs: any[], value?: string) => value ?? xs[0]?.id\n' },
    }),
  )
  const { code, out } = runCheck(root)
  assert.equal(code, 1, out)
  assert.match(out, /index\.ts:1：用列表第一个元素当兜底/)
})

test('R2a：查不到的写法通过', (t) => {
  const root = track(
    t,
    fixture({
      governed: [GOVERNED],
      files: { [INDEX]: 'export const pick = (xs: any[]) => xs.find((x: any) => x.id) ?? null\n' },
    }),
  )
  const { code, out } = runCheck(root)
  assert.equal(code, 0, out)
})

test('R2b：非空字面量兜底即报错（?? 与参数默认值）', (t) => {
  const root = track(
    t,
    fixture({
      governed: [GOVERNED],
      files: { [INDEX]: 'export const port = (value?: number) => value ?? 8080\nexport function limit(size = 10) { return size }\n' },
    }),
  )
  const { code, out } = runCheck(root)
  assert.equal(code, 1, out)
  assert.match(out, /index\.ts:1：非空字面量兜底（value \?\? 8080）：写明的默认值要在规格里有编号/)
  assert.match(out, /index\.ts:2：参数默认值是非空字面量（size = 10）/)
})

test('R2b：0、空串、false、null 与带编号的兜底通过', (t) => {
  const root = track(
    t,
    fixture({
      governed: [GOVERNED],
      files: {
        [INDEX]: [
          '// MODEL-3 倍率只属于分组（缺省 1）。',
          'export const rate = (value?: number) => value ?? 1',
          'export const port = (value?: number) => value ?? 0',
          "export const name = (value?: string) => value ?? ''",
          'export const flag = (value?: boolean) => value ?? false',
          'export const none = (value?: object) => value ?? null',
          '',
        ].join('\n'),
      },
    }),
  )
  const { code, out } = runCheck(root)
  assert.equal(code, 0, out)
})

test('R2b：注释里的编号在 product/ 中不存在即报错', (t) => {
  const root = track(
    t,
    fixture({
      governed: [GOVERNED],
      files: { [INDEX]: ['// MODEL-99 不存在的编号', 'export const rate = (value?: number) => value ?? 1', ''].join('\n') },
    }),
  )
  const { code, out } = runCheck(root)
  assert.equal(code, 1, out)
  assert.match(out, /index\.ts:2：注释里的编号 MODEL-99 在 product\/ 中不存在/)
})

test('R2c：catch 后直接返回字面量即报错', (t) => {
  const root = track(
    t,
    fixture({
      governed: [GOVERNED],
      files: {
        [INDEX]: ['export function load() {', '  try {', '    return read()', '  } catch {', '    return []', '  }', '}', ''].join('\n'),
      },
    }),
  )
  const { code, out } = runCheck(root)
  assert.equal(code, 1, out)
  assert.match(out, /index\.ts:4：catch 捕获后直接返回字面量（return \[\]）/)
})

test('R2c：空 catch 与抛错通过/报错分明', (t) => {
  const empty = track(
    t,
    fixture({ governed: [GOVERNED], files: { [INDEX]: 'export function load() {\n  try { return read() } catch {}\n}\n' } }),
  )
  const first = runCheck(empty)
  assert.equal(first.code, 1, first.out)
  assert.match(first.out, /catch 捕获后直接返回字面量（空 catch）/)

  const good = track(
    t,
    fixture({
      governed: [GOVERNED],
      files: { [INDEX]: 'export function load() {\n  try {\n    return read()\n  } catch (error) {\n    throw error\n  }\n}\n' },
    }),
  )
  const second = runCheck(good)
  assert.equal(second.code, 0, second.out)
})
