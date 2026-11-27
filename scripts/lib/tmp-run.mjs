// 测试运行的临时目录：运行根目录、失败时保留的截图目录、中断时的清理。
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * 运行根目录的上一级目录。经 scripts/with-tmp.mjs 运行时 os.tmpdir() 已被指到本次运行的根目录，
 * 失败截图要放到它外面才留得过包装的清理。
 */
export const parentTmpdir = () => process.env.TANDEM_PARENT_TMPDIR || os.tmpdir()

export function createRunDir(prefix) {
  return mkdtempSync(path.join(os.tmpdir(), `${prefix}-`))
}

export function removeTree(dir) {
  if (!dir) return
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

const pointerFile = (prefix) => path.join(parentTmpdir(), `${prefix}-retained.path`)

/** 清掉上一次失败时保留的目录；只认上一次运行自己写下的路径。 */
export function clearRetained(prefix) {
  const pointer = pointerFile(prefix)
  let previous = ''
  try {
    previous = readFileSync(pointer, 'utf8').trim()
  } catch {
    return
  }
  if (previous && path.dirname(previous) === parentTmpdir() && path.basename(previous).startsWith(`${prefix}-retained-`)) {
    removeTree(previous)
  }
  rmSync(pointer, { force: true })
}

/** 失败时把截图目录移出运行根目录并记下位置，返回保留后的路径。 */
export function retain(prefix, dir) {
  const target = mkdtempSync(path.join(parentTmpdir(), `${prefix}-retained-`))
  const kept = path.join(target, path.basename(dir))
  renameSync(dir, kept)
  writeFileSync(pointerFile(prefix), `${target}\n`)
  return kept
}

/** SIGINT / SIGTERM / SIGHUP 时先清理再按信号退出；清理函数可以异步。 */
export function installSignalCleanup(cleanup) {
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
  let running = false
  const handler = (signal) => {
    if (running) return
    running = true
    Promise.resolve()
      .then(cleanup)
      .catch(() => {})
      .finally(() => process.exit(128 + (os.constants.signals[signal] ?? 0)))
  }
  for (const signal of signals) process.on(signal, handler)
}
