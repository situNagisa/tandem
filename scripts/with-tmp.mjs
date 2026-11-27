#!/usr/bin/env node
// 运行包装：为一次运行建临时根目录，通过 TMPDIR（Windows 上还有 TEMP/TMP）交给子进程，
// 子进程结束或收到 SIGINT / SIGTERM / SIGHUP 时递归删除根目录，并原样返回子进程的退出码。
//
// 用法：node scripts/with-tmp.mjs <命令…>
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const [command, ...args] = process.argv.slice(2)
if (!command) {
  console.error('用法：node scripts/with-tmp.mjs <命令…>')
  process.exit(2)
}

const parentTmp = os.tmpdir()
const root = mkdtempSync(path.join(parentTmp, `tandem-run-${process.pid}-`))
const exitCodeOfSignal = (signal) => 128 + (os.constants.signals[signal] ?? 0)

const child = spawn(command, args, {
  stdio: 'inherit',
  env: { ...process.env, TMPDIR: root, TEMP: root, TMP: root, TANDEM_PARENT_TMPDIR: parentTmp },
  shell: process.platform === 'win32',
})

let removed = false
const cleanup = () => {
  if (removed) return
  removed = true
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    if (child.exitCode !== null || child.signalCode !== null) {
      cleanup()
      process.exit(exitCodeOfSignal(signal))
    }
    child.kill(signal)
    // 子进程不响应时强制结束，保证根目录能被删除。
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }, 5000).unref()
  })
}

child.on('error', (error) => {
  console.error(`with-tmp: 启动失败：${error.message}`)
  cleanup()
  process.exit(1)
})

child.on('exit', (code, signal) => {
  cleanup()
  process.exit(signal ? exitCodeOfSignal(signal) : (code ?? 1))
})
