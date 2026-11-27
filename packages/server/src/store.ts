// 会话持久化：sessions/<id>.json，写盘节流。
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { appendFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ContentBlock, PermissionMode, SessionEnv } from '@tandem/protocol';
import type { QueuedUserInput, RunState, SessionRecord } from './types.js';
import { isInjectedTitle, titleFromMessages } from './external.js';
import { normalizeDelegation, normalizeRouteBias } from './routing-settings.js';

const SAVE_DELAY_MS = 300;
const PERMISSION_MODES = new Set<PermissionMode>([
  'default',
  'acceptEdits',
  'plan',
  'bypassPermissions',
]);

/** 兼容老版本 json：缺失/异常的 SessionSummary 字段回落到默认值。 */
function normalizeRecord(raw: SessionRecord): SessionRecord {
  const usage = (raw.usage ?? {}) as unknown as Record<string, unknown>;
  const num = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : 0;
  const rec: SessionRecord = {
    ...raw,
    id: raw.id,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : '新会话',
    cwd: typeof raw.cwd === 'string' ? raw.cwd : '',
    profileId: typeof raw.profileId === 'string' ? raw.profileId : '',
    model: typeof raw.model === 'string' ? raw.model : '',
    permissionMode: PERMISSION_MODES.has(raw.permissionMode) ? raw.permissionMode : 'default',
    status: 'idle',
    messages: Array.isArray(raw.messages) ? raw.messages : [],
    todos: Array.isArray(raw.todos) ? raw.todos : [],
    usage: {
      inputTokens: num(usage.inputTokens),
      outputTokens: num(usage.outputTokens),
      ...(typeof usage.cacheReadTokens === 'number'
        ? { cacheReadTokens: num(usage.cacheReadTokens) }
        : {}),
      ...(typeof usage.cacheWriteTokens === 'number'
        ? { cacheWriteTokens: num(usage.cacheWriteTokens) }
        : {}),
      ...(typeof usage.cacheWrite5mTokens === 'number'
        ? { cacheWrite5mTokens: num(usage.cacheWrite5mTokens) }
        : {}),
      ...(typeof usage.cacheWrite1hTokens === 'number'
        ? { cacheWrite1hTokens: num(usage.cacheWrite1hTokens) }
        : {}),
      ...(typeof usage.reasoningTokens === 'number'
        ? { reasoningTokens: num(usage.reasoningTokens) }
        : {}),
      ...(typeof usage.costUsd === 'number' ? { costUsd: usage.costUsd } : {}),
    },
    allowedTools: Array.isArray(raw.allowedTools) ? raw.allowedTools : [],
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
  };
  if (raw.pinned === true) rec.pinned = true;
  else delete rec.pinned;
  if (raw.pinnedInProject === true) rec.pinnedInProject = true;
  else delete rec.pinnedInProject;
  if (Array.isArray(raw.pinnedTurns)) {
    const ids = [...new Set(
      raw.pinnedTurns.filter((id): id is string => typeof id === 'string' && id.length > 0),
    )].slice(0, 200);
    if (ids.length) rec.pinnedTurns = ids;
    else delete rec.pinnedTurns;
  } else {
    delete rec.pinnedTurns;
  }
  if (raw.aiReviewUsage && typeof raw.aiReviewUsage === 'object') {
    const review = raw.aiReviewUsage as unknown as Record<string, unknown>;
    rec.aiReviewUsage = {
      inputTokens: num(review.inputTokens),
      outputTokens: num(review.outputTokens),
      ...(typeof review.cacheReadTokens === 'number' ? { cacheReadTokens: num(review.cacheReadTokens) } : {}),
      ...(typeof review.cacheWriteTokens === 'number' ? { cacheWriteTokens: num(review.cacheWriteTokens) } : {}),
      ...(typeof review.cacheWrite5mTokens === 'number' ? { cacheWrite5mTokens: num(review.cacheWrite5mTokens) } : {}),
      ...(typeof review.cacheWrite1hTokens === 'number' ? { cacheWrite1hTokens: num(review.cacheWrite1hTokens) } : {}),
      ...(typeof review.reasoningTokens === 'number' ? { reasoningTokens: num(review.reasoningTokens) } : {}),
      ...(typeof review.costUsd === 'number' ? { costUsd: review.costUsd } : {}),
    };
  } else {
    delete rec.aiReviewUsage;
  }
  if (raw.archived === true) rec.archived = true;
  else delete rec.archived;
  if (raw.unread === true) rec.unread = true;
  else delete rec.unread;
  const env = normalizeEnv(raw.env);
  if (env) rec.env = env;
  else delete rec.env;
  if (typeof raw.groupId === 'string' && raw.groupId) rec.groupId = raw.groupId;
  else delete rec.groupId;
  // 旧 routePreference 拆成分工（delegation）与取向（routeBias）；routeMode 先并入 routePreference。
  // direct → 分工关闭；division → 分工积极；cheap → 取向省钱且分工不为关闭；auto/未设 → 不变。
  const legacy = raw as SessionRecord & { routeMode?: unknown; routePreference?: unknown };
  const legacyPreference = legacy.routePreference ?? (legacy.routeMode === 'division' ? 'auto' : undefined);
  delete (rec as SessionRecord & { routeMode?: unknown; routePreference?: unknown }).routeMode;
  delete (rec as SessionRecord & { routeMode?: unknown; routePreference?: unknown }).routePreference;
  let delegation = normalizeDelegation(raw.delegation);
  if (legacyPreference === 'direct') delegation = 'none';
  else if (legacyPreference === 'division') delegation = 'more';
  else if (legacyPreference === 'cheap') delegation = delegation && delegation !== 'none' ? delegation : 'less';
  if (delegation) rec.delegation = delegation;
  else delete rec.delegation;
  const routeBias = normalizeRouteBias(raw.routeBias) ?? (legacyPreference === 'cheap' ? 'cost' : undefined);
  // 旧「原生」开关并入取向「关闭」：分工保持原值；字段迁移一次后从文件里删除。
  if ((raw as SessionRecord & { routeNative?: unknown }).routeNative === true) {
    rec.routeBias = 'off';
  } else if (routeBias) rec.routeBias = routeBias;
  else delete rec.routeBias;
  delete (rec as SessionRecord & { routeNative?: unknown }).routeNative;
  if (typeof raw.parentId === 'string' && raw.parentId) rec.parentId = raw.parentId;
  else delete rec.parentId;
  if (typeof raw.parentToolUseId === 'string' && raw.parentToolUseId) {
    rec.parentToolUseId = raw.parentToolUseId;
  } else {
    delete rec.parentToolUseId;
  }
  if (typeof raw.depth === 'number' && Number.isInteger(raw.depth) && raw.depth >= 0) {
    rec.depth = raw.depth;
  } else {
    delete rec.depth;
  }
  const worktree = normalizeWorktree(raw.worktree);
  if (worktree) rec.worktree = worktree;
  else delete rec.worktree;
  if (typeof raw.systemPromptExtra === 'string' && raw.systemPromptExtra) {
    rec.systemPromptExtra = raw.systemPromptExtra;
  } else {
    delete rec.systemPromptExtra;
  }
  if (Array.isArray(raw.toolWhitelist)) {
    const tools = raw.toolWhitelist.filter((item): item is string => typeof item === 'string' && !!item);
    if (tools.length) rec.toolWhitelist = tools;
    else delete rec.toolWhitelist;
  } else {
    delete rec.toolWhitelist;
  }
  if (typeof raw.worktreeRepoRoot === 'string' && raw.worktreeRepoRoot) {
    rec.worktreeRepoRoot = raw.worktreeRepoRoot;
  } else {
    delete rec.worktreeRepoRoot;
  }
  // worktree 会话的环境应指向原仓库：否则侧栏/顶栏会把 worktree 目录 basename
  // 当成项目名（例如 "cache"），与同一仓库的普通会话分成两组。
  if (rec.worktree && rec.worktreeRepoRoot) {
    rec.env = {
      repoRoot: rec.worktreeRepoRoot,
      repoName: path.basename(rec.worktreeRepoRoot),
      branch: rec.worktree.branch,
    };
  }
  const plan = normalizePlan(raw.plan);
  if (plan) rec.plan = plan;
  else delete rec.plan;
  const fork = raw.forkedFrom as
    | { sessionId?: unknown; messageId?: unknown; title?: unknown }
    | undefined;
  if (fork && typeof fork.sessionId === 'string' && fork.sessionId) {
    rec.forkedFrom = {
      sessionId: fork.sessionId,
      ...(typeof fork.messageId === 'string' && fork.messageId
        ? { messageId: fork.messageId }
        : {}),
      ...(typeof fork.title === 'string' && fork.title ? { title: fork.title } : {}),
    };
  } else {
    delete rec.forkedFrom;
  }
  const from = raw.importedFrom as { source?: unknown; id?: unknown } | undefined;
  if (from && (from.source === 'claude-code' || from.source === 'codex') && typeof from.id === 'string' && from.id) {
    rec.importedFrom = { source: from.source, id: from.id };
  } else {
    delete rec.importedFrom;
  }
  const runState = normalizeRunState(raw.runState);
  if (runState) rec.runState = runState;
  else delete rec.runState;
  // 待送达的排队消息：落盘在会话记录里（重建 Host 后仍在）；旧版 runState.queue 顺带迁过来。
  const pendingQueue = normalizeQueuedList(raw.pendingQueue);
  for (const legacy of runState?.queue ?? []) pendingQueue.push(legacy);
  if (runState?.queue?.length) delete runState.queue;
  if (pendingQueue.length) {
    const seen = new Set<string>();
    rec.pendingQueue = pendingQueue.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  } else {
    delete rec.pendingQueue;
  }
  // 「立即发送」取出的那一条：单独落盘，恢复时仍优先发出。
  const priority = normalizeQueuedList(raw.pendingPriority === undefined ? [] : [raw.pendingPriority]);
  if (priority[0]) rec.pendingPriority = priority[0];
  else delete rec.pendingPriority;
  if (raw.resumePaused === true) rec.resumePaused = true;
  else delete rec.resumePaused;
  return rec;
}

/** 兼容老版本/损坏数据：排队消息逐一校验，旧版裸 ContentBlock[] 自动补 id 与时间。 */
function normalizeQueuedList(value: unknown): QueuedUserInput[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): QueuedUserInput[] => {
    if (Array.isArray(item)) {
      return [{ id: randomUUID(), content: item as ContentBlock[], createdAt: Date.now() }];
    }
    if (!item || typeof item !== 'object' || !Array.isArray((item as { content?: unknown }).content)) {
      return [];
    }
    const entry = item as { id?: unknown; content: ContentBlock[]; quotes?: QueuedUserInput['quotes']; createdAt?: unknown };
    return [
      {
        id: typeof entry.id === 'string' && entry.id ? entry.id : randomUUID(),
        content: entry.content,
        ...(entry.quotes ? { quotes: entry.quotes } : {}),
        createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : Date.now(),
      },
    ];
  });
}

/** 兼容老版本/损坏数据：runState 字段逐一校验，非法条目丢弃。 */
function normalizeRunState(value: unknown): RunState | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (raw.version !== 1) return undefined;
  const permissions = Array.isArray(raw.pendingPermissions)
    ? raw.pendingPermissions.filter(
        (item): item is RunState['pendingPermissions'][number] =>
          !!item &&
          typeof item === 'object' &&
          typeof (item as { id?: unknown }).id === 'string' &&
          typeof (item as { toolUseId?: unknown }).toolUseId === 'string' &&
          typeof (item as { toolName?: unknown }).toolName === 'string',
      )
    : [];
  // 旧版把排队消息写在 runState.queue：读回后由 normalizeRecord 迁到 pendingQueue。
  const queue = normalizeQueuedList(raw.queue);
  const inFlightTools = Array.isArray(raw.inFlightTools)
    ? raw.inFlightTools.filter(
        (item): item is RunState['inFlightTools'][number] =>
          !!item &&
          typeof item === 'object' &&
          typeof (item as { id?: unknown }).id === 'string' &&
          typeof (item as { name?: unknown }).name === 'string',
      )
    : [];
  return {
    version: 1,
    startedAt: typeof raw.startedAt === 'number' ? raw.startedAt : Date.now(),
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
    ...(typeof raw.turnMessageId === 'string' && raw.turnMessageId
      ? { turnMessageId: raw.turnMessageId }
      : {}),
    completedMessages: Array.isArray(raw.completedMessages)
      ? raw.completedMessages.filter((id): id is string => typeof id === 'string').slice(-100)
      : [],
    queue,
    inFlightTools,
    pendingPermissions: permissions,
    phase: raw.phase === 'tools' ? 'tools' : 'model',
    permissionMode: PERMISSION_MODES.has(raw.permissionMode as PermissionMode)
      ? (raw.permissionMode as PermissionMode)
      : 'default',
    ...(typeof raw.assistantMessageId === 'string' && raw.assistantMessageId
      ? { assistantMessageId: raw.assistantMessageId }
      : {}),
  };
}

function normalizePlan(value: unknown): SessionRecord['plan'] {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.content !== 'string' || !raw.content.trim()) return undefined;
  const status =
    raw.status === 'approved' || raw.status === 'rejected' || raw.status === 'pending'
      ? raw.status
      : 'pending';
  const approvalMode =
    raw.approvalMode === 'acceptEdits' || raw.approvalMode === 'default'
      ? raw.approvalMode
      : undefined;
  return {
    content: raw.content,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
    status,
    ...(approvalMode ? { approvalMode } : {}),
  };
}

function normalizeWorktree(
  value: unknown,
): { path: string; branch: string; baseBranch: string } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.path !== 'string' ||
    !raw.path ||
    typeof raw.branch !== 'string' ||
    !raw.branch ||
    typeof raw.baseBranch !== 'string' ||
    !raw.baseBranch
  ) {
    return undefined;
  }
  return { path: raw.path, branch: raw.branch, baseBranch: raw.baseBranch };
}

function normalizeEnv(value: unknown): SessionEnv | undefined {  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const env: SessionEnv = {};
  if (typeof raw.repoRoot === 'string' && raw.repoRoot) env.repoRoot = raw.repoRoot;
  if (typeof raw.repoName === 'string' && raw.repoName) env.repoName = raw.repoName;
  if (typeof raw.branch === 'string' && raw.branch) env.branch = raw.branch;
  return env.repoRoot || env.repoName || env.branch ? env : undefined;
}

interface PersistState {
  /** 已写入消息日志的消息 id，按日志重放后的顺序。 */
  ids: string[];
  /** 与 ids 一一对应的内容指纹：能发现任意一条消息的原地修改。 */
  fingerprints: string[];
  snapshotBytes: number;
  appendedBytes: number;
}

/** 落盘判定：不写 / 从某个下标起追加 / 整份重写。 */
interface PersistPlan {
  mode: 'none' | 'append' | 'full';
  /** append 时从内存 messages 的哪个下标开始追加。 */
  from: number;
}

const NO_WRITE: PersistPlan = { mode: 'none', from: 0 };
const FULL_WRITE: PersistPlan = { mode: 'full', from: 0 };

/** 内容指纹：JSON 长度 + FNV-1a 32 位哈希，比保留整份 JSON 省内存。 */
function fingerprintOf(json: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${json.length}:${(hash >>> 0).toString(36)}`;
}

function fingerprintMessage(message: SessionRecord['messages'][number]): string {
  return fingerprintOf(JSON.stringify(message));
}

/**
 * 根据内存里的 messages 与已落盘状态决定写什么。
 * 已落盘的 id 序列不再是内存的前缀（删、换序、整段替换）时整份重写；
 * 前缀一致时只追加变化的消息与新增的尾部（同 id 再次出现按原位覆盖重放）。
 */
function planPersist(messages: SessionRecord['messages'], state: PersistState): PersistPlan {
  const stored = state.ids;
  if (stored.length > messages.length) return FULL_WRITE;
  for (let i = 0; i < stored.length; i++) {
    if (messages[i]!.id !== stored[i]) return FULL_WRITE;
  }
  let from = stored.length;
  for (let i = 0; i < stored.length; i++) {
    if (fingerprintMessage(messages[i]!) !== state.fingerprints[i]) {
      from = i;
      break;
    }
  }
  return from < messages.length ? { mode: 'append', from } : NO_WRITE;
}

/** 追加日志里的一批消息，返回追加的字节数。 */
function appendBatch(messages: SessionRecord['messages']): string {
  return `${JSON.stringify({ messages })}\n`;
}

/** 落盘后更新已写状态：ids 跟着内存顺序，指纹只重算追加过的下标。 */
function trackPersisted(state: PersistState, messages: SessionRecord['messages'], from: number): void {
  state.ids = messages.map((message) => message.id);
  for (let i = from; i < messages.length; i++) {
    state.fingerprints[i] = fingerprintMessage(messages[i]!);
  }
  state.fingerprints.length = messages.length;
}

export class SessionStore {
  private dir: string;
  private records = new Map<string, SessionRecord>();
  private timers = new Map<string, NodeJS.Timeout>();
  private saving = new Set<string>();
  /** 每次变更递增：异步写盘在 rename 前发现版本变化会重写最新内容，避免旧快照覆盖。 */
  private versions = new Map<string, number>();
  /** 消息分段日志的落盘进度：已写入的 id 与内容指纹。 */
  private persistState = new Map<string, PersistState>();
  /** Host 注入：会话写入后增量更新全文索引。 */
  onDirty?: (rec: SessionRecord) => void;
  /** Host 注入：会话删除后清理全文索引。 */
  onDelete?: (id: string) => void;

  constructor(home: string) {
    this.dir = path.join(home, 'sessions');
    mkdirSync(this.dir, { recursive: true });
    this.loadAll();
  }

  private loadAll(): void {
    let files: string[] = [];
    try {
      files = readdirSync(this.dir).filter((f) => f.endsWith('.json'));
    } catch {
      return;
    }
    for (const file of files) {
      try {
        const raw = JSON.parse(readFileSync(path.join(this.dir, file), 'utf8')) as SessionRecord & {
          messagesFormat?: string;
        };
        if (!raw || typeof raw.id !== 'string') continue;
        let logLoaded: SessionRecord['messages'] | undefined;
        if (raw.messagesFormat === 'jsonl') {
          logLoaded = this.readMessageLog(raw.id);
          // 分段日志缺失/损坏时回退到 JSON 里可能残留的消息
          raw.messages = logLoaded ?? (Array.isArray(raw.messages) ? raw.messages : []);
        }
        const rec = normalizeRecord(raw);
        this.records.set(rec.id, rec);
        // 日志文件确实读到时才记落盘状态；否则下一次写盘整份重写。
        if (logLoaded) this.persistState.set(rec.id, this.stateOf(rec));
        // 旧路由字段与已移除的 orchestrate / 原生开关只在首次读取时改写一次；之后文件里不再有这些取值。
        const legacy = raw as SessionRecord & {
          routeMode?: unknown;
          routePreference?: unknown;
          routeNative?: unknown;
        };
        if (
          legacy.routeMode !== undefined ||
          legacy.routePreference !== undefined ||
          legacy.routeNative !== undefined ||
          (raw.delegation as unknown) === 'orchestrate'
        ) {
          this.markDirty(rec.id, false);
        }
      } catch (err) {
        console.warn(`[tandem] 跳过损坏的会话文件 ${file}:`, (err as Error).message);
      }
    }
    this.inferDepths();
    this.repairInjectedTitles();
  }

  /**
   * 旧版本导入外部会话时可能把注入文本（AGENTS.md、CODEGRAPH 等）存成标题；
   * 启动时只修一次：按已有消息重新生成，找不到真实用户文本则退回项目名 + 日期。
   */
  private repairInjectedTitles(): void {
    for (const rec of this.records.values()) {
      if (!isInjectedTitle(rec.title)) continue;
      rec.title = titleFromMessages(rec.messages, rec.cwd, rec.createdAt);
      this.markDirty(rec.id, false);
    }
  }

  /** 旧数据没有 depth：沿 parentId 链推算（主会话为 0）。 */
  private inferDepths(): void {
    for (const rec of this.records.values()) {
      if (rec.depth !== undefined) continue;
      let depth = 0;
      let cursor: SessionRecord | undefined = rec;
      const seen = new Set<string>([rec.id]);
      while (cursor?.parentId && !seen.has(cursor.parentId)) {
        seen.add(cursor.parentId);
        depth++;
        cursor = this.records.get(cursor.parentId);
      }
      rec.depth = depth;
      this.markDirty(rec.id, false);
    }
  }

  list(): SessionRecord[] {
    return [...this.records.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string): SessionRecord | undefined {
    return this.records.get(id);
  }

  add(rec: SessionRecord): void {
    this.records.set(rec.id, rec);
    this.markDirty(rec.id, false);
  }

  delete(id: string): void {
    this.records.delete(id);
    const timer = this.timers.get(id);
    if (timer) clearTimeout(timer);
    this.timers.delete(id);
    for (const file of [this.fileOf(id), this.logFileOf(id)]) {
      try {
        rmSync(file, { force: true });
      } catch {
        // ignore
      }
    }
    this.onDelete?.(id);
  }

  /** 旧消息内容整体变化时整份重写消息日志（价格迁移；增量写盘只追加最后一条）。 */
  forceRewrite(id: string): void {
    const rec = this.records.get(id);
    if (!rec) return;
    this.onDirty?.(rec);
    this.persistFullSync(id, rec);
  }

  /** 标记需要写盘；bump 为 true 时更新 updatedAt（用户/助手消息、元数据变更）。 */
  markDirty(id: string, bump: boolean): void {
    const rec = this.records.get(id);
    if (!rec) return;
    if (bump) rec.updatedAt = Date.now();
    this.versions.set(id, (this.versions.get(id) ?? 0) + 1);
    const existing = this.timers.get(id);
    if (existing) clearTimeout(existing);
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id);
        void this.write(id);
      }, SAVE_DELAY_MS),
    );
    this.onDirty?.(rec);
  }

  /**
   * 立即落盘并 fsync：模型响应完成、工具结果落账、运行意图变化时调用。
   * 消息写入 <id>.jsonl 追加日志，元数据单独写小 JSON，避免每次整份重写。
   */
  saveNow(id: string): void {
    const rec = this.records.get(id);
    if (!rec) return;
    this.onDirty?.(rec);
    this.versions.set(id, (this.versions.get(id) ?? 0) + 1);
    const timer = this.timers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(id);
    }
    try {
      const state = this.persistState.get(id);
      if (!state) this.persistFullSync(id, rec);
      else this.persistIncrementalSync(id, rec, state);
    } catch (err) {
      console.error(`[tandem] 立即保存会话 ${id} 失败:`, (err as Error).message);
    }
  }

  async write(id: string): Promise<void> {
    const rec = this.records.get(id);
    if (!rec) return;
    if (this.saving.has(id)) {
      // 正在写，稍后再写一次，保证最后一次状态落盘
      this.markDirty(id, false);
      return;
    }
    this.saving.add(id);
    try {
      const state = this.persistState.get(id);
      if (!state) await this.persistFull(id, rec);
      else await this.persistIncremental(id, rec, state);
    } catch (err) {
      console.error(`[tandem] 保存会话 ${id} 失败:`, (err as Error).message);
    } finally {
      this.saving.delete(id);
    }
  }

  /** 进程退出时同步落盘所有待写会话。 */
  flush(): void {
    for (const [id, timer] of this.timers) {
      clearTimeout(timer);
      this.timers.delete(id);
      const rec = this.records.get(id);
      if (!rec) continue;
      try {
        const state = this.persistState.get(id);
        if (!state) this.persistFullSync(id, rec);
        else this.persistIncrementalSync(id, rec, state);
      } catch (err) {
        console.error(`[tandem] 退出时保存会话 ${id} 失败:`, (err as Error).message);
      }
    }
  }

  // ---------- 分段消息日志（<id>.jsonl，每行一批消息；同 id 后者覆盖前者） ----------

  private readMessageLog(id: string): SessionRecord['messages'] | undefined {
    let text: string;
    try {
      text = readFileSync(this.logFileOf(id), 'utf8');
    } catch {
      return undefined;
    }
    const messages: SessionRecord['messages'] = [];
    const index = new Map<string, number>();
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      // 快照行直接是一条消息，增量行是 { messages: [...] }
      const batch = parseMessageLogLine(line);
      for (const message of batch) {
        if (!message || typeof message !== 'object') continue;
        const item = message as SessionRecord['messages'][number];
        if (typeof item.id !== 'string') continue;
        const at = index.get(item.id);
        if (at === undefined) {
          index.set(item.id, messages.length);
          messages.push(item);
        } else {
          messages[at] = item;
        }
      }
    }
    return messages;
  }

  /**
   * 按偏移倒序读取消息日志，只读取需要的尾部/一页，避免为了取尾部扫整个文件。
   * beforeId 缺省时取尾部；给出时取它之前（不含）最近 limit 条消息，按时间顺序返回。
   * 日志缺失、损坏或找不到 beforeId（例如磁盘尚未追上内存）时返回 undefined，调用方回退到内存切片。
   */
  readMessagePage(
    id: string,
    options: { beforeId?: string; limit: number; maxBytes?: number },
  ): { messages: SessionRecord['messages']; hasEarlier: boolean } | undefined {
    if (!existsSync(this.logFileOf(id))) return undefined;
    const limit = Math.max(1, Math.min(Math.floor(options.limit) || 200, 5000));
    const maxBytes = options.maxBytes && options.maxBytes > 0 ? options.maxBytes : Number.POSITIVE_INFINITY;
    const messages: SessionRecord['messages'] = []; // 先按新→旧收集，最后反转
    const seen = new Set<string>();
    let bytes = 0;
    let hasEarlier = false;
    let foundBefore = !options.beforeId;

    const take = (message: SessionRecord['messages'][number]): boolean => {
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

    this.readLogLinesBackwards(id, (line) => {
      const batch = parseMessageLogLine(line);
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
  private readLogLinesBackwards(id: string, onLine: (line: string) => boolean): void {
    let fd: number;
    try {
      fd = openSync(this.logFileOf(id), 'r');
    } catch {
      return;
    }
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

  /** 元数据文件：不含消息正文，只有会话摘要/运行意图等小字段。 */
  private metaJson(rec: SessionRecord): string {
    return JSON.stringify({ ...rec, messages: [], messagesFormat: 'jsonl' }, null, 2);
  }

  private persistFullSync(id: string, rec: SessionRecord): void {
    const logFile = this.logFileOf(id);
    const logTmp = `${logFile}.${process.pid}.save.tmp`;
    const messages = rec.messages;
    const ids: string[] = [];
    const fingerprints: string[] = [];
    let bytes = 0;
    let payload = '';
    for (const message of messages) {
      const json = JSON.stringify(message);
      const line = `${json}\n`;
      payload += line;
      bytes += Buffer.byteLength(line);
      ids.push(message.id);
      fingerprints.push(fingerprintOf(json));
    }
    writeFileSyncFully(logTmp, payload);
    renameSync(logTmp, logFile);
    this.writeMetaSync(id, rec);
    this.persistState.set(id, { ids, fingerprints, snapshotBytes: bytes, appendedBytes: 0 });
    fsyncDir(path.dirname(logFile));
  }

  private persistIncrementalSync(id: string, rec: SessionRecord, state: PersistState): void {
    const plan = planPersist(rec.messages, state);
    if (plan.mode === 'full') {
      this.persistFullSync(id, rec);
      return;
    }
    if (plan.mode === 'append') {
      const line = appendBatch(rec.messages.slice(plan.from));
      appendSyncFully(this.logFileOf(id), line);
      state.appendedBytes += Buffer.byteLength(line);
    }
    trackPersisted(state, rec.messages, plan.from);
    this.writeMetaSync(id, rec);
    this.maybeCompactSync(id, rec, state);
  }

  private async persistFull(id: string, rec: SessionRecord): Promise<void> {
    const logFile = this.logFileOf(id);
    const logTmp = `${logFile}.${process.pid}.tmp`;
    const messages = rec.messages;
    const ids: string[] = [];
    const fingerprints: string[] = [];
    let bytes = 0;
    const lines = messages.map((message) => {
      const json = JSON.stringify(message);
      const line = `${json}\n`;
      bytes += Buffer.byteLength(line);
      ids.push(message.id);
      fingerprints.push(fingerprintOf(json));
      return line;
    });
    await writeFile(logTmp, lines.join(''), { encoding: 'utf8', mode: 0o600 });
    renameSync(logTmp, logFile);
    await this.writeMeta(id, rec);
    this.persistState.set(id, { ids, fingerprints, snapshotBytes: bytes, appendedBytes: 0 });
  }

  private async persistIncremental(
    id: string,
    rec: SessionRecord,
    state: PersistState,
  ): Promise<void> {
    const plan = planPersist(rec.messages, state);
    if (plan.mode === 'full') {
      await this.persistFull(id, rec);
      return;
    }
    if (plan.mode === 'append') {
      const line = appendBatch(rec.messages.slice(plan.from));
      await appendFile(this.logFileOf(id), line, { encoding: 'utf8', mode: 0o600 });
      state.appendedBytes += Buffer.byteLength(line);
    }
    trackPersisted(state, rec.messages, plan.from);
    await this.writeMeta(id, rec);
    if (this.shouldCompact(state)) await this.persistFull(id, rec);
  }

  private maybeCompactSync(id: string, rec: SessionRecord, state: PersistState): void {
    if (this.shouldCompact(state)) this.persistFullSync(id, rec);
  }

  /** 追加日志超过快照 1.5 倍且至少 8MB 时压实，避免日志无限增长。 */
  private shouldCompact(state: PersistState): boolean {
    return state.appendedBytes > Math.max(8 * 1024 * 1024, state.snapshotBytes * 1.5);
  }

  private writeMetaSync(id: string, rec: SessionRecord): void {
    const file = this.fileOf(id);
    const tmp = `${file}.${process.pid}.save.tmp`;
    writeFileSyncFully(tmp, this.metaJson(rec));
    renameSync(tmp, file);
  }

  private async writeMeta(id: string, rec: SessionRecord): Promise<void> {
    const file = this.fileOf(id);
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, this.metaJson(rec), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, file);
  }

  private stateOf(rec: SessionRecord): PersistState {
    let snapshotBytes = 0;
    try {
      snapshotBytes = statSync(this.logFileOf(rec.id)).size;
    } catch {
      // ignore
    }
    return {
      ids: rec.messages.map((message) => message.id),
      fingerprints: rec.messages.map((message) => fingerprintMessage(message)),
      snapshotBytes,
      appendedBytes: 0,
    };
  }

  private logFileOf(id: string): string {
    return this.fileOf(id).replace(/\.json$/, '.jsonl');
  }

  private fileOf(id: string): string {
    // id 由服务端生成（uuid），这里再兜底防路径穿越
    const safe = id.replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.dir, `${safe}.json`);
  }
}

/** 解析一行消息日志：快照行是一条消息，增量行是 { messages: [...] }。 */
function parseMessageLogLine(line: string): SessionRecord['messages'] {
  let parsed: { messages?: unknown } & Record<string, unknown>;
  try {
    parsed = JSON.parse(line) as { messages?: unknown } & Record<string, unknown>;
  } catch {
    return []; // 容忍崩溃导致的最后半行
  }
  if (Array.isArray(parsed.messages)) return parsed.messages as SessionRecord['messages'];
  if (typeof parsed.id === 'string' && typeof parsed.role === 'string') {
    return [parsed as unknown as SessionRecord['messages'][number]];
  }
  return [];
}

async function writeFileAtomic(tmp: string, data: string): Promise<void> {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(tmp, data, { encoding: 'utf8', mode: 0o600 });
}

/** 同步写临时文件并 fsync，保证内容真正落盘（rename 前调用）。 */
function writeFileSyncFully(file: string, data: string): void {
  const fd = openSync(file, 'w', 0o600);
  try {
    writeSync(fd, data, 0, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** 追加一小段并 fsync。 */
function appendSyncFully(file: string, data: string): void {
  const fd = openSync(file, 'a', 0o600);
  try {
    writeSync(fd, data, 0, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** 目录 fsync：让 rename 本身也持久化；部分平台（Windows）不支持，忽略错误。 */
function fsyncDir(dir: string): void {
  try {
    const fd = openSync(dir, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Windows / 特殊文件系统不支持目录 fsync
  }
}
