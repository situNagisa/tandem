// 轮：一条线上从一条用户轮消息开始、到下一条用户轮消息之前的一段。
// 判定口径用协议包的 isUserTurnMessage：纯工具结果、摘要、系统注入、待送达或并入当前轮的插队消息都不开轮。
import type { Message, SessionTurnMark } from '@tandem/protocol';
import { isUserTurnMessage } from '@tandem/protocol';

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

/** 协议下发的轮次大纲。 */
export function turnMarks(messages: readonly Message[]): SessionTurnMark[] {
  return turnsOf(messages).map((turn) => ({ turn: turn.no, messageId: turn.id, preview: turn.preview }));
}

/** 保留最近 keepTurns 轮原文时的起始下标；不足 keepTurns 轮时返回 0。 */
export function keepFromIndex(messages: readonly Message[], keepTurns: number): number {
  if (keepTurns <= 0) return 0;
  const turns = turnsOf(messages);
  const index = turns.length - keepTurns;
  if (index <= 0) return 0;
  return turns[index]!.start;
}

/** 消息所在的那一轮；消息在第一条轮消息之前（不属于任何轮）时返回 undefined。 */
export function turnOf(messages: readonly Message[], messageId: string): Turn | undefined {
  const index = messages.findIndex((message) => message.id === messageId);
  if (index < 0) throw new Error(`消息不存在：${messageId}`);
  const turns = turnsOf(messages);
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i];
    if (turn && turn.start <= index) return turn;
  }
  return undefined;
}
