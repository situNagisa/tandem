// 会话树：会话图拓扑与子代理预设。

import type { ReasoningEffort } from './model.js'
import type { PermissionMode } from './exec-permissions.js'
import type { DelegationStrategy } from './base.js'

// 一棵会话树 = 根会话 + 它的所有分叉（递归）+ 这些会话派生的所有子代理。
// 树内任何会话打开时看到的是同一组轮次节点与连线，只有「主线」（当前会话的祖先链）不同。
// GET /api/sessions/:id/graph -> SessionGraphTree
//   只回轮次 id 与首行摘要、会话父子/分叉关系与接入轮次，不下发消息体。
export interface SessionGraphTurn {
  /** 该轮用户消息 id（点击定位）。 */
  id: string;
  /** 会话内 1-based 轮号（只用于定位当前所在轮）。 */
  no: number;
  /** 用户消息首行摘要。 */
  preview: string;
  /** 被固定的轮。 */
  pinned?: boolean;
}

export interface SessionGraphSession {
  id: string;
  title: string;
  /** root = 树根会话；fork = 分叉；subagent = Task 子代理会话。 */
  kind: 'root' | 'fork' | 'subagent';
  /** 父会话 id（分叉 = forkedFrom.sessionId；子代理 = parentId）。 */
  parentId?: string;
  /** 接入点所属会话：分叉 = 分叉点轮次所在会话；子代理 = 派发它的轮次所在会话。 */
  attachSessionId?: string;
  /** 接入轮次 id：分叉点轮次 / 派发子代理的轮次。 */
  attachTurnId?: string;
  /** 该会话正在运行（主会话、分叉、子代理各自独立）：客户端在它最新一轮节点上显示运行动画。 */
  running?: boolean;
  /** 该会话在等待用户输入（待审批 / 回答提问）：客户端在它最新一轮节点上显示等待标记。 */
  waiting?: boolean;
  /** 本会话独有的轮次（分叉不含复制来的祖先轮次），按对话顺序。 */
  turns: SessionGraphTurn[];
}

export interface SessionGraphTree {
  /** 树根会话 id（最上面的祖先）。 */
  rootId: string;
  /** 当前请求的会话 id：客户端据此决定哪条链是主线。 */
  sessionId: string;
  sessions: SessionGraphSession[];
}

// 主会话调用 Task 工具时创建子会话（SessionSummary.parentId 指向主会话），子会话的消息流照常广播，权限请求冒泡到主会话订阅者。
// SessionSummary 新增可选字段：parentId?: string; worktree?: { path: string; branch: string; baseBranch: string }

// 预设的 name 直接作为 Task 工具的 subagent_type 暴露给模型；子代理可换账号/分组/模型/effort/权限/工具白名单。
// 兼容只读扫描 ~/.claude/agents/*.md 与项目 .claude/agents/*.md（frontmatter: name、description、tools、model）。
export type SubagentPresetSource = 'tandem' | 'claude' | 'project';

export interface SubagentPreset {
  id: string;
  name: string;
  description: string;
  profileId?: string;
  groupId?: string;
  /** 显式模型名，或 Claude Code 别名 sonnet / opus / haiku（按用户账号里的模型映射）。 */
  model?: string;
  effort?: ReasoningEffort;
  permissionMode?: PermissionMode;
  /** 覆盖子代理自己的分工；缺省 less（子代理仍可再派，但默认克制）。 */
  delegation?: DelegationStrategy;
  /** 非空即工具白名单；空/缺省继承主会话全部工具。 */
  allowedTools?: string[];
  systemPrompt?: string;
  source: SubagentPresetSource;
  /** 只读来源文件（Claude Code / 项目 agents/*.md）。 */
  file?: string;
  /** 只读预设里模型仍是别名时保留原文，便于界面展示。 */
  modelAlias?: string;
}

export interface SubagentPresetInput {
  id?: string;
  name: string;
  description?: string;
  profileId?: string;
  groupId?: string;
  model?: string;
  effort?: ReasoningEffort;
  permissionMode?: PermissionMode;
  delegation?: DelegationStrategy;
  allowedTools?: string[];
  systemPrompt?: string;
}

// GET /api/subagent-presets?cwd=  -> { presets: SubagentPreset[] }（含只读文件预设）
// PUT /api/subagent-presets { presets: SubagentPresetInput[] } -> { presets: SubagentPreset[] }（只替换 Tandem 自定义预设）
