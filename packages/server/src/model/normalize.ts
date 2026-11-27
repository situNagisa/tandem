// 数据文件的归一化：把任意形状整理成官方模型表的条目与厂商（不合法的那一条丢弃）。
import type { ModelPriceEntry, ModelPriceVendor, UnitPrice } from '@tandem/protocol';
import { normalizeRules } from './rules.js';

export function withoutModel(entry: ModelPriceEntry): UnitPrice {
  const { model, longPrompt, maxOutputTokens, contextWindow, ...rates } = entry;
  void model;
  void longPrompt;
  void maxOutputTokens;
  void contextWindow;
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
  const maxOutput = Number(item.maxOutputTokens);
  if (Number.isInteger(maxOutput) && maxOutput > 0) out.maxOutputTokens = maxOutput;
  const context = Number(item.contextWindow);
  if (Number.isInteger(context) && context > 0) out.contextWindow = context;
  const long = item.longPrompt as { threshold?: unknown; rates?: Record<string, unknown> } | undefined;
  const threshold = Number(long?.threshold);
  if (long?.rates && Number.isFinite(threshold)) {
    const rates = normalizeEntry({ model, ...long.rates });
    if (rates) out.longPrompt = { threshold, rates: withoutModel(rates) };
  }
  return out;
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
  const rules = normalizeRules(item.rules);
  return {
    id,
    label,
    source,
    rules,
    ...(typeof item.updatedAt === 'string' ? { updatedAt: item.updatedAt } : {}),
    models,
  };
}
