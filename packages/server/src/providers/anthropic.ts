// Anthropic Messages API 适配：SSE 流式、tool use、thinking、图片、prompt caching。
import { providerHttpError } from './http-error.js';
import type { ContentBlock, Message, Usage } from '@tandem/protocol';
import { joinEndpoint, providerDefaultBaseUrl, upstreamModelFor } from '../config.js';
import { isAbortError, truncateEnd } from '../util/text.js';
import { readSse, fetchSse } from '../upstream/sse.js';
import { postWithBodyFallbacks, summarizeUpstreamRejection } from '../upstream/request.js';
import { applyAnthropicUsage } from '../upstream/usage.js';
import { createIdleTimeout, idleTimeoutError } from './idle-timeout.js';
import { parseRateLimitHeaders, retryAfterMs } from './rate-limit.js';
import { ANTHROPIC_THINKING_BUDGETS, adaptiveCanDisable, builtinCapabilities, claudeThinkingMode, longContextFor, overrideFor } from './capabilities.js';
import { allowedMaxTokens, correctedLimitFor, correctedLimitKey, rememberCorrectedLimit } from './output-limit.js';
import type { StreamRequest, StreamResult } from './types.js';

/** 连通性测试请求的 max_tokens（固定 1，不查模型的上限）。 */
const PING_MAX_TOKENS = 1;

type AnyBlock = Record<string, any>;

/** 能力表（账号覆盖 > 内置）明确支持该档位时才启用 thinking；未知能力的模型保守关闭。 */
function supportsThinking(model: string, profile: StreamRequest['profile'], effort: StreamRequest['effort']): boolean {
  if (!effort || effort === 'off') return false;
  const efforts =
    overrideFor(profile.modelCapabilities, model)?.efforts ??
    builtinCapabilities(profile.kind, model).efforts;
  return !!efforts && efforts.includes(effort);
}

const THINKING_BUDGETS = ANTHROPIC_THINKING_BUDGETS;

/** 内部 Message -> Anthropic messages；合并连续同角色，保证 user/assistant 交替。 */
export function toAnthropicMessages(messages: Message[]): AnyBlock[] {
  const out: AnyBlock[] = [];
  for (const msg of messages) {
    const content: AnyBlock[] = [];
    for (const block of msg.content) {
      if (block.type === 'text') {
        if (block.text) content.push({ type: 'text', text: block.text });
      } else if (block.type === 'thinking') {
        // 有签名才回传（开启 extended thinking 后工具循环要求原样带回）
        if (block.redacted) content.push({ type: 'redacted_thinking', data: block.redacted });
        else if (block.signature) content.push({ type: 'thinking', thinking: block.text, signature: block.signature });
      } else if (block.type === 'image') {
        content.push({
          type: 'image',
          source: { type: 'base64', media_type: block.mediaType, data: block.dataBase64 },
        });
      } else if (block.type === 'tool_use') {
        content.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input ?? {} });
      } else if (block.type === 'tool_result') {
        content.push({
          type: 'tool_result',
          tool_use_id: block.toolUseId,
          content: block.content,
          ...(block.isError ? { is_error: true } : {}),
        });
      }
    }
    if (content.length === 0) continue;
    const last = out[out.length - 1];
    if (last && last.role === msg.role) {
      last.content.push(...content);
    } else {
      out.push({ role: msg.role, content });
    }
  }
  return out;
}

/** 在最后 n 条消息的最后一个内容块上加缓存断点。 */
function markCache(messages: AnyBlock[], n: number): void {
  for (let i = messages.length - 1, count = 0; i >= 0 && count < n; i--, count++) {
    const content = messages[i]?.content;
    if (Array.isArray(content) && content.length > 0) {
      const last = content[content.length - 1];
      if (last.type !== 'thinking') last.cache_control = { type: 'ephemeral' };
    }
  }
}

export async function streamAnthropic(req: StreamRequest): Promise<StreamResult> {
  const base = req.profile.baseUrl || providerDefaultBaseUrl('anthropic');
  const url = joinEndpoint(base, '/v1/messages');
  const messages = toAnthropicMessages(req.messages);
  markCache(messages, 2);

  const tools = req.tools.map((tool, index) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema,
    ...(index === req.tools.length - 1 ? { cache_control: { type: 'ephemeral' } } : {}),
  }));

  const thinking = supportsThinking(req.model, req.profile, req.effort);
  const adaptive = thinking && claudeThinkingMode(req.model) === 'adaptive';
  // 输出上限与思考档位无关（MODEL-20）：直接用模型能力解析出的单次输出上限。
  const requestedMaxTokens = req.maxOutputTokens;
  // 同一进程内被上游纠正过的值直接用，避免每次先挨一次 400（提示只在纠正发生那一次出）。
  const limitKey = correctedLimitKey(req.profile, req.groupId, req.model);
  const remembered = correctedLimitFor(limitKey);
  const maxTokens = remembered && remembered < requestedMaxTokens ? remembered : requestedMaxTokens;
  // 手动 budget 型号要求 budget_tokens < max_tokens（Anthropic 最小 1024）：超了就夹到上限-1。
  const budget =
    thinking && !adaptive
      ? Math.max(1024, Math.min(THINKING_BUDGETS[req.effort!] ?? 1024, maxTokens - 1))
      : undefined;
  const body: AnyBlock = {
    // 发给上游的是映射表里的上游 id；能力判断仍用模型名（MODEL-12/13）。
    model: upstreamModelFor(req.profile, req.model),
    max_tokens: maxTokens,
    system: [
      {
        type: 'text',
        text: req.system,
        cache_control: { type: 'ephemeral' },
      },
    ],
    messages,
    stream: true,
  };
  if (tools.length > 0) body.tools = tools;
  if (adaptive) {
    // adaptive 型号默认 display=omitted（思考文本为空），显式 summarized 才能在 UI 看到思考过程。
    body.thinking = { type: 'adaptive', display: 'summarized' };
    body.output_config = { effort: req.effort };
  } else if (budget) {
    body.thinking = { type: 'enabled', budget_tokens: budget };
  } else if (
    req.effort === 'off' &&
    claudeThinkingMode(req.model) === 'adaptive' &&
    adaptiveCanDisable(req.model)
  ) {
    // 默认就开 adaptive 的型号，不传 thinking 并不等于关；显式 disabled 才是真的关。
    body.thinking = { type: 'disabled' };
  }

  const idle = createIdleTimeout(req.signal, req.idleTimeoutSec);

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    'x-api-key': req.profile.apiKey,
    'anthropic-version': '2023-06-01',
  };
  // 会话选了 1M 且该型号需要 beta（Opus 4.6 / Sonnet 4.6）时才加头；原生 1M 型号不需要。
  if (req.longContext === true) {
    const beta = longContextFor(req.profile.kind, req.model, req.profile.modelCapabilities)?.beta;
    if (beta) headers['anthropic-beta'] = beta;
  }

  const usage: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const inputBuf = new Map<number, string>();
  let stopReason: string | undefined;
  let effectiveMaxTokens = maxTokens;
  let limitCorrected: number | undefined;

  const send = async (payload: AnyBlock) => {
    const sent = await postWithBodyFallbacks<AnyBlock>({
      body: payload,
      send: (body) =>
        fetchSse(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: idle.signal,
        }),
      fallbacks: [
        // 只接受 adaptive 的型号会明确报 "thinking.type.enabled" is not supported：改用 adaptive 重试，不算降级
        {
          applies: (res, body) =>
            res.status === 400 &&
            body.thinking?.type === 'enabled' &&
            /thinking\.type\.enabled\\?"? is not supported/.test(res.text),
          drop: (body) => ({
            ...body,
            thinking: { type: 'adaptive', display: 'summarized' },
            output_config: { effort: req.effort },
          }),
        },
        // 少数模型/代理不支持 thinking：去掉后重试一次。
        {
          applies: (res, body) =>
            res.status === 400 &&
            !!body.thinking &&
            /thinking|budget_tokens|reasoning|unsupported|not support/i.test(res.text),
          drop: (body) => {
            const retryBody: AnyBlock = { ...body };
            delete retryBody.thinking;
            delete retryBody.output_config;
            return retryBody;
          },
          onDropped: (rejected) =>
            req.onEffortDropped?.(summarizeUpstreamRejection(rejected, [req.profile.apiKey, req.profile.baseUrl])),
        },
        // 输出上限超过中转/上游的型号上限：按错误里给出的允许值（解析不到就减半）重试一次。
        {
          applies: (res, body) =>
            res.status === 400 &&
            typeof body.max_tokens === 'number' &&
            body.max_tokens > 1 &&
            /max_tokens|output tokens|maximum.*output/i.test(res.text),
          drop: (body, rejected) => {
            const next: AnyBlock = {
              ...body,
              max_tokens: allowedMaxTokens(rejected.text, Number(body.max_tokens)),
            };
            // 手动思考型号要求 budget_tokens < max_tokens：纠正到更小的上限后按同一套规则重夹，
            // 否则会二次 400（budget 夹到 上限-1，且不小于 1024）。
            if (next.thinking?.type === 'enabled' && typeof next.thinking.budget_tokens === 'number') {
              next.thinking = {
                ...next.thinking,
                budget_tokens: Math.max(1024, Math.min(next.thinking.budget_tokens, next.max_tokens - 1)),
              };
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
        parseRateLimitHeaders('anthropic', sent.res.headers),
        retryAfterMs(sent.res.headers),
      );
    }
    const limit = parseRateLimitHeaders('anthropic', sent.res.headers);
    if (limit) req.onRateLimit?.(limit);
    return sent;
  };

  const finishToolInputs = () => {
    for (const [index, raw] of inputBuf) {
      const block = req.blocks[index];
      if (!block || block.type !== 'tool_use') continue;
      if (!raw.trim()) {
        block.input = {};
        continue;
      }
      try {
        block.input = JSON.parse(raw);
      } catch {
        block.input = {};
      }
    }
  };

  try {
    const sent = await send(body);
    const res = sent.res;
    effectiveMaxTokens = typeof sent.body.max_tokens === 'number' ? sent.body.max_tokens : maxTokens;
    // 上游按最大值纠正过：记住该值（同进程后续请求直接用），并让本轮出一条提示。
    if (effectiveMaxTokens !== maxTokens) {
      rememberCorrectedLimit(limitKey, effectiveMaxTokens);
      limitCorrected = effectiveMaxTokens;
    }
    for await (const ev of readSse(res, idle.reset)) {
      if (ev.data === '[DONE]') break;
      let json: AnyBlock;
      try {
        json = JSON.parse(ev.data);
      } catch {
        continue;
      }
      switch (json.type) {
        case 'message_start': {
          applyAnthropicUsage(json.message?.usage, usage);
          break;
        }
        case 'content_block_start': {
          const index: number = json.index;
          const cb = json.content_block ?? {};
          let block: ContentBlock | undefined;
          if (cb.type === 'text') block = { type: 'text', text: cb.text ?? '' };
          else if (cb.type === 'thinking') block = { type: 'thinking', text: cb.thinking ?? '' };
          else if (cb.type === 'redacted_thinking') {
            block = { type: 'thinking', text: '[思考内容已加密]', redacted: cb.data };
          }
          else if (cb.type === 'tool_use') {
            block = { type: 'tool_use', id: cb.id, name: cb.name, input: {} };
            inputBuf.set(index, '');
          }
          if (!block) break;
          req.blocks[index] = block;
          req.onBlockStart(index, block);
          break;
        }
        case 'content_block_delta': {
          const index: number = json.index;
          const block = req.blocks[index];
          const delta = json.delta ?? {};
          if (!block) break;
          if (delta.type === 'text_delta' && block.type === 'text') {
            const text = delta.text ?? '';
            block.text += text;
            req.onText(index, text);
          } else if (delta.type === 'thinking_delta' && block.type === 'thinking') {
            const text = delta.thinking ?? '';
            block.text += text;
            req.onText(index, text);
          } else if (delta.type === 'signature_delta') {
            // 签名可能分片到达，按序拼接；只留最后一段会让签名失效。
            if (block.type === 'thinking') block.signature = (block.signature ?? '') + delta.signature;
          } else if (delta.type === 'input_json_delta' && block.type === 'tool_use') {
            const partial = delta.partial_json ?? '';
            inputBuf.set(index, (inputBuf.get(index) ?? '') + partial);
            req.onToolInput(index, partial);
          }
          break;
        }
        case 'content_block_stop': {
          const index: number = json.index;
          const raw = inputBuf.get(index);
          const block = req.blocks[index];
          if (raw !== undefined && block?.type === 'tool_use') {
            try {
              block.input = raw.trim() ? JSON.parse(raw) : {};
            } catch {
              block.input = {};
            }
            inputBuf.delete(index);
          }
          if (block) req.onBlockFinal?.(index, block);
          break;
        }
        case 'message_delta': {
          applyAnthropicUsage(json.usage, usage);
          if (typeof json.delta?.stop_reason === 'string' && json.delta.stop_reason) {
            stopReason = json.delta.stop_reason;
          }
          break;
        }
        case 'error': {
          throw new Error(json.error?.message ?? 'Anthropic 流式返回错误');
        }
        default:
          break;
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
    maxTokens: effectiveMaxTokens,
    ...(stopReason ? { stopReason } : {}),
    ...(limitCorrected ? { limitCorrected } : {}),
  };
}

/** 验证 key：发一条极小请求。 */
export async function testAnthropic(
  baseUrl: string | undefined,
  apiKey: string,
  model: string,
  signal: AbortSignal,
): Promise<{ ok: boolean; error?: string }> {
  const base = baseUrl || providerDefaultBaseUrl('anthropic');
  const res = await fetch(joinEndpoint(base, '/v1/messages'), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: PING_MAX_TOKENS,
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
