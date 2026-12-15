// MODEL 模型映射表验收测试（product/features/model-map.md，MODEL-9…MODEL-13）。
// 只通过公开入口断言：ProfileStore / effectiveProfile / streamChat（provider 构造上游请求体）/
// resolvePriceForModel / applyModelCapabilities / UsageStore / sessionUsageBreakdown。
//
// 当前行为（product/features/model-map.md：MODEL-9…MODEL-13）：
// - StoredProfileGroup.modelMap?: Record<string, string>（模型名 → 上游 id），
//   ProfileGroupInput.modelMap?: Record<string, string>；effectiveProfile(profile, groupId)
//   把它合并进返回的 profile.modelMap。键按现有 normalizeModels 约定 trim、去空，大小写保持。
// - anthropic / openai 两个 provider 构造请求体时把 model 换成 modelMap 里的上游 id；未命中原样发出。
// - [MODEL-12] 守住「映射只影响请求体，不影响计价与模型能力」：两者都按模型名查——单价取
//   「模型价格」页手填 → 官方模型表 → LiteLLM，思考档位与上下文长度取手填 → 官方模型表。
// 官方价由测试自己写入临时 TANDEM_HOME 的 model-prices.json（version 为 MODEL_PRICE_TABLE_VERSION），不依赖内置快照的内容。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ModelPriceCustomTable, ProfileInput } from '@tandem/protocol';
import { MODEL_PRICE_CUSTOM_VERSION, MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import type { Host } from '../src/host.js';
import { ProfileStore, effectiveProfile } from '../src/config.js';
import { streamChat } from '../src/providers/index.js';
import { applyModelCapabilities } from '../src/providers/capabilities.js';
import { loadModelPrices } from '../src/model/index.js';
import { UsageStore, resolvePriceForModel } from '../src/usage.js';
import { sessionUsageBreakdown } from '../src/host/usage.js';
import type { SessionRecord, StoredProfile, StoredProfileGroup } from '../src/types.js';

const DISPLAY = 'deepseek-chat';
const UPSTREAM = 'claude-sonnet-5-5';

/**
 * 写一份测试自备的官方模型表（version 为 MODEL_PRICE_TABLE_VERSION）并载入：不依赖内置快照里有哪些型号与价格。
 * deepseek-chat：$0.27 / $1.1；上游 id 自己有 $2 / $10 的官方价和思考档位。
 * 手填值文件带迁移标记（载入时不按旧规则自动选预设），LiteLLM 副本只含占位条目。
 */
function loadPriceTable(custom: ModelPriceCustomTable['models'] = {}): string {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-model-map-prices-'));
  const rules = [
    {
      type: 'html-table',
      url: 'https://example.test/pricing',
      table: 'table',
      columns: { model: 0, input: 1, output: 2, maxOutputTokens: 3 },
    },
  ];
  writeFileSync(
    path.join(home, 'model-prices.json'),
    JSON.stringify(
      {
        version: MODEL_PRICE_TABLE_VERSION,
        vendors: [
          {
            id: 'deepseek',
            label: 'DeepSeek',
            source: 'https://example.test/pricing',
            updatedAt: '2026-11-27',
            rules,
            models: [{ model: DISPLAY, input: 0.27, output: 1.1, maxOutputTokens: 64_000, contextWindow: 128_000 }],
          },
          {
            id: 'anthropic',
            label: 'Anthropic',
            source: 'https://example.test/pricing',
            updatedAt: '2026-11-27',
            rules,
            models: [
              {
                model: UPSTREAM,
                input: 2,
                output: 10,
                maxOutputTokens: 128_000,
                contextWindow: 1_000_000,
                efforts: { anthropic: { levels: ['low', 'medium', 'high'], defaultEffort: 'high' } },
              },
            ],
          },
        ],
      },
      null,
      2,
    ),
  );
  writeFileSync(
    path.join(home, 'model-prices-custom.json'),
    JSON.stringify({ version: MODEL_PRICE_CUSTOM_VERSION, revision: 0, presetMigrated: true, models: custom }, null, 2),
  );
  writeFileSync(
    path.join(home, 'model-prices-litellm.json'),
    JSON.stringify({
      url: 'https://example.test/litellm.json',
      fetchedAt: '2026-12-14T00:00:00.000Z',
      entries: [{ key: 'anthropic/e2e-litellm-placeholder', provider: 'anthropic', input: 1, output: 2 }],
    }),
  );
  loadModelPrices(home);
  return home;
}

/** 一个分组把模型名 deepseek-chat 映射到上游 claude-sonnet-5-5 的账号。 */
function mappingProfile(baseUrl: string, groupPatch: Record<string, unknown> = {}): StoredProfile {
  return {
    id: 'p-map',
    name: '映射账号',
    kind: 'anthropic',
    baseUrl,
    apiKey: 'sk-account',
    models: [DISPLAY, 'deepseek-reasoner'],
    defaultModel: DISPLAY,
    createdAt: 1,
    groups: [
      {
        id: 'g-map',
        name: '中转',
        apiKey: 'sk-group',
        keys: [{ id: 'k-map', apiKey: 'sk-group' }],
        models: [DISPLAY, 'deepseek-reasoner'],
        defaultModel: DISPLAY,
        modelMap: { [DISPLAY]: UPSTREAM },
        ...groupPatch,
      } as unknown as StoredProfileGroup,
    ],
  } as unknown as StoredProfile;
}

function sse(events: Array<Record<string, unknown>>): string {
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

const ANTHROPIC_OK = sse([
  { type: 'message_start', message: { usage: { input_tokens: 3, output_tokens: 0 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
  { type: 'message_stop' },
]);

const OPENAI_OK =
  'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n' +
  'data: {"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\n' +
  'data: [DONE]\n\n';

interface CapturedRequest {
  path: string;
  body: Record<string, any>;
}

/** 本地回环假上游：按路径返回 Anthropic / OpenAI 两种最小 SSE，并记录收到的请求体。 */
async function withUpstream(
  run: (baseUrl: string, captured: CapturedRequest[]) => Promise<void>,
): Promise<void> {
  const captured: CapturedRequest[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      captured.push({ path: req.url ?? '', body: raw ? JSON.parse(raw) : {} });
      const anthropic = (req.url ?? '').includes('/messages');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(anthropic ? ANTHROPIC_OK : OPENAI_OK);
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

function request(profile: StoredProfile, model: string, effort?: 'low' | 'high') {
  return streamChat({
    profile,
    model,
    system: 'sys',
    messages: [
      { id: 'm1', role: 'user', content: [{ type: 'text', text: 'hi' }], createdAt: 1 },
    ] as never,
    tools: [],
    blocks: [],
    signal: new AbortController().signal,
    idleTimeoutSec: 30,
    maxOutputTokens: 64_000,
    ...(effort ? { effort } : {}),
    onBlockStart: () => {},
    onText: () => {},
    onToolInput: () => {},
  });
}

test('[MODEL-9] 分组保存模型映射表：模型名 → 上游 id，读回一致；未收录模型原样发出', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-model-map-'));
  try {
    const store = new ProfileStore(home);
    const created = store.create({
      name: '映射账号',
      kind: 'anthropic',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: 'sk-account',
      models: [DISPLAY, 'deepseek-reasoner'],
      defaultModel: DISPLAY,
      groups: [
        {
          name: '中转',
          apiKey: 'sk-group',
          models: [DISPLAY, 'deepseek-reasoner'],
          defaultModel: DISPLAY,
          // 键按 normalizeModels 约定 trim、去空；大小写保持。
          modelMap: {
            '  deepseek-chat  ': UPSTREAM,
            '': 'ignored-empty-name',
            'deepseek-reasoner': 'deepseek-reasoner',
          },
        },
      ],
    } as unknown as ProfileInput);
    const groupId = created.groups?.[0]?.id;
    assert.ok(groupId, '分组没有创建');
    const expected = { [DISPLAY]: UPSTREAM, 'deepseek-reasoner': 'deepseek-reasoner' };
    assert.deepEqual(created.groups?.[0]?.modelMap, expected, '创建分组后没有保存模型映射表');

    // 落盘后重新打开，读回一致。
    const reopened = new ProfileStore(home);
    const stored = reopened.get(created.id);
    assert.deepEqual(stored?.groups?.[0]?.modelMap, expected, '重新打开后模型映射表丢失或被改写');

    // effectiveProfile 把分组的映射表合并进运行时账号。
    const effective = effectiveProfile(stored!, groupId);
    assert.deepEqual(effective.modelMap, expected, 'effectiveProfile 没有合并分组的模型映射表');
    // 表里没有的模型：映射表里查不到，上游 id 就是模型名本身。
    assert.equal(effective.modelMap?.['claude-opus-5-5'], undefined, '未收录的模型不应凭空出现在映射表里');

    // 更新分组时整体替换映射表。
    reopened.update(created.id, {
      name: '映射账号',
      kind: 'anthropic',
      baseUrl: 'http://127.0.0.1:1',
      models: [DISPLAY],
      defaultModel: DISPLAY,
      groups: [
        {
          id: groupId,
          name: '中转',
          models: [DISPLAY],
          defaultModel: DISPLAY,
          modelMap: { [DISPLAY]: 'upstream-chat-v2' },
        },
      ],
    } as unknown as ProfileInput);
    assert.deepEqual(
      reopened.get(created.id)?.groups?.[0]?.modelMap,
      { [DISPLAY]: 'upstream-chat-v2' },
      '更新分组后映射表没有整体替换',
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }

  // 未收录的模型原样发给上游（映射表外的模型名就是上游 id）。
  const tableHome = loadPriceTable();
  try {
    await withUpstream(async (baseUrl, captured) => {
      const profile = effectiveProfile(mappingProfile(baseUrl), 'g-map');
      await request(profile, 'claude-opus-5-5');
      assert.equal(captured[0]?.body.model, 'claude-opus-5-5', '映射表外的模型被改写');
    });
  } finally {
    rmSync(tableHome, { recursive: true, force: true });
  }
});

test('[MODEL-12] 计价与模型能力按模型名（deepseek-chat）判，不按上游 id（claude-sonnet-5-5）', async (t) => {
  const tableHome = loadPriceTable();
  t.after(() => rmSync(tableHome, { recursive: true, force: true }));
  // 官方价按模型名：deepseek-chat $0.27 / $1.1（不是上游 Sonnet 5.5 的 $2 / $10），再乘分组倍率 0.5。
  const plain = effectiveProfile(mappingProfile('http://127.0.0.1:1', { multiplier: 0.5 }), 'g-map');
  const official = resolvePriceForModel(plain, DISPLAY);
  assert.equal(official?.price.input, 0.135, '输入价没有按模型名 × 分组倍率');
  assert.equal(official?.price.output, 0.55, '输出价没有按模型名 × 分组倍率');
  const base = official as unknown as { base?: { input?: number }; official?: { input?: number } } | undefined;
  assert.equal(base?.base?.input ?? base?.official?.input, 0.27, '未乘倍率的单价应取 deepseek-chat');
  assert.equal(official?.groupMultiplier, 0.5);
  assert.notEqual(official?.price.input, 1, '计价错误地用了上游 Sonnet 5.5 的单价');

  // 模型能力按模型名：deepseek-chat 没有思考档位、上下文 128K（夹具的官方模型表给出）；
  // 上游 Sonnet 5.5 有档位、上下文 1M。
  const displayInfo = applyModelCapabilities({ id: DISPLAY } as never, 'anthropic');
  assert.equal(displayInfo.contextWindow, 128_000, 'deepseek-chat 的上下文长度没有按模型名取官方值');
  assert.equal(displayInfo.contextWindowSource, 'official', 'deepseek-chat 的上下文长度来源不是官方模型表');
  assert.equal(Object.hasOwn(displayInfo, 'efforts'), false, 'deepseek-chat 不应有 thinking 档位');
  const upstreamInfo = applyModelCapabilities({ id: UPSTREAM } as never, 'anthropic');
  assert.deepEqual(upstreamInfo.efforts, ['low', 'medium', 'high'], 'Sonnet 5.5 的思考档位没有按模型名取');
  assert.equal(upstreamInfo.contextWindow, 1_000_000, 'Sonnet 5.5 的上下文长度没有按模型名取官方值');
  assert.equal(upstreamInfo.contextWindowSource, 'official', 'Sonnet 5.5 的上下文长度来源不是官方模型表');

  // 发请求时能力也按模型名判断：deepseek-chat 没有档位，即使请求体已换成 Sonnet 5.5 也不能带思考参数。
  await withUpstream(async (baseUrl, captured) => {
    const profile = effectiveProfile(mappingProfile(baseUrl), 'g-map');
    await request(profile, DISPLAY, 'high');
    assert.equal(captured[0]?.body.model, UPSTREAM, '请求体没有换成上游 id');
    assert.equal(captured[0]?.body.thinking, undefined, '思考强度没有按模型名判断');
    assert.equal(captured[0]?.body.output_config, undefined, '思考强度没有按模型名判断');
  });

  // 「模型价格」页的手填值也按模型名命中；按上游 id 查到的仍是它自己的手填值。
  const manualHome = loadPriceTable({
    [DISPLAY]: { input: 7, output: 14, contextWindow: 777_777 },
    [UPSTREAM]: { input: 99, output: 99 },
  });
  try {
    const manual = effectiveProfile(mappingProfile('http://127.0.0.1:1', { multiplier: 0.5 }), 'g-map');
    const manualPrice = resolvePriceForModel(manual, DISPLAY);
    assert.equal(manualPrice?.source, 'custom', '手填单价没有按模型名命中');
    assert.equal(manualPrice?.price.input, 3.5, '手填单价没有乘分组倍率');
    assert.equal(manualPrice?.price.output, 7);
    assert.equal(manualPrice?.groupMultiplier, 0.5);
    const upstream = resolvePriceForModel(manual, UPSTREAM);
    assert.equal(upstream?.source, 'custom', '上游 id 应按自己的手填值计');
    assert.equal(upstream?.price.input, 49.5, '上游 id 应按自己的手填值计，不受模型名的手填值影响');

    const displayInfo = applyModelCapabilities({ id: DISPLAY } as never, 'anthropic');
    assert.equal(displayInfo.contextWindow, 777_777, '上下文长度没有按模型名取手填值');
    assert.equal(displayInfo.contextWindowSource, 'custom');
    assert.equal(Object.hasOwn(displayInfo, 'efforts'), false, 'deepseek-chat 没有思考档位，不应凭空有');
  } finally {
    rmSync(manualHome, { recursive: true, force: true });
  }
});

test('[MODEL-13] 发送请求按映射表替换 model 字段；用量记模型名；未收录模型原样发出', async (t) => {
  const tableHome = loadPriceTable();
  t.after(() => rmSync(tableHome, { recursive: true, force: true }));
  await withUpstream(async (baseUrl, captured) => {
    const profile = effectiveProfile(mappingProfile(baseUrl), 'g-map');
    const result = await request(profile, DISPLAY);
    assert.equal(captured[0]?.body.model, UPSTREAM, 'Anthropic 请求体没有换成上游 id');
    assert.ok(result.usage.inputTokens > 0, '没有解析到上游 usage');

    // 表里没有的模型原样发出。
    await request(profile, 'deepseek-reasoner');
    assert.equal(captured[1]?.body.model, 'deepseek-reasoner', '映射表外的模型被改写');

    // 与厂商无关：OpenAI 兼容协议同样替换。
    const { port } = new URL(baseUrl);
    const openai = effectiveProfile({
      ...mappingProfile(`http://127.0.0.1:${port}/v1`),
      kind: 'openai-compatible',
    } as StoredProfile, 'g-map');
    await request(openai, DISPLAY);
    assert.equal(captured[2]?.body.model, UPSTREAM, 'OpenAI 兼容请求体没有换成上游 id');
  });

  // 记账记模型名；之后改映射不影响已经记下的用量。
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-model-map-usage-'));
  try {
    const usage = new UsageStore(home);
    usage.record({
      hostId: 'h1',
      profileId: 'p-map',
      model: DISPLAY,
      inputTokens: 1_000_000,
      outputTokens: 0,
      costUsd: 0.27,
      day: '2026-11-25',
    });
    usage.flush();
    assert.equal(new UsageStore(home).list().find((row) => row.model === DISPLAY)?.costUsd, 0.27, '用量行没有记模型名');

    // 改映射后，历史用量仍是模型名、金额不改。
    const remapped = effectiveProfile(
      mappingProfile('http://127.0.0.1:1', { modelMap: { [DISPLAY]: 'another-upstream' } }),
      'g-map',
    );
    const record = {
      id: 's-map',
      title: '映射用量',
      cwd: '/tmp',
      profileId: 'p-map',
      groupId: 'g-map',
      model: DISPLAY,
      permissionMode: 'default',
      status: 'idle',
      delegation: 'less',
      todos: [],
      allowedTools: [],
      messages: [
        {
          id: 'a-map',
          role: 'assistant',
          content: [],
          createdAt: 1,
          model: DISPLAY,
          usage: { inputTokens: 1_000_000, outputTokens: 0, costUsd: 0.27 },
        },
      ],
      usage: { inputTokens: 1_000_000, outputTokens: 0, costUsd: 0.27 },
      createdAt: 1,
      updatedAt: 1,
    } as unknown as SessionRecord;
    const host = { profileFor: () => remapped } as unknown as Host;
    const breakdown = sessionUsageBreakdown(host, record);
    assert.deepEqual(
      breakdown.rows.map((row) => [row.model, row.costUsd]),
      [[DISPLAY, 0.27]],
      '用量明细没有按模型名记账',
    );
    assert.equal(resolvePriceForModel(remapped, DISPLAY)?.price.input, 0.27, '改映射后历史用量应仍按模型名计价');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
