// token 估算：英文约 3.5 字符/token，中文按字计更接近；统一用字符数/3.5。
// 上下文面板、轮的统计与压缩都调用这一份。
import type { Message } from '@tandem/protocol';

/** 粗略 token 估算。 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 3.5);
}

/** 一条消息当前的 token 估算（含每条消息的固定开销）。 */
export function estimateMessageTokens(message: Message): number {
  let total = 4;
  for (const block of message.content) {
    if (block.type === 'text') total += estimateTokens(block.text);
    else if (block.type === 'thinking') total += estimateTokens(block.text);
    else if (block.type === 'image') total += 1_200;
    else if (block.type === 'tool_use') total += estimateTokens(JSON.stringify(block.input ?? {}));
    else if (block.type === 'tool_result') total += estimateTokens(block.content);
  }
  return total;
}

/** 消息整体 token 估算（与 estimateBreakdown 的 messages/tool_results 口径一致）。 */
export function estimateMessagesTokens(messages: readonly Message[]): number {
  let total = 0;
  for (const message of messages) total += estimateMessageTokens(message);
  return total;
}
