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
 * TSC-048: every page says which sources found it — the start address, links, the sitemap, the
 * route list — so a page only a list names (nothing links to it) and a page the sitemap leaves
 * out can each be flagged.
 */
describe('which sources found each page', () => {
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
      if (path === '/sitemap.xml') {
        res.writeHead(200, { 'content-type': 'application/xml' });
        return res.end(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${base}/about</loc></url><url><loc>${base}/orphan</loc></url></urlset>`);
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      if (path === '/about') return res.end(page('About', '<h1>About</h1><a href="/">Home</a>'));
      if (path === '/orphan') return res.end(page('Old offer', '<h1>An old offer nothing links to</h1><a href="/orphan">This offer</a>'));
      if (path === '/contact') return res.end(page('Contact', '<h1>Contact</h1>'));
      if (path === '/listed') return res.end(page('Listed', '<h1>Listed</h1>'));
      return res.end(page('Home', '<a href="/about">About</a> <a href="/contact">Contact</a>'));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-sources-'));
  }, 120_000);

  afterAll(async () => {
    await pool?.close();
    if (artifactDir) await rm(artifactDir, { recursive: true, force: true });
    await new Promise<void>(resolve => server?.close(() => resolve()));
  });

  async function crawl(): Promise<DiscoveryCompletionReport> {
    const context = await pool.createContext('chromium', { defaultTimeoutMs: 8000, navigationTimeoutMs: 15_000 });
    try {
      return await new Crawler(context, {
        baseUrl: `${base}/`, artifactDir, navigationTimeoutMs: 15_000, auth: { strategy: 'none' },
        budget: {
          allowedHosts: ['127.0.0.1'], excludedPathPrefixes: [], maxDepth: 4, maxPages: 20, maxActions: 30,
          maxInstancesPerRouteShape: 3, timeoutSeconds: 180, allowPrivateNetworks: true, respectRobotsTxt: false,
          interactionMode: 'navigation', allowStateChangingClicks: false, seedUrls: ['/listed', '/about'], useSitemap: true
        } as never
      }, logger).run('sources', 'worker-test');
    } finally { await context.close().catch(() => undefined); }
  }

  test('each page names its sources', async () => {
    const report = await crawl();
    const by = Object.fromEntries(report.pages.map(p => [p.route, p.foundBy]));
    expect(by['/'], JSON.stringify(by)).toEqual(['start address', 'links']);
    expect(by['/about']).toEqual(['links', 'route list', 'sitemap']);
    expect(by['/contact']).toEqual(['links']);
    expect(by['/orphan']).toEqual(['sitemap']);
    expect(by['/listed']).toEqual(['route list']);
  }, 180_000);
});
