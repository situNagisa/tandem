// 回复原样回传的补充单测：DeepSeek 家族判断（看映射后的上游 id）、签名分片拼接、
// 发给客户端的出口剥掉签名（落盘与上游请求不受影响）。
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { ContentBlock, Message, ProviderKind } from '@tandem/protocol';
import { Hub } from '../src/events.js';
import { reasoningReplayFor } from '../src/providers/capabilities.js';
import { streamChat } from '../src/providers/index.js';
import { stripContentCredentials, stripMessagesCredentials } from '../src/redact.js';
import type { StoredProfile, ToolDefinition } from '../src/types.js';

function sse(events: Array<Record<string, unknown>>): string {
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

function openaiSse(chunks: Array<Record<string, unknown>>): string {
  return `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')}data: [DONE]\n\n`;
}

async function withUpstream(
  reply: string,
  run: (baseUrl: string, captured: Array<Record<string, any>>) => Promise<void>,
): Promise<void> {
  const captured: Array<Record<string, any>> = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      try {
        captured.push(raw ? (JSON.parse(raw) as Record<string, any>) : {});
      } catch {
        captured.push({});
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(reply);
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

function profileAt(baseUrl: string, kind: ProviderKind, model: string): StoredProfile {
  return {
    id: 'p-units',
    name: '假上游',
    kind,
    baseUrl,
    apiKey: 'sk-test',
    models: [model],
    defaultModel: model,
    createdAt: 1,
  };
}

async function chat(profile: StoredProfile, model: string, tools: ToolDefinition[]): Promise<ContentBlock[]> {
  const blocks: ContentBlock[] = [];
  await streamChat({
    profile,
    model,
    system: 'sys',
    messages: [{ id: 'u1', role: 'user', content: [{ type: 'text', text: '你好' }], createdAt: 1 }],
    tools,
    blocks,
    signal: new AbortController().signal,
    idleTimeoutSec: 30,
    maxTokens: 4096,
    onBlockStart: () => {},
    onText: () => {},
    onToolInput: () => {},
  });
  return blocks;
}

test('DeepSeek 家族：模型名或映射后的上游 id 命中 deepseek 都判定', () => {
  assert.equal(reasoningReplayFor('openai-compatible', 'deepseek-v4-pro'), 'reasoning_content');
  assert.equal(
    reasoningReplayFor('openai-compatible', 'my-fast-model', 'deepseek-v4-pro'),
    'reasoning_content',
    '会话模型名被改名时按上游 id 判定',
  );
  assert.equal(reasoningReplayFor('openai', '我的深度思考', 'DeepSeek-V3'), 'reasoning_content', '不区分大小写');
  assert.equal(reasoningReplayFor('openai-compatible', 'gpt-4o-mini', 'gpt-4o-mini-2024-07-18'), undefined);
  assert.equal(reasoningReplayFor('tandem-gateway', 'deepseek-v4-pro', 'deepseek-v4-pro'), undefined);
  assert.equal(reasoningReplayFor('gemini', 'gemini-3-pro', 'gemini-3-pro'), 'thought_signature');
});

test('Anthropic 签名分两段 delta 到达时拼接完整', async () => {
  const part1 = 'sig_first_half_';
  const part2 = 'sig_second_half';
  const reply = sse([
    { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '想想' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: part1 } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: part2 } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
    { type: 'message_stop' },
  ]);
  await withUpstream(reply, async (baseUrl) => {
    const blocks = await chat(profileAt(baseUrl, 'anthropic', 'claude-sonnet-4-5'), 'claude-sonnet-4-5', []);
    assert.equal((blocks[0] as { signature?: string })?.signature, `${part1}${part2}`);
  });
});

test('OpenAI 兼容：thought_signature 分两段 delta 到达时拼接完整', async () => {
  const part1 = 'thought_first_half_';
  const part2 = 'thought_second_half';
  const reply = openaiSse([
    {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'call_1',
                type: 'function',
                function: { name: 'Bash', arguments: '' },
                extra_content: { google: { thought_signature: part1 } },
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
          delta: {
            tool_calls: [
              { index: 0, function: { arguments: '{}' }, extra_content: { google: { thought_signature: part2 } } },
            ],
          },
        },
      ],
    },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
  ]);
  await withUpstream(reply, async (baseUrl) => {
    const tool: ToolDefinition = {
      name: 'Bash',
      description: 'run',
      inputSchema: { type: 'object' },
      readOnly: false,
      requiresApproval: false,
    };
    const blocks = await chat(profileAt(baseUrl, 'gemini', 'gemini-3-pro'), 'gemini-3-pro', [tool]);
    const block = blocks.find((item) => item.type === 'tool_use') as { thoughtSignature?: string } | undefined;
    assert.equal(block?.thoughtSignature, `${part1}${part2}`);
  });
});

test('剥掉凭证只发生在副本上，原消息与落盘内容保持完整', () => {
  const message: Message = {
    id: 'a1',
    role: 'assistant',
    content: [
      { type: 'thinking', text: '想一下', signature: 'sig-1', redacted: 'enc-1' },
      { type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'ls' }, thoughtSignature: 'thought-1' },
      { type: 'text', text: '正文' },
    ],
    createdAt: 1,
  };
  const [stripped] = stripMessagesCredentials([message]);
  const json = JSON.stringify(stripped);
  for (const value of ['sig-1', 'enc-1', 'thought-1']) assert.equal(json.includes(value), false, value);
  assert.equal(stripped?.content[2]?.type, 'text');
  // 原对象不动：落盘与发给上游的请求仍带完整凭证。
  assert.equal((message.content[0] as { signature?: string }).signature, 'sig-1');
  assert.equal((message.content[1] as { thoughtSignature?: string }).thoughtSignature, 'thought-1');
  assert.equal(stripContentCredentials(message.content[2]!), message.content[2]);
});

test('WS 出口：message_end / block_start 推送里不含签名，缓冲区对外同样剥掉', () => {
  const message: Message = {
    id: 'a1',
    role: 'assistant',
    content: [{ type: 'thinking', text: '想', signature: 'sig-ws' }],
    createdAt: 1,
  };
  const sent: string[] = [];
  const client = { readyState: 1, send: (data: string) => sent.push(data) };
  const hub = new Hub();
  hub.add(client);
  hub.subscribe(client, 's1');
  hub.broadcastSession('s1', { type: 'message_end', sessionId: 's1', message });
  hub.broadcastSession('s1', {
    type: 'block_delta',
    sessionId: 's1',
    messageId: 'a1',
    index: 0,
    delta: { kind: 'block_start', block: { type: 'thinking', text: '想', signature: 'sig-ws' } },
  });
  assert.equal(sent.length, 2);
  for (const payload of sent) assert.equal(payload.includes('sig-ws'), false, payload);
  // 断线重放走同一出口：也不含签名。
  const replayed: string[] = [];
  const late = { readyState: 1, send: (data: string) => replayed.push(data) };
  hub.add(late);
  for (const event of hub.replay('s1', 0) ?? []) hub.send(late, event);
  assert.equal(replayed.length, 2);
  for (const payload of replayed) assert.equal(payload.includes('sig-ws'), false, payload);
});
