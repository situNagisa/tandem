import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DelegationStrategy, ModelRoutingSettings, RoutePreference } from '@tandem/protocol';
import { MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import type { Host } from '../src/host.js';
import { loadModelPrices } from '../src/model/index.js';
import type { SessionRecord } from '../src/types.js';
import {
  chooseAutoRoute,
  inferRouteDomain,
  learnedKeyFor,
  noteTurnEnd,
  planTurnRoute,
  recentToolInputs,
  routePlanInjection,
  resolveDivisionAssignment,
  routePlanText,
  type RouteSignals,
} from '../src/model-routing.js';
import { normalizeRoutingSettings } from '../src/routing-settings.js';

// 候选的上下文长度与单价只来自 model/ 的唯一入口：载入一份只含这四个型号的官方模型表。
const tableHome = mkdtempSync(path.join(tmpdir(), 'tandem-routing-table-'));
writeFileSync(
  path.join(tableHome, 'model-prices.json'),
  JSON.stringify({
    version: MODEL_PRICE_TABLE_VERSION,
    vendors: [
      {
        id: 'test-vendor',
        label: '测试厂商',
        source: 'https://example.test/pricing',
        rules: [],
        models: [
          { model: 'strong', input: 10, output: 30, maxOutputTokens: 64_000, contextWindow: 200_000 },
          { model: 'cheap', input: 0.1, output: 0.2, maxOutputTokens: 64_000, contextWindow: 200_000 },
          { model: 'kimi', input: 4, output: 12, maxOutputTokens: 64_000, contextWindow: 200_000 },
          { model: 'mid', input: 1, output: 3, maxOutputTokens: 64_000, contextWindow: 200_000 },
        ],
      },
    ],
  }),
);
loadModelPrices(tableHome);

function fakeHost(
  routing: ModelRoutingSettings,
  options: { bias?: RoutePreference; delegation?: DelegationStrategy } = {},
): Host {
  const profile = {
    id: 'p1',
    name: '测试账号',
    kind: 'openai-compatible' as const,
    apiKey: 'k',
    baseUrl: 'http://127.0.0.1:1',
    models: ['strong', 'cheap', 'kimi', 'mid'],
    defaultModel: 'strong',
    createdAt: 0,
  };
  return {
    config: { hostId: 'h', token: 't', modelRouting: routing },
    settings: () => ({}),
    profileFor: (id: string) => (id === 'p1' ? profile : undefined),
    groupFor: () => undefined,
    keyCandidates: () => ({ candidates: [{ profile }] }),
    budgets: {
      status: () => [],
      blockingRule: () => undefined,
    },
    estimateQuota: () => ({}),
    delegationFor: () => options.delegation ?? 'more',
    routeBiasFor: () => options.bias ?? 'balanced',
    delegationPrompt: () => '# 分工：适度（less，默认）',
  } as unknown as Host;
}

function rec(text: string, contextTokens = 0): SessionRecord {
  return {
    id: 's1',
    title: 't',
    cwd: '/tmp',
    profileId: 'p1',
    model: 'strong',
    autoRoute: true,
    permissionMode: 'default',
    status: 'idle',
    createdAt: 0,
    updatedAt: 0,
    usage: { inputTokens: 0, outputTokens: 0 },
    todos: [],
    allowedTools: [],
    messages: [
      {
        id: 'm1',
        role: 'user',
        content: [{ type: 'text', text }],
        createdAt: 0,
      },
    ],
    context: contextTokens
      ? { model: 'strong', contextWindow: 200000, usedTokens: contextTokens, parts: [], updatedAt: 0 }
      : undefined,
  } as unknown as SessionRecord;
}

const routing: ModelRoutingSettings = {
  preference: 'balanced',
  candidates: [
    { profileId: 'p1', model: 'strong', tier: 'power' },
    { profileId: 'p1', model: 'cheap', tier: 'fast' },
    { profileId: 'p1', model: 'kimi', tier: 'balanced' },
    { profileId: 'p1', model: 'mid', tier: 'balanced' },
  ],
  division: {
    planner: { profileId: 'p1', model: 'strong', tier: 'power' },
    executor: { profileId: 'p1', model: 'cheap', tier: 'fast' },
    domains: [
      {
        profileId: 'p1',
        model: 'kimi',
        domain: 'ui',
        minComplexity: 55,
        note: '前端强项',
      },
    ],
    planThreshold: 55,
  },
};

test('偏好设置：没有候选池时仍保存非默认偏好，默认值才视为未启用（R17）', () => {
  assert.equal(
    normalizeRoutingSettings({ candidates: [], preference: 'balanced' }),
    undefined,
    '默认偏好 + 空候选池应视为未配置',
  );
  const cost = normalizeRoutingSettings({ candidates: [], preference: 'cost' });
  assert.equal(cost?.preference, 'cost', '省钱偏好被丢弃');
  assert.equal(cost?.candidates.length, 0);
  const quality = normalizeRoutingSettings({ candidates: [], preference: 'quality', judge: true });
  assert.equal(quality?.preference, 'quality');
  assert.equal(quality?.judge, true, '判断难度开关被丢弃');
});

test('分工设置归一化：保留角色/领域/确认策略，去重非法领域', () => {
  const normalized = normalizeRoutingSettings({
    ...routing,
    division: {
      ...routing.division,
      confirm: 'expensive',
      confirmOverUsd: 0.08,
      learned: [
        { key: 'ops:装依赖,跑命令', domain: 'ops', mode: 'direct', count: 2, updatedAt: 1 },
        { key: 'x', domain: 'nope' as never, mode: 'direct', count: 3, updatedAt: 1 },
      ],
      domains: [
        ...(routing.division?.domains ?? []),
        { profileId: 'p1', model: 'mid', domain: 'ui', minComplexity: 30 },
        { profileId: 'p1', model: 'mid', domain: 'unknown' as never, minComplexity: 30 },
      ],
    },
  });
  assert.ok(normalized?.division);
  assert.equal(normalized?.division?.domains?.length, 1, '重复/非法领域应被去掉');
  assert.equal(normalized?.division?.confirm, 'expensive');
  assert.equal(normalized?.division?.learned?.length, 1);
});

test('领域推断：消息关键词与最近工具路径', () => {
  assert.equal(inferRouteDomain('修一下前端样式和组件布局'), 'ui');
  assert.equal(inferRouteDomain('安装依赖并跑通构建'), 'ops');
  assert.equal(
    inferRouteDomain('看看这个', ['Read src/components/Button.tsx', 'Bash npm test']),
    'ui',
  );
  const r = rec('x');
  r.messages.push({
    id: 'a1',
    role: 'assistant',
    content: [
      {
        type: 'tool_use',
        id: 't1',
        name: 'Read',
        input: { file_path: 'src/pages/Home.tsx' },
      },
    ],
    createdAt: 1,
  } as never);
  assert.match(recentToolInputs(r).join(' '), /Home\.tsx/);
});

test('简单任务零派发：问答/改名/解释都直接做', () => {
  const host = fakeHost(routing);
  const plan = (text: string) => planTurnRoute(host, rec(text), { text });
  assert.equal(plan('解释一下这个函数的作用')?.mode, 'direct');
  assert.equal(plan('把变量 foo 改名为 bar')?.mode, 'direct');
  assert.equal(plan('为什么这里会死锁？')?.mode, 'direct');
});

const complexText =
  '请帮我修复这个页面的前端样式问题，批量修改所有组件的布局与颜色，然后跑一遍 lint 和测试，最后把结果整理出来。';

test('省钱取向：机械任务整单交执行者；均衡取向不整单派发', () => {
  const text = '安装依赖并跑通构建';
  const cost = planTurnRoute(fakeHost(routing, { bias: 'cost' }), rec(text), { text });
  assert.equal(cost?.mode, 'cheap');
  assert.equal(cost?.executorModel, 'cheap');
  const balanced = planTurnRoute(fakeHost(routing), rec(text), { text });
  assert.notEqual(balanced?.mode, 'cheap');
});

test('分工关闭：不规划，任何取向都不派发', () => {
  for (const bias of ['cost', 'balanced', 'quality'] as const) {
    const host = fakeHost(routing, { bias, delegation: 'none' });
    assert.equal(planTurnRoute(host, rec(complexText), { text: complexText }), undefined, bias);
  }
});

test('取向关闭：不注入取向段，分工照常；规划按均衡处理', () => {
  const host = fakeHost(routing, { bias: 'off', delegation: 'more' });
  const off = planTurnRoute(host, rec(complexText, 70_000), { text: complexText });
  assert.equal(off?.bias, 'off');
  assert.equal(off?.mode, 'division');
  const injected = routePlanInjection(host, rec(complexText), off!, complexText);
  const names = injected.map((item) => item.name);
  assert.deepEqual(names, ['分工', '多代理协作 · 本轮']);
  assert.ok(injected.some((item) => item.content.includes('# 分工：')));
  // 取向关闭不等于省钱：机械小任务不会整单交执行者。
  const text = '安装依赖并跑通构建';
  assert.notEqual(planTurnRoute(host, rec(text), { text })?.mode, 'cheap');
});

test('取向均衡：注入分工、规划与取向三段', () => {
  const host = fakeHost(routing, { bias: 'balanced', delegation: 'more' });
  const plan = planTurnRoute(host, rec(complexText, 70_000), { text: complexText });
  const names = routePlanInjection(host, rec(complexText), plan!, complexText).map((item) => item.name);
  assert.deepEqual(names, ['分工', '多代理协作 · 本轮', '取向 · 本轮']);
});

test('旧原生回合仍可展示（历史值）', () => {
  const legacy = { mode: 'native' as const, reason: '旧数据', domain: 'general' as const, specialist: false };
  assert.equal(routePlanText(legacy), '原生（未注入）');
});

test('多步批量任务分工；专长领域命中', () => {
  const division = planTurnRoute(fakeHost(routing), rec(complexText, 70_000), { text: complexText });
  assert.equal(division?.mode, 'division');
  assert.equal(division?.specialist, true);
  assert.equal(division?.specialistModel, 'kimi');
  const modest = planTurnRoute(fakeHost(routing, { delegation: 'less' }), rec(complexText, 70_000), {
    text: complexText,
  });
  assert.equal(modest?.mode, 'division', '适度也会派明显独立的多步任务');
});

test('积极分工拆分行动类任务，适度只派明显独立的多步任务', () => {
  const action =
    '调整设置页所有卡片的内边距、圆角和阴影，让它在手机和桌面上的表现保持一致，改动尽量小，不要动数据逻辑。';
  const more = planTurnRoute(fakeHost(routing, { delegation: 'more' }), rec(action), { text: action });
  assert.equal(more?.mode, 'division');
  assert.match(more?.reason ?? '', /积极分工/);
  const less = planTurnRoute(fakeHost(routing, { delegation: 'less' }), rec(action), { text: action });
  assert.equal(less?.mode, 'direct');
});

test('取向决定未绑定的执行者档位；绑定优先', () => {
  const unbound: ModelRoutingSettings = {
    ...routing,
    division: { ...routing.division, executor: undefined },
  };
  const pick = (settings: ModelRoutingSettings, bias: RoutePreference) =>
    resolveDivisionAssignment(fakeHost(settings), settings, 'executor', 'general', bias)?.candidate.model;
  assert.equal(pick(unbound, 'cost'), 'cheap', '省钱取快速档');
  assert.equal(pick(unbound, 'balanced'), 'mid', '均衡取均衡档中最便宜的');
  assert.equal(pick(unbound, 'quality'), 'strong', '质量优先取强力档');
  assert.equal(pick(routing, 'quality'), 'cheap', '已绑定执行者时不受取向影响');
});

test('学到的偏好：同类任务被改为单代理两次后，默认单代理（即使省钱）', () => {
  const text = '安装依赖并跑通构建';
  const learnedRouting: ModelRoutingSettings = {
    ...routing,
    division: {
      ...routing.division,
      learned: [
        {
          key: learnedKeyFor(text, 'ops'),
          domain: 'ops',
          mode: 'direct',
          count: 2,
          updatedAt: Date.now(),
        },
      ],
    },
  };
  const learned = planTurnRoute(fakeHost(learnedRouting, { bias: 'cost' }), rec(text), { text });
  assert.equal(learned?.mode, 'direct');
  assert.match(learned?.reason ?? '', /同类任务/);
});

test('自动路由：连续 3 轮简单成功后从升级档位回落一档', () => {
  const host = fakeHost(routing);
  const r = rec('简单总结一下');
  r.routeState = {
    tierBias: 1,
    simpleSuccesses: 0,
    toolFailStreak: 0,
    lastFailed: false,
    lastTier: 'balanced',
    lastModel: 'mid',
  };
  const signals = (): RouteSignals => ({
    messageText: '简单总结一下',
    hasImage: false,
    contextTokens: 0,
    previousFailed: false,
    uncertain: false,
    toolDepth: 0,
    delegation: 'more',
    subagent: false,
  });

  const escalated = chooseAutoRoute(host, r, signals());
  assert.equal(escalated?.tier, 'balanced', '回落前应保持升级后的档位');

  noteTurnEnd(r, 'done', 'balanced', false);
  noteTurnEnd(r, 'done', 'balanced', false);
  assert.equal(
    chooseAutoRoute(host, r, signals())?.tier,
    'balanced',
    '连续成功不足 3 轮时不应回落',
  );

  noteTurnEnd(r, 'done', 'balanced', false);
  const downgraded = chooseAutoRoute(host, r, signals());
  assert.equal(downgraded?.tier, 'fast', '连续 3 轮简单成功后应回落一档');
  assert.equal(downgraded?.scores.downgraded, true);
  assert.match(downgraded?.reason ?? '', /回落/);
  assert.equal(r.routeState?.tierBias, 0);
});
