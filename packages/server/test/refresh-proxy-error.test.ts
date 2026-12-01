// 官方模型表刷新失败时，报错写明这次请求的去向：直连，或经哪个代理（主机:端口）。
// 走向只由 net/proxy.ts 判断；这里确认抓取失败的报错带上了它。
// 全局代理影响整个进程，每条用例结束都恢复；测试文件在独立进程里跑（node --test 每个文件一个进程）。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadModelPrices, refreshVendorPrices, updateVendorConfig } from '../src/model/index.js';
import { configureProxy } from '../src/net/proxy.js';

/** 非回环的抓取地址：设了代理时才会经代理转发。 */
const REMOTE = 'http://official-models.test';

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

async function withHome(fn: () => Promise<void>): Promise<void> {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-refresh-proxy-'));
  try {
    loadModelPrices(home);
    await fn();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** 一律 403 的假代理：不转发，只证明请求确实到了它这里。 */
async function startForbiddenProxy(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer((_req, res) => {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('blocked');
  });
  const port = await listen(server);
  return { port, close: () => closeServer(server) };
}

test('设了 HTTP_PROXY：规则页与型号页抓取失败都写明「经代理 主机:端口」', async () => {
  const proxy = await startForbiddenProxy();
  // 索引页返回一个型号页链接，型号页由代理返回 403：覆盖 fetchIndexText 之后的逐页抓取。
  const index = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`型号页：${REMOTE}/model-a`);
  });
  const indexPort = await listen(index);
  const restore = configureProxy({ env: { HTTP_PROXY: `http://127.0.0.1:${proxy.port}` } });
  try {
    await withHome(async () => {
      updateVendorConfig('anthropic', {
        source: `${REMOTE}/pricing`,
        rules: [{ type: 'json', url: `${REMOTE}/pricing`, path: 'models' }],
      });
      await assert.rejects(refreshVendorPrices('anthropic'), (err: unknown) => {
        const message = (err as Error).message;
        assert.match(message, new RegExp(`请求失败（经代理 127\\.0\\.0\\.1:${proxy.port}）：HTTP 403`), message);
        return true;
      });

      updateVendorConfig('anthropic', {
        source: `http://127.0.0.1:${indexPort}/index`,
        rules: [
          {
            type: 'pages',
            url: `http://127.0.0.1:${indexPort}/index`,
            link: `(${REMOTE}/model-a)`,
            model: 'link',
            fields: { input: 'Input' },
          },
        ],
      });
      // 索引页在回环地址直连；它给出的型号页是非回环地址，经代理后 403。
      await assert.rejects(refreshVendorPrices('anthropic'), (err: unknown) => {
        const message = (err as Error).message;
        assert.match(message, /页面 http:\/\/official-models\.test\/model-a 抓取失败/, message);
        assert.match(message, new RegExp(`请求失败（经代理 127\\.0\\.0\\.1:${proxy.port}）：HTTP 403`), message);
        return true;
      });
    });
  } finally {
    restore();
    await closeServer(index);
    await proxy.close();
  }
});

test('没有代理变量：抓取失败写明「直连」', async () => {
  const target = http.createServer((_req, res) => {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('forbidden');
  });
  const port = await listen(target);
  const restore = configureProxy({ env: {} });
  try {
    await withHome(async () => {
      updateVendorConfig('anthropic', {
        source: `http://127.0.0.1:${port}/pricing`,
        rules: [{ type: 'json', url: `http://127.0.0.1:${port}/pricing`, path: 'models' }],
      });
      await assert.rejects(refreshVendorPrices('anthropic'), (err: unknown) => {
        const message = (err as Error).message;
        assert.match(message, /请求失败（直连）：HTTP 403/, message);
        return true;
      });
    });
  } finally {
    restore();
    await closeServer(target);
  }
});
