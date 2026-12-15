// 价格档位（MODEL-44）的不变量与选档：提示长度档与时间段档的校验、档位 id、请求时间换算。
// 数据文件校验、归一、合并、解析结果与计价都走这一份。
import type { ModelPriceTier, PromptPriceTier, TimePriceTier, UnitPrice } from '@tandem/protocol';

const RATE_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h'] as const;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
const WEEKDAY_NUMBERS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

/** 提示长度档的 id：`prompt:<from>`。 */
export function promptTierId(from: number): string {
  return `prompt:${from}`;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 一组单价：input、output 必填，缓存各项可选，都是有限数。 */
export function ratesProblem(raw: unknown): string | undefined {
  if (!isRecord(raw)) return '不是对象';
  for (const key of RATE_FIELDS) {
    const value = raw[key];
    if (value === undefined) {
      if (key === 'input' || key === 'output') return `缺少 ${key}`;
      continue;
    }
    if (!isFiniteNumber(value)) return `${key} 不是数字`;
  }
  return undefined;
}

/** Intl.DateTimeFormat 认不认这个时区名。 */
export function isValidTimeZone(timezone: unknown): timezone is string {
  if (typeof timezone !== 'string' || !timezone.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch (err) {
    // Intl 对认不出的时区名抛 RangeError；其它错误照常抛出。
    if (!(err instanceof RangeError)) throw err;
    return false;
  }
}

/** 档位数组是否满足「官方模型表 v8」的不变量；返回第一处问题的描述，全部合法时返回 undefined。 */
export function tiersProblem(raw: unknown): string | undefined {
  if (!Array.isArray(raw) || !raw.length) return 'tiers 需要是非空数组';
  const kind = (raw[0] as { kind?: unknown } | undefined)?.kind;
  if (kind !== 'prompt' && kind !== 'time') return `档位类型「${String(kind)}」不认（只认 prompt / time）`;
  const ids = new Set<string>();
  for (const [index, item] of raw.entries()) {
    const where = `第 ${index + 1} 档`;
    if (!isRecord(item)) return `${where}不是对象`;
    if (item.kind !== kind) return `${where}的类型是 ${String(item.kind)}，与第 1 档的 ${kind} 不一致`;
    if (typeof item.id !== 'string' || !item.id) return `${where}缺少 id`;
    if (ids.has(item.id)) return `档位 id「${item.id}」重复`;
    ids.add(item.id);
    const rates = ratesProblem(item.rates);
    if (rates) return `${where}（${item.id}）的 rates ${rates}`;
  }
  return kind === 'prompt' ? promptTiersProblem(raw as PromptPriceTier[]) : timeTiersProblem(raw as TimePriceTier[]);
}

function promptTiersProblem(tiers: PromptPriceTier[]): string | undefined {
  for (const [index, tier] of tiers.entries()) {
    const where = `第 ${index + 1} 档（${tier.id}）`;
    if (!isTokenCount(tier.from)) return `${where}的 from 需要是非负整数`;
    if (tier.id !== promptTierId(tier.from)) return `${where}的 id 应为「${promptTierId(tier.from)}」`;
    if (tier.to !== undefined && (!isTokenCount(tier.to) || tier.to <= tier.from)) {
      return `${where}的 to 需要是大于 from 的整数`;
    }
    const previous = tiers[index - 1];
    if (!previous) {
      if (tier.from !== 0) return `${where}不是从 0 开始（第一档必须覆盖 0 起的提示）`;
      continue;
    }
    if (tier.from <= previous.from) return `${where}没有按 from 升序（上一档从 ${previous.from} 开始）`;
    if (previous.to === undefined) return `上一档（${previous.id}）缺少 to，后面还有 ${tier.id}`;
    if (previous.to !== tier.from) {
      return `上一档（${previous.id}）到 ${previous.to} 结束，${where}却从 ${tier.from} 开始，中间有缺口或重叠`;
    }
  }
  const last = tiers[tiers.length - 1]!;
  if (last.to !== undefined) return `最后一档（${last.id}）不应有 to`;
  return undefined;
}

function timeTiersProblem(tiers: TimePriceTier[]): string | undefined {
  let otherwise = 0;
  for (const [index, tier] of tiers.entries()) {
    const where = `第 ${index + 1} 档（${tier.id}）`;
    if (!tier.id.startsWith('time:')) return `${where}的 id 需要以 time: 开头`;
    if (typeof tier.label !== 'string' || !tier.label.trim()) return `${where}缺少 label`;
    if (!isValidTimeZone(tier.timezone)) return `${where}的 timezone「${String(tier.timezone)}」不是 Intl 认的时区名`;
    if (tier.otherwise === true) {
      otherwise++;
      if (tier.windows !== undefined) return `${where}是 otherwise 档，不应带 windows`;
      continue;
    }
    if (tier.otherwise !== undefined) return `${where}的 otherwise 只能是 true`;
    if (!Array.isArray(tier.windows) || !tier.windows.length) return `${where}缺少时间窗（windows）`;
    for (const window of tier.windows) {
      const start = isRecord(window) ? window.start : undefined;
      const end = isRecord(window) ? window.end : undefined;
      if (typeof start !== 'string' || typeof end !== 'string' || !CLOCK.test(start) || !CLOCK.test(end)) {
        return `${where}的时间窗「${JSON.stringify(window)}」需要是 HH:MM`;
      }
      if (start >= end) return `${where}的时间窗 ${start}–${end} 不合法（start 要早于 end，不支持跨零点）`;
    }
    if (tier.weekdays !== undefined) {
      if (!Array.isArray(tier.weekdays) || tier.weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) {
        return `${where}的 weekdays 需要是 1–7 的数组`;
      }
      if (new Set(tier.weekdays).size !== tier.weekdays.length) return `${where}的 weekdays 里有重复`;
    }
  }
  if (otherwise !== 1) return `时间档需要恰好一档 otherwise（现在有 ${otherwise} 档）`;
  return undefined;
}

/** 只保留档位里写明的字段，按固定顺序整理成新的对象。 */
export function cleanRates(raw: unknown): UnitPrice {
  const source = isRecord(raw) ? raw : {};
  const rates: UnitPrice = { input: source.input as number, output: source.output as number };
  for (const key of RATE_FIELDS.slice(2)) {
    if (source[key] !== undefined) rates[key] = source[key] as number;
  }
  return rates;
}

export function cleanTiers(raw: ModelPriceTier[]): ModelPriceTier[] {
  return raw.map((tier) => {
    const rates = cleanRates(tier.rates);
    if (tier.kind === 'prompt') {
      return { kind: 'prompt', id: tier.id, from: tier.from, ...(tier.to !== undefined ? { to: tier.to } : {}), rates };
    }
    return {
      kind: 'time',
      id: tier.id,
      label: tier.label,
      timezone: tier.timezone,
      ...(tier.otherwise ? { otherwise: true as const } : {}),
      ...(tier.windows ? { windows: tier.windows.map((window) => ({ start: window.start, end: window.end })) } : {}),
      ...(tier.weekdays ? { weekdays: [...tier.weekdays] } : {}),
      rates,
    };
  });
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function clockIn(timezone: string, at: number): { weekday: number; minutes: number } | undefined {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    formatters.set(timezone, formatter);
  }
  const parts = formatter.formatToParts(new Date(at));
  const weekday = WEEKDAY_NUMBERS[parts.find((part) => part.type === 'weekday')?.value ?? ''];
  const hour = Number(parts.find((part) => part.type === 'hour')?.value);
  const minute = Number(parts.find((part) => part.type === 'minute')?.value);
  if (!weekday || !Number.isInteger(hour) || !Number.isInteger(minute)) return undefined;
  return { weekday, minutes: hour * 60 + minute };
}

function minutesOf(clock: string): number {
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
}

/**
 * 这次请求落在哪一档：提示长度档取 from ≤ p < to 的那一档；时间段档按顺序取第一个
 * 「星期匹配且 start ≤ t < end」的档，都不匹配取 otherwise 档。没有档位或都不适用时为 undefined。
 */
export function tierFor(tiers: ModelPriceTier[] | undefined, promptTokens: number, at: number): ModelPriceTier | undefined {
  if (!tiers?.length) return undefined;
  if (tiers[0]!.kind === 'prompt') {
    return (tiers as PromptPriceTier[]).find(
      (tier) => promptTokens >= tier.from && (tier.to === undefined || promptTokens < tier.to),
    );
  }
  let otherwise: TimePriceTier | undefined;
  for (const tier of tiers as TimePriceTier[]) {
    if (tier.otherwise) {
      otherwise = tier;
      continue;
    }
    const now = clockIn(tier.timezone, at);
    if (!now || !tier.windows) continue;
    if (tier.weekdays && !tier.weekdays.includes(now.weekday)) continue;
    if (tier.windows.some((window) => now.minutes >= minutesOf(window.start) && now.minutes < minutesOf(window.end))) {
      return tier;
    }
  }
  return otherwise;
}
