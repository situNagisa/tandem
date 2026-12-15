// 能力下发：思考档位按 价格页选的预设 / 新增档位 → 官方模型表 → 上游声明 取，不按型号名猜；
// 上下文长度与单次输出上限只由 model/ 的入口解析，来源随值下发。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import type { ProviderKind } from '@tandem/protocol';
import { MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import { loadModelPrices } from '../src/model/index.js';
import { applyModelCapabilities, reasoningReplayFor } from '../src/providers/capabilities.js';

/** 这个文件自备模型表、手填值与预设：不依赖内置快照，也不触发预设迁移。 */
const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-capabilities-'));
before(() => {
  const entry = (model: string, extra: Record<string, unknown> = {}) => ({
    model,
    input: 1,
    output: 2,
    ...extra,
  });
  const promptTiers = [
    { kind: 'prompt', id: 'prompt:0', from: 0, to: 512_000, rates: { input: 1, output: 2 } },
    { kind: 'prompt', id: 'prompt:512000', from: 512_000, rates: { input: 3, output: 6 } },
  ];
  const timeTiers = [
    {
      kind: 'time',
      id: 'time:peak',
      label: '高峰',
      timezone: 'UTC',
      windows: [{ start: '01:00', end: '04:00' }],
      weekdays: [1, 2, 3, 4, 5],
      rates: { input: 1, output: 2 },
    },
    { kind: 'time', id: 'time:offpeak', label: '低谷', timezone: 'UTC', otherwise: true, rates: { input: 0.5, output: 1 } },
  ];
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
            entry('gpt-5.2'),
            entry('grok-4'),
            entry('gemini-2.5-pro'),
            entry('plain-model'),
            entry('budget-model'),
            entry('budget-default'),
            entry('adaptive-model'),
            entry('stale-default'),
            entry('official-levels', {
              efforts: {
                anthropic: { levels: ['low', 'medium', 'high'], defaultEffort: 'medium' },
                openai: { levels: ['low', 'high'] },
              },
            }),
            entry('preset-over-official', {
              efforts: { anthropic: { levels: ['low', 'xhigh'], defaultEffort: 'xhigh' } },
            }),
            entry('custom-values'),
            entry('official-values', { contextWindow: 400_000, maxOutputTokens: 64_000 }),
            { model: 'prompt-tiers', tiers: promptTiers, contextWindow: 1_000_000 },
            { model: 'time-tiers', tiers: timeTiers, contextWindow: 400_000 },
            entry('no-tiers', { contextWindow: 1_000_000 }),
            entry('small', { contextWindow: 200_000 }),
          ],
        },
      ],
    }),
  );
  // 固定的 LiteLLM 副本：避免内置快照给「未收录」的型号兜底；litellm-only 只在这里有。
  writeFileSync(
    path.join(home, 'model-prices-litellm.json'),
    JSON.stringify({
      url: 'https://example.test/litellm.json',
      fetchedAt: '2026-12-14T00:00:00.000Z',
      entries: [
        { key: 'anthropic/e2e-litellm-placeholder', provider: 'anthropic', input: 1, output: 2 },
        { key: 'openai/litellm-only', provider: 'openai', input: 1, output: 2, contextWindow: 128_000, maxOutputTokens: 4096 },
      ],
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
        'stale-default': { efforts: { anthropic: { presetId: 'anthropic', defaultEffort: 'xhigh' } } },
        'preset-over-official': { efforts: { anthropic: { presetId: 'anthropic' } } },
        'custom-values': { contextWindow: 500_000, maxOutputTokens: 12_345 },
      },
    }),
  );
  loadModelPrices(home);
});
after(() => rmSync(home, { recursive: true, force: true }));

test('选了预设：档位与显示名来自预设，默认档 手填 ?? 官方 ?? 上游声明', () => {
  const budget = applyModelCapabilities({ id: 'budget-model' }, 'anthropic');
  assert.deepEqual(budget.efforts, ['off', 'low', 'medium', 'high', 'max']);
  assert.equal(budget.effortLabels?.medium, '中 · 8K');
  assert.equal(budget.defaultEffort, undefined, '没有手填、官方与上游的默认档就不返回');

  const adaptive = applyModelCapabilities({ id: 'adaptive-model' }, 'anthropic');
  assert.deepEqual(adaptive.efforts, ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], '预设档位之后是新增档位');
  assert.equal(adaptive.effortLabels?.xhigh, '超高 · xhigh');
  assert.equal(adaptive.effortLabels?.ultra, undefined, '新增档位没有显示名');

  assert.equal(applyModelCapabilities({ id: 'budget-default' }, 'anthropic').defaultEffort, 'high');
  assert.equal(
    applyModelCapabilities({ id: 'budget-model' }, 'anthropic', { defaultEffort: 'low' }).defaultEffort,
    'low',
    '上游声明的默认档兜底',
  );

  // 官方档位不并入预设；官方默认档不在预设档位里就不取。
  const over = applyModelCapabilities({ id: 'preset-over-official' }, 'anthropic');
  assert.deepEqual(over.efforts, ['off', 'low', 'medium', 'high', 'max']);
  assert.equal(over.defaultEffort, undefined);

  // 手填默认档不在档位列表里（改 / 删预设之后）不生效。
  assert.equal(applyModelCapabilities({ id: 'stale-default' }, 'anthropic').defaultEffort, undefined);
});

test('没选预设：档位与默认档来自官方模型表，不带显示名', () => {
  const info = applyModelCapabilities({ id: 'official-levels' }, 'anthropic');
  assert.deepEqual(info.efforts, ['low', 'medium', 'high']);
  assert.equal(info.defaultEffort, 'medium');
  assert.equal(info.effortLabels, undefined);

  const withUpstreamLabels = applyModelCapabilities({ id: 'official-levels' }, 'anthropic', {
    effortLabels: { high: '上游的高' },
  });
  assert.equal(withUpstreamLabels.effortLabels, undefined, '上游的显示名不用于官方档位');

  const openai = applyModelCapabilities({ id: 'official-levels' }, 'openai-compatible');
  assert.deepEqual(openai.efforts, ['low', 'high']);
  assert.equal(openai.defaultEffort, undefined);
});

test('手填与官方都没有档位：以上游声明为准；三处都没有就不返回', () => {
  const declared = applyModelCapabilities({ id: 'plain-model' }, 'openai-compatible', {
    efforts: ['low', 'high'],
    effortLabels: { low: '低 · low' },
    defaultEffort: 'low',
    effortNote: '由中转决定是否生效',
  });
  assert.deepEqual(declared.efforts, ['low', 'high']);
  assert.deepEqual(declared.effortLabels, { low: '低 · low' });
  assert.equal(declared.defaultEffort, 'low');
  assert.equal(declared.effortNote, '由中转决定是否生效');

  const unsupported = applyModelCapabilities({ id: 'plain-model' }, 'openai-compatible', { efforts: [] });
  assert.deepEqual(unsupported.efforts, [], '上游明确不支持');

  const none = applyModelCapabilities({ id: 'plain-model' }, 'openai-compatible');
  for (const key of ['efforts', 'effortLabels', 'defaultEffort', 'effortNote']) {
    assert.equal(Object.hasOwn(none, key), false, key);
  }

  // 传入的 info 上残留的旧值不保留。
  const stale = applyModelCapabilities(
    { id: 'plain-model', efforts: ['low'], defaultEffort: 'low', effortNote: '旧说明' },
    'openai-compatible',
  );
  for (const key of ['efforts', 'effortLabels', 'defaultEffort', 'effortNote']) {
    assert.equal(Object.hasOwn(stale, key), false, key);
  }

  // 演示模型没有思考档位协议。
  assert.equal(Object.hasOwn(applyModelCapabilities({ id: 'plain-model' }, 'demo'), 'efforts'), false);
});

test('不按型号名猜档位：没有档位来源的型号都不返回 efforts', () => {
  const cases: Array<[string, ProviderKind]> = [
    ['claude-sonnet-4-5', 'anthropic'],
    ['claude-opus-5-5', 'anthropic'],
    ['claude-opus-5-5', 'openai-compatible'],
    ['gpt-5.2', 'openai'],
    ['o3', 'openai'],
    ['grok-4', 'openai-compatible'],
    ['gemini-2.5-pro', 'gemini'],
    ['deepseek-reasoner', 'openai-compatible'],
    ['my-gateway-model', 'tandem-gateway'],
  ];
  for (const [model, kind] of cases) {
    const info = applyModelCapabilities({ id: model }, kind);
    assert.equal(Object.hasOwn(info, 'efforts'), false, `${kind} · ${model}`);
    assert.equal(Object.hasOwn(info, 'defaultEffort'), false, `${kind} · ${model}`);
  }
});

test('上下文长度与输出上限按 手填 → 官方 → LiteLLM → 演示表 取，来源随值下发', () => {
  const custom = applyModelCapabilities({ id: 'custom-values' }, 'anthropic');
  assert.equal(custom.contextWindow, 500_000);
  assert.equal(custom.contextWindowSource, 'custom');
  assert.equal(custom.maxOutputTokens, 12_345);
  assert.equal(custom.maxOutputTokensSource, 'custom');

  const official = applyModelCapabilities({ id: 'official-values' }, 'anthropic');
  assert.equal(official.contextWindow, 400_000);
  assert.equal(official.contextWindowSource, 'official');
  assert.equal(official.maxOutputTokens, 64_000);
  assert.equal(official.maxOutputTokensSource, 'official');

  const litellm = applyModelCapabilities({ id: 'litellm-only' }, 'openai-compatible');
  assert.equal(litellm.contextWindow, 128_000);
  assert.equal(litellm.contextWindowSource, 'litellm');
  assert.equal(litellm.maxOutputTokens, 4096);
  assert.equal(litellm.maxOutputTokensSource, 'litellm');

  const demo = applyModelCapabilities({ id: 'demo-model' }, 'openai-compatible');
  assert.equal(demo.contextWindow, 32_000);
  assert.equal(demo.contextWindowSource, 'demo');
  assert.equal(demo.maxOutputTokens, 8192);
  assert.equal(demo.maxOutputTokensSource, 'demo');

  // 四处都没有：不返回，没有全局默认值。
  const unknown = applyModelCapabilities({ id: 'mystery-model' }, 'openai-compatible');
  assert.equal(Object.hasOwn(unknown, 'contextWindow'), false);
  assert.equal(Object.hasOwn(unknown, 'contextWindowSource'), false);
  assert.equal(Object.hasOwn(unknown, 'maxOutputTokens'), false);
  assert.equal(Object.hasOwn(unknown, 'maxOutputTokensSource'), false);

  // 上游列表里的上下文字段不是来源。
  const listed = applyModelCapabilities(
    { id: 'mystery-model', contextWindow: 123_456, maxOutputTokens: 999 },
    'openai-compatible',
  );
  assert.equal(Object.hasOwn(listed, 'contextWindow'), false);
  assert.equal(Object.hasOwn(listed, 'maxOutputTokens'), false);
});

test('上下文长度超过 200K 才带 longContext：提示长度档给阈值，时间段档给标记', () => {
  assert.deepEqual(applyModelCapabilities({ id: 'prompt-tiers' }, 'anthropic').longContext, {
    threshold: 512_000,
  });
  assert.deepEqual(applyModelCapabilities({ id: 'time-tiers' }, 'anthropic').longContext, { timeTiers: true });
  assert.deepEqual(applyModelCapabilities({ id: 'no-tiers' }, 'anthropic').longContext, {});
  assert.equal(applyModelCapabilities({ id: 'small' }, 'anthropic').longContext, undefined, '不超过 200K 没有这个选择');
  assert.equal(applyModelCapabilities({ id: 'mystery-model' }, 'anthropic').longContext, undefined);
});

test('历史回复的思考凭证按上游家族决定字段名', () => {
  assert.equal(reasoningReplayFor('gemini', 'gemini-3-pro'), 'thought_signature');
  assert.equal(reasoningReplayFor('openai-compatible', 'deepseek-reasoner'), 'reasoning_content');
  assert.equal(reasoningReplayFor('openai', '我的深度思考', 'DeepSeek-V3'), 'reasoning_content', '按上游 id 判定，不区分大小写');
  assert.equal(reasoningReplayFor('openai', 'gpt-5.2'), undefined);
  assert.equal(reasoningReplayFor('anthropic', 'deepseek-chat'), undefined);
  assert.equal(reasoningReplayFor('tandem-gateway', 'deepseek-chat'), undefined);
});
