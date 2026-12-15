// 账号/分组数据变化时向所有连接广播 profiles_changed：账号保存与删除。
// 上游纠正输出上限不再改账号数据（MODEL-20）：不广播，只在本轮出一条提示，值不落盘。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ProfileInput, ServerWsMessage } from '@tandem/protocol';
import { MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import { runTurn } from '../src/agent/loop.js';
import { Host as HostClass } from '../src/host.js';
import { createApp } from '../src/server.js';

const MODEL = 'limit-event-model';

function sse(events: Array<Record<string, unknown>>): string {
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

const OK = sse([
  { type: 'message_start', message: { usage: { input_tokens: 3, output_tokens: 0 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
  { type: 'message_stop' },
]);

async function withUpstream(
  respond: (body: Record<string, unknown>, attempt: number) => { status: number; body: string },
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  let attempt = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      attempt += 1;
      const out = respond(JSON.parse(raw || '{}') as Record<string, unknown>, attempt);
      res.writeHead(out.status, { 'content-type': out.status === 200 ? 'text/event-stream' : 'application/json' });
      res.end(out.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function writeTable(home: string): void {
  writeFileSync(
    path.join(home, 'model-prices.json'),
    JSON.stringify({
      version: MODEL_PRICE_TABLE_VERSION,
      vendors: [
        {
          id: 'test-vendor',
          label: '测试厂商',
          source: 'https://example.test/pricing',
          updatedAt: '2026-11-27',
          rules: [{ type: 'json', url: 'https://example.test/pricing', path: 'models' }],
          models: [{ model: MODEL, input: 1, output: 2, maxOutputTokens: 50_000, contextWindow: 200_000 }],
        },
      ],
    }),
  );
}

test('上游纠正输出上限：只提示去价格页手填，不落盘、不广播 profiles_changed', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-profile-event-'));
  writeTable(home);
  const events: ServerWsMessage[] = [];
  try {
    await withUpstream(
      (_body, attemptN) =>
        attemptN === 1
          ? {
              status: 400,
              body: JSON.stringify({
                type: 'error',
                error: {
                  type: 'invalid_request_error',
                  message: `max_tokens: 50000 > 32000, which is the maximum allowed number of output tokens for ${MODEL}`,
                },
              }),
            }
          : { status: 200, body: OK },
      async (baseUrl) => {
        const host = new HostClass(undefined, home, { remote: true });
        try {
          host.hub.broadcastAll = (message: ServerWsMessage) => {
            events.push(message);
          };
          const profile = host.profiles.create({
            name: '事件账号',
            kind: 'anthropic',
            baseUrl,
            apiKey: 'sk-event',
            models: [MODEL],
            defaultModel: MODEL,
            groups: [{ id: 'g-event', name: '事件分组', apiKey: 'sk-event-group', models: [MODEL], defaultModel: MODEL }],
          } as unknown as ProfileInput);
          const session = await host.createSession({
            cwd: home,
            profileId: profile.id,
            groupId: 'g-event',
            model: MODEL,
            delegation: 'none',
            title: '事件',
          });
          session.messages.push({
            id: randomUUID(),
            role: 'user',
            content: [{ type: 'text', text: '纠正' }],
            createdAt: Date.now(),
          });
          const result = await runTurn(host, session);
          assert.equal(result.reason, 'done', result.error);
          assert.equal(
            events.some((event) => event.type === 'profiles_changed'),
            false,
            '纠正上限不应再广播 profiles_changed',
          );
          const notices = session.messages
            .filter((message) => message.notice)
            .map((message) => message.content.map((block) => (block.type === 'text' ? block.text : '')).join(''));
          assert.equal(
            notices.find((text) => text.includes('当前请求最大输出')),
            '当前请求最大输出为：50000，上游最大输出值为：32000，请到"模型价格"页调整该值',
            `没有按契约给出提示：${JSON.stringify(notices)}`,
          );
          const group = host.profiles.get(profile.id)?.groups?.[0] as unknown as Record<string, unknown>;
          assert.equal('modelCapabilities' in group, false, '纠正值不应写进分组');
        } finally {
          await host.shutdown().catch(() => {});
        }
      },
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('账号创建、保存、删除成功后广播 profiles_changed', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-profile-event-routes-'));
  writeTable(home);
  try {
    const host = new HostClass(undefined, home, { remote: true });
    const app = await createApp(host);
    const events: ServerWsMessage[] = [];
    host.hub.broadcastAll = (message: ServerWsMessage) => {
      events.push(message);
    };
    const auth = { authorization: `Bearer ${host.config.token}` };
    try {
      const created = await app.inject({
        method: 'POST',
        url: '/api/profiles',
        headers: auth,
        payload: { name: '路由事件账号', kind: 'anthropic', baseUrl: 'http://127.0.0.1:1', apiKey: 'sk', models: [MODEL], defaultModel: MODEL },
      });
      assert.equal(created.statusCode, 200, created.body);
      const id = (created.json() as { id: string }).id;
      await app.inject({
        method: 'PUT',
        url: `/api/profiles/${id}`,
        headers: auth,
        payload: { name: '路由事件账号', kind: 'anthropic', baseUrl: 'http://127.0.0.1:1', apiKey: 'sk', models: [MODEL], defaultModel: MODEL },
      });
      const deleted = await app.inject({ method: 'DELETE', url: `/api/profiles/${id}`, headers: auth });
      assert.equal(deleted.statusCode, 204, deleted.body);
      assert.equal(
        events.filter((event) => event.type === 'profiles_changed').length,
        3,
        `创建/保存/删除没有各广播一次：${JSON.stringify(events)}`,
      );
    } finally {
      await app.close();
      host.accounts.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
