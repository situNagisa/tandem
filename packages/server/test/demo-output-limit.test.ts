// 演示工作区：内置演示模型不在官方模型表里，输出上限来自演示账号的模型能力，
// 发一条消息不应报「上限未知」（MODEL-17 的夹具要求）。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ProfileInput } from '@tandem/protocol';
import { runTurn } from '../src/agent/loop.js';
import { DEMO_GROUP_ID, demoProfileInput } from '../src/demo/manager.js';
import { Host as HostClass } from '../src/host.js';
import { IS_DEBUG_FLAVOR } from '../src/flavor.js';

test('演示工作区：发一条消息不报「上限未知」', { skip: !IS_DEBUG_FLAVOR }, async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-demo-limit-'));
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'tandem-demo-limit-cwd-'));
  const host = new HostClass(undefined, home, { remote: true });
  try {
    const profile = host.profiles.create(demoProfileInput() as ProfileInput);
    const session = await host.createSession({
      cwd,
      profileId: profile.id,
      groupId: DEMO_GROUP_ID,
      model: 'demo-model',
      delegation: 'none',
      title: '演示上限',
    });
    session.messages.push({
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: '你好' }],
      createdAt: Date.now(),
    });
    const result = await runTurn(host, session);
    assert.equal(
      (result.error ?? '').includes('单次输出上限未知'),
      false,
      `演示消息因上限未知失败：${result.error}`,
    );
    assert.equal(result.reason, 'done', result.error);
  } finally {
    await host.shutdown().catch(() => {});
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});
