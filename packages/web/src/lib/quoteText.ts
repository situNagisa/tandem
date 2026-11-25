/**
 * 会话正文划词「引用到输入框」的插入格式（反馈1125#01）。
 * 只生成 Markdown 文本与光标位置，不碰 DOM，便于单测。
 */

/** 每行加 `> ` 前缀；空行保留为 `>`，段落分隔不变。 */
export function quoteMarkdown(selected: string): string {
  const text = selected
    .replace(/\r\n?/g, '\n')
    .replace(/^\n+/, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n+$/, '')
  if (!text) return ''
  return text
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n')
}

/**
 * 在文档 `from..to` 处插入引用块：已有内容之间各留一个空行，
 * 引用块后留一个空行，光标落在该空行上（`caret` 是相对插入文本的位置）。
 */
export function buildQuoteInsertion(
  doc: string,
  from: number,
  to: number,
  selected: string,
): { insert: string; caret: number; to: number } {
  const quote = quoteMarkdown(selected)
  if (!quote) return { insert: '', caret: 0, to }

  const before = doc.slice(0, from)
  let lead = ''
  if (before) {
    if (before.endsWith('\n\n')) lead = ''
    else if (before.endsWith('\n')) lead = '\n'
    else lead = '\n\n'
  }

  // 光标后面只有空白时一并替换，避免每次引用都在末尾叠一个空行。
  const afterBlank = doc.slice(to).trim() === ''
  const insert = `${lead}${quote}\n\n`
  return { insert, caret: lead.length + quote.length + 1, to: afterBlank ? doc.length : to }
}
