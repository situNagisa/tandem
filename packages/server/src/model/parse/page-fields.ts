// 型号页上的字段取值：键值表、Markdown 表、`{% table %}`、卡片、「标签: 值」与同一行前后数字。
// 官方写明“不适用”（-、—、\、N/A、空）的单元格算这个字段没有，不算取不出。
import type { ModelTableField } from '@tandem/protocol';
import { cleanCellText, isNotApplicable, priceOf, tokenCountOf } from './cells.js';
import { tableGrid } from './html-table.js';

export interface FieldLookup {
  /** 页面上有没有这个标签；字段的标签在所有页上都没出现时，pages 规则失败。 */
  labelFound: boolean;
  value?: number;
  /** 标签存在，但官方写的是“不适用”（或后面没有值）：这个字段没有。 */
  notApplicable?: boolean;
  /** 标签存在、也有文字，但取不出数值。 */
  reason?: string;
}

/** 在页面（或 after 之后的区域）里按标签找一个字段的数值。 */
export function findFieldValue(scope: string, label: string, field: ModelTableField): FieldLookup {
  const table = findInTables(scope, label, field);
  if (table.labelFound) return table;
  const card = findInCards(scope, label, field);
  if (card.labelFound) return card;
  const colon = findAfterColon(scope, label, field);
  if (colon.labelFound) return colon;
  const inline = findInline(scope, label, field);
  if (inline.labelFound) return inline;
  return { labelFound: false };
}

function valueOf(field: ModelTableField, text: string): number | undefined {
  if (field === 'maxOutputTokens' || field === 'contextWindow') return tokenCountOf(text).value;
  return priceFromCell(text);
}

function foundOrReason(field: ModelTableField, label: string, text: string): FieldLookup {
  if (isNotApplicable(text)) return { labelFound: true, notApplicable: true };
  const value = valueOf(field, text);
  if (value !== undefined) return { labelFound: true, value };
  return { labelFound: true, reason: `的「${label}」取不出数值（原文：${cleanText(text)}）` };
}

/** 键值表 / Markdown 表 / `{% table %}` 行：标签所在格右边的第一个能取出的数。 */
function findInTables(scope: string, label: string, field: ModelTableField): FieldLookup {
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
  let labelFound = false;
  let notApplicable = false;
  let problem: string | undefined;
  for (const hit of [...exact, ...partial]) {
    labelFound = true;
    for (let next = hit.index + 1; next < hit.cells.length; next++) {
      const text = hit.cells[next]!;
      if (!text.trim()) continue;
      if (isNotApplicable(text)) {
        notApplicable = true;
        continue;
      }
      const value = valueOf(field, text);
      if (value !== undefined) return { labelFound: true, value };
      problem ??= `的「${label}」取不出数值（原文：${cleanText(text)}）`;
    }
    // 一格写了标签与值（如 Gemini 的模型参数表）：在标签同一格里找。
    const inline = inlineInCell(hit.cells[hit.index]!, label, field);
    if (inline) return inline;
  }
  if (!labelFound) return { labelFound: false };
  if (problem) return { labelFound: true, reason: problem };
  return { labelFound: true, notApplicable };
}

function inlineInCell(cell: string, label: string, field: ModelTableField): FieldLookup | undefined {
  const at = cell.toLowerCase().indexOf(label.toLowerCase());
  if (at < 0) return undefined;
  const found = nearestInline(cell, at, at + label.length, field);
  if (found) return found;
  if (isNotApplicable(cleanText(cell.slice(at + label.length)))) {
    return { labelFound: true, notApplicable: true };
  }
  return undefined;
}

/** 卡片（`> [card] 标签`）下面的一段文字。 */
function findInCards(scope: string, label: string, field: ModelTableField): FieldLookup {
  const lines = scope.split(/\r?\n/);
  const needle = label.toLowerCase();
  const cards: Array<{ index: number; exact: boolean }> = [];
  for (let index = 0; index < lines.length; index++) {
    const match = /^\s*(?:>\s*)*\[card\]\s*(.+?)\s*$/i.exec(lines[index]!);
    if (!match) continue;
    const title = plainLabel(match[1]!).toLowerCase();
    if (title === needle) cards.push({ index, exact: true });
    else if (title.includes(needle)) cards.push({ index, exact: false });
  }
  const ordered = [...cards.filter((item) => item.exact), ...cards.filter((item) => !item.exact)];
  let labelFound = false;
  let found: FieldLookup | undefined;
  for (const card of ordered) {
    labelFound = true;
    const value = cardValue(lines, card.index);
    if (value === undefined) continue;
    const lookup = foundOrReason(field, label, value);
    if (lookup.value !== undefined) return lookup;
    found ??= lookup;
  }
  return found ?? { labelFound };
}

function cardValue(lines: string[], index: number): string | undefined {
  const parts: string[] = [];
  for (let next = index + 1; next < lines.length; next++) {
    const line = lines[next]!;
    if (/^\s*(?:>\s*)*\[card\]/i.test(line)) break;
    const value = /^\s*>\s*(.*)$/.exec(line)?.[1]?.trim() ?? '';
    if (!value) {
      if (/^\s*>/.test(line)) continue;
      break;
    }
    parts.push(value);
  }
  return parts.length ? parts.join(' ') : undefined;
}

/** 「标签: 值」同一行冒号后。 */
function findAfterColon(scope: string, label: string, field: ModelTableField): FieldLookup {
  const re = new RegExp(`${escapeRegExp(label)}\\s*[:：]\\s*(.+)`, 'i');
  const match = re.exec(scope);
  if (!match) return { labelFound: false };
  return foundOrReason(field, label, match[1]!);
}

/** 同一行里标签右边或左边的数（取离标签更近的那个）。 */
function findInline(scope: string, label: string, field: ModelTableField): FieldLookup {
  const lines = scope.split(/\r?\n/);
  const needle = label.toLowerCase();
  const candidates: Array<{ line: string; at: number; preferred: boolean }> = [];
  for (const line of lines) {
    const at = line.toLowerCase().indexOf(needle);
    if (at < 0) continue;
    candidates.push({ line, at, preferred: /^\s*(?:[-*]|>)\s/.test(line) });
  }
  if (!candidates.length) return { labelFound: false };
  const preferred = candidates.filter((item) => item.preferred);
  const pool = preferred.length ? preferred : candidates;
  const reads: Array<{ found: FieldLookup; score: number }> = [];
  for (const item of pool) {
    const found = readInlineLine(item, label, field);
    if (found.value === undefined && !found.notApplicable) continue;
    // 标签后面还有一段话的（如「… context window (GPT-5.4 …)」）排在裸标签后面。
    const tail = cleanText(item.line.slice(item.at + label.length));
    reads.push({ found, score: tail ? 1 : 0 });
  }
  reads.sort((left, right) => left.score - right.score);
  const [best, second] = reads;
  if (!best) return { labelFound: true, reason: `的「${label}」同一行里没有能取出的数` };
  if (second && second.score === best.score) {
    return { labelFound: true, reason: `的「${label}」在多行里出现，无法确定取哪一行` };
  }
  return best.found;
}

function readInlineLine(
  line: { line: string; at: number },
  label: string,
  field: ModelTableField,
): FieldLookup {
  const found = nearestInline(line.line, line.at, line.at + label.length, field);
  if (found) return found;
  const around = `${line.line.slice(0, line.at)} ${line.line.slice(line.at + label.length)}`;
  if (isNotApplicable(cleanText(around))) return { labelFound: true, notApplicable: true };
  return { labelFound: true, reason: `的「${label}」同一行里没有能取出的数` };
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
function nearestInline(line: string, labelStart: number, labelEnd: number, field: ModelTableField): FieldLookup | undefined {
  const numbers = numbersIn(line);
  const before = numbers.filter((item) => item.end <= labelStart).at(-1);
  const after = numbers.filter((item) => item.start >= labelEnd)[0];
  const distance = (item: NumberAt | undefined, side: 'before' | 'after'): number =>
    item ? (side === 'before' ? labelStart - item.end : item.start - labelEnd) : Number.POSITIVE_INFINITY;
  const chosen = distance(before, 'before') <= distance(after, 'after') ? before : after;
  if (!chosen) return undefined;
  // 单价标签与数之间不能再夹别的词：避免把「Maximum input tokens: 272,000」当成 Input 单价。
  if (field !== 'maxOutputTokens' && field !== 'contextWindow') {
    const gap = chosen.start >= labelEnd
      ? line.slice(labelEnd, chosen.start)
      : line.slice(chosen.end, labelStart);
    if (/\p{L}/u.test(gap)) return undefined;
  }
  const value = valueOf(field, chosen.raw);
  return value === undefined ? undefined : { labelFound: true, value };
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
