// 输出上限：provider 的结束原因里哪些表示回复被上限截断，以及上游拒绝某个上限时给出的最大值。

// Anthropic 的 max_tokens / model_context_window_exceeded，OpenAI 兼容的 length。
const TRUNCATED_STOP_REASONS = new Set(['max_tokens', 'model_context_window_exceeded', 'length']);

export function truncatedByLimit(stopReason: string | undefined): boolean {
  return !!stopReason && TRUNCATED_STOP_REASONS.has(stopReason);
}

/** 上游报错的一种写法；第 1 个捕获组 = 上游给出的最大值。 */
export interface UpstreamLimitRule {
  name: string;
  pattern: RegExp;
}

/** 上游明确给出更小的最大值时的写法（MODEL-20）；需要随上游的报错文案持续维护；没有给出最大值时不重试。 */
export const UPSTREAM_LIMIT_RULES: readonly UpstreamLimitRule[] = [
  // Anthropic：max_tokens: 384000 > 128000, which is the maximum allowed number of output tokens for …
  {
    name: 'anthropic-max-tokens',
    pattern:
      /max_tokens:\s*\d[\d,_]*\s*>\s*(\d[\d,_]*),\s*which is the maximum allowed number of output tokens/i,
  },
  // OpenAI：… supports at most 16384 completion tokens …
  { name: 'openai-completion-tokens', pattern: /supports at most (\d[\d,_]*)\s+completion tokens/i },
  // DeepSeek：… the valid range of max_tokens is [1, 8192]
  { name: 'deepseek-valid-range', pattern: /valid range of max_tokens is \[\s*1\s*,\s*(\d[\d,_]*)\s*\]/i },
];

/** 上游报错里明确给出的最大值与命中的规则名；没有给出或不是正整数时返回 undefined。 */
export function correctionMaxTokens(text: string): { name: string; maxTokens: number } | undefined {
  for (const rule of UPSTREAM_LIMIT_RULES) {
    const match = rule.pattern.exec(text);
    if (!match) continue;
    const value = Number(match[1]!.replace(/[,_]/g, ''));
    if (Number.isInteger(value) && value > 0) return { name: rule.name, maxTokens: value };
  }
  return undefined;
}
