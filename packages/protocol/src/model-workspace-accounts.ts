// 账号级模型账号：工作站下发给主机的账号资料快照与导入。

import type { Profile, ProfileInput } from './model.js'

/** 账号级模型账号：Key 加密保存在工作站，主机只拿到掩码与元数据。 */
export interface WorkspaceProfilesSnapshot {
  accountId: string;
  profiles: Profile[];
  /** 最近一次从主机导入的统计（主机首次以账号身份连接时迁移旧数据）。 */
  migration?: { imported: number; renamed: number; at: number };
}

/** 主机迁移用：保留原 id 与创建时间，Key 放在 groups[].apiKeys / apiKey 里。 */
export interface WorkspaceProfileImportItem extends ProfileInput {
  id?: string;
  createdAt?: number;
}

/** 主机侧把本机已有的 profiles（含 Key）交给工作站，归入该主机所属账号。 */
export interface WorkspaceProfileImportInput {
  accountId: string;
  hostName: string;
  profiles: WorkspaceProfileImportItem[];
}

export interface WorkspaceProfileImportResult {
  imported: number;
  renamed: number;
  profiles: Profile[];
}
