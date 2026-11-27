// 设备与串口：设备列表、挂载、串口租约、adb / logcat。

// 设备属于某台 Host；会话可挂载任意 Host 的设备。跨 Host 时由会话 Host 用
// 设备级令牌（dvt_…，只对 /api/devices 生效）代理调用设备所在 Host 的 /api/devices。
export type DeviceKind = 'adb' | 'serial';

export type DeviceState = 'online' | 'offline' | 'busy' | 'error';

/** 串口能否打开：无权限（组/模式）、被其他程序占用、未知。 */
export type DeviceAccessState = 'ok' | 'denied' | 'occupied' | 'unknown';

export interface DeviceAccess {
  state: DeviceAccessState;
  /** 给用户看的原因，如「当前用户不在 dialout 组」。 */
  reason?: string;
  /** 修复说明（一段话，按 Host 平台）。 */
  fix?: string;
  /** 可一键复制的命令；界面逐条给出复制按钮。 */
  commands?: string[];
  /** 被占用时能查到的占用进程（`程序 (pid 123)`）。 */
  holder?: string;
}

export interface DeviceInfo {
  /** adb:<serial> / serial:<端口路径>；全局唯一标识。 */
  id: string;
  kind: DeviceKind;
  name: string;
  detail?: string;
  state: DeviceState;
  /** 当前占用该设备的会话（本地会话 id；远程时是对方收到的调用方 id）。 */
  ownerSessionId?: string;
  ownerLabel?: string;
  /** adb：serial/model/product/transport；串口：path/baud 等。 */
  meta?: Record<string, string>;
  /** 板载/虚拟串口（如 Linux 的 /dev/ttyS0）：界面默认折叠，不干扰真实设备。 */
  builtin?: boolean;
  /** 串口的访问状态（能否打开）；非串口与未知情况可以没有。 */
  access?: DeviceAccess;
  /** 演示工作区内置的假设备：不依赖真实 adb / 串口，标注「演示设备」。 */
  demo?: boolean;
}

/** 设备后端（adb / serialport）的可用状态；缺失是正常状态，不是错误。 */
export interface DeviceBackendStatus {
  available: boolean;
  /** false 表示没装上/找不到；界面给「如何安装 / 设置路径」而不是报错。 */
  missing?: boolean;
  /** 给用户看的简短说明（已去掉 ENOENT 之类的原始异常）。 */
  hint?: string;
  /** 原始错误，仅诊断与日志用。 */
  error?: string;
}

export interface DeviceListResult {
  /** 设备所在 Host（工作站视图显示用）。 */
  host?: { id: string; name: string };
  devices: DeviceInfo[];
  adb: DeviceBackendStatus & { path?: string };
  serial: DeviceBackendStatus & { mock: boolean };
}

export interface DeviceSource {
  kind: 'local' | 'peer';
  hostId: string;
  hostName: string;
  /** 仅 peer：设备所在 Host 的根地址。 */
  url?: string;
}

export interface DeviceMount {
  id: string;
  sessionId: string;
  deviceId: string;
  kind: DeviceKind;
  name: string;
  source: DeviceSource;
  mountedAt: number;
  state: DeviceState;
  /** 空闲/占用说明（如“串口被会话 x 占用”）。 */
  busy?: string;
}

export interface DeviceMountInput {
  deviceId: string;
  name?: string;
  /** 跨 Host：设备所在 Host 地址（如 http://192.168.1.20:8421）。 */
  peerUrl?: string;
  /** 跨 Host：设备所在 Host 签发的设备级令牌，只在本次挂载时传入。 */
  peerToken?: string;
}

export interface SessionDevices {
  mounts: DeviceMount[];
  /** 本机未挂载设备（供工作站视图/提示）。 */
  local: DeviceInfo[];
}

export interface DevicePeerToken {
  id: string;
  label: string;
  createdAt: number;
  lastUsedAt?: number;
}

export interface DevicePeerTokenIssued extends DevicePeerToken {
  /** 只在签发响应里出现一次。 */
  token: string;
}

export interface DeviceOperationResult {
  ok: boolean;
  output: string;
  exitCode?: number;
}

export interface SerialOpenResult {
  leaseId: string;
  deviceId: string;
  baud: number;
  /** 已缓冲字节的绝对游标。 */
  cursor: number;
  /** 只读共享租约（设备已被其他会话独占写）。 */
  writable: boolean;
  note?: string;
}

export interface SerialReadResult {
  data: string;
  cursor: number;
  alive: boolean;
  truncated?: boolean;
}

export interface DeviceLogcatStart {
  streamId: string;
  taskId?: string;
  cursor: number;
  initial: string;
}

export interface DeviceLogcatRead {
  data: string;
  cursor: number;
  alive: boolean;
}

// GET    /api/devices                              -> DeviceListResult（本机设备；所有者/成员/设备令牌）
// POST   /api/devices/:id/exec {kind:'shell'|'install',command?,apkPath?,timeout?} -> DeviceOperationResult
// POST   /api/devices/:id/logcat/start {filter?}   -> DeviceLogcatStart
// GET    /api/devices/:id/logcat/:streamId?since=  -> DeviceLogcatRead
// POST   /api/devices/:id/logcat/:streamId/stop
// POST   /api/devices/:id/serial/open {baud,client,shared?} -> SerialOpenResult
// POST   /api/devices/:id/access-check              -> DeviceAccess（串口权限/占用；会短暂尝试打开端口）
// GET    /api/devices/:id/serial/:leaseId?since=&waitMs= -> SerialReadResult
// POST   /api/devices/:id/serial/:leaseId/write {data}
// POST   /api/devices/:id/serial/:leaseId/close
// POST   /api/devices/peer-tokens {label}          -> DevicePeerTokenIssued（仅所有者；明文只出现一次）
// GET    /api/devices/peer-tokens                  -> DevicePeerToken[]
// DELETE /api/devices/peer-tokens/:id
// GET    /api/sessions/:id/devices                 -> SessionDevices
// POST   /api/sessions/:id/devices/mount DeviceMountInput -> DeviceMount
// DELETE /api/sessions/:id/devices/:mountId
// POST   /api/sessions/:id/devices/:mountId/serial/open {baud} -> SerialOpenResult
// GET    /api/sessions/:id/devices/:mountId/serial?since=&waitMs= -> SerialReadResult
// POST   /api/sessions/:id/devices/:mountId/serial/write {data}
// POST   /api/sessions/:id/devices/:mountId/serial/close
// POST   /api/sessions/:id/devices/:mountId/logcat/start {filter?} -> DeviceLogcatStart
// GET    /api/sessions/:id/devices/:mountId/logcat?since= -> DeviceLogcatRead
// POST   /api/sessions/:id/devices/:mountId/logcat/stop
