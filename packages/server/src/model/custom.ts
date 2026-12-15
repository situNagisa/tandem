// 价格页手填值文件：工作站数据目录的 model-prices-custom.json（与 model-prices.json 同级）。
// 读：文件不存在 → 空表；读不出来、版本不符或任何一格不合法 → 整个文件改名保留、按空表启动并写 notice。
// 写：临时文件 + rename，revision 每次 +1；下一次成功写盘后清空 notice。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MODEL_PRICE_CUSTOM_VERSION } from '@tandem/protocol';
import type {
  EffortProtocol,
  ModelPriceCustomEntry,
  ModelPriceCustomEfforts,
  ModelPriceCustomTable,
} from '@tandem/protocol';
import { isValidModelName } from './model-name.js';

const CUSTOM_FILE = 'model-prices-custom.json';
const VALUE_FIELDS = ['maxOutputTokens', 'contextWindow', 'input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h'] as const;
const PRICE_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h'] as const;
const PROTOCOLS: EffortProtocol[] = ['anthropic', 'openai'];
const ENTRY_KEYS: string[] = [...VALUE_FIELDS, 'tiers', 'efforts'];

let current: ModelPriceCustomTable = { version: MODEL_PRICE_CUSTOM_VERSION, revision: 0, models: {} };
let currentHome: string | undefined;

/** 手填值文件：工作站数据目录下的 model-prices-custom.json。 */
export function customFileFor(home: string): string {
  return path.join(home, CUSTOM_FILE);
}

/** 当前手填值表（副本）。 */
export function customTable(): ModelPriceCustomTable {
  return structuredClone(current);
}

/** 官方模型表里这个模型名（精确同名、小写）的手填值。 */
export function customEntryByName(name: string): ModelPriceCustomEntry | undefined {
  return current.models[name];
}

export function customRevision(): number {
  return current.revision;
}

/** 读手填值文件；读不出来、版本不符或任何一格不合法时改名保留，按空表启动并写 notice。 */
export function loadCustomPrices(home: string): void {
  currentHome = home;
  const file = customFileFor(home);
  if (!existsSync(file)) {
    current = { version: MODEL_PRICE_CUSTOM_VERSION, revision: 0, models: {} };
    return;
  }
  let data: unknown;
  let reason = '';
  let label = 'invalid';
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    reason = `不是合法 JSON（${(err as Error).message}）`;
    label = 'unreadable';
  }
  if (!reason && (data as { version?: unknown } | null)?.version !== MODEL_PRICE_CUSTOM_VERSION) {
    const version = data && typeof data === 'object' && 'version' in data ? String((data as { version: unknown }).version) : '没有';
    reason = `格式版本为 ${version}，需要 ${MODEL_PRICE_CUSTOM_VERSION}`;
    label = `v${version}`;
  }
  if (!reason) {
    const problem = customTableProblem(data);
    if (problem) reason = `手填值不合法（${problem}）`;
  }
  if (!reason) {
    const table = data as ModelPriceCustomTable;
    current = {
      version: MODEL_PRICE_CUSTOM_VERSION,
      revision: table.revision,
      models: withoutLegacyEfforts(table.models),
      ...(table.notice ? { notice: table.notice } : {}),
      ...(table.presetMigrated ? { presetMigrated: true as const } : {}),
    };
    return;
  }
  current = { version: MODEL_PRICE_CUSTOM_VERSION, revision: 0, models: {}, notice: keepAside(file, reason, label) };
}

/** 把原文件改名保留，返回写进 notice 的说明。 */
function keepAside(file: string, reason: string, label: string): string {
  const name = path.basename(file).replace(/\.json$/i, '');
  const target = path.join(path.dirname(file), `${name}.${label}-${stamp()}.json`);
  try {
    renameSync(file, target);
    return `手填值文件「${path.basename(file)}」${reason}，已改名为「${path.basename(target)}」，手填值按空表启动。`;
  } catch (err) {
    return `手填值文件「${path.basename(file)}」${reason}，改名失败（${(err as Error).message}），手填值按空表启动。`;
  }
}

function stamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function ratesProblem(raw: unknown, where: string): string | undefined {
  if (!isRecord(raw)) return `${where}不是对象`;
  for (const key of Object.keys(raw)) {
    if (!(PRICE_KEYS as readonly string[]).includes(key)) return `${where}的字段「${key}」不认`;
    if (!isNonNegative(raw[key])) return `${where}的 ${key} 需要是非负有限数`;
  }
  return undefined;
}

/** 手填值表是否合法；返回第一处问题的描述，全部合法时返回 undefined。 */
export function customTableProblem(raw: unknown): string | undefined {
  if (!isRecord(raw)) return '不是对象';
  if (!Number.isInteger(raw.revision) || (raw.revision as number) < 0) return 'revision 需要是非负整数';
  if (raw.notice !== undefined && (typeof raw.notice !== 'string' || !raw.notice.trim())) return 'notice 需要是非空字符串';
  if (raw.presetMigrated !== undefined && raw.presetMigrated !== true) return 'presetMigrated 只能是 true';
  if (!isRecord(raw.models)) return 'models 不是对象';
  for (const [model, entry] of Object.entries(raw.models)) {
    if (!isValidModelName(model) || model !== model.trim().toLowerCase()) return `模型名不合法：${model}`;
    if (!isRecord(entry)) return `模型 ${model} 的手填值不是对象`;
    for (const key of Object.keys(entry)) {
      if (!ENTRY_KEYS.includes(key)) return `模型 ${model} 的字段「${key}」不认`;
    }
    for (const key of ['maxOutputTokens', 'contextWindow'] as const) {
      if (entry[key] !== undefined && !isPositiveInteger(entry[key])) return `模型 ${model} 的 ${key} 需要是正整数`;
    }
    for (const key of PRICE_KEYS) {
      if (entry[key] !== undefined && !isNonNegative(entry[key])) return `模型 ${model} 的 ${key} 需要是非负有限数`;
    }
    if (entry.tiers !== undefined) {
      if (!isRecord(entry.tiers)) return `模型 ${model} 的 tiers 不是对象`;
      for (const [tier, rates] of Object.entries(entry.tiers)) {
        const problem = ratesProblem(rates, `模型 ${model} 的档位 ${tier} `);
        if (problem) return problem;
      }
    }
    if (entry.efforts !== undefined) {
      if (!isRecord(entry.efforts)) return `模型 ${model} 的 efforts 不是对象`;
      for (const [protocol, efforts] of Object.entries(entry.efforts)) {
        if (!(PROTOCOLS as string[]).includes(protocol)) return `模型 ${model} 的 efforts 协议「${protocol}」不认`;
        if (!isRecord(efforts)) return `模型 ${model} 的 efforts.${protocol} 不是对象`;
        // defaultEffort 与 addedLevels 是旧版字段：读入时接受，载入后丢掉，不再写回。
        for (const key of Object.keys(efforts)) {
          if (key !== 'presetId' && key !== 'defaultEffort' && key !== 'addedLevels') {
            return `模型 ${model} 的 efforts.${protocol} 的字段「${key}」不认`;
          }
        }
        if (efforts.presetId !== undefined && (typeof efforts.presetId !== 'string' || !efforts.presetId)) {
          return `模型 ${model} 的 efforts.${protocol}.presetId 需要是非空字符串`;
        }
      }
    }
  }
  return undefined;
}

/** 旧版手填值里的 defaultEffort 与 addedLevels 不再使用：载入时丢掉，之后的写盘不再带它们。 */
function withoutLegacyEfforts(models: Record<string, ModelPriceCustomEntry>): Record<string, ModelPriceCustomEntry> {
  const out: Record<string, ModelPriceCustomEntry> = {};
  for (const [model, entry] of Object.entries(models)) {
    if (!entry.efforts) {
      out[model] = entry;
      continue;
    }
    const efforts = Object.fromEntries(
      Object.entries(entry.efforts).map(([protocol, value]) => [
        protocol,
        { ...(value?.presetId !== undefined ? { presetId: value.presetId } : {}) },
      ]),
    );
    out[model] = { ...entry, efforts };
  }
  return out;
}

/** 去掉空壳：空的档位、没有任何手填值的协议与模型条目都不写进文件。 */
function pruneEntry(entry: ModelPriceCustomEntry): ModelPriceCustomEntry | undefined {
  if (entry.tiers) {
    for (const [id, rates] of Object.entries(entry.tiers)) {
      if (!Object.keys(rates).length) delete entry.tiers[id];
    }
    if (!Object.keys(entry.tiers).length) delete entry.tiers;
  }
  if (entry.efforts) {
    for (const [protocol, efforts] of Object.entries(entry.efforts) as Array<[EffortProtocol, ModelPriceCustomEfforts]>) {
      if (!Object.keys(efforts).length) delete entry.efforts[protocol];
    }
    if (!Object.keys(entry.efforts).length) delete entry.efforts;
  }
  return Object.keys(entry).length ? entry : undefined;
}

/** 写手填值文件（revision 按当前值 +1）并换成当前表；失败时抛出，内存里的手填值保持原样。 */
export function saveCustomPrices(table: ModelPriceCustomTable): ModelPriceCustomTable {
  return commitCustomPrices(table, false);
}

/** 同 saveCustomPrices；keepNotice = 保留当前的 notice（载入时的预设迁移写盘用，用户下一次写入才清空）。 */
export function commitCustomPrices(table: ModelPriceCustomTable, keepNotice: boolean): ModelPriceCustomTable {
  if (!currentHome) throw new Error('手填值尚未加载（缺少数据目录）');
  const models: Record<string, ModelPriceCustomEntry> = {};
  for (const [model, entry] of Object.entries(table.models)) {
    const pruned = pruneEntry(structuredClone(entry));
    if (pruned) models[model] = pruned;
  }
  const next: ModelPriceCustomTable = {
    version: MODEL_PRICE_CUSTOM_VERSION,
    revision: current.revision + 1,
    models,
    ...(keepNotice && current.notice ? { notice: current.notice } : {}),
    ...(table.presetMigrated ? { presetMigrated: true as const } : {}),
  };
  const problem = customTableProblem(next);
  if (problem) throw new Error(`手填值不合法（${problem}）`);
  const file = customFileFor(currentHome);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  renameSync(tmp, file);
  current = next;
  return customTable();
}
