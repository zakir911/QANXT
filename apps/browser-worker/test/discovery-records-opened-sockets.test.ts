import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Crawler } from '../src/discovery/crawler.js';
import { Logger } from '../src/util/logger.js';

/**
 * Defect 234: the sockets an application opens, recorded from the browser.
 *
 * The origin check found a socket only where the root page or its scripts spelled the address
 * out, or on five conventional paths. An application that builds the address at run time — a
 * feed id, a room, a tenant — opens a socket nothing could name. The browser knows exactly
 * which it opened. Path only: the query here carries a token, and a token is not evidence.
 */
describe('discovery records the sockets the browser opens', () => {
  let server: Server;
  let pool: BrowserPool;
  let artifactDir: string;
  let base: string;
  const upgraded: import('node:stream').Duplex[] = [];
  const logger = new Logger('error', {}, () => {});

  beforeAll(async () => {
    server = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Live</title></head><body>
        <h1>Live feed</h1>
        <script>
          const feed = ['feed', 7].join('-');
          new WebSocket('ws://' + location.host + '/rt/' + feed + '?token=secret-abc');
          try { new WebSocket('ws://elsewhere.invalid/other'); } catch (e) {}
        </script></body></html>`);
    });
    server.on('upgrade', (req, socket) => {
      const accept = createHash('sha1')
        .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.on('error', () => {});
      upgraded.push(socket);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-sockets-'));
  }, 120_000);

  afterAll(async () => {
    await pool?.close();
    if (artifactDir) await rm(artifactDir, { recursive: true, force: true });
    for (const socket of upgraded) socket.destroy();
    server?.closeAllConnections?.();
    await new Promise<void>(resolve => server?.close(() => resolve()));
  });

  test('a run-time socket address is recorded by path, and another host\'s is not', async () => {
    const context = await pool.createContext('chromium', { defaultTimeoutMs: 8000, navigationTimeoutMs: 15_000 });
    const crawler = new Crawler(context, {
      baseUrl: `${base}/`,
      artifactDir,
      navigationTimeoutMs: 15_000,
      auth: { strategy: 'none' },
      budget: {
        allowedHosts: ['127.0.0.1'], excludedPathPrefixes: [], maxDepth: 2, maxPages: 5, maxActions: 10,
        maxInstancesPerRouteShape: 3, timeoutSeconds: 60, allowPrivateNetworks: true, respectRobotsTxt: false,
        interactionMode: 'links', allowStateChangingClicks: false, seedUrls: [], useSitemap: false
      } as never
    }, logger);
    const report = await crawler.run('sockets', 'worker-test');
    await context.close().catch(() => undefined);

    expect(report.webSockets?.map(s => s.path)).toEqual(['/rt/feed-7']);
    expect(JSON.stringify(report.webSockets)).not.toContain('secret-abc');
  }, 120_000);
});
