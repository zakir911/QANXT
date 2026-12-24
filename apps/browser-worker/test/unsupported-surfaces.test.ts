import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DiscoveryCompletionReport } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Crawler } from '../src/discovery/crawler.js';
import { Logger } from '../src/util/logger.js';

/**
 * TSC-001: what discovery cannot read — controls inside a shadow root, a canvas, a frame, a list
 * that loads as it is scrolled — is reported with the pages it is on. Each fixture has a control
 * beside it that must not be reported: a shadow root with no controls, a canvas icon, a hidden
 * frame, a long page that does not grow.
 */
describe('content discovery cannot read is named', () => {
  let server: Server;
  let pool: BrowserPool;
  let artifactDir: string;
  let base: string;
  const logger = new Logger('error', {}, () => {});
  const page = (title: string, body: string) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
  const rows = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `<p style="height:60px">Row ${from + i}</p>`).join('');

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      res.writeHead(200, { 'content-type': 'text/html' });
      if (path === '/widget') return res.end(page('Widget', `<h1>Widget</h1><div id="host"></div><div id="empty"></div>
        <script>
          const root = document.getElementById('host').attachShadow({ mode: 'open' });
          root.innerHTML = '<input aria-label="Amount"><button>Pay</button>';
          document.getElementById('empty').attachShadow({ mode: 'open' }).innerHTML = '<p>Only words</p>';
        </script>`));
      if (path === '/chart') return res.end(page('Chart', '<h1>Chart</h1><canvas width="400" height="200" style="width:400px;height:200px"></canvas><canvas width="24" height="24"></canvas><canvas style="visibility:hidden;width:400px;height:200px"></canvas>'));
      if (path === '/embed') return res.end(page('Embed', '<h1>Embed</h1><iframe src="/inner" style="width:400px;height:200px"></iframe><iframe src="/inner" style="display:none"></iframe>'));
      if (path === '/inner') return res.end(page('Inner', '<button>Inside</button>'));
      if (path.startsWith('/feed/')) return res.end(page('Feed', `<h1>Feed</h1><div id="list">${rows(40)}</div>
        <script>
          let next = 40;
          addEventListener('scroll', () => {
            if (innerHeight + scrollY >= document.body.scrollHeight - 10 && next < 200) {
              const list = document.getElementById('list');
              for (let i = 0; i < 20; i++) { const p = document.createElement('p'); p.style.height = '60px'; p.textContent = 'Row ' + (next++); list.appendChild(p); }
            }
          });
        </script>`));
      if (path === '/long') return res.end(page('Long', `<h1>Long</h1>${rows(60)}`));
      // Grows on a timer whether or not anybody scrolls: a live feed, not a list loaded on scroll.
      if (path === '/ticker') return res.end(page('Ticker', `<h1>Ticker</h1><div id="list">${rows(40)}</div>
        <script>
          setInterval(() => { const list = document.getElementById('list'); for (let i = 0; i < 6; i++) { const p = document.createElement('p'); p.style.height = '60px'; p.textContent = 'Tick'; list.appendChild(p); } }, 100);
        </script>`));
      return res.end(page('Home', '<a href="/widget">Widget</a> <a href="/chart">Chart</a> <a href="/embed">Embed</a> <a href="/feed/1">Feed</a> <a href="/feed/2">Other feed</a> <a href="/long">Long</a> <a href="/ticker">Ticker</a>'));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-unsupported-'));
  }, 120_000);

  afterAll(async () => {
    await pool?.close();
    if (artifactDir) await rm(artifactDir, { recursive: true, force: true });
    await new Promise<void>(resolve => server?.close(() => resolve()));
  });

  test('each kind is reported once, with its pages, and the controls beside them are not', async () => {
    const context = await pool.createContext('chromium', { defaultTimeoutMs: 8000, navigationTimeoutMs: 15_000 });
    let report: DiscoveryCompletionReport;
    try {
      report = await new Crawler(context, {
        baseUrl: `${base}/`, artifactDir, navigationTimeoutMs: 15_000, auth: { strategy: 'none' },
        budget: {
          allowedHosts: ['127.0.0.1'], excludedPathPrefixes: ['/inner'], maxDepth: 3, maxPages: 20, maxActions: 30,
          maxInstancesPerRouteShape: 3, timeoutSeconds: 180, allowPrivateNetworks: true, respectRobotsTxt: false,
          interactionMode: 'navigation', allowStateChangingClicks: false, seedUrls: [], useSitemap: false
        } as never
      }, logger).run('surfaces', 'worker-test');
    } finally { await context.close().catch(() => undefined); }

    const limits = Object.fromEntries((report.limitsReached ?? [])
      .filter(l => l.kind === 'unsupported-surface').map(l => [l.subject, l]));
    expect(Object.keys(limits).sort(), JSON.stringify(report.limitsReached)).toEqual(['canvas', 'frames', 'infinite scroll', 'shadow DOM']);
    expect(limits['shadow DOM']).toMatchObject({ count: 1, examples: ['/widget'], reason: '2 controls inside shadow roots, which discovery does not read, so they are not mapped or tested' });
    expect(limits['canvas']).toMatchObject({ count: 1, examples: ['/chart'], reason: expect.stringMatching(/^1 canvas drawn on the page/) });
    expect(limits['frames']).toMatchObject({ count: 1, examples: ['/embed'], reason: expect.stringMatching(/^1 frame whose content/) });
    // One instance of a route shape is scrolled: /feed/2 is the same screen as /feed/1.
    expect(limits['infinite scroll']).toMatchObject({ count: 1, examples: ['/feed/1'] });
    // The pages themselves are still mapped.
    expect(report.pages.map(p => p.route).sort()).toEqual(['/', '/chart', '/embed', '/feed/1', '/feed/2', '/long', '/ticker', '/widget']);
  }, 180_000);
});
