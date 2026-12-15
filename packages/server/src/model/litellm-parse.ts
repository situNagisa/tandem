// LiteLLM 汇总数据的条目映射（MODEL-33）：只有自有渠道的对话模型条目，单价换算成美元每百万 token。
// 纯数据、无读写：内置快照脚本与运行时的载入共用这一份。
import type { LitellmEntry, UnitPrice } from '@tandem/protocol';
import { isValidModelName, normalizeModel } from './model-name.js';

/** 取数地址：跟 LiteLLM 仓库的 main 分支。 */
export const LITELLM_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';

/** 自有渠道，按 MODEL-33 的顺序；同名条目取靠前的渠道。 */
export const LITELLM_CHANNELS: readonly string[] = [
  'anthropic',
  'openai',
  'gemini',
  'deepseek',
  'zai',
  'moonshot',
  'qwencloud',
  'dashscope',
  'minimax',
];

/** 厂商 → 自有渠道（MODEL-34）：官方模型表里有这个型号时，只在它所属厂商的渠道里找。 */
export const LITELLM_VENDOR_CHANNELS: Record<string, readonly string[]> = {
  anthropic: ['anthropic'],
  openai: ['openai'],
  gemini: ['gemini'],
  deepseek: ['deepseek'],
  glm: ['zai'],
  kimi: ['moonshot'],
  qwen: ['qwencloud', 'dashscope'],
  minimax: ['minimax'],
};

/** 渠道 → 别家型号名前缀（MODEL-33）：渠道与型号不是同一家厂商的条目不收。 */
export const LITELLM_FOREIGN_PREFIXES: Record<string, readonly string[]> = {
  qwencloud: ['deepseek', 'glm', 'kimi'],
  dashscope: ['deepseek', 'glm', 'kimi'],
};

/** 这个渠道里的这个裸名是不是别家厂商的型号。 */
export function isForeignModel(provider: string, bareName: string): boolean {
  return (LITELLM_FOREIGN_PREFIXES[provider] ?? []).some((prefix) => bareName.startsWith(prefix));
}

/** 载入本地副本与内置快照时也套用「渠道与型号不同家不收」：旧副本里还留着别家型号。 */
export function ownVendorEntries(entries: LitellmEntry[]): LitellmEntry[] {
  return entries.filter((entry) => !isForeignModel(entry.provider, normalizeModel(entry.key)));
}

const PER_TOKEN_TO_MILLION = 1_000_000;

/** LiteLLM 的美元/token 单价换成美元每百万 token；不是有限数时为 undefined。 */
function perMillion(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  // 乘 1e6 会带出 0.049999999999999996 这类浮点噪声；按每百万 token 的 6 位小数取整。
  return Math.round(value * PER_TOKEN_TO_MILLION * 1e6) / 1e6;
}

/** 输入与输出单价必须成对：只有一半时两个都不写。 */
function pricePair(item: Record<string, unknown>): { input: number; output: number } | undefined {
  const input = perMillion(item.input_cost_per_token);
  const output = perMillion(item.output_cost_per_token);
  return input !== undefined && output !== undefined ? { input, output } : undefined;
}

/** 缓存读单价：优先 cache_read，没有时用 explicit_cache_read。 */
function cacheReadOf(item: Record<string, unknown>): number | undefined {
  return perMillion(item.cache_read_input_token_cost) ?? perMillion(item.explicit_cache_read_input_token_cost);
}

/** 缓存写单价（5 分钟 TTL）。 */
function cacheWriteOf(item: Record<string, unknown>): number | undefined {
  return perMillion(item.cache_creation_input_token_cost);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/** 分档价的一档：成对单价必填，缓存价有才写。 */
function tierRates(value: unknown): UnitPrice | undefined {
  const item = asRecord(value);
  if (!item) return undefined;
  const pair = pricePair(item);
  if (!pair) return undefined;
  const rates: UnitPrice = pair;
  const cacheRead = cacheReadOf(item);
  if (cacheRead !== undefined) rates.cacheRead = cacheRead;
  const cacheWrite = cacheWriteOf(item);
  if (cacheWrite !== undefined) rates.cacheWrite5m = cacheWrite;
  return rates;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/**
 * LiteLLM 的 model_prices_and_context_window.json（已解析成对象）→ 条目列表。
 * 只保留 mode 为 chat、渠道属于自有渠道、键去掉渠道前缀并转小写后是合法模型名的条目，顺序按文件里的键顺序。
 */
export function parseLitellm(raw: unknown): LitellmEntry[] {
  const table = asRecord(raw);
  if (!table) return [];
  const out: LitellmEntry[] = [];
  for (const [key, value] of Object.entries(table)) {
    const item = asRecord(value);
    if (!item || item.mode !== 'chat') continue;
    const provider = typeof item.litellm_provider === 'string' ? item.litellm_provider : '';
    if (!LITELLM_CHANNELS.includes(provider)) continue;
    // 键原样保留（LiteLLM 有 `minimax/MiniMax-M3` 这类大写键）；合法性按归一后的小写裸名判定。
    const bare = normalizeModel(key);
    if (!isValidModelName(bare)) continue;
    if (isForeignModel(provider, bare)) continue;

    const entry: LitellmEntry = { key, provider };
    let pair = pricePair(item);
    let cacheRead = cacheReadOf(item);
    let cacheWrite = cacheWriteOf(item);
    const tiers = Array.isArray(item.tiered_pricing) ? item.tiered_pricing : [];
    // 顶层没有成对单价时用第一档的单价；缓存价只在顶层没有时取这一档的。
    if (!pair && tiers.length) {
      const first = asRecord(tiers[0]);
      if (first) {
        pair = pricePair(first);
        if (pair) {
          if (cacheRead === undefined) cacheRead = cacheReadOf(first);
          if (cacheWrite === undefined) cacheWrite = cacheWriteOf(first);
        }
      }
    }
    if (pair) {
      entry.input = pair.input;
      entry.output = pair.output;
    }
    if (cacheRead !== undefined) entry.cacheRead = cacheRead;
    if (cacheWrite !== undefined) entry.cacheWrite5m = cacheWrite;

    // 两档：基础档（与无分档单价同一组值）与超过第一档范围上限后的那一档（MODEL-33/44）。
    if (tiers.length > 1 && pair) {
      const second = asRecord(tiers[1]);
      const rates = tierRates(second);
      const range = second && Array.isArray(second.range) ? second.range : undefined;
      const threshold = range?.[0];
      if (rates && typeof threshold === 'number' && Number.isFinite(threshold) && threshold > 0) {
        const base: UnitPrice = { input: pair.input, output: pair.output };
        if (cacheRead !== undefined) base.cacheRead = cacheRead;
        if (cacheWrite !== undefined) base.cacheWrite5m = cacheWrite;
        entry.tiers = [
          { kind: 'prompt', id: `prompt:0`, from: 0, to: threshold, rates: base },
          { kind: 'prompt', id: `prompt:${threshold}`, from: threshold, rates },
        ];
      }
    }

    if (isPositiveInteger(item.max_input_tokens)) entry.contextWindow = item.max_input_tokens;
    if (isPositiveInteger(item.max_output_tokens)) entry.maxOutputTokens = item.max_output_tokens;
    if (typeof item.source === 'string' && /^https?:\/\//i.test(item.source)) entry.source = item.source;
    out.push(entry);
  }
  return out;
}
