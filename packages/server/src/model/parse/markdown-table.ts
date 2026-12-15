// Markdown 表格解析规则：按表头文字选表；带档位标记的行（「over N tokens」等）并为该型号的 tiers。
import type { ModelPriceRule } from '@tandem/protocol';
import { displayModelName } from '../model-name.js';
import { cleanCellText, entryFromCells, tierMarkerOf, type PartialEntry } from './cells.js';
import { pickMatch, transposeRows, type RuleRows, type SkippedRow } from './table.js';
import { withPromptTiers, type TierItem } from './tiers.js';

type MarkdownTableRule = Extract<ModelPriceRule, { type: 'markdown-table' }>;

/** Markdown 表格：按表头文字选表；列映射一行一个模型，转置表一列一个模型。 */
export function parseMarkdownTable(text: string, rule: MarkdownTableRule): RuleRows {
  const matches = markdownTables(text, rule.header);
  if (!matches.length) throw new Error(`没有找到 Markdown 价格表格（表头含「${rule.header}」）`);
  const grid = pickMatch(matches, rule.nth);
  if ('transpose' in rule) return transposeRows(grid, rule, 'display', text);
  return columnRows(grid, rule);
}

/** 列映射的 Markdown 表：表头行之后逐行取模型与字段，档位行（「over N tokens」等）并成该型号的 tiers。 */
function columnRows(grid: string[][], rule: Extract<MarkdownTableRule, { columns: unknown }>): RuleRows {
  const rows: PartialEntry[] = [];
  const skipped: SkippedRow[] = [];
  const tiers = new Map<string, TierItem[]>();
  for (const cells of grid.slice(1)) {
    const label = cells[rule.columns.model] ?? '';
    const model = displayModelName(label);
    const text = cells.map((cell) => cell.trim()).filter(Boolean).join(' | ');
    if (!model) {
      const raw = cleanCellText(label);
      if (/[A-Za-z]/.test(raw)) skipped.push({ text, reason: `模型名不合法（原文：${raw}）` });
      continue;
    }
    const parsed = entryFromCells(model, cells, rule.columns);
    if (!parsed.entry) {
      skipped.push({ text, reason: parsed.problems.join('；') });
      continue;
    }
    const tier = tierMarkerOf(label);
    if (!tier) {
      rows.push(parsed.entry);
      continue;
    }
    if (tier.from === undefined) {
      skipped.push({ text, reason: `档位阈值取不出数值（原文：${tier.raw}）` });
      continue;
    }
    if (parsed.entry.input === undefined || parsed.entry.output === undefined) {
      skipped.push({ text, reason: '档位价格取不出输入或输出单价' });
      continue;
    }
    const list = tiers.get(model) ?? [];
    list.push({ from: tier.from, ...(tier.to !== undefined ? { to: tier.to } : {}), entry: parsed.entry, text });
    tiers.set(model, list);
  }
  return { rows: withPromptTiers(rows, tiers), skipped };
}

/** 找出表头含 header 的所有 Markdown 表，每张返回它的行（去掉链接与标签后的单元格）。 */
function markdownTables(text: string, header: string): string[][][] {
  const lines = text.split(/\r?\n/);
  const needle = header.toLowerCase();
  const tables: string[][][] = [];
  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i]!.trim();
    if (!line.startsWith('|')) continue;
    if (!line.toLowerCase().includes(needle)) continue;
    const next = lines[i + 1] ?? '';
    if (!/^\s*\|?[\s:|-]+\|?\s*$/.test(next) || !next.includes('-')) continue;
    const grid: string[][] = [];
    for (let j = i; j < lines.length; j++) {
      const row = lines[j]!;
      if (!row.trim().startsWith('|')) break;
      const cells = splitMarkdownRow(row);
      if (cells.every((cell) => /^:?-{2,}:?$/.test(cell.trim()))) continue;
      grid.push(cells.map(markdownText));
    }
    tables.push(grid);
    i += grid.length - 1;
  }
  return tables;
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
