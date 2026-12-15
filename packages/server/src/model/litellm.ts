// LiteLLM 汇总数据的运行时副本：工作站数据目录下的 model-prices-litellm.json，没有本地副本或副本
// 形状不对时用内置快照 litellm.generated.ts（不改动原文件）；刷新时抓取、按同一套规则解析、写盘后换成
// 当前副本，失败沿用已有副本。载入与刷新后建「裸名 → 条目」索引。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { LitellmEntry, LitellmTable, UnitPrice } from '@tandem/protocol';
import { describeRoute, routeForUrl } from '../net/proxy.js';
import { LITELLM_SNAPSHOT } from './litellm.generated.js';
import { LITELLM_CHANNELS, LITELLM_VENDOR_CHANNELS, LITELLM_URL, ownVendorEntries, parseLitellm } from './litellm-parse.js';
import { normalizeModel } from './model-name.js';

export { LITELLM_CHANNELS, LITELLM_VENDOR_CHANNELS, LITELLM_URL, parseLitellm };

const LITELLM_FILE = 'model-prices-litellm.json';
const USER_AGENT = 'tandem-price-refresh/1.0 (+https://localhost)';
const ACCEPT = 'application/json';
/** 抓取整套汇总数据的超时。 */
const FETCH_TIMEOUT = 60_000;

let current: LitellmTable = LITELLM_SNAPSHOT;
let currentHome: string | undefined;
/** 裸名（键去掉最后一个 `/` 之前的渠道前缀、小写）→ 条目，按文件顺序。 */
let index = new Map<string, LitellmEntry[]>();

function rebuildIndex(): void {
  index = new Map();
  for (const entry of ownVendorEntries(current.entries)) {
    const name = normalizeModel(entry.key);
    const list = index.get(name);
    if (list) list.push(entry);
    else index.set(name, [entry]);
  }
}

rebuildIndex();

/** 当前 LiteLLM 副本（模块内共用的那份，只读读取）。 */
export function litellmTable(): LitellmTable {
  return current;
}

/** 数据文件：工作站数据目录下的 model-prices-litellm.json。 */
export function litellmFileFor(home: string): string {
  return path.join(home, LITELLM_FILE);
}

/** 裸名（已小写）对应的条目；没有时为 undefined。 */
export function litellmEntriesFor(bareName: string): LitellmEntry[] | undefined {
  return index.get(bareName);
}

/** 载入 LiteLLM 副本：本地文件 → 内置快照。文件读不出来或形状不对时用快照，不改动原文件。 */
export function loadLitellm(home: string): void {
  currentHome = home;
  current = readTable(litellmFileFor(home)) ?? LITELLM_SNAPSHOT;
  rebuildIndex();
}

/**
 * 刷新 LiteLLM 数据：抓取 → 解析 → 写数据目录 → 换成当前副本。失败不抛，沿用已有副本；
 * 返回值说明所用副本的地址与取数时间，失败时带原因。
 */
export async function refreshLitellm(
  url = LITELLM_URL,
): Promise<{ url: string; fetchedAt: string; error?: string }> {
  try {
    const text = await fetchText(url);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      throw new Error(`不是合法 JSON（${messageOf(err)}）`);
    }
    const entries = parseLitellm(raw);
    if (!entries.length) throw new Error('解析结果为空');
    const table: LitellmTable = { url, fetchedAt: new Date().toISOString(), entries };
    if (currentHome) writeTable(currentHome, table);
    current = table;
    rebuildIndex();
    return { url: table.url, fetchedAt: table.fetchedAt };
  } catch (err) {
    return { url: current.url, fetchedAt: current.fetchedAt, error: messageOf(err) };
  }
}

async function fetchText(url: string): Promise<string> {
  let res: Awaited<ReturnType<typeof fetch>>;
  try {
    res = await fetch(url, {
      headers: { 'user-agent': USER_AGENT, accept: ACCEPT },
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
    });
  } catch (err) {
    const route = describeRoute(routeForUrl(url));
    const message = messageOf(err);
    if (/abort|timeout/i.test(message)) throw new Error(`请求失败（${route}）：超时`);
    throw new Error(`请求失败（${route}）：${message}`);
  }
  if (!res.ok) throw new Error(`请求失败（${describeRoute(routeForUrl(url))}）：HTTP ${res.status}`);
  return res.text();
}

function writeTable(home: string, table: LitellmTable): void {
  const file = litellmFileFor(home);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(table, null, 2), 'utf8');
  renameSync(tmp, file);
}

/** 读本地副本；文件不存在、读不出来或形状不对时为 undefined。 */
function readTable(file: string): LitellmTable | undefined {
  if (!existsSync(file)) return undefined;
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    console.warn(`[tandem] LiteLLM 副本 ${file} 读不出来，改用内置快照:`, (err as Error).message);
    return undefined;
  }
  if (!isTable(data)) {
    console.warn(`[tandem] LiteLLM 副本 ${file} 形状不对，改用内置快照`);
    return undefined;
  }
  return data;
}

function isTable(value: unknown): value is LitellmTable {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const table = value as Record<string, unknown>;
  if (typeof table.url !== 'string' || !table.url) return false;
  if (typeof table.fetchedAt !== 'string' || !table.fetchedAt) return false;
  if (!Array.isArray(table.entries) || !table.entries.length) return false;
  return table.entries.every(isEntry);
}

function isEntry(value: unknown): value is LitellmEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  if (typeof entry.key !== 'string' || !entry.key) return false;
  if (typeof entry.provider !== 'string' || !entry.provider) return false;
  if (!isOptionalNumber(entry.input) || !isOptionalNumber(entry.output)) return false;
  if (!isOptionalNumber(entry.cacheRead) || !isOptionalNumber(entry.cacheWrite5m)) return false;
  if (!isOptionalPositiveInteger(entry.contextWindow) || !isOptionalPositiveInteger(entry.maxOutputTokens)) return false;
  if (entry.source !== undefined && (typeof entry.source !== 'string' || !/^https?:\/\//i.test(entry.source))) return false;
  return entry.tiers === undefined || (Array.isArray(entry.tiers) && entry.tiers.length > 0 && entry.tiers.every(isPromptTier));
}

function isPromptTier(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const tier = value as Record<string, unknown>;
  if (tier.kind !== 'prompt' || typeof tier.id !== 'string' || !tier.id) return false;
  if (typeof tier.from !== 'number' || !Number.isInteger(tier.from) || tier.from < 0) return false;
  if (tier.to !== undefined && (typeof tier.to !== 'number' || !Number.isInteger(tier.to) || tier.to <= tier.from)) return false;
  return isRates(tier.rates);
}

function isRates(value: unknown): value is UnitPrice {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rates = value as Record<string, unknown>;
  return (
    typeof rates.input === 'number' &&
    Number.isFinite(rates.input) &&
    typeof rates.output === 'number' &&
    Number.isFinite(rates.output) &&
    isOptionalNumber(rates.cacheRead) &&
    isOptionalNumber(rates.cacheWrite5m) &&
    isOptionalNumber(rates.cacheWrite1h)
  );
}

function isOptionalNumber(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value));
}

function isOptionalPositiveInteger(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isInteger(value) && value > 0);
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message || err.name : String(err);
}
