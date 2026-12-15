// 「模型价格」页的解析规则编辑（rules 数组与编辑框里的多行 JSON 互转）、格子的取值顺序（手填 → 官方模型表 → LiteLLM）、
// 档位标注与思考档位的显示。

import type {
  EffortProtocol,
  LitellmEntry,
  ModelEffortLevel,
  ModelEffortPreset,
  ModelEffortShape,
  ModelPriceCustomEntry,
  ModelPriceCustomTable,
  ModelPriceEntry,
  ModelPriceRule,
  ModelPriceTier,
  TimePriceTier,
  UnitPrice,
} from '@tandem/protocol'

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

/** 价格页一个值的来源：手填、官方模型表，或第三方汇总数据 LiteLLM；三处都没有时 undefined。 */
export type ValueSource = 'custom' | 'official' | 'litellm'

export interface ResolvedValue<T> {
  value?: T
  source?: ValueSource
}

/** 一个模型的手填值：按官方模型表里的模型名取（精确同名，忽略大小写）。 */
export function customEntryFor(
  custom: ModelPriceCustomTable | undefined,
  model: string,
): ModelPriceCustomEntry | undefined {
  const models = custom?.models
  if (!models) return undefined
  const exact = models[model]
  if (exact) return exact
  const lower = model.toLowerCase()
  const key = Object.keys(models).find((item) => item.toLowerCase() === lower)
  return key === undefined ? undefined : models[key]
}

/**
 * 价格页展示的档位结构：官方条目有档位用官方的，没有用 LiteLLM 的（MODEL-44）；手填不改档位结构。
 * fromLitellm = 档位来自 LiteLLM（官方条目只有无分档单价）。
 */
export function priceTiersFor(
  official: ModelPriceEntry | undefined,
  match: LitellmEntry | undefined,
): { tiers: ModelPriceTier[]; fromLitellm: boolean } {
  if (official?.tiers?.length) return { tiers: official.tiers, fromLitellm: false }
  if (match?.tiers?.length) return { tiers: match.tiers, fromLitellm: true }
  return { tiers: [], fromLitellm: false }
}

/**
 * 单价的一项：手填 → 官方 → LiteLLM。带 tier 时取这一档的单价：
 * 官方有档位时档内只取「手填 → 官方档」；官方没有档位、档位来自 LiteLLM 时，基础档（prompt:0）取
 * 「手填 → 官方无分档单价 → LiteLLM 第一档」，其余档取「手填 → LiteLLM 该档」。
 */
export function resolveRate(
  custom: ModelPriceCustomEntry | undefined,
  official: ModelPriceEntry | undefined,
  match: LitellmEntry | undefined,
  key: keyof UnitPrice,
  tier?: ModelPriceTier,
): ResolvedValue<number> {
  if (tier) {
    const manual = custom?.tiers?.[tier.id]?.[key]
    if (manual !== undefined) return { value: manual, source: 'custom' }
    if (official?.tiers?.length) {
      const own = official.tiers.find((item) => item.id === tier.id)?.rates[key]
      return own === undefined ? {} : { value: own, source: 'official' }
    }
    if (tier.id === 'prompt:0') {
      const own = official?.[key]
      if (own !== undefined) return { value: own, source: 'official' }
    }
    const fallback = tier.rates[key]
    return fallback === undefined ? {} : { value: fallback, source: 'litellm' }
  }
  const manual = custom?.[key]
  if (manual !== undefined) return { value: manual, source: 'custom' }
  const own = official?.[key]
  if (own !== undefined) return { value: own, source: 'official' }
  // LitellmEntry 的字段与 UnitPrice 同名；LiteLLM 没有缓存写 1h。
  const fallback = match?.[key as 'input' | 'output' | 'cacheRead' | 'cacheWrite5m']
  if (fallback !== undefined) return { value: fallback, source: 'litellm' }
  return {}
}

/** 单次输出上限：手填 → 官方 → LiteLLM；都没有时 undefined（MODEL-17）。 */
export function resolveMaxOutput(
  custom: ModelPriceCustomEntry | undefined,
  official: ModelPriceEntry | undefined,
  match: LitellmEntry | undefined,
): ResolvedValue<number> {
  if (custom?.maxOutputTokens !== undefined) return { value: custom.maxOutputTokens, source: 'custom' }
  if (official?.maxOutputTokens !== undefined) return { value: official.maxOutputTokens, source: 'official' }
  if (match?.maxOutputTokens !== undefined) return { value: match.maxOutputTokens, source: 'litellm' }
  return {}
}

/** 上下文长度：手填 → 官方 → LiteLLM；都没有时不返回（MODEL-23）。 */
export function resolveContextWindow(
  custom: ModelPriceCustomEntry | undefined,
  official: ModelPriceEntry | undefined,
  match: LitellmEntry | undefined,
): ResolvedValue<number> {
  if (custom?.contextWindow !== undefined) return { value: custom.contextWindow, source: 'custom' }
  if (official?.contextWindow !== undefined) return { value: official.contextWindow, source: 'official' }
  if (match?.contextWindow !== undefined) return { value: match.contextWindow, source: 'litellm' }
  return {}
}

/** 档位区间的一端：512k、1M 这样写；不足一千的原样写。 */
export function tierBoundText(tokens: number): string {
  if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(2))}M`
  if (tokens >= 1000) return `${Number((tokens / 1000).toFixed(1))}k`
  return String(tokens)
}

/** 档位标注（MODEL-45）：提示长度档写区间 `[0~512k]`，最后一档的上限取生效的上下文长度，没有写 -；时间档写档位名。 */
export function tierLabel(tier: ModelPriceTier, contextWindow: number | undefined): string {
  if (tier.kind === 'time') return tier.label
  const upper = tier.to ?? contextWindow
  return `[${tierBoundText(tier.from)}~${upper === undefined ? '-' : tierBoundText(upper)}]`
}

const WEEKDAY_LABEL = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日']

/** 星期：连续的写成「周一至周五」，否则逐个列出。 */
function weekdaysText(weekdays: number[]): string {
  const sorted = [...weekdays].sort((a, b) => a - b)
  const parts: string[] = []
  for (let index = 0; index < sorted.length; ) {
    let end = index
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end] + 1) end++
    const first = WEEKDAY_LABEL[sorted[index]]
    const last = WEEKDAY_LABEL[sorted[end]]
    parts.push(end > index ? `${first}至${last}` : first)
    index = end + 1
  }
  return parts.join('、')
}

export const TIER_HOLIDAY_NOTE = '法定节假日产品无法判断，按工作日计'

/** 时间档的悬停说明：时区、星期与时间窗；其余时间档写「其余时间」。 */
export function tierTip(tier: TimePriceTier): string {
  if (tier.otherwise) return `其余时间；${TIER_HOLIDAY_NOTE}`
  const weekdays = tier.weekdays?.length ? weekdaysText(tier.weekdays) : '每天'
  const windows = (tier.windows ?? []).map((window) => `${window.start}–${window.end}`).join('、')
  return `${tier.timezone} ${weekdays} ${windows}；${TIER_HOLIDAY_NOTE}`
}

export const EFFORT_PROTOCOLS: EffortProtocol[] = ['anthropic', 'openai']

export const EFFORT_PROTOCOL_LABEL: Record<EffortProtocol, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
}

export const EFFORT_SHAPE_LABEL: Record<ModelEffortShape, string> = {
  'anthropic-budget': 'Anthropic 预算',
  'anthropic-adaptive': 'Anthropic 自适应',
  openai: 'OpenAI',
}

/** 预设的形状能在哪种协议下用。 */
export function effortShapeProtocol(shape: ModelEffortShape): EffortProtocol {
  return shape === 'openai' ? 'openai' : 'anthropic'
}

/** 一个模型在一种协议下当前显示的档位（MODEL-27/30/46），与服务端 `effortsFor` 同一套规则。 */
export interface EffortView {
  /** 档位列表：预设档位或官方档位，再加新增档位。 */
  levels: ModelEffortLevel[]
  /** 各档显示名，只来自预设。 */
  labels: Partial<Record<ModelEffortLevel, string>>
  preset?: ModelEffortPreset
  /** 新增档位（按添加顺序）。 */
  addedLevels: ModelEffortLevel[]
  /** 手填默认档；不在档位列表里时不生效。 */
  manualDefault?: ModelEffortLevel
  /** 官方默认档；不在档位列表里时不取。 */
  officialDefault?: ModelEffortLevel
  /** 下拉选中项：手填默认档 ?? 官方默认档。 */
  defaultEffort?: ModelEffortLevel
  /** 选了预设、新增了档位，或手填默认档与官方默认档不同。 */
  custom: boolean
}

export function effortViewFor(
  entry: ModelPriceEntry,
  custom: ModelPriceCustomEntry | undefined,
  presets: ModelEffortPreset[],
  protocol: EffortProtocol,
): EffortView {
  const manual = custom?.efforts?.[protocol]
  const official = entry.efforts?.[protocol]
  const preset = manual?.presetId ? presets.find((item) => item.id === manual.presetId) : undefined
  const base = preset ? preset.levels : (official?.levels ?? [])
  const addedLevels = (manual?.addedLevels ?? []).filter((level) => !base.includes(level))
  const levels = [...base, ...addedLevels]
  const manualDefault =
    manual?.defaultEffort !== undefined && levels.includes(manual.defaultEffort)
      ? manual.defaultEffort
      : undefined
  const officialDefault =
    official?.defaultEffort !== undefined && levels.includes(official.defaultEffort)
      ? official.defaultEffort
      : undefined
  const defaultEffort = manualDefault ?? officialDefault
  return {
    levels,
    labels: preset?.labels ?? {},
    ...(preset ? { preset } : {}),
    addedLevels,
    ...(manualDefault !== undefined ? { manualDefault } : {}),
    ...(officialDefault !== undefined ? { officialDefault } : {}),
    ...(defaultEffort !== undefined ? { defaultEffort } : {}),
    custom:
      !!preset ||
      addedLevels.length > 0 ||
      (manualDefault !== undefined && manualDefault !== officialDefault),
  }
}

/** 两种协议当前的档位与默认档是否相同（相同则价格页只画一个下拉）。 */
export function sameEffortView(a: EffortView, b: EffortView): boolean {
  return (
    a.levels.join('/') === b.levels.join('/') &&
    (a.defaultEffort ?? '') === (b.defaultEffort ?? '')
  )
}

/** 模型数值（单价、输出上限、上下文长度）的来源，与 ModelInfo 的来源字段同名。 */
export type ModelValueSource = 'custom' | 'official' | 'litellm' | 'demo'

/** 模型菜单与会话信息里的来源文字（MODEL-19/23/37）。 */
export function valueSourceLabel(source: ModelValueSource): string {
  if (source === 'custom') return '自定义'
  if (source === 'litellm') return 'LiteLLM'
  if (source === 'demo') return '内置演示'
  return '官方'
}

/** 模型菜单里的单次输出上限与来源。 */
export interface ModelLimitView {
  maxOutputTokens: number
  source: ModelValueSource
}
