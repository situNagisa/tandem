import type { ModelEffortLevel, ReasoningEffort } from '@tandem/protocol'
import { readRaw, writeRaw } from './storage'

/** 档位全集：只用于排序；某模型实际有哪些档位由服务端能力决定。 */
export const EFFORTS: ReasoningEffort[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export const EFFORT_LABEL: Record<ReasoningEffort, string> = {
  off: '关',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最高',
}

/** 档位名的规则：小写字母、数字、_、- 组成，以字母或数字开头，最长 32 个字符。 */
export const EFFORT_LEVEL_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/

/** 档位的显示名：官方名字用中文叫法，预设或新增的其它名字原样显示。 */
export function effortLabel(effort: ModelEffortLevel): string {
  return EFFORT_LABEL[effort as ReasoningEffort] ?? effort
}

/** 思考强度的简短后缀；关闭时不显示。 */
export function effortSuffix(effort: ModelEffortLevel | undefined): string {
  return effort && effort !== 'off' ? ` ${effortLabel(effort)}` : ''
}

/** 当前强度不在支持列表时，取档位距离最近的一项；列表为空表示不支持思考。 */
export function nearestEffort(
  supported: ModelEffortLevel[],
  current: ModelEffortLevel,
): ModelEffortLevel {
  if (supported.includes(current)) return current
  const index = EFFORTS.indexOf(current as ReasoningEffort)
  for (let distance = 1; distance < EFFORTS.length; distance++) {
    const lower = EFFORTS[index - distance]
    if (lower && supported.includes(lower)) return lower
    const higher = EFFORTS[index + distance]
    if (higher && supported.includes(higher)) return higher
  }
  return supported[0] ?? 'off'
}

const EFFORT_KEY = 'tandem.effort.v1'

/** 上次显式选择过的档位；没选过返回 undefined（按模型默认，不擅自发送）。 */
export function loadLastEffort(): ModelEffortLevel | undefined {
  const raw = readRaw(EFFORT_KEY)
  return raw && EFFORT_LEVEL_NAME.test(raw) ? raw : undefined
}

export function rememberEffort(effort: ModelEffortLevel): void {
  writeRaw(EFFORT_KEY, effort)
}
