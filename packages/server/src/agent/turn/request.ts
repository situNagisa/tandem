// 一次模型请求的构建与发送：请求消息（打码、引用、裁剪旧工具结果）、占用估算、请求前自动压缩，
// 发送时的 Key 轮换、网络重试与「上下文超长」压缩后重发。
import { randomUUID } from 'node:crypto';
import type {
  ContentBlock,
  ContextBreakdown,
  BlockDelta,
  ContextSettings,
  InjectionSegment,
  Message,
} from '@tandem/protocol';
import type { TurnContext } from './context.js';
import type { RequestTarget } from './route.js';
import type { StepSignals } from './step.js';
import { streamChat } from '../../providers/index.js';
import { withNetworkRetry } from '../retry.js';
import { isContextLengthError } from '../../providers/http-error.js';
import { KeysExhaustedError } from '../../key-rotation.js';
import { autoCompactDue, cacheHitRateOf, estimateBreakdown, trimOldToolResults } from '../../context.js';
import { normalizeContextSettings } from '../../context-settings.js';
import { applyQuoteText } from '../../host/quotes.js';
import { redactMessages } from '../../redact.js';
import { compactLine } from '../../host/compaction.js';
import { broadcastMessageStart } from '../../host/commands.js';
import { setAssistantMessage } from '../../run-state.js';
import { noteInvalidOutput, routePlanPrompts } from '../../model-routing.js';
import { errorMessage } from '../../util/text.js';

export type StreamResult = Awaited<ReturnType<typeof streamChat>>;

/** 一次请求共用的消息、系统提示与占用估算；压缩后会就地重建。 */
export interface BuiltRequest {
  settings: ContextSettings;
  parts: InjectionSegment[];
  system: string;
  messages: Message[];
  estimate: ContextBreakdown;
}

/** 这一步的请求状态：占位消息、耗时、结果与本次用的 Key。 */
export interface RequestState {
  built: BuiltRequest;
  assistant: Message;
  requestStartedAt: number;
  firstTokenAt?: number;
  result?: StreamResult;
  usedKeyId?: string;
  keyErrors: Map<string, string>;
  contextRetryUsed: boolean;
}

/** 建请求消息并做请求前自动压缩；压缩成功后就地重建系统提示与占用估算。 */
export async function prepareRequest(ctx: TurnContext, target: RequestTarget): Promise<BuiltRequest> {
  const { host, rec, rt, abort } = ctx;
  const settings = normalizeContextSettings(host.config.context);
  const initial = host.buildSystemFor(rec, {
    allowTask: ctx.allowTask,
    hookContext: ctx.promptHookContext,
  });
  const system = withRoutePlan(ctx, initial.system);
  const messages = buildMessages(ctx, target, settings);
  const built: BuiltRequest = {
    settings,
    parts: initial.parts,
    system,
    messages,
    estimate: measureRequest(ctx, target, settings, system, messages),
  };

  // 请求前自动压缩：预计输入达到阈值时，把较早历史压成摘要，保留最近 N 轮原文
  if (
    settings.autoCompact &&
    ctx.autoCompacts < 2 &&
    autoCompactDue(
      built.estimate.usedTokens,
      ctx.autoCompacts === 0 ? rec.context?.usedTokens : undefined,
      built.estimate.contextWindow,
      settings,
    )
  ) {
    const compacted = await compactLine(host, rec, {
      model: target.model,
      keepTurns: settings.autoCompactKeepTurns,
      auto: true,
      ...(rec.longContext !== undefined ? { longContext: rec.longContext } : {}),
      signal: abort.signal,
    }).catch((err) => {
      if (!rt.interrupted && !abort.signal.aborted) {
        host.appendNotice(rec, `自动压缩失败，已按原上下文继续：${errorMessage(err)}`);
      }
      return undefined;
    });
    if (compacted) {
      ctx.autoCompacts += 1;
      // 压缩可能刚写入项目记忆，重建系统提示
      rebuildRequest(ctx, target, built);
    }
  }
  return built;
}

/** 落一条空的 assistant 占位并下发；请求内容排除它自己。 */
export function openRequest(ctx: TurnContext, target: RequestTarget, built: BuiltRequest): RequestState {
  const { host, rec } = ctx;
  const requestStartedAt = Date.now();
  const assistant: Message = {
    id: randomUUID(),
    role: 'assistant',
    content: [],
    createdAt: requestStartedAt,
    model: target.model,
  };
  rec.messages.push(assistant);
  broadcastMessageStart(host, rec, assistant);
  setAssistantMessage(host, rec, assistant.id);

  // 记录本轮实际注入的段落；变化时随 WS 推送，会话开头可展开查看
  host.recordInjections(rec, built.parts, ctx.turnMessageId);
  built.messages = buildMessages(ctx, target, built.settings, assistant.id);
  // 请求前估算各部分占用；拿到真实 usage 后再按比例校准
  built.estimate = measureRequest(ctx, target, built.settings, built.system, built.messages);
  host.setContext(rec, built.estimate, false);

  return {
    built,
    assistant,
    requestStartedAt,
    keyErrors: new Map(),
    contextRetryUsed: false,
  };
}

/**
 * 发一次请求（含同组多 Key 轮换、网络等待重试、「上下文超长」压缩后重发）。
 * `continue` 表示本轮应重新选账号/模型再请求；其余情况带着（可能没有的）结果继续。
 */
export async function sendRequest(
  ctx: TurnContext,
  target: RequestTarget,
  state: RequestState,
  step: StepSignals,
): Promise<'continue' | 'fallThrough'> {
  const { host, rec, rt, abort } = ctx;
  try {
    for (;;) {
      try {
        // 网络错误/超时全部失败后进入「等待网络」指数退避；每次重试重新挑 Key
        state.result = await withNetworkRetry(
          host,
          rec,
          step.signal,
          () => attemptAcrossKeys(ctx, target, state, step.signal),
          () => {
            // 重试前清空这一条 assistant 的流式内容并让客户端覆盖显示，成功时不重复输出
            state.assistant.content.length = 0;
            broadcastMessageStart(host, rec, state.assistant);
            setAssistantMessage(host, rec, state.assistant.id);
          },
        );
        return 'fallThrough';
      } catch (err) {
        // provider 报「上下文超长」：压缩历史后重试一次，而不是直接失败
        if (
          state.contextRetryUsed ||
          rt.interrupted ||
          abort.signal.aborted ||
          !isContextLengthError(err)
        ) {
          throw err;
        }
        state.contextRetryUsed = true;
        if (!(await compactBeforeRetry(ctx, target, state))) throw err;
      }
    }
  } catch (err) {
    return handleRequestError(ctx, target, state, err, step);
  }
}

async function attemptAcrossKeys(
  ctx: TurnContext,
  target: RequestTarget,
  state: RequestState,
  signal: AbortSignal,
): Promise<StreamResult> {
  const { host, rt, abort } = ctx;
  const { profileId, groupId, keyOptions } = target;
  state.keyErrors.clear();
  const attemptKeys = host.keyCandidates(profileId, groupId, keyOptions);
  if (attemptKeys.candidates.length === 0) {
    throw new KeysExhaustedError(
      host.keysUnavailableMessage(profileId, groupId) ?? '当前账号没有可用的 API Key',
    );
  }
  let attemptError: unknown;
  // 同组多 Key：按策略逐个尝试；仅在尚未输出任何 token 时透明重试
  for (const candidate of attemptKeys.candidates) {
    const started = { value: false };
    try {
      const attempt = await streamOnce(ctx, target, state, candidate, signal, started);
      host.markKeySuccess(profileId, groupId, candidate.keyId);
      state.usedKeyId = candidate.keyId;
      if (attempt.limitCorrected) ctx.limitCorrected = attempt.limitCorrected;
      return attempt;
    } catch (err) {
      attemptError = err;
      if (rt.interrupted || abort.signal.aborted) throw err;
      if (candidate.keyId && !started.value) state.keyErrors.set(candidate.keyId, errorMessage(err));
      // 已开始输出，或错误不属于 Key 级故障（400 等）：按原错误路径处理
      const retry = !started.value && host.markKeyFailure(profileId, groupId, candidate.keyId, err);
      if (!retry) throw err;
      state.assistant.content.length = 0;
    }
  }
  if (attemptError !== undefined) {
    const unavailable = host.keysUnavailableMessage(profileId, groupId, state.keyErrors);
    const status = (attemptError as { status?: unknown } | undefined)?.status;
    if (status === 429 || unavailable) {
      throw new KeysExhaustedError(unavailable ?? errorMessage(attemptError ?? '额度不足'));
    }
    throw attemptError;
  }
  throw new KeysExhaustedError(
    host.keysUnavailableMessage(profileId, groupId) ?? '当前账号没有可用的 API Key',
  );
}

async function streamOnce(
  ctx: TurnContext,
  target: RequestTarget,
  state: RequestState,
  candidate: { keyId?: string; profile: RequestTarget['profile'] },
  signal: AbortSignal,
  started: { value: boolean },
): Promise<StreamResult> {
  const { host, rec, redact } = ctx;
  return streamChat({
    profile: candidate.profile,
    ...(target.groupId ? { groupId: target.groupId } : {}),
    proxy: host.profileProxyFor(rec),
    onRateLimit: (info, reportedKeyId) =>
      host.recordKeyQuota(target.profileId, target.groupId, candidate.keyId ?? reportedKeyId, info),
    model: target.model,
    system: redact(state.built.system),
    messages: state.built.messages,
    tools: ctx.tools,
    blocks: state.assistant.content,
    signal,
    idleTimeoutSec: host.config.idleTimeoutSec ?? 180,
    maxOutputTokens: target.outputLimit.maxOutputTokens,
    effort: rec.effort,
    ...(rec.longContext !== undefined ? { longContext: rec.longContext } : {}),
    ...(target.retryCoolingKeys ? { includeCoolingKeys: true } : {}),
    onEffortDropped: (detail) => {
      ctx.effortDropped = detail || '上游未返回错误详情';
    },
    onBlockStart: (index, block) => {
      started.value = true;
      state.firstTokenAt ??= Date.now();
      broadcastDelta(ctx, state.assistant.id, index, { kind: 'block_start', block });
    },
    onText: (index, text) => {
      started.value = true;
      state.firstTokenAt ??= Date.now();
      broadcastDelta(ctx, state.assistant.id, index, { kind: 'text', text });
    },
    onToolInput: (index, partialJson) => {
      state.firstTokenAt ??= Date.now();
      broadcastDelta(ctx, state.assistant.id, index, { kind: 'tool_input', partialJson });
    },
  });
}

function broadcastDelta(
  ctx: TurnContext,
  messageId: string,
  index: number,
  delta: BlockDelta,
): void {
  ctx.host.hub.broadcastSession(ctx.rec.id, {
    type: 'block_delta',
    sessionId: ctx.rec.id,
    messageId,
    index,
    delta,
  });
}

/** 上下文超长：压掉占位消息之前的历史，重建请求；返回是否压缩成功。 */
async function compactBeforeRetry(
  ctx: TurnContext,
  target: RequestTarget,
  state: RequestState,
): Promise<boolean> {
  const { host, rec, abort } = ctx;
  const { assistant, built } = state;
  // 进行中的 assistant 占位留在压缩结果之后，只压缩它之前的历史。
  const index = rec.messages.findIndex((m) => m.id === assistant.id);
  const previous = index > 0 ? rec.messages[index - 1] : undefined;
  const compacted = previous
    ? await compactLine(host, rec, {
        model: target.model,
        keepTurns: built.settings.autoCompactKeepTurns,
        auto: true,
        force: true,
        upToMessageId: previous.id,
        ...(rec.longContext !== undefined ? { longContext: rec.longContext } : {}),
        signal: abort.signal,
      }).catch(() => undefined)
    : undefined;
  if (!compacted) return false;
  ctx.autoCompacts += 1;
  assistant.content.length = 0;
  rebuildRequest(ctx, target, built, assistant.id);
  host.recordInjections(rec, built.parts, ctx.turnMessageId);
  host.setContext(rec, built.estimate, false);
  broadcastMessageStart(host, rec, assistant);
  setAssistantMessage(host, rec, assistant.id);
  return true;
}

async function handleRequestError(
  ctx: TurnContext,
  target: RequestTarget,
  state: RequestState,
  err: unknown,
  step: StepSignals,
): Promise<'continue' | 'fallThrough'> {
  const { host, rec, rt, abort } = ctx;
  const { assistant } = state;
  const { profileId, groupId } = target;
  const exhausted =
    err instanceof KeysExhaustedError ||
    (!!host.keysUnavailableMessage(profileId, groupId) &&
      (err as { status?: unknown } | undefined)?.status === 429);
  if (!rt.interrupted && !abort.signal.aborted && exhausted) {
    // 请求失败前未产生任何输出：移除空 assistant 占位，交接到备用分组后重新请求
    const index = rec.messages.findIndex((m) => m.id === assistant.id);
    if (index >= 0 && assistant.content.length === 0) {
      rec.messages.splice(index, 1);
      host.store.markDirty(rec.id, true);
      host.broadcastSnapshot(rec);
    }
    assistant.content.length = 0;
    // 自动路由：先给其他候选一次机会（失败 Key 已进入冷却），再走交接
    if (rec.autoRoute && target.routed && ctx.handoffs === 0) {
      ctx.handoffs += 1;
      return 'continue';
    }
    // 交接次数用完（含用户选过「继续使用当前分组」后的重试）：按上游错误结束本轮，
    // 不再无限重试同一个已耗尽的 Key
    if (ctx.handoffs >= 3) {
      ctx.reason = 'error';
      ctx.errorText = errorMessage(err);
    } else {
      const outcome = await host.triggerHandoff(rec, 'ratelimit', abort.signal);
      ctx.handoffs += 1;
      if (outcome === 'continue') return 'continue';
      ctx.reason = 'interrupted';
    }
  } else if (step.cancelled()) {
  } else if (rt.interrupted || abort.signal.aborted) ctx.reason = 'interrupted';
  else {
    ctx.reason = 'error';
    if (rec.autoRoute && err instanceof SyntaxError) {
      noteInvalidOutput(rec);
      ctx.turnHadToolFailure = true;
    }
    ctx.errorText = errorMessage(err);
  }
  return 'fallThrough';
}

function rebuildRequest(
  ctx: TurnContext,
  target: RequestTarget,
  built: BuiltRequest,
  excludeId?: string,
): void {
  const initial = ctx.host.buildSystemFor(ctx.rec, {
    allowTask: ctx.allowTask,
    hookContext: ctx.promptHookContext,
  });
  built.parts = initial.parts;
  built.system = withRoutePlan(ctx, initial.system);
  built.messages = buildMessages(ctx, target, built.settings, excludeId);
  built.estimate = measureRequest(ctx, target, built.settings, built.system, built.messages);
}

// 发给模型前统一打码：既防止用户粘贴的值再次上行，也让上下文占用里的预览不含明文
function buildMessages(
  ctx: TurnContext,
  target: RequestTarget,
  settings: ContextSettings,
  excludeId?: string,
): Message[] {
  return redactMessages(
    applyQuoteText(
      trimOldToolResults(
        requestHistory(ctx.rec.messages.filter((m) => !m.notice && m.id !== excludeId)),
        settings,
      ).messages,
    ),
    ctx.redact,
  );
}

function measureRequest(
  ctx: TurnContext,
  target: RequestTarget,
  settings: ContextSettings,
  system: string,
  messages: Message[],
): ContextBreakdown {
  const { host, rec } = ctx;
  const autoCompactMeta = {
    enabled: settings.autoCompact,
    threshold: settings.autoCompactThreshold,
  };
  return estimateBreakdown({
    model: target.model,
    system,
    tools: ctx.tools,
    messages,
    cwd: rec.cwd,
    cacheHitRate: cacheHitRateOf(rec.usage),
    providerKind: target.profile.kind,
    capabilityOverrides: target.profile.modelCapabilities,
    longContext: rec.longContext,
    autoCompact: autoCompactMeta,
    ...(ctx.allowTask
      ? {
          agents: host.subagentPresets
            .list(rec.cwd)
            .map((preset) => ({ name: preset.name, description: preset.description })),
        }
      : {}),
  });
}

function withRoutePlan(ctx: TurnContext, text: string): string {
  const plan = ctx.routePlan;
  return plan?.mode === 'division' ? `${text}\n\n${routePlanPrompts(plan).join('\n\n')}` : text;
}

/** 合并请求用的历史：待送达的插队消息不进请求（送达后才带上）。 */
function requestHistory(messages: Message[]): Message[] {
  return messages.filter((message) => message.delivery !== 'pending-steer');
}
