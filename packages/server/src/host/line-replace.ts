// 替换当前线的消息：换消息并落盘、更新会话时间、按新当前线重估上下文占用、广播快照与会话摘要。
import type { Message } from '@tandem/protocol';
import type { SessionRecord } from '../types.js';
import type { Host } from '../host.js';

export function replaceLine(host: Host, rec: SessionRecord, messages: Message[]): void {
  rec.updatedAt = Date.now();
  host.store.replaceMessages(rec.id, messages);
  // 会话上的占用按新当前线重新估算，替换之前的数不再参与自动压缩判断；上下文长度未知的会话没有占用数据。
  host.setContext(rec, host.estimateContext(rec), false);
  host.observeBudgets(rec);
  host.broadcastSnapshot(rec);
  host.broadcastSummary(rec);
}
