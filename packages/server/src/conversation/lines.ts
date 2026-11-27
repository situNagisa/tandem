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

interface InspectedLine {
  header: LineHeader;
  /** 能解析出来的消息；内容有无法解析的行时是其中可用的部分。 */
  messages: Message[];
  /** 第一处无法解析的消息行；有值时这条线按文件头登记，读取内容时报错。 */
  contentError?: string;
}

function inspectLineFileAt(file: string): InspectedLine {
  const rows = readFileSync(file, 'utf8')
    .split('\n')
    .filter((row) => row.trim().length > 0);
  const header = parseHeader(rows.shift(), file);
  const messages: Message[] = [];
  const index = new Map<string, number>();
  let contentError: string | undefined;
  for (const row of rows) {
    const batch = parseLogLine(row).filter(
      (message): message is Message => !!message && typeof message === 'object' && typeof message.id === 'string',
    );
    if (batch.length === 0) {
      contentError ??= `无法解析的消息行：${row.slice(0, 80)}`;
      continue;
    }
    for (const message of batch) {
      const at = index.get(message.id);
      if (at === undefined) {
        index.set(message.id, messages.length);
        messages.push(message);
      } else {
        messages[at] = message;
      }
    }
  }
  return { header, messages, ...(contentError ? { contentError } : {}) };
}

/** 读一条原线；文件不存在时返回 undefined，文件头或内容读不出时抛出带会话 id、线 id 与原因的错误。 */
export function readLineFile(home: string, sessionId: string, lineId: string): LineFile | undefined {
  const file = lineFileOf(home, sessionId, lineId);
  if (!existsSync(file)) return undefined;
  let inspected: InspectedLine;
  try {
    inspected = inspectLineFileAt(file);
  } catch (error) {
    throw new Error(
      `原线无法读取（会话 ${sessionId}，线 ${lineId}，文件 ${file}）：${(error as Error).message}`,
    );
  }
  if (inspected.contentError) {
    throw new Error(
      `原线内容无法读取（会话 ${sessionId}，线 ${lineId}，文件 ${file}）：${inspected.contentError}`,
    );
  }
  return { header: inspected.header, messages: inspected.messages };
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
 * 加载会话时得出原线登记，按冻结时间排序。原线按冻结顺序连成一条链：最后一条的摘要必须在当前线里，
 * 其余每条的摘要必须在它的下一条原线里；摘要不在下一条线里的文件是压缩中止留下的残留，删除。
 * 文件头读不出：不列出、不删除，记 console.error。内容读不出：照常按文件头登记，读取内容时报错。
 */
export function loadLines(home: string, sessionId: string, currentMessages: readonly Message[]): SessionLine[] {
  const dir = sessionsDir(home);
  if (!existsSync(dir)) return [];
  const prefix = `${safeId(sessionId)}.line-`;
  const candidates: (InspectedLine & { file: string; name: string })[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith('.jsonl')) continue;
    const file = path.join(dir, name);
    try {
      candidates.push({ ...inspectLineFileAt(file), file, name });
    } catch (error) {
      console.error(
        `[tandem] 原线文件头无法读取，未删除也未列出（会话 ${sessionId}，文件 ${name}）：${(error as Error).message}`,
      );
    }
  }
  candidates.sort(
    (a, b) => a.header.frozenAt - b.header.frozenAt || a.header.id.localeCompare(b.header.id),
  );
  const currentIds = new Set(currentMessages.map((message) => message.id));
  const lines: SessionLine[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i]!;
    const next = candidates[i + 1];
    // 下一条原线的内容读不出时无法核对，保留这条线，不删。
    const nextIds = next ? (next.contentError ? undefined : new Set(next.messages.map((m) => m.id))) : currentIds;
    if (nextIds && !nextIds.has(candidate.header.summaryId)) {
      rmSync(candidate.file, { force: true });
      continue;
    }
    if (candidate.contentError) {
      console.error(
        `[tandem] 原线内容无法读取，仍按文件头列出（会话 ${sessionId}，线 ${candidate.header.id}，文件 ${candidate.name}）：${candidate.contentError}`,
      );
    }
    lines.push(sessionLineOf({ header: candidate.header, messages: candidate.messages }));
  }
  return lines;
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
