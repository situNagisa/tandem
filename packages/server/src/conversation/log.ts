// 消息日志的行格式与读取：<会话id>.jsonl（当前线）与 <会话id>.line-<线id>.jsonl（原线）共用。
// 每行是一条消息的快照，或 { messages: [...] } 的一批增量；同 id 后者原位覆盖前者。
import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import type { Message } from '@tandem/protocol';

/** 分页默认条数、条数上限与单页字节上限。 */
export const PAGE_LIMIT_DEFAULT = 200;
export const PAGE_LIMIT_MAX = 500;
export const PAGE_BYTES_MAX = 4 * 1024 * 1024;

/** 内容指纹：JSON 长度 + FNV-1a 32 位哈希，比保留整份 JSON 省内存。 */
export function fingerprintOf(json: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${json.length}:${(hash >>> 0).toString(36)}`;
}

export function fingerprintMessage(message: Message): string {
  return fingerprintOf(JSON.stringify(message));
}

export interface LogPayload {
  /** 每行一条消息（含换行）。 */
  lines: string[];
  ids: string[];
  fingerprints: string[];
  bytes: number;
}

export function buildLogPayload(messages: readonly Message[]): LogPayload {
  const lines: string[] = [];
  const ids: string[] = [];
  const fingerprints: string[] = [];
  let bytes = 0;
  for (const message of messages) {
    const json = JSON.stringify(message);
    const line = `${json}\n`;
    lines.push(line);
    bytes += Buffer.byteLength(line);
    ids.push(message.id);
    fingerprints.push(fingerprintOf(json));
  }
  return { lines, ids, fingerprints, bytes };
}

/** 解析一行：快照行是一条消息，增量行是 { messages: [...] }。 */
export function parseLogLine(line: string): Message[] {
  let parsed: { messages?: unknown } & Record<string, unknown>;
  try {
    parsed = JSON.parse(line) as { messages?: unknown } & Record<string, unknown>;
  } catch (error) {
    // 崩溃可能留下最后半行：跳过，不阻断其余消息
    console.warn('[tandem] 跳过损坏的消息日志行:', (error as Error).message);
    parsed = {};
  }
  if (Array.isArray(parsed.messages)) return parsed.messages as Message[];
  if (typeof parsed.id === 'string' && typeof parsed.role === 'string') {
    return [parsed as unknown as Message];
  }
  return [];
}

/** 读整份日志；文件不存在时返回 undefined。 */
export function readLogMessages(file: string): Message[] | undefined {
  if (!existsSync(file)) return undefined;
  const messages: Message[] = [];
  const index = new Map<string, number>();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    for (const message of parseLogLine(line)) {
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
  return messages;
}

export interface LogPageOptions {
  beforeId?: string;
  limit?: number;
  maxBytes?: number;
}

export interface LogPage {
  messages: Message[];
  hasEarlier: boolean;
}

/**
 * 按偏移倒序读取日志，只读需要的尾部/一页，避免为了取尾部扫整个文件。
 * beforeId 缺省时取尾部；给出时取它之前（不含）最近 limit 条消息，按时间顺序返回。
 * 日志缺失或找不到 beforeId（例如磁盘尚未追上内存）时返回 undefined，调用方回退到内存切片。
 */
export function readLogPage(file: string, options: LogPageOptions): LogPage | undefined {
  if (!existsSync(file)) return undefined;
  const requested = Number.isFinite(options.limit) ? Math.floor(options.limit as number) : PAGE_LIMIT_DEFAULT;
  const limit = Math.max(1, Math.min(requested, PAGE_LIMIT_MAX));
  const maxBytes = options.maxBytes && options.maxBytes > 0 ? options.maxBytes : Number.POSITIVE_INFINITY;
  const messages: Message[] = []; // 先按新→旧收集，最后反转
  const seen = new Set<string>();
  let bytes = 0;
  let hasEarlier = false;
  let foundBefore = !options.beforeId;

  const take = (message: Message): boolean => {
    if (!message || typeof message.id !== 'string' || seen.has(message.id)) return false;
    if (messages.length >= limit) {
      hasEarlier = true;
      return true;
    }
    const size = Buffer.byteLength(JSON.stringify(message));
    if (messages.length > 0 && bytes + size > maxBytes) {
      hasEarlier = true;
      return true;
    }
    seen.add(message.id);
    messages.push(message);
    bytes += size;
    return false;
  };

  readLogLinesBackwards(file, (line) => {
    const batch = parseLogLine(line);
    for (let i = batch.length - 1; i >= 0; i--) {
      const message = batch[i];
      if (!message || typeof message.id !== 'string') continue;
      if (!foundBefore) {
        if (message.id === options.beforeId) foundBefore = true;
        continue;
      }
      if (take(message)) return true;
    }
    return false;
  });

  if (!foundBefore) return undefined;
  messages.reverse();
  return { messages, hasEarlier };
}

/** 从文件末尾按块向前读取完整行；回调返回 true 时停止。 */
function readLogLinesBackwards(file: string, onLine: (line: string) => boolean): void {
  if (!existsSync(file)) return;
  const fd = openSync(file, 'r');
  const chunkSize = 256 * 1024;
  try {
    let pos = fstatSync(fd).size;
    let carry = Buffer.alloc(0);
    while (pos > 0) {
      const start = Math.max(0, pos - chunkSize);
      const length = pos - start;
      const buffer = Buffer.allocUnsafe(length);
      let read = 0;
      while (read < length) {
        const n = readSync(fd, buffer, read, length - read, start + read);
        if (n <= 0) break;
        read += n;
      }
      pos = start;
      const combined =
        carry.length > 0 ? Buffer.concat([buffer.subarray(0, read), carry]) : buffer.subarray(0, read);
      let end = combined.length;
      // 从后往前找换行：片段按「新→旧」顺序回调。
      for (let i = combined.length - 1; i >= 0; i--) {
        if (combined[i] !== 0x0a) continue;
        const piece = combined.subarray(i + 1, end);
        end = i;
        if (piece.length === 0) continue;
        if (onLine(piece.toString('utf8'))) return;
      }
      const head = combined.subarray(0, end);
      carry = Buffer.from(head);
    }
    if (carry.length > 0) onLine(carry.toString('utf8'));
  } finally {
    closeSync(fd);
  }
}

/** 同步写临时文件并 fsync，再原子替换目标文件。 */
export function writeLogAtomicSync(file: string, lines: readonly string[]): void {
  const tmp = `${file}.${process.pid}.save.tmp`;
  writeFileSyncFully(tmp, lines.join(''));
  renameSync(tmp, file);
  fsyncDir(path.dirname(file));
}

/** 追加一批消息行并 fsync，返回追加的字节数。 */
export function appendLogSync(file: string, data: string): number {
  const fd = openSync(file, 'a', 0o600);
  try {
    writeSync(fd, data, 0, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return Buffer.byteLength(data);
}

/** 同步写临时文件并 fsync，保证内容真正落盘（rename 前调用）。 */
export function writeFileSyncFully(file: string, data: string): void {
  const fd = openSync(file, 'w', 0o600);
  try {
    writeSync(fd, data, 0, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** 目录 fsync：让 rename 本身也持久化；Windows 不支持，成功与否都不影响已写入的数据。 */
export function fsyncDir(dir: string): void {
  if (process.platform === 'win32') return;
  try {
    const fd = openSync(dir, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    console.warn(`[tandem] 目录 fsync 失败（${dir}）:`, (error as Error).message);
  }
}
