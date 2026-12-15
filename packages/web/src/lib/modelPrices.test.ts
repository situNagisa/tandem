import { describe, expect, test } from 'vitest'
import type {
  LitellmEntry,
  ModelEffortPreset,
  ModelPriceCustomEntry,
  ModelPriceEntry,
  ModelPriceRule,
  ModelPriceTier,
  TimePriceTier,
} from '@tandem/protocol'
import { OFFICIAL_PRESET_ID } from '@tandem/protocol'
import {
  customEntryFor,
  effortViewFor,
  parseRulesText,
  priceTiersFor,
  resolveContextWindow,
  resolveMaxOutput,
  resolveRate,
  rulesText,
  sameEffortView,
  tierLabel,
  tierTip,
} from './modelPrices'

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

describe('价格页格子的取值顺序', () => {
  const official: ModelPriceEntry = { model: 'm', input: 3, output: 15, cacheRead: 0.3 }
  const match: LitellmEntry = { key: 'vendor/m', provider: 'vendor', input: 4, output: 16, cacheRead: 0.4, cacheWrite5m: 5 }

  test('无分档单价按 手填 → 官方 → LiteLLM 取', () => {
    expect(resolveRate({ input: 1 }, official, match, 'input')).toEqual({ value: 1, source: 'custom' })
    expect(resolveRate(undefined, official, match, 'input')).toEqual({ value: 3, source: 'official' })
    expect(resolveRate(undefined, official, match, 'cacheWrite5m')).toEqual({ value: 5, source: 'litellm' })
    expect(resolveRate(undefined, { model: 'm' }, match, 'input')).toEqual({ value: 4, source: 'litellm' })
    expect(resolveRate(undefined, { model: 'm' }, undefined, 'input')).toEqual({})
  })

  test('官方有档位时档内只取 手填 → 官方档，LiteLLM 不补', () => {
    const tiers: ModelPriceTier[] = [
      { kind: 'prompt', id: 'prompt:0', from: 0, to: 512_000, rates: { input: 3, output: 15 } },
      { kind: 'prompt', id: 'prompt:512000', from: 512_000, rates: { input: 6, output: 22 } },
    ]
    const tiered: ModelPriceEntry = { model: 'm', tiers }
    const litellmTiers: LitellmEntry = {
      key: 'vendor/m',
      provider: 'vendor',
      input: 4,
      output: 16,
      tiers: [
        { kind: 'prompt', id: 'prompt:0', from: 0, to: 200_000, rates: { input: 4, output: 16, cacheRead: 0.4 } },
        { kind: 'prompt', id: 'prompt:200000', from: 200_000, rates: { input: 8, output: 32 } },
      ],
    }
    expect(priceTiersFor(tiered, litellmTiers)).toEqual({ tiers, fromLitellm: false })
    expect(resolveRate(undefined, tiered, litellmTiers, 'input', tiers[0])).toEqual({ value: 3, source: 'official' })
    expect(resolveRate({ tiers: { 'prompt:512000': { input: 5 } } }, tiered, litellmTiers, 'input', tiers[1])).toEqual({
      value: 5,
      source: 'custom',
    })
    // 官方档里没有缓存读：LiteLLM 有也不补。
    expect(resolveRate(undefined, tiered, litellmTiers, 'cacheRead', tiers[0])).toEqual({})
  })

  test('官方没有档位、档位来自 LiteLLM 时：基础档取 手填 → 官方无分档 → LiteLLM，其余档取 手填 → LiteLLM', () => {
    const litellmTiers: LitellmEntry = {
      key: 'vendor/m',
      provider: 'vendor',
      input: 4,
      output: 16,
      tiers: [
        { kind: 'prompt', id: 'prompt:0', from: 0, to: 200_000, rates: { input: 4, output: 16 } },
        { kind: 'prompt', id: 'prompt:200000', from: 200_000, rates: { input: 8, output: 32 } },
      ],
    }
    const { tiers, fromLitellm } = priceTiersFor(official, litellmTiers)
    expect(fromLitellm).toBe(true)
    expect(resolveRate(undefined, official, litellmTiers, 'input', tiers[0])).toEqual({ value: 3, source: 'official' })
    expect(resolveRate({ tiers: { 'prompt:0': { input: 1 } } }, official, litellmTiers, 'input', tiers[0])).toEqual({
      value: 1,
      source: 'custom',
    })
    expect(resolveRate(undefined, { model: 'm' }, litellmTiers, 'input', tiers[0])).toEqual({ value: 4, source: 'litellm' })
    expect(resolveRate(undefined, official, litellmTiers, 'input', tiers[1])).toEqual({ value: 8, source: 'litellm' })
    expect(resolveRate({ tiers: { 'prompt:200000': { output: 30 } } }, official, litellmTiers, 'output', tiers[1])).toEqual({
      value: 30,
      source: 'custom',
    })
  })

  test('最大输出与上下文长度按 手填 → 官方 → LiteLLM 取', () => {
    const withLimits: ModelPriceEntry = { model: 'm', maxOutputTokens: 8192, contextWindow: 200_000 }
    const litellm: LitellmEntry = { key: 'vendor/m', provider: 'vendor', maxOutputTokens: 4096, contextWindow: 128_000 }
    expect(resolveMaxOutput({ maxOutputTokens: 1000 }, withLimits, litellm)).toEqual({ value: 1000, source: 'custom' })
    expect(resolveMaxOutput(undefined, withLimits, litellm)).toEqual({ value: 8192, source: 'official' })
    expect(resolveMaxOutput(undefined, { model: 'm' }, litellm)).toEqual({ value: 4096, source: 'litellm' })
    expect(resolveMaxOutput(undefined, { model: 'm' }, undefined)).toEqual({})
    expect(resolveContextWindow({ contextWindow: 1_000_000 }, withLimits, litellm)).toEqual({
      value: 1_000_000,
      source: 'custom',
    })
    expect(resolveContextWindow(undefined, withLimits, litellm)).toEqual({ value: 200_000, source: 'official' })
    expect(resolveContextWindow(undefined, { model: 'm' }, litellm)).toEqual({ value: 128_000, source: 'litellm' })
  })

  test('手填值按模型名取，忽略大小写', () => {
    const custom = { version: 1, revision: 1, models: { 'Model-A': { input: 1 } } } as const
    expect(customEntryFor(custom, 'Model-A')).toEqual({ input: 1 })
    expect(customEntryFor(custom, 'model-a')).toEqual({ input: 1 })
    expect(customEntryFor(custom, 'model-b')).toBeUndefined()
    expect(customEntryFor(undefined, 'Model-A')).toBeUndefined()
  })
})

describe('档位标注', () => {
  test('提示长度档写区间，最后一档的上限取上下文长度，没有写 -', () => {
    const first: ModelPriceTier = { kind: 'prompt', id: 'prompt:0', from: 0, to: 512_000, rates: { input: 3, output: 15 } }
    const last: ModelPriceTier = { kind: 'prompt', id: 'prompt:512000', from: 512_000, rates: { input: 6, output: 22 } }
    expect(tierLabel(first, 1_000_000)).toBe('[0~512k]')
    expect(tierLabel(last, 1_000_000)).toBe('[512k~1M]')
    expect(tierLabel(last, undefined)).toBe('[512k~-]')
  })

  test('时间档标档位名，悬停说明写时区、星期、时间窗与节假日', () => {
    const peak: TimePriceTier = {
      kind: 'time',
      id: 'time:peak',
      label: '高峰',
      timezone: 'UTC',
      windows: [
        { start: '01:00', end: '04:00' },
        { start: '06:00', end: '10:00' },
      ],
      weekdays: [1, 2, 3, 4, 5],
      rates: { input: 3, output: 15 },
    }
    const offpeak: TimePriceTier = {
      kind: 'time',
      id: 'time:offpeak',
      label: '低谷',
      timezone: 'UTC',
      otherwise: true,
      rates: { input: 1, output: 5 },
    }
    expect(tierLabel(peak, undefined)).toBe('高峰')
    expect(tierTip(peak)).toBe('UTC 周一至周五 01:00–04:00、06:00–10:00；法定节假日产品无法判断，按工作日计')
    expect(tierLabel(offpeak, undefined)).toBe('低谷')
    expect(tierTip(offpeak)).toBe('其余时间；法定节假日产品无法判断，按工作日计')
  })

  test('不连续的星期逐个列出，没有写星期就是每天', () => {
    const tier: TimePriceTier = {
      kind: 'time',
      id: 'time:peak',
      label: '高峰',
      timezone: 'Asia/Shanghai',
      windows: [{ start: '09:00', end: '12:00' }],
      weekdays: [1, 3],
      rates: { input: 3, output: 15 },
    }
    expect(tierTip(tier)).toBe('Asia/Shanghai 周一、周三 09:00–12:00；法定节假日产品无法判断，按工作日计')
    expect(tierTip({ ...tier, weekdays: undefined })).toBe(
      'Asia/Shanghai 每天 09:00–12:00；法定节假日产品无法判断，按工作日计',
    )
  })
})

describe('思考档位的显示', () => {
  const official: ModelPriceEntry = {
    model: 'm',
    efforts: { anthropic: { levels: ['low', 'medium', 'high'], defaultEffort: 'high' } },
  }
  const presets: ModelEffortPreset[] = [
    {
      id: 'anthropic',
      name: 'anthropic',
      shape: 'anthropic-budget',
      levels: ['off', 'low', 'medium', 'high', 'max'],
      labels: {},
      budgets: { low: 2048, medium: 8192, high: 16384, max: 32000 },
    },
  ]

  test('没有手填时显示「官方」：官方档位与官方默认档', () => {
    const view = effortViewFor(official, undefined, presets, 'anthropic')
    expect(view.presetId).toBe(OFFICIAL_PRESET_ID)
    expect(view.name).toBe('官方')
    expect(view.readOnly).toBe(true)
    expect(view.levels).toEqual(['low', 'medium', 'high'])
    expect(view.defaultLevel).toBe('high')
    expect(view.custom).toBe(false)
    const none = effortViewFor(official, undefined, presets, 'openai')
    expect(none.presetId).toBeUndefined()
    expect(none.levels).toEqual([])
  })

  test('选了预设：档位用预设的；选了「官方」回到官方', () => {
    const custom: ModelPriceCustomEntry = { efforts: { anthropic: { presetId: 'anthropic' } } }
    const view = effortViewFor(official, custom, presets, 'anthropic')
    expect(view.presetId).toBe('anthropic')
    expect(view.name).toBe('anthropic')
    expect(view.readOnly).toBe(false)
    expect(view.levels).toEqual(['off', 'low', 'medium', 'high', 'max'])
    expect(view.defaultLevel).toBeUndefined()
    expect(view.custom).toBe(true)

    const back = effortViewFor(
      official,
      { efforts: { anthropic: { presetId: OFFICIAL_PRESET_ID } } },
      presets,
      'anthropic',
    )
    expect(back.presetId).toBe(OFFICIAL_PRESET_ID)
    expect(back.levels).toEqual(['low', 'medium', 'high'])
  })

  test('选中的预设不存在或形状与协议不符时按「官方」处理', () => {
    const missing = effortViewFor(official, { efforts: { anthropic: { presetId: 'gone' } } }, presets, 'anthropic')
    expect(missing.presetId).toBe(OFFICIAL_PRESET_ID)
    const wrongShape = effortViewFor(official, { efforts: { openai: { presetId: 'anthropic' } } }, presets, 'openai')
    expect(wrongShape.presetId).toBeUndefined()
    expect(wrongShape.levels).toEqual([])
  })

  test('两种协议生效的预设与档位都相同时才合并成一个下拉', () => {
    const both: ModelPriceEntry = {
      model: 'm',
      efforts: {
        anthropic: { levels: ['low', 'high'], defaultEffort: 'high' },
        openai: { levels: ['low', 'high'], defaultEffort: 'high' },
      },
    }
    const a = effortViewFor(both, undefined, presets, 'anthropic')
    const o = effortViewFor(both, undefined, presets, 'openai')
    expect(sameEffortView(a, o)).toBe(true)
    expect(sameEffortView(a, effortViewFor(official, undefined, presets, 'openai'))).toBe(false)
    // 选预设只记到形状对应的协议下：之后两种协议不同，拆成两个下拉。
    const withPreset = effortViewFor(both, { efforts: { anthropic: { presetId: 'anthropic' } } }, presets, 'anthropic')
    expect(sameEffortView(withPreset, o)).toBe(false)
  })
})
