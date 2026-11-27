import assert from 'node:assert/strict';
import test from 'node:test';
import type { Message } from '@tandem/protocol';
import { buildPublicShare } from '../src/share/sanitize.js';

test('分享脱敏：引用条目的原文与回复和正文走同一套脱敏', () => {
  const message: Message = {
    id: 'm1',
    role: 'user',
    content: [{ type: 'text', text: '正文 sk-abcdef123456' }],
    quotes: [
      { text: '原文 sk-abcdef123456', reply: '回复 sk-abcdef123456' },
      { text: '只有原文 sk-abcdef123456' },
    ],
    createdAt: 1,
  };
  const share = buildPublicShare({
    shareId: 's1',
    hostName: 'host',
    session: {
      id: 'session',
      title: '分享',
      createdAt: 1,
      updatedAt: 2,
      cwd: '/tmp',
      messages: [message],
    },
    options: { includeToolOutputs: false, hidePaths: false },
    live: false,
  });
  const [shared] = share.messages;
  const json = JSON.stringify(shared);
  assert.ok(!json.includes('sk-abcdef123456'), `分享页仍含明文密钥：${json}`);
  assert.equal(shared?.quotes?.[0]?.text, '原文 [已隐藏密钥]');
  assert.equal(shared?.quotes?.[0]?.reply, '回复 [已隐藏密钥]');
  assert.equal(shared?.quotes?.[1]?.text, '只有原文 [已隐藏密钥]');
  assert.equal(shared?.quotes?.[1]?.reply, undefined);
});

test('分享脱敏：思考签名、加密数据与工具签名不随分享导出', () => {
  const message: Message = {
    id: 'm2',
    role: 'assistant',
    content: [
      { type: 'thinking', text: '想一下', signature: 'sig-abc', redacted: 'enc-abc' },
      { type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'ls' }, thoughtSignature: 'thought-abc' },
      { type: 'text', text: '正文' },
    ],
    createdAt: 1,
  };
  const share = buildPublicShare({
    shareId: 's2',
    hostName: 'host',
    session: { id: 'session', title: '分享', createdAt: 1, updatedAt: 2, cwd: '/tmp', messages: [message] },
    options: { includeToolOutputs: false, hidePaths: false },
    live: false,
  });
  const [shared] = share.messages;
  const json = JSON.stringify(shared);
  for (const secret of ['sig-abc', 'enc-abc', 'thought-abc', 'signature', 'redacted', 'thoughtSignature']) {
    assert.equal(json.includes(secret), false, `分享页仍含只用于回传上游的字段：${secret}`);
  }
  assert.equal(shared?.content[0]?.type, 'thinking');
  assert.equal((shared?.content[0] as { text?: string }).text, '想一下');
  assert.deepEqual((shared?.content[1] as { input?: unknown }).input, { command: 'ls' });
  assert.equal((shared?.content[2] as { text?: string }).text, '正文');
});
