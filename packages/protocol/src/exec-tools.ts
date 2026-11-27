// 执行入口：斜杠命令、Skills、MCP 服务器、后台任务。

export interface SlashCommand {
  name: string;
  description: string;
  source: 'builtin' | 'project' | 'user' | 'skill';
}

/** 来源：~/.claude/skills、<cwd>/.claude/skills、~/.tandem/skills、~/.claude/plugins 下的 skills。 */
export type SkillSource = 'user' | 'project' | 'tandem' | 'plugin';

export interface SkillInfo {
  name: string;
  description: string;
  source: SkillSource;
  /** SKILL.md 的绝对路径（原文件只读，启用状态另存 ~/.tandem/skills-state.json）。 */
  path: string;
  /** 技能目录，用于继续 Read 附带的脚本/模板。 */
  dir: string;
  enabled: boolean;
  /** frontmatter 中 disable-model-invocation 为真时不写入系统提示，仅可 /<name> 调用。 */
  modelInvocable: boolean;
  /** frontmatter 中 user-invocable 为假时不出现在 / 菜单。 */
  userInvocable: boolean;
  /** 可选的 allowed-tools 声明（仅展示，权限仍由 Tandem 的审批/规则决定）。 */
  allowedTools?: string[];
}

export interface McpServerConfig {
  name: string;
  transport: 'stdio' | 'http';
  command?: string; args?: string[]; env?: Record<string, string>; // stdio
  url?: string; headers?: Record<string, string>;                  // http（Streamable HTTP）
  enabled: boolean;
  source?: 'tandem' | 'claude' | 'project';                       // 来源；非 tandem 的只读
}

export interface McpServerStatus { name: string; status: 'connected' | 'connecting' | 'error' | 'disabled'; error?: string; tools: string[]; source: McpServerConfig['source'] }

// Host 内 BackgroundTaskManager 管理；输出环形缓冲最多 1MB，完整输出落盘 ~/.tandem/tasks/<id>.log。
// Host 重启后：已结束任务保留可查看，运行中任务标记为 lost。
export type BackgroundTaskStatus = 'running' | 'exited' | 'killed' | 'lost';

export interface BackgroundTask {
  id: string;              // bash_id，如 bash_a1b2c3d4
  sessionId: string;
  command: string;
  description?: string;
  cwd: string;
  startedAt: number;
  endedAt?: number;
  status: BackgroundTaskStatus;
  exitCode?: number;
  /** 当前累计输出字符数（GET output?since= 的位移口径）。 */
  outputChars: number;
}

export interface BackgroundTaskOutput {
  task: BackgroundTask;
  content: string;         // since 之后的新增文本
  since: number;           // 下次请求应传的位移
  /** since 早于环形缓冲起点，content 已从可用的最早位置开始。 */
  truncated?: boolean;
}

// GET /api/skills?cwd=                     -> SkillInfo[]   扫描并合并各来源（同名时 project > tandem > user > plugin）
// PUT /api/skills/state { disabled, cwd? } -> SkillInfo[]   停用列表按绝对路径存 ~/.tandem/skills-state.json，不改原文件

// GET /api/mcp -> { servers: McpServerConfig[]; status: McpServerStatus[] }   PUT /api/mcp McpServerConfig[]（只含 tandem 来源）
// MCP 工具在 agent 中命名为 mcp__<server>__<tool>，默认需审批，可用权限规则放行。

// GET  /api/tasks?sessionId=            -> BackgroundTask[]（sessionId 缺省返回全部，按 startedAt 倒序）
// GET  /api/tasks/:id/output?since=     -> BackgroundTaskOutput
// POST /api/tasks/:id/kill              -> BackgroundTask
// 工具：Bash {run_in_background:true} 返回 bash_id；BashOutput {bash_id, filter?} 增量读取；KillBash {shell_id} 终止。
// WS：task_updated 携带状态与节流后的新增输出。
