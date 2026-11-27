// 单元格原文的纯文本化：去掉标签与脚注编号，保留型号与数字。
export function plainText(html: string): string {
  return html
    // sup 是脚注编号（如 deepseek-flash<sup>(1)</sup>），不能混进型号名。
    .replace(/<sup\b[\s\S]*?<\/sup>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}
