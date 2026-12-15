// 逐个型号页的解析规则：索引页按 link 收集型号页地址，每页按标签取字段。
// 三种标签写法都支持：键值表的右邻格、「标签: 值」、卡片（`> [card] 标签`）的下一段；
// 标签同一行左边或右边的数也算（「1,050,000 context window」「128K max output tokens」）。
import type { ModelPriceRule, ModelTableField } from '@tandem/protocol';
import { modelNameFromText } from '../model-name.js';
import { tokenCountOf, type PartialEntry } from './cells.js';
import { findFieldValue } from './page-fields.js';
import type { RuleRows, SkippedRow } from './table.js';
import { promptTiersOf } from './tiers.js';

type PagesRule = Extract<ModelPriceRule, { type: 'pages' }>;

/** 索引页里收集到的一个型号页。 */
export interface PageLink {
  url: string;
  /** `model: 'link'` 时 link 的第 1 个捕获组。 */
  model?: string;
}

/** 抓取到正文的一个型号页。 */
export interface PageText {
  url: string;
  text: string;
  model?: string;
}

const PRICE_FIELDS = new Set<ModelTableField>([
  'input',
  'output',
  'cacheRead',
  'cacheWrite',
  'cacheWrite1h',
]);

const NO_TIERS: TierBlocks = { blocks: [], bounds: [] };


/** 索引页正文里按 link 收集型号页地址：相对地址按索引页补全，重复的只留一次。 */
export function indexPages(rule: PagesRule, text: string): PageLink[] {
  let re: RegExp;
  try {
    re = new RegExp(rule.link, 'g');
  } catch (err) {
    throw new Error(`link 不是合法的正则（${(err as Error).message}）`);
  }
  const links: PageLink[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(re)) {
    const raw = (match[0] ?? '').trim();
    if (!raw) continue;
    let url: URL;
    try {
      url = new URL(raw, rule.url);
    } catch {
      continue;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    url.hash = '';
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    links.push({ url: url.href, ...(rule.model === 'link' ? { model: match[1] ?? '' } : {}) });
  }
  if (!links.length) throw new Error(`索引页里没有匹配 link 的型号页（${rule.link}）`);
  return links;
}

/** 型号页：型号名取自 link 的捕获组或页面的一级标题，逐页按标签取字段。 */
export function parsePagesRule(rule: PagesRule, pages: PageText[]): RuleRows {
  const rows: PartialEntry[] = [];
  const skipped: SkippedRow[] = [];
  const labels = new Set<ModelTableField>();
  for (const page of pages) {
    const rawModel = rule.model === 'title' ? firstHeading(page.text) : page.model;
    const model = rawModel ? modelNameFromText(rawModel) : '';
    if (!model) {
      const what = rule.model === 'title' ? '没有一级标题' : '的链接没有型号名';
      skipped.push({ text: page.url, reason: `页面 ${page.url} ${what}，取不出型号` });
      continue;
    }
    const entry = parsePageOf(rule, page, model, skipped, labels);
    if (entry) rows.push(entry);
  }
  assertLabelsFound(rule, labels);
  return { rows, skipped };
}

/** 某个字段的标签在所有型号页上都没出现：规则失败，避免页面改版后静默取空。 */
function assertLabelsFound(rule: PagesRule, labels: Set<ModelTableField>): void {
  for (const [field, label] of fieldEntries(rule)) {
    if (!labels.has(field)) {
      throw new Error(`字段 ${field} 的标签「${label}」在所有型号页上都没有找到`);
    }
  }
}

/** 一页多型号：按 `## ` 分节，节标题的 `{% id="…" %}` 当型号名来源（如 Gemini 定价页）。 */
export function parsePagesSections(rule: PagesRule, url: string, text: string): RuleRows {
  const rows: PartialEntry[] = [];
  const skipped: SkippedRow[] = [];
  let matcher: RegExp;
  try {
    matcher = new RegExp(`^(?:${rule.link})$`);
  } catch (err) {
    throw new Error(`link 不是合法的正则（${(err as Error).message}）`);
  }
  const seen = new Set<string>();
  const labels = new Set<ModelTableField>();
  for (const section of splitSections(text)) {
    const id = /\{%\s*id="([^"]+)"\s*%\}/.exec(section.heading)?.[1] ?? '';
    if (!id) continue;
    const match = matcher.exec(id);
    if (!match) continue;
    const rawModel =
      rule.model === 'link'
        ? match[1] ?? id
        : section.heading.replace(/\{%[\s\S]*$/, '').replace(/^##\s+/, '').trim();
    const model = modelNameFromText(rawModel);
    if (!model) {
      skipped.push({ text: id, reason: `页面 ${url} 的第「${section.heading}」节型号名不合法（原文：${rawModel}）` });
      continue;
    }
    if (seen.has(model)) continue;
    seen.add(model);
    const entry = parsePageOf(rule, { url, text: section.body.join('\n') }, model, skipped, labels);
    if (entry) rows.push(entry);
  }
  assertLabelsFound(rule, labels);
  return { rows, skipped };
}

function splitSections(text: string): Array<{ heading: string; body: string[] }> {
  const out: Array<{ heading: string; body: string[] }> = [];
  let current: { heading: string; body: string[] } | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('## ')) {
      if (current) out.push(current);
      current = { heading: line, body: [] };
    } else if (current) {
      current.body.push(line);
    }
  }
  if (current) out.push(current);
  return out;
}

function firstHeading(text: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const match = /^#\s+(.+?)\s*#*\s*$/.exec(line);
    if (match) return match[1];
  }
  return undefined;
}

function parsePageOf(
  rule: PagesRule,
  page: PageText,
  model: string,
  skipped: SkippedRow[],
  labels: Set<ModelTableField>,
): PartialEntry | undefined {
  let scope = page.text;
  if (rule.after) {
    const at = page.text.indexOf(rule.after);
    if (at < 0) return undefined;
    scope = page.text.slice(at + rule.after.length);
  }

  const entries = fieldEntries(rule);
  const entry: PartialEntry = { model };
  let hasField = false;
  let hasPrice = false;
  const prices = entries.filter(([field]) => PRICE_FIELDS.has(field));
  const tiers = prices.length ? tierBlocks(scope) : NO_TIERS;

  for (const [field, label] of entries) {
    // 分档价格每一档都收（MODEL-44）：第一档先落在条目上，下面再与其它档并成 tiers。
    const where = PRICE_FIELDS.has(field) && tiers.blocks.length ? tiers.blocks[0]! : scope;
    const found = findFieldValue(where, label, field);
    if (found.value !== undefined) {
      labels.add(field);
      setField(entry, field, found.value);
      hasField = true;
      if (PRICE_FIELDS.has(field)) hasPrice = true;
      continue;
    }
    if (!found.labelFound) {
      // 单价标签缺失由下面“没有单价”一条概括；上下文/最大输出缺标签只记一条不显示的行。
      if (!PRICE_FIELDS.has(field)) {
        skipped.push({
          text: model,
          reason: `页面 ${page.url} 没有找到「${label}」`,
          kind: 'missing-label',
        });
      }
      continue;
    }
    labels.add(field);
    if (!found.reason || PRICE_FIELDS.has(field)) continue;
    skipped.push({ text: model, reason: `页面 ${page.url} ${found.reason}` });
  }

  if (tiers.blocks.length) {
    // 型号页上一个单价都没有：只记一条；模型不必产出（合并时不会再重复记一次）。
    if (prices.length && !hasPrice) {
      skipped.push({ text: model, reason: `页面 ${page.url} 没有单价` });
      return undefined;
    }
    if (entry.input === undefined || entry.output === undefined) {
      skipped.push({ text: model, reason: `页面 ${page.url} 的第一档价格取不出输入或输出单价` });
      return undefined;
    }
    const items = [{ ...tiers.bounds[0]!, entry }];
    for (const [index, block] of tiers.blocks.entries()) {
      if (index === 0) continue;
      const rate: PartialEntry = { model };
      for (const [field, label] of prices) {
        const found = findFieldValue(block, label, field);
        if (found.value !== undefined) {
          labels.add(field);
          setField(rate, field, found.value);
        } else if (found.labelFound) {
          labels.add(field);
        }
      }
      if (rate.input === undefined || rate.output === undefined) {
        skipped.push({ text: model, reason: `页面 ${page.url} 的第 ${index + 1} 档价格取不出输入或输出单价` });
        continue;
      }
      items.push({ ...tiers.bounds[index]!, entry: rate });
    }
    // 先并成档位（第一档用的就是 entry 本身），再删掉无分档单价（两者二选一）。
    const priceTiers = promptTiersOf(model, items);
    for (const [field] of prices) delete entry[field === 'cacheWrite' ? 'cacheWrite5m' : field];
    entry.tiers = priceTiers;
    return entry;
  }

  // 型号页上一个单价都没有：只记一条；模型不必产出（合并时不会再重复记一次）。
  if (prices.length && !hasPrice) {
    skipped.push({ text: model, reason: `页面 ${page.url} 没有单价` });
    return undefined;
  }
  return hasField ? entry : undefined;
}

function fieldEntries(rule: PagesRule): Array<[ModelTableField, string]> {
  return Object.entries(rule.fields).filter((entry): entry is [ModelTableField, string] => !!entry[1]);
}

function setField(entry: PartialEntry, field: ModelTableField, value: number): void {
  if (field === 'cacheWrite') entry.cacheWrite5m = value;
  else entry[field] = value;
}

interface TierBlocks {
  blocks: string[];
  /** 每一档标题写明的提示 token 区间（缺省 = 没有下限 / 没有上限）。 */
  bounds: Array<{ from: number; to?: number }>;
}

const TIER_HEADING = /(?:([\d.,]+\s*[kKmM]?)\s*<\s*)?Input\s*(<=|<|≤|>=|>|≥)\s*([\d.,]+\s*[kKmM]?)/gi;

/** 价格分档：`Input<=256k`、`256k<Input<=1m`、`Input>1m` 这样的标题切出每一档的表格。 */
function tierBlocks(scope: string): TierBlocks {
  const all = [...scope.matchAll(new RegExp(TIER_HEADING.source, 'gi'))];
  const first = all[0];
  if (!first) return NO_TIERS;
  const start = first.index ?? 0;
  const close = /<\/Tab>|<Tab\s+title=/i.exec(scope.slice(start + first[0].length));
  const end = close ? start + first[0].length + close.index : scope.length;
  const markers = all.filter((marker) => (marker.index ?? 0) < end);
  const bounds = markers.map((marker) => {
    const operator = marker[2]!;
    const upper = operator === '<=' || operator === '<' || operator === '≤';
    const bound = tokenCountOf(marker[3] ?? '').value;
    const lower = marker[1] !== undefined ? tokenCountOf(marker[1]).value : undefined;
    const from = lower ?? (upper ? 0 : bound);
    if (from === undefined || (upper && bound === undefined)) {
      throw new Error(`价格分档标题「${marker[0]}」取不出 token 数`);
    }
    return { from, ...(upper ? { to: bound } : {}) };
  });
  return {
    blocks: markers.map((marker, index) => scope.slice((marker.index ?? 0) + marker[0].length, markers[index + 1]?.index ?? end)),
    bounds,
  };
}
