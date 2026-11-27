// 打码/压缩改写思考文本后，签名与加密数据必须去掉（签名对应原文，改写后上游会拒绝）。
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ContentBlock, Message } from '@tandem/protocol';
import { redactContentBlock } from '../src/redact.js';
import { compactRequestMessages } from '../src/host/compaction.js';

const secret = 'sk-secret-1234567890';

/** 命中密钥的打码函数。 */
function redact(text: string): string {
  return text.split(secret).join('[已隐藏密钥]');
}

test('打码命中思考文本时去掉签名与加密数据', () => {
  const signed: ContentBlock = { type: 'thinking', text: `看到 ${secret}`, signature: 'sig-1' };
  const out = redactContentBlock(signed, redact) as { text: string; signature?: string };
  assert.equal(out.text, '看到 [已隐藏密钥]');
  assert.equal(out.signature, undefined, '文本被改写后签名必须去掉');

  const encrypted: ContentBlock = { type: 'thinking', text: secret, redacted: 'enc-1' };
  const redacted = redactContentBlock(encrypted, redact) as { redacted?: string };
  assert.equal(redacted.redacted, undefined, '文本被改写后加密数据必须去掉');
});

test('打码未命中时思考块原样保留签名', () => {
  const block: ContentBlock = { type: 'thinking', text: '普通思考', signature: 'sig-2', redacted: 'enc-2' };
  const out = redactContentBlock(block, redact);
  assert.equal(out, block);
  assert.equal((out as { signature?: string }).signature, 'sig-2');
  assert.equal((out as { redacted?: string }).redacted, 'enc-2');
});

test('压缩截断思考文本时去掉签名', () => {
  const long = `前缀 ${secret} `.padEnd(6000, '想');
  const messages: Message[] = [
    { id: 'u1', role: 'user', content: [{ type: 'text', text: '你好' }], createdAt: 1 },
    {
      id: 'a1',
      role: 'assistant',
      content: [
        { type: 'thinking', text: long, signature: 'sig-3' },
        { type: 'text', text: '好的' },
      ],
      createdAt: 2,
    },
  ];
  const out = compactRequestMessages(messages, 1000, 0);
  const thinking = out
    .find((message) => message.id === 'a1')
    ?.content.find((block) => block.type === 'thinking') as { text: string; signature?: string } | undefined;
  assert.ok(thinking, '压缩后仍应保留思考块');
  assert.ok(thinking.text.length <= 4000, `思考文本未被截断：${thinking.text.length}`);
  assert.equal(thinking.signature, undefined, '截断后的思考不能保留签名');
});
