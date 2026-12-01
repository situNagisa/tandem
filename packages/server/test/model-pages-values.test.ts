// 型号页取值的边界：官方写明“不适用”的单元格、Free 单价、标签全缺失时规则失败。
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelPriceRule } from '@tandem/protocol';
import { isNotApplicable, priceOf } from '../src/model/parse/cells.js';
import { parsePagesRule } from '../src/model/parse/pages.js';

function pagesRule(fields: Record<string, string>): Extract<ModelPriceRule, { type: 'pages' }> {
  return {
    type: 'pages',
    url: 'https://example.test/llms.txt',
    link: '([a-z0-9.-]+)\\.md',
    model: 'link',
    fields,
  } as Extract<ModelPriceRule, { type: 'pages' }>;
}

test('“不适用”的单元格不算取不出：空、-、—、–、−、\\、N/A、n/a', () => {
  for (const cell of ['', ' ', '-', '—', '–', '−', '\\', 'N/A', 'n/a']) {
    assert.equal(isNotApplicable(cell), true, `${JSON.stringify(cell)} 应算不适用`);
  }
  for (const cell of ['$1', '0', 'Free', '128K']) {
    assert.equal(isNotApplicable(cell), false, `${JSON.stringify(cell)} 不应算不适用`);
  }
});

test('Free / 免费 是单价 0', () => {
  assert.equal(priceOf('Free'), 0);
  assert.equal(priceOf('免费'), 0);
  assert.equal(priceOf('Free '), 0);
});

test('不适用与 Free：字段没有或为 0，不进 skipped', () => {
  const result = parsePagesRule(pagesRule({ input: 'Input', output: 'Output', maxOutputTokens: 'Max output' }), [
    {
      url: 'https://example.test/m-a.md',
      model: 'm-a',
      text: '# m-a\n\n| Input | Free | Output | Free | Max output | - |\n',
    },
  ]);
  assert.deepEqual(result.rows, [{ model: 'm-a', input: 0, output: 0 }]);
  assert.deepEqual(result.skipped, []);
});

test('某一页没有某个标签：这个字段没有，只记一条不显示的缺标签行（标签在其它页出现过）', () => {
  const result = parsePagesRule(pagesRule({ input: 'Input', output: 'Output', maxOutputTokens: 'Max output' }), [
    {
      url: 'https://example.test/m-a.md',
      model: 'm-a',
      text: '# m-a\n\n| Input | 1 | Output | 2 | Max output | 8K |\n',
    },
    {
      url: 'https://example.test/m-b.md',
      model: 'm-b',
      text: '# m-b\n\n| Input | 3 | Output | 4 |\n',
    },
  ]);
  assert.deepEqual(result.rows, [
    { model: 'm-a', input: 1, output: 2, maxOutputTokens: 8_000 },
    { model: 'm-b', input: 3, output: 4 },
  ]);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0]!.kind, 'missing-label');
  assert.match(result.skipped[0]!.reason, /Max output/);
  assert.deepEqual(
    result.skipped.filter((row) => row.kind !== 'missing-label'),
    [],
    '缺标签行不应出现在预览里',
  );
});

test('同一个 pages 规则里某个标签在所有型号页上都没找到：规则失败并写出标签', () => {
  assert.throws(
    () =>
      parsePagesRule(pagesRule({ contextWindow: 'Context window' }), [
        { url: 'https://example.test/m-a.md', model: 'm-a', text: '# m-a\n\n| Input | 1 |\n' },
      ]),
    /Context window/,
  );
});

test('一个型号页上一个单价都没有：只记一条“没有单价”', () => {
  const result = parsePagesRule(pagesRule({ input: 'Input', output: 'Output' }), [
    { url: 'https://example.test/m-a.md', model: 'm-a', text: '# m-a\n\n| Input | 1 | Output | 2 |\n' },
    { url: 'https://example.test/m-b.md', model: 'm-b', text: '# m-b\n\n没有价格表\n' },
  ]);
  assert.deepEqual(result.rows, [{ model: 'm-a', input: 1, output: 2 }]);
  assert.equal(result.skipped.length, 1, JSON.stringify(result.skipped));
  assert.match(result.skipped[0]!.reason, /没有单价/);
  assert.match(result.skipped[0]!.reason, /m-b\.md/);
});
