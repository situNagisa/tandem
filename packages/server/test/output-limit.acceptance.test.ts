// 输出上限验收测试（product/features/output-limit.md：MODEL-17…20、CONV-21）。
// 只通过公开入口断言：streamChat / GET /api/models/capabilities / ProfileStore（保存分组）/
// providers/capabilities 的能力函数 / Host + runTurn（agent 循环）。
//
// 待实现者提供（现在都不存在，[MODEL-17] / [MODEL-18] / [MODEL-20] / [CONV-21] 会失败）：
// - ModelCapabilities.maxOutputTokens?: number（账号/分组「手动覆盖模型能力」里的单次输出上限，
//   与自定义单价同处；ProfileGroupInput.modelCapabilities[model].maxOutputTokens）。
// - ModelInfo.maxOutputTokens?: number 与 ModelInfo.maxOutputTokensSource?:
//   'override' | 'provider' | 'official' | 'default'（GET /api/models/capabilities 返回）。
//   'default' = 官方没有给出、用保守默认值；界面据此标注「默认」。
// - providers/capabilities.ts 导出
//   maxOutputTokensFor(kind, model, overrides?, providerMax?):
//     { maxOutputTokens: number; source: 'override' | 'provider' | 'official' | 'default' }
//   优先级：分组/账号覆盖 > 拉取列表里的 max_tokens > 官方最大输出 > 默认值。
//   官方值（2026-11-27 platform.claude.com）：sonnet-5-5=128000、sonnet-4-5=64000、
//   opus-4-1=32000；未知型号的默认值取 4096–32768 内的正整数（source='default'）。
// - StreamRequest.maxOutputTokens?: number：本次请求的单次输出上限。provider 用它作为上游
//   max_tokens（新版 OpenAI 推理模型用 max_completion_tokens），且不随 effort 改写；
//   缺省时才回落到 maxTokens。
// - 两个 provider 收到 400 且错误体提到 max_tokens / max_completion_tokens 超限时：解析
//   `max_tokens: N > M` 里的 M，用 M 重试一次；解析不出 M 时用当前值的一半重试一次；
//   重试仍失败就报错，不再重试（最多一次）。
// - Anthropic 流也把 message_delta.delta.stop_reason 记进 StreamResult.stopReason（'max_tokens'）。
// - agent 循环（runTurn）：stopReason 为 'max_tokens'（OpenAI 为 'length'）时视为输出被截断，
//   本轮 reason='error'；其中（input_json_delta 中途截断的）tool_use 不执行，历史里补一条
//   配对的 isError tool_result，内容含「截断」「未执行」。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ProfileInput } from '@tandem/protocol';
import { Host as HostClass } from '../src/host.js';
import { runTurn } from '../src/agent/loop.js';
import { ProfileStore, effectiveProfile } from '../src/config.js';
import { listModels, streamChat } from '../src/providers/index.js';
import * as capabilities from '../src/providers/capabilities.js';
import { createApp } from '../src/server.js';
import type { StoredProfile } from '../src/types.js';

// ---------- 走查工具 ----------

type ResolvedLimit = {
  maxOutputTokens: number;
  source: 'override' | 'provider' | 'official' | 'default';
};

/** 能力函数不存在时给出可读的失败原因，而不是整份测试文件加载失败。 */
function resolveLimit(
  kind: string,
  model: string,
  overrides?: Record<string, any>,
  providerMax?: number,
): ResolvedLimit {
  const fn = (capabilities as Record<string, any>).maxOutputTokensFor as
    | ((k: string, m: string, o?: Record<string, any>, p?: number) => ResolvedLimit)
    | undefined;
  assert.equal(
    typeof fn,
    'function',
    '待实现：providers/capabilities.ts 的 maxOutputTokensFor(kind, model, overrides?, providerMax?)',
  );
  const out = fn!(kind, model, overrides, providerMax);
  assert.equal(typeof out?.maxOutputTokens, 'number', 'maxOutputTokensFor 应返回 { maxOutputTokens, source }');
  return out;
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

/** 本地回环假上游：记录全部请求体，按路径/次数返回固定响应。 */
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
      const out = respond(entry, captured.length);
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

/** 构造一个 provider 请求；maxTokens 故意用旧循环的常量 8192 做「被忽略」的对照。 */
function request(
  baseUrl: string,
  options: {
    kind?: StoredProfile['kind'];
    model: string;
    effort?: any;
    maxOutputTokens?: number;
    modelCapabilities?: Record<string, any>;
    messages?: any[];
    system?: string;
  },
) {
  const profile = {
    id: 'p-limit',
    name: '输出上限',
    kind: options.kind ?? 'anthropic',
    baseUrl,
    apiKey: 'sk-test',
    models: [options.model],
    defaultModel: options.model,
    createdAt: 1,
    ...(options.modelCapabilities ? { modelCapabilities: options.modelCapabilities } : {}),
  } as unknown as StoredProfile;
  return streamChat({
    profile,
    model: options.model,
    system: options.system ?? 'sys',
    messages: (options.messages ?? [
      { id: 'm1', role: 'user', content: [{ type: 'text', text: 'hi' }], createdAt: 1 },
    ]) as any,
    tools: [],
    blocks: [],
    signal: new AbortController().signal,
    idleTimeoutSec: 30,
    maxTokens: 8192,
    ...(options.maxOutputTokens !== undefined ? { maxOutputTokens: options.maxOutputTokens } : {}),
    ...(options.effort !== undefined ? { effort: options.effort } : {}),
    onRateLimit: () => {},
    onBlockStart: () => {},
    onText: () => {},
    onToolInput: () => {},
  } as any);
}

function tempDir(label: string): string {
  return mkdtempSync(path.join(os.tmpdir(), `tandem-limit-${label}-`));
}

// ---------- MODEL-17 ----------

test('[MODEL-17] 已知型号取官方最大输出；拉取列表的 max_tokens 优先；未知型号用带标记的默认值', async () => {
  // 官方表（Anthropic 文档的 Max output）。
  assert.equal(resolveLimit('anthropic', 'claude-sonnet-5-5').maxOutputTokens, 128_000);
  assert.equal(resolveLimit('anthropic', 'claude-sonnet-5-5').source, 'official');
  assert.equal(resolveLimit('anthropic', 'claude-sonnet-4-5').maxOutputTokens, 64_000);
  assert.equal(resolveLimit('anthropic', 'claude-opus-4-1').maxOutputTokens, 32_000);

  // 拉取模型列表时带上 max_tokens：用上游给的值（覆盖官方表），并标明来源。
  await withUpstream(
    (captured) => {
      assert.equal(captured.path, '/v1/models');
      return {
        status: 200,
        body: JSON.stringify({
          data: [
            { id: 'claude-sonnet-5-5', max_tokens: 64_000 },
            { id: 'claude-opus-4-1', object: 'model' },
          ],
        }),
      };
    },
    async (baseUrl) => {
      const listed = await listModels(
        { kind: 'anthropic', baseUrl, apiKey: 'sk-test' } as any,
      );
      assert.equal(listed.ok, true, listed.error);
      const sonnet = listed.models.find((model) => model.id === 'claude-sonnet-5-5') as any;
      assert.equal(sonnet?.maxOutputTokens, 64_000, '拉取列表带 max_tokens 时应使用该值');
      assert.equal(sonnet?.maxOutputTokensSource, 'provider');
      const opus = listed.models.find((model) => model.id === 'claude-opus-4-1') as any;
      assert.equal(opus?.maxOutputTokens, 32_000, '列表没给 max_tokens 时回落到官方值');
      assert.equal(opus?.maxOutputTokensSource, 'official');
    },
  );

  // 未知型号：给一个保守默认值，并带「这是默认值」的标记。
  const unknown = resolveLimit('anthropic', 'some-unknown-model');
  assert.ok(
    Number.isInteger(unknown.maxOutputTokens) &&
      unknown.maxOutputTokens >= 4096 &&
      unknown.maxOutputTokens <= 32768,
    `未知型号的默认输出上限应在 4096–32768：${unknown.maxOutputTokens}`,
  );
  assert.equal(unknown.source, 'default', '未知型号必须标明是默认值');
});

// ---------- MODEL-17 / MODEL-18：能力接口 ----------

test('[MODEL-17] /api/models/capabilities 返回输出上限与来源；[MODEL-18] 分组覆盖优先', async () => {
  const home = tempDir('route');
  try {
    await withUpstream(
      (captured) => {
        assert.equal(captured.path, '/v1/models');
        return {
          status: 200,
          body: JSON.stringify({
            data: [
              { id: 'claude-sonnet-5-5', max_tokens: 64_000 },
              { id: 'claude-opus-4-1', object: 'model' },
            ],
          }),
        };
      },
      async (baseUrl) => {
        const host = new HostClass(undefined, home, { remote: true });
        const app = await createApp(host);
        try {
          const profile = await host.profiles.create({
            name: '输出上限账号',
            kind: 'anthropic',
            baseUrl,
            apiKey: 'sk-test',
            models: ['claude-sonnet-5-5', 'claude-opus-4-1', 'some-unknown-model'],
            defaultModel: 'claude-sonnet-5-5',
            groups: [
              {
                id: 'g-limit',
                name: '上限分组',
                apiKey: 'sk-group',
                models: ['claude-sonnet-5-5', 'claude-opus-4-1'],
                defaultModel: 'claude-sonnet-5-5',
                modelCapabilities: { 'claude-sonnet-5-5': { maxOutputTokens: 20_000 } },
              },
            ],
          } as ProfileInput);
          const query = async (params: string): Promise<any> => {
            const res = await app.inject({
              method: 'GET',
              url: `/api/models/capabilities?${params}`,
              headers: { authorization: `Bearer ${host.config.token}` },
            });
            assert.equal(res.statusCode, 200, res.body);
            return res.json();
          };

          // 拉取列表带 max_tokens：接口按它返回，来源是 provider。
          const providerValue = await query(
            `profileId=${profile.id}&model=${encodeURIComponent('claude-sonnet-5-5')}`,
          );
          assert.equal(providerValue.maxOutputTokens, 64_000);
          assert.equal(providerValue.maxOutputTokensSource, 'provider');

          // 列表没给：官方值。
          const official = await query(
            `profileId=${profile.id}&model=${encodeURIComponent('claude-opus-4-1')}`,
          );
          assert.equal(official.maxOutputTokens, 32_000);
          assert.equal(official.maxOutputTokensSource, 'official');

          // 未知型号：默认值 + 默认标记。
          const unknown = await query(
            `profileId=${profile.id}&model=${encodeURIComponent('some-unknown-model')}`,
          );
          assert.ok(unknown.maxOutputTokens >= 4096 && unknown.maxOutputTokens <= 32768);
          assert.equal(unknown.maxOutputTokensSource, 'default');

          // 分组覆盖优先于 provider 值。
          const overridden = await query(
            `profileId=${profile.id}&groupId=g-limit&model=${encodeURIComponent('claude-sonnet-5-5')}`,
          );
          assert.equal(overridden.maxOutputTokens, 20_000, '分组覆盖没有在能力接口里生效');
          assert.equal(overridden.maxOutputTokensSource, 'override');

          // 其它分组/未传分组时不受覆盖影响。
          const again = await query(
            `profileId=${profile.id}&model=${encodeURIComponent('claude-sonnet-5-5')}`,
          );
          assert.equal(again.maxOutputTokens, 64_000);
        } finally {
          await app.close();
        }
      },
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ---------- MODEL-18 ----------

test('[MODEL-18] 分组设置的输出上限覆盖默认，保存后读回一致，覆盖值用于新请求', async () => {
  const home = tempDir('group');
  const store = new ProfileStore(home);
  try {
    const profile = store.create({
      name: '输出上限账号',
      kind: 'anthropic',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: 'sk-account',
      models: ['claude-sonnet-5-5'],
      defaultModel: 'claude-sonnet-5-5',
      groups: [
        {
          id: 'g-limit',
          name: '上限分组',
          apiKey: 'sk-group',
          models: ['claude-sonnet-5-5'],
          defaultModel: 'claude-sonnet-5-5',
          modelCapabilities: { 'claude-sonnet-5-5': { maxOutputTokens: 20_000 } },
        },
      ],
    } as ProfileInput);

    // 保存后读回一致（存储结构 + 下发给客户端的公开结构）。
    const stored = store.get(profile.id);
    assert.equal(
      (stored?.groups?.[0]?.modelCapabilities?.['claude-sonnet-5-5'] as any)?.maxOutputTokens,
      20_000,
      '分组 modelCapabilities 里的输出上限没有保存',
    );
    const publicProfile = store.toPublic(stored!) as any;
    assert.equal(
      publicProfile.groups?.[0]?.modelCapabilities?.['claude-sonnet-5-5']?.maxOutputTokens,
      20_000,
      '公开结构里读不到分组的输出上限',
    );

    // 覆盖优先于官方值。
    const effective = effectiveProfile(stored!, 'g-limit');
    const limit = resolveLimit('anthropic', 'claude-sonnet-5-5', effective.modelCapabilities);
    assert.equal(limit.maxOutputTokens, 20_000);
    assert.equal(limit.source, 'override');

    // 覆盖后的新请求用覆盖值（maxTokens 仍是旧循环的 8192，作为被忽略的对照）。
    await withUpstream(
      () => ({ status: 200, body: anthropicOk() }),
      async (baseUrl, captured) => {
        const profileAt = { ...effective, baseUrl } as StoredProfile;
        await streamChat({
          profile: profileAt,
          model: 'claude-sonnet-5-5',
          system: 'sys',
          messages: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: 'hi' }], createdAt: 1 }] as any,
          tools: [],
          blocks: [],
          signal: new AbortController().signal,
          idleTimeoutSec: 30,
          maxTokens: 8192,
          maxOutputTokens: limit.maxOutputTokens,
          effort: 'high',
          onRateLimit: () => {},
          onBlockStart: () => {},
          onText: () => {},
          onToolInput: () => {},
        } as any);
        assert.equal(captured.length, 1);
        assert.equal(captured[0]!.body.max_tokens, 20_000, '覆盖后的请求应使用分组的输出上限');
      },
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ---------- MODEL-20 ----------

test('[MODEL-20] 发给上游的输出上限等于模型上限，与思考档位无关', async () => {
  const adaptive = resolveLimit('anthropic', 'claude-sonnet-5-5');
  assert.equal(adaptive.maxOutputTokens, 128_000);

  // Sonnet 5.5 支持的全部思考档位：同一个 max_tokens。
  const efforts = (capabilities.builtinCapabilities('anthropic', 'claude-sonnet-5-5').efforts ?? []).filter(
    (effort: string) => effort !== 'off',
  );
  assert.ok(efforts.length >= 4, `Sonnet 5.5 的档位不足：${efforts.join(',')}`);
  const sent: number[] = [];
  for (const effort of efforts) {
    await withUpstream(
      () => ({ status: 200, body: anthropicOk() }),
      async (baseUrl, captured) => {
        await request(baseUrl, {
          model: 'claude-sonnet-5-5',
          effort,
          maxOutputTokens: adaptive.maxOutputTokens,
        });
        sent.push(captured[0]!.body.max_tokens);
      },
    );
  }
  assert.deepEqual(
    sent,
    efforts.map(() => 128_000),
    `所有思考档位都应发同一个输出上限：${sent.join(',')}`,
  );

  // 手动 budget 型号：max_tokens = 模型上限（64000），且大于 budget_tokens（max 档 32000）。
  await withUpstream(
    () => ({ status: 200, body: anthropicOk() }),
    async (baseUrl, captured) => {
      await request(baseUrl, {
        model: 'claude-sonnet-4-5',
        effort: 'max',
        maxOutputTokens: resolveLimit('anthropic', 'claude-sonnet-4-5').maxOutputTokens,
      });
      const body = captured[0]!.body;
      assert.equal(body.max_tokens, 64_000);
      assert.equal(body.thinking?.budget_tokens, 32_000);
      assert.ok(body.max_tokens > body.thinking.budget_tokens, 'max_tokens 必须大于 budget_tokens');
    },
  );

  // OpenAI 兼容协议：请求体是 max_tokens；覆盖值 12345。
  const override = { 'compat-model': { maxOutputTokens: 12_345 } };
  const compatLimit = resolveLimit('openai-compatible', 'compat-model', override);
  assert.equal(compatLimit.maxOutputTokens, 12_345);
  assert.equal(compatLimit.source, 'override');
  await withUpstream(
    () => ({ status: 200, body: OPENAI_OK }),
    async (baseUrl, captured) => {
      await request(baseUrl, {
        kind: 'openai-compatible',
        model: 'compat-model',
        maxOutputTokens: compatLimit.maxOutputTokens,
        modelCapabilities: override,
      });
      assert.equal(captured[0]!.path, '/chat/completions');
      assert.equal(captured[0]!.body.max_tokens, 12_345);
    },
  );

  // 新版 OpenAI 推理模型用 max_completion_tokens。
  const gptOverride = { 'gpt-5.2': { maxOutputTokens: 12_345 } };
  await withUpstream(
    () => ({ status: 200, body: OPENAI_OK }),
    async (baseUrl, captured) => {
      await request(baseUrl, {
        kind: 'openai',
        model: 'gpt-5.2',
        maxOutputTokens: resolveLimit('openai', 'gpt-5.2', gptOverride).maxOutputTokens,
        modelCapabilities: gptOverride,
      });
      assert.equal(captured[0]!.body.max_completion_tokens, 12_345);
      assert.equal(captured[0]!.body.max_tokens, undefined);
    },
  );
});

test('[MODEL-20] 上游按最大值拒绝时重试一次，解析不出时减半，再次失败不再重试', async () => {
  // 1) 400 给出 `max_tokens: N > M`：第二次用 M，成功。
  await withUpstream(
    (captured, attempt) => {
      if (attempt === 1) {
        return {
          status: 400,
          body: JSON.stringify({
            type: 'error',
            error: {
              type: 'invalid_request_error',
              message:
                'max_tokens: 128000 > 64000, which is the maximum allowed number of output tokens for claude-sonnet-5-5-20260101',
            },
          }),
        };
      }
      return { status: 200, body: anthropicOk() };
    },
    async (baseUrl, captured) => {
      const result = await request(baseUrl, {
        model: 'claude-sonnet-5-5',
        maxOutputTokens: 128_000,
      });
      assert.equal(captured.length, 2, '应按上游最大值重试一次');
      assert.equal(captured[0]!.body.max_tokens, 128_000);
      assert.equal(captured[1]!.body.max_tokens, 64_000, '第二次应使用上游给出的最大值');
      assert.ok(result, '重试成功后应正常返回');
    },
  );

  // 2) 400 解析不出 M：用当前值的一半重试一次。
  await withUpstream(
    (captured, attempt) => {
      if (attempt === 1) {
        return {
          status: 400,
          body: JSON.stringify({
            type: 'error',
            error: { type: 'invalid_request_error', message: 'max_tokens is too large for this model' },
          }),
        };
      }
      return { status: 200, body: anthropicOk() };
    },
    async (baseUrl, captured) => {
      await request(baseUrl, { model: 'claude-sonnet-5-5', maxOutputTokens: 128_000 });
      assert.equal(captured.length, 2);
      assert.equal(captured[1]!.body.max_tokens, 64_000, '解析不出上限时应把当前值减半重试');
    },
  );

  // 3) 重试仍失败：只重试一次，然后报错。
  await withUpstream(
    () => ({
      status: 400,
      body: JSON.stringify({
        type: 'error',
        error: { type: 'invalid_request_error', message: 'max_tokens: 128000 > 64000, which is the maximum allowed number of output tokens' },
      }),
    }),
    async (baseUrl, captured) => {
      await assert.rejects(
        request(baseUrl, { model: 'claude-sonnet-5-5', maxOutputTokens: 128_000 }),
        /max_tokens|400|output tokens/i,
      );
      assert.equal(captured.length, 2, '最多只重试一次，不能反复请求');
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
      models: ['claude-sonnet-5-5'],
      defaultModel: 'claude-sonnet-5-5',
    } as ProfileInput);
    const session = await host.createSession({
      cwd,
      profileId: profile.id,
      model: 'claude-sonnet-5-5',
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
