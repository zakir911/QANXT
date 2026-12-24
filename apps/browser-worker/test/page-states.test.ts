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
 * TSC-050: the loading, empty and error states each page was seen in are recorded on it, with
 * what showed each. Beside them, the things that must not read as a state: a validation message
 * inside a form, a hidden error template, a long paragraph that happens to contain "no results",
 * and a page that loads with nothing to say.
 */
describe('page states seen while mapping', () => {
  let server: Server;
  let pool: BrowserPool;
  let artifactDir: string;
  let base: string;
  const logger = new Logger('error', {}, () => {});
  const page = (title: string, body: string) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      if (path === '/broken') { res.writeHead(500, { 'content-type': 'text/html' }); return res.end(page('Server error', '<p>Something went wrong.</p>')); }
      res.writeHead(200, { 'content-type': 'text/html' });
      if (path === '/payees') return res.end(page('Payees', '<table><tbody></tbody></table><p>No payees yet</p>'));
      if (path === '/orders') return res.end(page('Orders', `<div class="spinner" style="width:20px;height:20px">…</div><ul id="list"></ul>
        <script>setTimeout(() => { document.querySelector('.spinner').remove(); document.getElementById('list').innerHTML = '<li>Order 1</li>'; }, 700);</script>`));
      // Gone well before the network settles: only the reading taken as the document arrived sees it.
      if (path === '/quick') return res.end(page('Quick', `<div class="loader" style="width:20px;height:20px">…</div><p id="t"></p>
        <script>setTimeout(() => { document.querySelector('.loader').remove(); document.getElementById('t').textContent = 'Ready'; }, 300);</script>`));
      if (path === '/stuck') return res.end(page('Stuck', '<div role="progressbar" style="width:40px;height:10px"></div>'));
      if (path === '/statements') return res.end(page('Statements', `<div role="alert">We couldn't load your statements. Try again.</div>`));
      if (path === '/plain') return res.end(page('Plain', `<p>${'This guide explains what happens when a search finds no results and how to widen it with other words. '.repeat(1)}</p>
        <form><label>Name <input name="n"></label><span role="alert">This field could not be empty</span><button>Save</button></form>
        <div role="alert" style="display:none">Something went wrong</div>`));
      return res.end(page('Home', '<a href="/payees">Payees</a> <a href="/orders">Orders</a> <a href="/quick">Quick</a> <a href="/stuck">Stuck</a> <a href="/statements">Statements</a> <a href="/broken">Broken</a> <a href="/plain">Plain</a>'));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-states-'));
  }, 120_000);

  afterAll(async () => {
    await pool?.close();
    if (artifactDir) await rm(artifactDir, { recursive: true, force: true });
    await new Promise<void>(resolve => server?.close(() => resolve()));
  });

  test('each page carries the states it was seen in, and the controls carry none', async () => {
    const context = await pool.createContext('chromium', { defaultTimeoutMs: 8000, navigationTimeoutMs: 15_000 });
    let report: DiscoveryCompletionReport;
    try {
      report = await new Crawler(context, {
        baseUrl: `${base}/`, artifactDir, navigationTimeoutMs: 15_000, auth: { strategy: 'none' },
        budget: {
          allowedHosts: ['127.0.0.1'], excludedPathPrefixes: [], maxDepth: 3, maxPages: 20, maxActions: 30,
          maxInstancesPerRouteShape: 3, timeoutSeconds: 180, allowPrivateNetworks: true, respectRobotsTxt: false,
          interactionMode: 'navigation', allowStateChangingClicks: false, seedUrls: [], useSitemap: false
        } as never
      }, logger).run('states', 'worker-test');
    } finally { await context.close().catch(() => undefined); }

    const states = Object.fromEntries(report.pages.map(p => [p.route, p.states ?? []]));
    expect(states['/payees']).toEqual([{ kind: 'empty', evidence: '"No payees yet"' }]);
    expect(states['/orders']).toEqual([{ kind: 'loading', evidence: 'div.spinner showed while the page loaded' }]);
    expect(states['/quick']).toEqual([{ kind: 'loading', evidence: 'div.loader showed while the page loaded' }]);
    expect(states['/stuck']).toEqual([{ kind: 'loading', evidence: 'div was still showing 3 seconds after the page settled' }]);
    expect(states['/statements']).toEqual([{ kind: 'error', evidence: `"We couldn't load your statements. Try again."` }]);
    expect(states['/broken']).toEqual([{ kind: 'error', evidence: 'the page answered 500' }]);
    expect(states['/plain']).toEqual([]);
    expect(states['/']).toEqual([]);
  }, 180_000);
});
