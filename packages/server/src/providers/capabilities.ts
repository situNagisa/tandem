// 模型能力推断：优先用 provider 返回的字段，其次按模型 id 前缀查内置表，最后叠加账号/分组的手动覆盖。
// 思考强度的档位、厂商叫法与请求参数映射都集中在能力表里（反馈 #7-05）。
import type {
  LongContextCapability,
  ModelCapabilities,
  ModelInfo,
  ProviderKind,
  ReasoningEffort,
} from '@tandem/protocol';
import { assertNoSilentDefault } from '../strict.js';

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

/** 1M 上下文的 beta 头；只有 4.6 一代（Opus 4.6 / Sonnet 4.6）需要，按 Claude Code 的 [1m] 变体实现。 */
export const CONTEXT_1M_BETA = 'context-1m-2025-08-07';

/**
 * Claude 型号的长上下文能力（官方当前文档）：
 * - 原生 1M（默认即 1M，无 beta）：Opus 4.7+、Sonnet 5+、Haiku 5.5+、Fable/Mythos 5+；
 * - Opus 4.6 / Sonnet 4.6：支持 1M，但要 `[1m]` 变体/`context-1m-2025-08-07` beta，默认 200K；
 * - Sonnet 4.5 及更早：只有 200K（1M beta 已于 2026-04-30 退役）。
 * 非 Claude 型号返回 undefined。
 */
export function claudeLongContext(model: string): LongContextCapability | undefined {
  const claude = parseClaudeModel(model);
  if (!claude) return undefined;
  const { family, major, minor } = claude;
  const native =
    (family === 'sonnet' && major >= 5) ||
    (family === 'opus' && (major > 4 || (major === 4 && minor >= 7))) ||
    (family === 'haiku' && (major > 5 || (major === 5 && minor >= 5))) ||
    ((family === 'fable' || family === 'mythos') && major >= 5);
  if (native) return { default: true };
  if ((family === 'sonnet' || family === 'opus') && major === 4 && minor === 6) {
    // 显式带 [1m] 的旧别名按已选 1M 处理
    return { default: /\[1m\]\s*$/.test(model.trim().toLowerCase()), beta: CONTEXT_1M_BETA };
  }
  return undefined;
}

/** 上下文提示：Haiku 5.5 超 100K 提示价更高；经 OpenAI 兼容协议访问 Claude 时 1M 由中转决定。 */
function contextNoteFor(model: string, kind: ProviderKind, longContext: LongContextCapability | undefined): string | undefined {
  const claude = parseClaudeModel(model);
  if (!claude || !longContext) return undefined;
  const notes: string[] = [];
  if (claude.family === 'haiku' && (claude.major > 5 || (claude.major === 5 && claude.minor >= 5))) {
    notes.push('Haiku 5.5 超过 100K token 的提示按更高价格计费');
  }
  if (kind !== 'anthropic') {
    notes.push('经 OpenAI 兼容协议，1M 是否生效由中转决定');
  }
  return notes.length ? notes.join('；') : undefined;
}

/** 按用户选择换算实际窗口：1M 开关只影响本地预算；缺省按型号能力。 */
export function contextWindowWithChoice(
  base: number,
  longContext: LongContextCapability | undefined,
  choice: boolean | undefined,
): number {
  if (!longContext) return base;
  if (choice === true) return Math.max(base, 1_000_000);
  if (choice === false) return Math.min(base, 200_000);
  return longContext.default ? Math.max(base, 1_000_000) : base;
}

/** 当前协议下该型号的长上下文能力（账号覆盖 > 内置表）。 */
export function longContextFor(
  kind: ProviderKind,
  model: string,
  overrides?: Record<string, ModelCapabilities>,
): LongContextCapability | undefined {
  const override = overrideFor(overrides, model);
  if (override?.longContext !== undefined) return override.longContext;
  return builtinCapabilities(kind, model).longContext;
}

/** 上下文提示（账号覆盖 > 内置表）。 */
export function contextNoteOf(
  kind: ProviderKind,
  model: string,
  overrides?: Record<string, ModelCapabilities>,
): string | undefined {
  const override = overrideFor(overrides, model);
  if (override?.contextNote !== undefined) return override.contextNote;
  return builtinCapabilities(kind, model).contextNote;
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

  const id = model.toLowerCase();
  const claude = /^claude-/.test(id);
  // 上下文上限按模型 id 前缀推断（与 provider 无关）；Claude 的 1M 能力单独标记
  if (claude) {
    const longContext = claudeLongContext(model);
    // beta 头只有 Anthropic 协议能发；其它协议按 200K 保守默认，仍可手动切 1M（由中转决定）。
    const effective =
      longContext && kind !== 'anthropic' ? { default: false } : longContext;
    caps.contextWindow = effective?.default ? 1_000_000 : 200_000;
    if (effective) {
      caps.longContext = effective;
      const note = contextNoteFor(model, kind, effective);
      if (note) caps.contextNote = note;
    }
  } else if (/^gpt-5/.test(id)) caps.contextWindow = 400_000;
  else if (/^gpt-6/.test(id)) caps.contextWindow = 500_000;
  else if (/^gpt-4\.1/.test(id)) caps.contextWindow = 1_000_000;
  else if (/^gpt-4o/.test(id)) caps.contextWindow = 128_000;
  else if (/^o[1-9]/.test(id)) caps.contextWindow = 200_000;
  else if (/^(?:grok-3|grok-4)/.test(id)) caps.contextWindow = 256_000;
  else if (/^gemini-/.test(id)) caps.contextWindow = 1_048_576;
  else if (/^deepseek-/.test(id)) caps.contextWindow = 128_000;
  else if (/^qwen/.test(id)) caps.contextWindow = 131_072;
  else if (/^(?:moonshot|kimi)-/.test(id)) caps.contextWindow = 262_144;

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

/**
 * 把能力写进 ModelInfo：覆盖 > provider 字段 > 内置表。
 * efforts 为空数组表示明确不支持思考，缺省表示未知。
 */
export function applyModelCapabilities(
  info: ModelInfo,
  kind: ProviderKind,
  overrides?: Record<string, ModelCapabilities>,
  provider?: ModelCapabilities,
  /** 映射后的上游 id：官方表按它兜底查（见 maxOutputTokensFor）。 */
  upstreamModel?: string,
): ModelInfo {
  const builtin = builtinCapabilities(kind, info.id);
  const override = overrideFor(overrides, info.id);
  const efforts = override?.efforts ?? provider?.efforts ?? builtin.efforts;
  if (efforts !== undefined) info.efforts = [...efforts];
  const labels = override?.effortLabels ?? provider?.effortLabels ?? builtin.effortLabels;
  if (labels !== undefined) info.effortLabels = { ...labels };
  const defaultEffort = override?.defaultEffort ?? provider?.defaultEffort ?? builtin.defaultEffort;
  if (defaultEffort !== undefined) info.defaultEffort = defaultEffort;
  const effortNote = override?.effortNote ?? provider?.effortNote ?? builtin.effortNote;
  if (effortNote !== undefined) info.effortNote = effortNote;
  const contextWindow =
    override?.contextWindow ??
    info.contextWindow ??
    provider?.contextWindow ??
    builtin.contextWindow;
  if (contextWindow !== undefined) info.contextWindow = contextWindow;
  const longContext = override?.longContext ?? provider?.longContext ?? builtin.longContext;
  if (longContext !== undefined) {
    // provider 明确给出更小窗口时按该窗口作默认，但仍保留手动切 1M 的选项
    info.longContext =
      contextWindow !== undefined
        ? { ...longContext, default: longContext.default && contextWindow >= 1_000_000 }
        : { ...longContext };
  }
  const contextNote = override?.contextNote ?? provider?.contextNote ?? builtin.contextNote;
  if (contextNote !== undefined) info.contextNote = contextNote;
  // 单次输出上限：覆盖 > provider 上报 > 官方表 > 默认值；与思考档位无关（MODEL-17/20）。
  const limit = maxOutputTokensFor(kind, info.id, overrides, info.maxOutputTokens, upstreamModel);
  info.maxOutputTokens = limit.maxOutputTokens;
  info.maxOutputTokensSource = limit.source;
  return info;
}

/** 当前模型实际支持的档位（账号覆盖 > provider 字段 > 内置表）；undefined 表示未知。 */
export function resolveEfforts(
  kind: ProviderKind,
  model: string,
  overrides?: Record<string, ModelCapabilities>,
): ReasoningEffort[] | undefined {
  const override = overrideFor(overrides, model);
  if (override?.efforts !== undefined) return override.efforts;
  return builtinCapabilities(kind, model).efforts;
}

/**
 * OpenAI 兼容端点的 reasoning_effort 值。
 * 能力表明确列出该档位才发送；max / xhigh 不是 OpenAI 的档位，映射为 high。
 */
export function openaiReasoningEffort(
  kind: ProviderKind,
  model: string,
  effort: ReasoningEffort | undefined,
  overrides?: Record<string, ModelCapabilities>,
): string | undefined {
  if (!effort || effort === 'off') return undefined;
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

/** 官方没有给出输出上限的型号使用的保守默认值（MODEL-17）。 */
// 表外型号的保守默认值：取一个多数上游都能接受的值，真实上限由上游 400 纠正后记住
// （providers/output-limit.ts）。太小会让长回答被截断，太大只会多一次 400 重试。
export const DEFAULT_MAX_OUTPUT_TOKENS = 32_768;

/**
 * Claude 型号的官方单次输出上限（2026-11-27 platform.claude.com 的 Max output）。
 * 所有思考档位使用同一个值（MODEL-20）；表里没有的型号回落到保守默认值。
 */
function officialMaxOutputTokens(model: string): number | undefined {
  // DeepSeek V4 系列（含 legacy 名 deepseek-chat / deepseek-reasoner，官方说明它们由 V4.1-Flash 承接）：
  // 最大输出 384K、上下文 1M（api-docs.deepseek.com/quick_start/pricing，2026-11-27）。
  if (/^deepseek/i.test(model.trim())) return 384_000;
  const claude = parseClaudeModel(model);
  if (!claude) return undefined;
  const { family, major, minor } = claude;
  if (family === 'fable' || family === 'mythos') return major >= 5 ? 128_000 : undefined;
  if (major < 4) return undefined;
  if (family === 'opus') {
    if (major >= 5) return 128_000;
    if (minor >= 6) return 128_000;
    if (minor === 5) return 64_000;
    if (minor <= 1) return 32_000;
    return undefined;
  }
  if (family === 'sonnet') {
    if (major >= 5 || minor >= 6) return 128_000;
    return 64_000;
  }
  if (family === 'haiku') {
    if (major >= 5) return 128_000;
    if (minor >= 5) return 64_000;
    return undefined;
  }
  return undefined;
}

export type MaxOutputTokensSource = 'override' | 'provider' | 'official' | 'default';

/**
 * 单次输出上限与来源（MODEL-17/18）：账号/分组覆盖 > 上游模型列表上报 > 官方表 > 保守默认值。
 * 与思考档位无关（MODEL-20）。
 */
export function maxOutputTokensFor(
  kind: ProviderKind,
  model: string,
  overrides?: Record<string, ModelCapabilities>,
  providerMax?: number,
  /**
   * 映射后的上游 id（见 MODEL-13）。中转后的真实型号由上游决定能力，例如会话里的
   * deepseek-v4-pro 实际跑的是 claude-opus-4-8，官方上限要按上游 id 查。
   */
  upstreamModel?: string,
): { maxOutputTokens: number; source: MaxOutputTokensSource } {
  const override = overrideFor(overrides, model)?.maxOutputTokens;
  if (typeof override === 'number' && Number.isInteger(override) && override > 0) {
    return { maxOutputTokens: override, source: 'override' };
  }
  if (typeof providerMax === 'number' && Number.isInteger(providerMax) && providerMax > 0) {
    return { maxOutputTokens: providerMax, source: 'provider' };
  }
  // 映射过就以「上游真实型号」为准：会话里的名字只是个标签（如 deepseek-v4-pro 实际跑 claude-opus-4-8，
  // 真实上限是后者的 128K）。上游 id 查不到时才回退到模型名自己的官方值。
  const official =
    upstreamModel && upstreamModel !== model
      ? (officialMaxOutputTokens(upstreamModel) ?? officialMaxOutputTokens(model))
      : officialMaxOutputTokens(model);
  if (official !== undefined) return { maxOutputTokens: official, source: 'official' };
  // 映射过的模型查不到 → 上游真实型号未知，能力无从判断：不静默用默认值（P23）。
  // 没映射的未知型号是规格写明的例外（MODEL-17：保守默认并标来源），照旧放行。
  if (upstreamModel && upstreamModel !== model) {
    assertNoSilentDefault('映射后的模型查不到输出上限', { model, upstreamModel, kind });
  }
  return { maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS, source: 'default' };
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
