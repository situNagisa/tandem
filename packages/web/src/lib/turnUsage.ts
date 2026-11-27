// 轮的统计只显示服务端给的 turn.stats：格式化与分档着色，不在这里按轮汇总或估算。
import type { TurnStats } from '@tandem/protocol'
import { formatCostCompact as formatCost, formatDurationMs, formatTokens } from './format'

/** 缓存命中率：缓存读 /（未命中输入 + 缓存读 + 缓存写）。 */
export function cacheHitRate(stats: TurnStats): number {
  const usage = stats.usage
  if (!usage) return 0
  const read = usage.cacheReadTokens ?? 0
  const total = (usage.inputTokens || 0) + read + (usage.cacheWriteTokens ?? 0)
  return total > 0 ? Math.round((read / total) * 100) : 0
}

/** 着色权重固定为本轮当前上下文占用（用户已决定不再提供花费/上下文切换）。 */
export function turnWeight(stats: TurnStats | undefined): number {
  return stats?.contextTokens ?? 0
}

const HEAT_LABELS = ['用量低', '用量较低', '用量中', '用量较高', '用量高']

/** 用量档位 1–5：按本会话内的分位排名，避免一个超大轮把其他轮压成最浅。 */
export function heatLevels(weights: number[]): number[] {
  const positive = weights.filter((w) => w > 0).sort((a, b) => a - b)
  if (positive.length === 0) return weights.map(() => 1)
  return weights.map((weight) => {
    if (weight <= 0) return 1
    const below = positive.filter((w) => w < weight).length
    const rank = positive.length > 1 ? below / (positive.length - 1) : 0
    return 1 + Math.min(4, Math.floor(rank * 5))
  })
}

export function heatLabel(level: number): string {
  return HEAT_LABELS[Math.min(4, Math.max(0, level - 1))] ?? HEAT_LABELS[0]!
}

/** 轮次大纲 tooltip：只显示用量，不重复大纲文字；可附占本会话比例。 */
export function turnUsageLabel(
  stats: TurnStats | undefined,
  extra?: { share?: number; hideUnknownCost?: boolean },
): string {
  if (!stats) return ''
  const usage = stats.usage
  const duration = stats.durationMs ?? 0
  const tool = stats.toolDurationMs ?? 0
  if (!usage && duration <= 0 && tool <= 0) return ''
  const parts: string[] = []
  if (usage) {
    const hasCost = typeof usage.costUsd === 'number' && Number.isFinite(usage.costUsd)
    parts.push(
      `输入 ${formatTokens(usage.inputTokens || 0)}`,
      `输出 ${formatTokens(usage.outputTokens || 0)}`,
      `缓存命中 ${cacheHitRate(stats)}%`,
      ...(hasCost ? [formatCost(usage.costUsd!)] : extra?.hideUnknownCost ? [] : ['花费未知']),
    )
    if (stats.subagents) parts.push('含子代理')
  }
  if (duration > 0 || tool > 0) {
    let timing = `耗时 ${formatDurationMs(duration + tool)}`
    if (tool > 0) timing += `，其中工具 ${formatDurationMs(tool)}`
    if ((stats.firstTokenMs ?? 0) > 0) {
      timing += `，首 token ${formatDurationMs(stats.firstTokenMs!)}`
    }
    parts.push(timing)
  }
  if (extra?.share !== undefined) parts.push(`占本会话 ${extra.share}%`)
  return parts.join(' · ')
}
