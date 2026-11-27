// 输出上限：provider 的结束原因里哪些表示回复被上限截断，以及上游拒绝某个上限时的纠正。
import type { StoredProfile } from '../types.js';

// Anthropic 的 max_tokens / model_context_window_exceeded，OpenAI 兼容的 length。
const TRUNCATED_STOP_REASONS = new Set(['max_tokens', 'model_context_window_exceeded', 'length']);

export function truncatedByLimit(stopReason: string | undefined): boolean {
  return !!stopReason && TRUNCATED_STOP_REASONS.has(stopReason);
}

/**
 * 上游拒绝某个输出上限时改用多少：优先取错误体里「max_tokens: N > M」的 M（上游允许的最大值），
 * 解析不出就用当前值的一半。
 */
export function allowedMaxTokens(text: string, current: number): number {
  const explicit = /max_(?:completion_)?tokens[^\d>]{0,20}(\d[\d,_]*)\s*>\s*(\d[\d,_]*)/i.exec(text);
  if (explicit) {
    const allowed = Number(explicit[2]!.replace(/[,_]/g, ''));
    if (Number.isInteger(allowed) && allowed > 0) return allowed;
  }
  const numbers = [...text.matchAll(/\d[\d,_]*/g)]
    .map((match) => Number(match[0].replace(/[,_]/g, '')))
    .filter((value) => Number.isFinite(value) && value >= 1024);
  const allowed = numbers.find((value) => value < current);
  return allowed ?? Math.max(1, Math.floor(current / 2));
}

/**
 * 同一进程内被上游纠正过的输出上限（按 上游端点+模型 记住，不写盘、不改用户的设置）。
 * 之后同端点的请求直接用它，不再先挨一次 400；提示只在纠正发生那一次出。
 */
const correctedLimits = new Map<string, number>();
/** 纠正缓存的条目上限：避免长进程里按 端点+模型 无限增长。 */
const CORRECTED_LIMIT_CAP = 200;

export function correctedLimitKey(profile: StoredProfile, groupId: string | undefined, model: string): string {
  return [profile.kind, profile.baseUrl ?? '', groupId ?? '', model].join('|');
}

export function correctedLimitFor(key: string): number | undefined {
  return correctedLimits.get(key);
}

export function rememberCorrectedLimit(key: string, value: number): void {
  if (!correctedLimits.has(key) && correctedLimits.size >= CORRECTED_LIMIT_CAP) {
    const oldest = correctedLimits.keys().next().value;
    if (oldest !== undefined) correctedLimits.delete(oldest);
  }
  correctedLimits.set(key, value);
}

/** 测试用：清空纠正缓存。 */
export function resetCorrectedLimits(): void {
  correctedLimits.clear();
}
