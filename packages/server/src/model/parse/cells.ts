// 单元格取值：从一格文字里读单价，按列映射把一行单元格变成单价字段。
import type { ModelPriceColumns, UnitPrice } from '@tandem/protocol';
import { COLUMN_KEYS } from '../normalize.js';

export function priceOf(cell: string | undefined): number | undefined {
  if (!cell) return undefined;
  const match = cell.replace(/,/g, '').match(/\$?\s*([\d]+(?:\.[\d]+)?)/);
  return match ? Number(match[1]) : undefined;
}

/** 按列映射从单元格里取单价（cacheWrite 指 5m）。 */
export function ratesFromCells(cells: string[], columns: ModelPriceColumns): Partial<UnitPrice> {
  const rates: Partial<UnitPrice> = {};
  for (const key of COLUMN_KEYS) {
    if (key === 'model') continue;
    const index = columns[key];
    if (index === undefined) continue;
    const value = priceOf(cells[index]);
    if (value === undefined) continue;
    if (key === 'cacheWrite') rates.cacheWrite5m = value;
    else if (key === 'cacheWrite1h') rates.cacheWrite1h = value;
    else rates[key] = value;
  }
  return rates;
}
