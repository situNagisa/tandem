// 模型账号、分组与 Key、余额查询、模型能力。

export type ProviderKind =
  | 'anthropic'          // Anthropic Messages API
  | 'openai'             // OpenAI Chat Completions
  | 'openai-compatible'  // DeepSeek / Qwen / Moonshot / OpenRouter / Ollama 等兼容接口
  | 'gemini'             // Google Gemini (走 OpenAI 兼容端点)
  | 'tandem-gateway'     // 团队自建 Tandem 网关（OpenAI 兼容入口；地址填网关 Host，Key 填网关令牌）
  | 'demo';	              // 内置演示模型：只在演示工作区可用，按剧本流式输出，不发任何网络请求

/** 上下文长度超过 200K 的模型可以选只用 200K（MODEL-26）：模型菜单据此显示这个选择。 */
export interface LongContextChoice {
  /** 这个模型的分段价阈值：提示超过这么多 token 时按更高的价格计费；没有分段价时不带。 */
  threshold?: number;
}

/** 单个模型的能力覆盖；缺省字段按 provider 能力或内置表推断。 */
export interface ModelCapabilities {
  efforts?: ReasoningEffort[];
  /** 各档位在该厂商的原名（如「低 · low」「中 · 8K」），UI 直接显示。 */
  effortLabels?: Partial<Record<ReasoningEffort, string>>;
  /** 未显式选择时模型的官方默认档位（如 Sonnet 5.5 为 high）；缺省表示未知。 */
  defaultEffort?: ReasoningEffort;
  /** 该协议下思考强度是否真的生效的说明（如「经 OpenAI 兼容协议，由中转决定是否生效」）。 */
  effortNote?: string;
  /** 上下文长度：分组里为这个模型设置的值，优先于官方模型表。 */
  contextWindow?: number;
  /** 单次输出上限（思考与回答合计）：分组里为这个模型设置的值，优先于官方模型表。 */
  maxOutputTokens?: number;
}

/** 每百万 token 的单价（美元）。输入/输出必填；缓存读写逐型号收录，缺了就是没有。 */
export interface UnitPrice {
  input: number;
  output: number;
  /** 缓存读（命中）单价。 */
  cacheRead?: number;
  /** 缓存写 5 分钟 TTL 单价。 */
  cacheWrite5m?: number;
  /** 缓存写 1 小时 TTL 单价。 */
  cacheWrite1h?: number;
}

export interface Profile {
  id: string;
  name: string;            // 显示名，如 "公司 Anthropic"、"个人 OpenAI"
  kind: ProviderKind;
  baseUrl?: string;        // 自定义端点
  apiKeyMasked: string;    // 只回传掩码，明文 key 永不下发给客户端
  models: string[];        // 该账号可选模型（无分组时使用）
  defaultModel: string;
  modelCapabilities?: Record<string, ModelCapabilities>; // 手动覆盖模型能力（思考强度/上下文）
  groups?: ProfileGroup[]; // 分组：同一账号（同一服务商/中转站）下多组 key，各自可用模型不同，如 "官方渠道"/"低价渠道"
  /** 余额查询配置；缺省 auto（只识别已知平台）。 */
  balanceQuery?: BalanceQueryConfig;
  /** 最近一次余额查询结果（5 分钟缓存，由工作站用账号 Key 查询）。 */
  balance?: ProfileBalance;
  createdAt: number;
  /** 工作站模式：账号级模型账号所属的工作站账号 id。仅用于主机侧按账号隔离展示，不下发 key。 */
  accountId?: string;
  /** 数据来源：account = 工作站账号级（Key 加密保存在工作站）；缺省 = 主机本地账号（source='host'）。 */
  source?: 'account' | 'host';
}

/** provider 响应头里带回的限流额度；没有该头时缺省，不参与预估。 */
export interface KeyQuota {
  remainingRequests?: number;
  limitRequests?: number;
  remainingTokens?: number;
  limitTokens?: number;
  /** 请求数配额的重置时间（epoch ms）。 */
  resetRequestsAt?: number;
  /** token 配额的重置时间（epoch ms）。 */
  resetTokensAt?: number;
  updatedAt: number;
}

/** 同组多 Key 的调度策略：按顺序优先（failover，默认）或轮询（round_robin）。 */
export type KeyStrategy = 'failover' | 'round_robin';

/** 分组里的一个 Key。明文只存在 Host 的 profiles.json，接口只回掩码与运行状态。 */
export interface ProfileKey {
  id: string;
  label?: string;
  apiKeyMasked: string;
  /** 401/403 后自动置位，需用户在设置里手动启用。 */
  disabled?: boolean;
  /** 冷却截止时间（epoch ms）；429/额度不足/5xx 后指数退避 60s→30min。 */
  cooldownUntil?: number;
  /** 最近一次失败的可读原因。 */
  lastError?: string;
  /** provider 返回的剩余额度/重置时间（用于会话交接预估）。 */
  quota?: KeyQuota;
  /** 最近累计的 429 次数（成功请求不清零，便于排查限流）。 */
  rateLimitHits?: number;
}

export interface ProfileKeyInput { id?: string; label?: string; apiKey?: string; disabled?: boolean }	 // 带 id 不带 apiKey 表示保留原 key；disabled=false 表示手动重新启用

export interface ProfileGroup {
  id: string;
  name: string;
  kind?: ProviderKind;     // 该分组使用的协议；缺省继承账号 kind。同一中转 URL 下不同分组可走不同协议
  apiKeyMasked: string;    // 第一个 Key 的掩码
  keys: ProfileKey[];      // 同组多 Key（按顺序 failover / round_robin）
  keyStrategy?: KeyStrategy;
  baseUrl?: string;        // 缺省用账号 baseUrl
  models: string[];
  defaultModel: string;
  /** 价格倍率：官方价 × 分组倍率；缺省 1。倍率只属于分组。 */
  multiplier?: number;
  /** 分组里按模型设置的自定义单价（优先于官方价，按单价直接计价、不乘分组倍率）。 */
  price?: Record<string, UnitPrice>;
  modelCapabilities?: Record<string, ModelCapabilities>;
  /** 该分组新会话的上下文默认：true=1M，false=200K，缺省跟随模型能力。 */
  longContext?: boolean;
  /** 备用分组链（同一账号内，按顺序）：额度将尽时交接给第一个可用的分组。 */
  fallbackGroupIds?: string[];
  /** 模型映射表：模型名（界面显示的名字）→ 发给上游的模型 id；没收录的模型原样发送。 */
  modelMap?: Record<string, string>;
}

export interface ProfileGroupInput { id?: string; name: string; kind?: ProviderKind; apiKey?: string; /** 单 Key 快捷字段，等价于 apiKeys=[{apiKey}] */ apiKeys?: ProfileKeyInput[]; keyStrategy?: KeyStrategy; baseUrl?: string; models: string[]; defaultModel: string; multiplier?: number; price?: Record<string, UnitPrice>; modelCapabilities?: Record<string, ModelCapabilities>; longContext?: boolean; fallbackGroupIds?: string[]; modelMap?: Record<string, string> }

/** 余额查询平台：auto 按 baseUrl 识别已知平台；none 关闭；custom 用 url/path。 */
export type BalancePlatform =
  | 'auto'
  | 'none'
  | 'openai-billing'
  | 'openai-credit-grants'
  | 'new-api'
  | 'deepseek'
  | 'openrouter'
  | 'moonshot'
  | 'custom';

export interface BalanceQueryConfig {
  platform?: BalancePlatform;
  /** custom：完整查询 URL。 */
  url?: string;
  /** custom：金额在响应 JSON 里的点路径，如 `data.balance`。 */
  path?: string;
  /** custom：币种，缺省从响应 currency 字段读取，再缺省 USD。 */
  currency?: string;
  /** 低于该金额标警告色（与余额同币种）。 */
  threshold?: number;
}

export interface ProfileBalance {
  platform: string;
  /** 查询失败或响应无法解析时没有金额，界面显示「—」并用 error 作 tooltip。 */
  amount?: number;
  currency: string;
  checkedAt: number;
  error?: string;
}

export interface ProfileInput {
  name: string;
  kind: ProviderKind;
  baseUrl?: string;
  balanceQuery?: BalanceQueryConfig;
  apiKey?: string;         // 更新时不传表示不改
  models: string[];
  defaultModel: string;
  modelCapabilities?: Record<string, ModelCapabilities>;
  groups?: ProfileGroupInput[]; // 传入即整体替换；带 id 且不带 apiKey 表示保留原 key
}

export type ReasoningEffort = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

// 拉取模型列表：填 Key 后自动获取可用模型（无需手填）
export interface ListModelsInput { kind: ProviderKind; baseUrl?: string; apiKey?: string; profileId?: string; groupId?: string }	 // apiKey 缺省时用 profileId 已存的 key

export interface ModelInfo {
  id: string; displayName?: string;
  /** 上下文长度；分组没有设置、官方模型表与 LiteLLM 里也没有时不返回。 */
  contextWindow?: number;
  /** 上下文长度的来源：分组里的设置、官方模型表，或 LiteLLM。 */
  contextWindowSource?: 'group' | 'official' | 'litellm';
  /** 不含分组设置时这个模型的上下文长度：官方模型表或 LiteLLM 里的值；两处都没有时不返回。 */
  inheritedContextWindow?: number;
  /** inheritedContextWindow 的来源。 */
  inheritedContextWindowSource?: 'official' | 'litellm';
  efforts?: ReasoningEffort[]; // 该模型支持的思考强度档位；缺省表示未知（客户端按 provider 默认显示）；[] 表示不支持思考
  effortLabels?: Partial<Record<ReasoningEffort, string>>; // 各档位的厂商叫法（中文 + 原名）
  defaultEffort?: ReasoningEffort; // 未显式选择时的官方默认档位
  effortNote?: string; // 该协议下的生效说明（如中转是否透传）
  /** 上下文长度超过 200K 时才有：会话可以选只用 200K。 */
  longContext?: LongContextChoice;
  /** 单次输出上限（思考与回答合计）；分组没有设置、官方模型表与 LiteLLM 里也没有这个模型时不返回。 */
  maxOutputTokens?: number;
  /** 输出上限的来源：分组里的设置、官方模型表、LiteLLM，或全局默认值（MODEL-17）。 */
  maxOutputTokensSource?: 'group' | 'official' | 'litellm' | 'default';
  /** 不含分组设置时这个模型的单次输出上限：官方模型表或 LiteLLM 里的值，或两处都没有公布时的全局默认值；两处都没有这个模型时不返回。 */
  inheritedMaxOutputTokens?: number;
  /** inheritedMaxOutputTokens 的来源。 */
  inheritedMaxOutputTokensSource?: 'official' | 'litellm' | 'default';
}
