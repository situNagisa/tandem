// 页面脚本内嵌表格的解析规则：Mintlify DocTable 把行写在 JS 的 `rows:[[…]]` 里，
// 取每行里的型号与单价字面量。
import type { ModelPriceEntry, ModelPriceRule } from '@tandem/protocol';
import { normalizeEntry } from '../normalize.js';
import { ratesFromCells } from './cells.js';

type ScriptTableRule = Extract<ModelPriceRule, { type: 'script-table' }>;

/** 页面脚本里以 `rows:[[…]]` 内嵌的表格（Mintlify DocTable）：取每行里的型号与单价字面量。 */
export function parseScriptTable(text: string, rule: ScriptTableRule): ModelPriceEntry[] {
  const rows = new Map<string, ModelPriceEntry>();
  for (const payload of embeddedRows(text)) {
    for (const element of splitTopLevel(payload, ',')) {
      if (!element.trim().startsWith('[')) continue;
      const cells: string[] = [];
      for (const match of element.matchAll(/`([^`]*)`|'([^']*)'|"([^"]*)"/g)) {
        const value = (match[1] ?? match[2] ?? match[3] ?? '').trim();
        if (!value || value.startsWith('/')) continue;
        if (isScriptModelToken(value) || isPriceText(value)) cells.push(value);
      }
      if (cells.length < 2 || !isScriptModelToken(cells[0]!)) continue;
      const entry = normalizeEntry({ model: cells[0]!, ...ratesFromCells(cells, rule.columns) });
      if (entry) rows.set(entry.model, entry);
    }
  }
  if (!rows.size) throw new Error('没有解析到价格行，请检查解析规则');
  return [...rows.values()];
}

/** 找出页面脚本里所有 `rows:[…]` 数组的内容。 */
function embeddedRows(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(/rows:\s*\[/g)) {
    const open = (match.index ?? 0) + match[0].length - 1;
    const close = matchingBracket(text, open);
    if (close > open) out.push(text.slice(open + 1, close));
  }
  return out;
}

function matchingBracket(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === '`' || ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < text.length && text[i] !== quote) {
        if (text[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (!depth) return i;
    }
  }
  return -1;
}

function splitTopLevel(text: string, separator: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '`' || ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < text.length && text[i] !== quote) {
        if (text[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if (ch === '[' || ch === '(' || ch === '{') depth++;
    else if (ch === ']' || ch === ')' || ch === '}') depth--;
    else if (ch === separator && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out;
}

function isScriptModelToken(value: string): boolean {
  return /^[A-Za-z][\w.-]*$/.test(value) && !isPriceText(value);
}

function isPriceText(value: string): boolean {
  return /^[\$\u00a5]\s*[\d.,]+/.test(value);
}
