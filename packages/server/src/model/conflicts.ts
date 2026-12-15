// 刷新预览里的冲突（MODEL-41）：只列这次刷新里远端值变了的手填格，每格最多一条。
import type {
  EffortProtocol,
  LitellmEntry,
  ModelEffortLevel,
  ModelPriceChoice,
  ModelPriceConflict,
  ModelPriceCustomEntry,
  ModelPriceCustomTable,
  ModelPriceEntry,
  ModelValueField,
} from '@tandem/protocol';
import { customTable } from './custom.js';
import { effortsFor } from './efforts.js';
import { PRICE_FIELDS, stableJson } from './fields.js';
import { findEntry, litellmEntryFor } from './lookup.js';
import { presetById, presetFitsProtocol } from './presets.js';
import { currentTable } from './store.js';

export interface RemoteValue {
  value?: number | ModelEffortLevel;
  source: 'official' | 'litellm';
}

type ConflictCell = ModelPriceConflict['cell'];

const PROTOCOLS: EffortProtocol[] = ['anthropic', 'openai'];
const LIMIT_FIELDS = ['maxOutputTokens', 'contextWindow'] as const;

function cellKey(model: string, cell: ConflictCell): string {
  return stableJson({ model, cell });
}

/** 写入后这一格会生效的远端值：官方条目有这一格取官方，否则取 LiteLLM 副本；都没有则没有值。 */
function remoteValue(entry: ModelPriceEntry | undefined, litellm: LitellmEntry | undefined, cell: ConflictCell): RemoteValue | undefined {
  if ('effort' in cell) {
    const value = entry?.efforts?.[cell.effort]?.defaultEffort;
    return value !== undefined ? { value, source: 'official' } : undefined;
  }
  const { field, tier } = cell;
  if (field === 'maxOutputTokens' || field === 'contextWindow') {
    if (entry?.[field] !== undefined) return { value: entry[field], source: 'official' };
    return litellm?.[field] !== undefined ? { value: litellm[field], source: 'litellm' } : undefined;
  }
  const officialTier = tier === undefined ? undefined : entry?.tiers?.find((item) => item.id === tier);
  const litellmTier = tier === undefined ? undefined : litellm?.tiers?.find((item) => item.id === tier);
  // 官方没有档位、LiteLLM 有档位时，基础档先取官方无分档单价（与取值链一致）。
  const official =
    tier === undefined
      ? entry?.[field]
      : officialTier
        ? officialTier.rates[field]
        : !entry?.tiers?.length && litellmTier?.from === 0
          ? entry?.[field]
          : undefined;
  if (official !== undefined) return { value: official, source: 'official' };
  // LiteLLM 的条目没有缓存写 1h 单价。
  const fromLitellm = tier === undefined ? (field === 'cacheWrite1h' ? undefined : litellm?.[field]) : litellmTier?.rates[field];
  return fromLitellm !== undefined ? { value: fromLitellm, source: 'litellm' } : undefined;
}

/** 这个条目上可能出现的数值格：最大输出、上下文长度，以及按价格结构给出的单价格。 */
function valueCells(entry: ModelPriceEntry, litellm: LitellmEntry | undefined): ConflictCell[] {
  const cells: ConflictCell[] = LIMIT_FIELDS.map((field) => ({ field }));
  const tiers = entry.tiers?.length ? entry.tiers : litellm?.tiers ?? [];
  if (tiers.length) {
    for (const tier of tiers) for (const field of PRICE_FIELDS) cells.push({ field, tier: tier.id });
  } else {
    for (const field of PRICE_FIELDS) cells.push({ field });
  }
  return cells;
}

function manualValue(entry: ModelPriceCustomEntry, cell: ConflictCell): number | undefined {
  if ('effort' in cell) return undefined;
  return cell.tier === undefined ? entry[cell.field] : entry.tiers?.[cell.tier]?.[cell.field as keyof typeof entry.tiers[string]];
}

/** 刷新前每一格会生效的远端值（拉 LiteLLM 之前算）：官方模型表现有值，官方没有这一格时取 LiteLLM 当前副本。 */
export function remoteValuesBefore(): Map<string, RemoteValue> {
  const out = new Map<string, RemoteValue>();
  for (const vendor of currentTable().vendors) {
    for (const entry of vendor.models) {
      const litellm = litellmEntryFor(entry.model);
      const cells: ConflictCell[] = [...valueCells(entry, litellm), ...PROTOCOLS.map((effort) => ({ effort, defaultEffort: true as const }))];
      for (const cell of cells) {
        const remote = remoteValue(entry, litellm, cell);
        if (remote) out.set(cellKey(entry.model, cell), remote);
      }
    }
  }
  return out;
}

/** 刷新后手填默认档可选的档位：官方收录的档位、新增档位与预设档位。 */
function selectableLevels(entry: ModelPriceEntry, manual: ModelPriceCustomEntry, protocol: EffortProtocol): ModelEffortLevel[] {
  const efforts = manual.efforts?.[protocol];
  const chosen = efforts?.presetId ? presetById(efforts.presetId) : undefined;
  const preset = chosen && presetFitsProtocol(chosen, protocol) ? chosen : undefined;
  return [...(entry.efforts?.[protocol]?.levels ?? []), ...(preset?.levels ?? []), ...(efforts?.addedLevels ?? [])];
}

/** 要写入的模型列表 → 冲突列表：数值格看远端值是否变了，手填默认档看官方默认档与可选档位。 */
export function previewConflicts(models: ModelPriceEntry[], before: Map<string, RemoteValue>): ModelPriceConflict[] {
  const custom = customTable();
  const conflicts: ModelPriceConflict[] = [];
  for (const entry of models) {
    const manual = custom.models[entry.model];
    if (!manual) continue;
    const litellm = litellmEntryFor(entry.model);
    for (const cell of valueCells(entry, litellm)) {
      const value = manualValue(manual, cell);
      if (value === undefined) continue;
      const remote = remoteValue(entry, litellm, cell);
      if (!remote || remote.value === value) continue;
      if (before.get(cellKey(entry.model, cell))?.value === remote.value) continue;
      conflicts.push({ model: entry.model, cell, manual: value, remote: remote.value as number, remoteSource: remote.source });
    }
    for (const effort of PROTOCOLS) {
      const manualDefault = manual.efforts?.[effort]?.defaultEffort;
      if (manualDefault === undefined) continue;
      const cell: ConflictCell = { effort, defaultEffort: true };
      const remoteDefault = entry.efforts?.[effort]?.defaultEffort;
      const previous = before.get(cellKey(entry.model, cell))?.value;
      const changed = remoteDefault !== undefined && previous !== remoteDefault;
      const inList = selectableLevels(entry, manual, effort).includes(manualDefault);
      if (inList && !(changed && remoteDefault !== manualDefault)) continue;
      conflicts.push({
        model: entry.model,
        cell,
        manual: manualDefault,
        ...(remoteDefault !== undefined ? { remote: remoteDefault } : {}),
        remoteSource: 'official',
      });
    }
  }
  return conflicts;
}

/**
 * 按选择改手填值，返回新的手填值表（不写盘）。没有对应选择的冲突保持原样（由路由先拦下）。
 * 默认档「保留」且它已不在可选档位里时转成新增档位；判断读的是当前官方模型表，要在官方表写入之后调用。
 */
export function resolveConflicts(
  table: ModelPriceCustomTable,
  conflicts: ModelPriceConflict[],
  choices: ModelPriceChoice[],
): ModelPriceCustomTable {
  const next = structuredClone(table);
  for (const conflict of conflicts) {
    const choice = choices.find(
      (item) => item.model === conflict.model && stableJson(item.cell) === stableJson(conflict.cell),
    );
    const entry = next.models[conflict.model];
    if (!choice || !entry) continue;
    const cell = conflict.cell;
    if ('effort' in cell) {
      const efforts = entry.efforts?.[cell.effort];
      const manualDefault = efforts?.defaultEffort;
      if (!efforts || manualDefault === undefined) continue;
      if (choice.choice === 'remote') {
        delete efforts.defaultEffort;
        continue;
      }
      const official = findEntry(conflict.model)?.entry;
      if (!official || selectableLevels(official, entry, cell.effort).includes(manualDefault)) continue;
      efforts.addedLevels = [...(efforts.addedLevels ?? []), manualDefault];
      continue;
    }
    if (choice.choice !== 'remote') continue;
    if (cell.tier === undefined) delete entry[cell.field];
    else if (entry.tiers?.[cell.tier]) delete entry.tiers[cell.tier][cell.field as keyof (typeof entry.tiers)[string]];
  }
  return next;
}

/** 冲突格是否已有选择（路由用它数「还有 N 处没有选择」）。 */
export function unchosenConflicts(conflicts: ModelPriceConflict[], choices: ModelPriceChoice[]): ModelPriceConflict[] {
  return conflicts.filter(
    (conflict) => !choices.some((item) => item.model === conflict.model && stableJson(item.cell) === stableJson(conflict.cell)),
  );
}

/** 预设改动后受影响的模型（路由用）：预设被删、引用没了；或手填默认档已不在档位列表里。 */
export function presetAffected(
  before: ModelPriceCustomTable,
  reasonOf: (model: string, protocol: EffortProtocol) => 'preset-removed' | 'default-removed' | undefined,
): Array<{ model: string; protocol: EffortProtocol; reason: 'preset-removed' | 'default-removed' }> {
  const out: Array<{ model: string; protocol: EffortProtocol; reason: 'preset-removed' | 'default-removed' }> = [];
  for (const [model, entry] of Object.entries(before.models)) {
    for (const protocol of PROTOCOLS) {
      if (!entry.efforts?.[protocol]) continue;
      const reason = reasonOf(model, protocol);
      if (reason && effortsFor(model, protocol)) out.push({ model, protocol, reason });
    }
  }
  return out;
}
