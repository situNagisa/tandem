// 型号页上的字段取值：键值表、Markdown 表、`{% table %}`、卡片、「标签: 值」与同一行前后数字。
import type { ModelTableField } from '@tandem/protocol';
import { cleanCellText, priceOf, tokenCountOf } from './cells.js';
import { tableGrid } from './html-table.js';

interface FoundValue {
  value: number;
}

interface NotFound {
  reason: string;
}

/** 在页面（或 after 之后的区域）里按标签找一个字段的数值。 */
export function findFieldValue(scope: string, label: string, field: ModelTableField): FoundValue | NotFound {
  const table = findInTables(scope, label, field);
  if (table) return table;
  const card = findInCards(scope, label, field);
  if (card) return card;
  const colon = findAfterColon(scope, label, field);
  if (colon) return colon;
  const inline = findInline(scope, label, field);
  if (inline) return inline;
  return { reason: `没有找到「${label}」` };
}

function valueOf(field: ModelTableField, text: string): number | undefined {
  if (field === 'maxOutputTokens' || field === 'contextWindow') return tokenCountOf(text).value;
  return priceFromCell(text);
}

function foundOrReason(field: ModelTableField, label: string, text: string): FoundValue | NotFound | undefined {
  if (!text.trim()) return undefined;
  const value = valueOf(field, text);
  if (value !== undefined) return { value };
  return { reason: `的「${label}」取不出数值（原文：${cleanText(text)}）` };
}

/** 键值表 / Markdown 表 / `{% table %}` 行：标签所在格右边的第一个能取出的数。 */
function findInTables(scope: string, label: string, field: ModelTableField): FoundValue | NotFound | undefined {
  const rows = tableRows(scope);
  const needle = label.toLowerCase();
  const exact: Array<{ cells: string[]; index: number }> = [];
  const partial: Array<{ cells: string[]; index: number }> = [];
  for (const cells of rows) {
    for (let index = 0; index < cells.length; index++) {
      const cell = plainLabel(cells[index]!).toLowerCase();
      if (!cell) continue;
      if (cell === needle) exact.push({ cells, index });
      else if (cell.includes(needle)) partial.push({ cells, index });
    }
  }
  for (const hit of [...exact, ...partial]) {
    for (let next = hit.index + 1; next < hit.cells.length; next++) {
      const text = hit.cells[next]!;
      if (!text.trim()) continue;
      const value = valueOf(field, text);
      if (value !== undefined) return { value };
    }
    // 一格写了标签与值（如 Gemini 的模型参数表）：在标签同一格里找。
    const inline = inlineInCell(hit.cells[hit.index]!, label, field);
    if (inline) return inline;
  }
  return undefined;
}

function inlineInCell(cell: string, label: string, field: ModelTableField): FoundValue | undefined {
  const at = cell.toLowerCase().indexOf(label.toLowerCase());
  if (at < 0) return undefined;
  return nearestInline(cell, at, at + label.length, field);
}

/** 卡片（`> [card] 标签`）下面的一段文字。 */
function findInCards(scope: string, label: string, field: ModelTableField): FoundValue | NotFound | undefined {
  const lines = scope.split(/\r?\n/);
  const needle = label.toLowerCase();
  const cards: Array<{ index: number; title: string; exact: boolean }> = [];
  for (let index = 0; index < lines.length; index++) {
    const match = /^\s*(?:>\s*)*\[card\]\s*(.+?)\s*$/i.exec(lines[index]!);
    if (!match) continue;
    const title = plainLabel(match[1]!).toLowerCase();
    if (title === needle) cards.push({ index, title, exact: true });
    else if (title.includes(needle)) cards.push({ index, title, exact: false });
  }
  const ordered = [...cards.filter((item) => item.exact), ...cards.filter((item) => !item.exact)];
  for (const card of ordered) {
    const value = cardValue(lines, card.index);
    if (value === undefined) continue;
    const found = foundOrReason(field, label, value);
    if (found) return found;
  }
  return undefined;
}

function cardValue(lines: string[], index: number): string | undefined {
  const parts: string[] = [];
  for (let next = index + 1; next < lines.length; next++) {
    const line = lines[next]!;
    if (/^\s*(?:>\s*)*\[card\]/i.test(line)) break;
    const match = /^\s*(?:>\s*)?(.*)$/.exec(line);
    if (!match) break;
    const value = match[1]!.trim();
    if (!value) continue;
    if (!/^\s*>/.test(line)) break;
    parts.push(value);
  }
  return parts.length ? parts.join(' ') : undefined;
}

/** 「标签: 值」同一行冒号后。 */
function findAfterColon(scope: string, label: string, field: ModelTableField): FoundValue | NotFound | undefined {
  const re = new RegExp(`${escapeRegExp(label)}\\s*[:：]\\s*(.+)`, 'i');
  const match = re.exec(scope);
  if (!match) return undefined;
  return foundOrReason(field, label, match[1]!);
}

/** 同一行里标签右边或左边的数（取离标签更近的那个）。 */
function findInline(scope: string, label: string, field: ModelTableField): FoundValue | NotFound | undefined {
  const lines = scope.split(/\r?\n/);
  const needle = label.toLowerCase();
  const candidates: Array<{ line: string; at: number; preferred: boolean }> = [];
  for (const line of lines) {
    const at = line.toLowerCase().indexOf(needle);
    if (at < 0) continue;
    candidates.push({ line, at, preferred: /^\s*(?:[-*]|>)\s/.test(line) });
  }
  const ordered = [...candidates.filter((item) => item.preferred), ...candidates.filter((item) => !item.preferred)];
  const only = ordered.length === 1 || (ordered.length > 1 && ordered[0]!.preferred);
  if (!only) return undefined;
  const found = nearestInline(ordered[0]!.line, ordered[0]!.at, ordered[0]!.at + label.length, field);
  if (found) return found;
  return { reason: `的「${label}」同一行里没有能取出的数` };
}

interface NumberAt {
  raw: string;
  start: number;
  end: number;
}

const TOKEN_IN_TEXT = /(\d[\d,_]*(?:\.\d+)?)(?:\s*(K|M)\b)?/gi;

function numbersIn(text: string): NumberAt[] {
  const out: NumberAt[] = [];
  for (const match of text.matchAll(TOKEN_IN_TEXT)) {
    const start = match.index ?? 0;
    out.push({ raw: match[0].trim(), start, end: start + match[0].length });
  }
  return out;
}

/** 标签左边最近的数与右边最近的数里取更近的那个。 */
function nearestInline(line: string, labelStart: number, labelEnd: number, field: ModelTableField): FoundValue | undefined {
  const numbers = numbersIn(line);
  const before = numbers.filter((item) => item.end <= labelStart).at(-1);
  const after = numbers.filter((item) => item.start >= labelEnd)[0];
  const distance = (item: NumberAt | undefined, side: 'before' | 'after'): number =>
    item ? (side === 'before' ? labelStart - item.end : item.start - labelEnd) : Number.POSITIVE_INFINITY;
  const chosen = distance(before, 'before') <= distance(after, 'after') ? before : after;
  if (!chosen) return undefined;
  const value = valueOf(field, chosen.raw);
  return value === undefined ? undefined : { value };
}

/** 表格行：Markdown 管道表、HTML 表与 Gemini 的 `{% table %}` 都摊平成单元格。 */
function tableRows(scope: string): string[][] {
  const rows: string[][] = [];
  for (const line of scope.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) continue;
    const cells = trimmed
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim());
    if (cells.every((cell) => /^:?-{2,}:?$/.test(cell))) continue;
    rows.push(cells);
  }
  for (const match of scope.matchAll(/<table\b[^>]*>[\s\S]*?<\/table>/gi)) {
    rows.push(...tableGrid(match[0]));
  }
  for (const match of scope.matchAll(/\{%\s*table\s*%\}([\s\S]*?)\{%\s*\/table\s*%\}/gi)) {
    rows.push(...customTableRows(match[1]!));
  }
  return rows;
}

/** Gemini 文档的 `{% table %}`：`---` 分行，行内每个 `*` 开头的是单元格。 */
function customTableRows(block: string): string[][] {
  const rows: string[][] = [];
  for (const group of block.split(/\n\s*---\s*\n/)) {
    const cells: string[] = [];
    for (const line of group.split(/\r?\n/)) {
      const match = /^\s*\*\s?(.*)$/.exec(line);
      if (match) cells.push(match[1]!.trim());
      else if (cells.length && line.trim()) cells[cells.length - 1] += ` ${line.trim()}`;
    }
    if (cells.length) rows.push(cells);
  }
  return rows;
}

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

/** 价格单元格：带生效日期时取覆盖今天的那一个；按小时/存储计费的不算每 token 单价。 */
function priceFromCell(text: string): number | undefined {
  if (!/\$/.test(text)) return priceOf(text);
  const mentions = [...text.matchAll(/\$\s*([\d]+(?:\.[\d]+)?)/g)].map((match) => ({
    value: Number(match[1]),
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
  let fallback: number | undefined;
  for (let index = 0; index < mentions.length; index++) {
    const mention = mentions[index]!;
    const clause = text.slice(mention.end, mentions[index + 1]?.start ?? text.length);
    if (/\bper\s+(?:hour|minute|second|image|video|character|1,?000)\b|storage price/i.test(clause)) continue;
    const range = dateRange(clause);
    if (!range) {
      if (fallback === undefined) fallback = mention.value;
      continue;
    }
    if (range.coversToday()) return mention.value;
  }
  return fallback;
}

function dateRange(clause: string): { coversToday: () => boolean } | undefined {
  const through = /\bthrough\s+([A-Z][a-z]+)\s+(\d{1,2}),?\s+(\d{4})/.exec(clause);
  if (through) {
    const until = parseDate(through[1]!, through[2]!, through[3]!);
    return until ? { coversToday: () => today() <= until } : undefined;
  }
  const starting = /\bstarting\s+([A-Z][a-z]+)\s+(\d{1,2}),?\s+(\d{4})/.exec(clause);
  if (starting) {
    const from = parseDate(starting[1]!, starting[2]!, starting[3]!);
    return from ? { coversToday: () => today() >= from } : undefined;
  }
  return undefined;
}

function parseDate(month: string, day: string, year: string): Date | undefined {
  const monthIndex = MONTHS.indexOf(month.toLowerCase());
  if (monthIndex < 0) return undefined;
  return new Date(Number(year), monthIndex, Number(day));
}

function today(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function cleanText(text: string): string {
  return cleanCellText(text.replace(/\*\*/g, ' ').replace(/`/g, ' '));
}

/** 标签用的纯文本：去掉 Markdown 强调、链接与脚注，但保留括号（如 Input(Implicit Cache)）。 */
function plainLabel(text: string): string {
  return text
    .replace(/<sup\b[\s\S]*?<\/sup>/gi, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\*{1,2}|_{1,2}|`/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

