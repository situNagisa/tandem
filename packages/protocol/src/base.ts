// 各领域共用的基础类型：分工策略与会话执行环境。

/** 分工：是否派子代理。关闭 = 不提供 Task；适度 = 只派明显独立的多步任务；积极 = 尽量拆分并行。 */
export type DelegationStrategy = 'more' | 'less' | 'none';

export interface SessionEnv {
  repoRoot?: string;       // cwd 所在 git 仓库根目录（非仓库则无）
  repoName?: string;       // 仓库名（根目录 basename）
  branch?: string;         // 当前分支
}
