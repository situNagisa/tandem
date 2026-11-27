// OpenAI Chat Completions 适配（openai / openai-compatible / gemini OpenAI 兼容端点）。
import { providerHttpError } from './http-error.js';
import type { ContentBlock, Message, Usage } from '@tandem/protocol';
import { joinEndpoint, providerDefaultBaseUrl, upstreamModelFor } from '../config.js';
import { isAbortError, truncateEnd } from '../util/text.js';
import { readSse, fetchSse } from '../upstream/sse.js';
import { postWithBodyFallbacks, summarizeUpstreamRejection } from '../upstream/request.js';
import { applyOpenAiUsage } from '../upstream/usage.js';
import { createIdleTimeout, idleTimeoutError } from './idle-timeout.js';
import { parseRateLimitHeaders, retryAfterMs } from './rate-limit.js';
import type { StreamRequest, StreamResult } from './types.js';

import { openaiReasoningEffort, reasoningReplayFor } from './capabilities.js';
import { allowedMaxTokens, correctedLimitFor, correctedLimitKey, rememberCorrectedLimit } from './output-limit.js';

/** 连通性测试请求的输出上限（固定小请求，不查模型的上限）。 */
const PING_MAX_TOKENS = 1;
const PING_COMPLETION_MAX_TOKENS = 16;

type AnyRecord = Record<string, any>;

/** 历史回复里要原样带回的思考凭证（按上游家族决定字段名）。 */
type ReasoningReplay = 'reasoning_content' | 'thought_signature';

export interface OpenAiMessageOptions {
  /** 该型号要求带回的思考凭证；undefined 表示不带回。 */
  replay?: ReasoningReplay;
  /** 本次请求是否带 tools：DeepSeek 只在带工具时才要求回传 reasoning_content。 */
  hasTools?: boolean;
}

/** 内部消息 -> OpenAI messages（tool_use/tool_result 映射为 tool_calls / role:tool）。 */
export function toOpenAIMessages(
  messages: Message[],
  system: string,
  options: OpenAiMessageOptions = {},
): AnyRecord[] {
  const out: AnyRecord[] = [{ role: 'system', content: system }];

  for (const msg of messages) {
    if (msg.role === 'user') {
      const parts: AnyRecord[] = [];
      const toolMessages: AnyRecord[] = [];
      for (const block of msg.content) {
        if (block.type === 'text') {
          if (block.text) parts.push({ type: 'text', text: block.text });
        } else if (block.type === 'image') {
          parts.push({
            type: 'image_url',
            image_url: { url: `data:${block.mediaType};base64,${block.dataBase64}` },
          });
        } else if (block.type === 'tool_result') {
          toolMessages.push({
            role: 'tool',
            tool_call_id: block.toolUseId,
            content: block.content,
          });
        }
        // thinking 块按型号规则以 reasoning_content / thought_signature 带回，见 assistant 分支
      }
      out.push(...toolMessages);
      if (parts.length > 0) {
        const onlyText = parts.every((p) => p.type === 'text');
        out.push({
          role: 'user',
          content: onlyText ? parts.map((p) => p.text).join('\n') : parts,
        });
      }
    } else {
      const texts: string[] = [];
      const thinking: string[] = [];
      const toolCalls: AnyRecord[] = [];
      for (const block of msg.content) {
        if (block.type === 'text') {
          if (block.text) texts.push(block.text);
        } else if (block.type === 'thinking') {
          if (block.text) thinking.push(block.text);
        } else if (block.type === 'tool_use') {
          toolCalls.push({
            id: block.id,
            type: 'function',
            function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
            ...(options.replay === 'thought_signature' && block.thoughtSignature
              ? { extra_content: { google: { thought_signature: block.thoughtSignature } } }
              : {}),
          });
        }
      }
      if (texts.length === 0 && toolCalls.length === 0) continue;
      const message: AnyRecord = {
        role: 'assistant',
        content: texts.length > 0 ? texts.join('\n') : null,
      };
      // DeepSeek：请求带 tools 时此前每一轮 assistant 的 reasoning_content 都要带回，缺了 400。
      if (options.replay === 'reasoning_content' && options.hasTools) {
        message.reasoning_content = thinking.join('\n');
      }
      if (toolCalls.length > 0) message.tool_calls = toolCalls;
      out.push(message);
    }
  }
  return out;
}

/** Tandem 网关地址允许带或不带 /gateway/v1，统一去掉后再拼端点。 */
export function tandemGatewayBase(base: string): string {
  return base.trim().replace(/\/+$/, '').replace(/\/gateway\/v1$/i, '');
}

function baseUrlOf(req: StreamRequest): string {
  const base = req.profile.baseUrl || providerDefaultBaseUrl(req.profile.kind);
  if (!base) {
    throw new Error('该账号未配置 baseUrl（OpenAI 兼容接口需要填写端点地址）');
  }
  return base;
}

function chatUrl(base: string, kind: StreamRequest['profile']['kind']): string {
  if (kind === 'tandem-gateway') return joinEndpoint(tandemGatewayBase(base), '/gateway/v1/chat/completions');
  return joinEndpoint(base, '/chat/completions');
}

export async function streamOpenAI(req: StreamRequest): Promise<StreamResult> {
  const url = chatUrl(baseUrlOf(req), req.profile.kind);
  const idle = createIdleTimeout(req.signal, req.idleTimeoutSec);

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    authorization: `Bearer ${req.profile.apiKey}`,
  };

  const body: AnyRecord = {
    // 发给上游的是映射表里的上游 id（MODEL-13）；下面的模型判断仍用模型名。
    model: upstreamModelFor(req.profile, req.model),
    messages: toOpenAIMessages(req.messages, req.system, {
      replay: reasoningReplayFor(req.profile.kind, req.model, upstreamModelFor(req.profile, req.model)),
      hasTools: req.tools.length > 0,
    }),
    stream: true,
    stream_options: { include_usage: true },
  };
  // 输出上限与思考档位无关（MODEL-20）：用模型能力解析出的单次输出上限。
  const requestedMaxTokens = req.maxOutputTokens;
  // 同一进程内被上游纠正过的值直接用，避免每次先挨一次 400。
  const limitKey = correctedLimitKey(req.profile, req.groupId, req.model);
  const remembered = correctedLimitFor(limitKey);
  const maxTokens = remembered && remembered < requestedMaxTokens ? remembered : requestedMaxTokens;
  // 新版 OpenAI 推理模型使用 max_completion_tokens；兼容接口仍用 max_tokens
  const limitField =
    req.profile.kind === 'openai' && /^(o[1-9]|gpt-5|gpt-6)/i.test(req.model)
      ? 'max_completion_tokens'
      : 'max_tokens';
  body[limitField] = maxTokens;
  const reasoningEffort = openaiReasoningEffort(
    req.profile.kind,
    req.model,
    req.effort,
    req.profile.modelCapabilities,
  );
  if (reasoningEffort) body.reasoning_effort = reasoningEffort;
  if (req.tools.length > 0) {
    body.tools = req.tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
      },
    }));
    body.tool_choice = 'auto';
  }

  const send = async (payload: AnyRecord) => {
    const sent = await postWithBodyFallbacks<AnyRecord>({
      body: payload,
      send: (body) =>
        fetchSse(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: idle.signal,
        }),
      fallbacks: [
        // 模型/兼容服务不支持 reasoning_effort：去掉后重试一次
        {
          applies: (res, body) =>
            res.status === 400 &&
            !!body.reasoning_effort &&
            /reasoning|effort|thinking|思考|推理|unsupported|unknown|invalid.*param|not support|不支持|未知参数|不合法/i.test(
              res.text,
            ),
          drop: (body) => {
            const next = { ...body };
            delete next.reasoning_effort;
            return next;
          },
          onDropped: (rejected) =>
            req.onEffortDropped?.(summarizeUpstreamRejection(rejected, [req.profile.apiKey, req.profile.baseUrl])),
        },
        // 部分兼容服务不支持 stream_options，去掉后重试
        {
          applies: (res, body) => !!body.stream_options && /stream_options|include_usage/i.test(res.text),
          drop: (body) => {
            const next = { ...body };
            delete next.stream_options;
            return next;
          },
        },
        // 输出上限超过中转/上游的型号上限：按错误里给出的允许值（解析不到就减半）重试一次。
        {
          applies: (res, body) =>
            res.status === 400 &&
            (typeof body.max_tokens === 'number' || typeof body.max_completion_tokens === 'number') &&
            /max_tokens|max_completion_tokens|output tokens|maximum.*output/i.test(res.text),
          drop: (body, rejected) => {
            const next = { ...body };
            if (typeof next.max_tokens === 'number') {
              next.max_tokens = allowedMaxTokens(rejected.text, next.max_tokens);
            } else {
              next.max_completion_tokens = allowedMaxTokens(rejected.text, next.max_completion_tokens);
            }
            return next;
          },
        },
      ],
    });
    if (!sent.res.ok) {
      throw providerHttpError(
        sent.res.status,
        sent.text,
        url,
        sent.res.statusText,
        parseRateLimitHeaders('openai', sent.res.headers),
        retryAfterMs(sent.res.headers),
      );
    }
    const limit = parseRateLimitHeaders('openai', sent.res.headers);
    if (limit) req.onRateLimit?.(limit);
    return sent;
  };

  const usage: Usage = { inputTokens: 0, outputTokens: 0 };
  let nextIndex = 0;
  let textIndex = -1;
  let thinkingIndex = -1;
  const toolStates = new Map<number, { blockIndex: number; args: string }>();
  let stopReason: string | undefined;
  let effectiveMaxTokens = maxTokens;
  let limitCorrected: number | undefined;

  const ensureText = (): number => {
    if (textIndex < 0) {
      textIndex = nextIndex++;
      const block: ContentBlock = { type: 'text', text: '' };
      req.blocks[textIndex] = block;
      req.onBlockStart(textIndex, block);
    }
    return textIndex;
  };

  const ensureThinking = (): number => {
    if (thinkingIndex < 0) {
      thinkingIndex = nextIndex++;
      const block: ContentBlock = { type: 'thinking', text: '' };
      req.blocks[thinkingIndex] = block;
      req.onBlockStart(thinkingIndex, block);
    }
    return thinkingIndex;
  };

  const finishToolInputs = () => {
    for (const state of toolStates.values()) {
      const block = req.blocks[state.blockIndex];
      if (!block || block.type !== 'tool_use') continue;
      try {
        block.input = state.args.trim() ? JSON.parse(state.args) : {};
      } catch {
        block.input = {};
      }
    }
    toolStates.clear();
  };

  try {
    const sent = await send(body);
    const res = sent.res;
    const sentLimit = sent.body[limitField];
    effectiveMaxTokens = typeof sentLimit === 'number' ? sentLimit : maxTokens;
    if (effectiveMaxTokens !== maxTokens) {
      rememberCorrectedLimit(limitKey, effectiveMaxTokens);
      limitCorrected = effectiveMaxTokens;
    }
    for await (const ev of readSse(res, idle.reset)) {
      if (ev.data === '[DONE]') break;
      let json: AnyRecord;
      try {
        json = JSON.parse(ev.data);
      } catch {
        continue;
      }
      if (json.error) {
        throw new Error(json.error.message ?? '模型接口返回错误');
      }
      if (json.usage) applyOpenAiUsage(json.usage, usage, { merge: 'replace', cachedAlias: false });
      const choice = json.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta ?? {};
      if (choice.finish_reason) stopReason = choice.finish_reason;

      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (typeof reasoning === 'string' && reasoning) {
        const index = ensureThinking();
        const block = req.blocks[index];
        if (block?.type === 'thinking') {
          block.text += reasoning;
          req.onText(index, reasoning);
        }
      }

      if (typeof delta.content === 'string' && delta.content) {
        const index = ensureText();
        const block = req.blocks[index];
        if (block?.type === 'text') {
          block.text += delta.content;
          req.onText(index, delta.content);
        }
      }

      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls as AnyRecord[]) {
          const streamIndex: number = tc.index ?? 0;
          let state = toolStates.get(streamIndex);
          if (!state) {
            const blockIndex = nextIndex++;
            state = { blockIndex, args: '' };
            toolStates.set(streamIndex, state);
            const block: ContentBlock = {
              type: 'tool_use',
              id: tc.id || `call_${streamIndex}`,
              name: tc.function?.name || 'unknown',
              input: {},
            };
            req.blocks[blockIndex] = block;
            req.onBlockStart(blockIndex, block);
          }
          const block = req.blocks[state.blockIndex];
          if (!block || block.type !== 'tool_use') continue;
          if (tc.id && block.id.startsWith('call_')) block.id = tc.id;
          if (tc.function?.name && block.name === 'unknown') block.name = tc.function.name;
          // Gemini 3 的思考签名随 tool_calls 的 extra_content 到达（并行调用只有第一个带），原样保存；
          // 分片到达时按序拼接，只留最后一段会让签名失效。
          const signature = tc.extra_content?.google?.thought_signature;
          if (typeof signature === 'string' && signature) {
            block.thoughtSignature = (block.thoughtSignature ?? '') + signature;
            req.onBlockFinal?.(state.blockIndex, block);
          }
          if (typeof tc.function?.arguments === 'string' && tc.function.arguments) {
            state.args += tc.function.arguments;
            req.onToolInput(state.blockIndex, tc.function.arguments);
          }
        }
      }
    }
  } catch (err) {
    if (idle.timedOut) throw idleTimeoutError(req.idleTimeoutSec);
    if (!isAbortError(err) && !req.signal.aborted) {
      finishToolInputs();
      throw err;
    }
  } finally {
    idle.clear();
    finishToolInputs();
  }

  return {
    usage,
    stopReason,
    maxTokens: effectiveMaxTokens,
    ...(limitCorrected ? { limitCorrected } : {}),
  };
}

/** 验证 key：发一条极小请求。 */
export async function testOpenAI(
  baseUrl: string | undefined,
  kind: StreamRequest['profile']['kind'],
  apiKey: string,
  model: string,
  signal: AbortSignal,
): Promise<{ ok: boolean; error?: string }> {
  const base = baseUrl || providerDefaultBaseUrl(kind);
  if (!base) return { ok: false, error: '未配置 baseUrl' };
  const url = kind === 'tandem-gateway'
    ? joinEndpoint(tandemGatewayBase(base), '/gateway/v1/chat/completions')
    : joinEndpoint(base, '/chat/completions');
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      ...(kind === 'openai' && /^(o[1-9]|gpt-5|gpt-6)/i.test(model)
        ? { max_completion_tokens: PING_COMPLETION_MAX_TOKENS }
        : { max_tokens: PING_MAX_TOKENS }),
      messages: [{ role: 'user', content: 'ping' }],
    }),
    signal,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    return { ok: false, error: `HTTP ${res.status}: ${truncateEnd(text || res.statusText, 500)}` };
  }
  return { ok: true };
}
