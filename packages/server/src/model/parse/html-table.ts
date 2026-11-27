// HTML 表格解析规则：table 选择器 + 列下标；转置表（型号为列、价格项为行）单独处理。
import type { ModelPriceEntry, ModelPriceRule, UnitPrice } from '@tandem/protocol';
import { ROW_KEYS, normalizeEntry } from '../normalize.js';
import { priceOf, ratesFromCells } from './cells.js';

type HtmlTableRule = Extract<ModelPriceRule, { type: 'html-table' }>;

/** 在 HTML 里按规则（table 选择器 + 列下标）解析价格行；单价单元格可写成 "$x / MTok"。 */
export function parseHtmlTable(text: string, rule: HtmlTableRule): ModelPriceEntry[] {
  const table = findTable(text, rule.table);
  if (!table) throw new Error(`没有找到价格表格（${rule.table ?? 'table'}）`);
  if (rule.transpose) return parseTransposedTable(table, rule);
  const columns = rule.columns ?? {};
  const out: ModelPriceEntry[] = [];
  for (const row of table.matchAll(/<tr[\s\S]*?<\/tr>/gi)) {
    const cells = [...row[0].matchAll(/<t[dh][\s\S]*?<\/t[dh]>/gi)].map((cell) => plainText(cell[0]));
    const model = cells[columns.model ?? 0] ?? '';
    if (!model || !/^[A-Za-z][\w.\-/:]*$/.test(model)) continue;
    const entry = normalizeEntry({ model, ...ratesFromCells(cells, columns) });
    if (entry) out.push(entry);
  }
  return out;
}

/**
 * 转置表：型号是列、价格项是行。先把 colspan/rowspan 展开成完整网格，
 * 再按 `rows` 的行文字取每个价格项；同一项有多行时用 `variant` 选（如 PEAK）。
 */
function parseTransposedTable(table: string, rule: HtmlTableRule): ModelPriceEntry[] {
  const grid = tableGrid(table);
  const marker = (rule.modelRow ?? 'MODEL').toLowerCase();
  let headerIndex = -1;
  let markerIndex = -1;
  for (let i = 0; i < grid.length; i++) {
    const row = grid[i] ?? [];
    const index = row.findIndex((cell) => cell.trim().toLowerCase() === marker);
    if (index >= 0 && row.slice(index + 1).some((cell) => isModelName(cell))) {
      headerIndex = i;
      markerIndex = index;
      break;
    }
  }
  if (headerIndex < 0) throw new Error(`没有找到型号行（${rule.modelRow ?? 'MODEL'}）`);
  const header = grid[headerIndex] ?? [];
  const modelColumns: Array<{ column: number; model: string }> = [];
  for (let column = markerIndex + 1; column < header.length; column++) {
    const model = (header[column] ?? '').trim();
    if (!model || !isModelName(model) || model.toLowerCase() === marker) continue;
    if (modelColumns.some((item) => item.model === model.toLowerCase())) continue;
    modelColumns.push({ column, model: model.toLowerCase() });
  }
  if (!modelColumns.length) throw new Error('型号行里没有型号名');
  const labels = rule.rows ?? {};
  const rates = new Map<string, Partial<UnitPrice>>();
  for (const row of grid) {
    if (!row) continue;
    const hasVariant = !rule.variant || row.some((cell) => cell.trim().toLowerCase() === rule.variant!.toLowerCase());
    if (!hasVariant) continue;
    for (const key of ROW_KEYS) {
      const label = labels[key];
      if (!label || !row.some((cell) => cell.toLowerCase().includes(label.toLowerCase()))) continue;
      for (const { column, model } of modelColumns) {
        const value = priceOf(row[column]);
        if (value === undefined) continue;
        const currentRates = rates.get(model) ?? {};
        if (key === 'cacheWrite') currentRates.cacheWrite5m = value;
        else if (key === 'cacheWrite1h') currentRates.cacheWrite1h = value;
        else currentRates[key] = value;
        rates.set(model, currentRates);
      }
    }
  }
  return [...rates].map(([model, values]) => normalizeEntry({ model, ...values })).filter((entry): entry is ModelPriceEntry => !!entry);
}

/** 展开 colspan / rowspan 后的单元格网格；同一格的合并区域都填上该格文字。 */
function tableGrid(table: string): string[][] {
  const grid: string[][] = [];
  const occupied = new Set<string>();
  let rowIndex = 0;
  for (const row of table.matchAll(/<tr\b[\s\S]*?<\/tr>/gi)) {
    let column = 0;
    for (const cell of row[0].matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi)) {
      while (occupied.has(`${rowIndex},${column}`)) column++;
      const attrs = cell[1] ?? '';
      const colspan = Math.max(1, Number(attrs.match(/colspan=["']?(\d+)/i)?.[1] ?? 1));
      const rowspan = Math.max(1, Number(attrs.match(/rowspan=["']?(\d+)/i)?.[1] ?? 1));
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

/** 只接受 table 选择器：`table`、`table#id`、`#id`、`table.class`。 */
function findTable(text: string, selector?: string): string | undefined {
  const value = (selector ?? 'table').trim();
  const id = value.match(/#([\w-]+)/)?.[1];
  const cls = value.match(/\.([\w-]+)/)?.[1];
  for (const match of text.matchAll(/<table\b[^>]*>[\s\S]*?<\/table>/gi)) {
    const open = match[0].slice(0, match[0].indexOf('>') + 1);
    if (id && !new RegExp(`\\bid=["']${id}["']`).test(open)) continue;
    if (cls && !new RegExp(`\\bclass=["'][^"']*\\b${cls}\\b`).test(open)) continue;
    return match[0];
  }
  return undefined;
}

function plainText(html: string): string {
  return html
    // sup 是脚注编号（如 deepseek-flash<sup>(1)</sup>），不能混进型号名。
    .replace(/<sup\b[\s\S]*?<\/sup>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function isModelName(value: string): boolean {
  return /^[A-Za-z][\w.\-/:]*$/.test(value);
}
