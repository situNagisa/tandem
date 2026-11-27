// 原线加载：按链核对摘要、残留删除、读不出文件头 / 内容的处理（TREE-30）。
// 直接调用 conversation 的公开函数，数据全部在临时目录里。
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Message } from '@tandem/protocol';
import { lineFileOf, loadLines, readLineFile, writeLineFile } from '../src/conversation/index.js';

function text(value: string): Message['content'] {
  return [{ type: 'text', text: value }];
}

function message(id: string, role: Message['role'], body: string): Message {
  return { id, role, createdAt: 1, content: text(body) };
}

function summary(id: string, body: string): Message {
  return { ...message(id, 'user', body), summary: true };
}

function at(home: string, sessionId: string, lineId: string): string {
  return lineFileOf(home, sessionId, lineId);
}

test('两条原线的链在重启后保留', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-lines-'));
  try {
    const first = [message('u1', 'user', '第一轮'), message('a1', 'assistant', '第一轮结果')];
    const second = [summary('S1', '第一段摘要'), message('u2', 'user', '第二轮'), message('a2', 'assistant', '第二轮结果')];
    const current = [summary('S2', '第二段摘要'), message('u3', 'user', '第三轮')];
    writeLineFile(home, 's1', { id: 'L1', frozenAt: 1, summaryId: 'S1', upToMessageId: 'a1' }, first);
    writeLineFile(home, 's1', { id: 'L2', frozenAt: 2, summaryId: 'S2', upToMessageId: 'a2' }, second);

    const lines = loadLines(home, 's1', current);
    assert.deepEqual(
      lines.map((line) => line.id),
      ['L1', 'L2'],
    );
    assert.equal(lines[0]!.summaryId, 'S1');
    assert.equal(lines[0]!.messageCount, 2);
    assert.equal(lines[0]!.turnCount, 1);
    assert.equal(lines[1]!.summaryId, 'S2');
    assert.equal(lines[1]!.messageCount, 3);
    assert.equal(lines[1]!.turnCount, 1);
    assert.ok(existsSync(at(home, 's1', 'L1')));
    assert.ok(existsSync(at(home, 's1', 'L2')));

    // 再加载一次结果相同。
    assert.deepEqual(
      loadLines(home, 's1', current).map((line) => line.id),
      ['L1', 'L2'],
    );

    // 撤销最近一次压缩后（线 2 文件删除、当前线以 S1 开头）线 1 仍在。
    rmSync(at(home, 's1', 'L2'));
    const undone = [...second, message('u3', 'user', '第三轮')];
    const afterUndo = loadLines(home, 's1', undone);
    assert.deepEqual(
      afterUndo.map((line) => line.id),
      ['L1'],
    );
    assert.deepEqual(readLineFile(home, 's1', 'L1')?.messages, first);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('摘要不在下一条线里的残留文件被删除', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-lines-'));
  try {
    const first = [message('u1', 'user', '第一轮')];
    const second = [summary('S1', '第一段摘要')];
    writeLineFile(home, 's1', { id: 'L1', frozenAt: 1, summaryId: 'S1', upToMessageId: 'u1' }, first);
    writeLineFile(home, 's1', { id: 'L2', frozenAt: 2, summaryId: 'S2', upToMessageId: 'S1' }, second);
    // 压缩写出线 3 的文件后、原子替换当前线之前被杀：摘要 S3 不在当前线里。
    writeLineFile(home, 's1', { id: 'L3', frozenAt: 3, summaryId: 'S3', upToMessageId: 'S1' }, [
      summary('S2', '第二段摘要'),
    ]);
    const current = [summary('S2', '第二段摘要'), message('u3', 'user', '第三轮')];

    const lines = loadLines(home, 's1', current);
    assert.deepEqual(
      lines.map((line) => line.id),
      ['L1', 'L2'],
      '只剩链上的两条原线',
    );
    assert.ok(!existsSync(at(home, 's1', 'L3')), '残留文件应被删除');
    assert.ok(existsSync(at(home, 's1', 'L1')));
    assert.ok(existsSync(at(home, 's1', 'L2')));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('文件头可读、内容损坏的线仍列出，读取时报错', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-lines-'));
  try {
    const first = [message('u1', 'user', '第一轮')];
    writeLineFile(home, 's1', { id: 'L1', frozenAt: 1, summaryId: 'S1', upToMessageId: 'u1' }, first);
    appendFileSync(at(home, 's1', 'L1'), '{"id":"half"');
    const current = [summary('S1', '第一段摘要')];

    const lines = loadLines(home, 's1', current);
    assert.deepEqual(
      lines.map((line) => line.id),
      ['L1'],
      '内容读不出的线仍按文件头列出',
    );
    assert.throws(
      () => readLineFile(home, 's1', 'L1'),
      (error: Error) =>
        error.message.includes('会话 s1') && error.message.includes('线 L1') && error.message.includes('无法读取'),
    );
    assert.ok(existsSync(at(home, 's1', 'L1')), '内容损坏的原线文件不删除');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('文件头读不出的文件不列出也不删除', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-lines-'));
  try {
    const file = at(home, 's1', 'bad');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '{"line":{"id":"bad"', 'utf8');
    const lines = loadLines(home, 's1', [summary('S1', '第一段摘要')]);
    assert.deepEqual(lines, []);
    assert.ok(existsSync(file), '文件头读不出的文件不删除');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
