// 官方模型表的读写：模块内保存当前表，读写工作站数据目录下的 model-prices.json；
// 文件缺失、读不出来或格式版本不符时，原文件改名保留并按内置快照重建（MODEL-21）。
// 载入时同时载入 LiteLLM 汇总数据的副本（MODEL-36）。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import type { EffortProtocol, ModelPriceEntry, ModelPriceTable, ModelPriceVendor } from '@tandem/protocol';
import { commitCustomPrices, customTable, loadCustomPrices } from './custom.js';
import { loadLitellm } from './litellm.js';
import { mergeVendorModels } from './merge.js';
import { normalizeEntry, normalizeVendor } from './normalize.js';
import { isValidModelName } from './model-name.js';
import { dataFileProblem } from './validate.js';
import { presetForMigratedModel } from './preset-migration.js';
import { loadPresets, presetById } from './presets.js';
import { parseRules } from './rules.js';
import { DEFAULT_VENDORS } from './seed.generated.js';

const PRICE_FILE = 'model-prices.json';
const EFFORT_PROTOCOLS: EffortProtocol[] = ['anthropic', 'openai'];

let current: ModelPriceTable = {
  version: MODEL_PRICE_TABLE_VERSION,
  vendors: structuredClone(DEFAULT_VENDORS),
};
let currentHome: string | undefined;

/** 价格数据文件：工作站数据目录下的 model-prices.json。 */
export function priceFileFor(home: string): string {
  return path.join(home, PRICE_FILE);
}

/** 当前价格表（模块内共用的那份，只读读取）。 */
export function currentTable(): ModelPriceTable {
  return current;
}

/**
 * 载入模型数值：LiteLLM 副本、官方模型表（文件不存在时用内置快照建立，读不出来或版本不符时改名保留后重建）、
 * 价格页手填值与思考档位预设；最后做一次预设迁移（MODEL-46）。
 */
export function loadModelPrices(home: string): void {
  currentHome = home;
  loadLitellm(home);
  loadOfficialPrices(home);
  loadCustomPrices(home);
  loadPresets(home);
  migratePresets();
}

function loadOfficialPrices(home: string): void {
  const file = priceFileFor(home);
  let notice: string | undefined;
  if (existsSync(file)) {
    let data: { version?: unknown; vendors?: unknown; notice?: unknown } | undefined;
    let reason = '';
    try {
      data = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown; vendors?: unknown; notice?: unknown };
    } catch (err) {
      reason = `不是合法 JSON（${(err as Error).message}）`;
    }
    if (!reason && data?.version !== MODEL_PRICE_TABLE_VERSION) {
      const version = data && 'version' in data ? String(data.version) : '没有';
      reason = `格式版本为 ${version}，需要 ${MODEL_PRICE_TABLE_VERSION}`;
    }
    let vendors: ModelPriceVendor[] = [];
    if (!reason) {
      const problem = dataFileProblem(data?.vendors);
      if (problem) reason = `数据文件不合法（${problem}）`;
      else {
        vendors = (data!.vendors as unknown[]).map(normalizeVendor).filter((vendor): vendor is ModelPriceVendor => !!vendor);
        if (!vendors.length) reason = '没有可用的厂商数据';
      }
    }
    if (!reason) {
      const savedNotice = typeof data?.notice === 'string' && data.notice.trim() ? data.notice : undefined;
      current = {
        version: MODEL_PRICE_TABLE_VERSION,
        vendors,
        ...(savedNotice ? { notice: savedNotice } : {}),
      };
      return;
    }
    const version = Number(data?.version);
    notice = keepAside(file, reason, Number.isFinite(version) ? String(version) : 'unknown');
  }
  const vendors = structuredClone(DEFAULT_VENDORS);
  try {
    saveVendors(vendors, notice);
  } catch (err) {
    notice = `${notice ? `${notice} ` : ''}写盘失败（${(err as Error).message}），下次保存时重试。`;
  }
  current = {
    version: MODEL_PRICE_TABLE_VERSION,
    vendors,
    ...(notice ? { notice } : {}),
  };
}

/**
 * 预设迁移（MODEL-46）：升级后第一次载入做一次，给官方模型表里每个型号、每种协议按旧规则选一份预设，
 * 写进手填值文件并记下「迁移已做」的标记；标记存在就不再做，用户清掉或改掉的预设不会被重新选上。
 */
function migratePresets(): void {
  if (customTable().presetMigrated) return;
  const table = customTable();
  for (const vendor of current.vendors) {
    for (const entry of vendor.models) {
      for (const protocol of EFFORT_PROTOCOLS) {
        const presetId = presetForMigratedModel(entry.model, protocol, vendor.id);
        if (!presetId || !presetById(presetId)) continue;
        const custom = (table.models[entry.model] ??= {});
        const efforts = (custom.efforts ??= {})[protocol] ?? {};
        efforts.presetId ??= presetId;
        custom.efforts![protocol] = efforts;
      }
    }
  }
  table.presetMigrated = true;
  try {
    commitCustomPrices(table, true);
  } catch (err) {
    console.warn('[tandem] 预设迁移写盘失败，本次不生效：', (err as Error).message);
  }
}

/** 把原数据文件改名保留，返回写进 notice 的说明。 */
function keepAside(file: string, reason: string, version: string): string {
  const name = path.basename(file).replace(/\.json$/i, '');
  const label = /版本/.test(reason) ? `v${version}` : /不合法/.test(reason) ? 'invalid' : 'unreadable';
  const target = path.join(path.dirname(file), `${name}.${label}-${stamp()}.json`);
  try {
    renameSync(file, target);
    return `数据文件「${path.basename(file)}」${reason}，已改名为「${path.basename(target)}」，按内置快照重建。`;
  } catch (err) {
    return `数据文件「${path.basename(file)}」${reason}，改名失败（${(err as Error).message}），按内置快照重建。`;
  }
}


function stamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

/** 当前价格表（副本）；带上文件位置与重建说明供设置页显示。 */
export function modelPriceTable(): ModelPriceTable {
  return {
    version: current.version,
    vendors: structuredClone(current.vendors),
    ...(currentHome ? { file: priceFileFor(currentHome) } : {}),
    ...(current.notice ? { notice: current.notice } : {}),
  };
}

/**
 * 写数据文件；失败时抛出，让接口把错误告诉用户（MODEL-21）。
 * 重建说明随文件一起写：同一进程再次加载同一个目录时还能读到它。
 */
function saveVendors(vendors: ModelPriceVendor[], notice?: string): void {
  if (!currentHome) throw new Error('价格表尚未加载（缺少数据目录）');
  const file = priceFileFor(currentHome);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: MODEL_PRICE_TABLE_VERSION, ...(notice ? { notice } : {}), vendors }, null, 2), 'utf8');
  renameSync(tmp, file);
}

/** 用户保存/写入成功：清掉重建说明（MODEL-21）。 */
function commit(vendors: ModelPriceVendor[]): void {
  saveVendors(vendors);
  current = { version: MODEL_PRICE_TABLE_VERSION, vendors };
}

function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** 改厂商的定价页地址与解析规则（不重算已记账的花费）。 */
export function updateVendorConfig(
  id: string,
  patch: { source?: string; rules?: unknown },
): ModelPriceVendor | undefined {
  const vendors = structuredClone(current.vendors);
  const vendor = vendors.find((item) => item.id === id);
  if (!vendor) return undefined;
  const source = typeof patch.source === 'string' ? patch.source.trim() : '';
  if (source) vendor.source = source;
  if (patch.rules !== undefined) vendor.rules = parseRules(patch.rules);
  commit(vendors);
  return structuredClone(vendor);
}

/** 写入刷新后的价格（用户在预览里确认后调用）；与其它厂商的模型重名即报错（MODEL-22）。 */
export function applyVendorPrices(id: string, models: unknown): ModelPriceVendor | undefined {
  const vendors = structuredClone(current.vendors);
  const vendor = vendors.find((item) => item.id === id);
  if (!vendor || !Array.isArray(models)) return undefined;
  const entries = models.map(normalizeEntry).filter((entry): entry is ModelPriceEntry => !!entry);
  if (!entries.length) return undefined;
  for (const entry of entries) {
    if (!isValidModelName(entry.model)) throw new Error(`模型名不合法：${entry.model}`);
  }
  const merged = mergeVendorModels(vendor, entries);
  assertUniqueModels(vendor, merged, vendors);
  vendor.models = merged;
  vendor.updatedAt = today();
  commit(vendors);
  return structuredClone(vendor);
}

/** 模型名在整张表里唯一：与其它厂商的模型重名时报错，写明模型与两个厂商。 */
function assertUniqueModels(owner: ModelPriceVendor, models: ModelPriceEntry[], vendors: ModelPriceVendor[]): void {
  for (const other of vendors) {
    if (other.id === owner.id) continue;
    for (const entry of models) {
      if (other.models.some((item) => item.model === entry.model)) {
        throw new Error(`模型 ${entry.model} 重名：「${other.label}」与「${owner.label}」都有它`);
      }
    }
  }
}
