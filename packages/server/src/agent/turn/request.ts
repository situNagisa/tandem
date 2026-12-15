// 一次模型请求的发送：同组多 Key 轮换、网络重试、「上下文超长」压缩后重发，
// 以及请求失败后的交接与收束。
import { streamChat } from '../../providers/index.js';
import { effortProtocolFor, effortsFor } from '../../model/index.js';
import type { BlockDelta } from '@tandem/protocol';
import type { TurnContext } from './context.js';
import type { RequestTarget } from './route.js';
import type { StepSignals } from './step.js';
import { type RequestState, type StreamResult, applyMessages, applySystem } from './request-build.js';
import { withNetworkRetry } from '../retry.js';
import { isContextLengthError } from '../../providers/http-error.js';
import { KeysExhaustedError } from '../../key-rotation.js';
import { noAvailableKeysError } from './keys.js';
import { EFFORT_DROP_NO_DETAIL } from './notices.js';
import { compactLine } from '../../host/compaction.js';
import { broadcastMessageStart } from '../../host/commands.js';
import { setAssistantMessage } from '../../run-state.js';
import { noteInvalidOutput } from '../../model-routing.js';
import { errorMessage } from '../../util/text.js';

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
        const retried = await compactBeforeRetry(ctx, target, state);
        if (!retried.retried) {
          throw new Error(
            `上下文超长，自动压缩失败：${retried.reason}。原始错误：${errorMessage(err)}（会话 ${ctx.rec.id}）`,
          );
        }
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
    throw noAvailableKeysError(host, ctx.rec, profileId, groupId);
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
      throw new KeysExhaustedError(unavailable !== undefined ? unavailable : errorMessage(attemptError));
    }
    throw attemptError;
  }
  throw noAvailableKeysError(host, ctx.rec, profileId, groupId);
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
  // 预设与官方模型表都没有档位时，会话选的档位要对照上游模型列表声明的档位才发（MODEL-27/32）。
  const protocol = effortProtocolFor(candidate.profile.kind);
  const upstreamEfforts =
    rec.effort && protocol && effortsFor(target.model, protocol).levels.length === 0
      ? (await host.modelCapabilities(target.profileId, target.groupId, target.model).catch(() => undefined))?.efforts
      : undefined;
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
    idleTimeoutSec: host.config.idleTimeoutSec,
    maxOutputTokens: target.outputLimit.maxOutputTokens,
    effort: rec.effort,
    ...(upstreamEfforts ? { upstreamEfforts } : {}),
    ...(target.retryCoolingKeys ? { includeCoolingKeys: true } : {}),
    onEffortDropped: (detail) => {
      ctx.effortDropped = detail !== '' ? detail : EFFORT_DROP_NO_DETAIL;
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

/** 占位消息之前没有可压缩的历史时，压缩失败的原因。 */
const NO_COMPACTABLE_HISTORY = '占位消息之前没有可压缩的历史';

type CompactRetry = { retried: true } | { retried: false; reason: string };

/** 上下文超长：压掉占位消息之前的历史并重建请求；失败时带回原因。 */
async function compactBeforeRetry(
  ctx: TurnContext,
  target: RequestTarget,
  state: RequestState,
): Promise<CompactRetry> {
  const { host, rec, abort } = ctx;
  const { assistant, built } = state;
  // 进行中的 assistant 占位留在压缩结果之后，只压缩它之前的历史。
  const index = rec.messages.findIndex((m) => m.id === assistant.id);
  const previous = index > 0 ? rec.messages[index - 1] : undefined;
  let failure: string | undefined;
  const compacted = previous
    ? await compactLine(host, rec, {
        model: target.model,
        keepTurns: built.settings.autoCompactKeepTurns,
        auto: true,
        force: true,
        upToMessageId: previous.id,
        ...(rec.longContext !== undefined ? { longContext: rec.longContext } : {}),
        signal: abort.signal,
      }).catch((err) => {
        failure = errorMessage(err);
        return undefined;
      })
    : undefined;
  if (!compacted) {
    return {
      retried: false,
      reason: failure !== undefined ? failure : NO_COMPACTABLE_HISTORY,
    };
  }
  ctx.autoCompacts += 1;
  assistant.content.length = 0;
  applySystem(ctx, built);
  host.recordInjections(rec, built.parts, ctx.turnMessageId);
  applyMessages(ctx, target, built, assistant.id);
  host.setContext(rec, built.estimate, false);
  broadcastMessageStart(host, rec, assistant);
  setAssistantMessage(host, rec, assistant.id);
  return { retried: true };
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
      host.replaceLine(rec, rec.messages.filter((m) => m.id !== assistant.id));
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
