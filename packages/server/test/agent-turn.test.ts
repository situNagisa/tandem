// agent 循环的回归：SessionStart Hook 抛错后的收尾、恢复工具与正常执行共用上下文、
// MCP 工具定义缺失时报错、上下文超长且压缩失败时的错误、没有可用 Key 的错误文案。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Message, ProfileInput, ServerMsg } from '@tandem/protocol';
import { MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import { Host as HostClass } from '../src/host.js';
import { runTurn } from '../src/agent/loop.js';
import type { SessionRecord } from '../src/types.js';

const MODEL = 'agent-turn-model';

// ---------- 假上游 ----------

interface Captured {
  body: Record<string, any>;
}

type Reply = { status: number; body: string };

function sse(events: Array<Record<string, unknown>>): string {
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

function anthropicText(text: string): string {
  return sse([
    { type: 'message_start', message: { usage: { input_tokens: 3, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]);
}

/** 一次工具调用（Anthropic 流式）。input 会以 input_json_delta 一次性发出。 */
function anthropicToolUse(id: string, name: string, input: Record<string, unknown>): string {
  return sse([
    { type: 'message_start', message: { usage: { input_tokens: 3, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name, input: {} } },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
    },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]);
}

function writeModelTable(home: string): void {
  writeFileSync(
    path.join(home, 'model-prices.json'),
    JSON.stringify(
      {
        version: MODEL_PRICE_TABLE_VERSION,
        vendors: [
          {
            id: 'test-vendor',
            label: '测试厂商',
            source: 'https://example.test/pricing',
            updatedAt: '2026-11-28',
            rules: [
              {
                type: 'html-table',
                url: 'https://example.test/pricing',
                table: 'table',
                columns: { model: 0, input: 1, output: 2, maxOutputTokens: 3 },
              },
            ],
            models: [{ model: MODEL, input: 1, output: 2, maxOutputTokens: 64_000 }],
          },
        ],
      },
      null,
      2,
    ),
  );
}

async function withFixture(
  respond: (captured: Captured, attempt: number) => Reply,
  run: (host: HostClass, baseUrl: string, captured: Captured[], cwd: string) => Promise<void>,
): Promise<void> {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-agent-turn-'));
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'tandem-agent-turn-cwd-'));
  writeModelTable(home);
  const captured: Captured[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      let body: Record<string, any> = {};
      try {
        body = raw ? (JSON.parse(raw) as Record<string, any>) : {};
      } catch {
        body = {};
      }
      const entry: Captured = { body };
      captured.push(entry);
      const reply = respond(entry, captured.length);
      const stream = reply.status === 200 && /^(event:|data:)/.test(reply.body);
      res.writeHead(reply.status, { 'content-type': stream ? 'text/event-stream' : 'application/json' });
      res.end(reply.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const host = new HostClass(undefined, home);
  try {
    host.profiles.create({
      name: '循环测试账号',
      kind: 'anthropic',
      baseUrl,
      apiKey: 'sk-account',
      models: [MODEL],
      defaultModel: MODEL,
      modelCapabilities: { [MODEL]: { contextWindow: 200_000 } },
    } as unknown as ProfileInput);
    await run(host, baseUrl, captured, cwd);
  } finally {
    await host.shutdown().catch(() => {});
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function newSession(
  host: HostClass,
  cwd: string,
  options: { groupId?: string; permissionMode?: 'default' | 'bypassPermissions' } = {},
): Promise<SessionRecord> {
  const profile = host.profiles.list()[0]!;
  const session = await host.createSession({
    cwd,
    profileId: profile.id,
    ...(options.groupId ? { groupId: options.groupId } : {}),
    model: MODEL,
    permissionMode: options.permissionMode ?? 'bypassPermissions',
    title: '循环测试',
  });
  session.messages.push({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: '开始' }],
    createdAt: Date.now(),
  });
  return session;
}

function toolResults(rec: SessionRecord): Array<Extract<Message['content'][number], { type: 'tool_result' }>> {
  return rec.messages.flatMap((message) =>
    message.content.filter((block): block is Extract<Message['content'][number], { type: 'tool_result' }> => block.type === 'tool_result'),
  );
}

function recordEvents(host: HostClass, sessionId: string): { events: ServerMsg[]; close: () => void } {
  const events: ServerMsg[] = [];
  const client = {
    readyState: 1,
    send: (data: string) => events.push(JSON.parse(data) as ServerMsg),
  };
  host.hub.add(client);
  host.hub.subscribe(client, sessionId);
  return { events, close: () => host.hub.remove(client) };
}

// ---------- A1：SessionStart Hook 抛错 ----------

test('[agent] SessionStart Hook 抛错：本轮按错误收尾，运行状态复位并下发 turn_end', async () => {
  await withFixture(
    () => ({ status: 200, body: anthropicText('不应走到请求') }),
    async (host, _baseUrl, captured, cwd) => {
      const session = await newSession(host, cwd);
      const recording = recordEvents(host, session.id);
      const original = host.runHooks.bind(host);
      (host as unknown as { runHooks: typeof host.runHooks }).runHooks = async (rec, entries, event, options) => {
        if (event === 'SessionStart') throw new Error('SessionStart 坏了');
        return original(rec, entries, event, options);
      };
      try {
        const result = await runTurn(host, session);
        assert.equal(result.reason, 'error');
        assert.match(result.error ?? '', /SessionStart 坏了/);
        assert.equal(host.ensureRuntime(session.id).running, false, '运行状态没有复位');
        assert.equal(session.status, 'error');
        const end = recording.events.find(
          (event): event is Extract<ServerMsg, { type: 'turn_end' }> => event.type === 'turn_end',
        );
        assert.ok(end, '没有下发 turn_end');
        assert.match(end.error ?? '', /SessionStart 坏了/);
        assert.equal(captured.length, 0, 'Hook 抛错后不应该请求上游');
      } finally {
        recording.close();
      }
    },
  );
});

// ---------- A2：恢复时重放工具与正常执行共用上下文 ----------

test('[agent] 恢复时重放的只读工具用同一份工具上下文（WikiRead 能看到 Wiki 存储）', async () => {
  await withFixture(
    () => ({ status: 200, body: anthropicText('继续完成') }),
    async (host, _baseUrl, _captured, cwd) => {
      const session = await newSession(host, cwd);
      session.messages.push({
        id: randomUUID(),
        role: 'assistant',
        createdAt: Date.now(),
        content: [{ type: 'tool_use', id: 'toolu_recovered', name: 'WikiRead', input: { page: 'overview' } }],
      });
      const result = await runTurn(host, session, { resume: { pendingPermissions: [] } });
      assert.equal(result.reason, 'done', result.error);
      const recovered = toolResults(session).find((block) => block.toolUseId === 'toolu_recovered');
      assert.ok(recovered, '恢复时没有补上 WikiRead 的 tool_result');
      assert.match(
        String(recovered.content),
        /本项目还没有 Wiki/,
        `恢复时工具拿不到 Wiki 存储：${String(recovered.content)}`,
      );
    },
  );
});

// ---------- A3：MCP 工具定义缺失 ----------

test('[agent] mcp__ 工具没有服务器定义时报错，错误里带工具名', async () => {
  await withFixture(
    (_captured, attempt) =>
      attempt === 1
        ? { status: 200, body: anthropicToolUse('toolu_missing_mcp', 'mcp__missing__probe', {}) }
        : { status: 200, body: anthropicText('收到') },
    async (host, _baseUrl, _captured, cwd) => {
      const session = await newSession(host, cwd);
      const result = await runTurn(host, session);
      assert.equal(result.reason, 'done', result.error);
      const resultBlock = toolResults(session).find((block) => block.toolUseId === 'toolu_missing_mcp');
      assert.ok(resultBlock, '没有该工具调用的结果');
      assert.equal(resultBlock.isError, true);
      assert.match(String(resultBlock.content), /mcp__missing__probe/);
      assert.match(String(resultBlock.content), /MCP/);
    },
  );
});

// ---------- A4：上下文超长且压缩失败 ----------

test('[agent] 上下文超长且压缩失败：错误写明两件事并带上压缩失败的原因', async () => {
  await withFixture(
    (captured) => {
      const body = captured.body;
      if (!Array.isArray(body.messages)) return { status: 404, body: '{"error":"not found"}' };
      const tools = body.tools;
      const isCompact = !Array.isArray(tools) || tools.length === 0;
      if (isCompact) {
        return { status: 500, body: JSON.stringify({ error: { message: '摘要请求失败：compress boom' } }) };
      }
      return {
        status: 400,
        body: JSON.stringify({ type: 'error', error: { message: 'prompt is too long: maximum context length exceeded' } }),
      };
    },
    async (host, _baseUrl, _captured, cwd) => {
      const session = await newSession(host, cwd);
      const result = await runTurn(host, session);
      assert.equal(result.reason, 'error');
      assert.match(result.error ?? '', /上下文超长/);
      assert.match(result.error ?? '', /压缩失败/);
      assert.match(result.error ?? '', /compress boom/);
      assert.match(result.error ?? '', new RegExp(session.id));
    },
  );
});

// ---------- A5：没有可用 Key ----------

test('[agent] 分组 Key 全部停用：错误写明会话与分组，文案只有一处', async () => {
  await withFixture(
    () => ({ status: 200, body: anthropicText('不应请求') }),
    async (host, baseUrl, _captured, cwd) => {
      const profile = host.profiles.list()[0]!;
      host.profiles.update(profile.id, {
        groups: [
          {
            id: 'g-nokey',
            name: '全停用分组',
            apiKey: 'sk-group',
            apiKeys: [{ id: 'k-disabled', apiKey: 'sk-k1', disabled: true }],
            models: [MODEL],
            defaultModel: MODEL,
          },
        ],
      } as unknown as Partial<ProfileInput>);
      host.config.handoff = { policy: 'off' };
      void baseUrl;
      const session = await newSession(host, cwd, {
        groupId: 'g-nokey',
      });
      const result = await runTurn(host, session);
      assert.equal(result.reason, 'error');
      assert.match(result.error ?? '', /没有可用的 API Key/);
      assert.match(result.error ?? '', new RegExp(session.id));
      assert.match(result.error ?? '', /g-nokey/);
    },
  );
});
