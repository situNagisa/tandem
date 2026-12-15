// 模型能力下发：思考档位按 价格页选的预设（用户预设或「官方」）→ 官方模型表 → 上游模型列表声明 取（MODEL-27/32/46）；
// 上下文长度与单次输出上限只由 model/ 的入口解析（MODEL-17/23）。
import type { ModelCapabilities, ModelInfo, ProviderKind } from '@tandem/protocol';
import {
  contextWindowFor,
  effortProtocolFor,
  effortsFor,
  NARROW_CONTEXT_WINDOW,
  priceFor,
  outputLimitFor,
} from '../model/index.js';

/**
 * 把能力写进 ModelInfo（协议由 effortProtocolFor(kind) 得出）：
 * 预设 / 官方模型表给出档位时用它（列表第一项是 auto），显示名只来自用户预设，默认档 官方 ?? 上游声明；
 * 都没有时以上游声明为准；三处都没有就不返回 efforts 与 defaultEffort，界面不显示思考强度。
 * efforts 为空数组表示明确不支持思考，缺省表示未知。
 */
export function applyModelCapabilities(
  info: ModelInfo,
  kind: ProviderKind,
  provider?: ModelCapabilities,
): ModelInfo {
  const protocol = effortProtocolFor(kind);
  const options = protocol ? effortsFor(info.id, protocol) : undefined;
  const own = options && options.levels.length > 0 ? options : undefined;
  if (own) {
    info.efforts = [...own.levels];
    if (own.labels) info.effortLabels = { ...own.labels };
    else delete info.effortLabels;
    const defaultEffort = own.defaultEffort ?? provider?.defaultEffort;
    if (defaultEffort !== undefined) info.defaultEffort = defaultEffort;
    else delete info.defaultEffort;
  } else {
    if (provider?.efforts !== undefined) info.efforts = [...provider.efforts];
    else delete info.efforts;
    if (provider?.effortLabels !== undefined) info.effortLabels = { ...provider.effortLabels };
    else delete info.effortLabels;
    if (provider?.defaultEffort !== undefined) info.defaultEffort = provider.defaultEffort;
    else delete info.defaultEffort;
  }
  if (provider?.effortNote !== undefined) info.effortNote = provider.effortNote;
  else delete info.effortNote;
  // 上下文长度：手填 → 官方模型表 → LiteLLM → 内置演示表；都没有时不返回，界面显示「未知」（MODEL-23）。
  const contextWindow = contextWindowFor(info.id);
  if (contextWindow) {
    info.contextWindow = contextWindow.contextWindow;
    info.contextWindowSource = contextWindow.source;
    // 来源值超过 200K 才能选 200K；提示长度档带上阈值，时间段档带上标记（MODEL-26）。
    if (contextWindow.contextWindow > NARROW_CONTEXT_WINDOW) {
      const tiers = priceFor(info.id)?.price.tiers ?? [];
      const threshold = tiers.flatMap((tier) => (tier.kind === 'prompt' && tier.from > 0 ? [tier.from] : []))[0];
      info.longContext = {
        ...(threshold !== undefined ? { threshold } : {}),
        ...(tiers.some((tier) => tier.kind === 'time') ? { timeTiers: true as const } : {}),
      };
    } else delete info.longContext;
  } else {
    delete info.contextWindow;
    delete info.contextWindowSource;
    delete info.longContext;
  }
  // 单次输出上限：手填 → 官方模型表 → LiteLLM → 内置演示表；四处都没有就不返回（MODEL-17）。
  const limit = outputLimitFor(info.id);
  if (limit) {
    info.maxOutputTokens = limit.maxOutputTokens;
    info.maxOutputTokensSource = limit.source;
  } else {
    delete info.maxOutputTokens;
    delete info.maxOutputTokensSource;
  }
  return info;
}

/**
 * 历史回复里要原样带回的思考凭证：按上游家族决定字段名。
 * DeepSeek（OpenAI 兼容）要 reasoning_content；Gemini 3 要 tool_calls 的 thought_signature。
 * `upstreamModel` 是映射后的上游 id：会话里的模型名可能被用户改名或经模型映射转发。
 */
export function reasoningReplayFor(
  kind: ProviderKind,
  model: string,
  upstreamModel?: string,
): 'reasoning_content' | 'thought_signature' | undefined {
  if (kind === 'gemini') return 'thought_signature';
  if (kind !== 'openai' && kind !== 'openai-compatible') return undefined;
  const deepseek = [model, upstreamModel].some((name) => !!name && /deepseek/i.test(name));
  return deepseek ? 'reasoning_content' : undefined;
}
