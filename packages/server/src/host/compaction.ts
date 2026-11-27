// 历史压缩：复用 /compact 提示词，把较早的对话压成摘要，并保留最近若干轮原文。
// 供手动 /compact、请求前自动压缩、上下文超长报错后的兜底压缩共用。
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ContentBlock, Message } from '@tandem/protocol';
import type { Host } from '../host.js';
import type { SessionRecord } from '../types.js';
import {
  contextWindowForModel,
  estimateMessagesTokens,
  estimateTokens,
  keepFromIndex,
} from '../context.js';
import { streamChat } from '../providers/index.js';
import { costOfUsage, priceForModel } from '../usage.js';
import { errorMessage } from '../util/text.js';
import { splitCompactOutput } from './helpers.js';
import { applyQuoteText } from './quotes.js';

export interface CompactHistoryOptions {
  model: string;
  /** 保留最近多少轮原文；0 表示全部压缩。 */
  keepTurns: number;
  /** 自动触发（含超长报错兜底）为 true，手动 /compact 为 false。 */
  auto: boolean;
  /** 强制压缩：历史不足 keepTurns 时也至少压掉最老的一轮（上下文已超长时使用）。 */
  force?: boolean;
  /** 会话级 1M 上下文选择；决定压缩输入能放多少。 */
  longContext?: boolean;
  signal?: AbortSignal;
}

/** 最近一次压缩被替换掉的原文：供「查看原文」与「撤销压缩」使用。 */
export interface CompactionBackup {
  /** 对应的压缩提示消息 id。 */
  noticeId: string;
  at: number;
  summary: string;
  messages: Message[];
}

function backupPath(home: string, sessionId: string): string {
  const safe = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(home, 'sessions', `${safe}.compact.json`);
}

interface BackupNotice {
  mtimeMs: number;
  size: number;
  noticeId: string | undefined;
}

/** 备份文件按 mtime/size 缓存，避免每次下发会话都读整份原文。 */
const noticeCache = new Map<string, BackupNotice>();

export function writeCompactionBackup(home: string, sessionId: string, backup: CompactionBackup): void {
  const file = backupPath(home, sessionId);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(backup), { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, file);
  noticeCache.delete(file);
}

export function readCompactionBackup(home: string, sessionId: string): CompactionBackup | undefined {
  try {
    const raw = JSON.parse(readFileSync(backupPath(home, sessionId), 'utf8')) as CompactionBackup;
    if (!raw || typeof raw.noticeId !== 'string' || !Array.isArray(raw.messages)) return undefined;
    return raw;
  } catch {
    return undefined;
  }
}

export function clearCompactionBackup(home: string, sessionId: string): void {
  const file = backupPath(home, sessionId);
  noticeCache.delete(file);
  try {
    rmSync(file, { force: true });
  } catch {
    // 留档清理失败不影响会话本身
  }
}

/** 最近一次压缩备份对应的提示 id；备份不存在或损坏时为 undefined。 */
export function compactionNoticeId(home: string, sessionId: string): string | undefined {
  const file = backupPath(home, sessionId);
  let stat;
  try {
    stat = statSync(file);
  } catch {
    noticeCache.delete(file);
    return undefined;
  }
  const cached = noticeCache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.noticeId;
  }
  const noticeId = readCompactionBackup(home, sessionId)?.noticeId;
  noticeCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, noticeId });
  return noticeId;
}

/**
 * 下发给客户端的消息：canUndo 由备份文件的 noticeId 决定，消息里不存这个值。
 * 只有与最近一次压缩备份对得上的提示可查看原文 / 撤销。
 */
export function withCompactionUndo(
  home: string,
  sessionId: string,
  messages: Message[],
): Message[] {
  const noticeId = compactionNoticeId(home, sessionId);
  return messages.map((message) => {
    if (!message.compaction) return message;
    if (message.id !== noticeId) {
      if (message.compaction.canUndo === undefined) return message;
      const { canUndo: _stale, ...rest } = message.compaction;
      return { ...message, compaction: rest };
    }
    if (message.compaction.canUndo === true) return message;
    return { ...message, compaction: { ...message.compaction, canUndo: true } };
  });
}

export interface CompactHistoryResult {
  /** 压缩后的消息列表：[摘要（界面隐藏）, 压缩提示, ...保留的最近轮次]。 */
  messages: Message[];
  summary: string;
  savedTokens: number;
  keptTurns: number;
  removedMessages: number;
}

/** token 数展示：82k / 950。 */
function formatShortTokens(tokens: number): string {
  if (tokens < 1000) return String(Math.max(0, Math.round(tokens)));
  return `${Math.round(tokens / 1000)}k`;
}

/**
 * 压缩一段历史。返回 undefined 表示没有可压缩的更早内容（不足保留轮数）。
 * 会把摘要里提取的长期事实写入项目记忆，并在会话里留下可展开的压缩提示。
 */
/** 压缩摘要请求的单次输出上限（不查模型的上限，固定小请求）。 */
const COMPACT_MAX_TOKENS = 4096;

export async function compactHistory(
  host: Host,
  rec: SessionRecord,
  history: Message[],
  opts: CompactHistoryOptions,
): Promise<CompactHistoryResult | undefined> {
  let keepTurns = Math.max(0, Math.round(opts.keepTurns));
  let boundary = keepTurns === 0 ? history.length : keepFromIndex(history, keepTurns);
  if (boundary <= 0 && keepTurns > 0 && opts.force) {
    // 历史不足保留轮数：至少压掉最老的一轮，避免超长请求原样重发
    const turnStarts = history.filter((message) =>
      message.role === 'user' &&
      !message.summary &&
      message.content.some((block) => block.type !== 'tool_result'),
    ).length;
    keepTurns = Math.max(0, turnStarts - 1);
    boundary = keepTurns === 0 ? history.length : keepFromIndex(history, keepTurns);
  }
  if (boundary <= 0 && keepTurns > 0) return undefined;
  const older = history.slice(0, boundary);
  const kept = history.slice(boundary);
  if (older.length === 0) return undefined;

  const selection = host.keyCandidates(rec.profileId, rec.groupId);
  const compactKey = selection.candidates[0];
  const profile = compactKey?.profile ?? host.profileFor(rec.profileId, rec.groupId);
  if (!profile?.apiKey && !profile?.proxied) {
    throw new Error(host.keysUnavailableMessage(rec.profileId, rec.groupId) ?? '当前账号未配置 API Key');
  }
  if (!opts.model) throw new Error('当前账号没有配置模型');
  host.assertBudget(rec, opts.model);

  const instructionText = host.promptTemplates.get('compact', rec.cwd);
  const instruction: Message = {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: instructionText }],
    createdAt: Date.now(),
  };
  const system = host.buildSystemFor(rec, { allowTask: false }).system;
  const compactInput = compactRequestMessages(
    older.filter((message) => !message.notice),
    contextWindowForModel(opts.model, profile.kind, profile.modelCapabilities, opts.longContext),
    estimateTokens(system) + estimateTokens(instructionText) + 4096,
  );

  const blocks: ContentBlock[] = [];
  let result: Awaited<ReturnType<typeof streamChat>>;
  try {
    result = await streamChat({
      profile,
      ...(rec.groupId ? { groupId: rec.groupId } : {}),
      proxy: host.profileProxyFor(rec),
      model: opts.model,
      system,
      messages: [...compactInput, instruction],
      tools: [],
      blocks,
      signal: opts.signal ?? new AbortController().signal,
      idleTimeoutSec: host.config.idleTimeoutSec ?? 180,
      maxOutputTokens: COMPACT_MAX_TOKENS,
      onBlockStart: () => {},
      onText: () => {},
      onToolInput: () => {},
    });
    host.markKeySuccess(rec.profileId, rec.groupId, compactKey?.keyId);
  } catch (err) {
    host.markKeyFailure(rec.profileId, rec.groupId, compactKey?.keyId, err);
    throw err;
  }

  const raw = blocks
    .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
  const { summary, facts } = splitCompactOutput(raw);
  if (!summary) throw new Error('模型没有返回摘要内容');
  // 摘要里提取的长期事实先写入项目记忆，再替换历史
  if (facts.length > 0) {
    try {
      host.memory.add(rec.cwd, facts.join('\n'));
    } catch (err) {
      console.warn('[tandem] 写入项目记忆失败:', errorMessage(err));
    }
  }

  const summaryMessage: Message = {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: `[此前对话摘要]\n\n${summary}` }],
    createdAt: Date.now(),
    summary: true,
  };
  const savedTokens = Math.max(
    0,
    estimateMessagesTokens(older) - estimateMessagesTokens([summaryMessage]),
  );
  const notice: Message = {
    id: randomUUID(),
    role: 'assistant',
    content: [
      {
        type: 'text',
        text: `${opts.auto ? '已自动压缩' : '已压缩上下文'} · 节省 ${formatShortTokens(savedTokens)} tokens`,
      },
    ],
    createdAt: Date.now(),
    notice: true,
    compaction: { summary, savedTokens, keptTurns: keepTurns, auto: opts.auto },
  };

  // 原文留档：界面可展开原文并提供撤销；只保留最近一次压缩。
  try {
    writeCompactionBackup(host.home, rec.id, {
      noticeId: notice.id,
      at: notice.createdAt,
      summary,
      messages: older,
    });
  } catch (err) {
    console.warn('[tandem] 保存压缩原文失败:', errorMessage(err));
  }

  recordCompactUsage(host, rec, opts.model, profile, result.usage, compactKey?.keyId);

  return {
    messages: [summaryMessage, notice, ...kept],
    summary,
    savedTokens,
    keptTurns: keepTurns,
    removedMessages: older.length,
  };
}

/** 压缩请求的输入：先按与主请求相同的入口拼好引用回复，再按上下文预算裁剪。 */
export function compactRequestMessages(
  messages: Message[],
  contextWindow: number,
  reservedTokens: number,
): Message[] {
  return fitForCompactor(applyQuoteText(messages), contextWindow, reservedTokens);
}

/** 压缩请求本身也可能撞上上下文上限：先裁剪/截断旧内容，保证摘要请求发得出去。 */
function fitForCompactor(messages: Message[], contextWindow: number, reservedTokens: number): Message[] {
  const budget = Math.max(1000, Math.floor(contextWindow * 0.85) - reservedTokens);
  if (estimateMessagesTokens(messages) <= budget) return messages;
  let current = messages.map((message) => ({
    ...message,
    content: message.content.map((block) => ({ ...block })),
  }));

  // 1）先替换大工具结果
  current = current.map((message) => ({
    ...message,
    content: message.content.map((block) => {
      if (block.type !== 'tool_result' || estimateTokens(block.content) <= 1500) return block;
      const lines = block.content.split('\n').length;
      return { ...block, content: `[已省略 ${lines} 行，可用 Read 重新读取]` };
    }),
  }));

  // 2）再截断超长文本
  if (estimateMessagesTokens(current) > budget) {
    const clip = 4000;
    current = current.map((message) => ({
      ...message,
      content: message.content.map((block) => {
        if (block.type === 'text' && block.text.length > clip) {
          return { ...block, text: `${block.text.slice(0, clip)}\n…（压缩前已截断）` };
        }
        if (block.type === 'thinking' && block.text.length > clip) {
          // 截断后的思考与签名不再对应，去掉签名与加密数据。
          return { type: 'thinking', text: block.text.slice(0, clip) };
        }
        return block;
      }),
    }));
  }

  // 3）仍然超预算时从最旧的开始丢弃，至少保留最近两条
  while (estimateMessagesTokens(current) > budget && current.length > 2) current.shift();
  return current;
}

function recordCompactUsage(
  host: Host,
  rec: SessionRecord,
  model: string,
  profile: NonNullable<ReturnType<Host['profileFor']>>,
  usage: Awaited<ReturnType<typeof streamChat>>['usage'],
  keyId?: string,
): void {
  const inputTokens = usage.inputTokens || 0;
  const outputTokens = usage.outputTokens || 0;
  const cacheReadTokens = usage.cacheReadTokens || 0;
  const cacheWriteTokens = usage.cacheWriteTokens || 0;
  rec.usage.inputTokens += inputTokens;
  rec.usage.outputTokens += outputTokens;
  rec.usage.cacheReadTokens = (rec.usage.cacheReadTokens ?? 0) + cacheReadTokens;
  rec.usage.cacheWriteTokens = (rec.usage.cacheWriteTokens ?? 0) + cacheWriteTokens;
  const price = priceForModel(profile, model);
  const cost = costOfUsage(price, { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }, profile.kind);
  if (cost !== undefined) rec.usage.costUsd = Math.round(((rec.usage.costUsd ?? 0) + cost) * 1e8) / 1e8;
  if (profile.kind !== 'demo') {
    host.usage.record({
      hostId: host.config.hostId,
      profileId: rec.profileId,
      model,
      inputTokens: inputTokens + cacheReadTokens + cacheWriteTokens,
      outputTokens,
      costUsd: cost ?? 0,
      ...(keyId ? { keyId } : {}),
      ...(rec.groupId ? { groupId: rec.groupId } : {}),
    });
  }
}
