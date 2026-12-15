// 输出上限验收测试（product/features/output-limit.md：MODEL-17、MODEL-19、MODEL-20、CONV-21；
// product/features/model-map.md：MODEL-12）。
//
// 当前行为（product/features/output-limit.md；MODEL-12）：
// - 一个模型的单次输出上限按顺序取，先取到的生效，都按模型名查（MODEL-12）：「模型价格」页为它手填的值
//   （<TANDEM_HOME>/model-prices-custom.json）；官方模型表里的 maxOutputTokens（<TANDEM_HOME>/model-prices.json，
//   version 为 MODEL_PRICE_TABLE_VERSION）；LiteLLM 汇总数据里的 maxOutputTokens（MODEL-34）。
//   三处都没有 = 未知，没有全局默认值。解析入口在 packages/server/src/model/（经 index.ts 导出），
//   显示（GET /api/models/capabilities）与发送（agent 循环 → providers）都用它。
// - ModelInfo.maxOutputTokensSource 取 'custom' | 'official' | 'litellm' | 'demo'；未知的模型不返回
//   maxOutputTokens 与来源。
// - 未知时这一轮在发出任何上游请求之前以出错结束：模型在官方模型表里时补法是到「模型价格」页手填这一格，
//   不在时补法是到「模型价格」页刷新对应厂商的官方数据；两种情况的文案不互相引用。
// - 上游以更小的最大值拒绝时，只认 Anthropic / OpenAI / DeepSeek 三种明确写法，按给出的值重试一次；
//   本轮出一条写明这次请求用的值与上游给出的值的提示，不落盘（分组与手填值文件都不写，下一轮第一发
//   仍用原来的值）；报错里没有给出最大值则不重试、原样显示上游错误。
//
// 只通过公开入口断言：Host + runTurn（agent 循环）、GET /api/models/capabilities、ProfileStore（存储读回）、
// 本地回环假上游收到的请求体、临时 TANDEM_HOME 里的数据文件本身。官方模型表、手填值与 LiteLLM 副本的内容
// 由测试自己写入临时 TANDEM_HOME，不依赖内置快照的具体数字。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type {
  LitellmEntry,
  ModelEffortLevel,
  ModelInfo,
  ModelPriceCustomEntry,
  ModelPriceCustomTable,
  ModelPriceEntry,
  ModelPriceVendor,
  ProfileInput,
} from '@tandem/protocol';
import { MODEL_PRICE_CUSTOM_VERSION, MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import { Host as HostClass } from '../src/host.js';
import { runTurn } from '../src/agent/loop.js';
import { ProfileStore } from '../src/config.js';
import { createApp } from '../src/server.js';
import type { SessionRecord } from '../src/types.js';

// ---------- 走查工具 ----------

const VENDOR_LABELS: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  gemini: 'Gemini',
  deepseek: 'DeepSeek',
  glm: 'GLM',
  kimi: 'Kimi',
  qwen: 'Qwen',
  minimax: 'MiniMax',
};

/** 官方模型表里的一个厂商（带一条合法的解析规则，夹具不刷新）。 */
function vendor(id: string, models: ModelPriceEntry[]): ModelPriceVendor {
  return {
    id,
    label: VENDOR_LABELS[id] ?? id,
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
  };
}

/** 只含占位条目的 LiteLLM 副本：避免内置快照给真实型号兜底，让「LiteLLM 里没有这个型号」确定。 */
const PLACEHOLDER_LITELLM: LitellmEntry[] = [
  { key: 'anthropic/e2e-litellm-placeholder', provider: 'anthropic', input: 1, output: 2 },
];

/**
 * 写一份夹具数据，Host 构造时载入：官方模型表（v8）、手填值（标记预设迁移已做过，不让载入时改写它）、
 * LiteLLM 副本（缺省只含占位条目）。
 */
function writeData(
  home: string,
  options: {
    vendors: ModelPriceVendor[];
    custom?: Record<string, ModelPriceCustomEntry>;
    litellm?: LitellmEntry[];
  },
): void {
  writeFileSync(
    path.join(home, 'model-prices.json'),
    JSON.stringify({ version: MODEL_PRICE_TABLE_VERSION, vendors: options.vendors }, null, 2),
  );
  const custom: ModelPriceCustomTable = {
    version: MODEL_PRICE_CUSTOM_VERSION,
    revision: 1,
    presetMigrated: true,
    models: options.custom ?? {},
  };
  writeFileSync(path.join(home, 'model-prices-custom.json'), JSON.stringify(custom, null, 2));
  writeFileSync(
    path.join(home, 'model-prices-litellm.json'),
    JSON.stringify(
      {
        url: 'https://example.test/litellm.json',
        fetchedAt: '2026-12-14T00:00:00.000Z',
        entries: options.litellm ?? PLACEHOLDER_LITELLM,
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

/** 请求体里的单次输出上限（新版 OpenAI 推理模型用 max_completion_tokens）。 */
function limitOf(request: Captured): number | undefined {
  return request.body.max_tokens ?? request.body.max_completion_tokens;
}

type GroupInput = {
  id?: string;
  name?: string;
  /** 分组里另外列出的模型名（只影响分组可选模型，不影响输出上限查找）。 */
  extraModels?: string[];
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
 * 建一份临时环境：写数据文件 → 起假上游 → Host + REST → 建账号/分组 → 跑用例 → 清理。
 * respond 收到上游请求，返回响应；模型列表请求默认 404（上游没有声明任何能力）。
 */
async function withFixture(
  options: {
    label: string;
    vendors: ModelPriceVendor[];
    custom?: Record<string, ModelPriceCustomEntry>;
    litellm?: LitellmEntry[];
    kind?: 'anthropic' | 'openai' | 'openai-compatible';
    model: string;
    group?: GroupInput;
    /** GET 模型列表的响应体；缺省 404。 */
    modelsList?: string;
    respond?: (captured: Captured, attempt: number) => Reply;
  },
  run: (fixture: Fixture) => Promise<void>,
): Promise<void> {
  const home = tempDir(options.label);
  const cwd = tempDir(`${options.label}-cwd`);
  writeData(home, options);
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
            ...(options.group
              ? {
                  groups: [
                    {
                      id: options.group.id ?? 'g-limit',
                      name: options.group.name ?? '上限分组',
                      apiKey: 'sk-group',
                      models: [options.model, ...(options.group.extraModels ?? [])],
                      defaultModel: options.model,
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

/** 能力接口：GET /api/models/capabilities（缺省用夹具的账号与分组）。 */
async function capabilities(
  fixture: Fixture,
  model: string,
  target: { profileId?: string; groupId?: string | null } = {},
): Promise<ModelInfo> {
  const query = new URLSearchParams({ profileId: target.profileId ?? fixture.profileId, model });
  const groupId = target.groupId === undefined ? fixture.groupId : target.groupId;
  if (groupId) query.set('groupId', groupId);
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
  options: { text: string; effort?: ModelEffortLevel; model?: string; permissionMode?: string },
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

/** 上限未知时这一轮的错误文字：模型在官方模型表里 / 不在，两种补法各一句。 */
const missingInTable = (model: string) =>
  `模型 ${model} 的单次输出上限未知，无法发送请求。请到「模型价格」页为这个模型手填「最大输出」。`;
const missingOutOfTable = (model: string) =>
  `模型 ${model} 的单次输出上限未知，无法发送请求。它不在官方模型表里，请到「模型价格」页刷新对应厂商的官方数据；官方页面上没有这个型号时无法使用（「模型价格」页没有这一行，手填不到）。`;

function assertNoOutputLimit(info: ModelInfo): void {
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
}

/** 分组里没有写进任何模型数值（不落盘）。 */
function assertNothingRecorded(fixture: Fixture): void {
  const reopened = new ProfileStore(fixture.home);
  const group = reopened.get(fixture.profileId)?.groups?.[0] as Record<string, unknown> | undefined;
  assert.equal(group?.modelCapabilities, undefined, '分组里写进了模型能力');
  assert.equal(
    readFileSync(path.join(fixture.home, 'profiles.json'), 'utf8').includes('modelCapabilities'),
    false,
    'profiles.json 里写进了模型能力',
  );
}

// ---------- MODEL-17：取值顺序 ----------

test('[MODEL-17] 官方模型表里有这个模型名：能力接口与发出的 max_tokens 都用表里的值，来源 official（盖过 LiteLLM）', async () => {
  await withFixture(
    {
      label: 'official',
      vendors: [
        vendor('anthropic', [
          {
            model: 'claude-sonnet-4-5',
            input: 1,
            output: 2,
            maxOutputTokens: 50_000,
            contextWindow: 200_000,
          },
        ]),
      ],
      litellm: [
        {
          key: 'anthropic/claude-sonnet-4-5',
          provider: 'anthropic',
          input: 9,
          output: 18,
          maxOutputTokens: 90_000,
          contextWindow: 900_000,
        },
      ],
      model: 'claude-sonnet-4-5',
      group: {},
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'claude-sonnet-4-5');
      assert.equal(info.maxOutputTokens, 50_000, '能力接口没有用官方模型表的最大输出');
      assert.equal(info.maxOutputTokensSource, 'official');

      const { result } = await turn(fixture, { text: '[#official] 请回答' });
      assert.equal(result.reason, 'done', result.error);
      const requests = requestsWith(fixture.captured, '[#official]');
      assert.equal(requests.length, 1);
      assert.equal(limitOf(requests[0]!), 50_000, '发给上游的 max_tokens 不是官方模型表的值');
    },
  );
});

test('[MODEL-17] 价格页手填的值优先于官方：来源 custom，对所有账号与分组生效', async () => {
  await withFixture(
    {
      label: 'custom',
      vendors: [
        vendor('anthropic', [
          {
            model: 'claude-sonnet-4-5',
            input: 1,
            output: 2,
            maxOutputTokens: 50_000,
            contextWindow: 200_000,
          },
        ]),
      ],
      custom: { 'claude-sonnet-4-5': { maxOutputTokens: 30_000 } },
      model: 'claude-sonnet-4-5',
      group: {},
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'claude-sonnet-4-5');
      assert.equal(info.maxOutputTokens, 30_000, '手填值没有盖过官方值');
      assert.equal(info.maxOutputTokensSource, 'custom');

      const { result } = await turn(fixture, { text: '[#custom] 请回答' });
      assert.equal(result.reason, 'done', result.error);
      assert.equal(
        limitOf(requestsWith(fixture.captured, '[#custom]')[0]!),
        30_000,
        '发给上游的 max_tokens 不是手填的值',
      );

      // 手填值全局生效：同一账号的另一个分组、另一个账号看到的都是它。
      const other = await fixture.host.profiles.create({
        name: '另一个账号',
        kind: 'anthropic',
        baseUrl: fixture.baseUrl,
        apiKey: 'sk-other',
        models: ['claude-sonnet-4-5'],
        defaultModel: 'claude-sonnet-4-5',
      } as unknown as ProfileInput);
      for (const target of [{ groupId: null }, { profileId: other.id }]) {
        const elsewhere = await capabilities(fixture, 'claude-sonnet-4-5', target);
        assert.equal(elsewhere.maxOutputTokens, 30_000, `手填值没有对 ${JSON.stringify(target)} 生效`);
        assert.equal(elsewhere.maxOutputTokensSource, 'custom');
      }
    },
  );
});

test('[MODEL-17] 官方没有公布最大输出时落到 LiteLLM（来源 litellm）；手填仍优先于 LiteLLM', async () => {
  await withFixture(
    {
      label: 'litellm',
      vendors: [
        vendor('anthropic', [
          { model: 'claude-haiku-4-5', input: 1, output: 2, contextWindow: 200_000 },
          { model: 'claude-opus-4-5', input: 1, output: 2, contextWindow: 200_000 },
        ]),
      ],
      custom: { 'claude-opus-4-5': { maxOutputTokens: 12_000 } },
      litellm: [
        {
          key: 'anthropic/claude-haiku-4-5',
          provider: 'anthropic',
          input: 1,
          output: 2,
          maxOutputTokens: 77_000,
          contextWindow: 200_000,
        },
        {
          key: 'anthropic/claude-opus-4-5',
          provider: 'anthropic',
          input: 1,
          output: 2,
          maxOutputTokens: 88_000,
          contextWindow: 200_000,
        },
      ],
      model: 'claude-haiku-4-5',
      group: { extraModels: ['claude-opus-4-5'] },
    },
    async (fixture) => {
      const fallback = await capabilities(fixture, 'claude-haiku-4-5');
      assert.equal(fallback.maxOutputTokens, 77_000, '官方没有最大输出时没有落到 LiteLLM');
      assert.equal(fallback.maxOutputTokensSource, 'litellm');
      const first = await turn(fixture, { text: '[#litellm] 请回答' });
      assert.equal(first.result.reason, 'done', first.result.error);
      assert.equal(limitOf(requestsWith(fixture.captured, '[#litellm]')[0]!), 77_000);

      const manual = await capabilities(fixture, 'claude-opus-4-5');
      assert.equal(manual.maxOutputTokens, 12_000, '手填值没有盖过 LiteLLM');
      assert.equal(manual.maxOutputTokensSource, 'custom');
      const second = await turn(fixture, { text: '[#litellm-manual] 请回答', model: 'claude-opus-4-5' });
      assert.equal(second.result.reason, 'done', second.result.error);
      assert.equal(limitOf(requestsWith(fixture.captured, '[#litellm-manual]')[0]!), 12_000);
    },
  );
});

test('[MODEL-17] 只按模型名查：手填值文件里只写名字是前缀的键不生效，上游模型列表里的 max_tokens 不是来源', async () => {
  await withFixture(
    {
      label: 'by-name',
      vendors: [
        vendor('anthropic', [
          {
            model: 'claude-sonnet-4-5',
            input: 1,
            output: 2,
            maxOutputTokens: 40_000,
            contextWindow: 200_000,
          },
          { model: 'claude-sonnet-4', input: 1, output: 2, maxOutputTokens: 20_000, contextWindow: 200_000 },
        ]),
      ],
      // claude-sonnet-4 是 claude-sonnet-4-5 的前缀：不能套用。
      custom: { 'claude-sonnet-4': { maxOutputTokens: 11_000 } },
      model: 'claude-sonnet-4-5',
      group: {},
      modelsList: JSON.stringify({
        data: [{ id: 'claude-sonnet-4-5', object: 'model', max_tokens: 7_777 }],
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
        listed.models.some((model) => model.id === 'claude-sonnet-4-5'),
        '假上游的模型列表没有返回这个模型',
      );

      const info = await capabilities(fixture, 'claude-sonnet-4-5');
      assert.equal(info.maxOutputTokens, 40_000, '前缀键或上游模型列表的 max_tokens 被当成了这个模型的上限');
      assert.equal(info.maxOutputTokensSource, 'official');

      const { result } = await turn(fixture, { text: '[#by-name] 请回答' });
      assert.equal(result.reason, 'done', result.error);
      assert.equal(limitOf(requestsWith(fixture.captured, '[#by-name]')[0]!), 40_000);
    },
  );
});

// ---------- MODEL-17：三处都没有 ----------

test('[MODEL-17] 三处都没有：表内型号与表外型号各有一种错误文案，这一轮在发出任何上游请求之前以出错结束', async () => {
  await withFixture(
    {
      label: 'unknown',
      vendors: [
        vendor('anthropic', [
          // 表内：单价与上下文长度都有，只缺最大输出；LiteLLM 副本里也没有它。
          { model: 'claude-haiku-4-5', input: 1, output: 2, contextWindow: 200_000 },
        ]),
      ],
      litellm: [
        // 表外：LiteLLM 给出单价与上下文长度，没有最大输出。
        { key: 'zai/glm-4.6', provider: 'zai', input: 1, output: 2, contextWindow: 200_000 },
      ],
      model: 'claude-haiku-4-5',
      group: { extraModels: ['glm-4.6'] },
    },
    async (fixture) => {
      const inTable = await turn(fixture, { text: '[#unknown-in] 请回答' });
      assert.equal(inTable.result.reason, 'error', '上限未知的模型不能正常发送');
      assert.equal(inTable.result.error, missingInTable('claude-haiku-4-5'), '表内型号的错误文案不对');
      assert.equal(
        (inTable.result.error ?? '').includes('不在官方模型表里'),
        false,
        '表内型号的文案引用了表外型号的补法',
      );

      const outOfTable = await turn(fixture, { text: '[#unknown-out] 请回答', model: 'glm-4.6' });
      assert.equal(outOfTable.result.reason, 'error', '上限未知的模型不能正常发送');
      assert.equal(outOfTable.result.error, missingOutOfTable('glm-4.6'), '表外型号的错误文案不对');
      assert.equal(
        (outOfTable.result.error ?? '').includes('手填「最大输出」'),
        false,
        '表外型号的文案引用了表内型号的补法',
      );

      assert.equal(chatRequests(fixture.captured).length, 0, '上限未知时仍然向上游发了请求');

      for (const model of ['claude-haiku-4-5', 'glm-4.6']) {
        assertNoOutputLimit(await capabilities(fixture, model));
      }
      // 另两项照常给出。
      const info = await capabilities(fixture, 'claude-haiku-4-5');
      assert.equal(info.contextWindow, 200_000);
      assert.equal(info.contextWindowSource, 'official');
    },
  );
});

test('[MODEL-17] 旧数据里分组的自定义单价与模型能力读入时丢弃，不决定上限', async () => {
  const home = tempDir('legacy');
  const cwd = tempDir('legacy-cwd');
  writeData(home, {
    vendors: [
      vendor('anthropic', [
        {
          model: 'claude-sonnet-4-5',
          input: 1,
          output: 2,
          maxOutputTokens: 50_000,
          contextWindow: 200_000,
        },
      ]),
    ],
  });
  try {
    await withUpstream(
      (captured) => (captured.path.endsWith('/models') ? MODEL_LIST_MISSING : { status: 200, body: anthropicOk() }),
      async (baseUrl, captured) => {
        writeFileSync(
          path.join(home, 'profiles.json'),
          JSON.stringify({
            profiles: [
              {
                id: 'p-legacy',
                name: '存量账号',
                kind: 'anthropic',
                baseUrl,
                apiKey: 'sk-account',
                models: ['claude-sonnet-4-5'],
                defaultModel: 'claude-sonnet-4-5',
                createdAt: 1,
                groups: [
                  {
                    id: 'g-legacy',
                    name: '存量分组',
                    apiKey: 'sk-group',
                    keys: [{ id: 'k-legacy', apiKey: 'sk-group' }],
                    models: ['claude-sonnet-4-5'],
                    defaultModel: 'claude-sonnet-4-5',
                    modelCapabilities: {
                      'claude-sonnet-4-5': { maxOutputTokens: 9_999, contextWindow: 1 },
                    },
                    price: { 'claude-sonnet-4-5': { input: 7, output: 14 } },
                  },
                ],
              },
            ],
          }),
        );
        const host = new HostClass(undefined, home, { remote: true });
        const app = await createApp(host);
        try {
          const stored = host.profiles.get('p-legacy')!;
          const group = stored.groups?.[0] as Record<string, unknown> | undefined;
          assert.equal(group?.modelCapabilities, undefined, '旧数据里的分组模型能力没有在读入时丢弃');
          assert.equal(group?.price, undefined, '旧数据里的分组自定义单价没有在读入时丢弃');
          const published = host.profiles.toPublic(stored) as unknown as {
            groups?: Array<Record<string, unknown>>;
          };
          assert.equal(published.groups?.[0]?.modelCapabilities, undefined, '公开结构里仍有分组模型能力');
          assert.equal(published.groups?.[0]?.price, undefined, '公开结构里仍有分组自定义单价');

          const session = await host.createSession({
            cwd,
            profileId: 'p-legacy',
            groupId: 'g-legacy',
            model: 'claude-sonnet-4-5',
            title: '存量上限',
          });
          session.messages.push({
            id: randomUUID(),
            role: 'user',
            content: [{ type: 'text', text: '[#legacy] 请回答' }],
            createdAt: Date.now(),
          });
          const result = await runTurn(host, session);
          assert.equal(result.reason, 'done', result.error);
          assert.equal(
            limitOf(requestsWith(captured, '[#legacy]')[0]!),
            50_000,
            '旧数据里的分组上限仍被当成了这个模型的上限',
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
  const vendors = [
    vendor('deepseek', [
      {
        model: 'deepseek-v4-pro',
        input: 1,
        output: 2,
        maxOutputTokens: 384_000,
        contextWindow: 1_000_000,
      },
    ]),
    vendor('anthropic', [
      { model: 'claude-opus-4-5', input: 1, output: 2, maxOutputTokens: 128_000, contextWindow: 200_000 },
    ]),
  ];
  const mapping = { 'deepseek-v4-pro': 'claude-opus-4-5' };

  // Anthropic 协议。
  await withFixture(
    {
      label: 'map-anthropic',
      vendors,
      model: 'deepseek-v4-pro',
      group: { modelMap: mapping },
    },
    async (fixture) => {
      const info = await capabilities(fixture, 'deepseek-v4-pro');
      assert.equal(info.maxOutputTokens, 384_000, '能力接口没有按模型名取输出上限');
      const { result } = await turn(fixture, { text: '[#map-a] 请回答' });
      assert.equal(result.reason, 'done', result.error);
      const requests = requestsWith(fixture.captured, '[#map-a]');
      assert.equal(requests[0]!.body.model, 'claude-opus-4-5', 'Anthropic 请求体没有换成映射的上游 id');
      assert.equal(limitOf(requests[0]!), 384_000, 'Anthropic 的 max_tokens 没有按模型名取值');
    },
  );

  // OpenAI 兼容协议。
  await withFixture(
    {
      label: 'map-openai',
      vendors,
      kind: 'openai-compatible',
      model: 'deepseek-v4-pro',
      group: { modelMap: mapping },
    },
    async (fixture) => {
      const { result } = await turn(fixture, { text: '[#map-o] 请回答' });
      assert.equal(result.reason, 'done', result.error);
      const requests = requestsWith(fixture.captured, '[#map-o]');
      assert.equal(requests[0]!.body.model, 'claude-opus-4-5', 'OpenAI 兼容请求体没有换成映射的上游 id');
      assert.equal(limitOf(requests[0]!), 384_000, 'OpenAI 兼容的 max_tokens 没有按模型名取值');
    },
  );
});

// ---------- MODEL-19：显示的就是发出去的 ----------

test('[MODEL-19] 能力接口显示的上限就是发给上游的值，来源标 custom / official / litellm', async () => {
  const cases: Array<{
    label: string;
    model: string;
    custom: Record<string, ModelPriceCustomEntry>;
    expected: number;
    source: 'custom' | 'official' | 'litellm';
  }> = [
    {
      label: 'same-custom',
      model: 'claude-sonnet-4-5',
      custom: { 'claude-sonnet-4-5': { maxOutputTokens: 22_000 } },
      expected: 22_000,
      source: 'custom',
    },
    { label: 'same-official', model: 'claude-sonnet-4-5', custom: {}, expected: 44_000, source: 'official' },
    { label: 'same-litellm', model: 'claude-haiku-4-5', custom: {}, expected: 66_000, source: 'litellm' },
  ];
  for (const item of cases) {
    await withFixture(
      {
        label: item.label,
        vendors: [
          vendor('anthropic', [
            {
              model: 'claude-sonnet-4-5',
              input: 1,
              output: 2,
              maxOutputTokens: 44_000,
              contextWindow: 200_000,
            },
            { model: 'claude-haiku-4-5', input: 1, output: 2, contextWindow: 200_000 },
          ]),
        ],
        custom: item.custom,
        litellm: [
          {
            key: 'anthropic/claude-haiku-4-5',
            provider: 'anthropic',
            input: 1,
            output: 2,
            maxOutputTokens: 66_000,
            contextWindow: 200_000,
          },
        ],
        model: item.model,
        group: {},
      },
      async (fixture) => {
        const info = await capabilities(fixture, item.model);
        assert.equal(info.maxOutputTokens, item.expected, `${item.source} 来源：能力接口的值不对`);
        assert.equal(info.maxOutputTokensSource, item.source, `${item.source} 来源没有下发`);

        const marker = `[#${item.label}]`;
        const { result } = await turn(fixture, { text: `${marker} 请回答` });
        assert.equal(result.reason, 'done', result.error);
        const sent = limitOf(requestsWith(fixture.captured, marker)[0]!);
        assert.equal(sent, info.maxOutputTokens, `${item.source} 来源：显示的值与发出去的值不同`);
        assert.equal(sent, item.expected);
      },
    );
  }
});

// ---------- MODEL-20：与思考档位无关 ----------

test('[MODEL-20] 发给上游的输出上限与思考档位无关：官方档位、预设档位与不选档位都用同一个值', async () => {
  await withFixture(
    {
      label: 'effort',
      vendors: [
        vendor('anthropic', [
          {
            model: 'claude-sonnet-4-5',
            input: 1,
            output: 2,
            maxOutputTokens: 100_000,
            contextWindow: 1_000_000,
            efforts: { anthropic: { levels: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high' } },
          },
          { model: 'claude-haiku-4-5', input: 1, output: 2, maxOutputTokens: 64_000, contextWindow: 200_000 },
        ]),
      ],
      // 预算形状的预设：档位来自它（内置初始内容里的 anthropic）。
      custom: { 'claude-haiku-4-5': { efforts: { anthropic: { presetId: 'anthropic' } } } },
      model: 'claude-sonnet-4-5',
      group: { extraModels: ['claude-haiku-4-5'] },
    },
    async (fixture) => {
      // 官方收录的档位（含超高）与不选档位：同一个上限。
      const official = await capabilities(fixture, 'claude-sonnet-4-5');
      assert.deepEqual(
        official.efforts,
        ['low', 'medium', 'high', 'xhigh', 'max'],
        `官方档位不对：${JSON.stringify(official.efforts)}`,
      );
      for (const effort of [...official.efforts!, undefined]) {
        const marker = `[#effort-${effort ?? 'none'}]`;
        const { result } = await turn(fixture, { text: `${marker} 请回答`, ...(effort ? { effort } : {}) });
        assert.equal(result.reason, 'done', result.error);
        assert.equal(
          limitOf(requestsWith(fixture.captured, marker)[0]!),
          100_000,
          `${effort ?? '未选档位'} 发出的上限不是 100000`,
        );
      }

      // 预算形状的预设：max_tokens 是模型上限，且大于 budget_tokens。
      const preset = await capabilities(fixture, 'claude-haiku-4-5');
      assert.deepEqual(
        preset.efforts,
        ['off', 'low', 'medium', 'high', 'max'],
        `预设档位不对：${JSON.stringify(preset.efforts)}`,
      );
      for (const effort of preset.efforts!) {
        const marker = `[#budget-${effort}]`;
        const { result } = await turn(fixture, {
          text: `${marker} 请回答`,
          effort,
          model: 'claude-haiku-4-5',
        });
        assert.equal(result.reason, 'done', result.error);
        const body = requestsWith(fixture.captured, marker)[0]!.body;
        assert.equal(body.max_tokens, 64_000, `${effort} 发出的上限不是 64000`);
        if (effort === 'off') {
          assert.equal(body.thinking, undefined, 'off 不应发 thinking');
        } else {
          assert.equal(body.thinking?.type, 'enabled', `${effort} 应发 thinking 预算`);
          assert.ok(
            typeof body.thinking?.budget_tokens === 'number' && body.thinking.budget_tokens > 0,
            'thinking 预算不是正数',
          );
          assert.ok(body.max_tokens > body.thinking.budget_tokens, 'max_tokens 必须大于 budget_tokens');
        }
      }
      const top = requestsWith(fixture.captured, '[#budget-max]')[0]!.body;
      assert.equal(top.thinking?.budget_tokens, 32_000, '预设里 max 档的预算不是 32000');
    },
  );

  // OpenAI 兼容协议：max_tokens 12,345。
  await withFixture(
    {
      label: 'effort-openai',
      vendors: [vendor('openai', [{ model: 'gpt-5.2', input: 1, output: 2, maxOutputTokens: 12_345, contextWindow: 400_000 }])],
      kind: 'openai-compatible',
      model: 'gpt-5.2',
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
      vendors: [vendor('openai', [{ model: 'gpt-5.2', input: 1, output: 2, maxOutputTokens: 12_345, contextWindow: 400_000 }])],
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
        message: `max_tokens: 50000 > ${max}, which is the maximum allowed number of output tokens for claude-sonnet-4-5`,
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

test('[MODEL-20] 上游按三种明确写法拒绝：只重试一次、用上游给出的值，本轮提示写明两个值，不落盘', async () => {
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
        vendors: [
          vendor('anthropic', [
            {
              model: 'claude-sonnet-4-5',
              input: 1,
              output: 2,
              maxOutputTokens: 50_000,
              contextWindow: 200_000,
            },
          ]),
        ],
        kind: item.kind,
        model: 'claude-sonnet-4-5',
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
        const customBefore = readFileSync(path.join(fixture.home, 'model-prices-custom.json'), 'utf8');
        const { session, result } = await turn(fixture, { text: '[#reject] 请回答' });
        assert.equal(result.reason, 'done', `${item.label}: 重试成功后应正常结束（${result.error}）`);
        const firstTurn = requestsWith(fixture.captured, '[#reject]');
        assert.equal(firstTurn.length, 2, `${item.label}: 应恰好重试一次`);
        assert.equal(limitOf(firstTurn[0]!), 50_000);
        assert.equal(limitOf(firstTurn[1]!), item.max, `${item.label}: 重试没有用上游给出的值`);

        // 本轮恰好一条提示，逐字写明这次请求用的值与上游给出的值。
        const notices = noticeTexts(session);
        assert.equal(
          notices.filter((text) => text.includes('当前请求最大输出为')).length,
          1,
          `${item.label}: 本轮的提示不是恰好一条：${JSON.stringify(notices)}`,
        );
        assert.ok(
          notices.includes(
            `当前请求最大输出为：50000，上游最大输出值为：${item.max}，请到"模型价格"页调整该值`,
          ),
          `${item.label}: 提示文字不对：${JSON.stringify(notices)}`,
        );

        // 不落盘：分组里没有模型能力，手填值文件原样。
        assertNothingRecorded(fixture);
        assert.equal(
          readFileSync(path.join(fixture.home, 'model-prices-custom.json'), 'utf8'),
          customBefore,
          `${item.label}: 手填值文件被改动`,
        );

        // 能力接口仍是原来的值；下一轮第一发仍用原来的值。
        const info = await capabilities(fixture, 'claude-sonnet-4-5');
        assert.equal(info.maxOutputTokens, 50_000, `${item.label}: 纠正后的值被记了下来`);
        assert.equal(info.maxOutputTokensSource, 'official');
        await turn(fixture, { text: '[#after] 请回答' });
        const nextTurn = requestsWith(fixture.captured, '[#after]');
        assert.equal(nextTurn.length, 1, `${item.label}: 下一轮请求没有发出`);
        assert.equal(limitOf(nextTurn[0]!), 50_000, `${item.label}: 下一轮第一发没有用原来的值`);
      },
    );
  }
});

// ---------- MODEL-20：报错里没给最大值 ----------

test('[MODEL-20] 上游 400 里没有给出最大值：不重试，错误原样包含上游文字，不写任何东西', async () => {
  const upstreamMessage = 'max_tokens is too large for this model';
  await withFixture(
    {
      label: 'no-max',
      vendors: [
        vendor('anthropic', [
          {
            model: 'claude-sonnet-4-5',
            input: 1,
            output: 2,
            maxOutputTokens: 50_000,
            contextWindow: 200_000,
          },
        ]),
      ],
      model: 'claude-sonnet-4-5',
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
      const customBefore = readFileSync(path.join(fixture.home, 'model-prices-custom.json'), 'utf8');
      const { result } = await turn(fixture, { text: '[#no-max] 请回答' });
      assert.equal(result.reason, 'error');
      assert.equal(requestsWith(fixture.captured, '[#no-max]').length, 1, '没有给出最大值时不应重试');
      assert.ok((result.error ?? '').includes(upstreamMessage), `错误里没有原样包含上游文字：${result.error}`);
      assertNothingRecorded(fixture);
      assert.equal(readFileSync(path.join(fixture.home, 'model-prices-custom.json'), 'utf8'), customBefore);
    },
  );
});

// ---------- MODEL-20：重试后仍失败 ----------

test('[MODEL-20] 重试仍失败：报错，总共 2 个请求，不写任何东西', async () => {
  await withFixture(
    {
      label: 'retry-fails',
      vendors: [
        vendor('anthropic', [
          {
            model: 'claude-sonnet-4-5',
            input: 1,
            output: 2,
            maxOutputTokens: 50_000,
            contextWindow: 200_000,
          },
        ]),
      ],
      model: 'claude-sonnet-4-5',
      group: {},
      respond: (captured) => {
        if (lastUserText(captured.body).includes('[#twice]')) return anthropicReject(32_000);
        return { status: 200, body: anthropicOk() };
      },
    },
    async (fixture) => {
      const customBefore = readFileSync(path.join(fixture.home, 'model-prices-custom.json'), 'utf8');
      const { result } = await turn(fixture, { text: '[#twice] 请回答' });
      assert.equal(result.reason, 'error', '重试仍失败时应报错');
      assert.equal(requestsWith(fixture.captured, '[#twice]').length, 2, '最多重试一次');
      assertNothingRecorded(fixture);
      assert.equal(readFileSync(path.join(fixture.home, 'model-prices-custom.json'), 'utf8'), customBefore);
    },
  );
});

// ---------- CONV-21 ----------

test('[CONV-21] 被截断回复里的工具调用不执行，补配对的 isError tool_result，之后的消息正常处理', async () => {
  const home = tempDir('conv');
  const cwd = tempDir('conv-cwd');
  const marker = path.join(cwd, 'truncated-tool-marker.txt');
  let requests = 0;
  let pairingChecked = 0;
  let pairingError: string | undefined;
  writeData(home, {
    vendors: [
      vendor('anthropic', [
        {
          model: 'claude-sonnet-4-5',
          input: 1,
          output: 2,
          maxOutputTokens: 128_000,
          contextWindow: 1_000_000,
        },
      ]),
    ],
  });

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
      models: ['claude-sonnet-4-5'],
      defaultModel: 'claude-sonnet-4-5',
    } as ProfileInput);
    const session = await host.createSession({
      cwd,
      profileId: profile.id,
      model: 'claude-sonnet-4-5',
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
