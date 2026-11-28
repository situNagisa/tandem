// 官方模型表验收测试（product/features/pricing.md：MODEL-5、MODEL-6、MODEL-21、MODEL-22）。
//
// 当前行为（product/features/pricing.md：MODEL-5、MODEL-6、MODEL-21、MODEL-22）：
// - 数据文件 <TANDEM_HOME>/model-prices.json 为 { version: MODEL_PRICE_TABLE_VERSION, notice?, vendors }；每个厂商带
//   source、updatedAt 与 rules（ModelPriceRule[]，可以是空数组）；每条规则的 url 必填，列映射
//   与转置表的 rows 都含 maxOutputTokens；模型条目带 maxOutputTokens?。
// - 刷新逐条规则抓取、按模型名合并（后一条补充前一条没有的字段）；任何一条失败 → 整次失败，
//   错误里写「第 N 条规则」与原因，已有数据不动；没有规则 → 失败并写明没有配置解析规则。
//   认得出模型名但取不出数值的行进 preview.skipped（{ rule, text, reason }）。
// - token 数：K=1000、M=1000000；单元格只有一个数就取它，多个数只在其中一个带
//   max / maximum / 最大 标注时取那个。
// - 数据文件不存在 → 用内置快照建立；读不出来或 version 不是 MODEL_PRICE_TABLE_VERSION → 原文件改名保留、按快照重建，
//   notice 写明原文件的新名字；下一次保存成功后 notice 清空。模型名整张表唯一。
//
// 只通过公开入口断言：Host + Fastify 路由（GET/PUT/POST /api/model-prices…）、
// model/index.ts 的载入与表读取入口、临时 TANDEM_HOME 里的数据文件本身。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type {
  ModelPriceEntry,
  ModelPricePreview,
  ModelPriceRule,
  ModelPriceSkippedRow,
  ModelPriceTable,
  ModelPriceVendor,
} from '@tandem/protocol';
import { MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import { Host as HostClass } from '../src/host.js';
import { defaultVendors, loadModelPrices, modelPriceTable, updateVendorConfig } from '../src/model/index.js';
import { createApp } from '../src/server.js';

type FixtureVendor = ModelPriceVendor & { updatedAt: string };

function tempDir(label: string): string {
  return mkdtempSync(path.join(os.tmpdir(), `tandem-model-table-${label}-`));
}

function writeTableFile(home: string, vendors: FixtureVendor[], version = MODEL_PRICE_TABLE_VERSION): string {
  const file = path.join(home, 'model-prices.json');
  writeFileSync(file, JSON.stringify({ version, vendors }, null, 2));
  return file;
}

function vendor(overrides: Partial<FixtureVendor> = {}): FixtureVendor {
  return {
    id: 'test-vendor',
    label: '测试厂商',
    source: 'http://127.0.0.1:9/pricing',
    updatedAt: '2026-11-27',
    rules: [{ type: 'json', url: 'http://127.0.0.1:9/pricing', path: 'models' } satisfies ModelPriceRule],
    models: [],
    ...overrides,
  };
}

type Reply = { status: number; body: string };

/** 本地回环页面：按请求路径返回固定内容（404/500 也可）。 */
async function serve(
  pages: Record<string, Reply>,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer((req, res) => {
    const route = (req.url ?? '').split('?')[0] ?? '';
    const reply = pages[route] ?? { status: 404, body: 'not found' };
    res.writeHead(reply.status, {
      'content-type': reply.body.trim().startsWith('<')
        ? 'text/html; charset=utf-8'
        : reply.body.trim().startsWith('#') || reply.body.includes('|')
          ? 'text/plain; charset=utf-8'
          : 'application/json',
    });
    res.end(reply.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

type TableEnv = {
  home: string;
  app: Awaited<ReturnType<typeof createApp>>;
  host: HostClass;
  get(): Promise<ModelPriceTable>;
  put(id: string, body: Record<string, unknown>): Promise<{ status: number; json: any }>;
  refresh(id: string): Promise<{ status: number; json: { error?: string; preview: ModelPricePreview } }>;
  apply(id: string, models: ModelPriceEntry[]): Promise<{ status: number; json: any }>;
};

/** 建 Host + REST；数据文件由调用方先写在 home 里（没有文件时按内置快照建立）。 */
async function withTable<T>(
  label: string,
  setup: (home: string) => void,
  run: (env: TableEnv) => Promise<T>,
): Promise<T> {
  const home = tempDir(label);
  try {
    setup(home);
    const host = new HostClass(undefined, home, { remote: true });
    const app = await createApp(host);
    const auth = { authorization: `Bearer ${host.config.token}` };
    const call = async (method: 'GET' | 'PUT' | 'POST', url: string, body?: unknown) => {
      const res = await app.inject({
        method,
        url,
        ...(body !== undefined ? { payload: body as Record<string, unknown> } : {}),
        headers: auth,
      });
      let json: any;
      try {
        json = res.json();
      } catch {
        json = undefined;
      }
      return { status: res.statusCode, json };
    };
    try {
      return await run({
        home,
        app,
        host,
        get: async () => (await call('GET', '/api/model-prices')).json,
        put: (id, body) => call('PUT', `/api/model-prices/vendors/${id}`, body),
        refresh: (id) => call('POST', `/api/model-prices/vendors/${id}/refresh`),
        apply: (id, models) => call('POST', `/api/model-prices/vendors/${id}/apply`, { models }),
      });
    } finally {
      await app.close();
      host.accounts.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function modelOf(table: ModelPriceTable, vendorId: string, model: string): ModelPriceEntry | undefined {
  return table.vendors.find((item) => item.id === vendorId)?.models.find((entry) => entry.model === model);
}

// ---------- MODEL-5 ----------

test('[MODEL-5] GET /api/model-prices 的模型条目带 maxOutputTokens，厂商带 rules 数组与 source', async () => {
  await withTable(
    'read',
    (home) =>
      writeTableFile(home, [
        vendor({
          models: [
            { model: 'table-model-a', input: 3, output: 15, maxOutputTokens: 64_000 },
            { model: 'table-model-b', input: 1, output: 2 },
          ],
        }),
      ]),
    async (env) => {
      const table = await env.get();
      const entry = modelOf(table, 'test-vendor', 'table-model-a');
      assert.equal(entry?.maxOutputTokens, 64_000, '模型条目没有 maxOutputTokens');
      assert.equal(modelOf(table, 'test-vendor', 'table-model-b')?.maxOutputTokens, undefined);
      const item = table.vendors.find((entry) => entry.id === 'test-vendor');
      assert.ok(Array.isArray(item?.rules), `厂商没有 rules 数组：${JSON.stringify(item)}`);
      assert.equal(item.rules.length, 1);
      assert.equal(typeof item.source, 'string');
      assert.ok(item.source.length > 0);
    },
  );
});

// ---------- MODEL-6：两条规则按模型名合并 ----------

test('[MODEL-6] 两条规则（html-table + markdown-table）按模型名合并，预览出现 maxOutputTokens 差异，确认后写入', async () => {
  const html = `<!doctype html><html><body>
    <table id="prices">
      <thead><tr><th>模型</th><th>输入</th><th>输出</th></tr></thead>
      <tbody>
        <tr><td>table-merge-model</td><td>$3 / MTok</td><td>$15 / MTok</td></tr>
      </tbody>
    </table>
  </body></html>`;
  const markdown = `| 模型 | 最大输出 |
| --- | --- |
| table-merge-model | 128K |
`;
  await serve(
    {
      '/prices': { status: 200, body: html },
      '/limits': { status: 200, body: markdown },
    },
    async (baseUrl) => {
      await withTable(
        'merge',
        (home) =>
          writeTableFile(home, [
            vendor({
              source: `${baseUrl}/source`,
              rules: [
                {
                  type: 'html-table',
                  url: `${baseUrl}/prices`,
                  table: '#prices',
                  columns: { model: 0, input: 1, output: 2 },
                },
                {
                  type: 'markdown-table',
                  url: `${baseUrl}/limits`,
                  header: '模型',
                  columns: { model: 0, maxOutputTokens: 1 },
                },
              ],
            }),
          ]),
        async (env) => {
          const refreshed = await env.refresh('test-vendor');
          assert.equal(refreshed.status, 200, JSON.stringify(refreshed.json));
          const preview = refreshed.json.preview;
          const change = preview.changes.find((item) => item.model === 'table-merge-model');
          assert.ok(change, `预览没有列出合并后的模型：${JSON.stringify(preview.changes)}`);
          assert.ok(
            change.fields.includes('maxOutputTokens'),
            `预览差异没有 maxOutputTokens：${JSON.stringify(change.fields)}`,
          );
          const merged = preview.models.find((item) => item.model === 'table-merge-model');
          assert.ok(merged, '合并结果里没有这个模型');
          assert.equal(merged.input, 3, '前一条规则的单价没有进预览');
          assert.equal(merged.maxOutputTokens, 128_000, '后一条规则的最大输出没有进预览');

          const applied = await env.apply('test-vendor', preview.models);
          assert.equal(applied.status, 200, JSON.stringify(applied.json));
          const saved = modelOf(await env.get(), 'test-vendor', 'table-merge-model');
          assert.equal(saved?.maxOutputTokens, 128_000, '确认写入后表里没有最大输出');
          assert.equal(saved?.input, 3);
        },
      );
    },
  );
});

test('[MODEL-6] 转置表（型号为列，MAX OUTPUT 为行）解析出最大输出', async () => {
  const html = `<!doctype html><html><body>
    <table>
      <tr><td>MODEL</td><td>limit-flash</td><td>limit-pro</td></tr>
      <tr><td>MAX OUTPUT</td><td>16000</td><td>MAXIMUM: 64K</td></tr>
      <tr><td>INPUT TOKENS</td><td>$1 / MTok</td><td>$2 / MTok</td></tr>
      <tr><td>OUTPUT TOKENS</td><td>$3 / MTok</td><td>$4 / MTok</td></tr>
    </table>
  </body></html>`;
  await serve({ '/limits': { status: 200, body: html } }, async (baseUrl) => {
    await withTable(
      'transpose',
      (home) =>
        writeTableFile(home, [
          vendor({
            rules: [
              {
                type: 'html-table',
                url: `${baseUrl}/limits`,
                table: 'table',
                modelRow: 'MODEL',
                transpose: true,
                rows: {
                  input: 'INPUT TOKENS',
                  output: 'OUTPUT TOKENS',
                  maxOutputTokens: 'MAX OUTPUT',
                },
              },
            ],
          }),
        ]),
      async (env) => {
        const refreshed = await env.refresh('test-vendor');
        assert.equal(refreshed.status, 200, JSON.stringify(refreshed.json));
        const models = refreshed.json.preview.models;
        const flash = models.find((item) => item.model === 'limit-flash');
        const pro = models.find((item) => item.model === 'limit-pro');
        assert.equal(flash?.maxOutputTokens, 16_000, '转置表的单个数值没有取到');
        assert.equal(flash?.input, 1);
        assert.equal(flash?.output, 3);
        assert.equal(pro?.maxOutputTokens, 64_000, '转置表的 MAXIMUM: 64K 没有取到');
        assert.equal(pro?.input, 2);
        assert.equal(pro?.output, 4);
      },
    );
  });
});

test('[MODEL-6] 第二条规则失败：整次刷新失败，错误写「第 2 条规则」与原因，表保持原样', async () => {
  const html = `<!doctype html><html><body>
    <table id="prices"><tr><td>table-keep-model</td><td>$3 / MTok</td><td>$15 / MTok</td></tr></table>
  </body></html>`;
  for (const second of [
    { status: 500, body: 'pricing unavailable' },
    { status: 200, body: '<!doctype html><html><body><table id="other"></table></body></html>' },
  ]) {
    await serve(
      { '/prices': { status: 200, body: html }, '/limits': second },
      async (baseUrl) => {
        await withTable(
          'rule-fail',
          (home) =>
            writeTableFile(home, [
              vendor({
                models: [{ model: 'table-old-model', input: 1, output: 2 }],
                rules: [
                  {
                    type: 'html-table',
                    url: `${baseUrl}/prices`,
                    table: '#prices',
                    columns: { model: 0, input: 1, output: 2 },
                  },
                  {
                    type: 'html-table',
                    url: `${baseUrl}/limits`,
                    table: '#missing',
                    columns: { model: 0, maxOutputTokens: 1 },
                  },
                ],
              }),
            ]),
          async (env) => {
            const before = await env.get();
            const refreshed = await env.refresh('test-vendor');
            assert.equal(refreshed.status, 400, JSON.stringify(refreshed.json));
            const error = String(refreshed.json.error);
            assert.match(error, /第\s*2\s*条规则/, `错误里没有指出第 2 条规则：${error}`);
            assert.match(error, /500|没有找到价格表格|没有找到/, `错误里没有写明原因：${error}`);
            const after = await env.get();
            assert.deepEqual(
              after.vendors.find((item) => item.id === 'test-vendor')!.models,
              before.vendors.find((item) => item.id === 'test-vendor')!.models,
              '刷新失败后表被改动',
            );
          },
        );
      },
    );
  }
});

test('[MODEL-6] 没有配置解析规则的厂商：刷新失败并写明没有配置解析规则', async () => {
  await withTable(
    'no-rules',
    (home) => writeTableFile(home, [vendor({ rules: [] })]),
    async (env) => {
      const refreshed = await env.refresh('test-vendor');
      assert.equal(refreshed.status, 400, JSON.stringify(refreshed.json));
      assert.match(String(refreshed.json.error), /解析规则/, `错误里没有写明没有配置解析规则：${refreshed.json.error}`);
    },
  );
});

test('[MODEL-6] 认得出模型名但取不出数值的行进 skipped（带原文与原因），不进 models', async () => {
  const html = `<!doctype html><html><body>
    <table id="prices">
      <tr><td>table-skip-model</td><td>8000 / 16000</td><td>$3 / MTok</td><td>$15 / MTok</td></tr>
      <tr><td>table-ok-model</td><td>128K</td><td>$1 / MTok</td><td>$2 / MTok</td></tr>
    </table>
  </body></html>`;
  await serve({ '/prices': { status: 200, body: html } }, async (baseUrl) => {
    await withTable(
      'skipped',
      (home) =>
        writeTableFile(home, [
          vendor({
            rules: [
              {
                type: 'html-table',
                url: `${baseUrl}/prices`,
                table: '#prices',
                columns: { model: 0, maxOutputTokens: 1, input: 2, output: 3 },
              },
            ],
          }),
        ]),
      async (env) => {
        const refreshed = await env.refresh('test-vendor');
        assert.equal(refreshed.status, 200, JSON.stringify(refreshed.json));
        const preview = refreshed.json.preview;
        const skipped: ModelPriceSkippedRow[] = preview.skipped ?? [];
        const row = skipped.find((item) => (item.text ?? '').includes('8000') && (item.text ?? '').includes('16000'));
        assert.ok(row, `skipped 里没有这个行：${JSON.stringify(skipped)}`);
        assert.equal(row.rule, 1, 'skipped 没有写规则序号');
        assert.ok((row.reason ?? '').trim().length > 0, 'skipped 没有写原因');
        assert.equal(
          preview.models.some((item) => item.model === 'table-skip-model'),
          false,
          '取不出数值的行进了 models',
        );
        assert.ok(
          preview.models.some((item) => item.model === 'table-ok-model'),
          '正常行没有进 models',
        );
      },
    );
  });
});

test('[MODEL-6] token 数取值：384K / 1M / 128,000 / 65536 / DEFAULT: 4K MAXIMUM: 8K', async () => {
  const rows = [
    ['table-tok-a', '384K', '384000'],
    ['table-tok-b', '1M', '1000000'],
    ['table-tok-c', '128,000', '128000'],
    ['table-tok-d', '65536', '65536'],
    ['table-tok-e', 'DEFAULT: 4K MAXIMUM: 8K', '8000'],
  ];
  const html = `<!doctype html><html><body><table id="prices">
    ${rows.map(([model, cell]) => `<tr><td>${model}</td><td>${cell}</td><td>$1 / MTok</td><td>$2 / MTok</td></tr>`).join('\n')}
  </table></body></html>`;
  await serve({ '/prices': { status: 200, body: html } }, async (baseUrl) => {
    await withTable(
      'tokens',
      (home) =>
        writeTableFile(home, [
          vendor({
            rules: [
              {
                type: 'html-table',
                url: `${baseUrl}/prices`,
                table: '#prices',
                columns: { model: 0, maxOutputTokens: 1, input: 2, output: 3 },
              },
            ],
          }),
        ]),
      async (env) => {
        const refreshed = await env.refresh('test-vendor');
        assert.equal(refreshed.status, 200, JSON.stringify(refreshed.json));
        const models = refreshed.json.preview.models;
        for (const [model, , expected] of rows) {
          assert.equal(
            models.find((item) => item.model === model)?.maxOutputTokens,
            Number(expected),
            `${model} 的 token 数取值不对`,
          );
        }
      },
    );
  });
});

test('[MODEL-6] 保存厂商配置时规则缺必填字段：400，错误指出第几条规则的哪个字段', async () => {
  await withTable(
    'validate',
    (home) => writeTableFile(home, [vendor()]),
    async (env) => {
      const missingTable = await env.put('test-vendor', {
        source: 'http://127.0.0.1:9/pricing',
        rules: [
          {
            type: 'html-table',
            url: 'http://127.0.0.1:9/pricing',
            columns: { model: 0, input: 1 },
          },
        ],
      });
      assert.equal(missingTable.status, 400, JSON.stringify(missingTable.json));
      assert.match(String(missingTable.json.error), /第\s*1\s*条规则/, `没有指出第 1 条规则：${missingTable.json.error}`);
      assert.match(String(missingTable.json.error), /table/, `没有指出缺的字段：${missingTable.json.error}`);

      const missingColumns = await env.put('test-vendor', {
        source: 'http://127.0.0.1:9/pricing',
        rules: [
          { type: 'json', url: 'http://127.0.0.1:9/pricing', path: 'models' },
          { type: 'markdown-table', url: 'http://127.0.0.1:9/limits', header: '模型' },
        ],
      });
      assert.equal(missingColumns.status, 400, JSON.stringify(missingColumns.json));
      assert.match(
        String(missingColumns.json.error),
        /第\s*2\s*条规则/,
        `没有指出第 2 条规则：${missingColumns.json.error}`,
      );
      assert.match(
        String(missingColumns.json.error),
        /columns|transpose|表形状/,
        `没有指出缺的字段：${missingColumns.json.error}`,
      );

      const missingUrl = await env.put('test-vendor', {
        source: 'http://127.0.0.1:9/pricing',
        rules: [{ type: 'json', path: 'models' }],
      });
      assert.equal(missingUrl.status, 400, JSON.stringify(missingUrl.json));
      assert.match(String(missingUrl.json.error), /第\s*1\s*条规则/, `没有指出第 1 条规则：${missingUrl.json.error}`);
      assert.match(String(missingUrl.json.error), /url/, `没有指出缺的字段：${missingUrl.json.error}`);
    },
  );
});

// ---------- MODEL-21 ----------

test('[MODEL-21] 数据文件不存在：按内置快照建立，版本号为 MODEL_PRICE_TABLE_VERSION，每个厂商有 source、updatedAt、至少一条规则', async () => {
  const home = tempDir('snapshot');
  try {
    loadModelPrices(home);
    const file = path.join(home, 'model-prices.json');
    assert.equal(existsSync(file), true, '没有按快照建立数据文件');
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { version?: number; vendors?: any[] };
    assert.equal(saved.version, MODEL_PRICE_TABLE_VERSION, '新建的数据文件版本号不是 MODEL_PRICE_TABLE_VERSION');
    assert.ok((saved.vendors ?? []).length > 0, '快照里没有厂商');
    for (const item of saved.vendors ?? []) {
      assert.equal(typeof item.source, 'string', `${item.id} 没有 source`);
      assert.ok(item.source.length > 0, `${item.id} 的 source 为空`);
      assert.equal(typeof item.updatedAt, 'string', `${item.id} 没有 updatedAt`);
      assert.match(String(item.updatedAt), /\d{4}-\d{2}-\d{2}/, `${item.id} 的 updatedAt 不是日期`);
      assert.ok(Array.isArray(item.rules), `${item.id} 没有 rules 数组`);
      assert.ok(item.rules.length >= 1, `${item.id} 没有解析规则`);
    }
    const table = modelPriceTable();
    assert.equal(table.version, MODEL_PRICE_TABLE_VERSION);
    assert.equal(table.notice, undefined);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('[MODEL-21] 数据文件不是合法 JSON 或格式版本不符：原文件改名保留、按快照重建，notice 提到新名字；保存后清空', async () => {
  for (const kind of ['unreadable', 'v1'] as const) {
    const home = tempDir(`rebuild-${kind}`);
    try {
      const file = path.join(home, 'model-prices.json');
      if (kind === 'unreadable') {
        writeFileSync(file, '{ this is not json');
      } else {
        writeFileSync(
          file,
          JSON.stringify({
            version: 1,
            vendors: [
              {
                id: 'old-vendor',
                label: '旧厂商',
                source: 'https://example.test/old',
                rule: { type: 'json', path: 'models' },
                models: [{ model: 'old-model', input: 1, output: 2 }],
              },
            ],
          }),
        );
      }
      const original = readFileSync(file, 'utf8');
      loadModelPrices(home);

      const renamed = readdirSync(home).filter((name) => name !== 'model-prices.json');
      const backup = renamed.find((name) => /^model-prices\.(unreadable|v1)-.*\.json$/.test(name));
      assert.ok(backup, `${kind}: 原文件没有被改名保留：${JSON.stringify(renamed)}`);
      assert.equal(readFileSync(path.join(home, backup!), 'utf8'), original, `${kind}: 改名后的原文件内容变了`);

      const table = modelPriceTable();
      assert.equal(table.version, MODEL_PRICE_TABLE_VERSION, `${kind}: 重建后的表版本号不是 MODEL_PRICE_TABLE_VERSION`);
      assert.ok(String(table.notice ?? '').includes(backup!), `${kind}: notice 没有提到原文件的新名字：${table.notice}`);

      // 保存一次厂商配置后 notice 清空。
      const vendorId = modelPriceTable().vendors[0]!.id;
      updateVendorConfig(vendorId, {
        source: 'https://example.test/pricing',
        rules: [{ type: 'json', url: 'https://example.test/pricing', path: 'models' }],
      } as never);
      assert.equal(modelPriceTable().notice, undefined, `${kind}: 保存后 notice 没有清空`);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
});

test('[MODEL-21] 上一格式版本的数据文件（模型条目没有上下文长度）：改名保留、按内置快照重建，快照里有上下文长度的模型带 contextWindow', async () => {
  const home = tempDir('previous-version');
  const previousVersion = MODEL_PRICE_TABLE_VERSION - 1;
  try {
    const file = path.join(home, 'model-prices.json');
    writeFileSync(
      file,
      JSON.stringify({
        version: previousVersion,
        vendors: [
          {
            id: 'old-vendor',
            label: '旧厂商',
            source: 'https://example.test/old',
            updatedAt: '2026-11-20',
            rules: [{ type: 'json', url: 'https://example.test/old', path: 'models' }],
            models: [{ model: 'old-model', input: 1, output: 2 }],
          },
        ],
      }),
    );
    loadModelPrices(home);

    const renamed = readdirSync(home).filter((name) => name !== 'model-prices.json');
    const backup = renamed.find(
      (name) => name.startsWith(`model-prices.v${previousVersion}-`) && name.endsWith('.json'),
    );
    assert.ok(backup, `上一格式版本的原文件没有被改名保留：${JSON.stringify(renamed)}`);

    const table = modelPriceTable();
    assert.equal(
      table.version,
      MODEL_PRICE_TABLE_VERSION,
      '重建后的表版本号不是 MODEL_PRICE_TABLE_VERSION',
    );
    assert.ok(
      String(table.notice ?? '').includes(backup!) && String(table.notice ?? '').includes('格式版本'),
      `notice 没有写明格式版本不符与原文件的新名字：${table.notice}`,
    );
    assert.equal(
      table.vendors.some((item) => item.id === 'old-vendor'),
      false,
      '重建后的表里还有旧文件的厂商',
    );

    const snapshotVendor = defaultVendors().find((item) => item.id === 'anthropic');
    assert.ok(snapshotVendor, '内置快照里没有 Anthropic');
    const sample = snapshotVendor.models.find(
      (entry) => typeof entry.contextWindow === 'number' && entry.contextWindow > 0,
    );
    assert.ok(sample, '内置快照的 Anthropic 里没有带上下文长度的模型');
    const rebuilt = table.vendors
      .find((item) => item.id === 'anthropic')
      ?.models.find((entry) => entry.model === sample.model);
    assert.ok(rebuilt, `重建后的表里没有快照里的模型 ${sample.model}`);
    assert.ok(
      Number.isInteger(rebuilt.contextWindow) && (rebuilt.contextWindow as number) > 0,
      `重建后的 ${sample.model} 没有带上下文长度：${rebuilt.contextWindow}`,
    );
    assert.equal(rebuilt.contextWindow, sample.contextWindow, `${sample.model} 的上下文长度与快照不一致`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ---------- MODEL-22 ----------

test('[MODEL-22] 写入时与其它厂商的模型重名：报错，错误里有模型名与两个厂商，表保持原样', async () => {
  await withTable(
    'unique',
    (home) =>
      writeTableFile(home, [
        vendor({ id: 'vendor-a', label: '甲厂商', models: [{ model: 'duplicate-model', input: 1, output: 2 }] }),
        vendor({ id: 'vendor-b', label: '乙厂商', models: [{ model: 'other-model', input: 3, output: 4 }] }),
      ]),
    async (env) => {
      const before = await env.get();
      const applied = await env.apply('vendor-b', [{ model: 'duplicate-model', input: 3, output: 4 }]);
      assert.equal(applied.status, 400, JSON.stringify(applied.json));
      const error = String(applied.json.error);
      assert.match(error, /duplicate-model/, `错误里没有模型名：${error}`);
      assert.match(error, /甲厂商|vendor-a/, `错误里没有另一个厂商：${error}`);
      assert.match(error, /乙厂商|vendor-b/, `错误里没有当前厂商：${error}`);
      assert.deepEqual(
        (await env.get()).vendors.find((item) => item.id === 'vendor-b')!.models,
        before.vendors.find((item) => item.id === 'vendor-b')!.models,
        '重名报错后表被改动',
      );
    },
  );
});

// ---------- MODEL-5：上下文长度 ----------

test('[MODEL-5] 表的模型条目带 contextWindow，取不到时没有这个字段', async () => {
  await withTable(
    'context-read',
    (home) =>
      writeTableFile(home, [
        vendor({
          models: [
            { model: 'table-ctx-model-a', input: 3, output: 15, contextWindow: 1_000_000 },
            { model: 'table-ctx-model-b', input: 1, output: 2 },
          ],
        }),
      ]),
    async (env) => {
      const table = await env.get();
      assert.equal(
        modelOf(table, 'test-vendor', 'table-ctx-model-a')?.contextWindow,
        1_000_000,
        '模型条目没有 contextWindow',
      );
      assert.equal(
        modelOf(table, 'test-vendor', 'table-ctx-model-b')?.contextWindow,
        undefined,
        '取不到上下文长度的模型不应凭空有 contextWindow',
      );
    },
  );
});

// ---------- MODEL-6：规则映射上下文长度 ----------

test('[MODEL-6] 规则把一列或转置表的一行映射成上下文长度：1M / 200K tokens / 1,048,576，多个数进 skipped，预览差异含 contextWindow', async () => {
  const html = `<!doctype html><html><body>
    <table id="contexts">
      <thead><tr><th>模型</th><th>输入</th><th>输出</th><th>上下文长度</th></tr></thead>
      <tbody>
        <tr><td>table-ctx-a</td><td>$1 / MTok</td><td>$2 / MTok</td><td>1M</td></tr>
        <tr><td>table-ctx-b</td><td>$1 / MTok</td><td>$2 / MTok</td><td>200K tokens</td></tr>
        <tr><td>table-ctx-c</td><td>$1 / MTok</td><td>$2 / MTok</td><td>1,048,576</td></tr>
        <tr><td>table-ctx-skip</td><td>$1 / MTok</td><td>$2 / MTok</td><td>8000 / 16000</td></tr>
      </tbody>
    </table>
  </body></html>`;
  const transpose = `<!doctype html><html><body>
    <table>
      <tr><td>MODEL</td><td>table-ctx-t1</td><td>table-ctx-t2</td></tr>
      <tr><td>CONTEXT LENGTH</td><td>256K</td><td>2M</td></tr>
      <tr><td>INPUT TOKENS</td><td>$1 / MTok</td><td>$2 / MTok</td></tr>
      <tr><td>OUTPUT TOKENS</td><td>$3 / MTok</td><td>$4 / MTok</td></tr>
    </table>
  </body></html>`;
  await serve(
    {
      '/contexts': { status: 200, body: html },
      '/transpose': { status: 200, body: transpose },
    },
    async (baseUrl) => {
      await withTable(
        'context-refresh',
        (home) =>
          writeTableFile(home, [
            vendor({
              models: [{ model: 'table-ctx-a', input: 1, output: 2, contextWindow: 500 }],
              rules: [
                {
                  type: 'html-table',
                  url: `${baseUrl}/contexts`,
                  table: '#contexts',
                  columns: { model: 0, input: 1, output: 2, contextWindow: 3 },
                },
                {
                  type: 'html-table',
                  url: `${baseUrl}/transpose`,
                  table: 'table',
                  modelRow: 'MODEL',
                  transpose: true,
                  rows: {
                    input: 'INPUT TOKENS',
                    output: 'OUTPUT TOKENS',
                    contextWindow: 'CONTEXT LENGTH',
                  },
                },
              ],
            }),
          ]),
        async (env) => {
          const refreshed = await env.refresh('test-vendor');
          assert.equal(refreshed.status, 200, JSON.stringify(refreshed.json));
          const preview = refreshed.json.preview;
          const byModel = (model: string) => preview.models.find((item) => item.model === model);
          assert.equal(byModel('table-ctx-a')?.contextWindow, 1_000_000, '1M 没有解析成 1000000');
          assert.equal(byModel('table-ctx-b')?.contextWindow, 200_000, '200K tokens 没有解析成 200000');
          assert.equal(byModel('table-ctx-c')?.contextWindow, 1_048_576, '1,048,576 没有原样解析');
          assert.equal(byModel('table-ctx-t1')?.contextWindow, 256_000, '转置表的 CONTEXT LENGTH 行没有取到');
          assert.equal(byModel('table-ctx-t2')?.contextWindow, 2_000_000);
          assert.equal(byModel('table-ctx-t1')?.input, 1, '转置表的单价没有与上下文长度合并到同一模型');
          assert.equal(byModel('table-ctx-t1')?.output, 3);

          const skipped: ModelPriceSkippedRow[] = preview.skipped ?? [];
          const row = skipped.find(
            (item) => (item.text ?? '').includes('8000') && (item.text ?? '').includes('16000'),
          );
          assert.ok(row, `一个单元格两个数且没有标注时没有进 skipped：${JSON.stringify(skipped)}`);
          assert.equal(row!.rule, 1, 'skipped 没有写规则序号');
          assert.equal(
            preview.models.some((item) => item.model === 'table-ctx-skip'),
            false,
            '取不出上下文长度的行进了 models',
          );

          const change = preview.changes.find((item) => item.model === 'table-ctx-a');
          assert.ok(change, `预览没有列出 table-ctx-a 的变化：${JSON.stringify(preview.changes)}`);
          assert.ok(
            change!.fields.includes('contextWindow'),
            `预览差异没有 contextWindow：${JSON.stringify(change!.fields)}`,
          );

          const applied = await env.apply('test-vendor', preview.models);
          assert.equal(applied.status, 200, JSON.stringify(applied.json));
          const saved = await env.get();
          assert.equal(
            modelOf(saved, 'test-vendor', 'table-ctx-a')?.contextWindow,
            1_000_000,
            '确认写入后表里没有上下文长度',
          );
          assert.equal(modelOf(saved, 'test-vendor', 'table-ctx-t1')?.contextWindow, 256_000);
        },
      );
    },
  );
});
