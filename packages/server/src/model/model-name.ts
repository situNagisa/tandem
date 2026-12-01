// 模型名归一：去掉供应商前缀、小写；同一型号的写法（日期后缀、-latest）只在这些变体之间匹配。
import { cleanCellText } from './parse/cells.js';

/** 去掉供应商前缀后的小写模型名，兼容 openrouter 的 "vendor/model" 写法。 */
export function normalizeModel(model: string): string {
  const lower = model.trim().toLowerCase();
  const slash = lower.lastIndexOf('/');
  return slash >= 0 ? lower.slice(slash + 1) : lower;
}

/** 同一型号的允许写法：原名、去掉日期后缀（-YYYYMMDD / @YYYYMMDD）、去掉 -latest。 */
export function modelNameVariants(model: string): string[] {
  const name = normalizeModel(model);
  if (!name) return [];
  const out = [name];
  const noDate = name.replace(/[-@]\d{8}$/, '');
  if (noDate !== name) out.push(noDate);
  const noLatest = name.replace(/-latest$/, '');
  if (noLatest !== name) out.push(noLatest);
  return [...new Set(out)];
}

/** 合法模型名：小写字母、数字、点、连字符、下划线、冒号、斜杠。读、写、解析共用这一个判定。 */
const MODEL_NAME = /^[a-z0-9][a-z0-9._:\/-]*$/;

export function isValidModelName(name: string): boolean {
  return MODEL_NAME.test(name);
}

/** 模型名：去掉链接、脚注与括号说明，小写；空白换成连字符，点保留（型号 id 里的点有意义）。 */
export function modelNameFromText(text: string): string {
  const name = cleanCellText(text)
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '');
  return isValidModelName(name) ? name : '';
}

/** 展示名转型号：Markdown 表里写的是「Claude Sonnet 4.5」，空格与点都当作连字符。 */
export function displayModelName(text: string): string {
  const name = modelNameFromText(text);
  const dashed = name.replace(/\./g, '-');
  return isValidModelName(dashed) ? dashed : '';
}
