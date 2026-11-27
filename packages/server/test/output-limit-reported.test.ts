// 输出上限的来源标注与纠正缓存（MODEL-17/18、MODEL-20 的边界）。
// 只通过公开入口断言：listModels 的来源、maxOutputTokensFor 的优先级、纠正缓存的条目上限。
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { listModels } from '../src/providers/index.js';
import { maxOutputTokensFor } from '../src/providers/capabilities.js';
import {
  correctedLimitFor,
  rememberCorrectedLimit,
  resetCorrectedLimits,
} from '../src/providers/output-limit.js';
import type { StoredProfile } from '../src/types.js';

async function withModels(
  data: unknown,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data }));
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

function profileAt(baseUrl: string, overrides?: StoredProfile['modelCapabilities']): StoredProfile {
  return {
    id: 'p-report',
    name: '输出上限',
    kind: 'anthropic',
    baseUrl,
    apiKey: 'sk-test',
    models: ['claude-sonnet-5-5', 'claude-opus-4-1'],
    defaultModel: 'claude-sonnet-5-5',
    ...(overrides ? { modelCapabilities: overrides } : {}),
    createdAt: 1,
  } as StoredProfile;
}

test('拉取列表：上游返回的 max_tokens 标 provider，被覆盖的型号标 override，没给的标 official', async () => {
  await withModels(
    [
      { id: 'claude-sonnet-5-5', max_tokens: 64_000 },
      { id: 'claude-opus-4-1' },
    ],
    async (baseUrl) => {
      // 没有任何覆盖：用上游上报值。
      const plain = await listModels(
        { kind: 'anthropic', baseUrl, apiKey: 'sk-test' } as never,
        profileAt(baseUrl),
      );
      assert.equal(plain.ok, true, plain.error);
      const sonnet = plain.models.find((m) => m.id === 'claude-sonnet-5-5') as any;
      assert.equal(sonnet?.maxOutputTokens, 64_000);
      assert.equal(sonnet?.maxOutputTokensSource, 'provider');
      const opus = plain.models.find((m) => m.id === 'claude-opus-4-1') as any;
      assert.equal(opus?.maxOutputTokens, 32_000);
      assert.equal(opus?.maxOutputTokensSource, 'official');

      // 分组覆盖了 sonnet：列表里的值变成覆盖值，来源 override（编辑器据此不记成上报值）。
      const overridden = await listModels(
        { kind: 'anthropic', baseUrl, apiKey: 'sk-test' } as never,
        profileAt(baseUrl, { 'claude-sonnet-5-5': { maxOutputTokens: 20_000 } }),
      );
      const covered = overridden.models.find((m) => m.id === 'claude-sonnet-5-5') as any;
      assert.equal(covered?.maxOutputTokens, 20_000);
      assert.equal(covered?.maxOutputTokensSource, 'override');
    },
  );
});

test('maxOutputTokensFor：覆盖 > 上报 > 官方 > 默认；清空覆盖回到上报值', () => {
  assert.deepEqual(
    maxOutputTokensFor('anthropic', 'claude-sonnet-5-5', { 'claude-sonnet-5-5': { maxOutputTokens: 20_000 } }, 64_000),
    { maxOutputTokens: 20_000, source: 'override' },
  );
  assert.deepEqual(
    maxOutputTokensFor('anthropic', 'claude-sonnet-5-5', {}, 64_000),
    { maxOutputTokens: 64_000, source: 'provider' },
  );
  assert.deepEqual(maxOutputTokensFor('anthropic', 'claude-opus-4-1'), {
    maxOutputTokens: 32_000,
    source: 'official',
  });
  assert.deepEqual(maxOutputTokensFor('anthropic', 'some-unknown-model'), {
    maxOutputTokens: 8192,
    source: 'default',
  });
});

test('纠正缓存：记住的值可读回，条目数有上限', () => {
  resetCorrectedLimits();
  rememberCorrectedLimit('a', 64_000);
  assert.equal(correctedLimitFor('a'), 64_000);
  // 超过上限时淘汰最早的条目，避免长进程里按 端点+模型 无限增长。
  for (let i = 0; i < 250; i += 1) rememberCorrectedLimit(`k${i}`, 1_000 + i);
  assert.equal(correctedLimitFor('a'), undefined);
  assert.equal(correctedLimitFor('k249'), 1_249);
  resetCorrectedLimits();
});
