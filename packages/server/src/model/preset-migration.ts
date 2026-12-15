// 预设迁移（MODEL-46）：升级后第一次载入时，按旧规则给官方模型表里已有的型号、每种协议选一份预设。
// 判断只看型号名与厂商，不依赖已删除的内置能力表；只做这一次，之后用户清掉或改掉的预设不会被重新选上。
import type { EffortProtocol } from '@tandem/protocol';

const CLAUDE_MODEL =
  /claude-(?:(?:opus|sonnet|haiku|fable|mythos)-(\d+)(?:[-.](\d{1,2}))?|(\d)(?:[-.](\d{1,2}))?-(?:opus|sonnet|haiku|fable|mythos))(?!\d)/;

/** Claude 型号的版本号（主、次）；认不出的 Claude（3.7 以前）返回 undefined。 */
function claudeVersion(model: string): { major: number; minor: number } | undefined {
  const match = CLAUDE_MODEL.exec(model);
  if (!match) return undefined;
  return match[1] !== undefined
    ? { major: Number(match[1]), minor: Number(match[2] ?? 0) }
    : { major: Number(match[3]), minor: Number(match[4] ?? 0) };
}

/** 旧规则认得的 Claude：4.7 及以后是 adaptive，3.7–4.6 是预算形状。 */
function claudeMode(model: string): 'adaptive' | 'budget' | undefined {
  const version = claudeVersion(model);
  if (!version) return undefined;
  if (version.major > 4 || (version.major === 4 && version.minor >= 7)) return 'adaptive';
  if (version.major >= 4 || (version.major === 3 && version.minor === 7)) return 'budget';
  return undefined;
}

/** 旧规则会给这个型号在这种协议下选的预设 id；不选时为 undefined。 */
export function presetForMigratedModel(model: string, protocol: EffortProtocol, vendorId: string): string | undefined {
  const id = model.toLowerCase();
  const claude = claudeMode(id);
  if (protocol === 'anthropic') {
    if (claude === 'adaptive') return 'anthropic-adaptive';
    return claude === 'budget' ? 'anthropic' : undefined;
  }
  if (claude) return 'openai-reasoning';
  const gpt = /^gpt-(\d+)(?:[-.]|$)/.exec(id);
  if (gpt) return Number(gpt[1]) >= 5 ? 'openai-minimal' : undefined;
  if (/^o[1-9](?:[-.]|$)/.test(id)) return 'openai-reasoning';
  if (/^grok-3-mini(?:[-.]|$)/.test(id)) return 'grok-mini';
  if (/^grok-4(?:[-.]|$)/.test(id)) return 'grok';
  // 旧规则要求账号种类是 gemini；迁移按协议做，用厂商代替这个条件。
  if (vendorId === 'gemini' && /^gemini-(?:2\.5|3)/.test(id)) return 'gemini';
  return undefined;
}
