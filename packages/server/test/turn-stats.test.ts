// 轮的统计：用量、耗时、上下文占用与子代理用量由服务端给出（TREE-30/CONV-26）。
// 纯函数用例移植自 web 的 lib/turnUsage.test.ts；其余断言走 Host 的公开入口。
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ContentBlock, Message, ProfileInput, ServerMsg, Usage } from '@tandem/protocol';
import { MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import { Host as HostClass } from '../src/host.js';
import { turnMarks, type TurnSubagent } from '../src/conversation/index.js';
import { estimateMessageTokens } from '../src/util/tokens.js';
import type { SessionRecord } from '../src/types.js';

let seq = 0;

function user(id: string, text: string, createdAt: number): Message {
  return { id, role: 'user', content: [{ type: 'text', text }], createdAt };
}

function assistant(id: string, createdAt: number, usage?: Usage, content?: Message['content']): Message {
  return {
    id,
    role: 'assistant',
    content: content ?? [{ type: 'text', text: 'ok' }],
    createdAt,
    ...(usage ? { usage } : {}),
  };
}

function subagent(
  id: string,
  parentId: string | undefined,
  parentToolUseId: string | undefined,
  usage?: Usage,
): TurnSubagent {
  return {
    id,
    ...(parentId ? { parentId } : {}),
    ...(parentToolUseId ? { parentToolUseId } : {}),
    ...(usage ? { usage } : {}),
  };
}

test('按用户轮次汇总 assistant 用量与缓存读写', () => {
  const t = 1_000;
  const messages = [
    user('u1', '第一轮', t),
    assistant('a1', t + 10, {
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadTokens: 3000,
      cacheWriteTokens: 0,
      costUsd: 0.002,
    }),
    assistant('a2', t + 20, { inputTokens: 0, outputTokens: 100, cacheReadTokens: 1000, costUsd: 0.001 }),
    user('u2', '第二轮', t + 100),
    assistant('a3', t + 110, { inputTokens: 500, outputTokens: 50, costUsd: 0.0004 }),
  ];
  const marks = turnMarks(messages);
  assert.equal(marks.length, 2);
  const first = marks[0]!.stats.usage;
  assert.ok(first);
  assert.equal(first.inputTokens, 1000);
  assert.equal(first.outputTokens, 300);
  assert.equal(first.cacheReadTokens, 4000);
  assert.equal(first.cacheWriteTokens, 0);
  assert.ok(Math.abs((first.costUsd ?? 0) - 0.003) < 1e-9);
  assert.ok(Math.abs((marks[1]!.stats.usage?.costUsd ?? 0) - 0.0004) < 1e-9);
});

test('没有任何一条带 costUsd 时 usage 里不带 costUsd；没有回复时整个 usage 不带', () => {
  const t = 2_000;
  const messages = [
    user('u1', '没有回复', t),
    user('u2', '有回复', t + 10),
    assistant('a1', t + 20, { inputTokens: 1, outputTokens: 2 }),
  ];
  const marks = turnMarks(messages);
  assert.equal(marks[0]!.stats.usage, undefined);
  assert.ok(marks[1]!.stats.usage);
  assert.equal(marks[1]!.stats.usage!.costUsd, undefined);
});

test('计入该轮 Task 子代理与孙代理的用量，并标注含子代理', () => {
  const t = 10_000;
  const task: ContentBlock = {
    type: 'tool_use',
    id: 'tool-task',
    name: 'Task',
    input: { description: '跑测试', prompt: 'npm test' },
  };
  const messages = [
    user('u1', '派个子代理', t),
    assistant('a1', t + 10, { inputTokens: 100, outputTokens: 20, costUsd: 0.01 }, [
      { type: 'text', text: '交给执行者' },
      task,
    ]),
    user('u2', '下一轮', t + 8_000),
    assistant('a2', t + 8_010, { inputTokens: 1, outputTokens: 1, costUsd: 0 }),
  ];
  const subs: TurnSubagent[] = [
    subagent('sub1', 's1', 'tool-task', { inputTokens: 50, outputTokens: 10, costUsd: 0.001 }),
    subagent('sub2', 'sub1', undefined, { inputTokens: 5, outputTokens: 5, costUsd: 0.0001 }),
    // 其他轮的派发不应混入
    subagent('sub3', 's1', 'tool-later', { inputTokens: 999, outputTokens: 999, costUsd: 9 }),
    // 没有 parentToolUseId 的子代理不归到任何一轮
    subagent('sub4', 's1', undefined, { inputTokens: 777, outputTokens: 777, costUsd: 7 }),
  ];
  const usage = turnMarks(messages, { sessionId: 's1', subagents: () => subs })[0]!.stats.usage;
  assert.ok(usage);
  assert.equal(usage.inputTokens, 155);
  assert.equal(usage.outputTokens, 35);
  assert.ok(Math.abs((usage.costUsd ?? 0) - 0.0111) < 1e-9);
  assert.equal(turnMarks(messages, { sessionId: 's1', subagents: () => subs })[0]!.stats.subagents, true);
  // 其它会话的子代理不并入
  assert.equal(turnMarks(messages, { sessionId: 'other', subagents: () => subs })[0]!.stats.subagents, undefined);
});

test('没有 parentToolUseId 的子代理会话不并入任何一轮', () => {
  const t = 20_000;
  const task: ContentBlock = { type: 'tool_use', id: 'tool-task', name: 'Task', input: { description: '跑测试' } };
  const messages = [
    user('u1', '派个子代理', t),
    assistant('a1', t + 10, { inputTokens: 100, outputTokens: 20 }, [task]),
  ];
  const subs: TurnSubagent[] = [subagent('sub1', 's1', undefined, { inputTokens: 50, outputTokens: 10 })];
  const stats = turnMarks(messages, { sessionId: 's1', subagents: () => subs })[0]!.stats;
  assert.equal(stats.subagents, undefined);
  assert.equal(stats.usage?.inputTokens, 100);
  assert.equal(stats.usage?.outputTokens, 20);
});

test('上下文占用按「本次用户发言到下一条用户发言」之间的全部内容计（服务端估算口径）', () => {
  const t = 30_000;
  const toolResult: Message = {
    id: `u${++seq}`,
    role: 'user',
    content: [{ type: 'tool_result', toolUseId: 'tu1', content: '输出'.repeat(400) }],
    createdAt: t + 20,
  };
  const messages: Message[] = [
    user('u1', '第一轮', t),
    assistant('a1', t + 10, undefined, [
      { type: 'text', text: '先读文件' },
      { type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'src/long.ts' } },
    ]),
    toolResult,
    assistant('a2', t + 30, { inputTokens: 10, outputTokens: 5, costUsd: 0.001 }),
    user('u2', '第二轮', t + 100),
    assistant('a3', t + 110, { inputTokens: 1, outputTokens: 1, costUsd: 0.0001 }),
  ];
  const marks = turnMarks(messages);
  const expectedFirst = [messages[0]!, messages[1]!, toolResult, messages[3]!].reduce(
    (sum, message) => sum + estimateMessageTokens(message),
    0,
  );
  assert.equal(marks[0]!.stats.contextTokens, expectedFirst);
  assert.ok(marks[0]!.stats.contextTokens > marks[1]!.stats.contextTokens * 5);
  assert.equal(
    marks[1]!.stats.contextTokens,
    estimateMessageTokens(messages[4]!) + estimateMessageTokens(messages[5]!),
  );
});

test('按轮汇总模型耗时、工具耗时，首 token 取第一次请求', () => {
  const t = 40_000;
  const messages: Message[] = [
    user('u1', '跑个任务', t),
    { ...assistant('a1', t + 10, { inputTokens: 10, outputTokens: 5, costUsd: 0.001 }), durationMs: 12_300, ttftMs: 800 },
    {
      id: 'u2',
      role: 'user',
      content: [{ type: 'tool_result', toolUseId: 'tu1', content: '完成' }],
      createdAt: t + 20,
      toolDurationMs: 40_000,
    },
    { ...assistant('a2', t + 30, { inputTokens: 5, outputTokens: 2, costUsd: 0.0005 }), durationMs: 5_000, ttftMs: 300 },
    user('u3', '下一轮', t + 60_000),
  ];
  const stats = turnMarks(messages)[0]!.stats;
  assert.equal(stats.durationMs, 17_300);
  assert.equal(stats.toolDurationMs, 40_000);
  assert.equal(stats.firstTokenMs, 800);
});

// ---------- Host：message_end 的 turn.stats 与快照一致 ----------

function sse(text: string): string {
  return [
    `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 0 } } })}\n\n`,
    `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`,
    `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })}\n\n`,
    `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`,
    `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } })}\n\n`,
    `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
  ].join('');
}

interface Fixture {
  host: HostClass;
  sessionId: string;
  home: string;
  cwd: string;
  close: () => Promise<void>;
}

async function makeHost(): Promise<Fixture> {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-stats-'));
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'tandem-stats-cwd-'));
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      void raw;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(sse('回复'));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  // 夹具型号要有单价才能发送（MODEL-35）：官方表里放一条只有单价的条目，上限与上下文由账号里的显式设置决定。
  writeFileSync(
    path.join(home, 'model-prices.json'),
    JSON.stringify({
      version: MODEL_PRICE_TABLE_VERSION,
      vendors: [
        { id: 'stats-vendor', label: '轮统计', source: 'http://127.0.0.1:9/pricing', rules: [], models: [{ model: 'claude-stats', input: 1, output: 2 }] },
      ],
    }),
  );
  const host = new HostClass(undefined, home, { remote: true });
  const profile = host.profiles.create({
    name: '轮统计账号',
    kind: 'anthropic',
    baseUrl: `http://127.0.0.1:${port}`,
    apiKey: 'sk-stats',
    models: ['claude-stats'],
    defaultModel: 'claude-stats',
    modelCapabilities: { 'claude-stats': { maxOutputTokens: 64_000, contextWindow: 200_000 } },
  } as ProfileInput);
  const session = await host.createSession({
    cwd,
    profileId: profile.id,
    model: 'claude-stats',
    delegation: 'none',
    title: '轮统计',
  });
  return {
    host,
    sessionId: session.id,
    home,
    cwd,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await host.shutdown().catch(() => {});
      rmSync(home, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    },
  };
}

function record(host: HostClass, sessionId: string): { events: ServerMsg[]; close: () => void } {
  const events: ServerMsg[] = [];
  const client = {
    readyState: 1,
    send: (data: string) => events.push(JSON.parse(data) as ServerMsg),
  };
  host.hub.add(client);
  host.hub.subscribe(client, sessionId);
  return { events, close: () => host.hub.remove(client) };
}

test('message_end 带的 turn.stats 与随后取快照得到的同一轮 stats 相同', async () => {
  const env = await makeHost();
  const recording = record(env.host, env.sessionId);
  try {
    await env.host.send(env.sessionId, [{ type: 'text', text: '这一轮的问题' }]);
    const session = env.host.toSession(env.host.getSession(env.sessionId)!);
    assert.equal(session.turns.length, 1);
    const endEvent = recording.events.find(
      (event): event is Extract<ServerMsg, { type: 'message_end' }> =>
        event.type === 'message_end' && event.message.role === 'assistant',
    );
    assert.ok(endEvent, '助手消息的 message_end 没有下发');
    assert.ok(endEvent.turn, 'message_end 应带所属轮的标记');
    assert.deepEqual(endEvent.turn.stats, session.turns[0]!.stats, 'message_end 与快照的同一轮统计不一致');
    assert.ok((endEvent.turn.stats.usage?.inputTokens ?? 0) > 0);
  } finally {
    recording.close();
    await env.close();
  }
});

test('子代理会话的用量并入派出它的那一轮', async () => {
  const env = await makeHost();
  try {
    const rec = env.host.getSession(env.sessionId)!;
    const task: ContentBlock = { type: 'tool_use', id: 'tool-task', name: 'Task', input: { description: '跑测试' } };
    rec.messages = [
      { id: 'u1', role: 'user', content: [{ type: 'text', text: '派个子代理' }], createdAt: 1_000 },
      {
        id: 'a1',
        role: 'assistant',
        content: [{ type: 'text', text: '交给执行者' }, task],
        createdAt: 1_010,
        usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.001 },
      },
    ];
    const sub: SessionRecord = {
      ...rec,
      id: 'sub-1',
      title: '跑测试',
      parentId: rec.id,
      parentToolUseId: 'tool-task',
      depth: 1,
      messages: [
        { id: 'su1', role: 'user', content: [{ type: 'text', text: '任务' }], createdAt: 1_020 },
        {
          id: 'sa1',
          role: 'assistant',
          content: [{ type: 'text', text: '完成' }],
          createdAt: 1_030,
          usage: { inputTokens: 50, outputTokens: 5, costUsd: 0.002 },
        },
      ],
      lines: [],
      todos: [],
      usage: { inputTokens: 0, outputTokens: 0 },
    };
    env.host.store.add(sub);
    const stats = env.host.toSession(rec).turns[0]!.stats;
    assert.equal(stats.subagents, true);
    assert.equal(stats.usage?.inputTokens, 60);
    assert.equal(stats.usage?.outputTokens, 7);
    assert.ok(Math.abs((stats.usage?.costUsd ?? 0) - 0.003) < 1e-9);
  } finally {
    await env.close();
  }
});
