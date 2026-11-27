// 待送达的插队消息：它们不参与模型请求，本步结束后才送达。
import type { Message } from '@tandem/protocol';
import type { SessionRecord } from '../../types.js';

export function isPendingSteer(message: Message): boolean {
  return message.delivery === 'pending-steer';
}

export function pendingSteerIndex(rec: SessionRecord): number {
  return rec.messages.findIndex(isPendingSteer);
}

export function hasPendingSteer(rec: SessionRecord): boolean {
  return rec.messages.some(isPendingSteer);
}

/** 合并请求用的历史：待送达的插队消息不进请求（送达后才带上）。 */
export function requestHistory(messages: Message[]): Message[] {
  return messages.filter((message) => !isPendingSteer(message));
}
