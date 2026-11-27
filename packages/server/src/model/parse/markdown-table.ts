// Markdown 表格解析规则：按表头文字选表；「over N tokens」档合并为该型号的分段价。
import type { ModelPriceEntry, ModelPriceRule, UnitPrice } from '@tandem/protocol';
import { normalizeEntry } from '../normalize.js';
import { ratesFromCells } from './cells.js';

type MarkdownTableRule = Extract<ModelPriceRule, { type: 'markdown-table' }>;

/** Markdown 表格：按表头文字选表，行里的「over N tokens」档合并为该型号的 longPrompt。 */
export function parseMarkdownTable(text: string, rule: MarkdownTableRule): ModelPriceEntry[] {
  const lines = text.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i]!.trim();
    if (!line.startsWith('|')) continue;
    if (rule.header && !line.toLowerCase().includes(rule.header.toLowerCase())) continue;
    const next = lines[i + 1] ?? '';
    if (!/^\s*\|?[\s:|-]+\|?\s*$/.test(next) || !next.includes('-')) continue;
    start = i;
    break;
  }
  if (start < 0) throw new Error(`没有找到 Markdown 价格表格${rule.header ? `（表头含「${rule.header}」）` : ''}`);
  const rows = new Map<string, ModelPriceEntry>();
  const longs = new Map<string, { threshold: number; rates: Partial<UnitPrice> }>();
  for (let i = start + 2; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim().startsWith('|')) break;
    const cells = splitMarkdownRow(line);
    const rawLabel = cells[rule.columns.model ?? 0] ?? '';
    if (!rawLabel || cells.every((cell) => /^:?-{2,}:?$/.test(cell.trim()))) continue;
    const label = markdownText(rawLabel);
    const model = markdownModelName(label);
    if (!model) continue;
    const values = ratesFromCells(cells, rule.columns);
    const tier = label.match(/over\s+([\d,]+)\s+tokens?/i);
    const threshold = tier ? Number(tier[1]!.replace(/,/g, '')) : Number.NaN;
    if (Number.isFinite(threshold)) {
      longs.set(model, { threshold, rates: values });
      continue;
    }
    const entry = normalizeEntry({ model, ...values });
    if (entry) rows.set(model, entry);
  }
  for (const [model, long] of longs) {
    if (long.rates.input === undefined || long.rates.output === undefined) continue;
    const longRates = long.rates as UnitPrice;
    const entry = rows.get(model);
    if (entry) entry.longPrompt = { threshold: long.threshold, rates: longRates };
    else {
      // 只有高价档时仍记成分段价，避免把它当成所有请求的单价。
      const base = normalizeEntry({ model, ...longRates });
      if (base) rows.set(model, { ...base, longPrompt: { threshold: long.threshold, rates: longRates } });
    }
  }
  return [...rows.values()];
}

function splitMarkdownRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function markdownText(cell: string): string {
  return cell
    .replace(/<sup\b[\s\S]*?<\/sup>/gi, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "Claude Sonnet 4.5 (for prompts up to …)" → "claude-sonnet-4-5"。 */
function markdownModelName(label: string): string {
  const name = label.split('(')[0]!.trim();
  if (!/^[A-Za-z]/.test(name)) return '';
  return name
    .toLowerCase()
    .replace(/[\s.]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '');
}
