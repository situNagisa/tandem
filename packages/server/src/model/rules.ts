// 解析规则的校验与归一：一条规则写明官方页面地址、读取停止标记、类型与字段映射。
import type { ModelPriceColumns, ModelPriceRule, ModelPriceRows } from '@tandem/protocol';
import { TABLE_FIELDS } from './parse/cells.js';

const RULE_TYPES = ['json', 'html-table', 'markdown-table', 'script-table'] as const;
const ROW_LABEL_FIELDS = TABLE_FIELDS;

function fail(index: number, message: string): never {
  throw new Error(`第 ${index + 1} 条规则：${message}`);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function columnsOf(raw: unknown, index: number): ModelPriceColumns {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(index, '缺少 columns');
  const map = raw as Record<string, unknown>;
  const model = Number(map.model);
  if (!Number.isInteger(model) || model < 0) fail(index, 'columns.model 需要是非负整数');
  const columns: ModelPriceColumns = { model };
  let mapped = 0;
  for (const key of ROW_LABEL_FIELDS) {
    if (map[key] === undefined) continue;
    const value = Number(map[key]);
    if (!Number.isInteger(value) || value < 0) fail(index, `columns.${key} 需要是非负整数`);
    columns[key] = value;
    mapped++;
  }
  if (!mapped) fail(index, 'columns 至少映射一个字段（除 model 外）');
  return columns;
}

function rowsOf(raw: unknown, index: number): ModelPriceRows {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(index, '转置表缺少 rows');
  const map = raw as Record<string, unknown>;
  const rows: ModelPriceRows = {};
  for (const key of ROW_LABEL_FIELDS) {
    const label = text(map[key]);
    if (label) rows[key] = label;
  }
  if (!Object.keys(rows).length) fail(index, 'rows 至少映射一个字段');
  return rows;
}

function withShape(
  base: { url: string; until?: string },
  type: 'html-table' | 'markdown-table',
  raw: Record<string, unknown>,
  index: number,
): ModelPriceRule {
  const table = type === 'html-table' ? text(raw.table) : text(raw.header);
  if (!table) fail(index, type === 'html-table' ? '缺少 table 选择器' : '缺少 header（表头文字）');
  if (raw.nth !== undefined && (!Number.isInteger(raw.nth) || (raw.nth as number) < 1)) {
    fail(index, 'nth 需要是从 1 起的整数');
  }
  const nth = raw.nth !== undefined ? { nth: raw.nth as number } : {};
  const head = type === 'html-table' ? { type, table, ...nth } : { type, header: table, ...nth };
  if (raw.transpose === true) {
    const modelRow = text(raw.modelRow);
    if (!modelRow) fail(index, '转置表缺少 modelRow（型号行首列文字）');
    const variant = text(raw.variant);
    return {
      ...base,
      ...head,
      transpose: true,
      modelRow,
      rows: rowsOf(raw.rows, index),
      ...(variant ? { variant } : {}),
    } as ModelPriceRule;
  }
  return { ...base, ...head, columns: columnsOf(raw.columns, index) } as ModelPriceRule;
}

/** 校验并归一一条或多条规则；失败时抛出「第 N 条规则：哪个字段」的错误。 */
export function parseRules(raw: unknown): ModelPriceRule[] {
  if (!Array.isArray(raw)) throw new Error('rules 需要是数组');
  return raw.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail(index, '需要是对象');
    const rule = item as Record<string, unknown>;
    const url = text(rule.url);
    if (!url) fail(index, '缺少 url');
    if (!/^https?:\/\//i.test(url)) fail(index, 'url 需要以 http:// 或 https:// 开头');
    const until = text(rule.until);
    const base = { url, ...(until ? { until } : {}) };
    const type = rule.type;
    if (!RULE_TYPES.includes(type as (typeof RULE_TYPES)[number])) {
      fail(index, `type 需要是 ${RULE_TYPES.join(' / ')} 之一`);
    }
    if (type === 'json') {
      const path = text(rule.path);
      if (!path) fail(index, 'JSON 规则缺少 path');
      return { ...base, type: 'json', path };
    }
    if (type === 'script-table') {
      return { ...base, type: 'script-table', columns: columnsOf(rule.columns, index) };
    }
    return withShape(base, type as 'html-table' | 'markdown-table', rule, index);
  });
}

/** 数据文件里的规则：逐条校验，无效的那条丢弃（数据文件由本进程写入）。 */
export function normalizeRules(raw: unknown): ModelPriceRule[] {
  if (!Array.isArray(raw)) return [];
  const rules: ModelPriceRule[] = [];
  for (const item of raw) {
    try {
      rules.push(...parseRules([item]));
    } catch {
      continue;
    }
  }
  return rules;
}
