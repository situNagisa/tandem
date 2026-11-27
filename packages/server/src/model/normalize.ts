// 价格表数据的归一化：把数据文件、解析结果里的任意形状整理成表里的条目、规则与厂商。
import type {
  ModelPriceColumns,
  ModelPriceEntry,
  ModelPriceRule,
  ModelPriceVendor,
  UnitPrice,
} from '@tandem/protocol';

export const COLUMN_KEYS = ['model', 'input', 'output', 'cacheWrite', 'cacheWrite1h', 'cacheRead'] as const;
export const ROW_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h'] as const;

export function withoutModel(entry: ModelPriceEntry): UnitPrice {
  const { model, longPrompt, ...rates } = entry;
  void model;
  void longPrompt;
  return rates;
}

export function normalizeEntry(raw: unknown): ModelPriceEntry | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const item = raw as Record<string, unknown>;
  const model = typeof item.model === 'string' ? item.model.trim().toLowerCase() : '';
  const input = Number(item.input);
  const output = Number(item.output);
  if (!model || !Number.isFinite(input) || !Number.isFinite(output)) return undefined;
  const out: ModelPriceEntry = { model, input, output };
  const cacheRead = Number(item.cacheRead);
  const cacheWrite5m = Number(item.cacheWrite5m);
  const cacheWrite1h = Number(item.cacheWrite1h);
  if (item.cacheRead !== undefined && Number.isFinite(cacheRead)) out.cacheRead = cacheRead;
  if (item.cacheWrite5m !== undefined && Number.isFinite(cacheWrite5m)) out.cacheWrite5m = cacheWrite5m;
  if (item.cacheWrite1h !== undefined && Number.isFinite(cacheWrite1h)) out.cacheWrite1h = cacheWrite1h;
  const long = item.longPrompt as { threshold?: unknown; rates?: Record<string, unknown> } | undefined;
  const threshold = Number(long?.threshold);
  if (long?.rates && Number.isFinite(threshold)) {
    const rates = normalizeEntry({ model, ...long.rates });
    if (rates) out.longPrompt = { threshold, rates: withoutModel(rates) };
  }
  return out;
}

function normalizeColumns(raw: unknown): ModelPriceColumns {
  const columns = (raw ?? {}) as Record<string, unknown>;
  const mapped: ModelPriceColumns = {};
  for (const key of COLUMN_KEYS) {
    const index = Number(columns[key]);
    if (Number.isInteger(index) && index >= 0) mapped[key] = index;
  }
  return mapped;
}

export function normalizeRule(raw: unknown): ModelPriceRule | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rule = raw as Record<string, unknown>;
  const fetch: { url?: string; until?: string } = {};
  if (typeof rule.url === 'string' && rule.url.trim()) fetch.url = rule.url.trim();
  if (typeof rule.until === 'string' && rule.until.trim()) fetch.until = rule.until.trim();
  if (rule.type === 'json') {
    const rulePath = typeof rule.path === 'string' ? rule.path.trim() : '';
    return { ...fetch, type: 'json', ...(rulePath ? { path: rulePath } : {}) };
  }
  if (rule.type === 'html-table') {
    const rows: Partial<Record<(typeof ROW_KEYS)[number], string>> = {};
    if (rule.rows && typeof rule.rows === 'object') {
      for (const key of ROW_KEYS) {
        const label = (rule.rows as Record<string, unknown>)[key];
        if (typeof label === 'string' && label.trim()) rows[key] = label.trim();
      }
    }
    return {
      ...fetch,
      type: 'html-table',
      ...(typeof rule.table === 'string' && rule.table.trim() ? { table: rule.table.trim() } : {}),
      columns: normalizeColumns(rule.columns),
      ...(rule.transpose === true ? { transpose: true } : {}),
      ...(typeof rule.modelRow === 'string' && rule.modelRow.trim() ? { modelRow: rule.modelRow.trim() } : {}),
      ...(Object.keys(rows).length ? { rows } : {}),
      ...(typeof rule.variant === 'string' && rule.variant.trim() ? { variant: rule.variant.trim() } : {}),
    };
  }
  if (rule.type === 'markdown-table') {
    return {
      ...fetch,
      type: 'markdown-table',
      ...(typeof rule.header === 'string' && rule.header.trim() ? { header: rule.header.trim() } : {}),
      columns: normalizeColumns(rule.columns),
    };
  }
  if (rule.type === 'script-table') {
    return { ...fetch, type: 'script-table', columns: normalizeColumns(rule.columns) };
  }
  return undefined;
}

export function sameRule(a: ModelPriceRule | undefined, b: ModelPriceRule | undefined): boolean {
  if (!a || !b) return false;
  return JSON.stringify(normalizeRule(a)) === JSON.stringify(normalizeRule(b));
}

export function normalizeVendor(raw: unknown): ModelPriceVendor | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  const label = typeof item.label === 'string' ? item.label.trim() : '';
  const source = typeof item.source === 'string' ? item.source.trim() : '';
  if (!id || !label || !source) return undefined;
  const models = Array.isArray(item.models)
    ? item.models.map(normalizeEntry).filter((entry): entry is ModelPriceEntry => !!entry)
    : [];
  const rule = normalizeRule(item.rule);
  return {
    id,
    label,
    source,
    ...(rule ? { rule } : {}),
    ...(typeof item.updatedAt === 'string' ? { updatedAt: item.updatedAt } : {}),
    models,
  };
}
