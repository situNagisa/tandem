// 一次模型请求的内容：请求消息（打码、引用、裁剪旧工具结果）、系统提示、占用估算、
// 请求前自动压缩与 assistant 占位消息。
import { randomUUID } from 'node:crypto';
import type { streamChat } from '../../providers/index.js';
import type {
  ContextBreakdown,
  ContextSettings,
  InjectionSegment,
  Message,
} from '@tandem/protocol';
import type { TurnContext } from './context.js';
import type { RequestTarget } from './route.js';
import { autoCompactDue, cacheHitRateOf, estimateBreakdown, trimOldToolResults } from '../../context.js';
import { normalizeContextSettings } from '../../context-settings.js';
import { applyQuoteText } from '../../host/quotes.js';
import { redactMessages } from '../../redact.js';
import { compactLine } from '../../host/compaction.js';
import { broadcastMessageStart } from '../../host/commands.js';
import { setAssistantMessage } from '../../run-state.js';
import { routePlanPrompts } from '../../model-routing.js';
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
  const messages = buildMessages(ctx, settings);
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
      applySystem(ctx, built);
      applyMessages(ctx, target, built);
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
  built.messages = buildMessages(ctx, built.settings, assistant.id);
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

/** 重建系统提示（可能刚写入项目记忆）。 */
export function applySystem(ctx: TurnContext, built: BuiltRequest): void {
  const initial = ctx.host.buildSystemFor(ctx.rec, {
    allowTask: ctx.allowTask,
    hookContext: ctx.promptHookContext,
  });
  built.parts = initial.parts;
  built.system = withRoutePlan(ctx, initial.system);
}

/** 按当前会话历史重建请求消息与占用估算。 */
export function applyMessages(
  ctx: TurnContext,
  target: RequestTarget,
  built: BuiltRequest,
  excludeId?: string,
): void {
  built.messages = buildMessages(ctx, built.settings, excludeId);
  built.estimate = measureRequest(ctx, target, built.settings, built.system, built.messages);
}

// 发给模型前统一打码：既防止用户粘贴的值再次上行，也让上下文占用里的预览不含明文
function buildMessages(
  ctx: TurnContext,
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
