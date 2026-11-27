// 上下文占用与系统提示注入段落。

import type { QuotaEstimate } from './conversation-handoff.js'

// 上下文里最占空间的单条内容（消息或工具结果），供面板点选跳转
export interface ContextTopItem {
  messageId: string;
  role: 'user' | 'assistant';
  kind: 'message' | 'tool_result';
  turn: number;              // 1-based 轮次（纯 tool_result 的 user 消息并入所属轮）
  tokens: number;
  preview: string;           // 单行摘要
  tool?: string;             // tool_result 对应的工具名（能查到才给）
}

// 「最占空间」的一轮：以用户发言为基本单位，展开可看该轮内最大的几项。
export interface ContextTurnItem {
  turn: number;              // 1-based 轮次
  messageId: string;         // 该轮用户消息 id（点整行跳到这一轮）
  tokens: number;            // 该轮在上下文里的总占用（用户消息 + 回复 + 工具结果）
  preview: string;           // 用户发言单行摘要
  items: ContextTopItem[];   // 该轮内最大的几项（工具输出/消息，按 token 降序）
}

// 上下文占用（参考 Claude Code /context）：最近一次请求实际发送给模型的组成估算
export interface ContextBreakdown {
  model: string;
  contextWindow: number;     // 模型上下文上限
  usedTokens: number;        // 最近一次请求的输入总量（含缓存）
  parts: { kind: 'system' | 'tools' | 'mcp' | 'agents' | 'memory' | 'messages' | 'tool_results' | 'free'; tokens: number }[];
  cacheHitRate?: number;     // 本会话累计：cacheRead / (input + cacheRead + cacheWrite)
  /** 最占空间的 10 条消息/工具结果（按 token 降序）。 */
  topItems?: ContextTopItem[];
  /** 最占空间的 10 轮（按 token 降序，以用户发言为基本单位）。 */
  topTurns?: ContextTurnItem[];
  /** 自动压缩触发配置；缺这个字段时不展示提示。 */
  autoCompact?: { enabled: boolean; threshold: number };
  /** 上下文相关提示（如 Haiku 5.5 超过 100K token 的提示按更高价格计费）。 */
  contextNote?: string;
  /** 按当前速度的剩余轮数预估（用量卡/上下文面板共用）。 */
  quota?: QuotaEstimate;
  updatedAt: number;
}

export type InjectionSource = 'builtin' | 'user' | 'project' | 'memory' | 'skill' | 'generated' | 'hook' | 'session';

export interface InjectionSegment {
  id: string;
  name: string;
  source: InjectionSource;
  /** 项目文件/记忆文件等来源路径。 */
  sourcePath?: string;
  /** token 估算（字符数/3.5）。 */
  tokens: number;
  content: string;
}

export interface InjectionChange {
  /** 变化发生在哪条用户消息触发的那一轮之前。 */
  beforeMessageId?: string;
  at: number;
  added: string[];
  removed: string[];
  /** 展示用摘要，如「+记忆 −计划模式」。 */
  summary: string;
}

export interface InjectionSnapshot {
  segments: InjectionSegment[];
  totalTokens: number;
  updatedAt: number;
  /** 本会话发生过的上下文变化（新的在前）。 */
  changes: InjectionChange[];
}

// GET /api/sessions/:id/injections -> InjectionSnapshot
// 变化时通过 WS 推送 { type: 'injections', sessionId, injections }。
