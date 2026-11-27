// 输出上限：provider 的结束原因里哪些表示回复被上限截断。
// Anthropic 的 max_tokens / model_context_window_exceeded，OpenAI 兼容的 length。
const TRUNCATED_STOP_REASONS = new Set(['max_tokens', 'model_context_window_exceeded', 'length']);

export function truncatedByLimit(stopReason: string | undefined): boolean {
  return !!stopReason && TRUNCATED_STOP_REASONS.has(stopReason);
}
