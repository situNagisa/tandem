// 这一步没有工具调用：本轮准备结束。Stop Hook 要求继续时回填反馈并继续本轮（最多两次）。
import { randomUUID } from 'node:crypto';
import type { ContentBlock, Message } from '@tandem/protocol';
import type { TurnContext } from './context.js';
import { looksLikeInvalidJson, noteInvalidOutput } from '../../model-routing.js';
import { broadcastMessageEnd, broadcastMessageStart } from '../../host/commands.js';
import { STOP_HOOK_NO_REASON } from './notices.js';

export async function completeWithoutTools(
  ctx: TurnContext,
  assistant: Message,
): Promise<'continue' | 'break'> {
  noteInvalidAnswer(ctx, assistant);
  if ((await runStopHook(ctx)) === 'continue') return 'continue';
  if (ctx.reason !== 'interrupted') ctx.reason = 'done';
  ctx.loopCompleted = true;
  return 'break';
}

/** 自动路由：回复看起来像残缺的 JSON 时记一次无效输出。 */
function noteInvalidAnswer(ctx: TurnContext, assistant: Message): void {
  if (!ctx.rec.autoRoute) return;
  const answer = assistant.content
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
  if (looksLikeInvalidJson(answer)) {
    noteInvalidOutput(ctx.rec);
    ctx.turnHadToolFailure = true;
  }
}

/** Stop hook：exit 2 / decision=block 时把 stderr 回填给模型并继续（最多两次）。 */
async function runStopHook(ctx: TurnContext): Promise<'continue' | 'pass'> {
  const { host, rec, abort } = ctx;
  if (ctx.reason === 'interrupted' || abort.signal.aborted) return 'pass';
  const stop = await host.runHooks(rec, ctx.hookEntries, 'Stop', {
    stopHookActive: ctx.stopHookAttempts > 0,
    signal: abort.signal,
  });
  if (!stop.blocked || ctx.stopHookAttempts >= 2) return 'pass';
  ctx.stopHookAttempts++;
  const feedback: Message = {
    id: randomUUID(),
    role: 'user',
    content: [
      {
        type: 'text',
        text: ctx.redact(
          `[Stop Hook 反馈] 用户配置的 Hook 要求继续处理：\n${
            stop.feedback.join('\n\n') !== '' ? stop.feedback.join('\n\n') : STOP_HOOK_NO_REASON
          }`,
        ),
      },
    ],
    createdAt: Date.now(),
  };
  rec.messages.push(feedback);
  broadcastMessageStart(host, rec, feedback);
  broadcastMessageEnd(host, rec, feedback);
  host.store.markDirty(rec.id, true);
  host.broadcastSummary(rec);
  return 'continue';
}
