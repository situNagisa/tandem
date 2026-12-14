// 官方模型表的读写：模块内保存当前表，读写工作站数据目录下的 model-prices.json；
// 文件缺失、读不出来或格式版本不符时，原文件改名保留并按内置快照重建（MODEL-21）。
// 载入时同时载入 LiteLLM 汇总数据的副本（MODEL-36）。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import type { ModelPriceEntry, ModelPriceTable, ModelPriceVendor } from '@tandem/protocol';
import { DEFAULT_MAX_OUTPUT_TOKENS } from './defaults.js';
import { loadLitellm } from './litellm.js';
import { mergeVendorModels } from './merge.js';
import { normalizeEntry, normalizeVendor } from './normalize.js';
import { isValidModelName } from './model-name.js';
import { dataFileProblem } from './validate.js';
import { parseRules } from './rules.js';
import { DEFAULT_VENDORS } from './seed.generated.js';

const PRICE_FILE = 'model-prices.json';

let current: ModelPriceTable = {
  version: MODEL_PRICE_TABLE_VERSION,
  defaultMaxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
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

/** 读价格表；文件不存在时用内置快照建立，读不出来或版本不符时改名保留后重建。 */
export function loadModelPrices(home: string): void {
  currentHome = home;
  loadLitellm(home);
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
        defaultMaxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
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
    defaultMaxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
    vendors,
    ...(notice ? { notice } : {}),
  };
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

/** 当前价格表（副本）；带上文件位置、重建说明与全局默认输出上限供设置页显示。 */
export function modelPriceTable(): ModelPriceTable {
  return {
    version: current.version,
    defaultMaxOutputTokens: current.defaultMaxOutputTokens,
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
  current = { version: MODEL_PRICE_TABLE_VERSION, defaultMaxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS, vendors };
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
