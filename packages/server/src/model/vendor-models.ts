// 厂商只收自己的模型（MODEL-43）：厂商 id → 自有型号名的正则。厂商定价页上列出的第三方模型
// （如 MiniMax 页上的 DeepSeek-Flash）不匹配该厂商的正则，刷新时进 skipped。
import type { ModelPriceVendor } from '@tandem/protocol';

export const VENDOR_MODEL_PATTERNS: Record<string, RegExp> = {
  anthropic: /^claude-/,
  openai: /^(?:gpt-|o[1-9](?:[-.]|$)|chat-latest$|chatgpt-|codex-mini-latest$|davinci-|babbage-|computer-use-preview$)/,
  gemini: /^gemini-/,
  deepseek: /^deepseek-/,
  glm: /^glm-/,
  kimi: /^kimi-/,
  qwen: /^qwen/,
  minimax: /^minimax-/,
};

/** 刷新一个厂商：先确认它登记了自有型号名规则，再把不是它自己的型号挡掉（记进 skipped）。 */
export function keepOwnModels(
  vendor: ModelPriceVendor,
  rows: Array<{ model: string }>,
): { rows: Array<{ model: string }>; skipped: Array<{ text: string; reason: string }> } {
  const pattern = VENDOR_MODEL_PATTERNS[vendor.id];
  if (!pattern) throw new Error(`厂商「${vendor.id}」没有登记自有型号名规则`);
  const own: Array<{ model: string }> = [];
  const skipped: Array<{ text: string; reason: string }> = [];
  for (const row of rows) {
    if (pattern.test(row.model)) own.push(row);
    else skipped.push({ text: row.model, reason: `不是「${vendor.label}」的模型（厂商页上列出的第三方模型不收）` });
  }
  return { rows: own, skipped };
}
