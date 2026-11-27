// 便宜直做：整条消息交给执行者子代理，主会话不请求模型，只落一条结果。
import { randomUUID } from 'node:crypto';
import type { ContentBlock, Message } from '@tandem/protocol';
import type { TurnContext } from './context.js';
import { executorTaskPrompt } from '../../model-routing.js';
import { broadcastMessageEnd, broadcastMessageStart } from '../../host/commands.js';
import { CHEAP_TASK_DESCRIPTION } from './notices.js';

export async function runCheapDirect(ctx: TurnContext): Promise<void> {
  const { host, rec, abort } = ctx;
  const plan = ctx.routePlan;
  if (plan?.mode !== 'cheap') return;
  const turnMessage = rec.messages.find((message) => message.id === ctx.turnMessageId);
  const taskText = (turnMessage?.content ?? [])
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim();
  host.setStatus(rec, 'running');
  const prompt = executorTaskPrompt(rec.cwd, taskText);
  const cheapStartedAt = Date.now();
  const sub = await host.runSubagent(
    rec,
    {
      description: taskText !== '' ? taskText.slice(0, 40) : CHEAP_TASK_DESCRIPTION,
      prompt,
      role: 'executor',
      domain: plan.domain,
    },
    abort.signal,
  );
  if (sub.isError) {
    host.appendNotice(rec, `便宜执行失败，改由主模型直接处理：${sub.content}`);
    ctx.routePlan = undefined;
    ctx.mainRole = undefined;
    return;
  }
  const assistant: Message = {
    id: randomUUID(),
    role: 'assistant',
    content: [{ type: 'text', text: sub.content }],
    createdAt: Date.now(),
    durationMs: Math.max(0, Date.now() - cheapStartedAt),
    ...(plan.executorModel ? { model: plan.executorModel } : {}),
  };
  rec.messages.push(assistant);
  broadcastMessageStart(host, rec, assistant);
  broadcastMessageEnd(host, rec, assistant);
  host.store.markDirty(rec.id, true);
  host.broadcastSummary(rec);
  ctx.reason = 'done';
  ctx.loopCompleted = true;
}
