// 思考档位的查询入口（MODEL-27/46）：手填（预设 / 新增档位 / 手填默认档）→ 官方模型表；
// 官方模型表里没有这个型号就没有手填值。产品不按型号名或协议猜档位。
import type {
  EffortProtocol,
  ModelEffortLevel,
  ModelEffortShape,
  ModelEffortSpec,
  ModelPriceCustomEfforts,
  ProviderKind,
} from '@tandem/protocol';
import { customEntryFor, findEntry } from './lookup.js';
import { presetById, presetFitsProtocol } from './presets.js';

/** 官方模型表里这个模型名在该协议下的思考档位；表里没有这个模型或没收录这个协议时没有。 */
export function officialEffortsFor(model: string, protocol: EffortProtocol): ModelEffortSpec | undefined {
  return findEntry(model)?.entry.efforts?.[protocol];
}

/** 价格页为这个模型在该协议下手填的思考档位内容；表外型号没有。 */
export function customEffortsFor(model: string, protocol: EffortProtocol): ModelPriceCustomEfforts | undefined {
  return customEntryFor(model)?.efforts?.[protocol];
}

/** 一个模型在一种协议下的档位。 */
export interface EffortOptions {
  /** 档位列表；空数组 = 手填与官方都没有给出档位。 */
  levels: ModelEffortLevel[];
  /** 显示用的默认档：手填默认档 ?? 官方默认档（须仍在 levels 里）。 */
  defaultEffort?: ModelEffortLevel;
  /** 手填默认档；发送时只有它会被当作会话没选时的档位。 */
  manualDefault?: ModelEffortLevel;
  /** 各档显示名，只来自预设。 */
  labels?: Partial<Record<ModelEffortLevel, string>>;
  presetId?: string;
  shape?: ModelEffortShape;
  budgets?: Partial<Record<ModelEffortLevel, number>>;
  /** 选了预设、新增了档位，或手填默认档与官方默认档不同。 */
  custom: boolean;
}

export function effortsFor(model: string, protocol: EffortProtocol): EffortOptions {
  const official = findEntry(model);
  if (!official) return { levels: [], custom: false };
  const custom = customEntryFor(model)?.efforts?.[protocol];
  const spec = official.entry.efforts?.[protocol];
  const added = custom?.addedLevels ?? [];
  const chosen = custom?.presetId ? presetById(custom.presetId) : undefined;
  // 预设 id 指向不存在的预设，或形状与协议不符（不应出现）：按没选处理。
  const preset = chosen && presetFitsProtocol(chosen, protocol) ? chosen : undefined;
  const base: ModelEffortLevel[] = preset ? preset.levels : spec?.levels ?? [];
  const levels = [...base, ...added.filter((level) => !base.includes(level))];
  const manualDefault =
    custom?.defaultEffort !== undefined && levels.includes(custom.defaultEffort) ? custom.defaultEffort : undefined;
  const officialDefault =
    spec?.defaultEffort !== undefined && levels.includes(spec.defaultEffort) ? spec.defaultEffort : undefined;
  const defaultEffort = manualDefault ?? officialDefault;
  return {
    levels,
    ...(defaultEffort !== undefined ? { defaultEffort } : {}),
    ...(manualDefault !== undefined ? { manualDefault } : {}),
    ...(preset ? { labels: { ...preset.labels }, presetId: preset.id, shape: preset.shape } : {}),
    ...(preset?.budgets ? { budgets: { ...preset.budgets } } : {}),
    custom: !!preset || added.length > 0 || (manualDefault !== undefined && manualDefault !== spec?.defaultEffort),
  };
}

/** 这次要发的档位与请求形状。 */
export interface EffortSend {
  level: ModelEffortLevel;
  shape?: ModelEffortShape;
  /** 预算形状下这一档的 token 预算；新增档位没有预算时为 1024。 */
  budget?: number;
}

/**
 * 这次要发的档位：会话选的（须在列表里）→ 手填默认档（须在列表里）→ undefined（不发）。
 * 档位列表为空（手填与官方都没有）时为 undefined，由调用方按上游声明处理。
 */
export function effortToSend(model: string, protocol: EffortProtocol, sessionEffort?: ModelEffortLevel): EffortSend | undefined {
  const options = effortsFor(model, protocol);
  const level = [sessionEffort, options.manualDefault].find(
    (item): item is ModelEffortLevel => item !== undefined && options.levels.includes(item),
  );
  if (level === undefined) return undefined;
  if (options.shape !== 'anthropic-budget' || level === 'off') return { level, ...(options.shape ? { shape: options.shape } : {}) };
  // MODEL-47：预算形状下新增的档位没有预算时按 1024 token 发送。
  return { level, shape: options.shape, budget: options.budgets?.[level] ?? 1024 };
}

/** 账号/分组协议对应的档位协议：Anthropic 兼容一种，其余 OpenAI 兼容各一种；demo 没有。 */
export function effortProtocolFor(kind: ProviderKind): EffortProtocol | undefined {
  if (kind === 'anthropic') return 'anthropic';
  if (kind === 'openai' || kind === 'openai-compatible' || kind === 'gemini' || kind === 'tandem-gateway') return 'openai';
  return undefined;
}

