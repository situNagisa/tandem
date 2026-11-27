// 输出被上限截断时的历史（CONV-20）：说明文字只用于界面，不进入发给上游的历史。
// 助手消息里只剩无签名思考块 → 转换时被跳过、前后两条用户消息合并；不加占位。
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import test from 'node:test';
import type { Message, ProfileInput } from '@tandem/protocol';
import { Host as HostClass } from '../src/host.js';
import { runTurn } from '../src/agent/loop.js';
import { toAnthropicMessages } from '../src/providers/anthropic.js';
import { toOpenAIMessages } from '../src/providers/openai.js';

function sse(events: Array<Record<string, unknown>>): string {
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

const TRUNCATED_THINKING = sse([
  { type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 0 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
  {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'thinking_delta', thinking: '推理到一半就到达了上限。' },
  },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 128_000 } },
  { type: 'message_stop' },
]);

/** [user, assistant(只有无签名 thinking 块), user]，模拟被截断回合之后又发了一条消息。 */
function truncatedHistory(): Message[] {
  return [
    { id: 'u1', role: 'user', content: [{ type: 'text', text: '第一条' }], createdAt: 1 },
    { id: 'a1', role: 'assistant', content: [{ type: 'thinking', text: '推理到一半' }], createdAt: 2 },
    { id: 'u2', role: 'user', content: [{ type: 'text', text: '第二条' }], createdAt: 3 },
  ] as Message[];
}

test('Anthropic：无签名思考块跳过，前后两条用户消息合并成一条，不含截断说明', () => {
  const out = toAnthropicMessages(truncatedHistory());
  assert.equal(out.length, 1);
  assert.equal(out[0].role, 'user');
  assert.deepEqual(
    out[0].content,
    [
      { type: 'text', text: '第一条' },
      { type: 'text', text: '第二条' },
    ],
  );
  assert.equal(JSON.stringify(out).includes('截断'), false);
});

test('OpenAI 兼容：无签名思考块跳过，不发助手消息，不含截断说明', () => {
  const out = toOpenAIMessages(truncatedHistory(), 'sys');
  assert.equal(out.some((message) => message.role === 'assistant'), false);
  const userTexts = out
    .filter((message) => message.role === 'user')
    .flatMap((message) => (Array.isArray(message.content) ? message.content : [{ text: message.content }]))
    .map((part: { text?: string }) => part.text ?? '');
  assert.ok(userTexts.includes('第一条'));
  assert.ok(userTexts.includes('第二条'));
  assert.equal(JSON.stringify(out).includes('截断'), false);
});

test('循环：被截断后助手消息不含说明文字，会话按出错结束，错误文案含上限值', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-trunc-'));
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'tandem-trunc-cwd-'));
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(TRUNCATED_THINKING);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const host = new HostClass(undefined, home, { remote: true });
  try {
    const profile = await host.profiles.create({
      name: '输出上限',
      kind: 'anthropic',
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: 'sk-test',
      models: ['claude-sonnet-5-5'],
      defaultModel: 'claude-sonnet-5-5',
    } as ProfileInput);
    const session = await host.createSession({
      cwd,
      profileId: profile.id,
      model: 'claude-sonnet-5-5',
      permissionMode: 'bypassPermissions',
      title: '截断历史',
    });
    session.messages.push({
      id: 'u1',
      role: 'user',
      content: [{ type: 'text', text: '请回答' }],
      createdAt: Date.now(),
    });
    const first = await runTurn(host, session);
    assert.equal(first.reason, 'error');
    assert.match(first.error ?? '', /128000/);
    // 落盘的助手消息只剩思考块，没有把错误说明塞进正文。
    const assistant = session.messages.find((message) => message.role === 'assistant');
    assert.ok(assistant);
    assert.equal(assistant.content.some((block) => block.type === 'text'), false);
    assert.equal(JSON.stringify(session.messages).includes('截断：本次输出全部是思考'), false);
  } finally {
    host.accounts.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});
