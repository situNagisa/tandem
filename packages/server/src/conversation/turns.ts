// 轮：一条线上从一条用户轮消息开始、到下一条用户轮消息之前的一段。
// 判定口径用协议包的 isUserTurnMessage：纯工具结果、摘要、系统注入、待送达或并入当前轮的插队消息都不开轮。
import type { Message, SessionTurnMark } from '@tandem/protocol';
import { isUserTurnMessage } from '@tandem/protocol';
import { turnStats, type TurnStatsOptions } from './stats.js';

/** 大纲预览最多字数。 */
export const TURN_PREVIEW_LENGTH = 80;

export interface Turn {
  /** 开这一轮的消息 id。 */
  id: string;
  /** 这一轮在所在线上的序号，从 1 起。 */
  no: number;
  /** 消息首行，最多 TURN_PREVIEW_LENGTH 字。 */
  preview: string;
  /** 这一轮在消息数组里的起始下标（含）。 */
  start: number;
  /** 这一轮在消息数组里的结束下标（含，下一条轮消息之前）。 */
  end: number;
}

function firstLineOfMessage(message: Message): string {
  const texts: string[] = [];
  let image = false;
  for (const block of message.content) {
    if (block.type === 'text') texts.push(block.text);
    else if (block.type === 'image') image = true;
  }
  const line =
    texts
      .join('\n')
      .split('\n')
      .map((item) => item.replace(/\s+/g, ' ').trim())
      .find(Boolean) ?? '';
  if (line) return line;
  const quoted = message.quotes?.find((quote) => quote.text.trim())?.text;
  if (quoted) return quoted;
  return image ? '图片' : '';
}

function previewOf(message: Message): string {
  const line = firstLineOfMessage(message).replace(/\s+/g, ' ').trim();
  if (line.length > TURN_PREVIEW_LENGTH) return `${line.slice(0, TURN_PREVIEW_LENGTH)}…`;
  return line;
}

/** 一条线上的全部轮，按顺序；每轮带起止下标（只在服务端内部用）。 */
export function turnsOf(messages: readonly Message[]): Turn[] {
  const turns: Turn[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i];
    if (!message || !isUserTurnMessage(message)) continue;
    const previous = turns[turns.length - 1];
    if (previous) previous.end = i - 1;
    turns.push({ id: message.id, no: turns.length + 1, preview: previewOf(message), start: i, end: messages.length - 1 });
  }
  return turns;
}

interface TurnRange {
  start: number;
  end: number;
}

/** 消息所在轮的起止下标；消息不在任何轮里（或不在线上）时 undefined。从消息处向两侧找，不用扫全线。 */
function turnRangeAt(messages: readonly Message[], messageId: string): TurnRange | undefined {
  let index = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]!.id === messageId) {
      index = i;
      break;
    }
  }
  if (index < 0) return undefined;
  let start = -1;
  for (let i = index; i >= 0; i -= 1) {
    if (isUserTurnMessage(messages[i]!)) {
      start = i;
      break;
    }
  }
  if (start < 0) return undefined;
  let end = messages.length - 1;
  for (let i = index + 1; i < messages.length; i += 1) {
    if (isUserTurnMessage(messages[i]!)) {
      end = i - 1;
      break;
    }
  }
  return { start, end };
}

function markOfRange(
  messages: readonly Message[],
  range: TurnRange,
  options?: TurnStatsOptions,
): SessionTurnMark {
  const turns = turnsOf(messages.slice(0, range.start + 1));
  const turn = turns[turns.length - 1];
  if (!turn) throw new Error(`轮不存在：${messages[range.start]?.id ?? range.start}`);
  const next = messages[range.end + 1];
  return {
    turn: turn.no,
    messageId: turn.id,
    preview: turn.preview,
    stats: turnStats(messages.slice(range.start, range.end + 1), {
      ...options,
      ...(next ? { turnEndAt: next.createdAt } : {}),
    }),
  };
}

/** 协议下发的轮次大纲（每轮带统计）。 */
export function turnMarks(messages: readonly Message[], options?: TurnStatsOptions): SessionTurnMark[] {
  return turnsOf(messages).map((turn) =>
    markOfRange(messages, { start: turn.start, end: turn.end }, options),
  );
}

/** 消息所在的那一轮；消息不在任何轮里时 undefined。 */
export function turnOf(messages: readonly Message[], messageId: string): Turn | undefined {
  const range = turnRangeAt(messages, messageId);
  if (!range) return undefined;
  const mark = markOfRange(messages, range);
  return { id: mark.messageId, no: mark.turn, preview: mark.preview, start: range.start, end: range.end };
}

/** 消息所在轮的最新标记（统计随之更新）；消息不属于任何轮时 undefined。 */
export function turnMarkOf(
  messages: readonly Message[],
  messageId: string,
  options?: TurnStatsOptions,
): SessionTurnMark | undefined {
  const range = turnRangeAt(messages, messageId);
  if (!range) return undefined;
  return markOfRange(messages, range, options);
}

/** 这条消息开一轮时的标记；它不是轮开头时 undefined。 */
export function turnMarkStartingAt(
  messages: readonly Message[],
  messageId: string,
  options?: TurnStatsOptions,
): SessionTurnMark | undefined {
  const range = turnRangeAt(messages, messageId);
  if (!range || messages[range.start]?.id !== messageId) return undefined;
  return markOfRange(messages, range, options);
}

/** 保留最近 keepTurns 轮原文时的起始下标；不足 keepTurns 轮时返回 0。 */
export function keepFromIndex(messages: readonly Message[], keepTurns: number): number {
  if (keepTurns <= 0) return 0;
  const turns = turnsOf(messages);
  const index = turns.length - keepTurns;
  if (index <= 0) return 0;
  return turns[index]!.start;
}

