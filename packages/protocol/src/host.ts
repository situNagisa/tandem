// 主机信息、诊断、命令沙箱、预算与配置迁移。

// 导出包含账号（含明文 key）与客户端设置，用用户口令加密（scrypt + AES-256-GCM）。
export interface ConfigBundle { version: 1; encrypted: string; salt: string; iv: string; createdAt: number; hostName: string }

export interface ConfigExportInput { passphrase: string; clientSettings?: unknown }	 // clientSettings：客户端的 Host 列表、主题等，原样打包

export interface ConfigImportInput { passphrase: string; bundle: ConfigBundle; mode: 'merge' | 'replace' }

export interface ConfigImportResult { profilesAdded: number; profilesUpdated: number; clientSettings?: unknown; memoriesImported?: number }

export interface HostInfo {
  id: string;
  name: string;            // 机器名
  platform: string;        // linux / win32 / darwin
  version: string;
  homeDir: string;
}

export type DoctorStatus = 'ok' | 'warn' | 'fail' | 'skip';

export interface DoctorCheck {
  /** 稳定 id；账号/分组/MCP 服务器会追加后缀。 */
  id: string;
  title: string;
  status: DoctorStatus;
  detail: string;
  /** 可复制的修复命令或步骤（已脱敏）；无需处理时为空。 */
  fix?: string;
}

export interface DoctorReport {
  generatedAt: number;
  host: { id: string; name: string; platform: string; version: string };
  listen: { host: string; port: number };
  /** 已按 fail → warn → skip → ok 排序。 */
  checks: DoctorCheck[];
  /** 纯文本报告（已脱敏）。 */
  text: string;
  /** 纯文本报告：用户主目录替换为 ~。 */
  textHidden: string;
  /** 实际执行的检查项 id。 */
  ran: string[];
}

// 静态检查跨平台生效；真正的文件系统隔离仅在 Linux bwrap / macOS sandbox-exec 可用时启用。
export interface SandboxSettings {
  /** 可用时启用真沙箱（Linux bwrap / macOS sandbox-exec）。 */
  enabled: boolean;
  /** 真沙箱内的网络策略：host=可联网；none=断网（需要联网的命令逐次审批后临时放行）。 */
  network: 'host' | 'none';
  /** 严格模式：无法静态判断写入范围的命令也转审批（默认不拦截，避免误伤）。 */
  strict: boolean;
  /** 网络白名单：域名、*.example.com、IP 或 CIDR 网段；回环地址始终放行。 */
  allowedHosts: string[];
}

export interface SandboxPlatformStatus {
  platform: 'linux' | 'darwin' | 'win32' | 'other';
  /** bwrap / sandbox-exec 是否可用；不可用时只做静态检查。 */
  available: boolean;
  engine: 'bwrap' | 'sandbox-exec' | '';
  /** 面向用户的一句话说明（含安装建议）。 */
  message: string;
  /** 当前平台是否能对命令断网。 */
  networkIsolation: boolean;
}

export interface SandboxPackageSource {
  label: string;
  hosts: string[];
}

export interface SandboxStatus {
  platform: SandboxPlatformStatus;
  settings: SandboxSettings;
  /** 包管理器官方源，设置页可一键加入白名单。 */
  packageSources: SandboxPackageSource[];
}

export type BudgetScope = 'global' | 'account' | 'group' | 'model';

export type BudgetPeriod = 'day' | 'week' | 'month';

export type BudgetAction = 'warn' | 'block';

export interface BudgetRule {
  id: string;
  scope: BudgetScope;
  /** account / group 范围对应的账号；group 还需 profileId + groupId。 */
  profileId?: string;
  groupId?: string;
  /** model 范围对应的模型名。 */
  model?: string;
  period: BudgetPeriod;     // 自然日 / 本周（周一起）/ 本月
  limitUsd: number;
  action: BudgetAction;     // warn=仅提醒（80%/100%），block=达到 100% 拒绝新请求
  enabled?: boolean;        // 缺省 true
  label?: string;
}

export interface BudgetStatus {
  ruleId: string;
  scope: BudgetScope;
  profileId?: string;
  groupId?: string;
  model?: string;
  period: BudgetPeriod;
  limitUsd: number;
  spentUsd: number;
  percent: number;          // spentUsd / limitUsd * 100，可为 0–100+
  level?: '80' | '100';     // 已达到的告警档位
  action: BudgetAction;
  blocked: boolean;         // 当前是否会拒绝新请求（action=block 且百分比 ≥100）
  resetAt: number;          // 下个周期起点（epoch ms）
}

export interface BudgetAlert {
  ruleId: string;
  scope: BudgetScope;
  spentUsd: number;
  limitUsd: number;
  level: '80' | '100';
  profileId?: string;
  groupId?: string;
  model?: string;
  period: BudgetPeriod;
  action: BudgetAction;
}

// GET /api/doctor?checks=node,dataDir,profiles&clientTime=<epoch ms> -> DoctorReport
// checks 省略时执行除账号连通性外的全部检查（profiles 会向模型服务商发最小请求）。

// GET /api/sandbox/status -> SandboxStatus

// GET /api/budgets -> BudgetRule[]    PUT /api/budgets BudgetRule[] -> BudgetRule[]（整体替换）
// GET /api/budgets/status -> BudgetStatus[]   各规则当前周期用量、百分比与是否阻止
// POST /api/sessions/:id/budget-allow-once -> { ok: boolean }   block 预算下临时放行一次（下一次模型请求后失效）
