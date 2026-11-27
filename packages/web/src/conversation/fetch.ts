// 取数：按方向接续、按目标取段、取线尾，以及只取计数。窗口之外不另开取数路径。
import type { MessagePage } from '@tandem/protocol'
import { api } from '../lib/api'
import type { HostConfig } from '../lib/types'
import { WINDOW_EXTEND_ROWS, WINDOW_INITIAL_ROWS } from './window'

export interface ConversationSource {
  key: string
  /** 窗口起点之前的一段。 */
  earlier(beforeId: string): Promise<MessagePage>
  /** 窗口终点之后的一段。 */
  later(afterId: string): Promise<MessagePage>
  /** 目标附近的一段（跳转到窗口之外时用）。 */
  around(messageId: string): Promise<MessagePage>
  /** 线尾一页（回到底部）。 */
  tail(): Promise<MessagePage>
}

export function sessionSource(host: HostConfig, sessionId: string): ConversationSource {
  return {
    key: `${host.id}:${sessionId}`,
    earlier: (beforeId) =>
      api.sessionMessages(host, sessionId, { before: beforeId, limit: WINDOW_EXTEND_ROWS }),
    later: (afterId) =>
      api.sessionMessages(host, sessionId, { after: afterId, limit: WINDOW_EXTEND_ROWS }),
    around: (messageId) =>
      api.sessionMessages(host, sessionId, { around: messageId, limit: WINDOW_INITIAL_ROWS }),
    tail: () => api.sessionMessages(host, sessionId, { limit: WINDOW_EXTEND_ROWS * 2 }),
  }
}

/** 一条原线（压缩之前的原貌）的取数：与当前线同一套翻页接口，带 line=。 */
export function lineSource(host: HostConfig, sessionId: string, lineId: string): ConversationSource {
  return {
    key: `${host.id}:${sessionId}#${lineId}`,
    earlier: (beforeId) =>
      api.sessionMessages(host, sessionId, { line: lineId, before: beforeId, limit: WINDOW_EXTEND_ROWS }),
    later: (afterId) =>
      api.sessionMessages(host, sessionId, { line: lineId, after: afterId, limit: WINDOW_EXTEND_ROWS }),
    around: (messageId) =>
      api.sessionMessages(host, sessionId, { line: lineId, around: messageId, limit: WINDOW_INITIAL_ROWS }),
    tail: () => api.sessionMessages(host, sessionId, { line: lineId, limit: WINDOW_EXTEND_ROWS * 2 }),
  }
}

/** 这条消息及其之后还有多少条（回退对话框的「将删除 N 条」）。 */
export async function countAfter(host: HostConfig, sessionId: string, messageId: string): Promise<number> {
  const page = await api.sessionMessages(host, sessionId, { countAfter: messageId })
  if (page.countAfter === undefined) {
    throw new Error(`GET /api/sessions/${sessionId}/messages?countAfter=${messageId} 没有返回 countAfter`)
  }
  return page.countAfter
}
