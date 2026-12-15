// HTML 表格解析规则：table 选择器 + 列映射（一行一个模型）或转置（一列一个模型）。
import type { ModelPriceRule } from '@tandem/protocol';
import { plainText } from './plain.js';
import { columnsRows, pickMatch, transposeRows, type RuleRows } from './table.js';

type HtmlTableRule = Extract<ModelPriceRule, { type: 'html-table' }>;

/** 在 HTML 里按规则解析价格行；单价单元格可写成 "$x / MTok"。 */
export function parseHtmlTable(text: string, rule: HtmlTableRule): RuleRows {
  const matches = findTables(text, rule.table);
  if (!matches.length) throw new Error(`没有找到价格表格（${rule.table}）`);
  const table = pickMatch(matches, rule.nth);
  const grid = tableGrid(table);
  return 'transpose' in rule ? transposeRows(grid, rule, 'id', text) : columnsRows(grid, rule.columns);
}

/** 展开 colspan / rowspan 后的单元格网格；同一格的合并区域都填上该格文字。 */
export function tableGrid(table: string): string[][] {
  const grid: string[][] = [];
  const occupied = new Set<string>();
  let rowIndex = 0;
  for (const row of table.matchAll(/<tr\b[\s\S]*?<\/tr>/gi)) {
    let column = 0;
    for (const cell of row[0].matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi)) {
      while (occupied.has(`${rowIndex},${column}`)) column++;
      const attrs = cell[1] ?? '';
      const colspan = spanOf(attrs, 'colspan');
      const rowspan = spanOf(attrs, 'rowspan');
      const value = plainText(cell[2] ?? '');
      for (let dr = 0; dr < rowspan; dr++) {
        for (let dc = 0; dc < colspan; dc++) {
          const r = rowIndex + dr;
          const c = column + dc;
          grid[r] = grid[r] ?? [];
          grid[r]![c] = value;
          occupied.add(`${r},${c}`);
        }
      }
      column += colspan;
    }
    rowIndex++;
  }
  return grid;
}

/** 合并格子的跨度；属性缺省时按 HTML 的默认值 1 处理。 */
function spanOf(attrs: string, name: 'colspan' | 'rowspan'): number {
  const match = attrs.match(new RegExp(`${name}=["']?(\\d+)`, 'i'));
  const value = match ? Number(match[1]) : Number.NaN;
  return Number.isInteger(value) && value > 0 ? value : 1;
}

/** 只接受 table 选择器：`table`、`table#id`、`#id`、`table.class`。 */
function findTables(text: string, selector: string): string[] {
  const value = selector.trim();
  const id = value.match(/#([\w-]+)/)?.[1];
  const cls = value.match(/\.([\w-]+)/)?.[1];
  const out: string[] = [];
  for (const match of text.matchAll(/<table\b[^>]*>[\s\S]*?<\/table>/gi)) {
    const open = match[0].slice(0, match[0].indexOf('>') + 1);
    if (id && !new RegExp(`\\bid=["']${id}["']`).test(open)) continue;
    if (cls && !new RegExp(`\\bclass=["'][^"']*\\b${cls}\\b`).test(open)) continue;
    out.push(match[0]);
  }
  return out;
}
