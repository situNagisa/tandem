// P23（不静默）：查不到、解析不出、对不上的时候要显式失败，不用默认值兜过去。
// 普通运行保持产品需要的兜底；回归与检查脚本设置 TANDEM_STRICT_DEFAULTS=1，
// 让这类兜底直接抛错，问题在检查里就暴露。
// 每次读环境变量：常驻进程里改了环境（测试、脚本）也要立刻生效，不能缓存。
export function strictDefaults(): boolean {
  return process.env.TANDEM_STRICT_DEFAULTS === '1'
}

/** 静默兜底点：严格模式下抛错，普通模式下返回（调用方按已有默认值继续）。 */
export function assertNoSilentDefault(what: string, detail: Record<string, unknown> = {}): void {
  if (!strictDefaults()) return
  const fields = Object.entries(detail)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(', ')
  throw new Error(`[P23 不静默] ${what}${fields ? `（${fields}）` : ''}`)
}
