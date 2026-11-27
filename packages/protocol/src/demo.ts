// 演示工作区：场景与当前状态。

import type { Profile } from './model.js'

// 一键造场景：独立 git 仓库 + 内置演示模型；所有数据标记 demo，可一键清除。
export type DemoScenarioKind =
  | 'session'
  | 'board'
  | 'settings'
  | 'inbox'
  | 'eval'
  | 'wiki'
  | 'preview';

export interface DemoScenarioInfo {
  id: string;
  title: string;
  summary: string;
  kind: DemoScenarioKind;
  /** 分组：对话与自动化 / 审阅与看板 / 工作区。 */
  group: 'conversation' | 'review' | 'workspace' | 'settings';
  sessionIds?: string[];
  boardId?: string;
  /** 打开后是否自动展开的面板。 */
  panel?: 'changes' | 'agents' | 'background' | 'preview' | 'wiki';
  /** settings 场景打开哪个设置页。 */
  settingsTab?: string;
  /** eval 场景选中哪个运行。 */
  evalRunId?: string;
  /** 详情区显示的项目路径（Wiki/预览）。 */
  project?: string;
  /** 是否包含动态演示步骤（例如打开后广播 Hook 出错提示）。 */
  playable?: boolean;
}

export interface DemoState {
  active: boolean;
  /** 演示根目录（~/.tandem/demo），用于展示与清除。 */
  root?: string;
  /** 演示 git 仓库。 */
  project?: string;
  createdAt?: number;
  /** 隐藏的演示账号；只在演示会话的模型菜单中出现。 */
  profile?: Profile;
  scenarios: DemoScenarioInfo[];
  /** 演示模型累计发出的网络请求数；恒为 0，供验收脚本断言。 */
  networkRequests: number;
}
