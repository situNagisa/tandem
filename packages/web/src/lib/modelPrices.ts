// 「模型价格」页的解析规则编辑（rules 数组与编辑框里的多行 JSON 互转），以及官方值之后用 LiteLLM 补值的规则。

import type { LitellmEntry, ModelPriceEntry, ModelPriceRule, UnitPrice } from '@tandem/protocol'

/** 规则数组 → 编辑框里的 JSON 文本。 */
export function rulesText(rules: ModelPriceRule[]): string {
  return JSON.stringify(rules, null, 2)
}

export type ParsedRules = { rules: ModelPriceRule[] } | { error: string }

/** 编辑框文本 → 规则数组；JSON 不合法或不是数组时返回要显示的错误文字。 */
export function parseRulesText(text: string): ParsedRules {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (err) {
    return { error: err instanceof Error ? err.message : '解析规则不是有效的 JSON' }
  }
  if (!Array.isArray(value)) return { error: '解析规则必须是 JSON 数组' }
  return { rules: value as ModelPriceRule[] }
}

/** 一个值的来源：官方模型表，或第三方汇总数据 LiteLLM；两处都没有时 undefined。 */
export type ValueSource = 'official' | 'litellm'

export interface ResolvedValue<T> {
  value?: T
  source?: ValueSource
}

/** 单价的一项：官方优先，官方没有时用 LiteLLM；缓存写 1h 只有官方收录（MODEL-33/34）。 */
export function resolveRate(
  official: ModelPriceEntry | undefined,
  match: LitellmEntry | undefined,
  key: keyof UnitPrice,
): ResolvedValue<number> {
  const own = official?.[key]
  if (own !== undefined) return { value: own, source: 'official' }
  // LitellmEntry 的字段与 UnitPrice 同名；LiteLLM 没有缓存写 1h。
  const fallback = match?.[key as 'input' | 'output' | 'cacheRead' | 'cacheWrite5m']
  if (fallback !== undefined) return { value: fallback, source: 'litellm' }
  return {}
}

/** 单次输出上限：官方 → LiteLLM；都没有时 undefined，由调用方显示全局默认值（MODEL-17）。 */
export function resolveMaxOutput(
  official: ModelPriceEntry | undefined,
  match: LitellmEntry | undefined,
): ResolvedValue<number> {
  if (official?.maxOutputTokens !== undefined) return { value: official.maxOutputTokens, source: 'official' }
  if (match?.maxOutputTokens !== undefined) return { value: match.maxOutputTokens, source: 'litellm' }
  return {}
}

/** 上下文长度：官方 → LiteLLM；都没有时不返回（MODEL-23）。 */
export function resolveContextWindow(
  official: ModelPriceEntry | undefined,
  match: LitellmEntry | undefined,
): ResolvedValue<number> {
  if (official?.contextWindow !== undefined) return { value: official.contextWindow, source: 'official' }
  if (match?.contextWindow !== undefined) return { value: match.contextWindow, source: 'litellm' }
  return {}
}
