// 对外请求的代理：经代理转发、NO_PROXY 与回环直连、诊断「网络代理」一项的显示、Windows 系统代理的纯函数。
// 全局代理影响整个进程，每条用例结束都恢复；测试文件在独立进程里跑（node --test 每个文件一个进程）。
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import {
  configureProxy,
  describeRoute,
  isLoopbackHost,
  parseResolveProxyString,
  proxyOverrideToNoProxy,
  proxyStatus,
  routeForUrl,
} from '../src/net/proxy.js';
import { proxyCheck } from '../src/doctor.js';

const FAKE_HOST = 'official-models.test';

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

/** 本地目标服务器：代理把请求转发到这里，响应体带路径便于断言。 */
async function startTarget(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`target:${req.url ?? '/'}`);
  });
  const port = await listen(server);
  return { port, close: () => closeServer(server) };
}

interface SeenRequest {
  method: string;
  url: string;
}

/**
 * 本地 HTTP 代理：普通请求按绝对地址转发，CONNECT 建立隧道，目标一律指向本地目标服务器；
 * 记录收到的请求。转发用 agent: false，避免自己的回环请求又进全局代理。
 */
async function startProxy(targetPort: number): Promise<{
  port: number;
  seen: SeenRequest[];
  close: () => Promise<void>;
}> {
  const seen: SeenRequest[] = [];
  // CONNECT 隧道不归 closeAllConnections 管，记下底层连接，关闭时逐个断开
  const sockets = new Set<net.Socket>();
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method ?? '', url: req.url ?? '' });
    const target = new URL(req.url ?? '/', 'http://local.invalid');
    const upstream = http.request(
      {
        agent: false,
        host: '127.0.0.1',
        port: targetPort,
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers: { ...req.headers, host: target.host },
      },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end('proxy error');
    });
    req.pipe(upstream);
  });
  server.on('connect', (req, socket) => {
    seen.push({ method: 'CONNECT', url: req.url ?? '' });
    socket.on('error', () => undefined);
    const upstream = net.connect(targetPort, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  const port = await listen(server);
  return {
    port,
    seen,
    close: () => {
      for (const socket of sockets) socket.destroy();
      return closeServer(server);
    },
  };
}

function getText(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () => resolve(body));
      })
      .on('error', reject);
  });
}

test('设了 HTTP_PROXY：全局 fetch 与 http.get 都经代理转发', async () => {
  const target = await startTarget();
  const proxy = await startProxy(target.port);
  const proxyUrl = `http://127.0.0.1:${proxy.port}`;
  const restore = configureProxy({ env: { HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, NO_PROXY: '' } });
  try {
    const res = await fetch(`http://${FAKE_HOST}/ping`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'target:/ping');
    assert.ok(
      proxy.seen.some((item) => item.url.includes(FAKE_HOST)),
      `代理应收到发往 ${FAKE_HOST} 的请求：${JSON.stringify(proxy.seen)}`,
    );

    assert.equal(await getText(`http://${FAKE_HOST}/raw`), 'target:/raw');
    assert.ok(proxy.seen.some((item) => item.url.includes('/raw')), 'http.get 也应经代理');
  } finally {
    restore();
    await proxy.close();
    await target.close();
  }
});

test('没有 setGlobalProxyFromEnv 的运行时：undici 的 Agent 接管全局 fetch', async () => {
  const target = await startTarget();
  const proxy = await startProxy(target.port);
  const proxyUrl = `http://127.0.0.1:${proxy.port}`;
  const module = http as unknown as { setGlobalProxyFromEnv?: unknown };
  const original = module.setGlobalProxyFromEnv;
  delete module.setGlobalProxyFromEnv;
  const restore = configureProxy({ env: { HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl } });
  try {
    const res = await fetch(`http://${FAKE_HOST}/undici`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'target:/undici');
    assert.ok(proxy.seen.length > 0, 'fetch 应经代理');
  } finally {
    restore();
    module.setGlobalProxyFromEnv = original;
    await proxy.close();
    await target.close();
  }
});

test('NO_PROXY 里的主机直连；回环地址即使不在 NO_PROXY 里也直连', async () => {
  const target = await startTarget();
  const proxy = await startProxy(target.port);
  const proxyUrl = `http://127.0.0.1:${proxy.port}`;

  const restoreListed = configureProxy({ env: { HTTP_PROXY: proxyUrl, NO_PROXY: '127.0.0.1' } });
  try {
    assert.equal(await getText(`http://127.0.0.1:${target.port}/listed`), 'target:/listed');
    assert.equal(proxy.seen.length, 0, 'NO_PROXY 里的地址不应进代理');
  } finally {
    restoreListed();
  }

  // NO_PROXY 里非回环的主机：直连解析不到这个域名，请求不会被代理接走
  const restoreHost = configureProxy({ env: { HTTP_PROXY: proxyUrl, NO_PROXY: 'not-proxied.test' } });
  try {
    await assert.rejects(fetch('http://not-proxied.test/direct'));
    assert.equal(proxy.seen.length, 0, 'NO_PROXY 里的主机直连');
  } finally {
    restoreHost();
  }

  const restoreEmpty = configureProxy({ env: { HTTP_PROXY: proxyUrl } });
  try {
    assert.equal(await getText(`http://127.0.0.1:${target.port}/loopback`), 'target:/loopback');
    assert.equal(await getText(`http://localhost:${target.port}/loopback`), 'target:/loopback');
    assert.equal(proxy.seen.length, 0, '回环地址一律直连');
  } finally {
    restoreEmpty();
    await proxy.close();
    await target.close();
  }
});

test('没有代理变量时直连，行为与不配置相同', async () => {
  const target = await startTarget();
  const proxy = await startProxy(target.port);
  const restore = configureProxy({ env: {} });
  try {
    assert.equal(await getText(`http://127.0.0.1:${target.port}/direct`), 'target:/direct');
    assert.equal(proxy.seen.length, 0);
    assert.deepEqual(proxyStatus(), { kind: 'direct' });
    assert.deepEqual(routeForUrl('https://example.com/'), { direct: true });
  } finally {
    restore();
    await proxy.close();
    await target.close();
  }
});

test('诊断「网络代理」：有代理时显示主机与端口、来源，不显示账号密码', () => {
  const restoreEnv = configureProxy({
    env: { HTTP_PROXY: 'http://user:secret@127.0.0.1:7897', HTTPS_PROXY: 'http://user:secret@127.0.0.1:7897' },
  });
  try {
    const item = proxyCheck();
    assert.equal(item.title, '网络代理');
    assert.equal(item.status, 'ok');
    assert.match(item.detail, /127\.0\.0\.1:7897/);
    assert.match(item.detail, /环境变量/);
    assert.doesNotMatch(item.detail, /secret|user/);
  } finally {
    restoreEnv();
  }

  const restoreSystem = configureProxy({
    system: { resolved: 'PROXY 127.0.0.1:7897; DIRECT', override: '<local>;10.*' },
  });
  try {
    const item = proxyCheck();
    assert.match(item.detail, /127\.0\.0\.1:7897/);
    assert.match(item.detail, /Windows 系统代理/);
  } finally {
    restoreSystem();
  }

  const restoreDirect = configureProxy({ env: {} });
  try {
    const item = proxyCheck();
    assert.equal(item.status, 'ok');
    assert.match(item.detail, /直连（没有设置代理）/);
  } finally {
    restoreDirect();
  }
});

test('去向与报错描述：地址决定直连还是哪个代理', () => {
  const restore = configureProxy({
    env: { HTTPS_PROXY: 'http://10.0.0.9:3128', NO_PROXY: 'intranet.test' },
  });
  try {
    const proxied = routeForUrl('https://api.openai.com/v1/models');
    assert.deepEqual(proxied, { direct: false, host: '10.0.0.9', port: 3128 });
    assert.equal(describeRoute(proxied), '经代理 10.0.0.9:3128');

    const listed = routeForUrl('https://sub.intranet.test/ping');
    assert.deepEqual(listed, { direct: true });
    assert.equal(describeRoute(listed), '直连');

    assert.deepEqual(routeForUrl('http://localhost:8481/'), { direct: true });
    // 只设了 HTTPS_PROXY 时 HTTP 直连
    assert.deepEqual(routeForUrl('http://api.openai.com/'), { direct: true });
  } finally {
    restore();
  }
});

test('代理变量无效时报错，错误里带变量名（账号密码已隐去）', () => {
  assert.throws(
    () => configureProxy({ env: { HTTPS_PROXY: '127.0.0.1:7897' } }),
    (err: unknown) => /HTTPS_PROXY/.test((err as Error).message) && /127\.0\.0\.1:7897/.test((err as Error).message),
  );
  assert.throws(
    () => configureProxy({ env: { HTTP_PROXY: 'socks5://127.0.0.1:1080' } }),
    (err: unknown) => /HTTP_PROXY/.test((err as Error).message) && /http/.test((err as Error).message),
  );
  assert.deepEqual(proxyStatus(), { kind: 'direct' });
});

test('Windows：resolveProxy 返回值解析', () => {
  assert.deepEqual(parseResolveProxyString('PROXY 127.0.0.1:7897; DIRECT'), {
    proxy: { protocol: 'http:', host: '127.0.0.1', port: 7897 },
    direct: true,
  });
  assert.deepEqual(parseResolveProxyString('DIRECT'), { direct: true });
  assert.deepEqual(parseResolveProxyString('SOCKS5 127.0.0.1:1080'), {
    proxy: { protocol: 'socks5:', host: '127.0.0.1', port: 1080 },
    direct: false,
  });
  // 第一个支持的代理优先（PAC 给出多个时按顺序用）
  assert.deepEqual(parseResolveProxyString('PROXY a.example:8000; PROXY b.example:8001; DIRECT'), {
    proxy: { protocol: 'http:', host: 'a.example', port: 8000 },
    direct: true,
  });
  assert.deepEqual(parseResolveProxyString('PROXY [::1]:7897'), {
    proxy: { protocol: 'http:', host: '::1', port: 7897 },
    direct: false,
  });
});

test('Windows：ProxyOverride 转成 NO_PROXY（<local> 没有对应写法，IPv4 通配展开成区间）', () => {
  assert.equal(
    proxyOverrideToNoProxy('<local>;*.insta360.cn;10.*;192.168.*;172.16.*;localhost'),
    '*.insta360.cn,10.0.0.0-10.255.255.255,192.168.0.0-192.168.255.255,172.16.0.0-172.16.255.255,localhost',
  );
  assert.equal(proxyOverrideToNoProxy(''), '');
  assert.equal(proxyOverrideToNoProxy('*'), '*');
});

test('回环地址判定', () => {
  for (const host of ['localhost', 'app.localhost', '127.0.0.1', '127.9.9.9', '::1', '[::1]']) {
    assert.equal(isLoopbackHost(host), true, host);
  }
  for (const host of ['example.com', '10.0.0.1', '128.0.0.1']) {
    assert.equal(isLoopbackHost(host), false, host);
  }
});
