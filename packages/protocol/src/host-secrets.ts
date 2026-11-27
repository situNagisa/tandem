// 项目 Secrets（加密保存、接口只回元信息）。

/** secret 注入的子系统：Bash/后台任务、stdio MCP、Hooks。 */
export type SecretScope = 'bash' | 'mcp' | 'hooks';

/** 公开元信息：只有名称、描述、作用范围与使用时间，没有值。 */
export interface SecretMeta {
  id: string;
  name: string;
  description?: string;
  scopes: SecretScope[];
  /** 所属项目（git 仓库根或 cwd 的绝对路径）；缺省为全局 secret。 */
  project?: string;
  createdAt: number;
  updatedAt: number;
  /** 最近一次注入到进程环境的时间。 */
  lastUsedAt?: number;
}

export interface SecretInput {
  name: string;
  /** 创建时必填；更新时省略/留空表示保留原值。 */
  value?: string;
  description?: string;
  scopes: SecretScope[];
  project?: string;
}

export interface SecretsSettings {
  /** 对 sk-…、ghp_…、AKIA…、私钥块等常见 Key 形态做通用打码；关闭后只打码本机 secrets。 */
  genericMask: boolean;
}

export interface SecretsOverview {
  global: SecretMeta[];
  projects: Array<{ project: string; secrets: SecretMeta[] }>;
  /** 设置页项目下拉可选项（已存过 secret 的项目 + 最近会话的项目根）。 */
  knownProjects: string[];
  settings: SecretsSettings;
}

// GET    /api/secrets?cwd=        -> SecretsOverview
// POST   /api/secrets SecretInput -> SecretMeta
// PATCH  /api/secrets/:id SecretInput -> SecretMeta（value 省略表示保留）
// DELETE /api/secrets/:id         -> { ok: true }
// PUT    /api/secrets/settings SecretsSettings -> SecretsSettings
// 注入到 Bash/后台任务/Hooks/stdio MCP 的环境变量；所有工具输出在进入会话前按值打码为 [secret:NAME]。
