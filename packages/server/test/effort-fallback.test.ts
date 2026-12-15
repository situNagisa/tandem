// 思考参数被上游拒绝时的降级：只有真的去掉参数重试成功才通知；通知里是脱敏后的上游原话，
// 不把"参数格式不对"说成"模型不支持思考强度"。OpenAI 兼容侧的档位按原名发在 reasoning_effort。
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
import { correctionMaxTokens, UPSTREAM_LIMIT_RULES } from '../src/providers/output-limit.js';
import { summarizeUpstreamRejection } from '../src/upstream/request.js';
import type { StoredProfile } from '../src/types.js';

/** 这个文件自备模型表、手填值与预设：不依赖内置快照，也不触发预设迁移。 */
const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-effort-fallback-'));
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
            entry('gpt-5.2'),
            entry('budget-model'),
            entry('openai-model'),
            entry('openai-default'),
            entry('plain-model'),
            entry('official-levels', {
              anthropic: { levels: ['low', 'medium', 'high'], defaultEffort: 'medium' },
              openai: { levels: ['low', 'high'] },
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
          id: 'openai-minimal',
          name: 'openai-minimal',
          shape: 'openai',
          levels: ['minimal', 'low', 'medium', 'high'],
          labels: { minimal: '极低 · minimal', low: '低 · low', medium: '中 · medium', high: '高 · high' },
        },
        {
          id: 'openai-reasoning',
          name: 'openai-reasoning',
          shape: 'openai',
          levels: ['low', 'medium', 'high'],
          labels: { low: '低 · low', medium: '中 · medium', high: '高 · high' },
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
        'openai-model': { efforts: { openai: { presetId: 'openai-minimal', addedLevels: ['ultra'] } } },
        'openai-default': { efforts: { openai: { presetId: 'openai-reasoning', defaultEffort: 'low' } } },
      },
    }),
  );
  loadModelPrices(home);
});
after(() => rmSync(home, { recursive: true, force: true }));

const ANTHROPIC_OK = [
  { type: 'message_start', message: { usage: { input_tokens: 3, output_tokens: 0 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
  { type: 'message_stop' },
]
  .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  .join('');

const OPENAI_OK = [
  'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
  'data: {"id":"c1","object":"chat.completion.chunk","choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\n',
  'data: [DONE]\n\n',
].join('');

async function withServer(
  respond: (body: Record<string, any>, attempt: number) => { status: number; body: string; type?: string },
  run: (baseUrl: string, bodies: Array<Record<string, any>>) => Promise<void>,
): Promise<void> {
  const bodies: Array<Record<string, any>> = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const body = JSON.parse(raw);
      bodies.push(body);
      const out = respond(body, bodies.length);
      res.writeHead(out.status, { 'content-type': out.type ?? (out.status === 200 ? 'text/event-stream' : 'application/json') });
      res.end(out.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`, bodies);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const SECRET = 'sk-relay-secret-9999';

function profile(kind: 'anthropic' | 'openai-compatible', baseUrl: string): StoredProfile {
  return {
    id: 'p1',
    name: 'ai gateway › aws',
    kind,
    baseUrl,
    apiKey: SECRET,
    models: [],
    defaultModel: '',
    createdAt: 1,
  } as StoredProfile;
}

interface CallOptions {
  /** 会话选的档位；缺省 = 会话没选。 */
  effort?: string;
  /** 上游模型列表接口声明的档位列表。 */
  upstreamEfforts?: string[];
}

function call(p: StoredProfile, model: string, onEffortDropped: (detail: string) => void, options: CallOptions = {}) {
  return streamChat({
    profile: p,
    model,
    system: 'sys',
    messages: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: 'hi' }], createdAt: 1 }] as any,
    tools: [],
    blocks: [],
    signal: new AbortController().signal,
    idleTimeoutSec: 30,
    maxOutputTokens: 64_000,
    ...(options.effort !== undefined ? { effort: options.effort } : {}),
    ...(options.upstreamEfforts ? { upstreamEfforts: options.upstreamEfforts } : {}),
    onEffortDropped,
    onRateLimit: () => {},
    onBlockStart: () => {},
    onText: () => {},
    onToolInput: () => {},
  });
}

test('错误摘要去掉 Key 与地址，并限制长度', () => {
  const text = JSON.stringify({
    error: {
      message: `upstream at https://relay.example.com/v1/chat key ${SECRET} rejected reasoning_effort ${'x'.repeat(300)}`,
    },
  });
  const summary = summarizeUpstreamRejection({ status: 400, text }, [SECRET, 'https://relay.example.com/v1']);
  assert.ok(!summary.includes(SECRET));
  assert.ok(!summary.includes('relay.example.com'));
  assert.ok(summary.includes('reasoning_effort'));
  assert.ok(summary.length <= 200);
});

test('上游上限规则列表：每条规则认出自己那种写法，给出规则名与最大值', () => {
  assert.deepEqual(UPSTREAM_LIMIT_RULES.map((rule) => rule.name), [
    'anthropic-max-tokens',
    'openai-completion-tokens',
    'deepseek-valid-range',
  ]);
  assert.deepEqual(
    correctionMaxTokens(
      'max_tokens: 384000 > 128000, which is the maximum allowed number of output tokens for claude-opus-5-5',
    ),
    { name: 'anthropic-max-tokens', maxTokens: 128000 },
  );
  assert.deepEqual(
    correctionMaxTokens('This model supports at most 16,384 completion tokens, but you requested 64000.'),
    { name: 'openai-completion-tokens', maxTokens: 16384 },
  );
  assert.deepEqual(correctionMaxTokens('the valid range of max_tokens is [1, 8192]'), {
    name: 'deepseek-valid-range',
    maxTokens: 8192,
  });
  // 没有给出最大值的报错认不出；给出的值不是正整数的也不认。
  assert.equal(correctionMaxTokens('max_tokens must be less than the context window'), undefined);
  assert.equal(correctionMaxTokens('supports at most 0 completion tokens'), undefined);
});

test('Anthropic 协议：thinking 被上游拒绝后去掉重试成功，通知为上游原话（已脱敏）', async () => {
  const rejection = JSON.stringify({
    error: { message: `thinking is not supported by this relay (key ${SECRET} at http://127.0.0.1:9)` },
  });
  const details: string[] = [];
  await withServer(
    (_body, attempt) => (attempt === 1 ? { status: 400, body: rejection } : { status: 200, body: ANTHROPIC_OK }),
    async (baseUrl, bodies) => {
      await call(profile('anthropic', baseUrl), 'budget-model', (detail) => details.push(detail), { effort: 'medium' });
      assert.equal(bodies.length, 2);
      assert.equal(bodies[0]!.thinking.type, 'enabled');
      assert.equal(bodies[1]!.thinking, undefined);
      assert.equal(bodies[1]!.output_config, undefined);
    },
  );
  assert.equal(details.length, 1);
  assert.ok(details[0]!.includes('thinking is not supported by this relay'));
  assert.ok(!details[0]!.includes(SECRET));
  assert.ok(!details[0]!.includes('127.0.0.1'));
});

test('OpenAI 兼容：中转包装后的 reasoning_effort 拒绝，去掉后重试成功并通知原话', async () => {
  const wrapped = JSON.stringify({
    error: {
      message: `上游错误: {"error":{"message":"Unsupported parameter: 'reasoning_effort' for this model"}}`,
    },
  });
  const details: string[] = [];
  await withServer(
    (_body, attempt) => (attempt === 1 ? { status: 400, body: wrapped } : { status: 200, body: OPENAI_OK }),
    async (baseUrl, bodies) => {
      const result = await call(profile('openai-compatible', `${baseUrl}/v1`), 'openai-model', (detail) =>
        details.push(detail),
      { effort: 'medium' });
      assert.equal(bodies[0]!.reasoning_effort, 'medium');
      assert.equal(bodies[1]!.reasoning_effort, undefined);
      assert.equal(result.stopReason, 'stop');
    },
  );
  assert.equal(details.length, 1);
  assert.ok(details[0]!.includes("Unsupported parameter: 'reasoning_effort'"));
});

test('OpenAI 兼容：与思考无关的 400 不降级，按上限重试一次后报错', async () => {
  const unrelated = JSON.stringify({ error: { message: 'This model supports at most 4096 completion tokens, but you requested 64000.' } });
  const details: string[] = [];
  await withServer(
    () => ({ status: 400, body: unrelated }),
    async (baseUrl, bodies) => {
      await assert.rejects(
        call(profile('openai-compatible', `${baseUrl}/v1`), 'plain-model', (d) => details.push(d), { effort: 'medium' }),
        /supports at most 4096/,
      );
      // 按上游明确给出的最大值重试一次；仍 400 就报错，不计为思考参数降级。
      assert.equal(bodies.length, 2);
      assert.equal(bodies[1]!.max_tokens, 4096);
    },
  );
  assert.deepEqual(details, []);
});

test('OpenAI 兼容：档位按原名发在 reasoning_effort，不降档；不在列表里不发', async () => {
  const reasoningEffort = async (model: string, options: CallOptions): Promise<string | undefined> => {
    let sent: string | undefined;
    await withServer(
      () => ({ status: 200, body: OPENAI_OK }),
      async (baseUrl, bodies) => {
        await call(profile('openai-compatible', `${baseUrl}/v1`), model, () => {}, options);
        sent = bodies[0]!.reasoning_effort;
      },
    );
    return sent;
  };
  // 预设：官方名字与新增档位都原样发，max / xhigh 不降成 high。
  assert.equal(await reasoningEffort('openai-model', { effort: 'minimal' }), 'minimal');
  assert.equal(await reasoningEffort('openai-model', { effort: 'ultra' }), 'ultra');
  assert.equal(await reasoningEffort('openai-model', { effort: 'max' }), undefined);
  assert.equal(await reasoningEffort('openai-model', { effort: 'off' }), undefined);
  // 官方模型表。
  assert.equal(await reasoningEffort('official-levels', { effort: 'high' }), 'high');
  assert.equal(await reasoningEffort('official-levels', { effort: 'xhigh' }), undefined);
  // 上游声明。
  assert.equal(await reasoningEffort('plain-model', { effort: 'xhigh', upstreamEfforts: ['low', 'xhigh'] }), 'xhigh');
  assert.equal(await reasoningEffort('plain-model', { effort: 'medium', upstreamEfforts: ['low', 'xhigh'] }), undefined);
  assert.equal(await reasoningEffort('plain-model', { effort: 'high' }), undefined);
  // 会话没选：有手填默认档按它发送，没有就不发。
  assert.equal(await reasoningEffort('openai-default', {}), 'low');
  assert.equal(await reasoningEffort('openai-model', {}), undefined);
  // 型号名不决定档位。
  assert.equal(await reasoningEffort('gpt-5.2', { effort: 'minimal' }), undefined);
});
