/**
 * 读 scripts/governed.json：已治理目录（path、entry、imports）、措辞检查的文档范围
 * （docs、docsExclude）与概念登记（concepts）。登记不完整或目录不存在时把问题交给调用方报错。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

export const REGISTRY_FILE = 'scripts/governed.json'

/** 统一成仓库相对路径：正斜杠、去掉开头的 ./ 与结尾的 /。 */
export function normalize(value) {
  return value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '').trim()
}

function strings(value) {
  return Array.isArray(value)
    ? value.filter((item) => typeof item === 'string' && item.trim()).map(normalize).filter(Boolean)
    : []
}

function readGoverned(root, raw, problems) {
  const out = []
  for (const item of Array.isArray(raw.governed) ? raw.governed : []) {
    if (typeof item?.path !== 'string' || !item.path.trim()) {
      problems.push(`已治理目录登记不完整：${JSON.stringify(item).slice(0, 120)}（需要 path、entry、imports）`)
      continue
    }
    const dirPath = normalize(item.path)
    const dirAbs = path.join(root, dirPath)
    if (!existsSync(dirAbs)) {
      problems.push(`已治理目录 ${dirPath} 不存在（在 ${REGISTRY_FILE} 的 governed 里登记）`)
      continue
    }
    if (!statSync(dirAbs).isDirectory()) {
      problems.push(`已治理登记 ${dirPath} 不是目录（governed 只登记目录）`)
      continue
    }
    // entry 是一个文件名或文件名数组（一个包有多个对外出口时逐个登记）。
    const entries = strings(Array.isArray(item.entry) ? item.entry : [item.entry]).map(normalize)
    if (entries.length === 0) {
      problems.push(`已治理目录 ${dirPath} 缺少入口文件 entry`)
      continue
    }
    const missing = entries.find((entry) => !existsSync(path.join(dirAbs, entry)))
    if (missing) {
      problems.push(`已治理目录 ${dirPath} 的入口文件 ${missing} 不存在`)
      continue
    }
    out.push({ path: dirPath, entries, imports: strings(item.imports) })
  }
  return out
}

/** 返回 { governed, docs, docsExclude, concepts }；问题写进 problems（调用方按错误处理）。 */
export function loadRegistry(root, problems) {
  const config = { governed: [], docs: [], docsExclude: [], concepts: [] }
  const abs = path.join(root, REGISTRY_FILE)
  if (!existsSync(abs)) {
    problems.push(`${REGISTRY_FILE} 不存在：已治理目录、文档范围与概念登记都在这里`)
    return config
  }
  let raw
  try {
    raw = JSON.parse(readFileSync(abs, 'utf8'))
  } catch (error) {
    problems.push(`${REGISTRY_FILE} 不是合法 JSON：${error.message}`)
    return config
  }
  if (!Array.isArray(raw.governed)) problems.push(`${REGISTRY_FILE} 缺少 governed 数组：已治理目录登记在这里`)
  config.governed = readGoverned(root, raw, problems)
  if (!Array.isArray(raw.docs)) {
    problems.push(`${REGISTRY_FILE} 缺少 docs 数组：措辞规则要检查哪些文档`)
  } else {
    config.docs = strings(raw.docs)
  }
  config.docsExclude = strings(raw.docsExclude)
  if (!Array.isArray(raw.concepts)) {
    problems.push(`${REGISTRY_FILE} 缺少 concepts 数组：概念的唯一实现登记在这里`)
  } else {
    config.concepts = raw.concepts
    if (raw.concepts.length === 0) problems.push(`${REGISTRY_FILE} 没有登记任何概念`)
  }
  return config
}
