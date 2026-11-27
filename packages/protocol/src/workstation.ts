// 工作站服务接口：注册、主机绑定、邀请与审计。

import type { WorkspaceInfo, WorkspaceRole } from './workspace-accounts.js'

export interface WorkstationPublicStatus {
  initialized: boolean;
  name?: string;
  registration: 'open' | 'invite';
  /** 调试版工作站：登录弹层只在这种情况下提供调试账号入口。 */
  debug?: boolean;
  /** 工作站 Ed25519 公钥（base64 DER）；主机登记时用它验签。 */
  publicKey?: string;
  hostId?: string;
  urls: string[];
  version?: string;
}

export interface WorkstationRegisterInput {
  username: string;
  password: string;
  name?: string;
  /** registration=invite 时必填。 */
  inviteCode?: string;
}

export interface WorkstationSetupInput {
  name: string;
  username: string;
  password: string;
}

/** 主机注册令牌：一次性、15 分钟有效、只存 SHA-256；兑换后主机把长期凭据（Ed25519 私钥）存在本地 0600 文件。 */
export interface WorkstationBindCode {
  code: string;
  expiresAt: number;
}

export interface WorkstationHostClaimInput {
  code: string;
  host: {
    id: string;
    name: string;
    urls?: string[];
    version?: string;
    platform?: string;
    publicKey: string;
    fingerprint: string;
    demo?: boolean;
  };
}

export interface WorkstationHostClaimResult {
  workspace: WorkspaceInfo;
  workstation: { url: string; publicKey: string; hostId: string };
  hostId: string;
  /** 登记该主机的工作站账号；主机据此同步账号级模型账号，不接触 Key。 */
  ownerAccountId?: string;
  h1?: string;
  snapshotVersion: number;
  syncToken: string;
}

export interface WorkstationGrantInput {
  accountId: string;
  role: WorkspaceRole;
  projectDirs?: string[];
}

export interface WorkstationAccountSummary {
  id: string;
  username: string;
  name: string;
  role: WorkspaceRole;
  disabled?: boolean;
  debug?: boolean;
}

export interface WorkstationSettingsInput {
  registration?: 'open' | 'invite';
  name?: string;
}

export interface WorkstationInvite {
  code: string;
  expiresAt: number;
}

// GET    /api/workstation/status                    -> WorkstationPublicStatus（公开）
// POST   /api/workstation/setup {name,username,password} -> AccountLoginResult（仅未初始化时）
// POST   /api/workstation/register {username,password,inviteCode?} -> AccountLoginResult（公开；开放/邀请注册）
// POST   /api/workstation/login {username,password?,totp?} -> AccountLoginResult（公开）
// POST   /api/workstation/refresh {refreshToken}    -> AccountTokens（公开）
// POST   /api/workstation/logout {refreshToken}     -> 204（公开）
// GET    /api/workstation/me                        -> AccountMe（账号令牌）
// GET    /api/workstation/profiles[?refresh=1]      -> WorkspaceProfilesSnapshot（账号令牌；账号级模型账号，Key 只回掩码；含 5 分钟缓存的余额，refresh=1 强制重查）
// POST   /api/workstation/profiles ProfileInput     -> Profile（账号令牌）
// PUT    /api/workstation/profiles/:id              -> Profile（账号令牌）
// DELETE /api/workstation/profiles/:id              -> 204（账号令牌）
// POST   /api/workstation/profiles/:id/test {groupId?,keyId?} -> { ok, error? }（账号令牌；在工作站用真实 Key 测试）
// GET    /api/workstation/hosts                     -> WorkspaceHostInfo[]（账号令牌；自己 + 获授权）
// POST   /api/workstation/hosts/bind-code           -> WorkstationBindCode（账号令牌）
// POST   /api/workstation/hosts/claim {code,host}   -> WorkstationHostClaimResult（公开；执行器一次性绑定码）
// POST   /api/workstation/hosts/local               -> WorkspaceHostInfo（账号令牌 + 回环来源；把运行工作站的这台机器登记为该账号的主机）
// DELETE /api/workstation/hosts/:id                 -> 204（主机主人）
// POST   /api/workstation/hosts/:id/grants {accountId,role,projectDirs?} -> WorkspaceHostInfo（主机主人）
// DELETE /api/workstation/hosts/:id/grants/:accountId -> 204（主机主人）
// GET    /api/workstation/accounts?q=               -> WorkstationAccountSummary[]（账号令牌；授权选择用）
// GET    /api/workstation/overview                  -> WorkspaceOverview（管理员）
// PATCH  /api/workstation/settings {registration,name?} -> WorkstationPublicStatus（管理员）
// POST   /api/workstation/invites                   -> WorkstationInvite（管理员；仅邀请模式注册）
// GET    /api/workstation/audit?limit=200           -> WorkspaceAuditEntry[]（管理员）
// GET    /install.sh | /install.ps1                  -> 执行器安装脚本（公开；一行命令添加主机；地址取自请求 Host 头）

// GET    /api/accounts/status                      -> WorkspaceStatus（主机上下文的上报状态）
// POST   /api/accounts/workspace/sync {snapshot,signature} -> 204（公开但必须中心签名）
// GET    /api/accounts/workspace/snapshot           -> {snapshot,signature}（中心公开；加入方 Host 轮询）
export interface WorkspaceAuditEntry {
  id: string;
  at: number;
  actor: string;
  action: string;
  detail?: string;
}
