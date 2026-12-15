// 价格页手填格子的写入（MODEL-38/40/46）：一个格子一个格子地改手填值表并写盘。
import type { EffortProtocol, ModelEffortLevel, ModelPriceCell, ModelPriceCellInput, ModelPriceCustomEntry, ModelPriceCustomTable } from '@tandem/protocol';
import { customTable, saveCustomPrices } from './custom.js';
import { EFFORT_LEVEL_NAME_MESSAGE, isEffortLevelName } from './effort-level.js';
import { effortsFor } from './efforts.js';
import { findEntry, priceFor } from './lookup.js';
import { presetById, presetFitsProtocol, shapeMismatchMessage } from './presets.js';
import { currentTable } from './store.js';

const FIELD_LABELS: Record<string, string> = {
  maxOutputTokens: '最大输出',
  contextWindow: '上下文长度',
  input: '输入单价',
  output: '输出单价',
  cacheRead: '缓存读单价',
  cacheWrite5m: '缓存写 5m 单价',
  cacheWrite1h: '缓存写 1h 单价',
};
const PROTOCOL_LABELS: Record<EffortProtocol, string> = { anthropic: 'Anthropic', openai: 'OpenAI' };

/** 手填 / 清空一个格子；写盘后返回新的手填值表。校验失败时抛出，文字写明模型名与原因。 */
export function setCustomCell(input: ModelPriceCellInput): ModelPriceCustomTable {
  const official = findEntry(input.model);
  if (!official) throw new Error(`表里没有模型 ${input.model}，表外型号不能在价格页手填`);
  const name = official.entry.model;
  const table = customTable();
  const entry: ModelPriceCustomEntry = table.models[name] ?? {};
  const cell = input.cell as ModelPriceCell;
  if ('field' in cell) setValueCell(entry, input.model, cell, input.value);
  else setEffortCell(entry, input.model, cell, input.value);
  table.models[name] = entry;
  return saveCustomPrices(table);
}

function setValueCell(
  entry: ModelPriceCustomEntry,
  model: string,
  cell: Extract<ModelPriceCell, { field: unknown }>,
  value: ModelPriceCellInput['value'],
): void {
  const { field } = cell;
  const tier = 'tier' in cell ? cell.tier : undefined;
  const label = FIELD_LABELS[field] ?? field;
  const isLimit = field === 'maxOutputTokens' || field === 'contextWindow';
  if (value !== null) {
    const ok =
      typeof value === 'number' &&
      Number.isFinite(value) &&
      (isLimit ? Number.isInteger(value) && value > 0 : value >= 0);
    if (!ok) throw new Error(`模型 ${model} 的${label}需要是${isLimit ? '正整数' : '非负数'}`);
  }
  if (isLimit) {
    if (tier !== undefined) throw new Error(`模型 ${model} 的${label}不分档，不能带档位`);
    if (value === null) delete entry[field];
    else entry[field] = value as number;
    return;
  }
  const tiers = priceFor(model)?.price.tiers ?? [];
  if (tier === undefined) {
    if (tiers.length) throw new Error(`模型 ${model} 的单价按档位分，这一格需要写明档位`);
    if (value === null) delete entry[field];
    else entry[field] = value as number;
    return;
  }
  if (!tiers.some((item) => item.id === tier)) throw new Error(`模型 ${model} 的价格里没有档位 ${tier}`);
  const rates = (entry.tiers ??= {})[tier] ?? {};
  if (value === null) delete rates[field];
  else rates[field] = value as number;
  entry.tiers[tier] = rates;
}

function setEffortCell(
  entry: ModelPriceCustomEntry,
  model: string,
  cell: Exclude<ModelPriceCell, { field: unknown }>,
  value: ModelPriceCellInput['value'],
): void {
  const protocol = cell.effort;
  const efforts = (entry.efforts ??= {})[protocol] ?? {};
  entry.efforts![protocol] = efforts;
  const where = `模型 ${model} 的${PROTOCOL_LABELS[protocol]}协议档位`;
  if ('preset' in cell) {
    if (value === null) {
      delete efforts.presetId;
      return;
    }
    if (value !== true) throw new Error('选择预设的值只能是 true（选中）或 null（取消）');
    const preset = presetById(cell.preset);
    if (!preset) throw new Error('预设不存在');
    if (!presetFitsProtocol(preset, protocol)) throw new Error(shapeMismatchMessage(preset, protocol));
    efforts.presetId = preset.id;
    return;
  }
  if ('defaultEffort' in cell) {
    if (value === null) {
      delete efforts.defaultEffort;
      return;
    }
    if (!isEffortLevelName(value)) throw new Error(EFFORT_LEVEL_NAME_MESSAGE);
    if (!effortsFor(model, protocol).levels.includes(value)) throw new Error(`档位「${value}」不在${where}列表里`);
    efforts.defaultEffort = value;
    return;
  }
  const level = cell.level;
  if (!isEffortLevelName(level)) throw new Error(EFFORT_LEVEL_NAME_MESSAGE);
  const added = efforts.addedLevels ?? [];
  if (value === true) {
    if (effortsFor(model, protocol).levels.includes(level)) throw new Error(`档位「${level}」已经在${where}列表里`);
    efforts.addedLevels = [...added, level as ModelEffortLevel];
    return;
  }
  if (value !== null) throw new Error('新增档位的值只能是 true（添加）或 null（删除）');
  if (!added.includes(level)) throw new Error(`档位「${level}」不是新增档位，不能删除`);
  efforts.addedLevels = added.filter((item) => item !== level);
  // 删除的正是手填默认档时，手填默认档一并清空。
  if (efforts.defaultEffort === level) delete efforts.defaultEffort;
}

/** 清空一个厂商当前所有型号的全部手填内容（MODEL-40）；返回新的手填值表与有手填值被清掉的模型名。 */
export function clearVendorCustom(vendorId: string): { custom: ModelPriceCustomTable; cleared: string[] } {
  const vendor = currentTable().vendors.find((item) => item.id === vendorId);
  if (!vendor) throw new Error('厂商不存在');
  const table = customTable();
  const cleared: string[] = [];
  for (const model of vendor.models) {
    if (table.models[model.model] === undefined) continue;
    delete table.models[model.model];
    cleared.push(model.model);
  }
  if (!cleared.length) return { custom: table, cleared };
  return { custom: saveCustomPrices(table), cleared };
}
