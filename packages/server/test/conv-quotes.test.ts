import assert from 'node:assert/strict';
import test from 'node:test';
import type { Message } from '@tandem/protocol';
import { applyQuoteText, composeQuotedUserText } from '../src/host/quotes.js';

test('引用回复：每段原文紧跟对应回复，正文在最后', () => {
  const text = composeQuotedUserText(
    [
      { text: '第一段原文', reply: '回复甲' },
      { text: '第二段原文', reply: '回复乙' },
    ],
    '这是正文。',
  );
  assert.equal(text, '> 第一段原文\n\n回复甲\n\n> 第二段原文\n\n回复乙\n\n这是正文。');
});

test('引用回复：留空的条目只有原文，多行原文逐行加引用前缀', () => {
  const text = composeQuotedUserText([{ text: '第一行\n第二行' }], '');
  assert.equal(text, '> 第一行\n> 第二行');
});

test('引用回复：只有正文时与原文一致', () => {
  assert.equal(composeQuotedUserText([], '  正文  '), '正文');
});

test('引用回复：发往模型的消息替换文本块并保留图片', () => {
  const message: Message = {
    id: 'm1',
    role: 'user',
    content: [
      { type: 'text', text: '正文' },
      { type: 'image', mediaType: 'image/png', dataBase64: 'x' },
    ],
    quotes: [{ text: '原文', reply: '回复' }],
    createdAt: 1,
  };
  const [converted] = applyQuoteText([message]);
  assert.deepEqual(converted?.content, [
    { type: 'text', text: '> 原文\n\n回复\n\n正文' },
    { type: 'image', mediaType: 'image/png', dataBase64: 'x' },
  ]);
  // 原始消息（界面与存储）不变。
  assert.equal(message.content[0]?.type === 'text' ? message.content[0].text : '', '正文');
});
