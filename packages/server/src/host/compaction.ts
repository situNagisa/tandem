// 历史压缩：把较早的轮压成摘要，作为新线的开头；原线完整冻结成一个只读文件，撤销时恢复。
// 自动阈值、上下文超长、手动 /compact、交接前四个入口都调用 compactLine。
import { randomUUID } from 'node:crypto';
import type { ContentBlock, Message } from '@tandem/protocol';
import type { Host } from '../host.js';
import type { SessionRecord } from '../types.js';
import { effectiveContextWindowFor, missingContextWindowMessage } from '../model/index.js';
import { estimateMessagesTokens, estimateTokens } from '../util/tokens.js';
import { streamChat } from '../providers/index.js';
import { costOfUsage, priceForModel } from '../usage.js';
import { errorMessage } from '../util/text.js';
import {
  keepFromIndex,
  readLineFile,
  removeLineFile,
  turnsOf,
  writeLineFile,
} from '../conversation/index.js';
import { httpError, splitCompactOutput } from './helpers.js';
import { applyQuoteText } from './quotes.js';

export interface CompactOptions {
  model: string;
  /** 保留最近多少轮原文；0 表示全部压缩。 */
  keepTurns: number;
  /** 自动触发（含超长报错兜底）为 true，手动 /compact 为 false。 */
  auto: boolean;
  /** 强制压缩：历史不足 keepTurns 时也至少压掉最老的一轮（上下文已超长时使用）。 */
  force?: boolean;
  /** 会话选了只用 200K 时为 false；决定压缩输入能放多少（MODEL-26）。 */
  longContext?: boolean;
  signal?: AbortSignal;
  /** 只压缩到这条消息为止（含）；之后的消息（进行中的 assistant 占位等）原样接在压缩结果之后。 */
  upToMessageId?: string;
}

export interface CompactResult {
  summary: string;
  savedTokens: number;
  keptTurns: number;
  removedMessages: number;
  /** 新线开头的摘要消息 id。 */
  summaryMessageId: string;
}

interface Selection {
  older: Message[];
  kept: Message[];
  keepTurns: number;
}

/** 压缩摘要请求的单次输出上限（不查模型的上限，固定小请求）。 */
const COMPACT_MAX_TOKENS = 4096;

function selectCompacted(messages: Message[], options: CompactOptions): Selection {
  let keepTurns = Math.max(0, Math.round(options.keepTurns));
  let boundary = keepTurns === 0 ? messages.length : keepFromIndex(messages, keepTurns);
  if (boundary <= 0 && keepTurns > 0 && options.force) {
    // 历史不足保留轮数：至少压掉最老的一轮，避免超长请求原样重发
    keepTurns = Math.max(0, turnsOf(messages).length - 1);
    boundary = keepTurns === 0 ? messages.length : keepFromIndex(messages, keepTurns);
  }
  return { older: messages.slice(0, boundary), kept: messages.slice(boundary), keepTurns };
}

function cutIndex(messages: readonly Message[], upToMessageId: string | undefined): number {
  if (!upToMessageId) return messages.length;
  const index = messages.findIndex((message) => message.id === upToMessageId);
  if (index < 0) throw new Error(`压缩边界消息不存在：${upToMessageId}`);
  return index + 1;
}

interface CompactTarget {
  profile: NonNullable<ReturnType<Host['profileFor']>>;
  keyId?: string;
}

function requireModel(host: Host, rec: SessionRecord, model: string): CompactTarget {
  const selection = host.keyCandidates(rec.profileId, rec.groupId);
  const compactKey = selection.candidates[0];
  const profile = compactKey?.profile ?? host.profileFor(rec.profileId, rec.groupId);
  if (!profile?.apiKey && !profile?.proxied) {
    throw new Error(host.keysUnavailableMessage(rec.profileId, rec.groupId) ?? '当前账号未配置 API Key');
  }
  if (!model) throw new Error('当前账号没有配置模型');
  host.assertBudget(rec, model);
  return { profile, ...(compactKey?.keyId ? { keyId: compactKey.keyId } : {}) };
}

async function summarize(
  host: Host,
  rec: SessionRecord,
  older: Message[],
  options: CompactOptions,
  target: CompactTarget,
): Promise<string> {
  const instructionText = host.promptTemplates.get('compact', rec.cwd);
  const instruction: Message = {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: instructionText }],
    createdAt: Date.now(),
  };
  const system = host.buildSystemFor(rec, { allowTask: false }).system;
  const contextWindow = effectiveContextWindowFor(
    options.model,
    target.profile.modelCapabilities,
    options.longContext,
  );
  if (contextWindow === undefined) throw new Error(missingContextWindowMessage(options.model));
  const compactInput = compactRequestMessages(
    older.filter((message) => !message.notice),
    contextWindow,
    estimateTokens(system) + estimateTokens(instructionText) + 4096,
  );

  const blocks: ContentBlock[] = [];
  let result: Awaited<ReturnType<typeof streamChat>>;
  try {
    result = await streamChat({
      profile: target.profile,
      ...(rec.groupId ? { groupId: rec.groupId } : {}),
      proxy: host.profileProxyFor(rec),
      model: options.model,
      system,
      messages: [...compactInput, instruction],
      tools: [],
      blocks,
      signal: options.signal ?? new AbortController().signal,
      idleTimeoutSec: host.config.idleTimeoutSec,
      maxOutputTokens: COMPACT_MAX_TOKENS,
      onBlockStart: () => {},
      onText: () => {},
      onToolInput: () => {},
    });
    host.markKeySuccess(rec.profileId, rec.groupId, target.keyId);
  } catch (err) {
    host.markKeyFailure(rec.profileId, rec.groupId, target.keyId, err);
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
  recordCompactUsage(host, rec, options.model, target.profile, result.usage, target.keyId);
  return summary;
}

/**
 * 压缩一段历史：原线完整冻结成文件，当前线换成「摘要 + 保留的轮 + 压缩期间追加的插队消息」。
 * 返回 undefined 表示没有可压缩的更早内容（不足保留轮数）。
 */
export async function compactLine(
  host: Host,
  rec: SessionRecord,
  options: CompactOptions,
): Promise<CompactResult | undefined> {
  const snapshot = rec.messages;
  const cut = cutIndex(snapshot, options.upToMessageId);
  const compactable = snapshot.slice(0, cut).filter((message) => message.delivery !== 'pending-steer');
  const tail = snapshot.slice(cut).filter((message) => message.delivery !== 'pending-steer');
  const { older, kept, keepTurns } = selectCompacted(compactable, options);
  if (older.length === 0) return undefined;

  const target = requireModel(host, rec, options.model);
  const summary = await summarize(host, rec, older, options, target);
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
  summaryMessage.compaction = { summary, savedTokens, keptTurns: keepTurns, auto: options.auto };

  const upToMessageId = older[older.length - 1]!.id;
  const line = writeLineFile(
    host.home,
    rec.id,
    { id: randomUUID(), frozenAt: Date.now(), summaryId: summaryMessage.id, upToMessageId },
    snapshot,
  );
  rec.lines = [...rec.lines, line];
  // 压缩期间追加的插队消息原样保留在当前线末尾（保持发送顺序与 delivery 标记）。
  const pending = rec.messages.filter((message) => message.delivery === 'pending-steer');
  host.store.replaceMessages(rec.id, [summaryMessage, ...kept, ...tail, ...pending]);
  host.observeBudgets(rec);
  host.broadcastSnapshot(rec);
  host.broadcastSummary(rec);

  return {
    summary,
    savedTokens,
    keptTurns: keepTurns,
    removedMessages: older.length,
    summaryMessageId: summaryMessage.id,
  };
}

/**
 * 撤销最近一次压缩：原线里被压缩的那段 + 当前线上摘要之后的全部消息成为当前线，原线文件删除。
 * 先写当前线再删原线文件：中途被杀时该原线的摘要已不在当前线里，加载时按半成品删除。
 */
export function undoCompaction(host: Host, rec: SessionRecord, summaryId: string): void {
  const line = rec.lines[rec.lines.length - 1];
  if (!line) throw httpError(`会话 ${rec.id} 没有可撤销的压缩`, 404);
  if (line.summaryId !== summaryId) {
    throw httpError(
      `会话 ${rec.id} 只能撤销最近一次压缩：${line.summaryId}（收到 ${summaryId}）`,
      409,
    );
  }
  const file = readLineFile(host.home, rec.id, line.id);
  if (!file) throw httpError(`原线文件不存在：会话 ${rec.id}，线 ${line.id}`, 409);
  const upToIndex = file.messages.findIndex((message) => message.id === file.header.upToMessageId);
  if (upToIndex < 0) {
    throw new Error(`原线里没有被压缩的那段：线 ${line.id}，消息 ${file.header.upToMessageId}`);
  }
  const summaryIndex = rec.messages.findIndex((message) => message.id === summaryId);
  if (summaryIndex < 0) throw new Error(`压缩摘要消息不存在：会话 ${rec.id}，消息 ${summaryId}`);
  host.store.replaceMessages(rec.id, [
    ...file.messages.slice(0, upToIndex + 1),
    ...rec.messages.slice(summaryIndex + 1),
  ]);
  removeLineFile(host.home, rec.id, line.id);
  rec.lines = rec.lines.slice(0, -1);
  host.observeBudgets(rec);
  host.broadcastSnapshot(rec);
  host.broadcastSummary(rec);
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
