// 发请求前的工具配对兜底：历史里没有结果的 tool_use（被中断、被输出截断、执行失败遗留）
// 不补配对结果，上游会拒绝整条请求。只影响这一次发给上游的内容，不改写保存的历史。
import type { ContentBlock, Message } from '@tandem/protocol';

/** 补进去的结果文本：让模型知道这次调用没有完成，而不是空结果。 */
const MISSING_RESULT = '调用未完成，没有结果';

function missingResults(ids: string[]): ContentBlock[] {
  return ids.map((id) => ({ type: 'tool_result', toolUseId: id, content: MISSING_RESULT, isError: true }));
}

/**
 * 保证每个 tool_use 在紧随其后的 user 消息里有配对的 tool_result。
 * 已有的结果保持在前，缺的补在最前面（Anthropic 要求 tool_result 位于 user 内容开头）。
 */
export function ensureToolPairing(messages: Message[]): Message[] {
  const out = [...messages];
  for (let index = 0; index < out.length; index++) {
    const message = out[index]!;
    if (message.role !== 'assistant') continue;
    const ids = message.content.filter((block) => block.type === 'tool_use').map((block) => block.id);
    if (ids.length === 0) continue;
    const idSet = new Set(ids);
    const next = out[index + 1];
    if (!next || next.role !== 'user') {
      out.splice(index + 1, 0, {
        id: `${message.id}-tool-result`,
        role: 'user',
        content: missingResults(ids),
        createdAt: message.createdAt,
      });
      index += 1;
      continue;
    }
    const paired = next.content.filter(
      (block) => block.type === 'tool_result' && idSet.has(block.toolUseId),
    );
    const covered = new Set(paired.map((block) => (block.type === 'tool_result' ? block.toolUseId : '')));
    const missing = ids.filter((id) => !covered.has(id));
    if (missing.length === 0) continue;
    const rest = next.content.filter((block) => !(block.type === 'tool_result' && idSet.has(block.toolUseId)));
    out[index + 1] = { ...next, content: [...paired, ...missingResults(missing), ...rest] };
  }
  return out;
}
