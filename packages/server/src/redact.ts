// Secret 打码：工具输出、Hook 反馈、模型请求与消息广播前的统一文本处理。
import type { ContentBlock, Message } from '@tandem/protocol';

export type Redactor = (text: string) => string;

function redactUnknown(value: unknown, redact: Redactor): unknown {
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map((item) => redactUnknown(item, redact));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = redactUnknown(item, redact);
    }
    return out;
  }
  return value;
}

export function redactContentBlock(block: ContentBlock, redact: Redactor): ContentBlock {
  switch (block.type) {
    case 'text':
    case 'context':
      return { ...block, text: redact(block.text) };
    case 'thinking': {
      const text = redact(block.text);
      // 签名对应思考原文；文本被改写后签名不再有效，去掉凭证让它不被带回上游（CONV-24）。
      return text === block.text ? block : { type: 'thinking', text };
    }
    case 'tool_result':
      return { ...block, content: redact(block.content) };
    case 'tool_use':
      return { ...block, input: redactUnknown(block.input, redact) };
    default:
      return block;
  }
}

/** 复制消息并打码所有文本/工具入参与结果；图片块原样保留。 */
export function redactMessages(messages: Message[], redact: Redactor): Message[] {
  return messages.map((message) => ({
    ...message,
    content: message.content.map((block) => redactContentBlock(block, redact)),
  }));
}

/** 只用于回传上游的字段（思考签名、加密数据、工具签名）对客户端没有意义，发给客户端前剥掉。 */
export function stripContentCredentials(block: ContentBlock): ContentBlock {
  if (block.type === 'thinking') {
    if (block.signature === undefined && block.redacted === undefined) return block;
    return { type: 'thinking', text: block.text };
  }
  if (block.type === 'tool_use' && block.thoughtSignature !== undefined) {
    return { type: 'tool_use', id: block.id, name: block.name, input: block.input };
  }
  return block;
}

/** 副本形式：不改动落盘与发往上游的消息。 */
export function stripMessageCredentials(message: Message): Message {
  let changed = false;
  const content = message.content.map((block) => {
    const next = stripContentCredentials(block);
    if (next !== block) changed = true;
    return next;
  });
  return changed ? { ...message, content } : message;
}

export function stripMessagesCredentials(messages: Message[]): Message[] {
  return messages.map((message) => stripMessageCredentials(message));
}

export function stripSessionCredentials<T extends { messages: Message[] }>(session: T): T {
  return { ...session, messages: stripMessagesCredentials(session.messages) };
}
