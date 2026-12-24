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
 * TSC-004, TSC-056: the limits a crawl reached travel as data, not only as log lines — a route
 * mapped to its cap with the addresses it did not open, the budget stopping the crawl with what
 * was waiting, and a listed route that was not mapped with the reason.
 */
describe('the limits a crawl reached', () => {
  let server: Server;
  let pool: BrowserPool;
  let artifactDir: string;
  let base: string;
  const logger = new Logger('error', {}, () => {});
  const page = (title: string, body: string) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      if (path === '/hidden') { res.writeHead(404, { 'content-type': 'text/html' }); return res.end(page('Not found', '<h1>Not found</h1>')); }
      res.writeHead(200, { 'content-type': 'text/html' });
      if (path === '/records') return res.end(page('Records', Array.from({ length: 7 }, (_, i) => `<a href="/records/${i + 1}">Record ${i + 1}</a>`).join(' ')));
      if (path.startsWith('/records/')) return res.end(page('Record', `<h1>Record ${path.split('/')[2]}</h1>`));
      if (path === '/many') return res.end(page('Many', Array.from({ length: 12 }, (_, i) => `<a href="/topic-${i}">Topic ${i}</a>`).join(' ')));
      if (path.startsWith('/topic-')) return res.end(page('Topic', `<h1>${path}</h1>`));
      return res.end(page('Home', '<a href="/records">Records</a> <a href="/many">Many</a>'));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-limits-'));
  }, 120_000);

  afterAll(async () => {
    await pool?.close();
    if (artifactDir) await rm(artifactDir, { recursive: true, force: true });
    await new Promise<void>(resolve => server?.close(() => resolve()));
  });

  async function crawl(maxPages: number, seeds: string[], excluded: string[] = [], perShape = 3): Promise<DiscoveryCompletionReport> {
    const context = await pool.createContext('chromium', { defaultTimeoutMs: 8000, navigationTimeoutMs: 15_000 });
    try {
      return await new Crawler(context, {
        baseUrl: `${base}/`, artifactDir, navigationTimeoutMs: 15_000, auth: { strategy: 'none' },
        budget: {
          allowedHosts: ['127.0.0.1'], excludedPathPrefixes: excluded, maxDepth: 4, maxPages, maxActions: 60,
          maxInstancesPerRouteShape: perShape, timeoutSeconds: 180, allowPrivateNetworks: true, respectRobotsTxt: false,
          interactionMode: 'navigation', allowStateChangingClicks: false, seedUrls: seeds, useSitemap: false
        } as never
      }, logger).run('limits', 'worker-test');
    } finally { await context.close().catch(() => undefined); }
  }

  test('a route mapped to its cap is named with the addresses it did not open', async () => {
    const report = await crawl(60, []);
    const cap = report.limitsReached!.find(l => l.kind === 'route-cap');
    expect(cap, JSON.stringify(report.limitsReached)).toBeDefined();
    expect(cap!.subject).toMatch(/records/);
    expect(cap!.count).toBe(4);
    expect(cap!.examples).toHaveLength(4);
    for (const example of cap!.examples) expect(example).toMatch(/^\/records\/\d$/);
    expect(cap!.reason).toMatch(/3 pages matching this route had already been mapped/);
    expect(report.limitsReached!.some(l => l.kind === 'budget')).toBe(false);
  }, 180_000);

  /** TSC-054: the sample size is the application's setting, and 0 maps every page. */
  test('with pages per route at 0 every record is mapped and no route is capped', async () => {
    const report = await crawl(60, [], [], 0);
    const records = report.pages.filter(p => /^\/records\/\d$/.test(p.route)).map(p => p.route).sort();
    expect(records).toEqual(['/records/1', '/records/2', '/records/3', '/records/4', '/records/5', '/records/6', '/records/7']);
    expect(report.limitsReached!.some(l => l.kind === 'route-cap')).toBe(false);
  }, 180_000);

  test('with pages per route at 5, five records are mapped and the reason names the setting', async () => {
    const report = await crawl(60, [], [], 5);
    expect(report.pages.filter(p => /^\/records\/\d$/.test(p.route))).toHaveLength(5);
    const cap = report.limitsReached!.find(l => l.kind === 'route-cap' && /records/.test(l.subject))!;
    expect(cap.count).toBe(2);
    expect(cap.reason).toMatch(/^5 pages matching this route had already been mapped, which is the per-route sample \(the application's "pages per route" setting; 0 maps every page\)$/);
  }, 180_000);

  test('the budget stopping the crawl is named with what was still waiting', async () => {
    const report = await crawl(4, []);
    const budget = report.limitsReached!.find(l => l.kind === 'budget');
    expect(budget, JSON.stringify(report.limitsReached)).toBeDefined();
    expect(budget!.count).toBeGreaterThan(0);
    expect(budget!.examples.length).toBeGreaterThan(0);
    expect(budget!.examples.length).toBeLessThanOrEqual(10);
  }, 180_000);

  test('a listed route that was not mapped is named with its reason', async () => {
    const report = await crawl(60, [`${base}/admin/panel`], ['/admin']);
    const unreached = report.limitsReached!.filter(l => l.kind === 'unreached-route');
    expect(unreached.map(l => l.subject)).toEqual(['/admin/panel']);
    expect(unreached[0]!.count).toBe(1);
    expect(unreached[0]!.reason).toMatch(/^listed in .+ and not mapped: /);
  }, 180_000);
});
