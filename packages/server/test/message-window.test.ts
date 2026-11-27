import test from 'node:test';
import assert from 'node:assert/strict';
import type { Host } from '../src/host.js';
import type { SessionRecord } from '../src/types.js';
import { messagePage } from '../src/host/sessions.js';
import type { Message } from '@tandem/protocol';

const host = {} as unknown as Host;

const message = (id: string, role: 'user' | 'assistant' = 'user'): Message => ({
  id,
  role,
  createdAt: 1,
  content: [{ type: 'text', text: id }],
});

function record(messages: Message[]): SessionRecord {
  return {
    id: 's1',
    title: 't',
    cwd: '/tmp',
    profileId: 'p1',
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

const six = () => ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'].map((id) => message(id));

test('after：取该消息之后的 limit 条，hasLater/nextMessageId 正确', () => {
  const page = messagePage(host, record(six()), { afterId: 'm2', limit: 2 });
  assert.deepEqual(page.messages.map((m) => m.id), ['m3', 'm4']);
  assert.equal(page.hasEarlier, true);
  assert.equal(page.hasLater, true);
  assert.equal(page.nextMessageId, 'm5');
  assert.equal(page.lastMessageId, 'm4');
  assert.equal(page.totalMessages, 6);
  assert.equal(page.firstMessageTurnId, 'm3');
});

test('after：取到末尾时 hasLater 为假、没有 nextMessageId', () => {
  const page = messagePage(host, record(six()), { afterId: 'm4', limit: 10 });
  assert.deepEqual(page.messages.map((m) => m.id), ['m5', 'm6']);
  assert.equal(page.hasLater, false);
  assert.equal(page.nextMessageId, undefined);
});

test('after：消息不在线上时报错，错误里带会话与消息 id', () => {
  assert.throws(
    () => messagePage(host, record(six()), { afterId: 'nope', limit: 2 }),
    (error: Error) => error.message.includes('s1') && error.message.includes('nope'),
  );
});

test('countAfter：只给计数，不返回消息', () => {
  const page = messagePage(host, record(six()), { countAfterId: 'm3' });
  assert.deepEqual(page.messages, []);
  assert.equal(page.countAfter, 4);
  assert.equal(page.totalMessages, 6);
  assert.equal(page.hasEarlier, true);
  assert.equal(page.hasLater, true);
});

test('countAfter：最后一条为 1；第一条为整条线', () => {
  assert.equal(messagePage(host, record(six()), { countAfterId: 'm6' }).countAfter, 1);
  assert.equal(messagePage(host, record(six()), { countAfterId: 'm1' }).countAfter, 6);
});

test('countAfter：消息不在线上时报错', () => {
  assert.throws(
    () => messagePage(host, record(six()), { countAfterId: 'nope' }),
    (error: Error) => error.message.includes('s1') && error.message.includes('nope'),
  );
});

test('after 与 around 的 firstMessageTurnId 都按本页第一条消息所在的轮给', () => {
  const messages = [message('u1'), message('a1', 'assistant'), message('u2'), message('a2', 'assistant')];
  const page = messagePage(host, record(messages), { afterId: 'a1', limit: 2 });
  assert.deepEqual(page.messages.map((m) => m.id), ['u2', 'a2']);
  assert.equal(page.firstMessageTurnId, 'u2');
});
