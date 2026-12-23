import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Crawler } from '../src/discovery/crawler.js';
import { Logger } from '../src/util/logger.js';

/**
 * FUN-001: a route list is the owner saying what the application has, so a map that lacks
 * one of those routes has to say so, and why. Before this the only trace was a "Skipped"
 * line somewhere in the middle of the log, and a route that redirected or served a file left
 * none at all.
 *
 * One application with every way a listed route can fail to become a page: excluded by the
 * crawl boundary, past the per-route cap, a file download, a redirect onto a page already
 * mapped, and a JSON document. And the twin case, where every listed route maps, which has to
 * say that rather than nothing.
 */
const HTML = (title: string) => `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>`;

describe('the routes you listed that were not mapped are named, with the reason', () => {
  let server: Server;
  let baseUrl: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let artifactDir: string;
  const logger = new Logger('error', {}, () => {});

  const crawl = async (seedUrls: string[], overrides: Record<string, unknown> = {}) => {
    const crawler = new Crawler(context, {
      baseUrl: `${baseUrl}/`, artifactDir, navigationTimeoutMs: 15_000, auth: { strategy: 'none' },
      budget: {
        allowedHosts: ['127.0.0.1'], excludedPathPrefixes: ['/admin'], maxDepth: 2, maxPages: 30, maxActions: 100,
        maxInstancesPerRouteShape: 2, timeoutSeconds: 90, allowPrivateNetworks: true, respectRobotsTxt: false,
        interactionMode: 'links', allowStateChangingClicks: false, seedUrls, useSitemap: true, ...overrides
      } as never
    }, logger);
    return crawler.run(`run-${Math.random().toString(36).slice(2)}`, 'worker-test');
  };

  /** The one summary line, so a reason elsewhere in the log cannot satisfy an assertion. */
  const summary = (log: string) => log.split('\n').find(line => /from your route list and the sitemap (was|were) (not )?mapped/.test(line)) ?? '';

  beforeAll(async () => {
    server = createServer((request, response) => {
      const path = (request.url ?? '/').split('?')[0]!;
      if (path === '/sitemap.xml') {
        response.writeHead(200, { 'content-type': 'application/xml' });
        response.end(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${baseUrl}/reports</loc></url></urlset>`);
        return;
      }
      if (path === '/old-home') { response.writeHead(302, { location: '/' }); response.end(); return; }
      // A listed route that moved: it is mapped, under the address it moved to.
      if (path === '/legacy-archive') { response.writeHead(301, { location: '/archive' }); response.end(); return; }
      if (path === '/export.csv') {
        response.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="export.csv"' });
        response.end('a,b\n1,2\n');
        return;
      }
      if (path === '/api/status') { response.writeHead(200, { 'content-type': 'application/json' }); response.end('{"ok":true}'); return; }
      const known = ['/', '/reports', '/archive', '/users', '/admin/tools', '/items/1', '/items/2', '/items/3'];
      if (!known.includes(path)) { response.writeHead(404, { 'content-type': 'text/html' }); response.end(HTML('Not found')); return; }
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(HTML(path));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-unmapped-'));
    pool = new BrowserPool(true, logger);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 8000, navigationTimeoutMs: 15_000 });
  }, 120_000);

  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise<void>(resolve => server?.close(() => resolve()));
    if (artifactDir) await rm(artifactDir, { recursive: true, force: true });
  });

  test('each route that did not become a page is named once, with why', async () => {
    const report = await crawl(['/users', '/admin/tools', '/items/1', '/items/2', '/items/3', '/export.csv', '/old-home', '/api/status', '/legacy-archive']);
    const line = summary(report.progressLog);
    expect(line).toMatch(/5 of the 10 routes from your route list and the sitemap were not mapped/);
    expect(line).toMatch(/\/admin\/tools \(from your route list\): [^;]*\/admin/);
    expect(line).toMatch(/\/items\/3 \(from your route list\): 2 pages matching \/items\/\{id\} had already been mapped/);
    expect(line).toMatch(/\/export\.csv \(from your route list\): it serves a file download/);
    expect(line).toMatch(/\/old-home \(from your route list\): it redirected to \/, which was already mapped/);
    expect(line).toMatch(/\/api\/status \(from your route list\): it was opened and answered with something other than a page/);
    // What was mapped is not listed as missed.
    for (const mapped of ['/users ', '/items/1 ', '/items/2 ', '/reports ', '/legacy-archive ']) expect(line).not.toContain(mapped);
    expect(report.pages.map(p => p.route)).toContain('/archive');
  }, 120_000);

  test('a route still waiting when the budget stops the crawl says so', async () => {
    const report = await crawl(['/users', '/items/1', '/items/2'], { maxPages: 2 });
    const line = summary(report.progressLog);
    expect(line).toMatch(/not mapped/);
    expect(line).toMatch(/the crawl stopped on its budget before reaching it/);
  }, 120_000);

  test('when every listed route is mapped, the log says that instead of nothing', async () => {
    const report = await crawl(['/users', '/items/1']);
    expect(summary(report.progressLog)).toMatch(/All 3 routes from your route list and the sitemap were mapped/);
  }, 120_000);
});
