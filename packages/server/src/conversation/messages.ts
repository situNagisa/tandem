// 一条线上的轮：哪条消息开一轮，以及由此得出的轮数。轮次大纲、快照、会话图、
// 上下文统计与压缩保留几轮的边界都经这里判定。
import { isSteerDelivery, isSystemInjectionText } from '@tandem/protocol';

/** 轮次统计的消息形状（Message 满足）。 */
export interface TurnMessageLike {
  role: 'user' | 'assistant';
  summary?: boolean;
  /** 分页缺口占位不参与轮次。 */
  gap?: unknown;
  /** 只有引用条目、没有正文的消息同样算一次用户发言。 */
  quotes?: { text: string }[];
  content: Array<{ type: string; text?: string }>;
  /** 插队消息的送达状态（待送达 / 已送达）。 */
  delivery?: 'pending-steer' | 'steered';
  /** 插队消息并入正在进行的那一轮。 */
  inTurn?: true;
}

/**
 * 是否是真实用户轮次的开始：纯 tool_result 的 user 消息、压缩摘要、分页缺口、
 * 外部会话注入的系统提示、待送达或并入当前轮的插队消息都不算一轮。
 */
export function isUserTurnMessage(message: TurnMessageLike): boolean {
  if (message.role !== 'user' || message.summary || message.gap) return false;
  if (isSteerDelivery(message)) return false;
  if (message.quotes?.some((quote) => quote.text.trim())) return true;
  return message.content.some(
    (block) =>
      block.type === 'image' ||
      (block.type === 'text' && !!block.text?.trim() && !isSystemInjectionText(block.text)),
  );
}

/** 真实用户轮次数。 */
export function countTurns(messages: readonly TurnMessageLike[]): number {
  let turns = 0;
  for (const message of messages) if (isUserTurnMessage(message)) turns += 1;
  return turns;
}

/** 只保留真实用户轮次的消息。 */
export function userTurnMessages<T extends TurnMessageLike>(messages: readonly T[]): T[] {
  return messages.filter(isUserTurnMessage);
}
