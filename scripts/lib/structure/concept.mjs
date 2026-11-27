/**
 * R5 概念唯一：concepts 登记的每个概念只有一处实现（home），packages/<包>/src 里 home 之外
 * 出现识别特征就是违规。enforced: true 按错误处理，false 按警告；可登记 exceptions（path + reason）
 * 放行「请求未返回时的离线兜底」这类不可避免的重复。识别特征用精确正则，宁可漏报不要误报。
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { readText } from './facts.mjs'

function compile(concept, ctx) {
  const features = []
  for (const feature of concept.features) {
    try {
      features.push({ re: new RegExp(feature.pattern), also: feature.also ? new RegExp(feature.also) : null })
    } catch {
      ctx.error(`概念 ${concept.id} 的识别特征不是合法正则：${feature.pattern}`)
    }
  }
  return features
}

function validate(concept, ctx) {
  const homes = Array.isArray(concept.home) ? concept.home : []
  if (!concept.id || homes.length === 0 || !Array.isArray(concept.features)) {
    ctx.error(`概念登记不完整：${JSON.stringify(concept).slice(0, 120)}（需要 id、home、features）`)
    return null
  }
  for (const home of homes) {
    if (!existsSync(path.join(ctx.root, home))) ctx.error(`概念 ${concept.id} 登记的 home 不存在：${home}`)
  }
  const exceptions = Array.isArray(concept.exceptions) ? concept.exceptions : []
  for (const exception of exceptions) {
    if (
      typeof exception?.path !== 'string' ||
      !exception.path.trim() ||
      typeof exception?.reason !== 'string' ||
      !exception.reason.trim()
    ) {
      ctx.error(`概念 ${concept.id} 的例外登记不完整：${JSON.stringify(exception).slice(0, 120)}（需要 path、reason）`)
    }
  }
  return { homes, exceptions, features: compile(concept, ctx) }
}

function exceptionMatcher(exceptions) {
  return (rel) => {
    for (const exception of exceptions) {
      if (typeof exception?.path !== 'string' || !exception.path) continue
      const prefix = exception.path.replace(/\/$/, '')
      if (rel === prefix || rel.startsWith(`${prefix}/`)) return exception
    }
    return null
  }
}

function scanFile(concept, homes, rel, text, features, report) {
  for (const feature of features) {
    if (feature.also && !feature.also.test(text)) continue
    text.split('\n').forEach((line, index) => {
      if (!feature.re.test(line)) return
      report(
        `概念「${concept.name ?? concept.id}」在登记模块之外出现同类实现：${rel}:${index + 1}\n` +
          `      ${line.trim()}\n` +
          `      唯一实现应为 ${homes.join('、')}`,
      )
    })
  }
}

export function checkConcepts(ctx) {
  const files = ctx.packageSources()
  for (const concept of ctx.registry.concepts) {
    const checked = validate(concept, ctx)
    if (!checked) continue
    const { homes, exceptions, features } = checked
    const report = concept.enforced === true ? (message) => ctx.error(message) : (message) => ctx.warn(message)
    const hitsException = exceptionMatcher(exceptions)
    const owned = (rel) => homes.some((home) => rel === home || rel.startsWith(`${home.replace(/\/$/, '')}/`))
    const hit = new Set()
    for (const rel of files) {
      if (owned(rel)) continue
      const exception = hitsException(rel)
      if (exception) {
        hit.add(exception)
        continue
      }
      scanFile(concept, homes, rel, readText(path.join(ctx.root, rel)), features, report)
    }
    for (const exception of exceptions) {
      if (!hit.has(exception)) {
        ctx.warn(`概念 ${concept.id} 登记的例外没有命中任何文件：${exception.path}`)
      } else {
        ctx.note(`概念「${concept.name ?? concept.id}」允许的例外：${exception.path}（${exception.reason}）`)
      }
    }
  }
}
