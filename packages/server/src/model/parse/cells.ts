// 单元格取值：单价数字、token 数（K/M/千分位）、模型名，以及按列映射把一行单元格变成条目。
import type { ModelPriceColumns, UnitPrice } from '@tandem/protocol';
import type { TableEntryFields } from '../fields.js';

export type PartialEntry = TableEntryFields;

/** 表格里可映射的字段（协议里的名字；cacheWrite 指缓存写 5m）。 */
export const TABLE_FIELDS = [
  'input',
  'output',
  'cacheRead',
  'cacheWrite',
  'cacheWrite1h',
  'maxOutputTokens',
  'contextWindow',
] as const;

export function priceOf(cell: string | undefined): number | undefined {
  if (!cell) return undefined;
  const match = cell.replace(/,/g, '').match(/\$?\s*([\d]+(?:\.[\d]+)?)/);
  return match ? Number(match[1]) : undefined;
}

const TOKEN_NUMBER = /(\d[\d,_]*(?:\.\d+)?)\s*(K|M)?/gi;
const MAX_MARK = /max(?:imum)?\b|最大/i;

/**
 * token 数：K=1000、M=1000000。单元格里只有一个数就取它；多个数时只认带 max / maximum / 最大
 * 标注的那个（标注前后的最近数字）；其余算取不出。
 */
export function tokenCountOf(cell: string | undefined): { value?: number; reason?: string } {
  if (!cell || !cell.trim()) return { reason: '单元格为空' };
  const found: Array<{ value: number; at: number; end: number }> = [];
  for (const match of cell.matchAll(TOKEN_NUMBER)) {
    const raw = Number(match[1]!.replace(/[,_]/g, ''));
    if (!Number.isFinite(raw)) continue;
    const unit = (match[2] ?? '').toUpperCase();
    const value = unit === 'K' ? raw * 1_000 : unit === 'M' ? raw * 1_000_000 : raw;
    const at = match.index ?? 0;
    found.push({ value, at, end: at + match[0].length });
  }
  const numbers = found.filter((item) => Number.isInteger(item.value) && item.value > 0);
  if (numbers.length === 0) return { reason: `取不出 token 数（原文：${cell.trim()}）` };
  if (numbers.length === 1) return { value: numbers[0]!.value };
  const mark = MAX_MARK.exec(cell);
  if (mark) {
    const markAt = mark.index + mark[0].length;
    // 标注之后的数字优先（「MAXIMUM: 8K」），没有才取标注之前最近的（「8K MAXIMUM」）。
    const after = numbers.filter((item) => item.at >= markAt).sort((a, b) => a.at - b.at);
    if (after.length) return { value: after[0]!.value };
    const before = numbers.filter((item) => item.end <= markAt).sort((a, b) => b.end - a.end);
    if (before.length) return { value: before[0]!.value };
  }
  return { reason: `单元格里有多个数字但没有 max / maximum / 最大 标注（原文：${cell.trim()}）` };
}

/** 合法模型名：小写字母、数字、点、连字符、下划线、冒号、斜杠。读、写、解析共用这一个判定。 */
const MODEL_NAME = /^[a-z0-9][a-z0-9._:\/-]*$/;

export function isValidModelName(name: string): boolean {
  return MODEL_NAME.test(name);
}

/** 模型名：去掉链接、脚注与括号说明，小写；空白换成连字符，点保留（型号 id 里的点有意义）。 */
export function modelNameFromText(text: string): string {
  const name = cleanCellText(text)
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '');
  return isValidModelName(name) ? name : '';
}

/** 展示名转型号：Markdown 表里写的是「Claude Sonnet 4.5」，空格与点都当作连字符。 */
export function displayModelName(text: string): string {
  const name = modelNameFromText(text);
  const dashed = name.replace(/\./g, '-');
  return isValidModelName(dashed) ? dashed : '';
}

/** 去掉脚注、链接与成对的括号说明（括号可以嵌套，逐层由内向外去）。 */
export function cleanCellText(text: string): string {
  let out = text
    .replace(/<sup\b[\s\S]*?<\/sup>/gi, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
  for (;;) {
    const next = out.replace(/\([^()]*\)/g, ' ').replace(/（[^（）]*）/g, ' ');
    if (next === out) break;
    out = next;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** 按列映射从一行单元格里取字段；取不出的字段逐条记下原文。 */
export function entryFromCells(
  model: string,
  cells: string[],
  columns: ModelPriceColumns,
): { entry?: PartialEntry; problems: string[] } {
  const entry: PartialEntry = { model };
  const problems: string[] = [];
  for (const key of TABLE_FIELDS) {
    const index = columns[key];
    if (index === undefined) continue;
    const cell = cells[index];
    // 这一行没有这一列（表格本身少一列）：这个字段不提供，不算取不出。
    if (cell === undefined) continue;
    if (key === 'maxOutputTokens' || key === 'contextWindow') {
      const token = tokenCountOf(cell);
      if (token.value === undefined) {
        problems.push(`${key === 'maxOutputTokens' ? '单次输出上限' : '上下文长度'}${token.reason ? `：${token.reason}` : '取不出数值'}`);
        continue;
      }
      entry[key] = token.value;
      continue;
    }
    const value = priceOf(cell);
    if (value === undefined) {
      problems.push(`${key} 取不出数值（原文：${cell}）`);
      continue;
    }
    if (key === 'cacheWrite') entry.cacheWrite5m = value;
    else entry[key] = value;
  }
  if (problems.length) return { problems };
  return { entry, problems };
}
