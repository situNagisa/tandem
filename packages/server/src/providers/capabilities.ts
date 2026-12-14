// 模型能力推断：思考强度按 分组覆盖 > 官方模型表 > provider 字段 > 内置表 取（MODEL-27）。
// 思考强度的档位、厂商叫法与请求参数映射都集中在能力表里；上下文长度与单次输出上限只由 model/ 的入口解析，
// 来源依次是分组设置、官方模型表、LiteLLM（MODEL-17/23/34）。
import type {
  ModelCapabilities,
  ModelInfo,
  ProviderKind,
  ReasoningEffort,
} from '@tandem/protocol';
import {
  contextWindowFor,
  effortProtocolFor,
  inheritedContextWindowFor,
  inheritedOutputLimitFor,
  NARROW_CONTEXT_WINDOW,
  officialEffortsFor,
  priceFor,
  outputLimitFor,
} from '../model/index.js';

/** extended thinking（4.5 及以前）：厂商只有 token 预算，没有档位名。 */
const ANTHROPIC_EFFORTS: ReasoningEffort[] = ['off', 'low', 'medium', 'high', 'max'];
/** adaptive thinking（4.7 及以后）：档位走 output_config.effort，没有 token 预算。 */
const ADAPTIVE_EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
/** o 系列：low/medium/high；gpt-5 及以后另有 minimal。 */
const OPENAI_REASONING: ReasoningEffort[] = ['low', 'medium', 'high'];
const OPENAI_MINIMAL: ReasoningEffort[] = ['minimal', 'low', 'medium', 'high'];
const GEMINI_EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high'];
const GROK_MINI: ReasoningEffort[] = ['low', 'high'];
const GROK_REASONING: ReasoningEffort[] = ['low', 'medium', 'high'];

const LABELS = {
  anthropic: {
    off: '关',
    low: '低 · 2K',
    medium: '中 · 8K',
    high: '高 · 16K',
    max: '最高 · 32K',
  } satisfies Partial<Record<ReasoningEffort, string>>,
  anthropicAdaptive: {
    off: '关',
    low: '低 · low',
    medium: '中 · medium',
    high: '高 · high',
    xhigh: '超高 · xhigh',
    max: '最高 · max',
  } satisfies Partial<Record<ReasoningEffort, string>>,
  openai: {
    minimal: '极低 · minimal',
    low: '低 · low',
    medium: '中 · medium',
    high: '高 · high',
  } satisfies Partial<Record<ReasoningEffort, string>>,
  openaiReasoning: {
    low: '低 · low',
    medium: '中 · medium',
    high: '高 · high',
  } satisfies Partial<Record<ReasoningEffort, string>>,
  grokMini: {
    low: '低 · low',
    high: '高 · high',
  } satisfies Partial<Record<ReasoningEffort, string>>,
  gemini: {
    low: '低 · low',
    medium: '中 · medium',
    high: '高 · high',
  } satisfies Partial<Record<ReasoningEffort, string>>,
} as const;

/** 无法确定能力时，按 provider 的默认档位展示。 */
export function defaultEffortsForKind(kind: ProviderKind): ReasoningEffort[] {
  if (kind === 'anthropic') return [...ANTHROPIC_EFFORTS];
  if (kind === 'openai' || kind === 'gemini' || kind === 'openai-compatible' || kind === 'tandem-gateway') {
    return [...OPENAI_REASONING];
  }
  return [...OPENAI_REASONING];
}

export function providerEffortsFor(kind: ProviderKind): ReasoningEffort[] {
  return defaultEffortsForKind(kind);
}

/** 模型 id → 厂商档位与请求映射风格。只按模型 id 本身判断，与 provider 种类无关。 */
type EffortStyle =
  | 'anthropic'
  | 'anthropic-adaptive'
  | 'openai-minimal'
  | 'openai-reasoning'
  | 'gemini'
  | 'grok-mini'
  | 'grok'
  | 'none';

const CLAUDE_MODEL =
  /claude-(?:(opus|sonnet|haiku|fable|mythos)-(\d+)(?:[-.](\d{1,2}))?|(\d)(?:[-.](\d{1,2}))?-(opus|sonnet|haiku|fable|mythos))(?!\d)/;

/**
 * 解析 Claude 型号的家族与版本：`claude-opus-4-5-20251101`、`claude-3-5-sonnet-20241022`、
 * `us.anthropic.claude-sonnet-5-5-v1:0` 都能识别；未来版本号不需要改表。
 */
export function parseClaudeModel(
  model: string,
): { family: string; major: number; minor: number } | undefined {
  const match = model.toLowerCase().match(CLAUDE_MODEL);
  if (!match) return undefined;
  if (match[1]) return { family: match[1], major: Number(match[2]), minor: Number(match[3] ?? 0) };
  return { family: match[6]!, major: Number(match[4]), minor: Number(match[5] ?? 0) };
}

/**
 * Claude 的思考协议：4.7 及以后只接受 adaptive（档位走 output_config.effort，不接受 budget_tokens）；
 * 4.6 及以前用 extended thinking 的 budget_tokens。非 Claude 或 3.7 之前的型号返回 undefined。
 */
export function claudeThinkingMode(model: string): 'adaptive' | 'manual' | undefined {
  const claude = parseClaudeModel(model);
  if (!claude) return undefined;
  if (claude.major > 4 || (claude.major === 4 && claude.minor >= 7)) return 'adaptive';
  if (claude.major >= 4 || (claude.major === 3 && claude.minor === 7)) return 'manual';
  return undefined;
}

/**
 * adaptive 型号是否支持 `thinking: { type: "disabled" }`（官方按型号不同）。
 * 不支持关闭的型号（Opus 5.5、Sonnet 5.5、Fable/Mythos 5.x）菜单不提供「关」。
 */
export function adaptiveCanDisable(model: string): boolean {
  const claude = parseClaudeModel(model);
  if (!claude) return false;
  const { family, major, minor } = claude;
  if (family === 'opus' || family === 'sonnet') {
    if (major === 4) return true;
    if (major === 5) return minor < 5;
    return false;
  }
  if (family === 'haiku') return major >= 4;
  return false;
}

/** adaptive 型号实际支持的 effort 档位（官方型号表；未知新代际按全部五档）。 */
export function adaptiveEfforts(model: string): ReasoningEffort[] {
  const claude = parseClaudeModel(model);
  // Sonnet 4.6 只有 low/medium/high/max，没有 xhigh
  if (claude && claude.family === 'sonnet' && claude.major === 4 && claude.minor === 6) {
    return ADAPTIVE_EFFORTS.filter((effort) => effort !== 'xhigh');
  }
  return [...ADAPTIVE_EFFORTS];
}

/** 未显式选择时的官方默认 effort：Opus 5.5 / Haiku 5.5 为 medium，其余为 high。 */
export function adaptiveDefaultEffort(model: string): ReasoningEffort {
  const claude = parseClaudeModel(model);
  if (claude && (claude.family === 'opus' || claude.family === 'haiku') && claude.major === 5 && claude.minor >= 5) {
    return 'medium';
  }
  return 'high';
}

function styleFor(kind: ProviderKind, model: string): EffortStyle {
  const effectiveKind: ProviderKind = kind === 'tandem-gateway' ? 'openai-compatible' : kind;
  const id = model.toLowerCase();
  const claudeMode = claudeThinkingMode(id);
  if (effectiveKind === 'anthropic') {
    if (claudeMode === 'adaptive') return 'anthropic-adaptive';
    return claudeMode ? 'anthropic' : 'none';
  }
  if (claudeMode) return 'openai-reasoning';
  const gpt = id.match(/^gpt-(\d+)(?:[-.]|$)/);
  if (gpt) return Number(gpt[1]) >= 5 ? 'openai-minimal' : 'none';
  if (/^o[1-9](?:[-.]|$)/.test(id)) return 'openai-reasoning';
  if (/^grok-3-mini(?:[-.]|$)/.test(id)) return 'grok-mini';
  if (/^grok-(?:4|3)(?:[-.]|$)/.test(id)) return /^grok-4/.test(id) ? 'grok' : 'none';
  if (effectiveKind === 'gemini' && /^gemini-(?:2\.5|3)/.test(id)) return 'gemini';
  return 'none';
}

function labelFor(style: EffortStyle): Partial<Record<ReasoningEffort, string>> | undefined {
  switch (style) {
    case 'anthropic':
      return { ...LABELS.anthropic };
    case 'anthropic-adaptive':
      return { ...LABELS.anthropicAdaptive };
    case 'openai-minimal':
      return { ...LABELS.openai };
    case 'openai-reasoning':
      return { ...LABELS.openaiReasoning };
    case 'gemini':
      return { ...LABELS.gemini };
    case 'grok-mini':
      return { ...LABELS.grokMini };
    case 'grok':
      return { ...LABELS.openaiReasoning };
    default:
      return undefined;
  }
}

function effortsFor(style: EffortStyle, model: string): ReasoningEffort[] {
  switch (style) {
    case 'anthropic':
      return [...ANTHROPIC_EFFORTS];
    case 'anthropic-adaptive': {
      const efforts = adaptiveEfforts(model);
      return adaptiveCanDisable(model) ? ['off', ...efforts] : efforts;
    }
    case 'openai-minimal':
      return [...OPENAI_MINIMAL];
    case 'openai-reasoning':
    case 'grok':
      return [...OPENAI_REASONING];
    case 'gemini':
      return [...GEMINI_EFFORTS];
    case 'grok-mini':
      return [...GROK_MINI];
    default:
      return [];
  }
}

export function builtinCapabilities(kind: ProviderKind, model: string): ModelCapabilities {
  const style = styleFor(kind, model);
  const caps: ModelCapabilities = { efforts: effortsFor(style, model) };
  const labels = labelFor(style);
  if (labels) caps.effortLabels = labels;
  if (style === 'anthropic') caps.defaultEffort = 'off';
  if (style === 'anthropic-adaptive') caps.defaultEffort = adaptiveDefaultEffort(model);
  // OpenAI 兼容协议访问 Claude 时，思考强度只能走 reasoning_effort，生效与否由中转决定。
  if (style === 'openai-reasoning' && claudeThinkingMode(model)) {
    caps.effortNote = '经 OpenAI 兼容协议，由中转决定是否生效';
  }
  return caps;
}

/** 账号/分组的覆盖支持精确模型名与最长前缀（如 gpt-5）。 */
export function overrideFor(
  overrides: Record<string, ModelCapabilities> | undefined,
  model: string,
): ModelCapabilities | undefined {
  if (!overrides) return undefined;
  if (overrides[model]) return overrides[model];
  const key = Object.keys(overrides)
    .filter((prefix) => prefix && model.startsWith(prefix))
    .sort((a, b) => b.length - a.length)[0];
  return key ? overrides[key] : undefined;
}

/** 官方模型表里这个模型在当前协议下的档位（MODEL-27/28）；官方没有收录时没有。 */
function officialCapabilities(kind: ProviderKind, model: string): ModelCapabilities | undefined {
  const protocol = effortProtocolFor(kind);
  if (!protocol) return undefined;
  const spec = officialEffortsFor(model, protocol);
  if (!spec) return undefined;
  return {
    efforts: [...spec.levels],
    ...(spec.defaultEffort ? { defaultEffort: spec.defaultEffort } : {}),
  };
}

/**
 * 把能力写进 ModelInfo：思考档位按 分组覆盖 > 官方模型表 > provider 字段 > 内置表（MODEL-27）。
 * 官方档位不带 effortLabels；efforts 为空数组表示明确不支持思考，缺省表示未知。
 * 单次输出上限与上下文长度只来自分组设置、官方模型表或 LiteLLM（输出上限还有两处都没有公布时的全局默认值），
 * 与思考档位无关（MODEL-17/20/23/34）。
 */
export function applyModelCapabilities(
  info: ModelInfo,
  kind: ProviderKind,
  overrides?: Record<string, ModelCapabilities>,
  provider?: ModelCapabilities,
): ModelInfo {
  const builtin = builtinCapabilities(kind, info.id);
  const official = officialCapabilities(kind, info.id);
  const override = overrideFor(overrides, info.id);
  const efforts = override?.efforts ?? official?.efforts ?? provider?.efforts ?? builtin.efforts;
  if (efforts !== undefined) info.efforts = [...efforts];
  const labels = override?.effortLabels ?? provider?.effortLabels ?? builtin.effortLabels;
  if (labels !== undefined) info.effortLabels = { ...labels };
  const defaultEffort =
    override?.defaultEffort ?? official?.defaultEffort ?? provider?.defaultEffort ?? builtin.defaultEffort;
  if (defaultEffort !== undefined) info.defaultEffort = defaultEffort;
  const effortNote = override?.effortNote ?? provider?.effortNote ?? builtin.effortNote;
  if (effortNote !== undefined) info.effortNote = effortNote;
  // 上下文长度：分组设置（完全相同的模型名）> 官方模型表 > LiteLLM；都没有时不返回，界面显示「未知」（MODEL-23）。
  const contextWindow = contextWindowFor(info.id, overrides);
  if (contextWindow) {
    info.contextWindow = contextWindow.contextWindow;
    info.contextWindowSource = contextWindow.source;
    // 来源值超过 200K 才能选只用 200K；有分段价（官方或 LiteLLM）时带上阈值（MODEL-26）。
    if (contextWindow.contextWindow > NARROW_CONTEXT_WINDOW) {
      const threshold = priceFor(info.id)?.price.longPrompt?.threshold;
      info.longContext = threshold !== undefined ? { threshold } : {};
    } else delete info.longContext;
  } else {
    delete info.contextWindow;
    delete info.contextWindowSource;
    delete info.longContext;
  }
  const inheritedContext = inheritedContextWindowFor(info.id);
  if (inheritedContext) {
    info.inheritedContextWindow = inheritedContext.contextWindow;
    info.inheritedContextWindowSource = inheritedContext.source;
  } else {
    delete info.inheritedContextWindow;
    delete info.inheritedContextWindowSource;
  }
  // 单次输出上限：分组设置 > 官方模型表 > LiteLLM > 全局默认值；官方与 LiteLLM 里都没有这个模型、分组也没设置就不返回（MODEL-17/19）。
  const limit = outputLimitFor(info.id, overrides);
  if (limit) {
    info.maxOutputTokens = limit.maxOutputTokens;
    info.maxOutputTokensSource = limit.source;
  } else {
    delete info.maxOutputTokens;
    delete info.maxOutputTokensSource;
  }
  // 继承值：不含分组设置时生效的上限与来源（分组编辑的占位符用它）；官方与 LiteLLM 里都没有这个模型时不返回（MODEL-19）。
  const inherited = inheritedOutputLimitFor(info.id);
  if (inherited) {
    info.inheritedMaxOutputTokens = inherited.maxOutputTokens;
    info.inheritedMaxOutputTokensSource = inherited.source;
  } else {
    delete info.inheritedMaxOutputTokens;
    delete info.inheritedMaxOutputTokensSource;
  }
  return info;
}

/** 当前模型实际支持的档位（分组覆盖 > 官方模型表 > 内置表）；undefined 表示未知。 */
export function resolveEfforts(
  kind: ProviderKind,
  model: string,
  overrides?: Record<string, ModelCapabilities>,
): ReasoningEffort[] | undefined {
  const override = overrideFor(overrides, model);
  if (override?.efforts !== undefined) return override.efforts;
  const official = officialCapabilities(kind, model);
  if (official?.efforts !== undefined) return official.efforts;
  return builtinCapabilities(kind, model).efforts;
}

/**
 * OpenAI 兼容端点的 reasoning_effort 值。
 * 官方模型表收录了这个模型的 openai 档位时按原名发送（max / xhigh 不降成 high），不在档位里不发（MODEL-31）；
 * 没有官方档位时按能力表：明确列出该档位才发送，max / xhigh 不是 OpenAI 的档位，映射为 high。
 */
export function openaiReasoningEffort(
  kind: ProviderKind,
  model: string,
  effort: ReasoningEffort | undefined,
  overrides?: Record<string, ModelCapabilities>,
): string | undefined {
  if (!effort || effort === 'off') return undefined;
  // 分组里为这个模型设置了档位时以它为准（MODEL-27）；没有设置才看官方模型表。
  if (overrideFor(overrides, model)?.efforts === undefined) {
    const official = officialEffortsFor(model, 'openai');
    if (official) return official.levels.includes(effort) ? effort : undefined;
  }
  const supported = resolveEfforts(kind, model, overrides);
  if (!supported || !supported.includes(effort)) return undefined;
  return effort === 'max' || effort === 'xhigh' ? 'high' : effort;
}

/** Anthropic extended thinking 的 budget_tokens 预设（厂商只有预算，没有档位名）。 */
export const ANTHROPIC_THINKING_BUDGETS: Partial<Record<ReasoningEffort, number>> = {
  low: 2048,
  medium: 8192,
  high: 16384,
  max: 32000,
};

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
