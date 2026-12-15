// 表格形状：一行一个模型（columns）或一列一个模型（transpose），从展开后的网格取条目。
import type { ModelPriceColumns, ModelPriceRows, TimePriceTier, UnitPrice } from '@tandem/protocol';
import { displayModelName, modelNameFromText } from '../model-name.js';
import type { TimeTiersSpec } from '../rules.js';
import { isValidTimeZone, tiersProblem } from '../tiers.js';
import {
  TABLE_FIELDS,
  cleanCellText,
  entryFromCells,
  isNotApplicable,
  priceOf,
  tierMarkerOf,
  tokenCountOf,
  type PartialEntry,
} from './cells.js';
import { withPromptTiers, type TierItem } from './tiers.js';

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
  timeTiers?: TimeTiersSpec;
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

/** 一行一个模型的表：逐个模型取列映射的字段；第一行是表头（Model / 模型）时跳过。 */
export function columnsRows(grid: string[][], columns: ModelPriceColumns): RuleRows {
  const rows: PartialEntry[] = [];
  const skipped: SkippedRow[] = [];
  const tiers = new Map<string, TierItem[]>();
  const data = grid.filter((cells) => cells.length > 0 && cells.some((cell) => cell.trim()));
  for (const [index, cells] of data.entries()) {
    const head = (cells[columns.model] ?? '').trim().toLowerCase();
    if (index === 0 && /^(model|model name|model id|模型|型号)$/.test(head)) continue;
    const cell = cells[columns.model] ?? '';
    const tier = tierMarkerOf(cell);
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
    if (tier.from === undefined || (tier.to !== undefined && tier.from === undefined)) {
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

/** 一列一个模型的表：型号行给出各列模型名，字段行按首列文字匹配后取各模型的单元格。 */
export function transposeRows(grid: string[][], shape: TransposeShape, style: NameStyle, text = ''): RuleRows {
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

  if (shape.timeTiers) {
    return timeTierRows(grid, shape, shape.timeTiers, text, headerIndex, modelColumns, headerSkipped);
  }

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

const PRICE_KEYS = TABLE_FIELDS.filter((key) => key !== 'maxOutputTokens' && key !== 'contextWindow');

/** 时间段档（MODEL-44）：每个型号按各档的 variant 行取单价，时区、星期与时间窗从页面写明的那句话取。 */
function timeTierRows(
  grid: string[][],
  shape: TransposeShape,
  spec: TimeTiersSpec,
  text: string,
  headerIndex: number,
  modelColumns: Array<{ column: number; model: string }>,
  headerSkipped: SkippedRow[],
): RuleRows {
  const sentence = new RegExp(spec.sentence).exec(text);
  if (!sentence || !sentence[1]) throw new Error(`页面里没有匹配到时段说明（${spec.sentence}）`);
  const timezone = sentence[1].trim();
  if (!isValidTimeZone(timezone)) throw new Error(`时段说明里的时区「${timezone}」不是 Intl 认的时区名`);
  const said = sentence[0];
  const tiers: TimePriceTier[] = spec.tiers.map((tier) => {
    if (tier.otherwise) return { kind: 'time', id: tier.id, label: tier.label, timezone, otherwise: true, rates: { input: 0, output: 0 } };
    const windows = [...said.matchAll(new RegExp(tier.windows!, 'g'))].map((match) => ({
      start: (match[1] ?? '').trim(),
      end: (match[2] ?? '').trim(),
    }));
    if (!windows.length) throw new Error(`档位 ${tier.id} 的 windows「${tier.windows}」在时段说明里没有匹配到时间窗`);
    return {
      kind: 'time',
      id: tier.id,
      label: tier.label,
      timezone,
      windows,
      ...(tier.weekdays ? { weekdays: weekdaysOf(said, tier.id, tier.weekdays) } : {}),
      rates: { input: 0, output: 0 },
    };
  });
  const tierProblem = tiersProblem(tiers);
  if (tierProblem) throw new Error(`时间档 ${tierProblem}`);

  const problems = new Map<string, string[]>();
  const note = (model: string, reason: string) => {
    const list = problems.get(model) ?? [];
    list.push(reason);
    problems.set(model, list);
  };
  const read = (label: string, variant: string | undefined, key: string, column: number): { value?: number; skip?: boolean; problem?: string } => {
    const row = fieldRows(grid, headerIndex, label, variant, key);
    const cell = row[column];
    if (cell === undefined) return { skip: true };
    const parsed = fieldValue(key as (typeof TABLE_FIELDS)[number], cell);
    if (parsed.notApplicable) return { skip: true };
    return parsed.value === undefined ? { problem: parsed.problem ?? `${key} 取不出数值` } : { value: parsed.value };
  };

  const limits = new Map<string, PartialEntry>();
  for (const key of ['maxOutputTokens', 'contextWindow'] as const) {
    const label = shape.rows[key];
    if (!label) continue;
    for (const { column, model } of modelColumns) {
      const got = read(label, undefined, key, column);
      if (got.value === undefined) {
        if (got.problem) note(model, got.problem);
        continue;
      }
      limits.set(model, { ...limits.get(model), model, [key]: got.value });
    }
  }
  const rates = new Map<string, Array<Partial<UnitPrice>>>();
  for (const [index, tier] of spec.tiers.entries()) {
    for (const { column, model } of modelColumns) {
      const rate: Partial<UnitPrice> = {};
      for (const key of PRICE_KEYS) {
        const label = shape.rows[key];
        if (!label) continue;
        const got = read(label, tier.variant, key, column);
        if (got.value === undefined) {
          if (got.problem) note(model, `档位 ${tier.id}：${got.problem}`);
          continue;
        }
        if (key === 'cacheWrite') rate.cacheWrite5m = got.value;
        else rate[key as keyof UnitPrice] = got.value;
      }
      const list = rates.get(model) ?? [];
      list[index] = rate;
      rates.set(model, list);
    }
  }

  const rows: PartialEntry[] = [];
  const skipped: SkippedRow[] = [...headerSkipped];
  for (const { column, model } of modelColumns) {
    const bad = problems.get(model);
    const list = rates.get(model) ?? [];
    const complete = list.length === tiers.length && list.every((rate) => rate?.input !== undefined && rate?.output !== undefined);
    if (bad?.length || !complete) {
      skipped.push({
        text: grid.map((row) => (row[column] ?? '').trim()).filter(Boolean).join(' | '),
        reason: bad?.length ? bad.join('；') : '有的档位取不出输入或输出单价',
      });
      continue;
    }
    rows.push({ model, ...limits.get(model), tiers: tiers.map((tier, index) => ({ ...tier, rates: list[index] as UnitPrice })) });
  }
  return { rows, skipped };
}

/** 星期：weekdays 正则在时段说明里匹配到的那段文字，按名字与「through / to / -」连接词解析成 1–7。 */
function weekdaysOf(said: string, tierId: string, pattern: string): number[] {
  const matched = new RegExp(pattern).exec(said);
  if (!matched) throw new Error(`档位 ${tierId} 的 weekdays「${pattern}」在时段说明里没有匹配到星期`);
  const found = [...matched[0].matchAll(/\b(mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b/gi)].map(
    (match) => ({ day: WEEKDAYS[match[1]!.toLowerCase().slice(0, 3)]!, start: match.index ?? 0, end: (match.index ?? 0) + match[0].length }),
  );
  if (!found.length) throw new Error(`档位 ${tierId} 的 weekdays「${pattern}」里没有星期名`);
  const days = new Set<number>();
  for (const [index, item] of found.entries()) {
    days.add(item.day);
    const next = found[index + 1];
    if (next && /^\s*(?:through|thru|to|[-–—])\s*$/i.test(matched[0].slice(item.end, next.start))) {
      if (next.day < item.day) throw new Error(`档位 ${tierId} 的星期范围「${matched[0]}」从后一天开始，不支持跨周末`);
      for (let day = item.day; day <= next.day; day++) days.add(day);
    }
  }
  return [...days].sort((left, right) => left - right);
}

const WEEKDAYS: Record<string, number> = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 7 };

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
    if (!matched.length) throw new Error(`字段 ${key} 没有找到 variant「${variant}」的行`);
  }
  if (matched.length > 1) {
    const lines = matched.map((row) => row.filter((cell) => cell.trim()).slice(0, 1).join('')).join('、');
    throw new Error(
      `字段 ${key} 匹配到多行（${lines}），${variant ? `按 variant「${variant}」仍无法区分` : '需要 variant 区分'}`,
    );
  }
  return matched[0]!;
}
