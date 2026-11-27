// 工作区身份与账号：角色、主机登记、登录令牌。

export type TeamRole = 'owner' | 'observer' | 'approver' | 'collaborator';

/** WS hello.me：当前连接的身份（所有者或工作站账号）。 */
export interface TeamIdentity {
  role: TeamRole;
  /** 账号令牌登录时的账号信息（角色为工作区角色，role 字段是映射后的 Host 角色）。 */
  account?: { id: string; username: string; name: string; role: WorkspaceRole; projectDirs: string[] };
  /** Host 所有者展示名，固定「所有者」。 */
  ownerName: string;
}

/** 正在查看会话的连接（会话页顶部头像）。 */
export interface TeamPresence {
  id: string;
  name: string;
  role: TeamRole;
}

// 工作站签发 Ed25519 令牌；主机上下文（本机/执行器）在同一进程内用工作站公钥验签。
export type WorkspaceRole = 'owner' | 'admin' | 'member' | 'collaborator' | 'approver' | 'observer';

/** 授权范围：全部机器 / 指定机器 / 指定机器上的项目目录。 */
export type WorkspaceScope = 'all' | 'hosts' | 'projects';

export interface WorkspaceInfo {
  id: string;
  name: string;
  createdAt: number;
  centerHostId: string;
}

/** 主机主人给其他账号的授权；角色沿用 所有者/协作者/审批者/观察者。 */
export interface WorkspaceHostGrant {
  accountId: string;
  role: WorkspaceRole;
  /** 为空表示整台主机；否则只授权这些绝对路径。 */
  projectDirs?: string[];
  createdAt: number;
}

export interface WorkspaceHostInfo {
  id: string;
  name: string;
  /** 可达地址（含端口）；经工作站访问时可为空，客户端用 工作站/h/<id>。 */
  urls: string[];
  version?: string;
  platform?: string;
  addedAt: number;
  lastSeenAt?: number;
  /** 主机归属账号；新模型下只有主人与获授权账号可见。 */
  ownerId?: string;
  /** 主机 Ed25519 公钥与 SHA-256 指纹；主机登记时绑定。 */
  publicKey?: string;
  fingerprint?: string;
  /** 主机上下文在线（执行器主机 = 执行器已连接；本机上下文恒为在线）。 */
  online?: boolean;
  /** 由工作站下发给客户端：客户端应通过 工作站/h/<id> 连接。 */
  viaWorkstation?: boolean;
  /** 运行工作站的这台机器（工作站进程内的本地主机上下文）。 */
  local?: boolean;
  /** 调试版演示主机（内置演示模型/会话/设备）；只有调试版会登记。 */
  demo?: boolean;
  grants?: WorkspaceHostGrant[];
}

export interface WorkspaceAccount {
  id: string;
  username: string;
  name: string;
  role: WorkspaceRole;
  scope: WorkspaceScope;
  /** scope=hosts/projects 时生效；owner 默认为空表示全部。 */
  hostIds: string[];
  /** scope=projects：按 Host id 指定项目目录（绝对路径）。 */
  projectDirsByHost: Record<string, string[]>;
  disabled?: boolean;
  /** 调试版内置的本地测试账号；管理员可在账号列表看到「调试」标记。 */
  debug?: boolean;
  totpEnabled?: boolean;
  /** 只在创建账号时返回一次，用于扫码/手输到验证器。 */
  totpSecret?: string;
  totpUrl?: string;
  /** 已登记的设备密钥数量（只读）。 */
  deviceKeyCount?: number;
  createdAt: number;
  lastLoginAt?: number;
}

export interface AccountTokens {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: number;
  refreshExpiresAt: number;
}

export interface AccountLoginInput {
  username: string;
  /** 密码登录；设备密钥登录时省略。 */
  password?: string;
  totp?: string;
  /** 设备密钥登录：客户端 Ed25519 公钥（base64）与对挑战串的签名。 */
  devicePublicKey?: string;
  deviceSignature?: string;
  /** 签名内容 = `tandem-login|<username>|<timestamp>`。 */
  deviceTimestamp?: number;
}

export interface AccountLoginResult extends AccountTokens {
  account: WorkspaceAccount;
  workspace: WorkspaceInfo;
  /** 该账号可访问的 Host（已按范围过滤）。 */
  hosts: WorkspaceHostInfo[];
}

/** 中心签名的工作区快照：Host 列表 + 吊销列表。 */
export interface WorkspaceSnapshot {
  version: number;
  workspace: WorkspaceInfo;
  hosts: WorkspaceHostInfo[];
  revoked: Record<string, number>;
  /** 账号重新启用后，早于该时间签发的令牌一律失效。 */
  invalidBefore?: Record<string, number>;
  /** 授权变更后，早于该时间签发的访问令牌失效（刷新令牌仍可换新）。 */
  accessInvalidBefore?: Record<string, number>;
  issuedAt: number;
}

export interface WorkspaceStatus {
  /** center=工作站服务；member=已加入工作站的主机；none=本地模式。 */
  mode: 'none' | 'center' | 'member';
  /** 新命名：workstation / host / none（与 mode 对应）。 */
  role?: 'workstation' | 'host' | 'none';
  initialized?: boolean;
  registration?: 'open' | 'invite';
  workspace?: WorkspaceInfo;
  /** 主机视角：工作站地址与公钥。 */
  center?: { url: string; publicKey: string };
  /** 工作站视角：主机登记/客户端连接用的地址与公钥。 */
  urls?: string[];
  publicKey?: string;
  hostId?: string;
  lastSyncAt?: number;
  lastSyncError?: string;
}

export interface WorkspaceAccountInput {
  username: string;
  password?: string;
  name?: string;
  role: WorkspaceRole;
  scope: WorkspaceScope;
  hostIds?: string[];
  projectDirsByHost?: Record<string, string[]>;
  totp?: boolean;
}

export interface WorkspaceAccountUpdateInput {
  name?: string;
  password?: string;
  role?: WorkspaceRole;
  scope?: WorkspaceScope;
  hostIds?: string[];
  projectDirsByHost?: Record<string, string[]>;
  disabled?: boolean;
}

export interface WorkspaceOverview {
  workspace: WorkspaceInfo;
  hosts: WorkspaceHostInfo[];
  accounts: WorkspaceAccount[];
  revoked: Record<string, number>;
  /** 加入方列表为空（只有中心能给出账号）。 */
  centerUrl?: string;
}

export interface AccountMe {
  account: WorkspaceAccount;
  workspace: WorkspaceInfo;
  hostId: string;
  role: TeamRole;
  projectDirs: string[];
}
