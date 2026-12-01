// 对外请求的代理：进程启动时调用 configureProxy() 一次，让本进程的全局 fetch 与 http/https 的默认
// Agent 按标准环境变量（HTTP_PROXY / HTTPS_PROXY / NO_PROXY，大小写都认）转发；桌面版在 Windows 上
// 把 Electron 解析到的系统代理传进来，有环境变量时以环境变量为准。
// 回环地址一律直连：工作站经回环访问本机主机上下文、自己的界面与转发，经代理会连不上。
import http from 'node:http';
import { createRequire } from 'node:module';

export type ProxySource = 'env' | 'system';

export interface ProxyEndpoint {
  host: string;
  port: number;
}

/** 桌面版从 Electron 拿到的系统代理：`resolveProxy` 的返回值与注册表里的 ProxyOverride。 */
export interface SystemProxyInput {
  /** 形如 "PROXY 127.0.0.1:7897; DIRECT" 或 "DIRECT"。 */
  resolved: string;
  /** 形如 "<local>;10.*;192.168.*"（注册表 HKCU\\...\\Internet Settings 的 ProxyOverride）。 */
  override?: string;
}

export interface ProxyStatus {
  kind: 'direct' | 'proxy';
  source?: ProxySource;
  http?: ProxyEndpoint;
  https?: ProxyEndpoint;
  /** 系统代理只给了工作站不支持的协议（如 SOCKS5）时的原样描述。 */
  unsupported?: string;
}

/** 一次请求的去向：直连，或者经哪个代理（主机与端口）。 */
export interface ProxyRoute {
  direct: boolean;
  host?: string;
  port?: number;
}

export interface ConfigureProxyOptions {
  /** Windows 系统代理；环境变量里有代理时忽略。 */
  system?: SystemProxyInput;
  /** 读取代理变量的来源，默认 process.env。 */
  env?: NodeJS.ProcessEnv;
}

interface ActiveProxy {
  status: ProxyStatus;
  /** 生效的 NO_PROXY 条目（已展开 IPv4 通配，含回环）。 */
  entries: string[];
}

/**
 * 回环地址的例外条目：Node 的 NO_PROXY 不认 CIDR，127.0.0.0/8 用区间表达（Node 24.14 起支持区间）。
 * 回环地址在 routeForUrl 里按地址本身判断，这里同时写进 NO_PROXY，让 Node 的默认 Agent 也直连。
 */
const LOOPBACK_ENTRIES = ['localhost', '127.0.0.1', '::1', '[::1]', '127.0.0.0-127.255.255.255'];

let active: ActiveProxy | null = null;
let restoreGlobal: (() => void) | undefined;

function reset(): void {
  if (restoreGlobal) {
    restoreGlobal();
    restoreGlobal = undefined;
  }
  active = null;
}

/** 代理变量：小写优先（Node 的规则），空串按没设处理。 */
function proxyVar(env: NodeJS.ProcessEnv, name: 'HTTP_PROXY' | 'HTTPS_PROXY' | 'NO_PROXY'): string | undefined {
  return (env[name.toLowerCase()] ?? env[name])?.trim() || undefined;
}

function redactCredentials(value: string): string {
  return value.replace(/(\/\/)[^/@\s]+@/, '$1***@');
}

interface ParsedProxyUrl {
  url: string;
  endpoint: ProxyEndpoint;
}

function parseProxyUrl(raw: string | undefined, key: string): ParsedProxyUrl | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(
      `代理设置无效：${key}=${redactCredentials(value)}（要写成 http://主机:端口，例如 http://127.0.0.1:7897）`,
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `代理设置无效：${key}=${redactCredentials(value)} 是 ${parsed.protocol}，工作站只支持 http:// 与 https:// 代理`,
    );
  }
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
  return { url: value, endpoint: { host: parsed.hostname, port } };
}

/** 把 `10.*`、`172.16.*`、`192.168.1.*` 这类 IPv4 通配展开成 Node 认的区间。 */
function ipv4WildcardRange(entry: string): string | undefined {
  const parts = entry.split('.');
  if (parts.length < 2 || parts.length > 4 || parts[parts.length - 1] !== '*') return undefined;
  const fixed = parts.slice(0, -1);
  if (!fixed.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return undefined;
  const missing = 4 - fixed.length;
  const start = [...fixed, ...new Array<string>(missing).fill('0')].join('.');
  const end = [...fixed, ...new Array<string>(missing).fill('255')].join('.');
  return `${start}-${end}`;
}

function normalizeNoProxy(parts: string[]): string[] {
  const out: string[] = [];
  for (const raw of parts) {
    const entry = raw.trim();
    if (!entry) continue;
    // <local> 指「不带点的单段主机名」，NO_PROXY 没有对应的写法
    if (entry.toLowerCase() === '<local>') continue;
    const value = ipv4WildcardRange(entry) ?? entry;
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

function withLoopback(entries: string[]): string[] {
  const out = [...entries];
  for (const entry of LOOPBACK_ENTRIES) if (!out.includes(entry)) out.push(entry);
  return out;
}

/** 注册表 ProxyOverride → NO_PROXY：分号分隔，`<local>` 与 IPv4 通配按 NO_PROXY 的写法转换。 */
export function proxyOverrideToNoProxy(override: string): string {
  return normalizeNoProxy(override.split(';')).join(',');
}

export interface SystemProxyChoice {
  protocol: 'http:' | 'https:' | 'socks5:';
  host: string;
  port: number;
}

function hostPort(target: string): { host: string; port: number } | undefined {
  if (target.startsWith('[')) {
    const end = target.indexOf(']');
    if (end < 0) return undefined;
    const match = /^:(\d+)$/.exec(target.slice(end + 1));
    return match ? { host: target.slice(1, end), port: Number(match[1]) } : undefined;
  }
  const match = /^(.+):(\d+)$/.exec(target);
  return match ? { host: match[1]!, port: Number(match[2]) } : undefined;
}

/** Electron resolveProxy 的返回值 → 代理；形如 "PROXY a:1; PROXY b:2; DIRECT"，按给出的顺序取第一个。 */
export function parseResolveProxyString(resolved: string): { proxy?: SystemProxyChoice; direct: boolean } {
  let direct = false;
  let chosen: SystemProxyChoice | undefined;
  let socks: SystemProxyChoice | undefined;
  for (const part of resolved.split(';')) {
    const [kind, target] = part.trim().split(/\s+/, 2);
    if (!kind) continue;
    const type = kind.toUpperCase();
    if (type === 'DIRECT') {
      direct = true;
      continue;
    }
    const address = target ? hostPort(target) : undefined;
    if (!address) continue;
    const protocol =
      type === 'HTTPS' ? 'https:' : type === 'PROXY' ? 'http:' : /^SOCKS/.test(type) ? 'socks5:' : undefined;
    if (!protocol) continue;
    const choice: SystemProxyChoice = { protocol, ...address };
    if (protocol === 'socks5:') {
      socks ??= choice;
    } else {
      chosen ??= choice;
    }
  }
  const proxy = chosen ?? socks;
  return { ...(proxy ? { proxy } : {}), direct };
}

function ipv4Number(host: string): number | undefined {
  const parts = host.split('.');
  if (parts.length !== 4) return undefined;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined;
    const octet = Number(part);
    if (octet > 255) return undefined;
    value = value * 256 + octet;
  }
  return value;
}

/** 回环地址：localhost（含子域）、127.0.0.0/8、::1。 */
export function isLoopbackHost(host: string): boolean {
  const value = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (value === 'localhost' || value.endsWith('.localhost')) return true;
  if (value === '::1' || value === '0:0:0:0:0:0:0:1') return true;
  const ipv4 = ipv4Number(value);
  return ipv4 !== undefined && ipv4 >>> 24 === 127;
}

function matchesNoProxy(host: string, port: number, entries: string[]): boolean {
  const value = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const ipv4 = ipv4Number(value);
  for (const raw of entries) {
    const entry = raw.trim().toLowerCase();
    if (!entry) continue;
    if (entry === '*') return true;
    const range = /^(\d{1,3}(?:\.\d{1,3}){3})-(\d{1,3}(?:\.\d{1,3}){3})$/.exec(entry);
    if (range) {
      const from = ipv4Number(range[1]!);
      const to = ipv4Number(range[2]!);
      if (ipv4 !== undefined && from !== undefined && to !== undefined && ipv4 >= from && ipv4 <= to) return true;
      continue;
    }
    // host:port（IPv6 条目自带冒号，不参与这种写法）
    const withPort = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(entry);
    if (withPort && Number(withPort[2]) !== port) continue;
    const hostPart = withPort ? withPort[1]! : entry;
    // .example.com / *.example.com / example.com 都覆盖子域与 example.com 本身（与 Node 的默认 Agent 一致）
    const base = hostPart.replace(/^\[|\]$/g, '').replace(/^\*?\./, '');
    if (value === base || value.endsWith(`.${base}`)) return true;
  }
  return false;
}

function proxyForProtocol(status: ProxyStatus, protocol: string): ProxyEndpoint | undefined {
  if (status.kind !== 'proxy') return undefined;
  if (protocol === 'http:') return status.http;
  if (protocol === 'https:') return status.https;
  return undefined;
}

/** 不传参数时返回模块现在记录的代理状态；没有配置过就是直连。 */
export function proxyStatus(): ProxyStatus {
  return active?.status ?? { kind: 'direct' };
}

/** 某个地址这次是直连还是经哪个代理。供请求失败时写进报错。 */
export function routeForUrl(url: string | URL): ProxyRoute {
  if (!active) return { direct: true };
  let parsed: URL;
  try {
    parsed = typeof url === 'string' ? new URL(url) : url;
  } catch {
    return { direct: true };
  }
  const proxy = proxyForProtocol(active.status, parsed.protocol);
  if (!proxy) return { direct: true };
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
  if (isLoopbackHost(parsed.hostname)) return { direct: true };
  if (matchesNoProxy(parsed.hostname, port, active.entries)) return { direct: true };
  return { direct: false, host: proxy.host, port: proxy.port };
}

/** 给报错用的短描述：「直连」或「经代理 127.0.0.1:7897」。 */
export function describeRoute(route: ProxyRoute): string {
  return route.direct ? '直连' : `经代理 ${route.host}:${route.port}`;
}

/** 把代理接到进程的默认 Agent 与全局 fetch 上。 */
function applyGlobal(urls: { httpProxy?: string; httpsProxy?: string }, entries: string[]): void {
  const noProxy = entries.join(',');
  // Node 24.14 起自带：同时接管全局 fetch 与 http/https 的默认 Agent。
  const builtin = (
    http as unknown as { setGlobalProxyFromEnv?: (env: Record<string, string>) => () => void }
  ).setGlobalProxyFromEnv;
  if (typeof builtin === 'function') {
    const proxyEnv: Record<string, string> = { no_proxy: noProxy, NO_PROXY: noProxy };
    if (urls.httpProxy) proxyEnv.http_proxy = proxyEnv.HTTP_PROXY = urls.httpProxy;
    if (urls.httpsProxy) proxyEnv.https_proxy = proxyEnv.HTTPS_PROXY = urls.httpsProxy;
    restoreGlobal = builtin(proxyEnv);
    return;
  }
  // 没有内置接口的运行时：undici 的 EnvHttpProxyAgent 只接管全局 fetch；http/https 的默认 Agent
  // 不做代理（本进程对外的 http/https 请求只有回环转发与预览探测，走 NO_PROXY 直连）。
  const undici = createRequire(import.meta.url)('undici') as typeof import('undici');
  const previous = undici.getGlobalDispatcher();
  undici.setGlobalDispatcher(
    new undici.EnvHttpProxyAgent({
      httpProxy: urls.httpProxy ?? '',
      httpsProxy: urls.httpsProxy ?? '',
      noProxy,
    }),
  );
  restoreGlobal = () => undici.setGlobalDispatcher(previous);
}

function systemStatus(input: SystemProxyInput): ProxyStatus {
  const parsed = parseResolveProxyString(input.resolved);
  if (!parsed.proxy || parsed.proxy.protocol === 'socks5:') {
    if (parsed.proxy) {
      return {
        kind: 'direct',
        unsupported: `${parsed.proxy.protocol.replace(':', '').toUpperCase()} ${parsed.proxy.host}:${parsed.proxy.port}`,
      };
    }
    return { kind: 'direct' };
  }
  const endpoint = { host: parsed.proxy.host, port: parsed.proxy.port };
  return { kind: 'proxy', source: 'system', http: endpoint, https: endpoint };
}

/**
 * 按环境变量或系统代理配置本进程的对外请求，进程启动时调用一次。
 * 返回值恢复调用前的全局设置并清掉记录的状态（测试用完调用）。
 */
export function configureProxy(options: ConfigureProxyOptions = {}): () => void {
  reset();
  const env = options.env ?? process.env;
  const envHttp = proxyVar(env, 'HTTP_PROXY');
  const envHttps = proxyVar(env, 'HTTPS_PROXY');
  const envNoProxy = proxyVar(env, 'NO_PROXY') ?? '';

  let status: ProxyStatus;
  let entries: string[];
  let urls: { httpProxy?: string; httpsProxy?: string } = {};

  if (envHttp || envHttps) {
    const httpProxy = parseProxyUrl(envHttp, 'HTTP_PROXY');
    const httpsProxy = parseProxyUrl(envHttps, 'HTTPS_PROXY');
    // 只设了 HTTP_PROXY 时 HTTPS 也走它（与 Node 的 EnvHttpProxyAgent 一致）
    const https = httpsProxy ?? httpProxy;
    entries = withLoopback(normalizeNoProxy(envNoProxy.split(/[,\s]+/)));
    status = {
      kind: 'proxy',
      source: 'env',
      ...(httpProxy ? { http: httpProxy.endpoint } : {}),
      ...(https ? { https: https.endpoint } : {}),
    };
    urls = {
      ...(httpProxy ? { httpProxy: httpProxy.url } : {}),
      ...(https ? { httpsProxy: https.url } : {}),
    };
  } else if (options.system) {
    status = systemStatus(options.system);
    entries = withLoopback(normalizeNoProxy((options.system.override ?? '').split(';')));
    if (status.http && status.https) {
      const host = status.http.host.includes(':') ? `[${status.http.host}]` : status.http.host;
      const url = `http://${host}:${status.http.port}`;
      urls = { httpProxy: url, httpsProxy: url };
    }
  } else {
    status = { kind: 'direct' };
    entries = withLoopback([]);
  }

  if (urls.httpProxy || urls.httpsProxy) applyGlobal(urls, entries);
  active = { status, entries };
  return reset;
}
