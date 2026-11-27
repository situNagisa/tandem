// Host 设置文档：语音、上下文、设备与各领域的设置片段汇总。

import type { DelegationStrategy } from './base.js'
import type { AiReviewSettings } from './exec-changes.js'
import type { HandoffSettings } from './conversation-handoff.js'
import type { ModelRoutingSettings } from './model-routing.js'
import type { SandboxSettings } from './host.js'

/** 语音输入（Host 本机 Whisper）配置。只保存路径，不保存任何音频/文本。 */
export interface VoiceSettings {
  /** auto：按可执行文件名判断；也可强制 whisper-cpp / faster-whisper。 */
  engine?: 'auto' | 'whisper-cpp' | 'faster-whisper';
  /** whisper.cpp 的 whisper-cli/main；faster-whisper 模式填 python 解释器。留空自动探测 PATH。 */
  binaryPath?: string;
  /** whisper.cpp 的 ggml-*.bin 模型文件；faster-whisper 模式填模型名（如 small）或本地目录。 */
  modelPath?: string;
  /** 识别语言，默认 zh。 */
  language?: string;
}

/** 上下文自动管理：达到阈值自动压缩，并裁剪旧的大工具输出。 */
export interface ContextSettings {
  /** 请求前预计占用达到阈值时自动压缩；关闭后只在 /compact 或上下文超长报错时压缩。 */
  autoCompact: boolean;
  /** 触发阈值占上下文窗口的比例（0.5–0.95）。 */
  autoCompactThreshold: number;
  /** 自动压缩保留最近多少轮原文。 */
  autoCompactKeepTurns: number;
  /** 是否在发送时把较旧的大工具输出替换为占位（会话里保留原文）。 */
  trimLargeToolResults: boolean;
  /** 单条工具结果超过多少 token 才裁剪。 */
  trimToolResultTokens: number;
  /** 保留最近多少轮内的工具输出不裁剪。 */
  trimKeepTurns: number;
}

export const DEFAULT_CONTEXT_SETTINGS: ContextSettings = {
  autoCompact: true,
  autoCompactThreshold: 0.85,
  autoCompactKeepTurns: 4,
  trimLargeToolResults: true,
  trimToolResultTokens: 8000,
  trimKeepTurns: 20,
};

/** Host 行为设置（~/.tandem/config.json，跨端共享）。 */
export interface HostSettings {
  /** Host 重启后对未完成会话的处理：自动继续 / 恢复为暂停等我确认。 */
  resumeOnRestart: 'auto' | 'pause';
  /** 新会话默认分工。 */
  defaultDelegation?: DelegationStrategy;
  /** 本机语音转写配置；未配置时客户端隐藏 Host 转写方式。 */
  voice?: VoiceSettings;
  /** 上下文自动压缩与工具输出裁剪。缺省用 DEFAULT_CONTEXT_SETTINGS。 */
  context?: ContextSettings;
  /** 提交前 AI 评审的模型与拦截策略。 */
  aiReview?: AiReviewSettings;
  /** 配额将尽时的默认交接策略。 */
  handoff?: HandoffSettings;
  /** 自动模型路由：候选池、偏好与小模型难度判断。 */
  modelRouting?: ModelRoutingSettings;
  /** 命令沙箱与网络白名单（~/.tandem/sandbox.json）。 */
  sandbox?: SandboxSettings;
  /** 桌面端更新文件托管目录；空 = 关闭 /updates/ 静态分发。 */
  updateShareDir?: string;
  /** 工作站设备：ADB 路径、串口 mock、是否接受其他 Host 的设备访问。 */
  devices?: DeviceSettings;
}

/** 设备服务设置（~/.tandem/config.json 的 devices 字段）。 */
export interface DeviceSettings {
  /** adb 可执行文件；缺省 PATH 中的 adb（也可用 TANDEM_ADB_BIN）。 */
  adbPath?: string;
  /** 启用内置虚拟串口（开发/回归用），缺省关闭。 */
  serialMock?: boolean;
  /** 允许其他 Host 用设备级令牌访问本机设备，缺省开启。 */
  allowPeer?: boolean;
}

// GET  /api/settings -> HostSettings
// PUT  /api/settings HostSettings -> HostSettings
