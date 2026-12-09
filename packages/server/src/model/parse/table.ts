// 表格形状：一行一个模型（columns）或一列一个模型（transpose），从展开后的网格取条目。
import type { ModelPriceColumns, ModelPriceRows, UnitPrice } from '@tandem/protocol';
import { displayModelName, modelNameFromText } from '../model-name.js';
import {
  TABLE_FIELDS,
  cleanCellText,
  entryFromCells,
  isNotApplicable,
  priceOf,
  tokenCountOf,
  type PartialEntry,
} from './cells.js';

export interface SkippedRow {
  text: string;
  reason: string;
  kind?: 'missing-label';
}

export interface RuleRows {
  rows: PartialEntry[];
  skipped: SkippedRow[];
}

/** 从匹配到的多张表里取第 nth 张（从 1 起）；多张而未指定、或 nth 超范围都失败。 */
export function pickMatch<T>(matches: T[], nth: number | undefined): T {
  if (matches.length === 1 && nth === undefined) return matches[0]!;
  if (nth === undefined) throw new Error(`匹配到 ${matches.length} 张表，请写 nth 指定第几张`);
  if (!Number.isInteger(nth) || nth < 1 || nth > matches.length) {
    throw new Error(`匹配到 ${matches.length} 张表，没有第 ${nth} 张`);
  }
  return matches[nth - 1]!;
}

export interface TransposeShape {
  modelRow: string;
  rows: ModelPriceRows;
  variant?: string;
}

/** 型号行里写的是型号 id（HTML）还是展示名（Markdown 表）。 */
type NameStyle = 'id' | 'display';

function fieldValue(
  key: (typeof TABLE_FIELDS)[number],
  cell: string | undefined,
): { value?: number; problem?: string; notApplicable?: boolean } {
  if (isNotApplicable(cell)) return { notApplicable: true };
  if (key === 'maxOutputTokens' || key === 'contextWindow') {
    const label = key === 'maxOutputTokens' ? '单次输出上限' : '上下文长度';
    const token = tokenCountOf(cell);
    return token.value === undefined
      ? { problem: `${label}${token.reason ? `：${token.reason}` : '取不出数值'}` }
      : { value: token.value };
  }
  const value = priceOf(cell);
  return value === undefined ? { problem: `${key} 取不出数值（原文：${String(cell)}）` } : { value };
}

/** 型号格里的价格档位标记（如「≤ 512k input tokens」「> 512k input tokens」）：命中时这一行是分档行。 */
const TIER_MARKER =
  /(≤|<=|>=|>|over|under|above|below|more than|less than)\s*(\d[\d.,]*\s*[kKmM]?)\s*(?:input\s+|prompt\s+)?tokens?\b/i;

interface TierRow {
  threshold: number;
  marker: string;
  entry: PartialEntry;
  text: string;
}

/** 一行一个模型的表：逐个模型取列映射的字段；第一行是表头（Model / 模型）时跳过。 */
export function columnsRows(grid: string[][], columns: ModelPriceColumns): RuleRows {
  const rows: PartialEntry[] = [];
  const skipped: SkippedRow[] = [];
  const tiers = new Map<string, TierRow[]>();
  const data = grid.filter((cells) => cells.length > 0 && cells.some((cell) => cell.trim()));
  for (const [index, cells] of data.entries()) {
    const head = (cells[columns.model] ?? '').trim().toLowerCase();
    if (index === 0 && /^(model|model name|model id|模型|型号)$/.test(head)) continue;
    const cell = cells[columns.model] ?? '';
    const tier = TIER_MARKER.exec(cell);
    // 型号格里的 `>` 之后是附注（如 qwen4-max > [Cache unit price](…)），型号取 `>` 之前；
    // 写明档位时型号取档位标记之前。
    const modelCell = tier ? cell.slice(0, tier.index) : cell.split('>')[0]!;
    const raw = cleanCellText(modelCell);
    const model = modelNameFromText(modelCell);
    const text = cells.map((value) => value.trim()).filter(Boolean).join(' | ');
    if (!model) {
      // 看着像型号（含拉丁字母）但去不干净：整行进 skipped，不产出带括号/空格的模型名。
      if (/[A-Za-z]/.test(raw)) skipped.push({ text, reason: `模型名不合法（原文：${raw}）` });
      continue;
    }
    const parsed = entryFromCells(model, cells, columns);
    if (!parsed.entry) {
      skipped.push({ text, reason: parsed.problems.join('；') });
      continue;
    }
    if (!tier) {
      rows.push(parsed.entry);
      continue;
    }
    const threshold = tokenCountOf(tier[2]).value;
    if (threshold === undefined) {
      skipped.push({ text, reason: `档位阈值取不出数值（原文：${tier[2].trim()}）` });
      continue;
    }
    const list = tiers.get(model) ?? [];
    list.push({ threshold, marker: tier[0].trim(), entry: parsed.entry, text });
    tiers.set(model, list);
  }
  for (const [model, list] of tiers) {
    list.sort((left, right) => left.threshold - right.threshold);
    const plain = rows.find((row) => row.model === model);
    // 没有档位标记的那行是单价；全是分档行时，阈值最小的那行是单价。
    const base = plain ?? list.shift()!.entry;
    if (!plain) rows.push(base);
    const second = list.shift();
    if (!second) continue;
    if (second.entry.input === undefined || second.entry.output === undefined) {
      skipped.push({ text: second.text, reason: '第二档价格取不出输入或输出单价' });
    } else {
      base.longPrompt = { threshold: second.threshold, rates: ratesOf(second.entry) };
    }
    if (list.length) {
      skipped.push({
        text: model,
        reason: `还有第 3 档及以后「${list.map((row) => row.marker).join('」「')}」，数据文件只记第一档与第二档`,
      });
    }
  }
  return { rows, skipped };
}

/** 分段价的费率：单价各项，不带型号名。 */
function ratesOf(entry: PartialEntry): UnitPrice {
  return {
    input: entry.input!,
    output: entry.output!,
    ...(entry.cacheRead !== undefined ? { cacheRead: entry.cacheRead } : {}),
    ...(entry.cacheWrite5m !== undefined ? { cacheWrite5m: entry.cacheWrite5m } : {}),
    ...(entry.cacheWrite1h !== undefined ? { cacheWrite1h: entry.cacheWrite1h } : {}),
  };
}

/** 一列一个模型的表：型号行给出各列模型名，字段行按首列文字匹配后取各模型的单元格。 */
export function transposeRows(grid: string[][], shape: TransposeShape, style: NameStyle): RuleRows {
  const nameOf = style === 'display' ? displayModelName : modelNameFromText;
  const marker = shape.modelRow.trim().toLowerCase();
  let headerIndex = -1;
  let markerIndex = -1;
  for (let i = 0; i < grid.length; i++) {
    const row = grid[i] ?? [];
    const index = row.findIndex((cell) => cell.trim().toLowerCase() === marker);
    if (index < 0) continue;
    const models = row.slice(index + 1).map(nameOf).filter((name) => name && name !== marker);
    if (models.length) {
      headerIndex = i;
      markerIndex = index;
      break;
    }
  }
  if (headerIndex < 0) throw new Error(`没有找到型号行（${shape.modelRow}）`);
  const header = grid[headerIndex] ?? [];
  const modelColumns: Array<{ column: number; model: string }> = [];
  const headerSkipped: SkippedRow[] = [];
  for (let column = markerIndex + 1; column < header.length; column++) {
    const raw = cleanCellText(header[column] ?? '');
    const model = nameOf(header[column] ?? '');
    if (!model || model === marker) {
      if (raw && model !== marker && /[A-Za-z]/.test(raw)) {
        headerSkipped.push({ text: raw, reason: `模型名不合法（原文：${raw}）` });
      }
      continue;
    }
    if (modelColumns.some((item) => item.model === model)) continue;
    modelColumns.push({ column, model });
  }
  if (!modelColumns.length) throw new Error('型号行里没有型号名');

  const values = new Map<string, PartialEntry>();
  const problems = new Map<string, string[]>();
  for (const key of TABLE_FIELDS) {
    const label = shape.rows[key];
    if (!label) continue;
    const matched = fieldRows(grid, headerIndex, label, shape.variant, key);
    for (const { column, model } of modelColumns) {
      // 这一行没有这一列（表格本身少一列）：这个字段不提供，不算取不出。
      if (matched[column] === undefined) continue;
      const parsed = fieldValue(key, matched[column]);
      if (parsed.notApplicable) continue;
      if (parsed.value === undefined) {
        const list = problems.get(model) ?? [];
        list.push(parsed.problem ?? `${key} 取不出数值`);
        problems.set(model, list);
        continue;
      }
      const entry = values.get(model) ?? { model };
      if (key === 'maxOutputTokens' || key === 'contextWindow') entry[key] = parsed.value;
      else if (key === 'cacheWrite') entry.cacheWrite5m = parsed.value;
      else entry[key] = parsed.value;
      values.set(model, entry);
    }
  }

  const rows: PartialEntry[] = [];
  const skipped: SkippedRow[] = [...headerSkipped];
  for (const { column, model } of modelColumns) {
    const bad = problems.get(model);
    if (bad?.length) {
      skipped.push({ text: grid.map((row) => (row[column] ?? '').trim()).filter(Boolean).join(' | '), reason: bad.join('；') });
      continue;
    }
    const entry = values.get(model);
    if (entry) rows.push(entry);
  }
  return { rows, skipped };
}

/** 字段行：首列文字包含 label；同字段多行时用 variant 选一行，选不出唯一行即失败。 */
function fieldRows(
  grid: string[][],
  headerIndex: number,
  label: string,
  variant: string | undefined,
  key: string,
): string[] {
  const want = label.trim().toLowerCase();
  let matched = grid.filter(
    (row, index) =>
      index !== headerIndex &&
      row.some((cell) => cell.trim().toLowerCase().includes(want)),
  );
  if (matched.length === 0) throw new Error(`没有找到「${label}」行`);
  if (matched.length > 1 && variant) {
    const v = variant.trim().toLowerCase();
    const exact = matched.filter((row) => row.some((cell) => cell.trim().toLowerCase() === v));
    matched = exact.length ? exact : matched.filter((row) => row.some((cell) => cell.trim().toLowerCase().includes(v)));
  }
  if (matched.length > 1) {
    const lines = matched.map((row) => row.filter((cell) => cell.trim()).slice(0, 1).join('')).join('、');
    throw new Error(
      `字段 ${key} 匹配到多行（${lines}），${variant ? `按 variant「${variant}」仍无法区分` : '需要 variant 区分'}`,
    );
  }
  return matched[0]!;
}
