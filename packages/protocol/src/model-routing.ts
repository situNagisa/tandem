// 自动模型路由与分工路由：候选池、打分、计划与确认。

import type { DelegationStrategy } from './base.js'

/** 候选模型的档位：快速（省钱）/ 均衡 / 强力（质量）。 */
export type ModelTier = 'fast' | 'balanced' | 'power';

/** 取向：选执行者/子代理用什么模型。省钱 / 均衡 / 质量优先；关闭 = 不注入取向说明，分工照常（执行者按均衡档）。 */
export type RoutePreference = 'cost' | 'balanced' | 'quality' | 'off';

/** 候选池的一项（账号 › 分组 › 模型），由用户在「设置 → 模型路由」勾选。 */
export interface RouteCandidate {
  profileId: string;
  groupId?: string;
  model: string;
  tier: ModelTier;
}

/** 分工路由的角色：规划者 / 执行者 / 专长执行者 / 审查者。 */
export type RouteRole = 'planner' | 'executor' | 'specialist' | 'reviewer';

/** 任务领域（规则推断；设置里为领域绑定专长模型）。 */
export type RouteDomain = 'ui' | 'backend' | 'test' | 'docs' | 'data' | 'ops' | 'general';

/** 角色或领域绑定到的具体模型（账号 › 分组 › 模型）。 */
export interface RouteAssignment {
  profileId: string;
  groupId?: string;
  model: string;
  /** 绑定时已知的档位；缺省按候选池或价格推断。 */
  tier?: ModelTier;
}

export interface DomainRoute extends RouteAssignment {
  domain: RouteDomain;
  /** 使用专长模型的最低复杂度（0–100）。 */
  minComplexity: number;
  /** 专长说明，例如「前端 UI 强项」。 */
  note?: string;
}

/** 学到的路由偏好：同类任务用户多次改成某个模式后，默认采用。 */
export interface LearnedRoutePreference {
  /** 领域 + 机械动作签名。 */
  key: string;
  domain: RouteDomain;
  mode: TurnRouteMode;
  count: number;
  updatedAt: number;
}

/** 分工前确认策略。 */
export type DivisionConfirm = 'never' | 'expensive' | 'always';

/** 分工路由：规划/执行/审查各自的模型与领域专长策略。 */
export interface DivisionRoutingSettings {
  planner?: RouteAssignment;
  executor?: RouteAssignment;
  reviewer?: RouteAssignment;
  domains?: DomainRoute[];
  /** 复杂度达到该值才进入分工；缺省 55。 */
  planThreshold?: number;
  /** 复杂度达到该值才审查；缺省 65。 */
  reviewThreshold?: number;
  /** 每轮请求花费上限（美元）；达到后停止继续派发/请求。0/缺省为关闭。 */
  costCapUsdPerTurn?: number;
  /** 分工前确认：从不 / 仅贵时 / 总是。缺省 expensive。 */
  confirm?: DivisionConfirm;
  /** 「仅贵时」的预计花费阈值（美元）；缺省 0.05。 */
  confirmOverUsd?: number;
  /** 用户覆盖学到的偏好。 */
  learned?: LearnedRoutePreference[];
}

export interface ModelRoutingSettings {
  candidates: RouteCandidate[];
  preference: RoutePreference;
  /** 可选：用小模型判断难度（一次很小的请求，默认关闭）。 */
  judge?: boolean;
  /** 可选：分工路由配置；模型菜单选「分工」时使用。 */
  division?: DivisionRoutingSettings;
}

/** 本轮路由打分明细（会话提示行 hover 展示）。 */
export interface RouteScores {
  /** 0–100，越高越难。 */
  complexity: number;
  messageChars: number;
  keywords: string[];
  hasImage: boolean;
  contextTokens: number;
  /** 本轮之前已累计的工具调用深度。 */
  toolDepth: number;
  previousFailed: boolean;
  /** 上一轮模型自述不确定。 */
  uncertain: boolean;
  delegation: DelegationStrategy;
  /** 0–1：预算/限流压力。 */
  budgetPressure: number;
  preference: RoutePreference;
  /** 失败升级带来的档位偏移。 */
  tierBias: number;
  simpleSuccesses: number;
  toolFailStreak: number;
  judge?: 'easy' | 'medium' | 'hard';
  escalated?: boolean;
  downgraded?: boolean;
}

export interface ModelRouteDecision {
  profileId: string;
  groupId?: string;
  model: string;
  tier: ModelTier;
  /** 一句话理由，如「简单改名」「连续工具失败，升级一档」。 */
  reason: string;
  scores: RouteScores;
  at: number;
  /** 分工路由：本次请求的角色。自动路由不填。 */
  role?: RouteRole;
  /** 分工路由：本次推断的领域。 */
  domain?: RouteDomain;
  /** 是否由领域专长模型执行。 */
  specialist?: boolean;
  /** 本轮已达到成本上限，本次请求被降级。 */
  costCapped?: boolean;
}

/** 分工路由按角色的用量。 */
export interface RouteRoleUsage {
  calls: number;
  costUsd: number;
  savedUsd: number;
}

/** 自动路由节省统计（对比全程使用最强候选）。 */
export interface AutoRouteSavings {
  savedUsd: number;
  baselineModel: string;
  calls: number;
  /** 分工路由：按角色拆分。 */
  byRole?: Partial<Record<RouteRole, RouteRoleUsage>>;
}

/** 单轮路由模式：单代理 / 整单交执行者 / 多代理协作（由分工×取向与规则得出）。`native` 表示原生回合；路由计划只产生前三者。 */
export type TurnRouteMode = 'direct' | 'cheap' | 'division' | 'native';

/** 发送一条消息时的一次性分工/取向覆盖；输入框选择已直接写入会话，这里只供确认卡「改为单代理」等内部路径使用。 */
export interface TurnRouteOverride {
  delegation?: DelegationStrategy;
  routeBias?: RoutePreference;
}

/** 分工计划卡里的一个子任务（来自规划者的 Task 调用）。 */
export interface DivisionTaskDraft {
  id: string;
  toolUseId: string;
  description: string;
  prompt: string;
  role?: RouteRole;
  domain?: RouteDomain;
  model?: string;
}

/** 分工前确认：计划卡内容。 */
export interface DivisionPlanRequest {
  id: string;
  sessionId: string;
  tasks: DivisionTaskDraft[];
  estimatedCostUsd: number;
  reason: string;
  createdAt: number;
}

export interface DivisionPlanTaskEdit {
  id: string;
  model?: string;
  role?: RouteRole;
  domain?: RouteDomain;
  deleted?: boolean;
}

export interface DivisionPlanDecision {
  action: 'approve' | 'direct' | 'cheap' | 'cancel';
  tasks?: DivisionPlanTaskEdit[];
}

/** 本轮路由计划（服务端规则分类，零模型调用）。 */
export interface RoutePlanInjection {
  /** 段落名，与「系统提示 · N 段」里的叫法一致。 */
  name: string;
  content: string;
}

export interface RoutePlan {
  mode: TurnRouteMode;
  reason: string;
  domain: RouteDomain;
  /** 是否命中领域专长映射。 */
  specialist: boolean;
  /** 本轮取向；`off` 表示不注入取向说明（分工照常）。 */
  bias?: RoutePreference;
  /** 预计执行者/专长模型（用于提示行）。 */
  executorModel?: string;
  specialistModel?: string;
  /**
   * 本轮因路由而注入给模型的文本原文；空/缺省表示没有注入
   * （直接问答的单代理回合不向模型注入任何路由说明）。
   */
  injected?: RoutePlanInjection[];
}
