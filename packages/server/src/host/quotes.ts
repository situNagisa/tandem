// 引用回复：把用户消息里的引用条目拼成模型看到的文本。
import type { ContentBlock, ConversationQuote, Message } from '@tandem/protocol';

function quoteBlock(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n');
}

/** 每段原文与它对应的回复成对，最后才是正文。 */
export function composeQuotedUserText(quotes: ConversationQuote[], body: string): string {
  const parts: string[] = [];
  for (const quote of quotes) {
    const text = quote.text.trim();
    if (!text) continue;
    const reply = quote.reply?.trim();
    parts.push(reply ? `${quoteBlock(text)}\n\n${reply}` : quoteBlock(text));
  }
  const trimmed = body.trim();
  if (trimmed) parts.push(trimmed);
  return parts.join('\n\n');
}

/**
 * 发往模型的请求消息：带引用条目的用户消息换成「原文 + 回复 + 正文」的单个文本块，
 * 图片等其余内容保持原样。会话里存储的 Message 不变，界面仍按条目渲染。
 */
export function applyQuoteText(messages: Message[]): Message[] {
  return messages.map((message) => {
    if (message.role !== 'user' || !message.quotes?.length) return message;
    const body = message.content
      .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
      .map((block) => block.text)
      .join('\n\n');
    const composed = composeQuotedUserText(message.quotes, body);
    const rest = message.content.filter(
      (block): block is Exclude<ContentBlock, { type: 'text' }> => block.type !== 'text',
    );
    return {
      ...message,
      content: composed ? [{ type: 'text', text: composed }, ...rest] : rest,
    };
  });
}
