// 用量与花费：单次请求用量、会话按模型拆分、按天统计行。

import type { ModelPriceInfo } from './model-prices.js'
import type { RouteRole } from './model-routing.js'

export interface Usage {
  inputTokens: number;       // 未命中缓存的输入
  outputTokens: number;
  cacheReadTokens?: number;  // 命中缓存读取（Anthropic cache_read_input_tokens / OpenAI cached_tokens）
  cacheWriteTokens?: number; // 写入缓存总量（Anthropic cache_creation_input_tokens）
  cacheWrite5mTokens?: number; // 其中 5 分钟 TTL 的写入（Anthropic cache_creation.ephemeral_5m_input_tokens）
  cacheWrite1hTokens?: number; // 其中 1 小时 TTL 的写入（Anthropic cache_creation.ephemeral_1h_input_tokens）
  reasoningTokens?: number;  // 输出中的推理 token（OpenAI reasoning_tokens 等，已含在 outputTokens 内）
  costUsd?: number;
  keyId?: string;            // 本轮实际使用的分组 Key id（多 Key 切换后便于统计）
}

/** 会话用量按模型拆分的明细行（用量卡悬停提示）。costUsd 是记账时按当时单价折算的金额，历史不重算。 */
export interface SessionUsageRow {
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
}

/** GET /api/sessions/:id/usage -> SessionUsageBreakdown */
export interface SessionUsageBreakdown {
  /** 按模型汇总（花费从高到低）。 */
  rows: SessionUsageRow[];
  /** 计入会话总量但不在任何消息上的部分（压缩、AI 评审、更早的分页消息等）。 */
  residual: SessionUsageRow;
  total: Usage;
  /** 当前生效单价（每百万 token，已乘分组倍率），按会话当前账号/分组解析。 */
  prices: Record<string, ModelPriceInfo>;
  /** 会话所属账号与分组：有未收录官方价的型号时，用量卡据此跳到该分组的自定义单价编辑处。 */
  profileId?: string;
  groupId?: string;
  /** 整条会话里每个 Key 的调用次数（按 assistant 消息上的 usage.keyId 汇总，与客户端挂载了哪一段无关）。 */
  keys: SessionKeyUsage[];
}

/** 会话里一个 Key 的使用次数。 */
export interface SessionKeyUsage {
  keyId: string;
  calls: number;
}

export interface UsageStatsRow { day: string; hostId: string; profileId: string; model: string; inputTokens: number; outputTokens: number; costUsd: number; turns: number; keyId?: string; groupId?: string; memberId?: string; memberName?: string; /** 分工路由角色。 */ role?: RouteRole; /** 对比最强档估算节省。 */ routeSavedUsd?: number }

// GET /api/usage?from=&to= -> UsageStatsRow[]   （Host 内置常见模型单价表，可在账号上覆盖 price: {input, output} 每百万 token 美元）
// 经网关转发的请求额外带 memberId/memberName：用量页据此显示「按成员」维度，不会重复计数（一条请求只有一行）。
