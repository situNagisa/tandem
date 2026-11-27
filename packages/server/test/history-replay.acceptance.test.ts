// 回复原样回传验收测试（product/features/history-replay.md，CONV-22…CONV-25）。
// 只通过公开入口断言：streamChat / streamAccountModel（工作站代理）+ streamViaWorkstation（主机回放）/
// toAnthropicMessages / toOpenAIMessages（间接经 streamChat 观察请求体）/ SessionStore（会话写盘读回），
// 上游一律用本地回环 HTTP 假上游（随机端口），按各家规则校验请求，缺了返回 400。
//
// 待实现者提供（现在都不存在，[CONV-22](a)(d)、[CONV-23]、[CONV-25] 因此失败；标「对照组」的断言现在就该通过）：
// - 思考块的内部字段：thinking 块的 `signature`（Anthropic 签名）与 `redacted`（加密块 data），
//   tool_use 块的 `thoughtSignature`（Gemini thought_signature）。前两者沿用 anthropic.ts 现有内部写法；
//   协议 ContentBlock 类型现在没有这些字段，测试用 as 访问，实现者可以扩展协议类型，但字段名保持这三个。
// - 工作站 → 主机的代理事件必须能把「块结束后才到达的字段」送到主机：现在 block_start 只在块开始时
//   structuredClone 一次，signature / thought_signature 在块结束/后续 delta 才到，事件里没有任何东西带上它们。
//   事件名由实现者定，测试不直接构造事件，只走 streamAccountModel → streamViaWorkstation 整条链。
// - 请求侧：Anthropic 原样带回思考块与加密块；OpenAI 兼容按型号带回 `reasoning_content`（DeepSeek 规则：
//   请求带 tools 时此前所有轮的 assistant 消息都要带）；Gemini kind 的 `tool_calls[i].extra_content.google.thought_signature`
//   原样放回。历史里没有配对 tool_result 的 tool_use，在发请求前补上配对结果（Anthropic 的 user 内容以 tool_result 开头）。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ContentBlock, Message, ProviderKind, WorkspaceModelProxyInput } from '@tandem/protocol';
import { streamChat } from '../src/providers/index.js';
import { AccountProfileStore } from '../src/workstation/profiles.js';
import { WorkstationUsageStore, streamAccountModel } from '../src/workstation/modelProxy.js';
import { SessionStore } from '../src/store.js';
import type { SessionRecord, StoredProfile, ToolDefinition } from '../src/types.js';

// ---------- 假上游发回的内容 ----------
/** Anthropic 实测签名约 1584 字符；用长值确保不被截断。 */
const ANTHROPIC_SIG = 'sig_' + 'a1B2c3D4'.repeat(198);
const REDACTED_DATA = 'enc_' + 'Zm9vYmFy'.repeat(64);
const THINKING_TEXT = '先看看目录里有什么，再决定下一步。';
/** Gemini 签名不得截断/拆分/合并：用超长值并校验完全一致。 */
const GEMINI_SIG = 'thought_sig_' + 'G3n'.repeat(400) + '_end';
/** 第一轮工具调用用的 id：假上游据此要求下一次请求里它前面必须有带签名的思考块。 */
const TOOL_ID_AFTER_THINKING = 'toolu_after_thinking';

// ---------- 通用工具 ----------
function sse(events: Array<Record<string, unknown>>): string {
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

function openaiSse(chunks: Array<Record<string, unknown>>): string {
  return `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')}data: [DONE]\n\n`;
}

function text(value: string): ContentBlock {
  return { type: 'text', text: value };
}

function userMessage(id: string, content: ContentBlock[]): Message {
  return { id, role: 'user', content, createdAt: 1 };
}

function assistantMessage(id: string, content: ContentBlock[]): Message {
  return { id, role: 'assistant', content, createdAt: 1 };
}

const BASH_TOOL: ToolDefinition = {
  name: 'Bash',
  description: 'Run a shell command',
  inputSchema: { type: 'object', properties: { command: { type: 'string' } } },
  readOnly: false,
  requiresApproval: false,
};

interface Captured {
  path: string;
  body: Record<string, any>;
  /** 非 200 时假上游给出的拒绝原因，用于失败时给出可读原因。 */
  rejection?: string;
}

type FakeReply = { status: number; body: string };

/** 本地回环假上游：记录每个请求体，按 respond 返回 SSE 或 400。 */
async function withUpstream(
  respond: (captured: Captured, attempt: number) => FakeReply,
  run: (baseUrl: string, captured: Captured[]) => Promise<void>,
): Promise<void> {
  const captured: Captured[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      let body: Record<string, any> = {};
      try {
        body = raw ? (JSON.parse(raw) as Record<string, any>) : {};
      } catch {
        body = { __raw: raw };
      }
      const entry: Captured = { path: req.url ?? '', body };
      captured.push(entry);
      const reply = respond(entry, captured.length);
      if (reply.status !== 200) entry.rejection = reply.body;
      res.writeHead(reply.status, {
        'content-type': reply.status === 200 ? 'text/event-stream' : 'application/json',
      });
      res.end(reply.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`, captured);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function reject(reason: string): FakeReply {
  return {
    status: 400,
    body: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: reason } }),
  };
}

function rejectOpenAI(reason: string): FakeReply {
  return { status: 400, body: JSON.stringify({ error: { type: 'invalid_request_error', message: reason } }) };
}

/** 失败时把假上游的拒绝原因带出来，免得只看到「当前账号没有可用的 API Key」这类二次包装错误。 */
function failDueToUpstream(captured: Captured[], step: number): never {
  const entry = captured[step - 1];
  assert.fail(
    `假上游拒绝了第 ${step} 个请求：${entry?.rejection ?? '（没有记录到拒绝原因）'}\n请求体：${JSON.stringify(entry?.body)}`,
  );
}

// ---------- 假上游校验规则 ----------
/** Anthropic：思考块必须带 signature、加密块必须带 data；工具循环里工具调用前面必须有带签名的思考块。 */
function anthropicReplayProblem(body: Record<string, any>): string | null {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  for (let i = 0; i < messages.length; i++) {
    const content = Array.isArray(messages[i]?.content) ? (messages[i].content as any[]) : [];
    for (let j = 0; j < content.length; j++) {
      const block = content[j];
      if (block?.type === 'thinking' && (typeof block.signature !== 'string' || block.signature.length === 0)) {
        return `messages.${i}.content.${j}: a thinking block was returned without its signature, it must be passed back unchanged`;
      }
      if (block?.type === 'redacted_thinking' && (typeof block.data !== 'string' || block.data.length === 0)) {
        return `messages.${i}.content.${j}: field \`data\` is required on a redacted_thinking block`;
      }
    }
    if (messages[i]?.role !== 'assistant') continue;
    const hasTool = content.some((block) => block?.type === 'tool_use' && block.id === TOOL_ID_AFTER_THINKING);
    if (!hasTool) continue;
    if (content[0]?.type !== 'thinking' || !content[0]?.signature) {
      return `messages.${i}.content.0: expected \`thinking\` with a signature before the tool_use that followed it`;
    }
    if (!content.some((block) => block?.type === 'redacted_thinking' && !!block.data)) {
      return `messages.${i}: the encrypted thinking block from the previous turn is missing`;
    }
  }
  return null;
}

/** Anthropic：每个 tool_use 后面紧跟的 user 消息必须以配对的 tool_result 开头。 */
function anthropicPairingProblem(body: Record<string, any>): string | null {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]?.role !== 'assistant') continue;
    const content = Array.isArray(messages[i]?.content) ? (messages[i].content as any[]) : [];
    const ids = content.filter((block) => block?.type === 'tool_use').map((block) => String(block.id));
    if (ids.length === 0) continue;
    const next = messages[i + 1];
    if (!next || next.role !== 'user') {
      return `messages.${i}: tool_use ${ids.join(', ')} is followed by ${next ? next.role : 'nothing'}, expected tool_result in the next user message`;
    }
    const nextContent = Array.isArray(next.content) ? (next.content as any[]) : [];
    const covered = new Set<string>();
    for (const block of nextContent) {
      if (block?.type !== 'tool_result') break;
      covered.add(String(block.tool_use_id));
    }
    const missing = ids.filter((id) => !covered.has(id));
    if (missing.length > 0) {
      return `messages.${i}: tool_use ${missing.join(', ')} has no paired tool_result at the start of the next user message`;
    }
  }
  return null;
}

/** DeepSeek：请求带 tools 时，此前所有轮的 assistant 消息都必须带 reasoning_content。 */
function openaiReasoningProblem(body: Record<string, any>): string | null {
  const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
  if (!hasTools) return null;
  const messages = Array.isArray(body.messages) ? body.messages : [];
  for (const message of messages) {
    if (message?.role !== 'assistant') continue;
    if (typeof message.reasoning_content !== 'string') {
      return 'The reasoning_content in the thinking mode must be passed back to the API.';
    }
  }
  return null;
}

/** 普通 OpenAI 兼容模型：不认识 reasoning_content / extra_content。 */
function genericOpenAiProblem(body: Record<string, any>): string | null {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message?.role !== 'assistant') continue;
    if ('reasoning_content' in message) {
      return `messages.${i}: unknown field reasoning_content`;
    }
    for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
      if ('extra_content' in call) return `messages.${i}: unknown field extra_content`;
    }
  }
  return null;
}

/** OpenAI 兼容：每个 assistant tool_calls 后面紧跟的必须是配对的 tool 消息。 */
function openaiPairingProblem(body: Record<string, any>): string | null {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message?.role !== 'assistant' || !Array.isArray(message.tool_calls) || message.tool_calls.length === 0) {
      continue;
    }
    const ids: string[] = (message.tool_calls as any[]).map((call) => String(call?.id));
    const covered = new Set<string>();
    let j = i + 1;
    while (j < messages.length && messages[j]?.role === 'tool') {
      covered.add(String(messages[j].tool_call_id));
      j++;
    }
    const missing = ids.filter((id) => !covered.has(id));
    if (missing.length > 0) {
      return "An assistant message with 'tool_calls' must be followed by tool messages responding to each 'tool_call_id'.";
    }
  }
  return null;
}

/** Gemini：assistant tool_calls 的 extra_content.google.thought_signature 必须与上游发的一致。 */
function geminiSignatureProblem(body: Record<string, any>, expected: string): string | null {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message?.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue;
    for (let j = 0; j < message.tool_calls.length; j++) {
      const call = message.tool_calls[j];
      const signature = call?.extra_content?.google?.thought_signature;
      if (typeof signature !== 'string' || signature.length === 0) {
        return `Function call ${call?.id} in messages.${i} is missing its thought_signature (extra_content.google.thought_signature).`;
      }
      if (signature !== expected) {
        return `Function call ${call?.id} in messages.${i} returned an altered thought_signature (it must not be truncated, split or merged).`;
      }
    }
  }
  return null;
}

// ---------- 各家假上游的最小回复 ----------
function anthropicThinkingReply(toolId?: string): string {
  const events: Array<Record<string, unknown>> = [
    { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: THINKING_TEXT } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: ANTHROPIC_SIG } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'redacted_thinking', data: REDACTED_DATA } },
    { type: 'content_block_stop', index: 1 },
  ];
  if (toolId) {
    events.push(
      { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: toolId, name: 'Bash', input: {} } },
      { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"command":"ls"}' } },
      { type: 'content_block_stop', index: 2 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } },
    );
  } else {
    events.push(
      { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: '好了' } },
      { type: 'content_block_stop', index: 2 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 20 } },
    );
  }
  events.push({ type: 'message_stop' });
  return sse(events);
}

function anthropicTextReply(value: string): string {
  return sse([
    { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: value } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
    { type: 'message_stop' },
  ]);
}

function openaiTextReply(value: string): string {
  return openaiSse([
    { choices: [{ index: 0, delta: { content: value } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 6, completion_tokens: 3 } },
  ]);
}

/** Gemini 3 的函数调用回复：思考签名随 delta.tool_calls[i].extra_content 到达（并行调用时只有第一个带）。 */
function geminiToolReply(ids: string[] = ['call_g1']): string {
  return openaiSse([
    {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: ids[0],
                type: 'function',
                function: { name: 'Bash', arguments: '' },
                extra_content: { google: { thought_signature: GEMINI_SIG } },
              },
            ],
          },
        },
      ],
    },
    {
      choices: [
        {
          index: 0,
          delta: { tool_calls: [{ index: 0, function: { arguments: '{"command":"ls"}' } }] },
        },
      ],
    },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    { choices: [], usage: { prompt_tokens: 6, completion_tokens: 9 } },
  ]);
}

// ---------- 请求入口 ----------
function profileAt(baseUrl: string, kind: ProviderKind, model: string): StoredProfile {
  return {
    id: 'p-direct',
    name: '假上游直连',
    kind,
    baseUrl,
    apiKey: 'sk-test-history-replay',
    models: [model],
    defaultModel: model,
    // 表外模型名：显式给出上下文长度（MODEL-23）。
    modelCapabilities: { [model]: { contextWindow: 200_000 } },
    createdAt: 1,
  };
}

interface ChatResult {
  blocks: ContentBlock[];
  stopReason?: string;
}

/** 直连 provider（个人模式的路径；Anthropic / OpenAI 兼容的请求体都由这里构造）。 */
async function directChat(
  profile: StoredProfile,
  model: string,
  messages: Message[],
  tools: ToolDefinition[],
): Promise<ChatResult> {
  const blocks: ContentBlock[] = [];
  const result = await streamChat({
    profile,
    model,
    system: 'sys',
    messages,
    tools,
    blocks,
    signal: new AbortController().signal,
    idleTimeoutSec: 30,
    maxTokens: 4096,
    onBlockStart: () => {},
    onText: () => {},
    onToolInput: () => {},
  });
  return { blocks, ...(result.stopReason ? { stopReason: result.stopReason } : {}) };
}

// ---------- 工作站代理整条链：streamAccountModel → 事件 → streamViaWorkstation ----------
interface Chain {
  home: string;
  profiles: AccountProfileStore;
  usage: WorkstationUsageStore;
  profileId: string;
  kind: ProviderKind;
  model: string;
  cleanup: () => void;
}

function makeChain(kind: ProviderKind, model: string, baseUrl: string): Chain {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-history-replay-'));
  const profiles = new AccountProfileStore(home);
  const created = profiles.create('acct-1', {
    name: '假上游账号',
    kind,
    baseUrl,
    apiKey: 'sk-test-history-replay',
    models: [model],
    defaultModel: model,
    modelCapabilities: { [model]: { contextWindow: 200_000 } },
  });
  return {
    home,
    profiles,
    usage: new WorkstationUsageStore(home),
    profileId: created.id,
    kind,
    model,
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  };
}

/** 工作站侧真的执行 streamAccountModel，主机侧把事件回放成 blocks —— 与生产上的代理路径一致。 */
async function chainStep(
  chain: Chain,
  messages: Message[],
  tools: ToolDefinition[] = [],
): Promise<ChatResult> {
  const hostProfile: StoredProfile = {
    id: chain.profileId,
    name: '账号级（经工作站）',
    kind: chain.kind,
    apiKey: '',
    models: [chain.model],
    defaultModel: chain.model,
    modelCapabilities: { [chain.model]: { contextWindow: 200_000 } },
    createdAt: 1,
    proxied: true,
  };
  const blocks: ContentBlock[] = [];
  const result = await streamChat({
    profile: hostProfile,
    proxy: {
      run: (body, emit, signal) =>
        streamAccountModel(
          { profiles: chain.profiles, usage: chain.usage, accountId: 'acct-1', hostId: 'h1' },
          { ...body, accountId: 'acct-1' } as unknown as WorkspaceModelProxyInput,
          emit,
          signal,
        ),
    },
    model: chain.model,
    system: 'sys',
    messages,
    tools,
    blocks,
    signal: new AbortController().signal,
    idleTimeoutSec: 30,
    maxTokens: 4096,
    onBlockStart: () => {},
    onText: () => {},
    onToolInput: () => {},
  });
  return { blocks, ...(result.stopReason ? { stopReason: result.stopReason } : {}) };
}

/** 会话写盘 → 重新打开（新 SessionStore）→ 读回消息。 */
function storeRoundtrip(messages: Message[]): Message[] {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-history-replay-store-'));
  try {
    const now = Date.now();
    const record = {
      id: 's-history-replay',
      title: '回复原样回传',
      cwd: '',
      profileId: 'p1',
      model: 'm1',
      permissionMode: 'default',
      status: 'idle',
      messages,
      todos: [],
      usage: { inputTokens: 0, outputTokens: 0 },
      allowedTools: [],
      createdAt: now,
      updatedAt: now,
    } as unknown as SessionRecord;
    const store = new SessionStore(home);
    store.add(record);
    store.saveNow(record.id);
    store.flush();
    const reread = new SessionStore(home).get(record.id);
    assert.ok(reread, '重新打开后应能读回会话');
    return reread.messages;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

// =====================================================================
// CONV-22 上游要求带回的内容连同回复一起保存
// =====================================================================

test('[CONV-22] Anthropic 思考签名与加密块经工作站代理后完整保存', async () => {
  await withUpstream(
    (captured) => {
      const problem = anthropicReplayProblem(captured.body);
      return problem ? reject(problem) : { status: 200, body: anthropicThinkingReply() };
    },
    async (baseUrl, captured) => {
      const chain = makeChain('anthropic', 'claude-sonnet-4-5', baseUrl);
      try {
        const { blocks } = await chainStep(chain, [userMessage('u1', [text('你好')])]);
        const thinking = blocks[0] as any;
        const redacted = blocks[1] as any;
        // 对照组：思考文本经 text 事件逐字送达，现在就应该完整。
        assert.equal(thinking?.type, 'thinking');
        assert.equal(thinking?.text, THINKING_TEXT, '思考文本应经代理完整到达主机');
        // CONV-22(a)：签名与加密数据在块结束后才到达，现在没有事件把它送到主机。
        assert.equal(thinking?.signature, ANTHROPIC_SIG, '思考块的 signature 经工作站代理后应完整保留（1584 字符）');
        assert.equal(redacted?.redacted, REDACTED_DATA, '加密思考块的 data 经工作站代理后应完整保留');
      } finally {
        chain.cleanup();
      }
      assert.equal(captured.length, 1);
    },
  );
});

test('[CONV-22] 会话写盘再读回后签名、加密数据、推理文本与工具签名不变', () => {
  // 对照组：存储层本身不能丢字段。这里用上游会发来的完整内容构造 blocks，
  // 证明写盘/读回不是丢签名的地方（代理路径的丢失由上面 (a) 与 (d) 定位）。
  const blocks: ContentBlock[] = [
    { type: 'thinking', text: THINKING_TEXT, signature: ANTHROPIC_SIG },
    { type: 'thinking', text: '[思考内容已加密]', redacted: REDACTED_DATA },
    { type: 'thinking', text: 'DeepSeek 风格的推理过程文本' },
    { type: 'tool_use', id: 'toolu_store', name: 'Bash', input: { command: 'ls' }, thoughtSignature: GEMINI_SIG },
    text('回复正文'),
  ] as unknown as ContentBlock[];
  const reread = storeRoundtrip([userMessage('u1', [text('你好')]), assistantMessage('a1', blocks)]);
  const stored = reread[1]?.content as any[];
  assert.equal(stored[0]?.signature, ANTHROPIC_SIG, '写盘再读回后 Anthropic 签名应完整');
  assert.equal(stored[1]?.redacted, REDACTED_DATA, '写盘再读回后加密块 data 应完整');
  assert.equal(stored[2]?.text, 'DeepSeek 风格的推理过程文本', '写盘再读回后推理文本应完整');
  assert.equal(stored[3]?.thoughtSignature, GEMINI_SIG, '写盘再读回后 Gemini 工具签名应完整（不截断/不拆分）');
  assert.deepEqual(stored[3]?.input, { command: 'ls' });
});

test('[CONV-22] OpenAI 兼容（DeepSeek 风格）推理文本经工作站代理与写盘后完整', async () => {
  const reasoning = '用户想让我列目录，先确认一下当前路径，再执行 ls。';
  await withUpstream(
    () => ({
      status: 200,
      body: openaiSse([
        { choices: [{ index: 0, delta: { reasoning_content: reasoning } }] },
        { choices: [{ index: 0, delta: { content: '好的' } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 6, completion_tokens: 4 } },
      ]),
    }),
    async (baseUrl) => {
      const chain = makeChain('openai-compatible', 'deepseek-v4-pro', baseUrl);
      try {
        const { blocks } = await chainStep(chain, [userMessage('u1', [text('列目录')])]);
        const thinking = blocks.find((block) => block.type === 'thinking') as any;
        // 对照组：reasoning_content 经 text 事件到达，现在的实现就应该完整。
        assert.equal(thinking?.text, reasoning, 'DeepSeek 推理文本应经工作站代理完整到达并存在思考块里');
        const reread = storeRoundtrip([userMessage('u1', [text('列目录')]), assistantMessage('a1', blocks)]);
        const storedThinking = (reread[1]?.content ?? []).find((block) => block.type === 'thinking') as any;
        assert.equal(storedThinking?.text, reasoning, '写盘再读回后推理文本应不变');
      } finally {
        chain.cleanup();
      }
    },
  );
});

test('[CONV-22] Gemini 风格的函数调用签名经工作站代理与写盘后完整', async () => {
  await withUpstream(
    () => ({ status: 200, body: geminiToolReply() }),
    async (baseUrl) => {
      const chain = makeChain('gemini', 'gemini-3-pro', baseUrl);
      try {
        const { blocks } = await chainStep(chain, [userMessage('u1', [text('列目录')])], [BASH_TOOL]);
        const tool = blocks.find((block) => block.type === 'tool_use') as any;
        assert.ok(tool, '应有工具调用块');
        // 签名在 delta 里到达，block_start 时还没有；现在没有事件把它送到主机。
        assert.equal(tool?.thoughtSignature, GEMINI_SIG, 'tool_use 块应带上游发的 thought_signature（字段名 thoughtSignature）');
        const reread = storeRoundtrip([userMessage('u1', [text('列目录')]), assistantMessage('a1', blocks)]);
        const storedTool = (reread[1]?.content ?? []).find((block) => block.type === 'tool_use') as any;
        assert.equal(storedTool?.thoughtSignature, GEMINI_SIG, '写盘再读回后工具签名应完整');
      } finally {
        chain.cleanup();
      }
    },
  );
});

// =====================================================================
// CONV-23 之后的每一次请求按各上游要求带回
// =====================================================================

test('[CONV-23] Anthropic：同一轮工具循环第 2 步与之后轮次都带回思考签名和加密块', async () => {
  await withUpstream(
    (captured, attempt) => {
      const problem = anthropicReplayProblem(captured.body);
      if (problem) return reject(problem);
      if (attempt === 1) return { status: 200, body: anthropicThinkingReply(TOOL_ID_AFTER_THINKING) };
      return { status: 200, body: anthropicTextReply('好') };
    },
    async (baseUrl, captured) => {
      const chain = makeChain('anthropic', 'claude-sonnet-4-5', baseUrl);
      let blocks1: ContentBlock[];
      try {
        // 第 1 步：真实工作站代理路径产生主机保存的 assistant 消息。
        ({ blocks: blocks1 } = await chainStep(chain, [userMessage('u1', [text('看看目录')])], [BASH_TOOL]));
      } finally {
        chain.cleanup();
      }
      // 第 2 步：同一轮工具循环，主机把这些 blocks 原样作为历史发回去。
      const profile = profileAt(baseUrl, 'anthropic', 'claude-sonnet-4-5');
      const history2 = [
        userMessage('u1', [text('看看目录')]),
        assistantMessage('a1', blocks1),
        userMessage('u2', [{ type: 'tool_result', toolUseId: TOOL_ID_AFTER_THINKING, content: 'README.md' }]),
      ];
      try {
        await directChat(profile, 'claude-sonnet-4-5', history2, [BASH_TOOL]);
      } catch (err) {
        failDueToUpstream(captured, 2);
      }
      const step2Assistant = (captured[1]?.body.messages ?? []).find((message: any) => message.role === 'assistant');
      assert.ok(step2Assistant, '第 2 步请求应带上上一步的 assistant 消息');
      assert.equal(step2Assistant.content[0]?.type, 'thinking', '思考块应带在工具调用之前');
      assert.equal(step2Assistant.content[0]?.signature, ANTHROPIC_SIG, '第 2 步请求应原样带回思考签名');
      const redacted = (step2Assistant.content as any[]).find((block) => block.type === 'redacted_thinking');
      assert.equal(redacted?.data, REDACTED_DATA, '第 2 步请求应原样带回加密块');

      // 第 3 步：新一轮用户消息之后，更早轮次（第 1 步）的思考块与加密块仍要被带上，且请求不被拒。
      const history3 = [
        ...history2,
        assistantMessage('a2', [text('目录已经看过了')]),
        userMessage('u3', [text('再看一遍')]),
      ];
      try {
        await directChat(profile, 'claude-sonnet-4-5', history3, [BASH_TOOL]);
      } catch (err) {
        failDueToUpstream(captured, 3);
      }
      const step3Assistant = (captured[2]?.body.messages ?? []).find((message: any) => message.role === 'assistant');
      assert.equal(step3Assistant?.content[0]?.signature, ANTHROPIC_SIG, '之后轮次的请求仍应带回更早轮次的思考签名');
      assert.equal(
        (step3Assistant?.content ?? []).find((block: any) => block.type === 'redacted_thinking')?.data,
        REDACTED_DATA,
        '之后轮次的请求仍应带回更早轮次的加密块',
      );
    },
  );
});

/** DeepSeek 风格历史：两轮 assistant 都带思考块，其中第二轮没有工具调用。 */
function deepThinkingHistory(): Message[] {
  return [
    userMessage('u1', [text('列一下目录')]),
    assistantMessage('a1', [
      { type: 'thinking', text: '第一轮推理：先列目录' },
      text('我来看看'),
      { type: 'tool_use', id: 'call_ds_1', name: 'Bash', input: { command: 'ls' } },
    ]),
    userMessage('u2', [{ type: 'tool_result', toolUseId: 'call_ds_1', content: 'README.md' }]),
    assistantMessage('a2', [{ type: 'thinking', text: '第二轮推理：整理结论' }, text('目录里只有 README')]),
    userMessage('u3', [text('谢谢')]),
  ];
}

test('[CONV-23] DeepSeek：请求带 tools 时每个历史 assistant 都带 reasoning_content，不带 tools 时不要求', async () => {
  await withUpstream(
    (captured) => {
      const problem = openaiReasoningProblem(captured.body);
      return problem ? rejectOpenAI(problem) : { status: 200, body: openaiTextReply('好') };
    },
    async (baseUrl, captured) => {
      const profile = profileAt(baseUrl, 'openai-compatible', 'deepseek-v4-pro');
      const history = deepThinkingHistory();
      try {
        await directChat(profile, 'deepseek-v4-pro', history, [BASH_TOOL]);
      } catch (err) {
        failDueToUpstream(captured, 1);
      }
      const assistants = (captured[0]?.body.messages ?? []).filter((message: any) => message.role === 'assistant');
      assert.equal(assistants.length, 2);
      assert.equal(assistants[0]?.reasoning_content, '第一轮推理：先列目录', '带工具调用的那一轮要带回 reasoning_content');
      assert.equal(assistants[1]?.reasoning_content, '第二轮推理：整理结论', '没有工具调用的那一轮也要带回 reasoning_content');

      // 标题生成这类补全请求不带 tools：不要求 reasoning_content，请求应成功。
      await directChat(profile, 'deepseek-v4-pro', history, []);
      assert.equal(captured.length, 2, '不带 tools 的请求不应被拒');
    },
  );
});

test('[CONV-23] gpt-4o-mini 这类普通 OpenAI 兼容模型不收到 reasoning_content', async () => {
  await withUpstream(
    (captured) => {
      const problem = genericOpenAiProblem(captured.body);
      return problem ? rejectOpenAI(problem) : { status: 200, body: openaiTextReply('好') };
    },
    async (baseUrl, captured) => {
      const profile = profileAt(baseUrl, 'openai-compatible', 'gpt-4o-mini');
      try {
        await directChat(profile, 'gpt-4o-mini', deepThinkingHistory(), [BASH_TOOL]);
      } catch (err) {
        failDueToUpstream(captured, 1);
      }
      for (const message of (captured[0]?.body.messages ?? []).filter((item: any) => item.role === 'assistant')) {
        assert.equal(
          Object.prototype.hasOwnProperty.call(message, 'reasoning_content'),
          false,
          '普通模型不应收到它不认识的 reasoning_content',
        );
      }
    },
  );
});

test('[CONV-23] Gemini：工具循环第 2 步请求原样带回 tool_calls 的 thought_signature', async () => {
  await withUpstream(
    (captured, attempt) => {
      if (attempt === 1) return { status: 200, body: geminiToolReply(['call_g1']) };
      const problem = geminiSignatureProblem(captured.body, GEMINI_SIG);
      return problem ? rejectOpenAI(problem) : { status: 200, body: openaiTextReply('好') };
    },
    async (baseUrl, captured) => {
      const profile = profileAt(baseUrl, 'gemini', 'gemini-3-pro');
      const { blocks } = await directChat(profile, 'gemini-3-pro', [userMessage('u1', [text('列目录')])], [BASH_TOOL]);
      const history2 = [
        userMessage('u1', [text('列目录')]),
        assistantMessage('a1', blocks),
        userMessage('u2', [{ type: 'tool_result', toolUseId: 'call_g1', content: 'README.md' }]),
      ];
      try {
        await directChat(profile, 'gemini-3-pro', history2, [BASH_TOOL]);
      } catch (err) {
        failDueToUpstream(captured, 2);
      }
      const step2Assistant = (captured[1]?.body.messages ?? []).find((message: any) => message.role === 'assistant');
      assert.ok(step2Assistant?.tool_calls?.length, '第 2 步请求应带上上一步的 tool_calls');
      assert.equal(
        step2Assistant.tool_calls[0]?.extra_content?.google?.thought_signature,
        GEMINI_SIG,
        '第 2 步请求应原样放回 thought_signature（不截断/不拆分）',
      );
    },
  );
});

// =====================================================================
// CONV-24 没有完整凭证的块不带回、也不让请求被拒
// =====================================================================

test('[CONV-24] Anthropic：没有 signature 的思考块不带回，请求成功且不带空字段', async () => {
  // 对照组：现在 toAnthropicMessages 已跳过没有签名的思考块；用「凑巧能过」的假上游证明用例本身没写错。
  await withUpstream(
    (captured) => {
      const problem = anthropicReplayProblem(captured.body);
      return problem ? reject(problem) : { status: 200, body: anthropicTextReply('继续') };
    },
    async (baseUrl, captured) => {
      const profile = profileAt(baseUrl, 'anthropic', 'claude-sonnet-4-5');
      const truncatedHistory = [
        userMessage('u1', [text('想一个很难的问题')]),
        assistantMessage('a1', [
          // 被输出上限截断的思考：没有 signature。
          { type: 'thinking', text: '想到一半就被截断了' },
          // 加密块缺 data 时同样没有完整凭证。
          { type: 'thinking', text: '[思考内容已加密]' },
          text('被截断的回复'),
        ]),
        userMessage('u2', [text('继续')]),
      ];
      await directChat(profile, 'claude-sonnet-4-5', truncatedHistory, [BASH_TOOL]);
      const sent = JSON.stringify(captured[0]?.body);
      assert.equal(sent.includes('想到一半就被截断了'), false, '没有 signature 的思考块不应出现在请求体里');
      assert.equal(sent.includes('[思考内容已加密]'), false, '缺少 data 的加密块不应出现在请求体里');
      assert.equal(sent.includes('"signature":""'), false, '不应带出空的 signature 占位值');
      assert.equal(sent.includes('"data":""'), false, '不应带出空的 data 占位值');
    },
  );
});

// =====================================================================
// CONV-25 对话历史里的每个工具调用都有与它配对的结果
// =====================================================================

/** 三种悬空 tool_use：被中断、被输出截断、执行失败/崩溃遗留；各自位于不同 assistant 消息，其中一个在历史中间。 */
function danglingToolHistory(): Message[] {
  return [
    userMessage('u1', [text('开始')]),
    // 被中断：工具还没执行，也没有 tool_result。
    assistantMessage('a1', [{ type: 'tool_use', id: 'toolu_interrupted', name: 'Bash', input: { command: 'sleep 60' } }]),
    userMessage('u2', [text('别等了，换个做法')]),
    // 被输出截断：助手消息被截断，工具调用没有结果。
    assistantMessage('a2', [{ type: 'tool_use', id: 'toolu_truncated', name: 'Bash', input: { command: 'ls -R /' } }]),
    userMessage('u3', [text('继续')]),
    // 执行失败 / 崩溃遗留：结果没写进历史。
    assistantMessage('a3', [{ type: 'tool_use', id: 'toolu_failed', name: 'Bash', input: { command: 'false' } }]),
    userMessage('u4', [text('现在说说结果')]),
  ];
}

test('[CONV-25] Anthropic：历史里悬空的 tool_use 都补上配对的 tool_result，请求成功', async () => {
  await withUpstream(
    (captured) => {
      const problem = anthropicPairingProblem(captured.body);
      return problem ? reject(problem) : { status: 200, body: anthropicTextReply('结果如下') };
    },
    async (baseUrl, captured) => {
      const profile = profileAt(baseUrl, 'anthropic', 'claude-sonnet-4-5');
      try {
        await directChat(profile, 'claude-sonnet-4-5', danglingToolHistory(), [BASH_TOOL]);
      } catch (err) {
        failDueToUpstream(captured, 1);
      }
      const sent = JSON.stringify(captured[0]?.body);
      for (const id of ['toolu_interrupted', 'toolu_truncated', 'toolu_failed']) {
        assert.ok(sent.includes(`"tool_use_id":"${id}"`), `${id} 应有配对的 tool_result`);
      }
    },
  );
});

test('[CONV-25] OpenAI 兼容：历史里悬空的 tool_calls 都补上配对的 tool 消息，请求成功', async () => {
  await withUpstream(
    (captured) => {
      const problem = openaiPairingProblem(captured.body) ?? genericOpenAiProblem(captured.body);
      return problem ? rejectOpenAI(problem) : { status: 200, body: openaiTextReply('结果如下') };
    },
    async (baseUrl, captured) => {
      const profile = profileAt(baseUrl, 'openai-compatible', 'gpt-4o-mini');
      try {
        await directChat(profile, 'gpt-4o-mini', danglingToolHistory(), [BASH_TOOL]);
      } catch (err) {
        failDueToUpstream(captured, 1);
      }
      const sent = JSON.stringify(captured[0]?.body);
      for (const id of ['toolu_interrupted', 'toolu_truncated', 'toolu_failed']) {
        assert.ok(sent.includes(`"tool_call_id":"${id}"`), `${id} 应有配对的 tool 消息`);
      }
    },
  );
});
