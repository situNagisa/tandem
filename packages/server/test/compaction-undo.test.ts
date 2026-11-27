// 压缩提示上的 canUndo 只有一个事实来源：最近一次压缩的原文备份。
// 备份的 noticeId 与提示对不上时，下发给客户端的提示不带 canUndo。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Message, Session, SessionSummary } from '@tandem/protocol';
import type { Host } from '../src/host.js';
import {
  clearCompactionBackup,
  compactionNoticeId,
  withCompactionUndo,
  writeCompactionBackup,
} from '../src/host/compaction.js';
import { toSession, toSessionPaged } from '../src/host/sessions.js';
import type { SessionRecord } from '../src/types.js';

function compactionNotice(id: string): Message {
  return {
    id,
    role: 'assistant',
    createdAt: 2,
    notice: true,
    content: [{ type: 'text', text: '已压缩上下文 · 节省 1.2k tokens' }],
    compaction: { summary: '旧轮摘要', savedTokens: 1200, keptTurns: 1, auto: false },
  };
}

function record(id: string, messages: Message[]): SessionRecord {
  return {
    id,
    title: '压缩',
    cwd: '/tmp',
    profileId: 'p',
    model: 'm',
    permissionMode: 'default',
    status: 'idle',
    createdAt: 1,
    updatedAt: 1,
    usage: { inputTokens: 0, outputTokens: 0 },
    messages,
    todos: [],
    allowedTools: [],
  };
}

function fakeHost(home: string): Host {
  return {
    home,
    toSummary: (rec: SessionRecord) => ({ id: rec.id, title: rec.title }) as SessionSummary,
    pendingOf: () => ({ steer: [], queued: [] }),
  } as unknown as Host;
}

function withHome(run: (home: string) => void): void {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-compact-undo-'));
  try {
    run(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function undoFlags(session: Session): Array<boolean | undefined> {
  return session.messages.map((message) => message.compaction?.canUndo);
}

test('备份的 noticeId 与提示对得上：下发 canUndo 为真', () => {
  withHome((home) => {
    const rec = record('s1', [compactionNotice('notice-1')]);
    writeCompactionBackup(home, rec.id, {
      noticeId: 'notice-1',
      at: 2,
      summary: '旧轮摘要',
      messages: [],
    });
    assert.equal(compactionNoticeId(home, rec.id), 'notice-1');
    assert.deepEqual(undoFlags(toSession(fakeHost(home), rec)), [true]);
    assert.deepEqual(undoFlags(toSessionPaged(fakeHost(home), rec, 10)), [true]);
  });
});

test('备份的 noticeId 与提示对不上：下发 canUndo 为假', () => {
  withHome((home) => {
    const rec = record('s1', [compactionNotice('notice-2')]);
    writeCompactionBackup(home, rec.id, {
      noticeId: 'notice-1',
      at: 2,
      summary: '上一次压缩的摘要',
      messages: [],
    });
    assert.deepEqual(undoFlags(toSession(fakeHost(home), rec)), [undefined]);
    assert.deepEqual(undoFlags(toSessionPaged(fakeHost(home), rec, 10)), [undefined]);
  });
});

test('没有备份：下发 canUndo 为假；消息里残留的旧值也会被去掉', () => {
  withHome((home) => {
    const stale = compactionNotice('notice-1');
    stale.compaction!.canUndo = true;
    const rec = record('s1', [stale]);
    assert.equal(compactionNoticeId(home, rec.id), undefined);
    assert.deepEqual(undoFlags(toSession(fakeHost(home), rec)), [undefined]);

    // 备份被清理后同样不再可撤销。
    writeCompactionBackup(home, rec.id, {
      noticeId: 'notice-1',
      at: 2,
      summary: '旧轮摘要',
      messages: [],
    });
    assert.deepEqual(undoFlags(toSession(fakeHost(home), rec)), [true]);
    clearCompactionBackup(home, rec.id);
    assert.deepEqual(undoFlags(toSession(fakeHost(home), rec)), [undefined]);
  });
});

test('withCompactionUndo 不修改内存里的消息', () => {
  withHome((home) => {
    const notice = compactionNotice('notice-1');
    const messages = [notice];
    const out = withCompactionUndo(home, 's1', messages);
    assert.equal(out[0], notice);
    assert.equal(notice.compaction?.canUndo, undefined);
  });
});
