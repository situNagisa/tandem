// 解析规则的校验与归一：一条规则写明官方页面地址、读取停止标记、类型与字段映射。
import type {
  EffortProtocol,
  ModelEffortTextItem,
  ModelPriceColumns,
  ModelPriceRule,
  ModelPriceRows,
  ModelPriceTableShape,
  ModelPriceTextItem,
  ModelTableField,
} from '@tandem/protocol';
import { TABLE_FIELDS } from './parse/cells.js';

/** 转置表的时间段档写法（协议里 ModelPriceTableShape 的 timeTiers）。 */
export type TimeTiersSpec = NonNullable<Extract<ModelPriceTableShape, { transpose: true }>['timeTiers']>;

const RULE_TYPES = ['json', 'html-table', 'markdown-table', 'script-table', 'pages', 'text', 'efforts'] as const;
const EFFORT_PROTOCOLS = ['anthropic', 'openai'] as const;
const ROW_LABEL_FIELDS = TABLE_FIELDS;
const FIELDS = new Set<string>(TABLE_FIELDS);

function fail(index: number, message: string): never {
  throw new Error(`第 ${index + 1} 条规则：${message}`);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 正则里的捕获组个数（`(?:`、`(?=`、`(?!` 不算；`(?<name>` 算）。 */
function captureCount(source: string): number {
  let count = 0;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '[') {
      i++;
      while (i < source.length && source[i] !== ']') {
        if (source[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if (ch !== '(') continue;
    if (source[i + 1] !== '?' || source[i + 2] === '<') count++;
  }
  return count;
}

function regexOf(raw: string, index: number, what: string, minCaptures: number): string {
  let compiled: RegExp;
  try {
    compiled = new RegExp(raw);
  } catch (err) {
    fail(index, `${what} 不是合法的正则（${(err as Error).message}）`);
  }
  if (captureCount(compiled.source) < minCaptures) {
    fail(index, `${what} 需要至少 ${minCaptures} 个捕获组（${minCaptures === 1 ? '第 1 个捕获组是取出的值' : '前两个捕获组是开始与结束时间'}）`);
  }
  return raw;
}

function fieldKeyOf(raw: unknown, index: number, where: string): ModelTableField {
  const key = text(raw);
  if (!key) fail(index, `${where} 缺少字段名`);
  if (!FIELDS.has(key)) {
    fail(index, `${where} 的字段「${key}」不是可用字段（可用：${TABLE_FIELDS.join(' / ')}）`);
  }
  return key as ModelTableField;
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
    if (raw.timeTiers !== undefined) {
      if (variant) fail(index, '写了 timeTiers 就不需要 variant（每一档各写自己的 variant）');
      return {
        ...base,
        ...head,
        transpose: true,
        modelRow,
        rows: rowsOf(raw.rows, index),
        timeTiers: timeTiersOf(raw.timeTiers, index),
      } as ModelPriceRule;
    }
    return {
      ...base,
      ...head,
      transpose: true,
      modelRow,
      rows: rowsOf(raw.rows, index),
      ...(variant ? { variant } : {}),
    } as ModelPriceRule;
  }
  if (raw.timeTiers !== undefined) fail(index, 'timeTiers 只能用在转置表上');
  return { ...base, ...head, columns: columnsOf(raw.columns, index) } as ModelPriceRule;
}

/** 时间段档（MODEL-44）的写法：sentence 的第 1 个捕获组是时区；每一档各写 variant 与取时间窗、星期用的正则。 */
function timeTiersOf(raw: unknown, index: number): TimeTiersSpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(index, 'timeTiers 需要是对象');
  const map = raw as Record<string, unknown>;
  const sentence = text(map.sentence);
  if (!sentence) fail(index, 'timeTiers 缺少 sentence（写明时区、星期与各时间窗的那句话）');
  if (!Array.isArray(map.tiers) || !map.tiers.length) fail(index, 'timeTiers 缺少 tiers');
  const ids = new Set<string>();
  let otherwise = 0;
  const tiers = map.tiers.map((item, itemIndex) => {
    const where = `timeTiers.tiers 第 ${itemIndex + 1} 项`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail(index, `${where}需要是对象`);
    const entry = item as Record<string, unknown>;
    const id = text(entry.id);
    if (!id.startsWith('time:')) fail(index, `${where}的 id 需要以 time: 开头`);
    if (ids.has(id)) fail(index, `${where}的 id「${id}」重复`);
    ids.add(id);
    const label = text(entry.label);
    if (!label) fail(index, `${where}缺少 label（界面显示的名字）`);
    const variant = text(entry.variant);
    if (!variant) fail(index, `${where}缺少 variant（这一档取哪一行）`);
    if (entry.otherwise === true) {
      otherwise++;
      if (entry.windows !== undefined) fail(index, `${where}是 otherwise 档，不应带 windows`);
      return { id, label, variant, otherwise: true as const };
    }
    if (entry.otherwise !== undefined) fail(index, `${where}的 otherwise 只能是 true`);
    const windows = text(entry.windows);
    if (!windows) fail(index, `${where}缺少 windows（取时间窗的正则）`);
    const weekdays = text(entry.weekdays);
    return {
      id,
      label,
      variant,
      windows: regexOf(windows, index, `${where}的 windows`, 2),
      ...(weekdays ? { weekdays: regexOf(weekdays, index, `${where}的 weekdays`, 0) } : {}),
    };
  });
  if (otherwise !== 1) fail(index, `timeTiers.tiers 需要恰好一档 otherwise（现在有 ${otherwise} 档）`);
  return { sentence: regexOf(sentence, index, 'timeTiers.sentence', 1), tiers };
}

/** 型号页上字段 → 标签文字；至少映射一个字段。 */
function pageFieldsOf(raw: unknown, index: number): Partial<Record<ModelTableField, string>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(index, '缺少 fields');
  const map = raw as Record<string, unknown>;
  const fields: Partial<Record<ModelTableField, string>> = {};
  for (const [key, value] of Object.entries(map)) {
    const field = fieldKeyOf(key, index, 'fields');
    const label = text(value);
    if (!label) fail(index, `fields.${key} 需要是非空的标签文字`);
    fields[field] = label;
  }
  if (!Object.keys(fields).length) fail(index, 'fields 至少映射一个字段（除型号名外）');
  return fields;
}

/** 句子规则的每一项：字段、正则（第 1 个捕获组是数值）与型号名通配。 */
function textItemsOf(raw: unknown, index: number): ModelPriceTextItem[] {
  if (!Array.isArray(raw) || !raw.length) fail(index, 'text 规则缺少 items');
  return raw.map((item, itemIndex) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      fail(index, `items 第 ${itemIndex + 1} 项需要是对象`);
    }
    const entry = item as Record<string, unknown>;
    const field = fieldKeyOf(entry.field, index, `items 第 ${itemIndex + 1} 项`);
    const pattern = text(entry.pattern);
    if (!pattern) fail(index, `items 第 ${itemIndex + 1} 项缺少 pattern`);
    const models = text(entry.models);
    if (!models) fail(index, `items 第 ${itemIndex + 1} 项缺少 models（型号名通配）`);
    return {
      field,
      pattern: regexOf(pattern, index, `items 第 ${itemIndex + 1} 项的 pattern`, 1),
      models,
    };
  });
}

/** 思考档位规则的每一项：协议、型号名通配、档位字段、档位与默认档的正则。 */
function effortsItemsOf(raw: unknown, index: number): ModelEffortTextItem[] {
  if (!Array.isArray(raw) || !raw.length) fail(index, 'efforts 规则缺少 items');
  return raw.map((item, itemIndex) => {
    const where = `items 第 ${itemIndex + 1} 项`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail(index, `${where}需要是对象`);
    const entry = item as Record<string, unknown>;
    const protocol = text(entry.protocol);
    if (!(EFFORT_PROTOCOLS as readonly string[]).includes(protocol)) {
      fail(index, `${where}的 protocol 需要是 ${EFFORT_PROTOCOLS.join(' / ')} 之一`);
    }
    if (!Array.isArray(entry.models) || !entry.models.length) {
      fail(index, `${where}缺少 models（型号名通配的数组）`);
    }
    const models = entry.models.map((value) => text(value));
    if (models.some((value) => !value)) fail(index, `${where}的 models 每一项都需要是非空字符串`);
    const field = text(entry.field);
    if (!field) fail(index, `${where}缺少 field（页面写明的档位字段）`);
    const levels = text(entry.levels);
    if (!levels) fail(index, `${where}缺少 levels（列出档位的正则）`);
    const def = text(entry.default);
    return {
      protocol: protocol as EffortProtocol,
      models,
      field: regexOf(field, index, `${where}的 field`, 0),
      levels: regexOf(levels, index, `${where}的 levels`, 1),
      ...(def ? { default: regexOf(def, index, `${where}的 default`, 1) } : {}),
    };
  });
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
    if (type === 'pages') {
      const link = text(rule.link);
      if (!link) fail(index, 'pages 规则缺少 link（型号页地址的正则）');
      const model = text(rule.model);
      if (model !== 'link' && model !== 'title') fail(index, "pages 规则的 model 需要是 'link' 或 'title'");
      const after = text(rule.after);
      if (rule.sections !== undefined && typeof rule.sections !== 'boolean') {
        fail(index, 'sections 需要是 true 或 false');
      }
      return {
        ...base,
        type: 'pages',
        link: regexOf(link, index, 'link', model === 'link' ? 1 : 0),
        model,
        fields: pageFieldsOf(rule.fields, index),
        ...(after ? { after } : {}),
        ...(rule.sections === true ? { sections: true } : {}),
      };
    }
    if (type === 'text') {
      return { ...base, type: 'text', items: textItemsOf(rule.items, index) };
    }
    if (type === 'efforts') {
      return { ...base, type: 'efforts', items: effortsItemsOf(rule.items, index) };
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
