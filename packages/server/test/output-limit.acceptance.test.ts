// 输出上限验收测试（product/features/output-limit.md：MODEL-17…20、CONV-21）。
//
// 当前行为（product/features/output-limit.md：MODEL-17…20；MODEL-12）：
// - 一个模型的单次输出上限按顺序取，先取到的生效，都按模型名查（MODEL-12）：分组里为它设置的值
//   （ProfileGroupInput.modelCapabilities[模型名].maxOutputTokens，只认完全相同的模型名）；
//   官方模型表里的 maxOutputTokens（<TANDEM_HOME>/model-prices.json，version 为 MODEL_PRICE_TABLE_VERSION）；
//   LiteLLM 汇总数据里的 maxOutputTokens（MODEL-34）；
//   全局默认值 1,048,576——只在官方模型表或 LiteLLM 里有这个模型、而两处都没有公布它的最大输出时使用。
//   官方模型表与 LiteLLM 里都没有这个模型、分组也没设置 = 未知。解析入口在 packages/server/src/model/
//   （经 index.ts 导出），显示（GET /api/models/capabilities）与发送（agent 循环 → providers）都用它。
// - ModelInfo.maxOutputTokensSource 取 'group' | 'official' | 'litellm' | 'default'；
//   inheritedMaxOutputTokens / inheritedMaxOutputTokensSource 是不含分组设置时生效的值与来源
//   （'official' | 'litellm' | 'default'），两处都没有这个模型时两者都不返回；未知的模型不返回 maxOutputTokens 与来源。
// - 未知时这一轮在发出任何上游请求之前以出错结束，错误文字包含模型名与两种补法。
// - 上游以更小的最大值拒绝时，只认 Anthropic / OpenAI / DeepSeek 三种明确写法，按给出的值重试
//   一次；成功后把值写入该分组的 modelCapabilities[模型名].maxOutputTokens（落盘），本轮出一条
//   写明实际值的提示；报错里没有给出最大值则不重试、原样显示上游错误、不写任何东西。
//
// 只通过公开入口断言：Host + runTurn（agent 循环）、GET /api/models/capabilities、
// ProfileStore（存储读回）、本地回环假上游收到的请求体。官方模型表的内容由测试自己写入临时
// TANDEM_HOME，不依赖内置快照的具体数字。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ModelInfo, ProfileInput, ProfileKeyInput } from '@tandem/protocol';
import { MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import { Host as HostClass } from '../src/host.js';
import { runTurn } from '../src/agent/loop.js';
import { ProfileStore, effectiveProfile } from '../src/config.js';
import { builtinCapabilities } from '../src/providers/capabilities.js';
import { createApp } from '../src/server.js';
import type { SessionRecord } from '../src/types.js';

// ---------- 走查工具 ----------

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
  return mkdtempSync(path.join(os.tmpdir(), `tandem-limit-${label}-`));
}

function sse(events: Array<Record<string, unknown>>): string {
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

function anthropicOk(text = 'ok'): string {
  return sse([
    { type: 'message_start', message: { usage: { input_tokens: 3, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]);
}

const OPENAI_OK =
  'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n' +
  'data: {"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\n' +
  'data: [DONE]\n\n';

interface Captured {
  path: string;
  body: Record<string, any>;
}

interface Reply {
  status: number;
  body: string;
}

/** 本地回环假上游：记录全部请求体，按路径/对话请求次序返回固定响应；模型列表默认 404。 */
async function withUpstream(
  respond: (captured: Captured, attempt: number) => Reply,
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
        body = {};
      }
      const entry: Captured = { path: (req.url ?? '').split('?')[0] ?? '', body };
      captured.push(entry);
      // attempt 只数对话请求：能力接口查询模型列表的 GET 不算一次。
      const attempt = captured.filter((item) => !item.path.endsWith('/models')).length;
      let out: Reply;
      try {
        out = respond(entry, attempt);
      } catch (err) {
        out = { status: 500, body: JSON.stringify({ error: (err as Error).message }) };
      }
      const stream = out.status === 200 && /^(event:|data:)/.test(out.body);
      res.writeHead(out.status, {
        'content-type': stream ? 'text/event-stream' : 'application/json',
      });
      res.end(out.body);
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

const MODEL_LIST_MISSING: Reply = { status: 404, body: '{"error":"not found"}' };

/** 只数真正发给模型的上游请求（不含能力接口查模型列表时的 GET）。 */
function chatRequests(captured: Captured[]): Captured[] {
  return captured.filter((item) => !item.path.endsWith('/models'));
}

/** 请求体里最后一条用户文字；用于区分同一轮里的请求。 */
function lastUserText(body: Record<string, any>): string {
  const messages = (body.messages ?? []) as Array<Record<string, any>>;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== 'user') continue;
    const blocks = Array.isArray(message.content)
      ? message.content
      : [{ type: 'text', text: message.content ?? '' }];
    const text = blocks
      .filter((block: any) => block?.type === 'text')
      .map((block: any) => block.text ?? '')
      .join('\n');
    if (text) return text;
  }
  return '';
}

function requestsWith(captured: Captured[], marker: string): Captured[] {
  return chatRequests(captured).filter((item) => lastUserText(item.body).includes(marker));
}

type GroupInput = {
  id?: string;
  name: string;
  apiKey: string;
  keys?: ProfileKeyInput[];
  models: string[];
  defaultModel: string;
  modelCapabilities?: Record<string, { maxOutputTokens?: number; contextWindow?: number }>;
  modelMap?: Record<string, string>;
};

type Fixture = {
  home: string;
  cwd: string;
  host: HostClass;
  app: Awaited<ReturnType<typeof createApp>>;
  baseUrl: string;
  captured: Captured[];
  profileId: string;
  groupId?: string;
};

/**
 * 建一份临时环境：写模型表 → 起假上游 → Host + REST → 建账号/分组 → 跑用例 → 清理。
 * respond 收到上游请求，返回响应；模型列表请求默认 404（能力接口回落到内置能力）。
 */
async function withFixture(
  options: {
    label: string;
    models: FixtureModel[];
    kind?: 'anthropic' | 'openai' | 'openai-compatible';
    model: string;
    group?: Omit<GroupInput, 'id' | 'name' | 'apiKey' | 'models' | 'defaultModel'> & {
      name?: string;
      id?: string;
      /** 分组里另外列出的模型名（只影响分组可选模型，不影响输出上限查找）。 */
      extraModels?: string[];
    };
    accountCapabilities?: Record<string, { maxOutputTokens?: number }>;
    /** GET 模型列表的响应体；缺省 404（能力接口回落到内置能力）。 */
    modelsList?: string;
    respond?: (captured: Captured, attempt: number) => Reply;
  },
  run: (fixture: Fixture) => Promise<void>,
): Promise<void> {
  const home = tempDir(options.label);
  const cwd = tempDir(`${options.label}-cwd`);
  writeModelTable(home, options.models);
  try {
    const respond =
      options.respond ??
      (() => ({
        status: 200,
        body: options.kind === 'anthropic' || !options.kind ? anthropicOk() : OPENAI_OK,
      }));
    await withUpstream(
      (captured, attempt) => {
        if (captured.path.endsWith('/models')) {
          return options.modelsList === undefined
            ? MODEL_LIST_MISSING
            : { status: 200, body: options.modelsList };
        }
        return respond(captured, attempt);
      },
      async (baseUrl, captured) => {
        const host = new HostClass(undefined, home, { remote: true });
        const app = await createApp(host);
        try {
          const profile = await host.profiles.create({
            name: '输出上限账号',
            kind: options.kind ?? 'anthropic',
            baseUrl,
            apiKey: 'sk-account',
            models: [options.model],
            defaultModel: options.model,
            ...(options.accountCapabilities ? { modelCapabilities: options.accountCapabilities } : {}),
            ...(options.group
              ? {
                  groups: [
                    {
                      id: options.group.id ?? 'g-limit',
                      name: options.group.name ?? '上限分组',
                      apiKey: 'sk-group',
                      models: [options.model, ...(options.group.extraModels ?? [])],
                      defaultModel: options.model,
                      ...(options.group.modelCapabilities
                        ? { modelCapabilities: options.group.modelCapabilities }
                        : {}),
                      ...(options.group.modelMap ? { modelMap: options.group.modelMap } : {}),
                    },
                  ],
                }
              : {}),
          } as unknown as ProfileInput);
          await run({
            home,
            cwd,
            host,
            app,
            baseUrl,
            captured,
            profileId: profile.id,
            groupId: options.group ? (options.group.id ?? 'g-limit') : undefined,
          });
        } finally {
          await app.close();
          host.accounts.close();
        }
      },
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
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

/** 新建会话、追加一条用户消息、跑一轮，返回本轮结果。 */
async function turn(
  fixture: Fixture,
  options: { text: string; effort?: string; model?: string; permissionMode?: string },
) {
  const session = await fixture.host.createSession({
    cwd: fixture.cwd,
    profileId: fixture.profileId,
    ...(fixture.groupId ? { groupId: fixture.groupId } : {}),
    model: options.model ?? undefined,
    ...(options.effort ? { effort: options.effort } : {}),
    permissionMode: options.permissionMode ?? 'default',
    title: '输出上限',
  });
  session.messages.push({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: options.text }],
    createdAt: Date.now(),
  });
  const result = await runTurn(fixture.host, session);
  return { session, result };
}

function noticeTexts(session: SessionRecord): string[] {
  return session.messages
    .filter((message) => (message as { notice?: boolean }).notice)
    .map((message) =>
      message.content
        .filter((block) => block.type === 'text')
        .map((block) => (block as { text: string }).text)
        .join(''),
    );
}

// ---------- MODEL-17：官方模型表 ----------

test('[MODEL-17] 官方模型表里有这个模型名：发出的 max_tokens 与能力接口都用表里的值、来源 official', async () => {
  await withFixture(
    {
      label: 'official',
      models: [{ model: 'limit-official-model', input: 1, output: 2, maxOutputTokens: 50_000, contextWindow: 200_000 }],
      model: 'limit-official-model',
      group: {},
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'limit-official-model');
      assert.equal(info.maxOutputTokens, 50_000, '能力接口没有用官方模型表的最大输出');
      assert.equal(info.maxOutputTokensSource, 'official');
      assert.equal(info.inheritedMaxOutputTokens, 50_000, '分组没设置时继承值应是官方值');
      assert.equal(info.inheritedMaxOutputTokensSource, 'official');

      const { result } = await turn(fixture, { text: '[#official] 请回答' });
      assert.equal(result.reason, 'done', result.error);
      const requests = requestsWith(fixture.captured, '[#official]');
      assert.equal(requests.length, 1);
      assert.equal(requests[0]!.body.max_tokens, 50_000, '发给上游的 max_tokens 不是官方模型表的值');
    },
  );
});

// ---------- MODEL-17：全局默认值 ----------

test('[MODEL-17] 表里有这个模型、官方没有公布最大输出、分组没设置：两种协议发出的 max_tokens 都是全局默认值 1,048,576，来源 default', async () => {
  // 官方模型表里有这个名字，但没有 maxOutputTokens：按 MODEL-17 用全局默认值 1,048,576。
  const models: FixtureModel[] = [{ model: 'limit-default-model', input: 1, output: 2, contextWindow: 400_000 }];

  // Anthropic 协议。
  await withFixture(
    { label: 'default-anthropic', models, model: 'limit-default-model', group: {} },
    async (fixture) => {
      const info = await capabilities(fixture, 'limit-default-model');
      assert.equal(info.maxOutputTokens, 1_048_576, '能力接口没有用全局默认值');
      assert.equal(info.maxOutputTokensSource, 'default');
      assert.equal(info.inheritedMaxOutputTokens, 1_048_576, '继承值应是全局默认值');
      assert.equal(info.inheritedMaxOutputTokensSource, 'default');

      const { result } = await turn(fixture, { text: '[#default-a] 请回答' });
      assert.equal(result.reason, 'done', result.error);
      const requests = requestsWith(fixture.captured, '[#default-a]');
      assert.equal(requests.length, 1, '默认上限的模型没有发出一轮请求');
      assert.equal(requests[0]!.body.max_tokens, 1_048_576, 'Anthropic 发出的 max_tokens 不是全局默认值');
    },
  );

  // OpenAI 兼容协议。
  await withFixture(
    { label: 'default-openai', models, kind: 'openai-compatible', model: 'limit-default-model', group: {} },
    async (fixture) => {
      const info = await capabilities(fixture, 'limit-default-model');
      assert.equal(info.maxOutputTokens, 1_048_576, '能力接口没有用全局默认值');
      assert.equal(info.maxOutputTokensSource, 'default');
      assert.equal(info.inheritedMaxOutputTokens, 1_048_576);
      assert.equal(info.inheritedMaxOutputTokensSource, 'default');

      const { result } = await turn(fixture, { text: '[#default-o] 请回答' });
      assert.equal(result.reason, 'done', result.error);
      const requests = requestsWith(fixture.captured, '[#default-o]');
      assert.equal(requests.length, 1, '默认上限的模型没有发出一轮请求');
      assert.equal(requests[0]!.body.max_tokens, 1_048_576, 'OpenAI 兼容发出的 max_tokens 不是全局默认值');
    },
  );
});

test('[MODEL-17] 表里有这个模型但官方没有最大输出时分组设置优先：来源 group，继承值仍是默认值 1,048,576', async () => {
  await withFixture(
    {
      label: 'default-group',
      models: [{ model: 'limit-default-group-model', input: 1, output: 2, contextWindow: 400_000 }],
      model: 'limit-default-group-model',
      group: { modelCapabilities: { 'limit-default-group-model': { maxOutputTokens: 30_000 } } },
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'limit-default-group-model');
      assert.equal(info.maxOutputTokens, 30_000, '分组设置没有覆盖默认值');
      assert.equal(info.maxOutputTokensSource, 'group');
      assert.equal(info.inheritedMaxOutputTokens, 1_048_576, '分组设置后继承值仍是全局默认值');
      assert.equal(info.inheritedMaxOutputTokensSource, 'default');

      const { result } = await turn(fixture, { text: '[#default-group] 请回答' });
      assert.equal(result.reason, 'done', result.error);
      const requests = requestsWith(fixture.captured, '[#default-group]');
      assert.equal(requests[0]!.body.max_tokens, 30_000, '发出的 max_tokens 不是分组设置的值');
    },
  );
});

// ---------- MODEL-17：分组设置（只认完全相同的模型名） ----------

test('[MODEL-17] 分组里设置了值就用分组的（来源 group）；只设置名字是前缀的键不生效', async () => {
  await withFixture(
    {
      label: 'group',
      models: [
        { model: 'limit-group-model', input: 1, output: 2, maxOutputTokens: 40_000, contextWindow: 200_000 },
        { model: 'limit-prefix-model', input: 1, output: 2, maxOutputTokens: 40_000, contextWindow: 200_000 },
      ],
      model: 'limit-group-model',
      group: {
        extraModels: ['limit-prefix-model'],
        modelCapabilities: {
          'limit-group-model': { maxOutputTokens: 30_000 },
          'limit-prefix': { maxOutputTokens: 20_000 },
        },
      },
    },
    async (fixture) => {
      const grouped = await capabilities(fixture, 'limit-group-model');
      assert.equal(grouped.maxOutputTokens, 30_000, '分组设置没有覆盖官方值');
      assert.equal(grouped.maxOutputTokensSource, 'group');
      assert.equal(grouped.inheritedMaxOutputTokens, 40_000, '分组设置后继承值仍应是官方值');
      assert.equal(grouped.inheritedMaxOutputTokensSource, 'official');

      const { result } = await turn(fixture, { text: '[#group] 请回答' });
      assert.equal(result.reason, 'done', result.error);
      const requests = requestsWith(fixture.captured, '[#group]');
      assert.equal(requests[0]!.body.max_tokens, 30_000, '发给上游的 max_tokens 不是分组设置的值');

      // limit-prefix 是 limit-prefix-model 的前缀：不能套用。
      const prefixed = await capabilities(fixture, 'limit-prefix-model');
      assert.equal(prefixed.maxOutputTokens, 40_000, '前缀键被当成了这个模型的值');
      assert.equal(prefixed.maxOutputTokensSource, 'official');
      assert.equal(prefixed.inheritedMaxOutputTokens, 40_000, '前缀键不应影响继承的官方值');
      assert.equal(prefixed.inheritedMaxOutputTokensSource, 'official');
    },
  );
});

// ---------- MODEL-17：官方模型表里没有这个模型、分组也没设置 ----------

test('[MODEL-17] 官方模型表里没有这个模型、分组也没设置：发出上游请求之前这一轮以出错结束，错误写明模型名与两种补法', async () => {
  await withFixture(
    {
      label: 'unknown',
      models: [{ model: 'some-table-model', input: 1, output: 2, maxOutputTokens: 10_000, contextWindow: 200_000 }],
      model: 'limit-unknown-model',
      // 上下文长度显式给出，本轮只因输出上限未知而失败（MODEL-23）。
      group: { modelCapabilities: { 'limit-unknown-model': { contextWindow: 200_000 } } },
    },
    async (fixture) => {
      const { result } = await turn(fixture, { text: '[#unknown] 请回答' });
      assert.equal(result.reason, 'error', '上限未知的模型不能正常发送');
      const error = result.error ?? '';
      assert.match(error, /limit-unknown-model/, `错误里没有模型名：${error}`);
      assert.match(error, /模型价格|官方.*数据|官方模型表/, `错误里没有提到「模型价格」这种补法：${error}`);
      assert.match(error, /分组/, `错误里没有提到分组设置这种补法：${error}`);
      assert.equal(chatRequests(fixture.captured).length, 0, '上限未知时仍然向上游发了请求');

      const info = await capabilities(fixture, 'limit-unknown-model');
      assert.equal(
        Object.hasOwn(info, 'maxOutputTokens'),
        false,
        `未知模型不应返回 maxOutputTokens：${JSON.stringify(info)}`,
      );
      assert.equal(
        Object.hasOwn(info, 'maxOutputTokensSource'),
        false,
        `未知模型不应返回 maxOutputTokensSource：${JSON.stringify(info)}`,
      );
      // 表里没有这个模型：继承值与其来源也不返回。
      assert.equal(
        Object.hasOwn(info, 'inheritedMaxOutputTokens'),
        false,
        `表里没有这个模型时不应返回 inheritedMaxOutputTokens：${JSON.stringify(info)}`,
      );
      assert.equal(
        Object.hasOwn(info, 'inheritedMaxOutputTokensSource'),
        false,
        `表里没有这个模型时不应返回 inheritedMaxOutputTokensSource：${JSON.stringify(info)}`,
      );
    },
  );
});

// ---------- MODEL-17：其它来源都不起作用 ----------

test('[MODEL-17] 上游模型列表的 max_tokens 与存量数据的 reportedLimits 都不决定输出上限', async () => {
  // 来源一：拉取模型列表时上游带回 max_tokens。
  await withFixture(
    {
      label: 'reported',
      models: [{ model: 'some-table-model', input: 1, output: 2, maxOutputTokens: 10_000, contextWindow: 200_000 }],
      model: 'limit-report-model',
      group: { modelCapabilities: { 'limit-report-model': { contextWindow: 200_000 } } },
      modelsList: JSON.stringify({
        data: [{ id: 'limit-report-model', object: 'model', max_tokens: 7_777 }],
      }),
    },
    async (fixture) => {
      const listed = await fixture.host.listModels({
        kind: 'anthropic',
        baseUrl: fixture.baseUrl,
        apiKey: 'sk-account',
      });
      assert.equal(listed.ok, true, listed.error);
      assert.ok(
        listed.models.some((model) => model.id === 'limit-report-model'),
        '假上游的模型列表没有返回这个模型',
      );

      const { result } = await turn(fixture, { text: '[#report] 请回答' });
      assert.equal(result.reason, 'error', '上游模型列表的 max_tokens 不应让未知模型变成可发送');
      assert.equal(requestsWith(fixture.captured, '[#report]').length, 0);
    },
  );

  // 来源二：存量分组数据里带 reportedLimits（协议里已删除）。
  const home = tempDir('reported-limits');
  const cwd = tempDir('reported-limits-cwd');
  writeModelTable(home, [{ model: 'some-table-model', input: 1, output: 2, maxOutputTokens: 10_000, contextWindow: 200_000 }]);
  writeFileSync(
    path.join(home, 'profiles.json'),
    JSON.stringify({
      profiles: [
        {
          id: 'p-reported',
          name: '存量账号',
          kind: 'anthropic',
          baseUrl: 'http://127.0.0.1:9',
          apiKey: 'sk-account',
          models: ['limit-report-model'],
          defaultModel: 'limit-report-model',
          createdAt: 1,
          groups: [
            {
              id: 'g-reported',
              name: '存量分组',
              apiKey: 'sk-group',
              keys: [{ id: 'k-reported', apiKey: 'sk-group' }],
              models: ['limit-report-model'],
              defaultModel: 'limit-report-model',
              modelCapabilities: { 'limit-report-model': { contextWindow: 200_000 } },
              reportedLimits: { 'limit-report-model': 9_999 },
            },
          ],
        },
      ],
    }),
  );
  try {
    await withUpstream(
      () => MODEL_LIST_MISSING,
      async (baseUrl, captured) => {
        const host = new HostClass(undefined, home, { remote: true });
        const app = await createApp(host);
        try {
          const stored = host.profiles.get('p-reported')!;
          assert.equal(
            (stored.groups?.[0] as { reportedLimits?: unknown } | undefined)?.reportedLimits,
            undefined,
            '存量数据的 reportedLimits 没有在读入时丢弃',
          );
          const session = await host.createSession({
            cwd,
            profileId: 'p-reported',
            groupId: 'g-reported',
            model: 'limit-report-model',
            title: '存量上限',
          });
          session.messages.push({
            id: randomUUID(),
            role: 'user',
            content: [{ type: 'text', text: '[#stored] 请回答' }],
            createdAt: Date.now(),
          });
          const result = await runTurn(host, session);
          assert.equal(result.reason, 'error', '存量 reportedLimits 不应让未知模型变成可发送');
          assert.equal(requestsWith(captured, '[#stored]').length, 0);
          const info = await (async () => {
            const res = await app.inject({
              method: 'GET',
              url: `/api/models/capabilities?profileId=p-reported&groupId=g-reported&model=limit-report-model`,
              headers: { authorization: `Bearer ${host.config.token}` },
            });
            assert.equal(res.statusCode, 200, res.body);
            return res.json() as ModelInfo;
          })();
          assert.equal(Object.hasOwn(info, 'maxOutputTokens'), false, '存量 reportedLimits 被当成了输出上限');
          assert.equal(
            Object.hasOwn(info, 'inheritedMaxOutputTokens'),
            false,
            '表里没有这个模型时不应返回 inheritedMaxOutputTokens',
          );
        } finally {
          await app.close();
          host.accounts.close();
        }
      },
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});

// ---------- MODEL-12：映射过的模型按模型名取值 ----------

test('[MODEL-12] 映射过的模型按模型名取输出上限：请求体换成上游 id，max_tokens 用模型名的值（两种协议）', async () => {
  const models: FixtureModel[] = [
    { model: 'deepseek-v4-pro', input: 1, output: 2, maxOutputTokens: 384_000, contextWindow: 1_000_000 },
    { model: 'claude-opus-4-8', input: 1, output: 2, maxOutputTokens: 128_000, contextWindow: 200_000 },
  ];
  const mapping = { 'deepseek-v4-pro': 'claude-opus-4-8' };

  // Anthropic 协议。
  await withFixture(
    {
      label: 'map-anthropic',
      models,
      model: 'deepseek-v4-pro',
      group: { modelMap: mapping },
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'deepseek-v4-pro');
      assert.equal(info.maxOutputTokens, 384_000, '能力接口没有按模型名取输出上限');
      const { result } = await turn(fixture, { text: '[#map-a] 请回答' });
      assert.equal(result.reason, 'done', result.error);
      const requests = requestsWith(fixture.captured, '[#map-a]');
      assert.equal(requests[0]!.body.model, 'claude-opus-4-8', 'Anthropic 请求体没有换成映射的上游 id');
      assert.equal(requests[0]!.body.max_tokens, 384_000, 'Anthropic 的 max_tokens 没有按模型名取值');
    },
  );

  // OpenAI 兼容协议。
  await withFixture(
    {
      label: 'map-openai',
      models,
      kind: 'openai-compatible',
      model: 'deepseek-v4-pro',
      group: { modelMap: mapping },
    },
    async (fixture) => {
      const { result } = await turn(fixture, { text: '[#map-o] 请回答' });
      assert.equal(result.reason, 'done', result.error);
      const requests = requestsWith(fixture.captured, '[#map-o]');
      assert.equal(requests[0]!.body.model, 'claude-opus-4-8', 'OpenAI 兼容请求体没有换成映射的上游 id');
      assert.equal(requests[0]!.body.max_tokens, 384_000, 'OpenAI 兼容的 max_tokens 没有按模型名取值');
    },
  );
});

// ---------- MODEL-19：显示的就是发出去的 ----------

test('[MODEL-19] 能力接口的值与同一分组、同一模型实际发出的请求里的值相同（官方 / 分组 / 默认 / 纠正之后）', async () => {
  // 官方来源。
  await withFixture(
    {
      label: 'same-official',
      models: [{ model: 'limit-same-model', input: 1, output: 2, maxOutputTokens: 44_000, contextWindow: 200_000 }],
      model: 'limit-same-model',
      group: {},
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'limit-same-model');
      await turn(fixture, { text: '[#same-official] 请回答' });
      const sent = requestsWith(fixture.captured, '[#same-official]')[0]!.body.max_tokens;
      assert.equal(sent, info.maxOutputTokens, '官方来源：显示的值与发出去的值不同');
    },
  );

  // 分组设置。
  await withFixture(
    {
      label: 'same-group',
      models: [{ model: 'limit-same-model', input: 1, output: 2, maxOutputTokens: 44_000, contextWindow: 200_000 }],
      model: 'limit-same-model',
      group: { modelCapabilities: { 'limit-same-model': { maxOutputTokens: 22_000 } } },
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'limit-same-model');
      await turn(fixture, { text: '[#same-group] 请回答' });
      const sent = requestsWith(fixture.captured, '[#same-group]')[0]!.body.max_tokens;
      assert.equal(sent, info.maxOutputTokens, '分组来源：显示的值与发出去的值不同');
    },
  );

  // 全局默认值（表里有模型、官方没有最大输出）。
  await withFixture(
    {
      label: 'same-default',
      models: [{ model: 'limit-same-model', input: 1, output: 2, contextWindow: 400_000 }],
      model: 'limit-same-model',
      group: {},
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'limit-same-model');
      assert.equal(info.maxOutputTokensSource, 'default', '默认来源没有下发');
      await turn(fixture, { text: '[#same-default] 请回答' });
      const sent = requestsWith(fixture.captured, '[#same-default]')[0]!.body.max_tokens;
      assert.equal(sent, info.maxOutputTokens, '默认来源：显示的值与发出去的值不同');
    },
  );

  // 上游纠正之后：写入分组，显示与下一次发送都用纠正后的值。
  await withFixture(
    {
      label: 'same-corrected',
      models: [{ model: 'limit-same-model', input: 1, output: 2, maxOutputTokens: 44_000, contextWindow: 200_000 }],
      model: 'limit-same-model',
      group: {},
      respond: (captured, attempt) => {
        if (lastUserText(captured.body).includes('[#same-corrected]') && attempt === 1) {
          return {
            status: 400,
            body: JSON.stringify({
              type: 'error',
              error: {
                type: 'invalid_request_error',
                message:
                  'max_tokens: 44000 > 20000, which is the maximum allowed number of output tokens for limit-same-model',
              },
            }),
          };
        }
        return { status: 200, body: anthropicOk() };
      },
    },
    async (fixture) => {
      const before = await capabilities(fixture, 'limit-same-model');
      assert.equal(before.maxOutputTokens, 44_000);
      const first = await turn(fixture, { text: '[#same-corrected] 请回答' });
      assert.equal(first.result.reason, 'done', first.result.error);
      const corrected = await capabilities(fixture, 'limit-same-model');
      assert.equal(corrected.maxOutputTokens, 20_000, '纠正后能力接口没有用纠正后的值');
      assert.equal(corrected.maxOutputTokensSource, 'group');
      assert.equal(corrected.inheritedMaxOutputTokens, 44_000, '纠正后继承值仍是官方值');
      assert.equal(corrected.inheritedMaxOutputTokensSource, 'official');
      await turn(fixture, { text: '[#same-next] 请回答' });
      const sent = requestsWith(fixture.captured, '[#same-next]')[0]!.body.max_tokens;
      assert.equal(sent, corrected.maxOutputTokens, '纠正后显示的值与下一次发出去的值不同');
    },
  );
});

// ---------- MODEL-20：与思考档位无关 ----------

test('[MODEL-20] 发给上游的输出上限与思考档位无关', async () => {
  const efforts = (builtinCapabilities('anthropic', 'claude-sonnet-5-5').efforts ?? []).filter(
    (effort: string) => effort !== 'off',
  );
  assert.ok(efforts.length >= 4, `Sonnet 5.5 的档位不足：${efforts.join(',')}`);

  await withFixture(
    {
      label: 'effort',
      models: [
        { model: 'claude-sonnet-5-5', input: 1, output: 2, maxOutputTokens: 100_000, contextWindow: 1_000_000 },
        { model: 'claude-sonnet-4-5', input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 200_000 },
      ],
      model: 'claude-sonnet-5-5',
      group: {},
    },
    async (fixture) => {
      const sent: number[] = [];
      for (const effort of efforts) {
        const { result } = await turn(fixture, { text: `[#effort-${effort}] 请回答`, effort });
        assert.equal(result.reason, 'done', result.error);
        sent.push(requestsWith(fixture.captured, `[#effort-${effort}]`)[0]!.body.max_tokens);
      }
      assert.deepEqual(sent, efforts.map(() => 100_000), `各档位发出的上限不同：${sent.join(',')}`);

      // 手动 budget 的型号：max_tokens 是模型上限，且大于 budget_tokens。
      const { result } = await turn(fixture, { text: '[#budget] 请回答', effort: 'max', model: 'claude-sonnet-4-5' });
      assert.equal(result.reason, 'done', result.error);
      const body = requestsWith(fixture.captured, '[#budget]')[0]!.body;
      assert.equal(body.max_tokens, 64_000);
      assert.equal(body.thinking?.budget_tokens, 32_000);
      assert.ok(body.max_tokens > body.thinking.budget_tokens, 'max_tokens 必须大于 budget_tokens');
    },
  );

  // OpenAI 协议：分组设置 12345 → max_tokens 12345。
  await withFixture(
    {
      label: 'effort-openai',
      models: [{ model: 'compat-model', input: 1, output: 2, maxOutputTokens: 12_345, contextWindow: 128_000 }],
      kind: 'openai-compatible',
      model: 'compat-model',
      group: {},
    },
    async (fixture) => {
      await turn(fixture, { text: '[#compat] 请回答' });
      const body = requestsWith(fixture.captured, '[#compat]')[0]!.body;
      assert.equal(body.max_tokens, 12_345);
    },
  );

  // 新版 OpenAI 推理模型用 max_completion_tokens。
  await withFixture(
    {
      label: 'effort-openai-reasoning',
      models: [{ model: 'gpt-5.2', input: 1, output: 2, maxOutputTokens: 12_345, contextWindow: 400_000 }],
      kind: 'openai',
      model: 'gpt-5.2',
      group: {},
    },
    async (fixture) => {
      await turn(fixture, { text: '[#reasoning] 请回答' });
      const body = requestsWith(fixture.captured, '[#reasoning]')[0]!.body;
      assert.equal(body.max_completion_tokens, 12_345, '推理模型没有用 max_completion_tokens 发上限');
      assert.equal(body.max_tokens, undefined, '推理模型不应同时发 max_tokens');
    },
  );
});

// ---------- MODEL-20：上游按最大值拒绝 ----------

function anthropicReject(max: number): Reply {
  return {
    status: 400,
    body: JSON.stringify({
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message: `max_tokens: 50000 > ${max}, which is the maximum allowed number of output tokens for claude-limit-retry-20260101`,
      },
    }),
  };
}

function openaiReject(max: number): Reply {
  return {
    status: 400,
    body: JSON.stringify({
      error: { message: `This model supports at most ${max} completion tokens, but you requested 50000.` },
    }),
  };
}

function deepseekReject(max: number): Reply {
  return {
    status: 400,
    body: JSON.stringify({
      error: { message: `Invalid request: the valid range of max_tokens is [1, ${max}]` },
    }),
  };
}

test('[MODEL-20] 上游按三种明确写法拒绝：只重试一次、用上游的值，写入分组并提示实际值，下一次直接用它', async () => {
  const cases: Array<{
    label: string;
    kind: 'anthropic' | 'openai-compatible';
    reject: (max: number) => Reply;
    max: number;
  }> = [
    { label: 'reject-anthropic', kind: 'anthropic', reject: anthropicReject, max: 32_000 },
    { label: 'reject-openai', kind: 'openai-compatible', reject: openaiReject, max: 16_384 },
    { label: 'reject-deepseek', kind: 'openai-compatible', reject: deepseekReject, max: 8_192 },
  ];
  for (const item of cases) {
    let rejected = false;
    await withFixture(
      {
        label: item.label,
        models: [{ model: 'limit-retry-model', input: 1, output: 2, maxOutputTokens: 50_000, contextWindow: 200_000 }],
        kind: item.kind,
        model: 'limit-retry-model',
        group: {},
        respond: (captured) => {
          if (!rejected && lastUserText(captured.body).includes('[#reject]')) {
            rejected = true;
            return item.reject(item.max);
          }
          return { status: 200, body: item.kind === 'anthropic' ? anthropicOk() : OPENAI_OK };
        },
      },
      async (fixture) => {
        const { session, result } = await turn(fixture, { text: '[#reject] 请回答', permissionMode: 'default' });
        assert.equal(result.reason, 'done', `${item.label}: 重试成功后应正常结束（${result.error}）`);
        const firstTurn = requestsWith(fixture.captured, '[#reject]');
        assert.equal(firstTurn.length, 2, `${item.label}: 应恰好重试一次`);
        assert.equal(firstTurn[0]!.body.max_tokens ?? firstTurn[0]!.body.max_completion_tokens, 50_000);
        assert.equal(firstTurn[1]!.body.max_tokens ?? firstTurn[1]!.body.max_completion_tokens, item.max);

        // 落盘：同一目录新建存储实例读回分组的 maxOutputTokens。
        const reopened = new ProfileStore(fixture.home);
        const storedGroup = reopened.get(fixture.profileId)?.groups?.[0];
        assert.equal(
          storedGroup?.modelCapabilities?.['limit-retry-model']?.maxOutputTokens,
          item.max,
          `${item.label}: 纠正后的值没有写进该分组的存储`,
        );

        // 这一轮里有提示，写明实际使用的值。
        const notices = noticeTexts(session);
        assert.ok(
          notices.some((text) => text.replace(/,/g, '').includes(String(item.max))),
          `${item.label}: 本轮没有提示实际使用的值：${JSON.stringify(notices)}`,
        );

        // 同一分组下一次请求：第一发就用这个值，不再收到超限的请求。
        await turn(fixture, { text: '[#after] 请回答' });
        const nextTurn = requestsWith(fixture.captured, '[#after]');
        assert.ok(nextTurn.length >= 1, `${item.label}: 下一次请求没有发出`);
        assert.equal(
          nextTurn[0]!.body.max_tokens ?? nextTurn[0]!.body.max_completion_tokens,
          item.max,
          `${item.label}: 下一次请求第一发没有用纠正后的值`,
        );
        assert.ok(
          nextTurn.every(
            (request) => (request.body.max_tokens ?? request.body.max_completion_tokens) <= item.max,
          ),
          `${item.label}: 下一次请求仍向上游发了超限的值`,
        );
      },
    );
  }
});

// ---------- MODEL-20：默认值发出后被上游拒绝 ----------

test('[MODEL-20] 全局默认值发出后上游以更小的最大值拒绝：只重试一次、用上游的值，写入分组并提示，下一次直接用分组的值', async () => {
  const upstreamMax = 25_000;
  let rejected = false;
  await withFixture(
    {
      label: 'default-reject',
      models: [{ model: 'limit-default-retry-model', input: 1, output: 2, contextWindow: 400_000 }],
      model: 'limit-default-retry-model',
      group: {},
      respond: (captured) => {
        if (!rejected && lastUserText(captured.body).includes('[#default-reject]')) {
          rejected = true;
          return {
            status: 400,
            body: JSON.stringify({
              type: 'error',
              error: {
                type: 'invalid_request_error',
                message: `max_tokens: 1048576 > ${upstreamMax}, which is the maximum allowed number of output tokens for limit-default-retry-model`,
              },
            }),
          };
        }
        return { status: 200, body: anthropicOk() };
      },
    },
    async (fixture) => {
      const { session, result } = await turn(fixture, { text: '[#default-reject] 请回答' });
      assert.equal(result.reason, 'done', `重试成功后应正常结束（${result.error}）`);
      const firstTurn = requestsWith(fixture.captured, '[#default-reject]');
      assert.equal(firstTurn.length, 2, '应恰好重试一次');
      assert.equal(firstTurn[0]!.body.max_tokens, 1_048_576, '首次请求应使用全局默认值');
      assert.equal(firstTurn[1]!.body.max_tokens, upstreamMax, '重试应使用上游给出的最大值');

      // 纠正后的值写进该分组。
      const reopened = new ProfileStore(fixture.home);
      const storedGroup = reopened.get(fixture.profileId)?.groups?.[0];
      assert.equal(
        storedGroup?.modelCapabilities?.['limit-default-retry-model']?.maxOutputTokens,
        upstreamMax,
        '纠正后的值没有写进该分组的存储',
      );

      // 本轮提示写明实际使用的值。
      const notices = noticeTexts(session);
      assert.ok(
        notices.some((text) => text.replace(/,/g, '').includes(String(upstreamMax))),
        `本轮没有提示实际使用的值：${JSON.stringify(notices)}`,
      );

      // 同一分组下一次请求：第一发就用纠正后的值。
      await turn(fixture, { text: '[#default-after] 请回答' });
      const nextTurn = requestsWith(fixture.captured, '[#default-after]');
      assert.ok(nextTurn.length >= 1, '下一次请求没有发出');
      assert.equal(nextTurn[0]!.body.max_tokens, upstreamMax, '下一次请求第一发没有用纠正后的值');
    },
  );
});

// ---------- MODEL-20：报错里没给最大值 ----------

test('[MODEL-20] 上游 400 里没有给出最大值：不重试，错误原样包含上游文字，分组设置不变', async () => {
  const upstreamMessage = 'max_tokens is too large for this model';
  await withFixture(
    {
      label: 'no-max',
      models: [{ model: 'limit-retry-model', input: 1, output: 2, maxOutputTokens: 50_000, contextWindow: 200_000 }],
      model: 'limit-retry-model',
      group: {},
      respond: (captured) => {
        if (lastUserText(captured.body).includes('[#no-max]')) {
          return {
            status: 400,
            body: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: upstreamMessage } }),
          };
        }
        return { status: 200, body: anthropicOk() };
      },
    },
    async (fixture) => {
      const { result } = await turn(fixture, { text: '[#no-max] 请回答' });
      assert.equal(result.reason, 'error');
      assert.equal(requestsWith(fixture.captured, '[#no-max]').length, 1, '没有给出最大值时不应重试');
      assert.ok((result.error ?? '').includes(upstreamMessage), `错误里没有原样包含上游文字：${result.error}`);
      const reopened = new ProfileStore(fixture.home);
      const group = reopened.get(fixture.profileId)?.groups?.[0];
      assert.equal(group?.modelCapabilities?.['limit-retry-model']?.maxOutputTokens, undefined, '不重试时不应写入分组设置');
    },
  );
});

// ---------- MODEL-20：重试后仍失败 ----------

test('[MODEL-20] 重试仍失败：报错，总共 2 个请求，分组设置不变', async () => {
  await withFixture(
    {
      label: 'retry-fails',
      models: [{ model: 'limit-retry-model', input: 1, output: 2, maxOutputTokens: 50_000, contextWindow: 200_000 }],
      model: 'limit-retry-model',
      group: {},
      respond: (captured) => {
        if (lastUserText(captured.body).includes('[#twice]')) return anthropicReject(32_000);
        return { status: 200, body: anthropicOk() };
      },
    },
    async (fixture) => {
      const { result } = await turn(fixture, { text: '[#twice] 请回答' });
      assert.equal(result.reason, 'error', '重试仍失败时应报错');
      assert.equal(requestsWith(fixture.captured, '[#twice]').length, 2, '最多重试一次');
      const reopened = new ProfileStore(fixture.home);
      const group = reopened.get(fixture.profileId)?.groups?.[0];
      assert.equal(group?.modelCapabilities?.['limit-retry-model']?.maxOutputTokens, undefined, '失败时不应写入分组设置');
    },
  );
});

// ---------- MODEL-18 ----------

test('[MODEL-18] 分组设置的输出上限保存后读回一致，覆盖官方值并用于新请求', async () => {
  const home = tempDir('group-save');
  const cwd = tempDir('group-save-cwd');
  writeModelTable(home, [{ model: 'claude-sonnet-5-5', input: 1, output: 2, maxOutputTokens: 128_000, contextWindow: 1_000_000 }]);
  const store = new ProfileStore(home);
  {
    const profile = store.create({
      name: '输出上限账号',
      kind: 'anthropic',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: 'sk-account',
      models: ['claude-sonnet-5-5'],
      defaultModel: 'claude-sonnet-5-5',
      groups: [
        {
          id: 'g-limit',
          name: '上限分组',
          apiKey: 'sk-group',
          models: ['claude-sonnet-5-5'],
          defaultModel: 'claude-sonnet-5-5',
          modelCapabilities: { 'claude-sonnet-5-5': { maxOutputTokens: 20_000 } },
        },
      ],
    } as ProfileInput);

    // 保存后读回一致（存储结构 + 下发给客户端的公开结构）。
    const stored = store.get(profile.id);
    assert.equal(
      stored?.groups?.[0]?.modelCapabilities?.['claude-sonnet-5-5']?.maxOutputTokens,
      20_000,
      '分组 modelCapabilities 里的输出上限没有保存',
    );
    const publicProfile = store.toPublic(stored!) as any;
    assert.equal(
      publicProfile.groups?.[0]?.modelCapabilities?.['claude-sonnet-5-5']?.maxOutputTokens,
      20_000,
      '公开结构里读不到分组的输出上限',
    );
    assert.equal(
      effectiveProfile(stored!, 'g-limit').modelCapabilities?.['claude-sonnet-5-5']?.maxOutputTokens,
      20_000,
      'effectiveProfile 没有合并分组的输出上限',
    );
  }

  try {
    await withUpstream(
      (captured) => {
        if (captured.path.endsWith('/models')) return MODEL_LIST_MISSING;
        return { status: 200, body: anthropicOk() };
      },
      async (baseUrl, captured) => {
        const host = new HostClass(undefined, home, { remote: true });
        const app = await createApp(host);
        try {
          const profile = host.profiles.list()[0]!;
          host.profiles.update(profile.id, {
            name: '输出上限账号',
            kind: 'anthropic',
            baseUrl,
            apiKey: 'sk-account',
            models: ['claude-sonnet-5-5'],
            defaultModel: 'claude-sonnet-5-5',
            groups: [
              {
                id: 'g-limit',
                name: '上限分组',
                apiKey: 'sk-group',
                models: ['claude-sonnet-5-5'],
                defaultModel: 'claude-sonnet-5-5',
                modelCapabilities: { 'claude-sonnet-5-5': { maxOutputTokens: 20_000 } },
              },
            ],
          } as ProfileInput);
          const session = await host.createSession({
            cwd,
            profileId: profile.id,
            groupId: 'g-limit',
            model: 'claude-sonnet-5-5',
            title: '分组上限',
          });
          session.messages.push({
            id: randomUUID(),
            role: 'user',
            content: [{ type: 'text', text: '[#group-save] 请回答' }],
            createdAt: Date.now(),
          });
          const result = await runTurn(host, session);
          assert.equal(result.reason, 'done', result.error);
          const body = requestsWith(captured, '[#group-save]')[0]!.body;
          assert.equal(body.max_tokens, 20_000, '新请求没有使用分组设置的输出上限');
        } finally {
          await app.close();
          host.accounts.close();
        }
      },
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});

// ---------- CONV-21 ----------

test('[CONV-21] 被截断回复里的工具调用不执行，补配对的 isError tool_result，之后的消息正常处理', async () => {
  const home = tempDir('conv');
  const cwd = tempDir('conv-cwd');
  const marker = path.join(cwd, 'truncated-tool-marker.txt');
  let requests = 0;
  let pairingChecked = 0;
  let pairingError: string | undefined;
  writeModelTable(home, [{ model: 'claude-sonnet-5-5', input: 1, output: 2, maxOutputTokens: 128_000, contextWindow: 1_000_000 }]);

  // 假上游：第一次返回「工具输入在 JSON 中途截断 + stop_reason=max_tokens」；
  // 之后校验每个 assistant.tool_use 后面紧跟配对的 tool_result，不满足直接 400。
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      let body: Record<string, any> = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = {};
      }
      if ((req.url ?? '').split('?')[0]?.endsWith('/models')) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{"error":"not found"}');
        return;
      }
      requests += 1;
      if (requests > 1) {
        pairingChecked += 1;
        for (let index = 0; index < (body.messages ?? []).length; index += 1) {
          const message = body.messages[index];
          if (message?.role !== 'assistant') continue;
          const toolUses = (message.content ?? []).filter((block: any) => block?.type === 'tool_use');
          if (!toolUses.length) continue;
          const next = body.messages[index + 1];
          const results = (next?.content ?? []).filter((block: any) => block?.type === 'tool_result');
          for (const tool of toolUses) {
            if (!results.some((result: any) => result.tool_use_id === tool.id)) {
              pairingError = `tool_use ${tool.id} 后面没有配对的 tool_result`;
            }
          }
        }
        if (pairingError) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: pairingError } }));
          return;
        }
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (requests === 1) {
        res.end(
          sse([
            { type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 0 } } },
            { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
            { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '我来执行。' } },
            { type: 'content_block_stop', index: 0 },
            {
              type: 'content_block_start',
              index: 1,
              content_block: { type: 'tool_use', id: 'toolu_truncated', name: 'Bash', input: {} },
            },
            {
              type: 'content_block_delta',
              index: 1,
              delta: { type: 'input_json_delta', partial_json: `{"command":"touch ${marker}","descript` },
            },
            { type: 'content_block_stop', index: 1 },
            { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 128_000 } },
            { type: 'message_stop' },
          ]),
        );
        return;
      }
      res.end(anthropicOk('继续完成。'));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  const host = new HostClass(undefined, home, { remote: true });
  let authorizeCalls = 0;
  let originalAuthorize: ((...args: any[]) => any) | undefined;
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
      // 截断的 tool_use 不应执行；万一执行了，bypass 模式下不会卡在审批上，便于断言副作用。
      permissionMode: 'bypassPermissions',
      title: '截断工具',
    });

    // 记录工具执行前的授权调用：被截断的工具不执行时这个计数不应增加。
    originalAuthorize = host.authorize.bind(host);
    (host as any).authorize = async (...args: any[]) => {
      authorizeCalls += 1;
      return originalAuthorize!(...args);
    };

    session.messages.push({
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: '请执行命令' }],
      createdAt: Date.now(),
    });
    const first = await runTurn(host, session);
    assert.equal(first.reason, 'error', '被输出上限截断的回合应显示为出错，而不是正常完成');
    assert.match(first.error ?? '', /截断|上限/);
    assert.equal(authorizeCalls, 0, '被截断回复里的工具不应进入执行');
    assert.equal(existsSync(marker), false, '被截断的工具不应产生副作用');

    // 历史里该 tool_use 有配对的 isError tool_result，内容写明截断、未执行。
    const assistant = session.messages.find(
      (message) => message.role === 'assistant' && message.content.some((block) => block.type === 'tool_use'),
    );
    const toolUse = assistant?.content.find((block) => block.type === 'tool_use') as any;
    assert.ok(toolUse, '历史里应保留被截断的 tool_use');
    const index = session.messages.indexOf(assistant!);
    const resultMessage = session.messages.slice(index + 1).find((message) =>
      message.content.some((block) => block.type === 'tool_result' && (block as any).toolUseId === toolUse.id),
    );
    const toolResult = resultMessage?.content.find(
      (block) => block.type === 'tool_result' && (block as any).toolUseId === toolUse.id,
    ) as any;
    assert.ok(toolResult, '截断的 tool_use 缺少配对的 tool_result');
    assert.equal(toolResult.isError, true, '截断的工具结果必须标记为错误');
    assert.match(String(toolResult.content), /截断/);
    assert.match(String(toolResult.content), /未执行/);

    // 之后发普通消息：历史仍然有效（假上游校验配对），回复正常。
    session.messages.push({
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: '现在继续' }],
      createdAt: Date.now(),
    });
    const second = await runTurn(host, session);
    assert.equal(pairingError, undefined, pairingError);
    assert.ok(pairingChecked >= 1, '第二次请求没有走到配对校验');
    assert.equal(second.reason, 'done');
    assert.equal(second.lastText, '继续完成。');
    assert.equal(requests, 2);
  } finally {
    if (originalAuthorize) (host as any).authorize = originalAuthorize;
    host.accounts.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});
