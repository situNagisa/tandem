// 刷新：逐条规则抓取定价页、读文本、解析，按模型名合并后给出差异预览（不写入）。
import type { ModelPricePreview, ModelPriceRule, ModelPriceVendor } from '@tandem/protocol';
import { combineRules, diffVendor, mergeVendorModels, type CombinedRows } from './merge.js';
import { parseHtmlTable } from './parse/html-table.js';
import { parseJson } from './parse/json.js';
import { parseMarkdownTable } from './parse/markdown-table.js';
import { parseScriptTable } from './parse/script-table.js';
import { currentTable } from './store.js';

const USER_AGENT = 'tandem-price-refresh/1.0 (+https://localhost)';

/** llms-full.txt 这类整站合并在读到停止标记前最多读这么多。 */
const MAX_SCAN_BYTES = 16_000_000;

/** 按厂商配置逐条抓取、解析并合并；任何一条失败都抛出「第 N 条规则：原因」。 */
export async function fetchVendorModels(vendor: ModelPriceVendor): Promise<CombinedRows> {
  if (!vendor.rules.length) throw new Error('这个厂商没有配置解析规则');
  const outcomes: import('./merge.js').RuleOutcome[] = [];
  for (let index = 0; index < vendor.rules.length; index++) {
    const rule = vendor.rules[index]!;
    try {
      const text = await fetchRuleText(rule);
      const parsed = parseRuleText(text, rule);
      outcomes.push({ rule: index + 1, rows: parsed.rows, skipped: parsed.skipped });
    } catch (err) {
      const message = messageOf(err, '解析失败');
      throw new Error(`第 ${index + 1} 条规则：${message.replace(/^第 \d+ 条规则：/, '')}`);
    }
  }
  const combined = combineRules(outcomes);
  if (!combined.models.length) throw new Error('解析结果为空，请检查解析规则');
  return combined;
}

/** 按厂商配置抓取定价页并解析出新价格（不写入）。失败时抛出可读原因。 */
export async function refreshVendorPrices(id: string): Promise<ModelPricePreview> {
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

/** 抓取一条规则的页面并读到停止标记；失败时给出可读原因。 */
async function fetchRuleText(rule: ModelPriceRule): Promise<string> {
  let text: string;
  try {
    const res = await fetch(rule.url, {
      headers: { 'user-agent': USER_AGENT, accept: 'application/json,text/html,text/plain,*/*' },
      // llms-full.txt 是整站合并的大文件，读到停止标记为止，给足时间。
      signal: AbortSignal.timeout(rule.until ? 30_000 : 15_000),
    });
    if (!res.ok) throw new Error(`请求失败：HTTP ${res.status}`);
    text = await readFetched(res, rule.until);
  } catch (err) {
    const message = messageOf(err, '网络错误');
    if (/abort|timeout/i.test(message)) throw new Error('请求失败：超时');
    throw new Error(message.startsWith('请求失败') ? message : `请求失败：${message}`);
  }
  if (rule.until && !text.includes(rule.until)) {
    throw new Error(`没有读到预期内容（${rule.until}）；页面可能改版、被拦截或返回了网页`);
  }
  if (rule.type === 'markdown-table' && /^\s*<(!doctype\b|html\b)/i.test(text)) {
    throw new Error('抓取地址返回的是网页（客户端渲染），没有可直接解析的文本表格');
  }
  return text;
}

function parseRuleText(text: string, rule: ModelPriceRule) {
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
