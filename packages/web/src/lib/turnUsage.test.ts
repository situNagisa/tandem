import { describe, expect, test } from 'vitest'
import type { TurnStats } from '@tandem/protocol'
import { cacheHitRate, heatLabel, heatLevels, turnUsageLabel, turnWeight } from './turnUsage'

const stats = (extra: Partial<TurnStats> = {}): TurnStats => ({
  contextTokens: 0,
  ...extra,
})

describe('turn usage label', () => {
  test('显示服务端给的用量之和与缓存命中率', () => {
    const value = stats({
      contextTokens: 4000,
      usage: {
        inputTokens: 1000,
        outputTokens: 300,
        cacheReadTokens: 4000,
        cacheWriteTokens: 0,
        costUsd: 0.003,
      },
    })
    expect(cacheHitRate(value)).toBe(80)
    expect(turnUsageLabel(value)).toBe('输入 1.0k · 输出 300 · 缓存命中 80% · $0.003')
  })

  test('含子代理的轮标注，未知单价显示花费未知', () => {
    const value = stats({
      contextTokens: 100,
      usage: { inputTokens: 1, outputTokens: 1 },
      subagents: true,
    })
    expect(turnUsageLabel(value)).toBe('输入 1 · 输出 1 · 缓存命中 0% · 花费未知 · 含子代理')
  })

  test('按服务端汇总显示模型耗时、工具耗时与首 token，没有统计的轮没有提示文本', () => {
    const value = stats({
      contextTokens: 500,
      durationMs: 17_300,
      toolDurationMs: 40_000,
      firstTokenMs: 800,
    })
    expect(turnUsageLabel(value)).toContain('耗时 57.3s，其中工具 40s，首 token 0.8s')
    expect(turnUsageLabel(stats())).toBe('')
    expect(turnUsageLabel(undefined)).toBe('')
  })
})

describe('turn heat', () => {
  test('按分位排名分 5 档，零占用为最浅档', () => {
    const levels = heatLevels([0, 10, 20, 30, 40, 50, 60])
    expect(levels[0]).toBe(1)
    expect(new Set(levels.slice(1)).size).toBeGreaterThanOrEqual(4)
    expect(levels[6]).toBe(5)
    expect(heatLabel(5)).toBe('用量高')
    expect(heatLabel(1)).toBe('用量低')
  })

  test('着色权重固定为服务端给的上下文占用（反馈8#07 去掉花费/上下文切换）', () => {
    expect(turnWeight(stats({ contextTokens: 700 }))).toBe(700)
    expect(turnWeight(undefined)).toBe(0)
  })
})
