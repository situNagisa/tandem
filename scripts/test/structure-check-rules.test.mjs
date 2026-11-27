// structure-check 的体积（R3）、边界（R4）与概念唯一（R5）样例。R5 沿用原先 product-check D 部分的用例：
// enforced 为 false 时警告、为 true 时错误，exceptions 命中只提示，登记不完整、正则非法、例外未命中各自报出。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GOVERNED, fixture, runCheck, track } from './structure-fixtures.mjs'

const INDEX = `${GOVERNED.path}/index.ts`

test('R3：文件超过 400 行即报错，函数超过 100 行即报错', (t) => {
  const longFile = `export const values = [\n${Array.from({ length: 400 }, (_, index) => `  ${index},`).join('\n')}\n]\n`
  const root = track(t, fixture({ governed: [GOVERNED], files: { [INDEX]: longFile } }))
  const first = runCheck(root)
  assert.equal(first.code, 1, first.out)
  assert.match(first.out, /index\.ts：\d+ 行，超过上限 400 行/)

  const longFunction = `export function big() {\n${Array.from({ length: 101 }, () => '  void 0').join('\n')}\n}\n`
  const second = track(t, fixture({ governed: [GOVERNED], files: { [INDEX]: longFunction } }))
  const out = runCheck(second)
  assert.equal(out.code, 1, out.out)
  assert.match(out.out, /index\.ts:1-\d+：函数 big \d+ 行，超过上限 100 行/)
})

test('R3：小文件与小函数通过', (t) => {
  const root = track(
    t,
    fixture({ governed: [GOVERNED], files: { [INDEX]: 'export function small() {\n  return 1\n}\n' } }),
  )
  const { code, out } = runCheck(root)
  assert.equal(code, 0, out)
})

test('R4 入：外部经目录内部文件引用即报错', (t) => {
  const root = track(
    t,
    fixture({
      governed: [GOVERNED],
      files: {
        [INDEX]: 'export const a = 1\n',
        [`${GOVERNED.path}/util.ts`]: 'export const b = 1\n',
        'packages/server/src/app.ts': "import { b } from './model/util'\n",
      },
    }),
  )
  const { code, out } = runCheck(root)
  assert.equal(code, 1, out)
  assert.match(out, /packages\/server\/src\/app\.ts:1：packages\/server\/src\/model 是已治理目录，外部只能引用入口 index\.ts/)
})

test('R4 入：entry 登记多个入口时，每个入口都可以被外部引用', (t) => {
  const files = {
    [INDEX]: 'export const a = 1\n',
    [`${GOVERNED.path}/wire.ts`]: 'export const w = 1\n',
    [`${GOVERNED.path}/util.ts`]: 'export const b = 1\n',
    'packages/server/src/app.ts': "import { a } from './model'\nimport { w } from './model/wire'\n",
  }
  const root = track(t, fixture({ governed: [{ ...GOVERNED, entry: ['index.ts', 'wire.ts'] }], files }))
  const first = runCheck(root)
  assert.equal(first.code, 0, first.out)

  const inner = { ...files, 'packages/server/src/app.ts': "import { b } from './model/util'\n" }
  const second = runCheck(track(t, fixture({ governed: [{ ...GOVERNED, entry: ['index.ts', 'wire.ts'] }], files: inner })))
  assert.equal(second.code, 1, second.out)
  assert.match(second.out, /外部只能引用入口 index\.ts、wire\.ts/)
})

test('R4 入：外部经入口引用、测试文件引用内部都通过', (t) => {
  const root = track(
    t,
    fixture({
      governed: [GOVERNED],
      files: {
        [INDEX]: 'export const a = 1\n',
        [`${GOVERNED.path}/util.ts`]: 'export const b = 1\n',
        'packages/server/src/app.ts': "import { a } from './model'\n",
        'packages/server/src/app.test.ts': "import { b } from './model/util'\n",
      },
    }),
  )
  const { code, out } = runCheck(root)
  assert.equal(code, 0, out)
})

test('R4 出：目录内引用未登记的包或越界相对路径即报错', (t) => {
  const root = track(
    t,
    fixture({
      governed: [GOVERNED],
      files: {
        [INDEX]: "import { z } from 'zod'\nimport { y } from '../other'\nexport const a = 1\n",
      },
    }),
  )
  const { code, out } = runCheck(root)
  assert.equal(code, 1, out)
  assert.match(out, /index\.ts:1：.*zod 未在 imports 登记/)
  assert.match(out, /index\.ts:2：.*\.\.\/other 越过已治理目录边界/)
})

test('R4 出：目录内、Node 内置模块与 imports 登记的前缀通过', (t) => {
  const root = track(
    t,
    fixture({
      governed: [GOVERNED],
      files: {
        [INDEX]: [
          "import { readFileSync } from 'node:fs'",
          "import type { Session } from '@tandem/protocol'",
          "import { helper } from '../util'",
          "import { local } from './util'",
          'export const a = local ?? helper',
          '',
        ].join('\n'),
        [`${GOVERNED.path}/util.ts`]: 'export const local = 1\n',
      },
    }),
  )
  const { code, out } = runCheck(root)
  assert.equal(code, 0, out)
})

/** 一个识别特征是 forkedFromSession 的概念；enforced 决定违规按警告还是错误。 */
const concept = (extra = {}) => ({
  id: 'session-tree',
  name: '会话树归并',
  home: ['packages/web/src/lib/sessionTree.ts'],
  features: [{ pattern: 'forkedFromSession' }],
  enforced: false,
  ...extra,
})

/** 概念的 home 文件：登记的 home 必须存在。 */
const HOME = { 'packages/web/src/lib/sessionTree.ts': 'export const home = 1\n' }

const duplicate = {
  ...HOME,
  'packages/web/src/components/Dup.ts': 'export const root = forkedFromSession(rec)\nexport const x = 1\n',
}

test('R5：home 之外出现识别特征时警告，enforced 为 true 时报错', (t) => {
  const loose = track(t, fixture({ concepts: [concept()], files: duplicate }))
  const first = runCheck(loose)
  assert.equal(first.code, 0, first.out)
  assert.match(first.out, /警告 概念「会话树归并」在登记模块之外出现同类实现：packages\/web\/src\/components\/Dup\.ts:1/)

  const strict = track(t, fixture({ concepts: [concept({ enforced: true })], files: duplicate }))
  const second = runCheck(strict)
  assert.equal(second.code, 1, second.out)
  assert.match(second.out, /错误 概念「会话树归并」在登记模块之外出现同类实现/)
})

test('R5：home 之内的实现不报', (t) => {
  const root = track(
    t,
    fixture({ concepts: [concept({ enforced: true })], files: { 'packages/web/src/lib/sessionTree.ts': 'export const root = forkedFromSession(rec)\n' } }),
  )
  const { code, out } = runCheck(root)
  assert.equal(code, 0, out)
})

test('R5：登记的例外命中后只提示，不再报警告', (t) => {
  const exceptions = [{ path: 'packages/web/src/lib/effort.ts', reason: '能力接口未返回时的离线兜底' }]
  const root = track(
    t,
    fixture({
      concepts: [concept({ enforced: true, exceptions })],
      files: { ...HOME, 'packages/web/src/lib/effort.ts': 'export const root = forkedFromSession(rec)\n' },
    }),
  )
  const { code, out } = runCheck(root)
  assert.equal(code, 0, out)
  assert.match(out, /提示 概念「会话树归并」允许的例外：packages\/web\/src\/lib\/effort\.ts（能力接口未返回时的离线兜底）/)
  assert.doesNotMatch(out, /在登记模块之外出现同类实现/)
})

test('R5：例外缺理由报错，登记不完整报错，正则非法报错', (t) => {
  const noReason = track(
    t,
    fixture({ concepts: [concept({ exceptions: [{ path: 'packages/web/src/lib/effort.ts' }] })] }),
  )
  const first = runCheck(noReason)
  assert.equal(first.code, 1, first.out)
  assert.match(first.out, /例外登记不完整：.*需要 path、reason/)

  const incomplete = track(t, fixture({ concepts: [{ id: 'x', name: '缺 home', features: [{ pattern: 'x' }] }] }))
  const second = runCheck(incomplete)
  assert.equal(second.code, 1, second.out)
  assert.match(second.out, /概念登记不完整：.*需要 id、home、features/)

  const badRegex = track(t, fixture({ concepts: [concept({ features: [{ pattern: '[' }] })] }))
  const third = runCheck(badRegex)
  assert.equal(third.code, 1, third.out)
  assert.match(third.out, /识别特征不是合法正则：\[/)
})

test('R5：例外登记的路径没有命中时警告', (t) => {
  const exceptions = [{ path: 'packages/web/src/lib/gone.ts', reason: '离线兜底' }]
  const root = track(t, fixture({ concepts: [concept({ exceptions })], files: HOME }))
  const { code, out } = runCheck(root)
  assert.equal(code, 0, out)
  assert.match(out, /警告 概念 session-tree 登记的例外没有命中任何文件：packages\/web\/src\/lib\/gone\.ts/)
})

test('R5：登记的 home 不存在时报错', (t) => {
  const root = track(t, fixture({ concepts: [concept()] }))
  const { code, out } = runCheck(root)
  assert.equal(code, 1, out)
  assert.match(out, /错误 概念 session-tree 登记的 home 不存在：packages\/web\/src\/lib\/sessionTree\.ts/)
})
