import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONTEXT_SETTINGS } from '@tandem/protocol';
import { autoCompactDue, autoCompactTriggerTokens } from '../src/context.js';
import { subagentListing } from '../src/agent/prompt.js';

test('上下文分类：自定义 agents 从系统提示里拆出，单独成项且不重复计数（反馈13#05）', async () => {
  const { estimateBreakdown } = await import('../src/context.js');
  const { estimateTokens } = await import('../src/util/tokens.js');
  const agents = [
    { name: 'explore', description: '只读探索代码结构' },
    { name: 'reviewer', description: '审阅改动并给出行级建议' },
  ];
  const listing = subagentListing(agents);
  const system = `# 工作方式\n${'- Task：派发子代理。\n'}${listing}`;
  const withAgents = estimateBreakdown({
    model: 'gpt-4o',
    system,
    tools: [],
    messages: [],
    cwd: '/tmp',
    agents,
  });
  const legacy = estimateBreakdown({
    model: 'gpt-4o',
    system,
    tools: [],
    messages: [],
    cwd: '/tmp',
  });
  const agentPart = withAgents.parts.find((part) => part.kind === 'agents');
  assert.equal(agentPart?.tokens, estimateTokens(listing));
  const systemWith = withAgents.parts.find((part) => part.kind === 'system')!.tokens;
  const systemLegacy = legacy.parts.find((part) => part.kind === 'system')!.tokens;
  assert.equal(systemWith, Math.max(0, systemLegacy - estimateTokens(listing)));
  assert.equal(withAgents.parts.find((part) => part.kind === 'agents')!.tokens > 0, true);
  assert.equal(withAgents.usedTokens, legacy.usedTokens, '拆分 agents 不应改变总占用');
});

const settings = { ...DEFAULT_CONTEXT_SETTINGS, autoCompactThreshold: 0.5 };

test('自动压缩：估算偏低时用上一次实际占用触发（中文长会话）', () => {
  // 复现：18k 窗口、50% 阈值；字符估算只有 5k，但上一轮真实输入 11.7k。
  assert.equal(autoCompactTriggerTokens(18000, settings), 9000);
  assert.equal(autoCompactDue(5000, undefined, 18000, settings), false);
  assert.equal(autoCompactDue(5000, 11754, 18000, settings), true);
});

test('自动压缩：压缩后不再用旧基线重复触发', () => {
  assert.equal(autoCompactDue(5000, undefined, 18000, settings), false);
});

test('自动压缩：本轮估算已达到阈值时触发', () => {
  assert.equal(autoCompactDue(9000, undefined, 18000, settings), true);
});

test('最占空间按用户轮次聚合：该轮总量 + 轮内最大项（反馈8#10）', async () => {
  const { estimateBreakdown } = await import('../src/context.js');
  const { estimateMessagesTokens } = await import('../src/util/tokens.js');
  const messages = [
    {
      id: 'u1',
      role: 'user' as const,
      createdAt: 1,
      content: [{ type: 'text' as const, text: '第一轮：读一下这个文件' }],
    },
    {
      id: 'a1',
      role: 'assistant' as const,
      createdAt: 2,
      content: [
        { type: 'text' as const, text: '我先读文件。' },
        { type: 'tool_use' as const, id: 'tu1', name: 'Read', input: { file_path: 'src/long.ts' } },
      ],
    },
    {
      id: 'u2',
      role: 'user' as const,
      createdAt: 3,
      content: [
        { type: 'tool_result' as const, toolUseId: 'tu1', content: 'x'.repeat(700) },
      ],
    },
    {
      id: 'a2',
      role: 'assistant' as const,
      createdAt: 4,
      content: [{ type: 'text' as const, text: '读完了，文件很长。' }],
    },
    {
      id: 'u3',
      role: 'user' as const,
      createdAt: 5,
      content: [{ type: 'text' as const, text: '第二轮：继续' }],
    },
    {
      id: 'a3',
      role: 'assistant' as const,
      createdAt: 6,
      content: [{ type: 'text' as const, text: '好的。' }],
    },
  ];
  const result = estimateBreakdown({
    model: 'gpt-4o',
    system: '',
    tools: [],
    messages,
    cwd: '/tmp',
  });
  assert.equal(result.topTurns?.length, 2);
  const [first, second] = result.topTurns!;
  assert.equal(first!.turn, 1);
  assert.equal(first!.messageId, 'u1');
  assert.equal(first!.preview, '第一轮：读一下这个文件');
  assert.equal(first!.tokens, estimateMessagesTokens(messages.slice(0, 4)));
  assert.equal(second!.turn, 2);
  assert.equal(second!.tokens, estimateMessagesTokens(messages.slice(4)));
  assert.ok(
    first!.tokens > second!.tokens,
    `第一轮应更占空间：${first!.tokens} vs ${second!.tokens}`,
  );
  // 二级明细包含该轮的工具输出与消息，并按 token 降序。
  assert.ok(first!.items.some((item) => item.kind === 'tool_result' && item.tool === 'Read'));
  const tokens = first!.items.map((item) => item.tokens);
  assert.deepEqual(tokens, [...tokens].sort((a, b) => b - a));
  // 纯 tool_result 的 user 消息不能另起一轮。
  assert.equal(result.topTurns!.every((turn) => turn.messageId.startsWith('u')), true);
  assert.equal(result.topTurns!.filter((turn) => turn.turn === 1).length, 1);
});

test('「最占空间」不把外部会话注入当成用户轮（反馈16#05 / R07）', async () => {
  const { estimateBreakdown } = await import('../src/context.js');
  const messages = [
    {
      id: 'i1',
      role: 'user' as const,
      createdAt: 1,
      content: [{ type: 'text' as const, text: 'You are Codex, an agent based on GPT-6. You and the user share one workspace.' }],
    },
    {
      id: 'i2',
      role: 'user' as const,
      createdAt: 2,
      content: [{ type: 'text' as const, text: '<multi_agent_role>You are `/root`, the primary agent.' }],
    },
    {
      id: 'u1',
      role: 'user' as const,
      createdAt: 3,
      content: [{ type: 'text' as const, text: '真实第一轮：检查构建' }],
    },
    {
      id: 'a1',
      role: 'assistant' as const,
      createdAt: 4,
      content: [{ type: 'text' as const, text: '构建正常。' }],
    },
    {
      id: 'i3',
      role: 'user' as const,
      createdAt: 5,
      content: [{ type: 'text' as const, text: '# AGENTS.md instructions for /repo\n<INSTRUCTIONS>使用 pnpm。</INSTRUCTIONS>' }],
    },
    {
      id: 'u2',
      role: 'user' as const,
      createdAt: 6,
      content: [{ type: 'text' as const, text: '真实第二轮：继续' }],
    },
  ];
  const result = estimateBreakdown({
    model: 'gpt-4o',
    system: '',
    tools: [],
    messages,
    cwd: '/tmp',
  });
  assert.equal(result.topTurns?.length, 2);
  assert.deepEqual(result.topTurns?.map((turn) => turn.messageId), ['u1', 'u2']);
  assert.equal(result.topTurns?.some((turn) => /You are Codex|multi_agent_role|AGENTS\.md/.test(turn.preview)), false);
});

test('上下文分母与压缩阈值随会话 200K/1M 选择变化', async () => {
  const { contextWindowForModel, estimateBreakdown } = await import('../src/context.js');
  assert.equal(contextWindowForModel('claude-sonnet-5-5', 'anthropic'), 1_000_000);
  assert.equal(contextWindowForModel('claude-sonnet-5-5', 'anthropic', undefined, false), 200_000);
  assert.equal(contextWindowForModel('claude-sonnet-4-6', 'anthropic'), 200_000);
  assert.equal(contextWindowForModel('claude-sonnet-4-6', 'anthropic', undefined, true), 1_000_000);
  assert.equal(contextWindowForModel('claude-sonnet-4-5', 'anthropic', undefined, true), 200_000);
  assert.equal(contextWindowForModel('gpt-5.2', 'openai', undefined, true), 400_000);

  const base = { model: 'claude-sonnet-5-5', system: 'sys', tools: [], messages: [], cwd: '/tmp' };
  const large = estimateBreakdown({ ...base, providerKind: 'anthropic' as const });
  const small = estimateBreakdown({ ...base, providerKind: 'anthropic' as const, longContext: false });
  assert.equal(large.contextWindow, 1_000_000);
  assert.equal(small.contextWindow, 200_000);
  assert.equal(
    small.parts.find((part) => part.kind === 'free')!.tokens,
    Math.max(0, 200_000 - small.usedTokens),
  );
});

test('Haiku 5.5 的上下文提示随上下文快照下发', async () => {
  const { estimateBreakdown } = await import('../src/context.js');
  const value = estimateBreakdown({
    model: 'claude-haiku-5-5',
    system: 'sys',
    tools: [],
    messages: [],
    cwd: '/tmp',
    providerKind: 'anthropic',
  });
  assert.match(value.contextNote ?? '', /100K/);
});

test('只有引用条目的用户消息算一轮开头（CONV-5）', async () => {
  const { turnsOf } = await import('../src/conversation/index.js');
  const withQuotes = {
    id: 'm1',
    role: 'user',
    content: [],
    quotes: [{ text: '选中的原文' }],
    createdAt: 1,
  } as unknown as import('@tandem/protocol').Message;
  assert.equal(turnsOf([withQuotes]).length, 1);
  const emptyQuotes = { ...withQuotes, quotes: [] } as unknown as import('@tandem/protocol').Message;
  assert.equal(turnsOf([emptyQuotes]).length, 0, '没有正文也没有引用条目时不算一轮');
});
