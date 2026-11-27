// 「模型价格」页的解析规则编辑：rules 数组与编辑框里的多行 JSON 互转。

import type { ModelPriceRule } from '@tandem/protocol'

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
