// 消息入口、回合调度、中断、排队与 /compact。
import { randomUUID } from 'node:crypto';
import type {
  ContentBlock,
  ConversationQuote,
  Message,
  PendingSend,
  PendingSends,
  Todo,
  TurnRouteOverride,
  Usage,
} from '@tandem/protocol';
import { BUILTIN_NAMES, findCommandBody, parseSlashCommand } from '../agent/commands.js';
import { runTurn, type TurnResult } from '../agent/loop.js';
import { estimateTokens } from '../context.js';
import { planTurnRoute, routePlanInjection, routePlanText } from '../model-routing.js';
import { completeText } from '../providers/index.js';
import { costOf, priceForModel } from '../usage.js';
import { errorMessage } from '../util/text.js';
import type { QueuedUserInput, SessionRecord, SessionRuntime } from '../types.js';
import type { Host } from '../host.js';
import { compactHistory } from './compaction.js';
import { cleanTitle, isContentBlock, rememberTextOf } from './helpers.js';

/** 本轮结束后这段窗口内发出的消息仍按插队 / 排队处理（用户按下时模型还在收尾）。 */
const STEER_SETTLE_MS = 150;

export function ensureRuntime(host: Host, id: string): SessionRuntime {
  let rt = host.runtimes.get(id);
  if (!rt) {
    rt = {
      running: false,
      interrupted: false,
      draining: false,
      // 重建 Host 后从会话记录恢复待送达的排队消息（刷新页面 / 重启后仍在）。
      queue: cloneQueue(host.store.get(id)?.pendingQueue ?? []),
      pending: new Map(),
      deleted: false,
    };
    host.runtimes.set(id, rt);
  }
  return rt;
}

function cloneQueue(queue: QueuedUserInput[]): QueuedUserInput[] {
  return JSON.parse(JSON.stringify(queue)) as QueuedUserInput[];
}

/** 排队消息落盘：不在 rec.messages 里，只随会话记录保存。 */
function persistQueue(host: Host, rec: SessionRecord, rt: SessionRuntime): void {
  if (rt.queue.length > 0) rec.pendingQueue = cloneQueue(rt.queue);
  else delete rec.pendingQueue;
  host.store.markDirty(rec.id, true);
}

function pendingEntryOf(item: QueuedUserInput | Message): PendingSend {
  return {
    id: item.id,
    content: item.content,
    ...(item.quotes?.length ? { quotes: item.quotes } : {}),
    createdAt: item.createdAt,
  };
}

/** 待送达的插队 / 排队消息；插队条目直接来自对话末尾仍标记 pending-steer 的用户消息。 */
export function pendingOf(host: Host, sessionId: string): PendingSends {
  const rec = host.store.get(sessionId);
  if (!rec) return { steer: [], queued: [] };
  const steer = rec.messages
    .filter((message) => message.role === 'user' && message.delivery === 'pending-steer')
    .map(pendingEntryOf);
  const rt = host.runtimes.get(sessionId);
  const queued = (rt?.queue ?? rec.pendingQueue ?? []).map(pendingEntryOf);
  return { steer, queued };
}

/** 待送达消息变化时推给客户端（气泡下的操作与队列条随服务端状态同步）。 */
function broadcastPending(host: Host, rec: SessionRecord): void {
  host.hub.broadcastSession(rec.id, {
    type: 'pending',
    sessionId: rec.id,
    pending: pendingOf(host, rec.id),
  });
}

/** 以 / 开头的命令与 #记住 记忆指令不插队，只能作为排队消息处理（CONV-17）。 */
function queuesOnly(host: Host, rec: SessionRecord, content: ContentBlock[]): boolean {
  if (rememberTextOf(content) !== undefined) return true;
  const first = content[0];
  if (content.length !== 1 || first?.type !== 'text' || !first.text.trim().startsWith('/')) return false;
  const cmd = parseSlashCommand(first.text);
  return (
    !!cmd &&
    (BUILTIN_NAMES.has(cmd.name) ||
      findCommandBody(cmd.name, rec.cwd) !== undefined ||
      host.skills.list(rec.cwd).some((skill) => skill.name === cmd.name))
  );
}

export interface SendOptions {
  /** 运行中发送：缺省为插队（界面 Enter），'queue' 为排队（界面 Ctrl+Enter）。 */
  mode?: 'steer' | 'queue';
}

export async function send(
  host: Host,
  sessionId: string,
  content: ContentBlock[],
  route?: TurnRouteOverride,
  quotes?: ConversationQuote[],
  options: SendOptions = {},
): Promise<void> {
  const rec = host.store.get(sessionId);
  if (!rec) throw new Error('会话不存在');
  const rt = host.ensureRuntime(sessionId);
  if (rt.deleted) return;
  const blocks = Array.isArray(content) ? content.filter(isContentBlock) : [];
  const quoted = sanitizeQuotes(quotes);
  if (blocks.length === 0 && quoted.length === 0) throw new Error('消息不能为空');
  // 运行中发送：一次性覆盖只对立即发送的消息生效。
  // 用户按下发送时模型可能刚好收尾（本轮已结束）：极短窗口内仍按插队 / 排队处理，
  // 待送达后立刻发出——否则同一动作会因毫秒级时序差而走出不同语义。
  const settling =
    !rt.running && rt.lastTurnEndAt !== undefined && Date.now() - rt.lastTurnEndAt < STEER_SETTLE_MS;
  if (rt.running || rt.draining || settling) {
    // draining 但不在某一轮里（两条排队消息之间）：没有正在进行的这一步，也只能排队
    if (options.mode === 'queue' || (!rt.running && rt.draining) || queuesOnly(host, rec, blocks)) {
      // 排队消息：只进队列，本轮（含工具循环）结束后各自成一轮发出
      rt.queue.push({
        id: randomUUID(),
        content: blocks,
        ...(quoted.length ? { quotes: quoted } : {}),
        createdAt: Date.now(),
      });
      persistQueue(host, rec, rt);
      broadcastPending(host, rec);
      if (!rt.running && !rt.draining) await host.drainQueue(sessionId);
      return;
    }
    // 插队消息：立刻显示为对话末尾的用户气泡，本步结束后送达（不打断正在进行的请求与工具）
    const message: Message = {
      id: randomUUID(),
      role: 'user',
      content: blocks,
      ...(quoted.length ? { quotes: quoted } : {}),
      createdAt: Date.now(),
      delivery: 'pending-steer',
    };
    rec.messages.push(message);
    host.hub.broadcastSession(rec.id, { type: 'message_start', sessionId: rec.id, message });
    host.hub.broadcastSession(rec.id, { type: 'message_end', sessionId: rec.id, message });
    host.store.markDirty(rec.id, true);
    host.broadcastSummary(rec);
    broadcastPending(host, rec);
    // 本轮已经收尾：待送达的插队消息作为新一轮立刻发出
    if (!rt.running && !rt.draining) await host.drainQueue(sessionId);
    return;
  }
  await host.handleUserContent(rec, blocks, route, quoted);
}

function sanitizeQuotes(quotes: ConversationQuote[] | undefined): ConversationQuote[] {
  if (!Array.isArray(quotes)) return [];
  return quotes
    .filter((quote): quote is ConversationQuote => !!quote && typeof quote.text === 'string')
    .map((quote) => {
      const text = quote.text.trim();
      const reply = typeof quote.reply === 'string' ? quote.reply.trim() : '';
      return { text, ...(reply ? { reply } : {}) };
    })
    .filter((quote) => quote.text.length > 0);
}

export async function handleUserContent(
  host: Host,
  rec: SessionRecord,
  content: ContentBlock[],
  route?: TurnRouteOverride,
  quotes?: ConversationQuote[],
  options: { delivery?: Message['delivery'] } = {},
): Promise<void> {
  // #记住…：直接写入项目记忆，不发给模型
  const remembered = rememberTextOf(content);
  if (remembered !== undefined) {
    if (!remembered) {
      host.appendNotice(rec, '用法：#记住 <要长期保留的项目事实或约定>');
      return;
    }
    try {
      const file = host.memory.add(rec.cwd, remembered);
      host.appendNotice(rec, `已记住（${file.name} · ${file.entries} 条）：${remembered}`);
    } catch (err) {
      host.appendNotice(rec, `写入项目记忆失败：${errorMessage(err)}`);
    }
    return;
  }
  const first = content[0];
  if (content.length === 1 && first?.type === 'text' && first.text.trim().startsWith('/')) {
    const cmd = parseSlashCommand(first.text);
    // 只把已知命令当命令；以 / 开头的普通路径仍按普通消息处理
    if (
      cmd &&
      (BUILTIN_NAMES.has(cmd.name) ||
        findCommandBody(cmd.name, rec.cwd) !== undefined ||
        host.skills.list(rec.cwd).some((skill) => skill.name === cmd.name))
    ) {
      if (await host.handleCommand(rec, cmd)) return;
    }
  }
  await host.sendToModel(rec, content, route, quotes, options);
}

/**
 * 用户消息的输入估算：按本轮实际输入（文本 + 图片）计，金额按当前模型单价折算。
 * 这是「这条输入大概花了多少」的展示值，不计入会话总用量（总用量以 assistant 请求为准）。
 */
export function estimateUserUsage(
  host: Host,
  rec: SessionRecord,
  content: ContentBlock[],
): Usage | undefined {
  let text = '';
  let images = 0;
  for (const block of content) {
    if (block.type === 'text') text += block.text;
    else if (block.type === 'image') images += 1;
  }
  const inputTokens = estimateTokens(text) + images * 1_200;
  if (inputTokens <= 0) return undefined;
  const price = priceForModel(host.profileFor(rec.profileId, rec.groupId), rec.model);
  const costUsd = price ? costOf(price, inputTokens, 0) : undefined;
  return {
    inputTokens,
    outputTokens: 0,
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

export async function sendToModel(
  host: Host,
  rec: SessionRecord,
  content: ContentBlock[],
  route?: TurnRouteOverride,
  quotes?: ConversationQuote[],
  options: { delivery?: Message['delivery'] } = {},
): Promise<void> {
  // 用户主动发新消息：取消尚未处理的交接卡/等待计时器，按新回合继续
  if (rec.handoff && rec.handoff.status !== 'done') host.cancelHandoff(rec);
  const text = content
    .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .replace(/\s+/g, ' ')
    .trim();
  const rt = host.ensureRuntime(rec.id);

  // UserPromptSubmit：可阻止消息，stdout/JSON 作为下一轮系统提示的附加上下文
  if (text) {
    const hookResult = await host.runHooks(rec, host.hooks.entriesForRun(rec.cwd), 'UserPromptSubmit', {
      prompt: text,
    });
    if (hookResult.blocked) {
      host.appendLocalAssistant(
        rec,
        `用户消息被 Hook 阻止：\n${hookResult.feedback.join('\n') || '（Hook 没有给出原因）'}`,
      );
      return;
    }
    if (hookResult.contexts.length > 0) {
      rt.pendingHookContext = hookResult.contexts.join('\n\n');
    }
  }

  // 首条用户消息且标题仍是默认值时，先截取正文做兜底标题，再异步让模型生成更短的标题
  const isFirstUserMessage = !rec.messages.some((m) => m.role === 'user');
  const titleSeed = text || (quotes?.[0]?.text ?? '');
  const needsTitle = (!rec.title || rec.title === '新会话') && !!titleSeed;
  if (needsTitle) rec.title = titleSeed.slice(0, 30);
  const userUsage = estimateUserUsage(host, rec, content);
  const message: Message = {
    id: randomUUID(),
    role: 'user',
    content,
    ...(quotes?.length ? { quotes } : {}),
    createdAt: Date.now(),
    ...(options.delivery ? { delivery: options.delivery } : {}),
    ...(userUsage ? { usage: userUsage } : {}),
  };
  rec.messages.push(message);
  // 每轮开始创建检查点：本轮 Write/Edit 执行前把原文件快照进去
  rt.checkpoint = host.checkpoints.create(rec.id, message.id);
  host.hub.broadcastSession(rec.id, {
    type: 'message_start',
    sessionId: rec.id,
    message,
  });
  host.hub.broadcastSession(rec.id, {
    type: 'message_end',
    sessionId: rec.id,
    message,
  });
  host.store.markDirty(rec.id, true);
  host.broadcastSummary(rec);
  // 分工×取向：一次性覆盖只作用于本轮；规则分类（零模型调用）后，提示行先插入，再开始本轮。
  let result: TurnResult;
  rt.turnRoute = route;
  try {
    const routePlan = text ? planTurnRoute(host, rec, { text }) : undefined;
    if (routePlan) {
      // 提示行展开看到的就是本轮实际注入的文本（反馈1323#03）。
      const injected = routePlanInjection(host, rec, routePlan, text);
      if (injected.length) routePlan.injected = injected;
      rec.lastRoutePlan = { plan: routePlan, text };
      host.appendNotice(rec, routePlanText(routePlan), undefined, routePlan);
    }
    result = await runTurn(host, rec, {
      ...(routePlan ? { routePlan } : {}),
      allowTask: routePlan?.mode === 'division',
    });
  } finally {
    rt.turnRoute = undefined;
  }
  if (rec.board) host.boards.noteTurn(rec.id, result);
  // 主会话回合结束写入收件箱（子代理只把结果回传父会话，不单独提醒；评测内部会话不打扰）。
  // 看板卡片也只进历史聚合、不计未读（silent），否则「最近」会长期停在「回合进行中」。
  if ((rec.depth ?? 0) === 0 && !rec.evalRun) {
    host.pushInbox(
      host.inbox.recordTurnEnd(rec.id, rec.title, result.reason, result.error, {
        ...(result.turnMessageId ? { messageId: result.turnMessageId } : {}),
        ...(rec.board ? { silent: true } : {}),
      }),
    );
  }
  if (needsTitle && isFirstUserMessage) void host.autoTitle(rec, text, rec.title);
}

/** 交接后继续当前回合（切换完成 / 等待重置到点 / 用户选择继续使用当前分组）。 */
export async function resumeAfterHandoff(
  host: Host,
  rec: SessionRecord,
  kind: 'switch' | 'wait' | 'continue',
): Promise<void> {
  const rt = host.ensureRuntime(rec.id);
  if (rt.running || rt.draining || rt.deleted) return;
  const state = rec.handoff;
  if (!state) return;
  if (state.status !== 'done' && state.status !== 'switching') {
    state.status = 'done';
    state.resolvedAt = Date.now();
    rec.handoff = { ...state };
    host.store.markDirty(rec.id, true);
    host.broadcastSummary(rec);
  }
  if (kind === 'wait') host.appendNotice(rec, '额度已重置，继续运行');
  const turnMessageId = lastUserTurnMessageId(rec);
  const result = await runTurn(host, rec, {
    ...(turnMessageId ? { turnMessageId } : {}),
  });
  if (rec.board) host.boards.noteTurn(rec.id, result);
  if ((rec.depth ?? 0) === 0 && !rec.evalRun) {
    host.pushInbox(
      host.inbox.recordTurnEnd(rec.id, rec.title, result.reason, result.error, {
        ...(result.turnMessageId ? { messageId: result.turnMessageId } : {}),
        ...(rec.board ? { silent: true } : {}),
      }),
    );
  }
}

function lastUserTurnMessageId(rec: SessionRecord): string | undefined {
  for (let i = rec.messages.length - 1; i >= 0; i--) {
    const message = rec.messages[i]!;
    if (message.role !== 'user' || message.summary) continue;
    if (message.content.some((block) => block.type !== 'tool_result')) return message.id;
  }
  return undefined;
}

export async function autoTitle(host: Host, rec: SessionRecord, firstText: string, baseTitle: string): Promise<void> {
  const titleKey = host.keyCandidates(rec.profileId, rec.groupId).candidates[0];
  const profile = titleKey?.profile ?? host.profileFor(rec.profileId, rec.groupId);
  const model = rec.model || profile?.defaultModel || '';
  if ((!profile?.apiKey && !profile?.proxied) || !model) return;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    const raw = await completeText({
      profile,
      ...(rec.groupId ? { groupId: rec.groupId } : {}),
      proxy: host.profileProxyFor(rec),
      model,
      system: '你是会话标题生成器。只输出标题本身，不要解释、不要引号、不要标点。',
      prompt: host.promptTemplates.render(
        'autoTitle',
        { text: firstText.slice(0, 2000) },
        rec.cwd,
      ),
      maxTokens: 200,
      signal: controller.signal,
    });
    host.markKeySuccess(rec.profileId, rec.groupId, titleKey?.keyId);
    const title = cleanTitle(raw);
    if (!title || rec.title !== baseTitle) return;
    rec.title = title;
    host.store.markDirty(rec.id, false);
    host.broadcastSummary(rec);
  } catch (err) {
    host.markKeyFailure(rec.profileId, rec.groupId, titleKey?.keyId, err);
    // 生成失败不打扰用户，保留截取正文的兜底标题
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 这一步已结束、下一次请求之前送达插队消息：气泡标记为已送达并并入本轮，
 * 下一次请求按顺序带上它们（CONV-10）；模型的下一次请求据此调整。
 */
export function deliverSteerMessages(host: Host, rec: SessionRecord): void {
  const pending = rec.messages.filter(
    (message) => message.role === 'user' && message.delivery === 'pending-steer',
  );
  if (pending.length === 0) return;
  for (const message of pending) {
    message.delivery = 'steered';
    message.inTurn = true;
  }
  for (const message of pending) {
    host.hub.broadcastSession(rec.id, { type: 'message_end', sessionId: rec.id, message });
  }
  // 送达后在对话流里留一行状态（与气泡上的「已插队」互补，说明这一步已交给模型）
  host.appendNotice(rec, '插队已送达');
  host.store.markDirty(rec.id, true);
  host.broadcastSummary(rec);
  broadcastPending(host, rec);
}

/** 本轮正好结束时把一条待送达的插队消息作为新一轮发出（先于排队消息，CONV-14）。 */
async function deliverSteerAsTurn(host: Host, rec: SessionRecord, message: Message): Promise<void> {
  const index = rec.messages.indexOf(message);
  if (index >= 0) rec.messages.splice(index, 1);
  host.hub.broadcastSession(rec.id, { type: 'message_removed', sessionId: rec.id, messageId: message.id });
  host.store.markDirty(rec.id, true);
  broadcastPending(host, rec);
  await host.handleUserContent(rec, message.content, undefined, message.quotes, { delivery: 'steered' });
}

/**
 * 依次发出待送达消息：先「立即发送」取出的那条，再插队消息（各自成一轮），最后排队消息。
 * 每条都等上一条那一轮结束再发。
 */
export async function drainQueue(host: Host, sessionId: string): Promise<void> {
  const rec = host.store.get(sessionId);
  if (!rec) return;
  const rt = host.ensureRuntime(sessionId);
  if (rt.running || rt.draining || rt.deleted) return;
  rt.draining = true;
  try {
    for (;;) {
      if (rt.deleted) break;
      const priority = rt.priority;
      if (priority) {
        rt.priority = undefined;
        await host.handleUserContent(rec, priority.content, undefined, priority.quotes);
        continue;
      }
      const steer = rec.messages.find(
        (message) => message.role === 'user' && message.delivery === 'pending-steer',
      );
      if (steer) {
        await deliverSteerAsTurn(host, rec, steer);
        continue;
      }
      if (rt.queue.length === 0) break;
      const next = rt.queue.shift()!;
      persistQueue(host, rec, rt);
      broadcastPending(host, rec);
      await host.handleUserContent(rec, next.content, undefined, next.quotes);
    }
  } finally {
    rt.draining = false;
  }
}

/** 取消一条待送达消息（取消并编辑 / 编辑 / 删除共用），返回内容供回填输入框。 */
export async function removePending(
  host: Host,
  sessionId: string,
  pendingId: string,
): Promise<PendingSend | undefined> {
  const rec = host.store.get(sessionId);
  if (!rec) return undefined;
  const rt = host.ensureRuntime(sessionId);
  const index = rec.messages.findIndex(
    (message) => message.id === pendingId && message.role === 'user' && message.delivery === 'pending-steer',
  );
  if (index >= 0) {
    const [message] = rec.messages.splice(index, 1);
    host.hub.broadcastSession(rec.id, { type: 'message_removed', sessionId: rec.id, messageId: message.id });
    host.store.markDirty(rec.id, true);
    host.broadcastSummary(rec);
    broadcastPending(host, rec);
    return pendingEntryOf(message);
  }
  if (rt.priority?.id === pendingId) {
    const item = rt.priority;
    rt.priority = undefined;
    broadcastPending(host, rec);
    return pendingEntryOf(item);
  }
  const queueIndex = rt.queue.findIndex((item) => item.id === pendingId);
  if (queueIndex < 0) return undefined;
  const [item] = rt.queue.splice(queueIndex, 1);
  persistQueue(host, rec, rt);
  broadcastPending(host, rec);
  return pendingEntryOf(item);
}

/**
 * 立即插队 / 立即发送：中断当前这一步（模型输出或工具执行，已产生内容保留），
 * 随即送达待送达的插队消息并在同一轮继续；排队条目则中断本轮、作为新的一轮立刻发出。
 */
export async function sendPendingNow(host: Host, sessionId: string, pendingId: string): Promise<void> {
  const rec = host.store.get(sessionId);
  if (!rec) return;
  const rt = host.ensureRuntime(sessionId);
  const steer = rec.messages.some(
    (message) => message.id === pendingId && message.role === 'user' && message.delivery === 'pending-steer',
  );
  if (steer) {
    console.log('[dbg-spn]', { running: rt.running, interrupted: rt.interrupted, stepAbort: !!rt.stepAbort });
    if (rt.running && !rt.interrupted) {
      rt.steerRequested = true;
      rt.stepAbort?.abort();
      return;
    }
    await host.drainQueue(sessionId);
    return;
  }
  if (rt.priority?.id === pendingId) return;
  const queueIndex = rt.queue.findIndex((item) => item.id === pendingId);
  if (queueIndex < 0) return;
  const [item] = rt.queue.splice(queueIndex, 1);
  persistQueue(host, rec, rt);
  broadcastPending(host, rec);
  if (rt.running) {
    // 先排队、再中断本轮：本轮结束后 drainQueue 优先发出这一条，其余排队消息仍按序。
    rt.priority = item;
    host.interrupt(sessionId);
    return;
  }
  await host.handleUserContent(rec, item.content, undefined, item.quotes);
  void host.drainQueue(sessionId);
}

/** 中断当前一轮；待送达的插队与排队消息保留，随后先发插队、再发排队（CONV-18）。 */
export function interrupt(host: Host, sessionId: string): void {
  // 先级联中断子代理会话，再中断主会话
  for (const child of host.store.list()) {
    if (child.parentId !== sessionId) continue;
    const childRt = host.runtimes.get(child.id);
    if (childRt?.running) host.interrupt(child.id);
  }
  const rt = host.runtimes.get(sessionId);
  if (!rt) return;
  if (!rt.running) return;
  rt.interrupted = true;
  rt.abort?.abort();
  // 拒绝所有待审批请求，让工具循环尽快退出
  for (const pending of [...rt.pending.values()]) pending.resolve('deny');
}

export function updateTodos(host: Host, rec: SessionRecord, todos: Todo[]): void {
  rec.todos = todos;
  host.store.markDirty(rec.id, true);
  host.hub.broadcastSession(rec.id, {
    type: 'todos',
    sessionId: rec.id,
    todos,
  });
  host.broadcastSummary(rec);
}

export async function compactSession(host: Host, rec: SessionRecord): Promise<void> {
  const rt = host.ensureRuntime(rec.id);
  if (rt.running) return;
  rt.running = true;
  rt.interrupted = false;
  const abort = new AbortController();
  rt.abort = abort;
  let failed: string | undefined;

  try {
    host.setStatus(rec, 'running');
    const selection = host.keyCandidates(rec.profileId, rec.groupId);
    const profile = selection.candidates[0]?.profile ?? host.profileFor(rec.profileId, rec.groupId);
    if (!profile?.apiKey && !profile?.proxied) {
      throw new Error(
        host.keysUnavailableMessage(rec.profileId, rec.groupId) ?? '当前账号未配置 API Key',
      );
    }
    const model = rec.model || profile.defaultModel;
    if (!model) throw new Error('当前账号没有配置模型');
    host.assertBudget(rec, model);
    if (rec.messages.length === 0) {
      host.appendLocalAssistant(rec, '当前没有可压缩的对话。');
      return;
    }

    // 手动 /compact 压缩全部历史；提示词与自动压缩共用注册表里的 compact 一条
    const compacted = await compactHistory(host, rec, rec.messages, {
      model,
      keepTurns: 0,
      auto: false,
      ...(rec.longContext !== undefined ? { longContext: rec.longContext } : {}),
      signal: abort.signal,
    });
    if (!compacted) throw new Error('当前没有可压缩的对话。');
    rec.messages = compacted.messages;
    host.observeBudgets(rec);
    host.store.markDirty(rec.id, true);
    host.broadcastSummary(rec);
    host.broadcastSnapshot(rec);
  } catch (err) {
    failed = abort.signal.aborted ? '用户中断' : errorMessage(err);
  } finally {
    rt.running = false;
    rt.abort = undefined;
    host.setStatus(rec, failed && failed !== '用户中断' ? 'error' : 'idle');
    host.store.markDirty(rec.id, true);
    host.hub.broadcastSession(rec.id, {
      type: 'turn_end',
      sessionId: rec.id,
      reason: failed ? (failed === '用户中断' ? 'interrupted' : 'error') : 'done',
      ...(failed && failed !== '用户中断' ? { error: failed } : {}),
    });
    host.pushInbox(
      host.inbox.recordTurnEnd(
        rec.id,
        rec.title,
        failed ? (failed === '用户中断' ? 'interrupted' : 'error') : 'done',
        failed && failed !== '用户中断' ? failed : undefined,
        rec.board ? { silent: true } : undefined,
      ),
    );
    if (failed) {
      host.hub.broadcastSession(rec.id, { type: 'error', message: failed });
    }
    host.broadcastSummary(rec);
    void host.drainQueue(rec.id);
    void host.refreshEnv(rec.id);
  }
}
