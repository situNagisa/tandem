// Host 工具：浏览器、应用预览、语音转写、文件系统。

import type { SessionEnv } from './base.js'

/** Host 浏览器工具设置：默认关闭；默认只允许访问本机地址与 file://。 */
export interface BrowserSettings {
  enabled: boolean;
  /** 额外允许的域名/内网网段模式：如 example.com、*.corp.example.com、10.*、192.168.*。本机地址始终允许。 */
  allowedHosts: string[];
  /** 无头模式；关闭后 Host 会弹出可见窗口（仅当客户端与 Host 同机时可见）。 */
  headless: boolean;
}

// GET  /api/browser/settings -> BrowserSettings
// PUT  /api/browser/settings BrowserSettings -> BrowserSettings
/** GET /api/browser/status：Playwright 与 Chromium 是否可用。 */
export interface BrowserStatus {
  available: boolean;
  version?: string;
  browser?: string;
  error?: string;
}

/** 每个会话的浏览器实时状态（WS browser_state 与 GET /api/sessions/:id/browser/state）。 */
export interface BrowserState {
  sessionId: string;
  /** 浏览器上下文是否打开。 */
  active: boolean;
  url?: string;
  title?: string;
  /** 最新截图 id；GET /api/sessions/:id/browser/screenshot?shot=<id> 取图。 */
  screenshotId?: string;
  updatedAt: number;
  error?: string;
}

// GET /api/sessions/:id/browser/screenshot?shot=shot_1 -> image/jpeg

/**
 * 预览只访问本机地址（localhost / 127.0.0.0/8 / [::1]）或设置 → 浏览器里的允许列表；
 * 页面渲染在 Host 的 Playwright 里，截图通过 /preview/screenshot 下发。
 */
export type PreviewCandidateSource = 'task' | 'package' | 'port';

/** GET /api/sessions/:id/preview/detect：自动识别的本地开发地址。 */
export interface PreviewCandidate {
  url: string;
  source: PreviewCandidateSource;
  /** 探测结果：当前是否能从 Host 访问（只探测本机回环地址）。 */
  reachable: boolean;
  label?: string;
}

export interface PreviewRect { x: number; y: number; width: number; height: number }

/** React 开发模式（__reactFiber$ + _debugSource）可读到的组件与源码位置。 */
export interface PreviewComponentSource {
  name: string;
  /** 相对会话 cwd 的源码位置。 */
  file?: string;
  line?: number;
  column?: number;
}

/** POST /api/sessions/:id/preview/select：点击预览画面返回的元素信息。 */
export interface PreviewSelection {
  id: string;
  url: string;
  selector: string;
  tag: string;
  role: string;
  /** 可访问名称或可见文本。 */
  name: string;
  text?: string;
  component?: PreviewComponentSource;
  rect: PreviewRect;
  /** 元素裁剪截图 id；GET /api/sessions/:id/preview/screenshot?shot= 取图。 */
  shotId?: string;
  createdAt: number;
}

/** 改前快照（存 Host 内存，随预览空闲关闭失效）。 */
export interface PreviewSnapshot {
  id: string;
  label: string;
  url: string;
  width: number;
  height: number;
  shotId: string;
  createdAt: number;
}

export interface PreviewAutoRefresh {
  /** 自上次刷新以来完成的 Write/Edit 次数。 */
  count: number;
  at: number;
  reason: 'edit';
}

/** 每个会话的应用预览状态（WS preview_state 与 GET .../preview/state）。 */
export interface PreviewState {
  sessionId: string;
  active: boolean;
  url?: string;
  title?: string;
  width?: number;
  height?: number;
  screenshotId?: string;
  canGoBack?: boolean;
  canGoForward?: boolean;
  snapshotCount?: number;
  /** 最近一次自动刷新；面板角落据此显示「已根据 N 处改动刷新」。 */
  autoRefresh?: PreviewAutoRefresh;
  updatedAt: number;
  error?: string;
}

// GET  /api/sessions/:id/preview/state
// POST /api/sessions/:id/preview/open { url, width?, height? } -> PreviewState
// POST /api/sessions/:id/preview/reload -> PreviewState
// POST /api/sessions/:id/preview/back -> PreviewState
// POST /api/sessions/:id/preview/forward -> PreviewState
// POST /api/sessions/:id/preview/resize { width, height } -> PreviewState
// GET  /api/sessions/:id/preview/detect -> PreviewCandidate[]
// POST /api/sessions/:id/preview/select { x, y } -> PreviewSelection
// GET  /api/sessions/:id/preview/screenshot?shot=<id> -> image/jpeg
// GET  /api/sessions/:id/preview/snapshots -> PreviewSnapshot[]
// POST /api/sessions/:id/preview/snapshots { label? } -> PreviewSnapshot
// DELETE /api/sessions/:id/preview/snapshots/:snapshotId -> 204
/** GET /api/sessions/:id/preview/mount：客户端与 Host 同机时可用 iframe 直接嵌入。 */
export interface PreviewMount {
  embeddable: boolean;
  url?: string;
  reason?: string;
}

/** GET /api/stt/capabilities：本机 Whisper 探测结果，用于设置页展示与客户端降级。 */
export interface SttCapabilities {
  configured: boolean;
  available: boolean;
  engine: 'whisper-cpp' | 'faster-whisper' | null;
  binaryPath?: string;
  modelPath?: string;
  language: string;
  /** 自动探测到的其他候选（只用于提示）。 */
  detected: Array<{ engine: 'whisper-cpp' | 'faster-whisper'; binaryPath: string; note?: string }>;
  /** 不可用原因（缺模型/二进制不存在等）。 */
  error?: string;
}

/** POST /api/stt { audioBase64, mimeType?, language? } -> SttResult */
export interface SttInput {
  audioBase64: string;
  mimeType?: string;
  language?: string;
}

export interface SttResult {
  ok: true;
  text: string;
  engine: 'whisper-cpp' | 'faster-whisper';
  elapsedMs: number;
}

/** POST /api/stt/test -> SttTestResult（跑一段 1 秒静音，验证可执行文件与模型可用） */
export interface SttTestResult {
  ok: boolean;
  text?: string;
  engine?: 'whisper-cpp' | 'faster-whisper';
  elapsedMs: number;
  error?: string;
}

export interface FsEntry { name: string; path: string; isDir: boolean }

/** 目录的 git 环境（新会话页在创建会话前显示当前分支）。 */
export interface FsGitResult {
  isRepo: boolean;
  env?: SessionEnv;
}

export interface FsReadResult {
  path: string;            // 解析后的绝对路径
  content: string;
  truncated: boolean;      // 超过 1MB 时截断
  isBinary: boolean;
  size: number;
  language?: string;       // 按扩展名推断的 highlight.js 语言
}

export interface FsRevealResult { ok: boolean; error?: string }

/** 批量查询文件引用是否存在（行内代码里的路径只有确实存在才生成链接）。 */
export interface FsExistResult {
  /** 请求里的原样路径 → 是否以 cwd 为基准存在且是文件。 */
  exists: Record<string, boolean>;
}
