// 刷新：按厂商配置抓取定价页、读文本、按规则解析出新价格，与现有表合并后给出差异预览（不写入）。
import type { ModelPricePreview } from '@tandem/protocol';
import { diffVendor, mergeVendorModels } from './merge.js';
import { parseHtmlTable } from './parse/html-table.js';
import { parseJson } from './parse/json.js';
import { parseMarkdownTable } from './parse/markdown-table.js';
import { parseScriptTable } from './parse/script-table.js';
import { currentTable } from './store.js';

const USER_AGENT = 'tandem-price-refresh/1.0 (+https://localhost)';

/** llms-full.txt 这类整站合并在读到停止标记前最多读这么多。 */
const MAX_SCAN_BYTES = 16_000_000;

/** 按厂商配置抓取定价页并解析出新价格（不写入）。失败时抛出可读原因。 */
export async function refreshVendorPrices(id: string): Promise<ModelPricePreview> {
  const vendor = currentTable().vendors.find((item) => item.id === id);
  if (!vendor) throw new Error('厂商不存在');
  const rule = vendor.rule ?? { type: 'json' as const, path: 'models' };
  const fetchUrl = rule.url || vendor.source;
  let text: string;
  try {
    const res = await fetch(fetchUrl, {
      headers: { 'user-agent': USER_AGENT, accept: 'application/json,text/html,text/plain,*/*' },
      // llms-full.txt 是整站合并的大文件，读到停止标记为止，给足时间。
      signal: AbortSignal.timeout(rule.until ? 30_000 : 15_000),
    });
    if (!res.ok) throw new Error(`请求失败：HTTP ${res.status}`);
    text = await readFetched(res, rule.until);
  } catch (err) {
    const message = (err as Error).message || '网络错误';
    if (/abort|timeout/i.test(message)) throw new Error('请求失败：超时');
    throw new Error(message.startsWith('请求失败') ? message : `请求失败：${message}`);
  }
  if (rule.until && !text.includes(rule.until)) {
    throw new Error(`没有读到预期内容（${rule.until}）；页面可能改版、被拦截或返回了网页`);
  }
  if (rule.type === 'markdown-table' && /^\s*<(!doctype\b|html\b)/i.test(text)) {
    throw new Error('抓取地址返回的是网页（客户端渲染），没有可直接解析的文本表格');
  }
  const models =
    rule.type === 'json'
      ? parseJson(text, rule.path)
      : rule.type === 'markdown-table'
        ? parseMarkdownTable(text, rule)
        : rule.type === 'script-table'
          ? parseScriptTable(text, rule)
          : parseHtmlTable(text, rule);
  if (!models.length) throw new Error('解析结果为空，请检查解析规则');
  // 预览按合并后的结果给差异：解析规则没覆盖的字段沿用旧值，确认后写入的就是这份结果。
  const merged = mergeVendorModels(vendor, models);
  return { vendorId: vendor.id, source: vendor.source, fetchedAt: Date.now(), changes: diffVendor(vendor, merged), models: merged };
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
