// 原线：压缩之前那条线的完整消息，冻结、只读，一个文件一条线。
// 文件 <会话id>.line-<线id>.jsonl 的第一行是文件头，其后是冻结时的全部消息（与当前线同一套日志行格式）。
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { Message, SessionLine } from '@tandem/protocol';
import { buildLogPayload, parseLogLine, writeLogAtomicSync } from './log.js';
import { turnsOf } from './turns.js';

/** 原线文件头：线 id、冻结时间、接替它的那条线里摘要消息的 id、被压缩的那段到哪条消息为止。 */
export interface LineHeader {
  id: string;
  frozenAt: number;
  summaryId: string;
  upToMessageId: string;
}

export interface LineFile {
  header: LineHeader;
  /** 冻结时的全部消息，按原顺序。 */
  messages: Message[];
}

function sessionsDir(home: string): string {
  return path.join(home, 'sessions');
}

function safeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function lineFileOf(home: string, sessionId: string, lineId: string): string {
  return path.join(sessionsDir(home), `${safeId(sessionId)}.line-${safeId(lineId)}.jsonl`);
}

function parseHeader(line: string | undefined, file: string): LineHeader {
  if (!line) throw new Error(`原线文件缺少文件头：${file}`);
  let value: { line?: Partial<LineHeader> };
  try {
    value = JSON.parse(line) as { line?: Partial<LineHeader> };
  } catch (error) {
    throw new Error(`原线文件头不是合法 JSON（${file}）：${(error as Error).message}`);
  }
  const header = value.line;
  if (
    !header ||
    typeof header.id !== 'string' ||
    typeof header.frozenAt !== 'number' ||
    typeof header.summaryId !== 'string' ||
    typeof header.upToMessageId !== 'string'
  ) {
    throw new Error(`原线文件头不完整（需要 id、frozenAt、summaryId、upToMessageId）：${file}`);
  }
  return {
    id: header.id,
    frozenAt: header.frozenAt,
    summaryId: header.summaryId,
    upToMessageId: header.upToMessageId,
  };
}

function readLineFileAt(file: string): LineFile {
  const rows = readFileSync(file, 'utf8')
    .split('\n')
    .filter((row) => row.trim().length > 0);
  const header = parseHeader(rows.shift(), file);
  const messages: Message[] = [];
  const index = new Map<string, number>();
  for (const row of rows) {
    for (const message of parseLogLine(row)) {
      if (!message || typeof message !== 'object') continue;
      if (typeof message.id !== 'string') continue;
      const at = index.get(message.id);
      if (at === undefined) {
        index.set(message.id, messages.length);
        messages.push(message);
      } else {
        messages[at] = message;
      }
    }
  }
  return { header, messages };
}

/** 读一条原线；文件不存在时返回 undefined。 */
export function readLineFile(home: string, sessionId: string, lineId: string): LineFile | undefined {
  const file = lineFileOf(home, sessionId, lineId);
  if (!existsSync(file)) return undefined;
  return readLineFileAt(file);
}

export function sessionLineOf(line: LineFile): SessionLine {
  return {
    id: line.header.id,
    frozenAt: line.header.frozenAt,
    summaryId: line.header.summaryId,
    turnCount: turnsOf(line.messages).length,
    messageCount: line.messages.length,
  };
}

/**
 * 加载会话时得出原线登记（按冻结时间排序）。接替它的摘要不在下一条线里的原线文件
 * 是断电或撤销留下的半成品，删除后不作为原线。
 */
export function loadLines(home: string, sessionId: string, currentMessages: readonly Message[]): SessionLine[] {
  const dir = sessionsDir(home);
  if (!existsSync(dir)) return [];
  const prefix = `${safeId(sessionId)}.line-`;
  const ids = new Set(currentMessages.map((message) => message.id));
  const lines: SessionLine[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith('.jsonl')) continue;
    const file = path.join(dir, name);
    let line: LineFile;
    try {
      line = readLineFileAt(file);
    } catch (error) {
      console.warn(`[tandem] 跳过损坏的原线文件 ${name}:`, (error as Error).message);
      continue;
    }
    if (!ids.has(line.header.summaryId)) {
      rmSync(file, { force: true });
      continue;
    }
    lines.push(sessionLineOf(line));
  }
  return lines.sort((a, b) => a.frozenAt - b.frozenAt || a.id.localeCompare(b.id));
}

/** 把当前线完整写成一个原线文件；先写临时文件并 fsync，再原子替换。 */
export function writeLineFile(
  home: string,
  sessionId: string,
  header: LineHeader,
  messages: readonly Message[],
): SessionLine {
  const dir = sessionsDir(home);
  mkdirSync(dir, { recursive: true });
  const payload = buildLogPayload(messages);
  writeLogAtomicSync(lineFileOf(home, sessionId, header.id), [
    `${JSON.stringify({ line: header })}\n`,
    ...payload.lines,
  ]);
  return sessionLineOf({ header, messages: [...messages] });
}

export function removeLineFile(home: string, sessionId: string, lineId: string): void {
  rmSync(lineFileOf(home, sessionId, lineId), { force: true });
}

/** 删除会话时一并清掉它的全部原线文件。 */
export function removeAllLineFiles(home: string, sessionId: string): void {
  const dir = sessionsDir(home);
  if (!existsSync(dir)) return;
  const prefix = `${safeId(sessionId)}.line-`;
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith('.jsonl')) continue;
    rmSync(path.join(dir, name), { force: true });
  }
}
