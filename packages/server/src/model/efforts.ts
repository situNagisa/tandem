// 思考档位的查询入口（MODEL-27/46）：选中的预设（用户预设或「官方」）→ 官方模型表；
// 官方模型表里没有这个型号就没有档位。产品不按型号名或协议猜档位。
import type {
  EffortProtocol,
  ModelEffortLevel,
  ModelEffortShape,
  ModelEffortSpec,
  ModelPriceCustomEfforts,
  ProviderKind,
} from '@tandem/protocol';
import { AUTO_EFFORT, OFFICIAL_PRESET_ID } from '@tandem/protocol';
import { customEntryFor, findEntry } from './lookup.js';
import { presetById, presetFitsProtocol } from './presets.js';

/** 官方模型表里这个模型名在该协议下的思考档位；表里没有这个模型或没收录这个协议时没有。 */
export function officialEffortsFor(model: string, protocol: EffortProtocol): ModelEffortSpec | undefined {
  return findEntry(model)?.entry.efforts?.[protocol];
}

/** 价格页为这个模型在该协议下选的预设；表外型号没有。 */
export function customEffortsFor(model: string, protocol: EffortProtocol): ModelPriceCustomEfforts | undefined {
  return customEntryFor(model)?.efforts?.[protocol];
}

/** 协议规定的请求形状（MODEL-28）：Anthropic 兼容发在 output_config.effort，OpenAI 兼容发在 reasoning_effort。 */
export function protocolShape(protocol: EffortProtocol): ModelEffortShape {
  return protocol === 'anthropic' ? 'anthropic-adaptive' : 'openai';
}

/** 一个模型在一种协议下的档位。 */
export interface EffortOptions {
  /** 档位列表：auto 加上所选预设的档位；空数组 = 没有预设，官方模型表也没有收录。 */
  levels: ModelEffortLevel[];
  /** 已知是默认的档位：生效的是「官方」时官方写明的默认档（须仍在档位里）。 */
  defaultEffort?: ModelEffortLevel;
  /** 各档显示名，只来自用户预设。 */
  labels?: Partial<Record<ModelEffortLevel, string>>;
  /** 生效的预设：用户预设的 id 或「官方」。 */
  presetId?: string;
  shape?: ModelEffortShape;
  budgets?: Partial<Record<ModelEffortLevel, number>>;
  /** 选了用户预设。 */
  custom: boolean;
}

export function effortsFor(model: string, protocol: EffortProtocol): EffortOptions {
  const official = findEntry(model);
  if (!official) return { levels: [], custom: false };
  const ref = customEntryFor(model)?.efforts?.[protocol]?.presetId;
  const spec = official.entry.efforts?.[protocol];
  const chosen = ref && ref !== OFFICIAL_PRESET_ID ? presetById(ref) : undefined;
  // 选中的预设不存在或形状与协议不符（不应出现）：按「官方」处理。
  const preset = chosen && presetFitsProtocol(chosen, protocol) ? chosen : undefined;
  if (!preset && !spec) return { levels: [], custom: false };
  const base = preset ? preset.levels : (spec?.levels ?? []);
  const officialDefault =
    !preset && spec?.defaultEffort !== undefined && base.includes(spec.defaultEffort)
      ? spec.defaultEffort
      : undefined;
  return {
    levels: [AUTO_EFFORT, ...base],
    ...(officialDefault !== undefined ? { defaultEffort: officialDefault } : {}),
    ...(preset ? { labels: { ...preset.labels } } : {}),
    presetId: preset?.id ?? OFFICIAL_PRESET_ID,
    shape: preset?.shape ?? protocolShape(protocol),
    ...(preset?.budgets ? { budgets: { ...preset.budgets } } : {}),
    custom: !!preset,
  };
}

/** 这次要发的档位与请求形状。 */
export interface EffortSend {
  level: ModelEffortLevel;
  /** 预设给出的形状；只有上游声明的档位时没有。 */
  shape?: ModelEffortShape;
  /** 预算形状下这一档的 token 预算；预设里没有预算时为 1024。 */
  budget?: number;
}

/**
 * 这次要发的档位：会话选的（须在列表里）；auto 与没选都不发这个字段，由上游自己决定。
 * 档位列表为空（没有预设、官方模型表也没收录）时为 undefined，由调用方按上游声明处理。
 */
export function effortToSend(model: string, protocol: EffortProtocol, sessionEffort?: ModelEffortLevel): EffortSend | undefined {
  const options = effortsFor(model, protocol);
  if (sessionEffort === undefined || sessionEffort === AUTO_EFFORT || !options.levels.includes(sessionEffort)) {
    return undefined;
  }
  const shape = options.shape ?? protocolShape(protocol);
  if (shape !== 'anthropic-budget' || sessionEffort === 'off') return { level: sessionEffort, shape };
  // MODEL-47：预算形状下预设里没有预算的档位按 1024 token 发送。
  return { level: sessionEffort, shape, budget: options.budgets?.[sessionEffort] ?? 1024 };
}

/** 账号/分组协议对应的档位协议：Anthropic 兼容一种，其余 OpenAI 兼容各一种；demo 没有。 */
export function effortProtocolFor(kind: ProviderKind): EffortProtocol | undefined {
  if (kind === 'anthropic') return 'anthropic';
  if (kind === 'openai' || kind === 'openai-compatible' || kind === 'gemini' || kind === 'tandem-gateway') return 'openai';
  return undefined;
}
