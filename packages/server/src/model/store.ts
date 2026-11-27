// 价格表的读写：模块内保存当前表，读取工作站数据目录下的 model-prices.json，
// 文件不存在时用内置表初始化并落盘；厂商配置与刷新结果的写入也在这里。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ModelPriceEntry, ModelPriceTable, ModelPriceVendor } from '@tandem/protocol';
import { mergeVendorModels } from './merge.js';
import { normalizeEntry, normalizeRule, normalizeVendor } from './normalize.js';
import { DEFAULT_VENDORS } from './seed.generated.js';
import { upgradeVendorDefaults } from './upgrade-builtin-rules.js';

const PRICE_FILE = 'model-prices.json';

let current: ModelPriceTable = { version: 1, vendors: structuredClone(DEFAULT_VENDORS) };
let currentHome: string | undefined;

/** 价格数据文件：工作站数据目录下的 model-prices.json。 */
export function priceFileFor(home: string): string {
  return path.join(home, PRICE_FILE);
}

/** 当前价格表（模块内共用的那份，只读读取）。 */
export function currentTable(): ModelPriceTable {
  return current;
}

/** 读价格表；文件不存在时用内置表初始化并落盘。 */
export function loadModelPrices(home: string): void {
  currentHome = home;
  const file = priceFileFor(home);
  if (existsSync(file)) {
    try {
      const data = JSON.parse(readFileSync(file, 'utf8')) as { vendors?: unknown };
      const vendors = Array.isArray(data.vendors)
        ? data.vendors.map(normalizeVendor).filter((vendor): vendor is ModelPriceVendor => !!vendor)
        : [];
      if (vendors.length) {
        current = { version: 1, vendors };
        if (upgradeVendorDefaults(current.vendors)) saveModelPrices();
        return;
      }
      console.warn('[tandem] 价格表为空，按内置表重建');
    } catch (err) {
      console.warn(`[tandem] 无法解析价格表 ${file}，按内置表重建：`, (err as Error).message);
    }
  }
  current = { version: 1, vendors: structuredClone(DEFAULT_VENDORS) };
  saveModelPrices();
}

/** 当前价格表（副本）；带上文件位置供设置页显示。 */
export function modelPriceTable(): ModelPriceTable {
  return {
    version: current.version,
    vendors: structuredClone(current.vendors),
    ...(currentHome ? { file: priceFileFor(currentHome) } : {}),
  };
}

function saveModelPrices(): void {
  if (!currentHome) return;
  const file = priceFileFor(currentHome);
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: current.version, vendors: current.vendors }, null, 2), 'utf8');
    renameSync(tmp, file);
  } catch (err) {
    console.error('[tandem] 保存价格表失败：', (err as Error).message);
  }
}

function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** 改厂商的定价页地址与解析规则（不重算已记账的花费）。 */
export function updateVendorConfig(
  id: string,
  patch: { source?: string; rule?: unknown },
): ModelPriceVendor | undefined {
  const vendor = current.vendors.find((item) => item.id === id);
  if (!vendor) return undefined;
  const source = typeof patch.source === 'string' ? patch.source.trim() : '';
  if (source) vendor.source = source;
  if (patch.rule !== undefined) {
    const rule = normalizeRule(patch.rule);
    if (rule) vendor.rule = rule;
    else delete vendor.rule;
  }
  saveModelPrices();
  return structuredClone(vendor);
}

/** 写入刷新后的价格（用户在预览里确认后调用）。 */
export function applyVendorPrices(id: string, models: unknown): ModelPriceVendor | undefined {
  const vendor = current.vendors.find((item) => item.id === id);
  if (!vendor || !Array.isArray(models)) return undefined;
  const entries = models.map(normalizeEntry).filter((entry): entry is ModelPriceEntry => !!entry);
  if (!entries.length) return undefined;
  vendor.models = mergeVendorModels(vendor, entries);
  vendor.updatedAt = today();
  saveModelPrices();
  return structuredClone(vendor);
}
