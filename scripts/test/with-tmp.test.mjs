// scripts/with-tmp.mjs 的样例：子进程在临时目录里建文件后以非零退出、被 SIGTERM 中断，
// 两种情况都要删掉本次运行的根目录并保留子进程的退出码。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { clearRetained, retain } from '../lib/tmp-run.mjs'

const WRAPPER = new URL('../with-tmp.mjs', import.meta.url).pathname

const CHILD_CREATE_AND_FAIL = `
  const { writeFileSync } = require('node:fs')
  const os = require('node:os')
  const path = require('node:path')
  const dir = os.tmpdir()
  writeFileSync(path.join(dir, 'left-behind.txt'), 'x')
  console.log(dir)
  process.exit(7)
`

test('非零退出：根目录被删除，退出码原样返回', () => {
  const result = spawnSync(process.execPath, [WRAPPER, process.execPath, '-e', CHILD_CREATE_AND_FAIL], {
    encoding: 'utf8',
  })
  assert.equal(result.status, 7, result.stderr)
  const root = result.stdout.trim().split('\n').pop()
  assert.ok(root && root.includes('tandem-run-'), `没拿到临时根目录：${result.stdout}`)
  assert.equal(existsSync(root), false, `临时根目录仍在：${root}`)
})

test('被 SIGTERM 中断：根目录被删除，退出码为 128+15', async () => {
  const child = spawn(
    process.execPath,
    [
      WRAPPER,
      process.execPath,
      '-e',
      `
        const { writeFileSync } = require('node:fs')
        const os = require('node:os')
        writeFileSync(os.tmpdir() + '/ready.txt', 'x')
        console.log(os.tmpdir())
        setInterval(() => {}, 1000)
      `,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const root = await new Promise((resolve, reject) => {
    let output = ''
    const timer = setTimeout(() => reject(new Error(`没等到子进程启动：${output}`)), 10_000)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      output += chunk
      const line = output.split('\n').find((item) => item.includes('tandem-run-'))
      if (line) {
        clearTimeout(timer)
        resolve(line.trim())
      }
    })
    child.once('error', reject)
  })
  const exit = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })))
  child.kill('SIGTERM')
  const { code } = await exit
  assert.equal(code, 143)
  assert.equal(existsSync(root), false, `临时根目录仍在：${root}`)
})

test('失败保留的截图目录在下一次运行开始时清掉', (t) => {
  const parent = mkdtempSync(path.join(os.tmpdir(), 'tandem-retain-test-'))
  process.env.TANDEM_PARENT_TMPDIR = parent
  t.after(() => {
    delete process.env.TANDEM_PARENT_TMPDIR
    rmSync(parent, { recursive: true, force: true })
  })
  const run = mkdtempSync(path.join(parent, 'run-'))
  const shots = path.join(run, 'shots')
  mkdirSync(shots)
  const kept = retain('tandem-demo-shots', shots)
  assert.equal(existsSync(kept), true)
  clearRetained('tandem-demo-shots')
  assert.equal(existsSync(path.dirname(kept)), false, `上一次保留的目录仍在：${path.dirname(kept)}`)
})
