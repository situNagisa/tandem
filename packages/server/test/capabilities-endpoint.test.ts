// 能力接口（GET /api/models/capabilities）的来源：
// - 思考档位：上游模型列表里有这个模型就用列表项（模型列表已按当前分组覆盖解析过），
//   找不到或列表不可用时用内置能力表；分组的覆盖优先于两者。
// - 上下文长度（contextWindow / contextWindowSource / inheritedContextWindow / longContext）：只来自分组
//   设置、官方模型表或 LiteLLM（packages/server/src/model/ 的唯一入口），上游列表项里的上下文字段不影响。
// - 单次输出上限（maxOutputTokens / maxOutputTokensSource / inheritedMaxOutputTokens /
//   inheritedMaxOutputTokensSource）：来自分组设置、官方模型表或 LiteLLM；官方与 LiteLLM 都没有公布时
//   用全局默认值 1,048,576，两处都没有这个模型时不返回。上游列表项里的 max_tokens 不影响。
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
import { builtinCapabilities } from '../src/providers/capabilities.js';
import { Host as HostClass } from '../src/host.js';
import { createApp } from '../src/server.js';

type FixtureModel = {
  model: string;
  input: number;
  output: number;
  maxOutputTokens?: number;
  contextWindow?: number;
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

/** 不含分组设置时的上下文长度：契约把 officialContextWindow 改名为 inheritedContextWindow。 */
const inheritedContextWindow = (info: ModelInfo): number | undefined =>
  (info as unknown as { inheritedContextWindow?: number; officialContextWindow?: number }).inheritedContextWindow ??
  (info as unknown as { officialContextWindow?: number }).officialContextWindow;

interface Fixture {
  home: string;
  app: Awaited<ReturnType<typeof createApp>>;
  host: HostClass;
  profileId: string;
  groupId?: string;
}

/**
 * 建一份临时环境：写模型表 → 起假上游（只回模型列表）→ Host + REST → 建账号/分组 → 跑用例 → 清理。
 * modelsList 是 GET /v1/models 的响应体；缺省 404（能力接口回落到内置能力）。
 */
async function withFixture(
  options: {
    label: string;
    models?: FixtureModel[];
    model: string;
    modelsList?: Record<string, unknown>;
    groupCapabilities?: Record<string, { maxOutputTokens?: number; contextWindow?: number }>;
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
            ...(options.groupCapabilities ? { modelCapabilities: options.groupCapabilities } : {}),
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

const OPUS = 'claude-opus-5-5';

// ---------- 上下文长度只来自官方模型表或分组设置 ----------

test('模型列表里的上下文字段不影响上下文长度，显示名仍用列表项', async () => {
  await withFixture(
    {
      label: 'listed',
      model: OPUS,
      modelsList: {
        data: [
          {
            id: OPUS,
            type: 'model',
            display_name: 'Opus 5.5（上游声明）',
            max_input_tokens: 500_000,
          },
        ],
        has_more: false,
      },
    },
    async (fixture) => {
      const info = await capabilities(fixture, OPUS);
      assert.equal(info.displayName, 'Opus 5.5（上游声明）', '显示名没有用上游列表项的值');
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
      assert.equal(inheritedContextWindow(info), 400_000);
      assert.deepEqual(info.longContext, {});
    },
  );
});

test('分组覆盖优先于官方模型表', async () => {
  await withFixture(
    {
      label: 'override',
      model: OPUS,
      models: [{ model: OPUS, input: 1, output: 2, contextWindow: 400_000 }],
      groupCapabilities: { [OPUS]: { contextWindow: 300_000 } },
    },
    async (fixture) => {
      const info = await capabilities(fixture, OPUS);
      assert.equal(info.contextWindow, 300_000, '分组设置没有覆盖官方值');
      assert.equal(info.contextWindowSource, 'group');
      assert.equal(inheritedContextWindow(info), 400_000);
    },
  );
});

// ---------- 列表不可用：用官方模型表与内置思考档位 ----------

test('模型列表不可用：上下文长度用官方模型表，思考档位用内置能力', async () => {
  await withFixture(
    { label: 'builtin', model: OPUS, models: [{ model: OPUS, input: 1, output: 2, contextWindow: 200_000 }] },
    async (fixture) => {
      const builtin = builtinCapabilities('anthropic', OPUS);
      const info = await capabilities(fixture, OPUS);
      assert.equal(info.contextWindow, 200_000, '列表不可用时没有用官方模型表的上下文长度');
      assert.deepEqual(info.efforts, builtin.efforts, '列表不可用时没有用内置思考档位');
      assert.equal(info.defaultEffort, builtin.defaultEffort);
      assert.equal(info.displayName, undefined, '列表不可用时不应有列表项的显示名');
    },
  );
});

// ---------- 输出上限只来自分组设置或官方模型表 ----------

test('列表项带 max_tokens：输出上限的四个字段都不返回（分组与官方表都没有这个模型）', async () => {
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
      for (const field of [
        'maxOutputTokens',
        'maxOutputTokensSource',
        'inheritedMaxOutputTokens',
        'inheritedMaxOutputTokensSource',
      ]) {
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

test('列表项带 max_tokens：分组设置的值仍然生效（来源 group）', async () => {
  const model = 'limit-upstream-model';
  await withFixture(
    {
      label: 'upstream-limit-group',
      model,
      modelsList: {
        data: [{ id: model, type: 'model', max_tokens: 7_777 }],
        has_more: false,
      },
      groupCapabilities: { [model]: { maxOutputTokens: 4_096 } },
    },
    async (fixture) => {
      const info = await capabilities(fixture, model);
      assert.equal(info.maxOutputTokens, 4_096, '分组设置的值没有生效');
      assert.equal(info.maxOutputTokensSource, 'group');
      // 表里没有这个模型：继承值与其来源不返回。
      assert.equal(Object.hasOwn(info, 'inheritedMaxOutputTokens'), false);
      assert.equal(Object.hasOwn(info, 'inheritedMaxOutputTokensSource'), false);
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
      assert.equal(info.inheritedMaxOutputTokens, 8_192, '继承值应是官方值');
      assert.equal(info.inheritedMaxOutputTokensSource, 'official');
    },
  );
});
