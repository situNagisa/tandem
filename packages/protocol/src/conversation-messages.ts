// 会话消息：内容块、消息、待送达队列与轮次判断函数。

import type { DivisionPlanRequest, ModelRouteDecision, RoutePlan } from './model-routing.js'
import type { Usage } from './model-usage.js'

export type ContentBlock =
  | { type: 'text'; text: string }
  | {
      type: 'thinking';
      text: string;
      /** Anthropic 思考签名：同一轮工具循环与后续轮次都要原样带回上游。 */
      signature?: string;
      /** 加密思考块（redacted_thinking）的原始数据。 */
      redacted?: string;
    }
  | { type: 'image'; mediaType: string; dataBase64: string }
  | {
      type: 'tool_use';
      id: string;
      name: string;
      input: unknown;
      /** Gemini 3 随 tool_calls 下发的 thought_signature，后续请求要原样放回。 */
      thoughtSignature?: string;
    }
  | {
      type: 'tool_result';
      toolUseId: string;
      content: string;
      isError?: boolean;
      /** 分页视图下超大工具输出只下发首尾片段；点“显示全部”按需取完整内容。 */
      truncated?: ToolOutputTruncation;
      /** Task 子代理：本次调用创建的子会话与模型（反馈12#05 客户端按这里的 id 定位子会话）。 */
      subagent?: { id: string; model?: string };
    }
  /** 外部会话里系统注入的上下文（AGENTS.md、skills_instructions 等），前端折叠展示。 */
  | { type: 'context'; kind: string; text: string };

/** 超大工具输出被截断时的元信息（原消息在 Host 侧仍保留全文）。 */
export interface ToolOutputTruncation {
  /** 原始内容字节数。 */
  totalBytes: number;
  /** 省略的字节数。 */
  omittedBytes: number;
}

/** 引用回复：正文里选中的原文，以及针对它写下的回复（留空表示只引用、不回复）。 */
export interface ConversationQuote {
  text: string;
  reply?: string;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: ContentBlock[];
  /** 用户消息附带的引用条目（按添加顺序）：模型侧由服务端拼成「原文 + 对应回复 + 正文」。 */
  quotes?: ConversationQuote[];
  createdAt: number;
  model?: string;
  /** 服务端记录的低调提示（如上游拒绝思考参数），界面以单行灰字展示。 */
  notice?: boolean;
  /** 自动路由切换提示：本轮实际使用的模型与打分明细（hover 展示）。 */
  route?: ModelRouteDecision;
  /** 分工路由：本轮模式、理由与执行者（提示行展示）。 */
  routePlan?: RoutePlan;
  /** 分工前确认卡：待确认的子任务、模型与预计花费。 */
  divisionPlan?: DivisionPlanRequest;
  /** 压缩摘要消息：参与模型请求，但界面不直接展示（由 compaction 提示展开查看）。 */
  summary?: boolean;
  /** 自动/手动压缩后的单行提示，界面可展开查看摘要全文。 */
  compaction?: CompactionNotice;
  usage?: Usage;             // assistant 消息：生成该消息的那次请求的用量与花费（一轮内多次请求各自记在对应消息上）；user 消息：这条输入自身的估算 token 与费用，不计入会话总用量
  /** assistant 消息：从发起该次请求到流式完成（毫秒，含重试等待）。没有该字段的消息不显示耗时。 */
  durationMs?: number;
  /** assistant 消息：首 token 延迟（毫秒）。 */
  ttftMs?: number;
  /** 工具结果消息：执行该批工具的耗时（毫秒，含审批等待）。 */
  toolDurationMs?: number;
  /** 插队消息：'pending-steer' 待送达（气泡下带操作）；'steered' 已送达（显示「已插队」）。 */
  delivery?: 'pending-steer' | 'steered';
  /** 插队消息在送达时并入正在进行的那一轮：轮次条、大纲、会话图不为它新增条目。 */
  inTurn?: true;
}

/** 待送达的插队 / 排队消息（Session.pending 与 WS pending 事件共用）。 */
export interface PendingSend {
  /** 插队条目的 id 与它作为待送达消息出现在对话里的消息 id 相同。 */
  id: string;
  content: ContentBlock[];
  quotes?: ConversationQuote[];
  createdAt: number;
}

export interface PendingSends {
  steer: PendingSend[];
  queued: PendingSend[];
}

export interface CompactionNotice {
  summary: string;           // 摘要全文
  savedTokens: number;       // 压缩节省的估算 token
  keptTurns: number;         // 保留原文的最近轮数
  auto: boolean;             // 自动触发 / 手动压缩
  /** 最近一次压缩的原文备份就是这条提示（服务端按备份文件下发），可查看与撤销。 */
  canUndo?: boolean;
}

/** 轮次统计的消息形状（Message / UiMessage 都满足）。 */
export interface TurnMessageLike {
  role: 'user' | 'assistant';
  summary?: boolean;
  /** 分页缺口占位不参与轮次。 */
  gap?: unknown;
  /** 只有引用条目、没有正文的消息同样算一次用户发言。 */
  quotes?: ConversationQuote[];
  content: Array<{ type: string; text?: string }>;
  /** 插队消息的送达状态（待送达 / 已送达）。 */
  delivery?: 'pending-steer' | 'steered';
  /** 插队消息并入正在进行的那一轮。 */
  inTurn?: true;
}

/**
 * 外部工具（Claude Code / Codex）注入到 user 消息里的系统提示与开发者指令：
 * 以 `<tag>` 开头的注入块、AGENTS.md / skills 指令、Codex 的 "You are Codex…" 基础提示等。
 * 这些内容不是用户发言，按轮聚合（大纲、会话图、最占空间）时不作为一轮（反馈16#05 / R07）。
 */
export function isSystemInjectionText(text: string): boolean {
  const value = text.trim();
  if (!value) return false;
  if (/^<[a-zA-Z][\w:.-]*(?:\s[^>]*)?>/.test(value)) return true;
  if (/^#*\s*AGENTS\.md instructions\b/i.test(value)) return true;
  if (/^You are Codex\b/i.test(value)) return true;
  if (/^<!--\s*CODEGRAPH_START/i.test(value)) return true;
  if (
    /^(?:The following is the Codex agent history|This session is being continued from a previous conversation|Caveat: The messages below were generated)\b/im.test(
      value,
    )
  ) {
    return true;
  }
  return /^\[Request interrupted\b/.test(value);
}

/**
 * 插队消息的轮次口径：待送达的插队消息与并入进行中那一轮的插队消息都不算新一轮。
 * 轮次条、大纲、会话图与上下文面板共用这一个判断。
 */
/**
 * 运行中发送时「只能排队、不插队」的内容：以 / 开头的命令与 #记住 记忆指令。
 * 前端（排队输入与乐观显示）与服务端（send 的排队判定）共用这一个口径，
 * 未识别的 /xxx 也按命令处理，保证两端判断一致。
 */
export function isCommandLikeContent(content: ReadonlyArray<{ type: string; text?: string }>): boolean {
  if (content.length !== 1 || content[0]?.type !== 'text') return false;
  const value = (content[0].text ?? '').trim();
  if (value.startsWith('#记住')) return true;
  return /^\/[A-Za-z0-9_]/.test(value);
}

export function isSteerDelivery(message: TurnMessageLike): boolean {
  return message.delivery === 'pending-steer' || message.inTurn === true;
}

/**
 * 是否是真实用户轮次的开始：纯 tool_result 的 user 消息、压缩摘要、分页缺口、
 * 外部会话注入的系统提示、待送达或并入当前轮的插队消息都不算一轮。
 * 轮次大纲、压缩确认、评测与上下文面板共用这一个口径。
 */
export function isUserTurnMessage(message: TurnMessageLike): boolean {
  if (message.role !== 'user' || message.summary || message.gap) return false;
  if (isSteerDelivery(message)) return false;
  if (message.quotes?.some((quote) => quote.text.trim())) return true;
  return message.content.some(
    (block) =>
      block.type === 'image' ||
      (block.type === 'text' && !!block.text?.trim() && !isSystemInjectionText(block.text)),
  );
}

/** 真实用户轮次数。 */
export function countTurns(messages: readonly TurnMessageLike[]): number {
  let turns = 0;
  for (const message of messages) if (isUserTurnMessage(message)) turns += 1;
  return turns;
}

/** 只保留真实用户轮次的消息。 */
export function userTurnMessages<T extends TurnMessageLike>(messages: readonly T[]): T[] {
  return messages.filter(isUserTurnMessage);
}
