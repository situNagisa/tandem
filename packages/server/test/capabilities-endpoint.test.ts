// 能力接口（GET /api/models/capabilities）的来源：
// - 思考档位：价格页选的预设 / 新增档位 → 官方模型表 → 上游模型列表声明的；三处都没有时不返回（MODEL-27/32/46）。
// - 上下文长度（contextWindow / contextWindowSource / longContext）：只来自价格页手填、官方模型表、
//   LiteLLM 或内置演示表（packages/server/src/model/ 的唯一入口），上游列表项里的上下文字段不影响。
// - 单次输出上限（maxOutputTokens / maxOutputTokensSource）：同上；四处都没有时不返回。
//
// 只通过公开入口断言：Host + REST（app.inject）、本地回环假上游、临时 TANDEM_HOME。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ModelInfo, ProfileInput } from '@tandem/protocol';
import { MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import { Host as HostClass } from '../src/host.js';
import { createApp } from '../src/server.js';

type FixtureModel = {
  model: string;
  input: number;
  output: number;
  maxOutputTokens?: number;
  contextWindow?: number;
  efforts?: { anthropic?: { levels: string[]; defaultEffort?: string } };
};

/** 写一份当前格式版本（MODEL_PRICE_TABLE_VERSION）的官方模型表（单厂商），Host 构造时载入。 */
function writeModelTable(home: string, models: FixtureModel[]): void {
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
            updatedAt: '2026-11-27',
            rules: [
              {
                type: 'html-table',
                url: 'https://example.test/pricing',
                table: 'table',
                columns: { model: 0, input: 1, output: 2, maxOutputTokens: 3 },
              },
            ],
            models,
          },
        ],
      },
      null,
      2,
    ),
  );
}

function tempDir(label: string): string {
  return mkdtempSync(path.join(os.tmpdir(), `tandem-caps-${label}-`));
}

const MODEL_LIST_MISSING = '{"error":"not found"}';

interface Fixture {
  home: string;
  app: Awaited<ReturnType<typeof createApp>>;
  host: HostClass;
  profileId: string;
  groupId?: string;
}

/**
 * 建一份临时环境：写模型表 → 起假上游（只回模型列表）→ Host + REST → 建账号/分组 → 跑用例 → 清理。
 * modelsList 是 GET /v1/models 的响应体；缺省 404（上游没有声明任何能力）。
 */
async function withFixture(
  options: {
    label: string;
    models?: FixtureModel[];
    model: string;
    modelsList?: Record<string, unknown>;
  },
  run: (fixture: Fixture) => Promise<void>,
): Promise<void> {
  const home = tempDir(options.label);
  writeModelTable(home, options.models ?? []);
  const server = http.createServer((req, res) => {
    if ((req.url ?? '').split('?')[0]?.endsWith('/models')) {
      if (options.modelsList === undefined) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(MODEL_LIST_MISSING);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(options.modelsList));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(MODEL_LIST_MISSING);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const host = new HostClass(undefined, home, { remote: true });
    const app = await createApp(host);
    try {
      const profile = await host.profiles.create({
        name: '能力接口账号',
        kind: 'anthropic',
        baseUrl,
        apiKey: 'sk-account',
        models: [options.model],
        defaultModel: options.model,
        groups: [
          {
            id: 'g-caps',
            name: '能力接口分组',
            apiKey: 'sk-group',
            models: [options.model],
            defaultModel: options.model,
          },
        ],
      } as unknown as ProfileInput);
      await run({ home, app, host, profileId: profile.id, groupId: 'g-caps' });
    } finally {
      await app.close();
      host.accounts.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
  }
}

/** 能力接口：GET /api/models/capabilities。 */
async function capabilities(fixture: Fixture, model: string): Promise<ModelInfo> {
  const query = new URLSearchParams({ profileId: fixture.profileId, model });
  if (fixture.groupId) query.set('groupId', fixture.groupId);
  const res = await fixture.app.inject({
    method: 'GET',
    url: `/api/models/capabilities?${query.toString()}`,
    headers: { authorization: `Bearer ${fixture.host.config.token}` },
  });
  assert.equal(res.statusCode, 200, res.body);
  return res.json() as ModelInfo;
}

/** 价格页手填一个格子：PUT /api/model-prices/custom/cell。 */
async function fillCell(fixture: Fixture, model: string, field: string, value: number): Promise<void> {
  const res = await fixture.app.inject({
    method: 'PUT',
    url: '/api/model-prices/custom/cell',
    headers: { authorization: `Bearer ${fixture.host.config.token}` },
    payload: { model, cell: { field }, value },
  });
  assert.equal(res.statusCode, 200, res.body);
}

const OPUS = 'claude-opus-5-5';

// ---------- 上下文长度 ----------

test('模型列表里的上下文字段不影响上下文长度，显示名仍用列表项', async () => {
  // 型号不在官方模型表与 LiteLLM 里：上下文长度只可能来自上游列表，断言它没有成为来源。
  const LISTED = 'caps-listed-model';
  await withFixture(
    {
      label: 'listed',
      model: LISTED,
      modelsList: {
        data: [
          {
            id: LISTED,
            type: 'model',
            display_name: '列表里的型号（上游声明）',
            max_input_tokens: 500_000,
          },
        ],
        has_more: false,
      },
    },
    async (fixture) => {
      const info = await capabilities(fixture, LISTED);
      assert.equal(info.displayName, '列表里的型号（上游声明）', '显示名没有用上游列表项的值');
      assert.equal(Object.hasOwn(info, 'contextWindow'), false, '上游列表的上下文字段不应成为来源');
      assert.equal(Object.hasOwn(info, 'longContext'), false);
    },
  );
});

test('官方模型表里有这个模型：上下文长度与来源取官方值', async () => {
  await withFixture(
    {
      label: 'official',
      model: OPUS,
      models: [{ model: OPUS, input: 1, output: 2, contextWindow: 400_000 }],
    },
    async (fixture) => {
      const info = await capabilities(fixture, OPUS);
      assert.equal(info.contextWindow, 400_000);
      assert.equal(info.contextWindowSource, 'official');
      assert.deepEqual(info.longContext, {});
    },
  );
});

test('手填值优先于官方模型表，写入后立刻生效（来源 custom）', async () => {
  await withFixture(
    {
      label: 'custom',
      model: OPUS,
      models: [{ model: OPUS, input: 1, output: 2, contextWindow: 400_000, maxOutputTokens: 8_192 }],
    },
    async (fixture) => {
      const before = await capabilities(fixture, OPUS);
      assert.equal(before.contextWindow, 400_000);
      await fillCell(fixture, OPUS, 'contextWindow', 300_000);
      await fillCell(fixture, OPUS, 'maxOutputTokens', 4_096);
      const info = await capabilities(fixture, OPUS);
      assert.equal(info.contextWindow, 300_000, '手填的上下文长度没有生效');
      assert.equal(info.contextWindowSource, 'custom');
      assert.equal(info.maxOutputTokens, 4_096, '手填的输出上限没有生效');
      assert.equal(info.maxOutputTokensSource, 'custom');
    },
  );
});

// ---------- 思考档位 ----------

test('模型列表不可用：思考档位与默认档取官方模型表', async () => {
  await withFixture(
    {
      label: 'official-efforts',
      model: OPUS,
      models: [
        {
          model: OPUS,
          input: 1,
          output: 2,
          contextWindow: 200_000,
          efforts: { anthropic: { levels: ['low', 'high'], defaultEffort: 'high' } },
        },
      ],
    },
    async (fixture) => {
      const info = await capabilities(fixture, OPUS);
      assert.equal(info.contextWindow, 200_000, '列表不可用时没有用官方模型表的上下文长度');
      assert.deepEqual(info.efforts, ['low', 'high']);
      assert.equal(info.defaultEffort, 'high');
      assert.equal(info.displayName, undefined, '列表不可用时不应有列表项的显示名');
    },
  );
});

test('官方模型表没有档位、列表也没有声明：不显示思考强度', async () => {
  await withFixture(
    { label: 'no-efforts', model: OPUS, models: [{ model: OPUS, input: 1, output: 2, contextWindow: 200_000 }] },
    async (fixture) => {
      const info = await capabilities(fixture, OPUS);
      assert.equal(Object.hasOwn(info, 'efforts'), false);
      assert.equal(Object.hasOwn(info, 'defaultEffort'), false);
    },
  );
});

// ---------- 输出上限 ----------

test('列表项带 max_tokens：输出上限不返回（手填、官方表与 LiteLLM 都没有这个模型）', async () => {
  const model = 'limit-upstream-model';
  await withFixture(
    {
      label: 'upstream-limit-none',
      model,
      modelsList: {
        data: [{ id: model, type: 'model', max_tokens: 7_777, max_output_tokens: 8_888 }],
        has_more: false,
      },
    },
    async (fixture) => {
      const info = await capabilities(fixture, model);
      for (const field of ['maxOutputTokens', 'maxOutputTokensSource']) {
        assert.equal(
          Object.hasOwn(info, field),
          false,
          `列表项的 max_tokens 不应变成 ${field}：${JSON.stringify(info)}`,
        );
      }
      assert.equal(info.id, model);
    },
  );
});

test('列表项带 max_tokens：官方模型表的值仍然生效（来源 official）', async () => {
  const model = 'limit-upstream-model';
  await withFixture(
    {
      label: 'upstream-limit-official',
      model,
      models: [{ model, input: 1, output: 2, maxOutputTokens: 8_192 }],
      modelsList: {
        data: [{ id: model, type: 'model', max_tokens: 7_777 }],
        has_more: false,
      },
    },
    async (fixture) => {
      const info = await capabilities(fixture, model);
      assert.equal(info.maxOutputTokens, 8_192, '官方模型表的值没有生效');
      assert.equal(info.maxOutputTokensSource, 'official');
    },
  );
});
