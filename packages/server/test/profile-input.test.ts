import assert from 'node:assert/strict';
import test from 'node:test';
import { parseProfileInput } from '../src/routes/profiles.js';

test('分组入参保留模型映射表与备用分组（保存后不被剥掉）', () => {
  const input = parseProfileInput({
    name: 'ai gateway',
    kind: 'anthropic',
    models: ['deepseek-chat'],
    defaultModel: 'deepseek-chat',
    groups: [
      {
        name: 'aws',
        models: ['deepseek-chat'],
        defaultModel: 'deepseek-chat',
        modelMap: { 'deepseek-chat': 'claude-sonnet-5-5' },
        fallbackGroupIds: ['g2', ' g3 ', 7, 'g2'],
      },
    ],
  });
  const group = input.groups?.[0];
  assert.deepEqual(group?.modelMap, { 'deepseek-chat': 'claude-sonnet-5-5' });
  assert.deepEqual(group?.fallbackGroupIds, ['g2', 'g3']);
});

test('备用分组传空数组表示清空（不落回旧值）', () => {
  const input = parseProfileInput({ name: 'x', kind: 'anthropic', models: ['m'], defaultModel: 'm', groups: [{ name: 'g', models: [], fallbackGroupIds: [] }] });
  assert.deepEqual(input.groups?.[0]?.fallbackGroupIds, []);
});

test('不传备用分组时不写入该字段（保持原值）', () => {
  const input = parseProfileInput({ name: 'x', kind: 'anthropic', models: ['m'], defaultModel: 'm', groups: [{ name: 'g', models: [] }] });
  assert.equal('fallbackGroupIds' in (input.groups?.[0] ?? {}), false);
});

test('分组入参不带单价与模型能力覆盖（MODEL-42）', () => {
  const input = parseProfileInput({
    name: 'x',
    kind: 'anthropic',
    models: ['m'],
    defaultModel: 'm',
    groups: [{ name: 'g', models: ['m'], defaultModel: 'm', price: { m: { input: 1, output: 2 } }, modelCapabilities: { m: { maxOutputTokens: 1 } } }],
  });
  const group = input.groups?.[0] as Record<string, unknown> | undefined;
  assert.equal('price' in (group ?? {}), false);
  assert.equal('modelCapabilities' in (group ?? {}), false);
  assert.equal('modelCapabilities' in (input as unknown as Record<string, unknown>), false);
});
