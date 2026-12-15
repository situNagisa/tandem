// 刷新：逐条规则抓取定价页、读文本、解析，按模型名合并后给出差异预览（不写入）。官方规则任何一条
// 失败都整次失败。LiteLLM 汇总数据由刷新路由在调用这里之前先拉（routes/model-prices.ts）。
import type { ModelPricePreview, ModelPriceRule, ModelPriceVendor } from '@tandem/protocol';
import { describeRoute, routeForUrl } from '../net/proxy.js';
import { combineRules, diffVendor, mergeVendorModels, type CombinedRows, type RuleOutcome } from './merge.js';
import { parseEffortsRule } from './parse/efforts.js';
import { parseHtmlTable } from './parse/html-table.js';
import { parseJson } from './parse/json.js';
import { parseMarkdownTable } from './parse/markdown-table.js';
import { indexPages, parsePagesRule, parsePagesSections, type PageText } from './parse/pages.js';
import { parseScriptTable } from './parse/script-table.js';
import { parseTextRule } from './parse/text.js';
import { currentTable } from './store.js';
import { keepOwnModels } from './vendor-models.js';

const USER_AGENT = 'tandem-price-refresh/1.0 (+https://localhost)';
const PLAIN_ACCEPT = 'application/json,text/html,text/plain,*/*';
/** 型号页优先要 Markdown：Mintlify 等文档站按 Accept 返回 Markdown，静态站忽略它仍返回网页。 */
const MARKDOWN_ACCEPT = 'text/markdown,text/plain,*/*';

/** llms-full.txt 这类整站合并在读到停止标记前最多读这么多。 */
const MAX_SCAN_BYTES = 16_000_000;
/** 逐个型号页时同时抓取的页数。 */
const PAGE_CONCURRENCY = 4;

/** 按厂商配置逐条抓取、解析并合并；任何一条失败都抛出「第 N 条规则：原因」。 */
export async function fetchVendorModels(vendor: ModelPriceVendor): Promise<CombinedRows> {
  if (!vendor.rules.length) throw new Error('这个厂商没有配置解析规则');
  const outcomes: RuleOutcome[] = [];
  // 句子规则与思考档位规则要套用到其它规则产出的型号：先收齐正文，等其它规则解析完再解析。
  const deferred: Array<{
    index: number;
    rule: Extract<ModelPriceRule, { type: 'text' } | { type: 'efforts' }>;
    text: string;
  }> = [];
  // 同一个索引页 / 型号页在同一次刷新里只抓一次：多条规则共用同一份正文（如 Qwen 的上下文与单价各一条）。
  const cache = new Map<string, Promise<string>>();
  for (let index = 0; index < vendor.rules.length; index++) {
    const rule = vendor.rules[index]!;
    try {
      if (rule.type === 'text' || rule.type === 'efforts') {
        deferred.push({ index, rule, text: await cachedRuleText(cache, rule) });
        continue;
      }
      if (rule.type === 'pages') {
        const indexText = await fetchIndexText(rule, cache);
        const parsed = rule.sections
          ? parsePagesSections(rule, rule.url, indexText)
          : parsePagesRule(rule, await fetchPages(rule, indexText, cache));
        outcomes.push({ rule: index + 1, ...ownModels(vendor, parsed) });
        continue;
      }
      const text = await cachedRuleText(cache, rule);
      const parsed = parseRuleText(text, rule);
      outcomes.push({ rule: index + 1, ...ownModels(vendor, parsed) });
    } catch (err) {
      throw new Error(`第 ${index + 1} 条规则：${messageOf(err, '解析失败').replace(/^第 \d+ 条规则：/, '')}`);
    }
  }
  // 句子规则与思考档位规则只套用到这次刷新里其它规则产出的型号；先收齐其它规则的结果再解析。
  const produced = new Set(outcomes.flatMap((outcome) => outcome.rows.map((row) => row.model)));
  for (const { index, rule, text } of deferred) {
    try {
      const parsed =
        rule.type === 'text' ? parseTextRule(text, rule, produced) : parseEffortsRule(text, rule, produced);
      outcomes.push({ rule: index + 1, ...ownModels(vendor, parsed) });
    } catch (err) {
      throw new Error(`第 ${index + 1} 条规则：${messageOf(err, '解析失败')}`);
    }
  }
  const combined = combineRules(outcomes.sort((left, right) => left.rule - right.rule));
  if (!combined.models.length) throw new Error('解析结果为空，请检查解析规则');
  return combined;
}

/** 刷新一个厂商：先拉 LiteLLM 汇总数据，再按厂商配置抓取定价页并解析出新价格（不写入）。 */
export async function refreshVendorPrices(id: string): Promise<Omit<ModelPricePreview, 'litellm' | 'previewId' | 'conflicts'>> {
  const vendor = currentTable().vendors.find((item) => item.id === id);
  if (!vendor) throw new Error('厂商不存在');
  const combined = await fetchVendorModels(vendor);
  // 预览按合并后的结果给差异：解析规则没覆盖的字段沿用旧值，确认后写入的就是这份结果。
  const merged = mergeVendorModels(vendor, combined.models);
  return {
    vendorId: vendor.id,
    source: vendor.source,
    fetchedAt: Date.now(),
    changes: diffVendor(vendor, merged),
    models: merged,
    skipped: combined.skipped,
  };
}

/** 厂商只收自己的模型（MODEL-43）：不是这个厂商的型号进 skipped，不参与后面的句子规则与合并。 */
function ownModels(
  vendor: ModelPriceVendor,
  parsed: { rows: Array<{ model: string }>; skipped: Array<{ text: string; reason: string }> },
): { rows: RuleOutcome['rows']; skipped: RuleOutcome['skipped'] } {
  const own = keepOwnModels(vendor, parsed.rows);
  return { rows: own.rows as RuleOutcome['rows'], skipped: [...parsed.skipped, ...own.skipped] };
}

/** 同一次刷新里同一条规则的页面只抓一次。 */
function cachedRuleText(cache: Map<string, Promise<string>>, rule: ModelPriceRule): Promise<string> {
  const key = `${rule.type === 'pages' ? 'md' : 'plain'}|${rule.until ?? ''}|${rule.url}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = fetchRuleText(rule);
    cache.set(key, pending);
  }
  return pending;
}

/** 逐个型号页：先抓索引页，再并发抓每个型号页。 */
async function fetchIndexText(
  rule: Extract<ModelPriceRule, { type: 'pages' }>,
  cache: Map<string, Promise<string>>,
): Promise<string> {
  try {
    const text = await cachedRuleText(cache, rule);
    assertPageText(text);
    return text;
  } catch (err) {
    throw new Error(`索引页 ${rule.url} 抓取失败：${messageOf(err, '网络错误')}`);
  }
}

async function fetchPages(
  rule: Extract<ModelPriceRule, { type: 'pages' }>,
  indexText: string,
  cache: Map<string, Promise<string>>,
): Promise<PageText[]> {
  const links = indexPages(rule, indexText);
  return mapLimit(links, PAGE_CONCURRENCY, async (link) => ({
    url: link.url,
    model: link.model,
    text: await fetchPageText(link.url, cache),
  }));
}

/** 型号页抓取：HTTP 非 2xx、超时或人机校验都重试一次，仍失败时错误里带页面地址。 */
async function fetchPageText(url: string, cache: Map<string, Promise<string>>): Promise<string> {
  const key = `page|${url}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = fetchPageWithRetry(url);
    cache.set(key, pending);
  }
  return pending;
}

async function fetchPageWithRetry(url: string): Promise<string> {
  let first: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const text = await fetchText(url, MARKDOWN_ACCEPT, 15_000);
      assertPageText(text);
      return text;
    } catch (err) {
      first = err;
      if (attempt === 0) await delay(1_000);
    }
  }
  throw new Error(`页面 ${url} 抓取失败：${messageOf(first, '网络错误')}`);
}

/** 阿里云文档的抗机器人页面是脚本跳转；它不是型号页正文，按抓取失败重试。 */
function assertPageText(text: string): void {
  if (/_____tmd_____|x5secdata/.test(text)) throw new Error('页面返回了人机校验脚本');
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 抓取一条规则的页面并读到停止标记；失败时给出可读原因。 */
async function fetchRuleText(rule: ModelPriceRule): Promise<string> {
  const text = await fetchText(rule.url, rule.type === 'pages' ? MARKDOWN_ACCEPT : PLAIN_ACCEPT, rule.until ? 30_000 : 15_000, rule.until);
  if (rule.until && !text.includes(rule.until)) {
    throw new Error(`没有读到预期内容（${rule.until}）；页面可能改版、被拦截或返回了网页`);
  }
  if (rule.type === 'markdown-table' && /^\s*<(!doctype\b|html\b)/i.test(text)) {
    throw new Error('抓取地址返回的是网页（客户端渲染），没有可直接解析的文本表格');
  }
  return text;
}

async function fetchText(url: string, accept: string, timeout: number, until?: string): Promise<string> {
  let res: Awaited<ReturnType<typeof fetch>>;
  try {
    res = await fetch(url, {
      headers: { 'user-agent': USER_AGENT, accept },
      signal: AbortSignal.timeout(timeout),
    });
  } catch (err) {
    const route = describeRoute(routeForUrl(url));
    const message = messageOf(err, '网络错误');
    if (/abort|timeout/i.test(message)) throw new Error(`请求失败（${route}）：超时`);
    throw new Error(`请求失败（${route}）：${message}`);
  }
  if (!res.ok) throw new Error(`请求失败（${describeRoute(routeForUrl(url))}）：HTTP ${res.status}`);
  return readFetched(res, until);
}

function parseRuleText(text: string, rule: Exclude<ModelPriceRule, { type: 'pages' } | { type: 'text' } | { type: 'efforts' }>) {
  if (rule.type === 'json') return parseJson(text, rule.path);
  if (rule.type === 'markdown-table') return parseMarkdownTable(text, rule);
  if (rule.type === 'script-table') return parseScriptTable(text, rule);
  return parseHtmlTable(text, rule);
}

/** 异常的文字；没有文字时用给定的说明。 */
function messageOf(err: unknown, fallback: string): string {
  const text = err instanceof Error ? err.message : String(err);
  return text ? text : fallback;
}

/** 读到 `until` 就停止并取消读取；没有 `until` 时读完整响应。 */
async function readFetched(res: Awaited<ReturnType<typeof fetch>>, until?: string): Promise<string> {
  if (!until || !res.body) return res.text();
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (!text.includes(until)) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (text.length >= MAX_SCAN_BYTES) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return text + decoder.decode();
}

/** 并发不超过 limit 地逐个处理；任何一项失败都会让整体失败。 */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}
