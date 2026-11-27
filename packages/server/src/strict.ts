// P23（不静默）：查不到、解析不出、对不上的时候要显式失败，不用默认值兜过去。
// 默认行为保持不变（产品需要能在未知型号上继续跑），但回归与检查脚本会设置
// TANDEM_STRICT_DEFAULTS=1，让这类兜底直接抛错，问题在测试里就暴露。
let strict: boolean | undefined

export function strictDefaults(): boolean {
  if (strict === undefined) strict = process.env.TANDEM_STRICT_DEFAULTS === '1'
  return strict
}

/** 静默兜底点：严格模式下抛错，普通模式下返回（调用方按已有默认值继续）。 */
export function assertNoSilentDefault(what: string, detail: Record<string, unknown> = {}): void {
  if (!strictDefaults()) return
  const fields = Object.entries(detail)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(', ')
  throw new Error(`[P23 不静默] ${what}${fields ? `（${fields}）` : ''}`)
}
