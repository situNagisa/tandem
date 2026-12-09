// 单元格原文的纯文本化：去掉标签与脚注编号，保留型号与数字。
export function plainText(html: string): string {
  return html
    // sup 是脚注编号（如 deepseek-flash<sup>(1)</sup>），不能混进型号名。
    .replace(/<sup\b[\s\S]*?<\/sup>/gi, ' ')
    // 划线价是官方作废的价（del / s / strike），内容不取。
    .replace(/<(del|s|strike)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    // `>` / `<` 也是附注与档位的分隔符（如「> 512k input tokens」）；先于 &amp; 解码，避免 &amp;gt; 被解成 `>`。
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}
