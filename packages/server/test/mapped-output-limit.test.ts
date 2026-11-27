// 映射过的模型按上游 id 查输出上限（MODEL-17/13）：会话里的模型名（如 deepseek-v4-pro）
// 不在官方表里，但它实际跑的是上游型号（如 claude-opus-4-8），上限必须按上游型号给，
// 否则会掉到保守默认值 8192，长思考在中途被截断、界面看不到任何输出。
import assert from 'node:assert/strict';
import test from 'node:test';
import { maxOutputTokensFor } from '../src/providers/capabilities.js';

test('映射后的上游型号：表外模型名按上游 id 取官方上限', () => {
  const mapped = maxOutputTokensFor('anthropic', 'deepseek-v4-pro', undefined, undefined, 'claude-opus-4-8');
  assert.equal(mapped.maxOutputTokens, 128_000);
  assert.equal(mapped.source, 'official');
  // 没有映射的未知型号仍是保守默认值
  const unknown = maxOutputTokensFor('anthropic', 'deepseek-v4-pro');
  assert.equal(unknown.source, 'default');
  assert.ok(unknown.maxOutputTokens <= 32_768);
});

test('映射后：用户覆盖优先于上游官方值，上游上报值次之', () => {
  const overrides = { 'deepseek-v4-pro': { maxOutputTokens: 20_000 } };
  assert.deepEqual(maxOutputTokensFor('anthropic', 'deepseek-v4-pro', overrides, undefined, 'claude-opus-4-8'), {
    maxOutputTokens: 20_000,
    source: 'override',
  });
  assert.deepEqual(maxOutputTokensFor('anthropic', 'deepseek-v4-pro', undefined, 40_000, 'claude-opus-4-8'), {
    maxOutputTokens: 40_000,
    source: 'provider',
  });
});

test('模型名本身在官方表里时不受上游 id 影响', () => {
  // haiku-4-5 是 64000；即便映射到一个 128K 的上游，也按模型名自己的官方值
  assert.deepEqual(maxOutputTokensFor('anthropic', 'claude-haiku-4-5', undefined, undefined, 'claude-opus-4-8'), {
    maxOutputTokens: 64_000,
    source: 'official',
  });
});

test('能力接口对映射模型返回上游型号的官方上限', () => {
  // 与 host/usage.ts 的调用一致：applyModelCapabilities({id: 模型名}, kind, overrides, undefined, 上游 id)
  assert.deepEqual(maxOutputTokensFor('anthropic', 'deepseek-flash', undefined, undefined, 'claude-sonnet-5'), {
    maxOutputTokens: 128_000,
    source: 'official',
  });
});

test('P23 不静默：严格模式下映射过的模型查不到上限直接抛错', () => {
  process.env.TANDEM_STRICT_DEFAULTS = '1'
  try {
    assert.throws(
      () => maxOutputTokensFor('anthropic', 'my-alias', undefined, undefined, 'unknown-upstream-model'),
      /P23 不静默.*映射后的模型查不到输出上限/,
    )
    // 没映射的未知型号是规格写明的例外（MODEL-17），严格模式下也照旧给默认值
    assert.equal(maxOutputTokensFor('anthropic', 'some-new-model').source, 'default')
  } finally {
    delete process.env.TANDEM_STRICT_DEFAULTS
  }
})
