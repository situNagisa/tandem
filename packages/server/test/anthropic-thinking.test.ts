// Anthropic 思考参数：发在哪个字段由预设的形状决定（预算 / 自适应 / 无形状），不看型号名；
// 上游 400 提示改用 adaptive 时按提示重试，不能当成"模型不支持思考强度"静默降级。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import { loadModelPrices } from '../src/model/index.js';
import { streamChat } from '../src/providers/index.js';
import type { StoredProfile } from '../src/types.js';

/** 这个文件自备模型表、手填值与预设：不依赖内置快照，也不触发预设迁移。 */
const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-anthropic-thinking-'));
before(() => {
  const entry = (model: string, efforts?: Record<string, unknown>) => ({
    model,
    input: 1,
    output: 2,
    ...(efforts ? { efforts } : {}),
  });
  writeFileSync(
    path.join(home, 'model-prices.json'),
    JSON.stringify({
      version: MODEL_PRICE_TABLE_VERSION,
      vendors: [
        {
          id: 'test-vendor',
          label: '测试厂商',
          source: 'https://example.test/pricing',
          updatedAt: '2026-12-15',
          rules: [],
          models: [
            entry('claude-sonnet-4-5'),
            entry('claude-opus-5-5'),
            entry('budget-model'),
            entry('budget-default'),
            entry('adaptive-model'),
            entry('adaptive-off'),
            entry('custom-budget'),
            entry('added-only'),
            entry('plain-model'),
            entry('official-levels', {
              anthropic: { levels: ['low', 'medium', 'high'], defaultEffort: 'medium' },
            }),
          ],
        },
      ],
    }),
  );
  // 固定的 LiteLLM 副本（只含占位条目）：避免内置快照给「未收录」的型号兜底。
  writeFileSync(
    path.join(home, 'model-prices-litellm.json'),
    JSON.stringify({
      url: 'https://example.test/litellm.json',
      fetchedAt: '2026-12-14T00:00:00.000Z',
      entries: [{ key: 'anthropic/e2e-litellm-placeholder', provider: 'anthropic', input: 1, output: 2 }],
    }),
  );
  writeFileSync(
    path.join(home, 'model-effort-presets.json'),
    JSON.stringify({
      version: 1,
      revision: 1,
      presets: [
        {
          id: 'anthropic',
          name: 'anthropic',
          shape: 'anthropic-budget',
          levels: ['off', 'low', 'medium', 'high', 'max'],
          labels: { off: '关', low: '低 · 2K', medium: '中 · 8K', high: '高 · 16K', max: '最高 · 32K' },
          budgets: { low: 2048, medium: 8192, high: 16384, max: 32000 },
        },
        {
          id: 'anthropic-adaptive',
          name: 'anthropic-adaptive',
          shape: 'anthropic-adaptive',
          levels: ['low', 'medium', 'high', 'xhigh', 'max'],
          labels: { low: '低 · low', medium: '中 · medium', high: '高 · high', xhigh: '超高 · xhigh', max: '最高 · max' },
        },
        {
          id: 'test-budget',
          name: '测试预算',
          shape: 'anthropic-budget',
          levels: ['low', 'turbo'],
          labels: { low: '低', turbo: '涡轮' },
          budgets: { low: 4096, turbo: 12000 },
        },
      ],
    }),
  );
  writeFileSync(
    path.join(home, 'model-prices-custom.json'),
    JSON.stringify({
      version: 1,
      revision: 1,
      presetMigrated: true,
      models: {
        'budget-model': { efforts: { anthropic: { presetId: 'anthropic' } } },
        'budget-default': { efforts: { anthropic: { presetId: 'anthropic', defaultEffort: 'high' } } },
        'adaptive-model': { efforts: { anthropic: { presetId: 'anthropic-adaptive', addedLevels: ['ultra'] } } },
        'adaptive-off': { efforts: { anthropic: { presetId: 'anthropic-adaptive', addedLevels: ['off'] } } },
        'custom-budget': { efforts: { anthropic: { presetId: 'test-budget', addedLevels: ['none'] } } },
        'added-only': { efforts: { anthropic: { addedLevels: ['none'] } } },
      },
    }),
  );
  loadModelPrices(home);
});
after(() => rmSync(home, { recursive: true, force: true }));

interface Captured {
  body: Record<string, any>;
}

function sse(events: Array<Record<string, unknown>>): string {
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

const OK_STREAM = sse([
  { type: 'message_start', message: { usage: { input_tokens: 3, output_tokens: 0 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
  { type: 'message_stop' },
]);

const REJECTED_ENABLED =
  '{"type":"error","error":{"type":"invalid_request_error","message":"\\"thinking.type.enabled\\" is not supported for this model. Use \\"thinking.type.adaptive\\" and \\"output_config.effort\\" to control thinking behavior."}}';

interface Response {
  status: number;
  body: string;
}

async function withServer(
  respond: (attempt: number) => Response,
  run: (baseUrl: string, captured: Captured[]) => Promise<void>,
): Promise<void> {
  const captured: Captured[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      captured.push({ body: JSON.parse(raw) });
      const out = respond(captured.length);
      res.writeHead(out.status, { 'content-type': out.status === 200 ? 'text/event-stream' : 'application/json' });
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

function profileAt(baseUrl: string): StoredProfile {
  return {
    id: 'p1',
    name: 'Anthropic',
    kind: 'anthropic',
    baseUrl,
    apiKey: 'sk-test',
    models: [],
    defaultModel: '',
    createdAt: 1,
  } as StoredProfile;
}

interface SendOptions {
  /** 会话选的档位；缺省 = 会话没选。 */
  effort?: string;
  maxOutputTokens?: number;
  /** 上游模型列表接口声明的档位列表。 */
  upstreamEfforts?: string[];
}

function request(baseUrl: string, model: string, onEffortDropped: () => void, options: SendOptions = {}) {
  return streamChat({
    profile: profileAt(baseUrl),
    model,
    system: 'sys',
    messages: [
      { id: 'm1', role: 'user', content: [{ type: 'text', text: 'hi' }], createdAt: 1 },
    ] as any,
    tools: [],
    blocks: [],
    signal: new AbortController().signal,
    idleTimeoutSec: 30,
    // 单次输出上限由调用方给出（MODEL-17）；这里默认 64000，个别用例显式传。
    maxOutputTokens: options.maxOutputTokens ?? 64_000,
    ...(options.effort !== undefined ? { effort: options.effort } : {}),
    ...(options.upstreamEfforts ? { upstreamEfforts: options.upstreamEfforts } : {}),
    onEffortDropped,
    onRateLimit: () => {},
    onBlockStart: () => {},
    onText: () => {},
    onToolInput: () => {},
  });
}

/** 发一次请求，返回上游收到的每个 body 与思考参数被去掉重试的次数。 */
async function send(
  model: string,
  options: SendOptions = {},
  respond: (attempt: number) => Response = () => ({ status: 200, body: OK_STREAM }),
) {
  let dropped = 0;
  let bodies: Array<Record<string, any>> = [];
  await withServer(respond, async (baseUrl, captured) => {
    await request(baseUrl, model, () => dropped++, options);
    bodies = captured.map((entry) => entry.body);
  });
  return { bodies, dropped };
}

test('预算形状：按预设里这一档的预算发 thinking.enabled，不发 output_config', async () => {
  const budgets: Record<string, number> = { low: 2048, medium: 8192, high: 16384, max: 32000 };
  for (const [effort, budget] of Object.entries(budgets)) {
    const { bodies } = await send('budget-model', { effort });
    assert.equal(bodies.length, 1);
    assert.deepEqual(bodies[0]!.thinking, { type: 'enabled', budget_tokens: budget }, effort);
    assert.equal(bodies[0]!.output_config, undefined, effort);
  }
  const off = await send('budget-model', { effort: 'off' });
  assert.equal(off.bodies[0]!.thinking, undefined);
  assert.equal(off.bodies[0]!.output_config, undefined);
});

test('预算夹在 1024 与 max_tokens − 1 之间；新增档位没有预算时用 1024', async () => {
  const clamped = await send('budget-model', { effort: 'max', maxOutputTokens: 20_000 });
  assert.equal(clamped.bodies[0]!.thinking.budget_tokens, 19_999);

  const custom = await send('custom-budget', { effort: 'turbo' });
  assert.equal(custom.bodies[0]!.thinking.budget_tokens, 12_000, '预设里这一档的预算');
  const added = await send('custom-budget', { effort: 'none' });
  assert.deepEqual(added.bodies[0]!.thinking, { type: 'enabled', budget_tokens: 1024 });
});

test('自适应形状：thinking.adaptive + summarized + output_config.effort，档位按原名发送', async () => {
  for (const effort of ['medium', 'xhigh', 'max', 'ultra']) {
    const { bodies } = await send('adaptive-model', { effort });
    assert.equal(bodies.length, 1);
    assert.deepEqual(bodies[0]!.thinking, { type: 'adaptive', display: 'summarized' }, effort);
    assert.deepEqual(bodies[0]!.output_config, { effort }, effort);
    assert.equal(bodies[0]!.thinking.budget_tokens, undefined);
  }
});

test('自适应形状的 off：发 thinking.disabled；列表里没有 off 时什么都不发', async () => {
  const off = await send('adaptive-off', { effort: 'off' });
  assert.deepEqual(off.bodies[0]!.thinking, { type: 'disabled' });
  assert.equal(off.bodies[0]!.output_config, undefined);

  const missing = await send('adaptive-model', { effort: 'off' });
  assert.equal(missing.bodies[0]!.thinking, undefined);
  assert.equal(missing.bodies[0]!.output_config, undefined);
});

test('无形状（官方模型表 / 新增档位）：档位按原名发在 output_config.effort，不发 thinking', async () => {
  const official = await send('official-levels', { effort: 'high' });
  assert.deepEqual(official.bodies[0]!.output_config, { effort: 'high' });
  assert.equal(official.bodies[0]!.thinking, undefined);

  const added = await send('added-only', { effort: 'none' });
  assert.deepEqual(added.bodies[0]!.output_config, { effort: 'none' });
  assert.equal(added.bodies[0]!.thinking, undefined);

  // 不在档位列表里的不发；官方默认档不由产品发出去（MODEL-31）。
  for (const options of [{ effort: 'max' }, { effort: 'off' }, {}]) {
    const { bodies } = await send('official-levels', options);
    assert.equal(bodies[0]!.output_config, undefined, JSON.stringify(options));
    assert.equal(bodies[0]!.thinking, undefined, JSON.stringify(options));
  }
});

test('会话没选档位：有手填默认档就按它发送，没有就不发思考参数', async () => {
  const manual = await send('budget-default');
  assert.deepEqual(manual.bodies[0]!.thinking, { type: 'enabled', budget_tokens: 16384 });

  const none = await send('budget-model');
  assert.equal(none.bodies[0]!.thinking, undefined);
  assert.equal(none.bodies[0]!.output_config, undefined);
});

test('手填与官方都没有档位：上游声明的列表里有会话选的档位才按协议发送', async () => {
  const declared = await send('plain-model', { effort: 'high', upstreamEfforts: ['low', 'high'] });
  assert.deepEqual(declared.bodies[0]!.output_config, { effort: 'high' });
  assert.equal(declared.bodies[0]!.thinking, undefined);

  for (const options of [
    { effort: 'medium', upstreamEfforts: ['low', 'high'] },
    { effort: 'high' },
    { upstreamEfforts: ['low', 'high'] },
  ]) {
    const { bodies } = await send('plain-model', options);
    assert.equal(bodies[0]!.output_config, undefined, JSON.stringify(options));
    assert.equal(bodies[0]!.thinking, undefined, JSON.stringify(options));
  }
});

test('不按型号名猜形状：没有预设的 Claude 型号不发思考参数', async () => {
  for (const [model, effort] of [
    ['claude-sonnet-4-5', 'medium'],
    ['claude-opus-5-5', 'xhigh'],
    ['claude-opus-5-5', 'off'],
  ] as const) {
    const { bodies } = await send(model, { effort });
    assert.equal(bodies[0]!.thinking, undefined, `${model} · ${effort}`);
    assert.equal(bodies[0]!.output_config, undefined, `${model} · ${effort}`);
  }
});

test('上游提示 thinking.type.enabled 不支持：改用 adaptive 重试成功，不计为降级', async () => {
  for (const options of [{ effort: 'medium' }, {}]) {
    let dropped = 0;
    const expected = options.effort ?? 'high';
    await withServer(
      (attempt) => (attempt === 1 ? { status: 400, body: REJECTED_ENABLED } : { status: 200, body: OK_STREAM }),
      async (baseUrl, captured) => {
        await request(baseUrl, 'budget-default', () => dropped++, options);
        assert.equal(captured.length, 2);
        assert.deepEqual(captured[1]!.body.thinking, { type: 'adaptive', display: 'summarized' });
        assert.deepEqual(captured[1]!.body.output_config, { effort: expected });
      },
    );
    assert.equal(dropped, 0);
  }
});

test('与思考无关的 400（如 max_tokens 超限）不被当成思考不支持而降级，按上限重试一次后报错', async () => {
  const maxTokensError =
    '{"type":"error","error":{"type":"invalid_request_error","message":"max_tokens: 99999 > 64000, which is the maximum allowed number of output tokens for claude-opus-5-5"}}';
  let dropped = 0;
  await withServer(
    () => ({ status: 400, body: maxTokensError }),
    async (baseUrl, captured) => {
      await assert.rejects(
        request(baseUrl, 'claude-opus-5-5', () => dropped++, { effort: 'medium', maxOutputTokens: 99_999 }),
        /max_tokens: 99999/,
      );
      // 解析出允许值 64000，重试一次；仍然 400 就报错，不再继续。
      assert.equal(captured.length, 2);
      assert.equal(captured[1]!.body.max_tokens, 64000);
    },
  );
  assert.equal(dropped, 0);
});

test('预算形状：400 纠正到更小的上限后重夹 budget_tokens，避免二次 400', async () => {
  const reject =
    '{"type":"error","error":{"type":"invalid_request_error","message":"max_tokens: 128000 > 8000, which is the maximum allowed number of output tokens for claude-sonnet-4-5"}}';
  let result: Awaited<ReturnType<typeof request>> | undefined;
  await withServer(
    (attempt) => (attempt === 1 ? { status: 400, body: reject } : { status: 200, body: OK_STREAM }),
    async (baseUrl, captured) => {
      result = await request(baseUrl, 'budget-model', () => {}, { effort: 'medium', maxOutputTokens: 128_000 });
      assert.equal(captured[0]!.body.max_tokens, 128_000);
      assert.equal(captured[0]!.body.thinking.budget_tokens, 8192);
      assert.equal(captured.length, 2);
      assert.equal(captured[1]!.body.max_tokens, 8000);
      // budget 必须仍小于重试后的 max_tokens（上限-1），且不小于 1024。
      assert.equal(captured[1]!.body.thinking.budget_tokens, 7999);
    },
  );
  // 纠正只用于本轮提示，不落盘。
  assert.equal(result?.maxTokens, 8000);
  assert.equal(result?.limitCorrected, 8000);
});
