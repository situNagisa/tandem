// 传输层：主机经隧道代理模型请求的输入与流式事件。

import type { ContentBlock, Message } from './conversation-messages.js'
import type { ModelEffortLevel } from './model.js'
import type { Usage } from './model-usage.js'

/** 主机经隧道代理一次模型请求：只带 profileId/分组/模型与消息，不带 Key。 */
export interface WorkspaceModelProxyInput {
  accountId: string;
  profileId: string;
  groupId?: string;
  model: string;
  system: string;
  messages: Message[];
  tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
  maxTokens: number;
  /** 主机按模型能力解析的单次输出上限；缺省回落到 maxTokens（MODEL-20）。 */
  maxOutputTokens?: number;
  effort?: ModelEffortLevel;
  /** 上游模型列表接口声明的档位列表；预设与官方模型表都没有档位时，会话选的档位在它里面才发送。 */
  upstreamEfforts?: ModelEffortLevel[];
  /** 会话选了 1M 上下文：provider 按型号能力决定是否加 beta 头（原生 1M 不需要）。 */
  longContext?: boolean;
  idleTimeoutSec?: number;
  /** 用户选择「继续使用当前分组」/关闭交接：冷却中的 Key 也直接试一次。 */
  includeCoolingKeys?: boolean;
}

/** 工作站回到主机的流式事件（NDJSON，一行一个）。 */
export type WorkspaceModelProxyEvent =
  | { type: 'block_start'; index: number; block: ContentBlock }
  /** 块结束后才到达、只需主机保留的字段（思考签名/加密数据、工具签名）；前端不展示。 */
  | { type: 'block_final'; index: number; signature?: string; redacted?: string; thoughtSignature?: string }
  | { type: 'text'; index: number; text: string }
  | { type: 'tool_input'; index: number; partialJson: string }
  | { type: 'rate_limit'; info: Record<string, unknown>; keyId?: string }
  | { type: 'effort_dropped'; detail?: string }
  | { type: 'done'; usage: Usage; stopReason?: string; maxTokens?: number; limitCorrected?: number; keyId?: string; costUsd?: number }
  | { type: 'error'; message: string };
