// 执行权限：审批请求、权限规则与建议、Hooks、计划模式。

export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions';

export interface PermissionRequest {
  id: string;
  sessionId: string;
  toolUseId: string;
  toolName: string;
  input: unknown;
  description: string;     // 人类可读描述，如 "运行命令: npm test"
  depth?: number;          // 冒泡来源层级：1 子代理 / 2 孙代理；主会话请求不填
  sourceTitle?: string;    // 冒泡来源会话标题，用于审批卡标注
  /** 从审批历史学到的建议：同类请求已多次批准时，客户端可在「总是允许」旁提供一键规则。 */
  learned?: { pattern: string; allows: number; project: string };
  /** 命令沙箱/网络白名单触发审批时的说明（写工作目录之外、受保护路径、非白名单主机等）。 */
  sandbox?: PermissionSandboxNotice;
  /** 演示工作区产生的审批，清除演示数据时一并移除。 */
  demo?: boolean;
}

/** 沙箱/网络策略导致转审批的原因；客户端在审批卡上单独高亮显示。 */
export interface PermissionSandboxNotice {
  kind: 'write-outside' | 'protected' | 'network' | 'network-offline' | 'unknown-write';
  reason: string;
  /** 触发路径（写入类）或主机名（联网类）。 */
  target?: string;
  /** 联网类：涉及的主机列表；「总是允许」时会加入网络白名单。 */
  hosts?: string[];
}

// ExitPlanMode 的决策语义：allow_always = 批准并自动接受编辑（acceptEdits）；
// allow = 批准但逐个询问（default）；deny 可带 reason（用户要求继续完善计划）。
export type PermissionDecision = 'allow' | 'allow_always' | 'deny';

export type HookEvent = 'PreToolUse' | 'PostToolUse' | 'UserPromptSubmit' | 'Stop' | 'SessionStart';

/** tandem 可编辑；其余三个来自 Claude Code 的只读配置。 */
export type HookSource = 'tandem' | 'claude-user' | 'claude-project' | 'claude-project-local';

export interface HookEntry {
  id: string;
  event: HookEvent;
  matcher?: string;          // 工具名正则，可用 | 分隔；留空匹配全部
  command: string;
  timeout?: number;          // 秒，默认 60
  source: HookSource;
}

export interface HookSourceInfo {
  source: HookSource;
  path: string;
  readOnly: boolean;
  exists: boolean;
}

export interface HookSettings {
  cwd?: string;
  entries: HookEntry[];
  sources: HookSourceInfo[];
  hasProjectHooks: boolean;
  /** 项目目录 hooks 需先信任才会执行；信任列表存 ~/.tandem/hooks-trust.json。 */
  projectTrusted: boolean;
}

/** Hook 执行记录：客户端只在 blocked / !ok 时以灰色单行展示。 */
export interface HookEventNotice {
  sessionId: string;
  event: HookEvent;
  name: string;              // 命令名（如 lint.sh）
  ok: boolean;               // 命令是否正常退出（decision=block 仍算 ok）
  durationMs: number;
  blocked?: boolean;
  message?: string;          // stderr / JSON reason / 超时信息
}

export interface SessionPlan {
  content: string;           // markdown
  createdAt: number;
  status: 'pending' | 'approved' | 'rejected';
  approvalMode?: 'acceptEdits' | 'default';
}

export interface PermissionRule {
  tool: string;
  pattern?: string;         // Bash 为命令前缀通配，如 "npm test*"；文件工具为相对 glob、绝对路径或 ~/目录（按目录前缀匹配）；browser_* 为域名模式，如 "192.168.*"
  action: 'allow' | 'ask' | 'deny';
  project?: string;         // 可选：绝对路径，仅对该项目（含子目录）生效；缺省为全局
}

// tool 支持 * 通配（如 browser_*）。浏览器工具还有一道硬边界：域名必须在本机地址或设置 → 浏览器的允许列表内。
// GET /api/permissions -> PermissionRule[]   PUT /api/permissions PermissionRule[]   优先级 deny > ask > allow

/** 从审批历史生成的建议规则；危险命令只会建议「询问」，不会建议自动允许。 */
export interface PermissionSuggestion {
  id: string;
  tool: string;
  pattern: string;
  action: 'allow' | 'ask';
  project: string;          // 绝对路径
  projectName: string;
  allows: number;
  denies: number;
  reason: string;
  dangerous?: string;       // 命中的危险模式说明
}

/** 权限页顶部统计与建议。 */
export interface PermissionInsights {
  stats: { days: number; prompts: number; autoHandled: number };
  suggestions: PermissionSuggestion[];
}

/** 自然语言生成的结构化规则草稿（需用户确认后才保存）。 */
export interface PermissionRuleDraft {
  rule: PermissionRule;
  explanation: string;
}

// GET  /api/permissions/insights -> PermissionInsights
// POST /api/permissions/suggestions/:id/adopt -> PermissionRule[]（采纳建议）
// DELETE /api/permissions/suggestions/:id -> { ok }（忽略建议）
// POST /api/permissions/rules { rule } -> PermissionRule[]（确认草稿后保存单条规则）
// POST /api/permissions/draft { sessionId, text } -> PermissionRuleDraft（用当前会话模型解析；危险模式返回 400）
