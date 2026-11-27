// 配额预估与会话交接：策略、状态与剩余轮数。

/** 会话交接策略：询问 / 自动切到备用分组 / 自动等待重置 / 关闭（不暂停）。 */
export type HandoffPolicy = 'ask' | 'switch' | 'wait' | 'off';

export type HandoffReason = 'ratelimit' | 'budget' | 'forecast';

export type HandoffStatus = 'pending' | 'switching' | 'waiting' | 'done' | 'paused' | 'failed';

/** 交接卡上的选择：继续使用当前分组 / 切换 / 等待重置 / 暂停。 */
export type HandoffAction = 'continue' | 'switch' | 'wait' | 'pause';

/** 交接来源/目标（profileId + groupId + 模型 + 展示名）。 */
export interface HandoffPeer {
  profileId: string;
  groupId?: string;
  model?: string;
  label: string;
}

export interface HandoffState {
  id: string;
  reason: HandoffReason;
  status: HandoffStatus;
  createdAt: number;
  from: HandoffPeer;
  /** 可切换的备用分组/模型；没有备用链时缺省，只保留等待/暂停。 */
  target?: HandoffPeer;
  /** 等待策略的预计恢复时间（epoch ms）。 */
  resumeAt?: number;
  /** 切换前保存的检查点 id（可在回退面板查看）。 */
  checkpointId?: string;
  /** 卡片正文，如「muze › codex 额度将尽。继续方式：…」。 */
  message: string;
  via?: 'auto' | 'user';
  resolvedAt?: number;
}

/** 当前会话按最近消耗速度的预估；随 session_updated / 上下文面板下发。 */
export interface QuotaEstimate {
  /** 预计还能跑的轮数（取预算与限流中更紧的一项）。 */
  turnsLeft?: number;
  limitedBy?: 'budget' | 'ratelimit';
  avgCostPerTurn?: number;
  avgTokensPerTurn?: number;
  budget?: {
    ruleId: string;
    label: string;
    percent: number;
    remainingUsd: number;
    resetAt: number;
  };
  key?: {
    remainingRequests?: number;
    remainingTokens?: number;
    resetAt?: number;
    /** 当前分组是否所有 Key 都在冷却。 */
    cooling: boolean;
  };
  updatedAt: number;
}

export interface HandoffSettings {
  policy: HandoffPolicy;
  /** 自动切换策略的默认目标；缺省先用当前分组的备用分组链。 */
  target?: { profileId: string; groupId?: string; model?: string };
}
