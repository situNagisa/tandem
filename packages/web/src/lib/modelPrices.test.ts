import { describe, expect, test } from 'vitest'
import type { ModelPriceRule } from '@tandem/protocol'
import { parseRulesText, rulesText } from './modelPrices'

const rules: ModelPriceRule[] = [
  { type: 'json', url: 'https://example.com/pricing.json', path: 'models' },
  {
    type: 'html-table',
    url: 'https://example.com/pricing',
    table: 'table#pricing',
    columns: { model: 0, input: 1, output: 2, maxOutputTokens: 3 },
  },
]

describe('模型价格解析规则', () => {
  test('规则数组写成可读的多行 JSON，并能原样读回', () => {
    const text = rulesText(rules)
    expect(text).toContain('\n')
    expect(parseRulesText(text)).toEqual({ rules })
  })

  test('空规则写成空数组', () => {
    expect(rulesText([])).toBe('[]')
    expect(parseRulesText('[]')).toEqual({ rules: [] })
  })

  test('JSON 不合法时返回解析错误', () => {
    const parsed = parseRulesText('[{"type":')
    expect('error' in parsed ? parsed.error : '').not.toBe('')
  })

  test('不是数组时报错', () => {
    expect(parseRulesText('{"type":"json"}')).toEqual({
      error: '解析规则必须是 JSON 数组',
    })
  })
})
