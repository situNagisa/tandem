// 官方价格表：型号匹配与刷新合并写入（非验收用例）。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import {
  applyVendorPrices,
  loadModelPrices,
  modelPriceTable,
  refreshVendorPrices,
  updateVendorConfig,
} from '../src/model/index.js';
import * as modelApi from '../src/model/index.js';

// 契约把 officialPriceFor 换成 priceFor（结果仍是 { vendor, price }）：实现前先回落到旧入口，
// 实现后走新入口，本文件在两边都能断言同一件事。
function priceFor(model: string): { vendor: string; price: { input: number } } | undefined {
  const lookup =
    (modelApi as unknown as Record<string, unknown>).priceFor ??
    (modelApi as unknown as Record<string, unknown>).officialPriceFor;
  if (typeof lookup !== 'function') throw new Error('功能未实现：model/index.js 没有导出 priceFor');
  return (lookup as (name: string) => { vendor: string; price: { input: number } } | undefined)(model);
}

async function withHome(fn: (home: string) => Promise<void> | void) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-model-prices-'));
  try {
    // 一份固定的 LiteLLM 副本：只含一个不参与断言的条目，避免内置快照给真实型号兜底。
    writeFileSync(
      path.join(home, 'model-prices-litellm.json'),
      JSON.stringify({
        url: 'https://example.test/litellm.json',
        fetchedAt: '2026-12-14T00:00:00.000Z',
        entries: [{ key: 'anthropic/e2e-litellm-placeholder', provider: 'anthropic', input: 1, output: 2 }],
      }),
    );
    loadModelPrices(home);
    await fn(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

const anthropicModel = (model: string) =>
  modelPriceTable().vendors.find((vendor) => vendor.id === 'anthropic')?.models.find((entry) => entry.model === model);

test('型号匹配：只接受同名、日期后缀与 -latest，不按前缀借价', () =>
  withHome(() => {
    assert.equal(priceFor('gpt-4.5'), undefined);
    assert.equal(priceFor('claude-opus-5-6'), undefined);
    assert.equal(priceFor('claude-opus-4-5-20251101')?.price.input, 5);
    assert.equal(priceFor('claude-opus-4-5@20251101')?.price.input, 5);
    assert.equal(priceFor('claude-opus-4-5-latest')?.price.input, 5);
  }));

test('刷新写入合并：解析结果没覆盖的缓存价与上限保留旧值，单价结构二选一', () =>
  withHome(() => {
    applyVendorPrices('anthropic', [{ model: 'claude-opus-4-5', input: 6, output: 30 }]);
    const opus = anthropicModel('claude-opus-4-5');
    assert.equal(opus?.input, 6);
    assert.equal(opus?.output, 30);
    assert.equal(opus?.cacheWrite5m, 6.25, '未解析到的缓存写 5m 价没有保留');
    assert.equal(opus?.cacheWrite1h, 10, '未解析到的缓存写 1h 价没有保留');
    assert.equal(opus?.cacheRead, 0.5, '未解析到的缓存读价没有保留');
    assert.equal(opus?.maxOutputTokens, 64_000, '未解析到的最大输出没有保留');

    // 解析结果给了无分档单价：旧的档位换掉，没覆盖的上限与上下文长度保留。
    applyVendorPrices('anthropic', [{ model: 'claude-haiku-5-5', input: 0.2, output: 1 }]);
    const haiku = anthropicModel('claude-haiku-5-5');
    assert.equal(haiku?.input, 0.2);
    assert.equal(haiku?.output, 1);
    assert.equal(haiku?.tiers, undefined, '给了无分档单价后旧的档位没有换掉');
    assert.equal(haiku?.maxOutputTokens, 128_000, '未解析到的最大输出没有保留');
    assert.equal(haiku?.contextWindow, 1_000_000, '未解析到的上下文长度没有保留');

    // 解析结果给了档位：旧的无分档单价换掉。
    applyVendorPrices('anthropic', [
      {
        model: 'claude-haiku-5-5',
        tiers: [
          { kind: 'prompt', id: 'prompt:0', from: 0, to: 100_000, rates: { input: 0.2, output: 1 } },
          { kind: 'prompt', id: 'prompt:100000', from: 100_000, rates: { input: 0.5, output: 2.5, cacheRead: 0.05 } },
        ],
      },
    ]);
    const tiered = anthropicModel('claude-haiku-5-5');
    assert.equal(tiered?.input, undefined, '给了档位后旧的无分档单价没有换掉');
    assert.deepEqual(tiered?.tiers?.map((tier) => tier.id), ['prompt:0', 'prompt:100000']);
    assert.equal(tiered?.tiers?.[1]?.rates.cacheRead, 0.05);
    assert.equal(tiered?.maxOutputTokens, 128_000, '未解析到的最大输出没有保留');
  }));

test('刷新预览按合并结果显示差异', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        models: [{ model: 'claude-opus-4-5', input: 6, output: 30 }],
      }),
    );
  });
  const port = await new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
  try {
    await withHome(async () => {
      updateVendorConfig('anthropic', {
        source: `http://127.0.0.1:${port}/pricing`,
        rules: [{ type: 'json', url: `http://127.0.0.1:${port}/pricing`, path: 'models' }],
      });
      const preview = await refreshVendorPrices('anthropic');
      const change = preview.changes.find((item) => item.model === 'claude-opus-4-5');
      assert.ok(change, '预览没有列出变更型号');
      assert.equal(change.after?.input, 6);
      assert.equal(change.after?.cacheWrite1h, 10, '预览差异丢掉了未解析字段');
      assert.deepEqual(change.fields, ['input', 'output']);
      const opus = preview.models.find((item) => item.model === 'claude-opus-4-5');
      assert.equal(opus?.cacheRead, 0.5);
      assert.equal(opus?.maxOutputTokens, 64_000, '预览把未解析到的最大输出丢了');
    });
  } finally {
    server.close();
  }
});

const fixture = (name: string) => path.join(import.meta.dirname, 'fixtures', name);

/** 用本地服务器提供一段文本（Markdown 或 JSON），返回它的地址。 */
async function withFixtureText(body: string, fn: (url: string) => Promise<void>) {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(body);
  });
  const port = await new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
  try {
    await fn(`http://127.0.0.1:${port}/pricing`);
  } finally {
    server.close();
  }
}

/** 用本地服务器提供真实页面片段，把厂商的抓取地址换过去（规则本身用内置默认值）。 */
async function withFixture(file: string, fn: (url: string) => Promise<void>) {
  const body = readFileSync(file);
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': file.endsWith('.md') ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8' });
    res.end(body);
  });
  const port = await new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
  try {
    await fn(`http://127.0.0.1:${port}/pricing`);
  } finally {
    server.close();
  }
}

/** 用本地服务器按路径提供页面：单价与上下文长度在不同官方页面的厂商用。 */
async function withFixturePages(pages: Record<string, string>, fn: (base: string) => Promise<void>) {
  const server = http.createServer((req, res) => {
    const route = (req.url ?? '').split('?')[0] ?? '';
    const body = pages[route];
    if (body === undefined) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body);
  });
  const port = await new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
  }
}

/** 用内置规则抓本地页面片段；只取前几条规则（fixture 只提供其中一张表）。 */
function useDefaultRules(id: string, url: string, count = 1) {
  const rules = modelPriceTable().vendors.find((vendor) => vendor.id === id)?.rules ?? [];
  assert.ok(rules.length >= count, `内置规则缺失：${id}`);
  updateVendorConfig(id, { source: url, rules: rules.slice(0, count).map((rule) => ({ ...rule, url })) });
}

test('默认规则解析 Anthropic 文档的 Markdown 价格表：缓存写 5m/1h、缓存读、Haiku 5.5 提示长度档', () =>
  withHome(async () => {
    await withFixture(fixture('anthropic-pricing.md'), async (url) => {
      useDefaultRules('anthropic', url);
      const preview = await refreshVendorPrices('anthropic');
      assert.equal(preview.changes.length, 0, `与内置表有差异：${JSON.stringify(preview.changes)}`);
      const opus = preview.models.find((entry) => entry.model === 'claude-opus-5-5');
      assert.deepEqual(opus, {
        model: 'claude-opus-5-5',
        input: 4,
        output: 20,
        cacheWrite5m: 5,
        cacheWrite1h: 8,
        cacheRead: 0.2,
        maxOutputTokens: 128_000,
        contextWindow: 1_000_000,
      });
      const haiku = preview.models.find((entry) => entry.model === 'claude-haiku-5-5');
      assert.deepEqual(haiku, {
        model: 'claude-haiku-5-5',
        tiers: [
          { kind: 'prompt', id: 'prompt:0', from: 0, to: 100_000, rates: { input: 0.1, output: 0.5, cacheWrite5m: 0.125, cacheWrite1h: 0.2, cacheRead: 0.01 } },
          { kind: 'prompt', id: 'prompt:100000', from: 100_000, rates: { input: 0.5, output: 2.5, cacheWrite5m: 0.625, cacheWrite1h: 1, cacheRead: 0.05 } },
        ],
        maxOutputTokens: 128_000,
        contextWindow: 1_000_000,
      });
    });
  }));

test('默认规则解析 DeepSeek 转置表格：型号为列、PEAK / OFF-PEAK 合成时间段档', () =>
  withHome(async () => {
    // 夹具是官方页面里的那张表；时段说明（时区、星期与时间窗）按内置规则匹配的那句话补在表后面。
    const body = `${readFileSync(fixture('deepseek-pricing.html'), 'utf8')}
      <p>Peak hours are 01:00 - 04:00 and 06:00 - 10:00 UTC, Monday through Friday. All other hours are off-peak.</p>`;
    await withFixtureText(body, async (url) => {
      useDefaultRules('deepseek', url);
      const preview = await refreshVendorPrices('deepseek');
      assert.equal(preview.changes.length, 0, `与内置表有差异：${JSON.stringify(preview.changes)}`);
      const peak = (input: number, output: number, cacheRead: number) => ({
        kind: 'time',
        id: 'time:peak',
        label: '高峰',
        timezone: 'UTC',
        windows: [
          { start: '01:00', end: '04:00' },
          { start: '06:00', end: '10:00' },
        ],
        weekdays: [1, 2, 3, 4, 5],
        rates: { input, output, cacheRead },
      });
      const offpeak = (input: number, output: number, cacheRead: number) => ({
        kind: 'time',
        id: 'time:offpeak',
        label: '低谷',
        timezone: 'UTC',
        otherwise: true,
        rates: { input, output, cacheRead },
      });
      const efforts = {
        openai: { levels: ['low', 'high', 'max'], defaultEffort: 'high' },
        anthropic: { levels: ['low', 'high', 'max'], defaultEffort: 'high' },
      };
      assert.deepEqual(preview.models.find((entry) => entry.model === 'deepseek-v4-pro'), {
        model: 'deepseek-v4-pro',
        tiers: [peak(1.32, 3.96, 0.044), offpeak(0.66, 1.98, 0.022)],
        maxOutputTokens: 384_000,
        contextWindow: 1_000_000,
        efforts,
      });
      assert.deepEqual(preview.models.find((entry) => entry.model === 'deepseek-flash'), {
        model: 'deepseek-flash',
        tiers: [peak(0.3, 1.2, 0.006), offpeak(0.15, 0.6, 0.003)],
        maxOutputTokens: 384_000,
        contextWindow: 1_000_000,
        efforts,
      });
    });
  }));

test('默认规则解析 GLM 的 HTML 表格', () =>
  withHome(async () => {
    await withFixture(fixture('glm-pricing.html'), async (url) => {
      useDefaultRules('glm', url);
      const preview = await refreshVendorPrices('glm');
      assert.equal(preview.changes.length, 0, `与内置表有差异：${JSON.stringify(preview.changes)}`);
      assert.deepEqual(preview.models.find((entry) => entry.model === 'glm-5.3'), {
        model: 'glm-5.3',
        input: 1.4,
        output: 4.4,
        cacheRead: 0.26,
        maxOutputTokens: 128_000,
        contextWindow: 1_000_000,
      });
    });
  }));

test('默认规则解析 Kimi 页面脚本里内嵌的表格：K3 有缓存写 5m/1h，K2 只有缓存读', () =>
  withHome(async () => {
    await withFixture(fixture('kimi-pricing.html'), async (url) => {
      useDefaultRules('kimi', url);
      const preview = await refreshVendorPrices('kimi');
      // 内置快照已按同一页面抓取，刷新不再产生差异。
      assert.equal(preview.changes.length, 0, `与内置表有差异：${JSON.stringify(preview.changes)}`);
      assert.deepEqual(preview.models.find((entry) => entry.model === 'kimi-k3.1-pro'), {
        model: 'kimi-k3.1-pro',
        input: 2,
        output: 10,
        cacheRead: 0.2,
        cacheWrite5m: 2,
        cacheWrite1h: 4,
        maxOutputTokens: 1_048_576,
        contextWindow: 1_048_576,
      });
      assert.deepEqual(preview.models.find((entry) => entry.model === 'kimi-k2.6'), {
        model: 'kimi-k2.6',
        input: 0.95,
        output: 4,
        cacheRead: 0.16,
        contextWindow: 262_144,
      });
    });
  }));

test('解析：模型名取不干净的行进 skipped，不产出带括号或空格的名字', () =>
  withHome(async () => {
    const markdown = `| Model                                  | Input     | Output    |
| -------------------------------------- | --------- | --------- |
| Claude Opus 4.1 ([retired on (some) platform](https://example.test/x)) | $15 / MTok | $75 / MTok |
| Claude Broken (no closing             | $1 / MTok | $2 / MTok |
`;
    await withFixtureText(markdown, async (url) => {
      updateVendorConfig('anthropic', {
        source: url,
        rules: [{ type: 'markdown-table', url, header: 'Model', columns: { model: 0, input: 1, output: 2 } }],
      });
      const preview = await refreshVendorPrices('anthropic');
      assert.ok(preview.models.some((entry) => entry.model === 'claude-opus-4-1'), '干净的展示名没有转成型号');
      assert.equal(
        preview.models.some((entry) => /[()\s]/.test(entry.model)),
        false,
        `models 里有带括号或空格的模型名：${JSON.stringify(preview.models.map((entry) => entry.model))}`,
      );
      const row = preview.skipped.find((item) => item.text.includes('Claude Broken'));
      assert.ok(row, `取不干净的行没有进 skipped：${JSON.stringify(preview.skipped)}`);
      assert.match(row.reason, /模型名不合法/, 'skipped 没有说明模型名不合法');
    });
  }));

test('写入：模型名不合法时 apply 报错，表保持原样', () =>
  withHome(() => {
    const before = modelPriceTable().vendors.find((vendor) => vendor.id === 'anthropic')!.models;
    assert.throws(
      () => applyVendorPrices('anthropic', [{ model: 'Bad Name)', input: 1, output: 2 }]),
      /模型名不合法/,
      '不合法的模型名没有被拒绝',
    );
    assert.deepEqual(modelPriceTable().vendors.find((vendor) => vendor.id === 'anthropic')!.models, before);
  }));

test('数据文件里单条条目不合法：原文件改名保留、按快照重建，notice 写明原因', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-model-prices-invalid-'));
  try {
    writeFileSync(
      path.join(home, 'model-prices.json'),
      JSON.stringify({
        version: MODEL_PRICE_TABLE_VERSION,
        vendors: [
          {
            id: 'broken-vendor',
            label: '坏厂商',
            source: 'https://example.test/pricing',
            rules: [{ type: 'json', url: 'https://example.test/pricing', path: 'models' }],
            models: [{ model: 'ok-model', input: 1, output: 2 }, { model: 'bad model)', input: 1, output: 2 }],
          },
        ],
      }),
    );
    loadModelPrices(home);
    const backup = readdirSync(home).find((name) => /^model-prices\.invalid-.*\.json$/.test(name));
    assert.ok(backup, `不合法条目没有把原文件改名保留：${JSON.stringify(readdirSync(home))}`);
    assert.equal(existsSync(path.join(home, 'model-prices.json')), true, '没有按快照重建数据文件');
    const table = modelPriceTable();
    assert.equal(table.version, MODEL_PRICE_TABLE_VERSION);
    assert.match(String(table.notice), new RegExp(`坏厂商|bad model`), `notice 没有写明原因：${table.notice}`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('重建说明随数据文件保存：同一目录连续加载两次 notice 仍在，保存一次后清空', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-model-prices-notice-'));
  try {
    writeFileSync(path.join(home, 'model-prices.json'), '{ 读不出来');
    loadModelPrices(home);
    const first = modelPriceTable().notice;
    assert.ok(first, '第一次加载没有记下重建说明');
    loadModelPrices(home);
    assert.equal(modelPriceTable().notice, first, '第二次加载把重建说明丢了');
    const vendorId = modelPriceTable().vendors[0]!.id;
    updateVendorConfig(vendorId, { source: 'https://example.test/pricing' });
    assert.equal(modelPriceTable().notice, undefined, '保存后没有清空重建说明');
    loadModelPrices(home);
    assert.equal(modelPriceTable().notice, undefined, '清空后的说明又出现在下一次加载里');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('表格规则：匹配到多张表而未写 nth 即失败，nth 取指定的一张，超出范围也失败（HTML）', () =>
  withHome(async () => {
    const html = `<!doctype html><html><body>
      <table><tr><td>claude-multi-one</td><td>$1 / MTok</td><td>$2 / MTok</td></tr></table>
      <table><tr><td>claude-multi-two</td><td>$3 / MTok</td><td>$4 / MTok</td></tr></table>
    </body></html>`;
    await withFixtureText(html, async (url) => {
      updateVendorConfig('anthropic', {
        source: url,
        rules: [{ type: 'html-table', url, table: 'table', columns: { model: 0, input: 1, output: 2 } }],
      });
      await assert.rejects(refreshVendorPrices('anthropic'), /匹配到 2 张表.*nth/, '多张未指定 nth 没有失败');

      updateVendorConfig('anthropic', {
        source: url,
        rules: [{ type: 'html-table', url, table: 'table', nth: 2, columns: { model: 0, input: 1, output: 2 } }],
      });
      const second = await refreshVendorPrices('anthropic');
      assert.equal(second.models.find((entry) => entry.model === 'claude-multi-two')?.input, 3, 'nth=2 没有取第二张表');

      updateVendorConfig('anthropic', {
        source: url,
        rules: [{ type: 'html-table', url, table: 'table', nth: 3, columns: { model: 0, input: 1, output: 2 } }],
      });
      await assert.rejects(refreshVendorPrices('anthropic'), /没有第 3 张/, 'nth 超出数量没有失败');
    });
  }));

test('表格规则：Markdown 表同样支持 nth；匹配多张未指定即失败', () =>
  withHome(async () => {
    const markdown = `| Model | Input | Output | Max output |
| --- | --- | --- | --- |
| claude-md-first | $1 / MTok | $2 / MTok | 10K |

| Model | Input | Output | Max output |
| --- | --- | --- | --- |
| claude-md-second | $3 / MTok | $4 / MTok | 20K |
`;
    await withFixtureText(markdown, async (url) => {
      updateVendorConfig('anthropic', {
        source: url,
        rules: [{ type: 'markdown-table', url, header: 'Model', columns: { model: 0, input: 1, output: 2, maxOutputTokens: 3 } }],
      });
      await assert.rejects(refreshVendorPrices('anthropic'), /匹配到 2 张表.*nth/);
      updateVendorConfig('anthropic', {
        source: url,
        rules: [{ type: 'markdown-table', url, header: 'Model', nth: 1, columns: { model: 0, input: 1, output: 2, maxOutputTokens: 3 } }],
      });
      const preview = await refreshVendorPrices('anthropic');
      assert.equal(preview.models.find((entry) => entry.model === 'claude-md-first')?.maxOutputTokens, 10_000);
      assert.equal(preview.models.some((entry) => entry.model === 'claude-md-second'), false);
    });
  }));

test('保存规则时校验 nth：不是从 1 起的整数即报错', () =>
  withHome(() => {
    assert.throws(
      () =>
        updateVendorConfig('anthropic', {
          rules: [{ type: 'html-table', url: 'https://example.test/p', table: 'table', nth: 0, columns: { model: 0, input: 1 } }],
        }),
      /nth 需要是从 1 起的整数/,
    );
    assert.throws(
      () =>
        updateVendorConfig('anthropic', {
          rules: [{ type: 'markdown-table', url: 'https://example.test/p', header: 'Model', nth: '2', columns: { model: 0, input: 1 } }],
        }),
      /nth 需要是从 1 起的整数/,
    );
  }));

test('HTML 表格：划线价取现价，同一型号的两档价合成提示长度档', () =>
  withHome(async () => {
    const html = `<table><thead><tr><th>Model</th><th>Input</th><th>Output</th><th>Prompt caching Read</th></tr></thead><tbody>
      <tr><td><strong>MiniMax-M3</strong><br/>≤ 512k input tokens<br/><span>Permanent 50% off</span></td>
        <td><span><del>$0.60</del> $0.30</span></td><td><span><del>$2.40</del> $1.20</span></td><td><span><del>$0.12</del> $0.06</span></td></tr>
      <tr><td><strong>MiniMax-M3</strong><br/>&gt; 512k input tokens*<br/><span>Permanent 50% off</span></td>
        <td><span><del>$1.20</del> $0.60</span></td><td><span><del>$4.80</del> $2.40</span></td><td><span><del>$0.24</del> $0.12</span></td></tr>
    </tbody></table>`;
    await withFixtureText(html, async (url) => {
      updateVendorConfig('minimax', {
        source: url,
        rules: [{ type: 'html-table', url, table: 'table', columns: { model: 0, input: 1, output: 2, cacheRead: 3 } }],
      });
      const preview = await refreshVendorPrices('minimax');
      assert.deepEqual(preview.models.find((entry) => entry.model === 'minimax-m3'), {
        model: 'minimax-m3',
        tiers: [
          { kind: 'prompt', id: 'prompt:0', from: 0, to: 512_000, rates: { input: 0.3, output: 1.2, cacheRead: 0.06 } },
          { kind: 'prompt', id: 'prompt:512000', from: 512_000, rates: { input: 0.6, output: 2.4, cacheRead: 0.12 } },
        ],
        contextWindow: 1_000_000,
      });
    });
  }));

test('HTML 表格：三档价合成三档提示长度档，相邻两档首尾相接', () =>
  withHome(async () => {
    const html = `<table><tbody>
      <tr><td>Claude-Tier-Model ≤ 128k input tokens</td><td>$1</td><td>$2</td><td>$0.1</td></tr>
      <tr><td>Claude-Tier-Model &gt; 128k input tokens</td><td>$2</td><td>$4</td><td>$0.2</td></tr>
      <tr><td>Claude-Tier-Model &gt; 512k input tokens</td><td>$3</td><td>$6</td><td>$0.3</td></tr>
    </tbody></table>`;
    await withFixtureText(html, async (url) => {
      updateVendorConfig('anthropic', {
        source: url,
        rules: [{ type: 'html-table', url, table: 'table', columns: { model: 0, input: 1, output: 2, cacheRead: 3 } }],
      });
      const preview = await refreshVendorPrices('anthropic');
      assert.deepEqual(preview.models.find((entry) => entry.model === 'claude-tier-model'), {
        model: 'claude-tier-model',
        tiers: [
          { kind: 'prompt', id: 'prompt:0', from: 0, to: 128_000, rates: { input: 1, output: 2, cacheRead: 0.1 } },
          { kind: 'prompt', id: 'prompt:128000', from: 128_000, to: 512_000, rates: { input: 2, output: 4, cacheRead: 0.2 } },
          { kind: 'prompt', id: 'prompt:512000', from: 512_000, rates: { input: 3, output: 6, cacheRead: 0.3 } },
        ],
      });
      assert.deepEqual(preview.skipped, [], `有档位行进了跳过：${JSON.stringify(preview.skipped)}`);
    });
  }));

test('HTML 表格：没有档位标记时行为不变，型号取 `>` 之前的附注', () =>
  withHome(async () => {
    const html = `<table><tbody>
      <tr><td>Claude-Note-Model &gt; [Cache unit price](https://example.test/x)</td><td>$1</td><td>$2</td><td>$0.1</td></tr>
    </tbody></table>`;
    await withFixtureText(html, async (url) => {
      updateVendorConfig('anthropic', {
        source: url,
        rules: [{ type: 'html-table', url, table: 'table', columns: { model: 0, input: 1, output: 2, cacheRead: 3 } }],
      });
      const preview = await refreshVendorPrices('anthropic');
      assert.deepEqual(preview.models.find((entry) => entry.model === 'claude-note-model'), {
        model: 'claude-note-model',
        input: 1,
        output: 2,
        cacheRead: 0.1,
      });
    });
  }));

test('默认规则解析 MiniMax：标准价（不取 Priority）、两档价、上下文长度与两种协议的思考档位', () =>
  withHome(async () => {
    const rules = modelPriceTable().vendors.find((vendor) => vendor.id === 'minimax')?.rules ?? [];
    assert.equal(rules.length, 5, '内置规则缺失：minimax');
    const pricing = readFileSync(fixture('minimax-pricing.html'), 'utf8');
    const models = readFileSync(fixture('minimax-models.html'), 'utf8');
    const thinking = readFileSync(fixture('minimax-thinking.md'), 'utf8');
    await withFixturePages({ '/pricing': pricing, '/models': models, '/thinking.md': thinking }, async (base) => {
      // 价格与上下文长度在不同官方页面，思考档位在 API 参考页的正文里：按页面地址分别改写规则的 url。
      updateVendorConfig('minimax', {
        source: `${base}/pricing`,
        rules: rules.map((rule) => ({
          ...rule,
          url: rule.url.endsWith('.md')
            ? `${base}/thinking.md`
            : rule.url.includes('api-reference')
              ? `${base}/models`
              : `${base}/pricing`,
        })),
      });
      const preview = await refreshVendorPrices('minimax');
      assert.equal(preview.changes.length, 0, `与内置表有差异：${JSON.stringify(preview.changes)}`);
      const efforts = {
        anthropic: { levels: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'max' },
        openai: { levels: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'max' },
      };
      assert.deepEqual(preview.models.find((entry) => entry.model === 'minimax-m4'), {
        model: 'minimax-m4',
        input: 0.8,
        output: 3.1,
        cacheRead: 0.05,
        contextWindow: 1_000_000,
        efforts,
      });
      assert.deepEqual(preview.models.find((entry) => entry.model === 'minimax-m3.1-flash'), {
        model: 'minimax-m3.1-flash',
        input: 0.15,
        output: 0.6,
        cacheRead: 0.015,
        contextWindow: 1_000_000,
        efforts,
      });
      assert.deepEqual(preview.models.find((entry) => entry.model === 'minimax-m4-highspeed'), {
        model: 'minimax-m4-highspeed',
        input: 1.6,
        output: 6.2,
        cacheRead: 0.1,
        contextWindow: 1_000_000,
        efforts,
      });
      assert.deepEqual(preview.models.find((entry) => entry.model === 'minimax-m3'), {
        model: 'minimax-m3',
        tiers: [
          { kind: 'prompt', id: 'prompt:0', from: 0, to: 512_000, rates: { input: 0.3, output: 1.2, cacheRead: 0.06 } },
          { kind: 'prompt', id: 'prompt:512000', from: 512_000, rates: { input: 0.6, output: 2.4, cacheRead: 0.12 } },
        ],
        contextWindow: 1_000_000,
      });
    });
  }));
