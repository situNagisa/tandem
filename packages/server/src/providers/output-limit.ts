// 输出上限：provider 的结束原因里哪些表示回复被上限截断，以及上游拒绝某个上限时给出的最大值。

// Anthropic 的 max_tokens / model_context_window_exceeded，OpenAI 兼容的 length。
const TRUNCATED_STOP_REASONS = new Set(['max_tokens', 'model_context_window_exceeded', 'length']);

export function truncatedByLimit(stopReason: string | undefined): boolean {
  return !!stopReason && TRUNCATED_STOP_REASONS.has(stopReason);
}

/** 上游明确给出更小的最大值时的三种写法（MODEL-20）；没有给出最大值时不重试。 */
const EXPLICIT_LIMITS = [
  // Anthropic：max_tokens: 384000 > 128000, which is the maximum allowed number of output tokens for …
  /max_tokens:\s*\d[\d,_]*\s*>\s*(\d[\d,_]*),\s*which is the maximum allowed number of output tokens/i,
  // OpenAI：… supports at most 16384 completion tokens …
  /supports at most (\d[\d,_]*)\s+completion tokens/i,
  // DeepSeek：… the valid range of max_tokens is [1, 8192]
  /valid range of max_tokens is \[\s*1\s*,\s*(\d[\d,_]*)\s*\]/i,
];

/** 上游报错里明确给出的最大值；没有给出或不是正整数时返回 undefined。 */
export function correctionMaxTokens(text: string): number | undefined {
  for (const pattern of EXPLICIT_LIMITS) {
    const match = pattern.exec(text);
    if (!match) continue;
    const value = Number(match[1]!.replace(/[,_]/g, ''));
    if (Number.isInteger(value) && value > 0) return value;
  }
  return undefined;
}
