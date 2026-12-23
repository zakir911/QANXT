import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { BrowserContext } from 'playwright';
import type { DiscoveryCompletionReport } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Crawler } from '../src/discovery/crawler.js';
import { Logger } from '../src/util/logger.js';

/**
 * Discovery never presses Sign out, and says so when its session ends anyway.
 *
 * Found on the document-vault lab target (2026-12-23). Its navigation carries Sign out as a
 * button in a form posting to /logout, on every page, which is an ordinary way to build one.
 * With state-changing interaction authorised, the crawl pressed it two seconds after mapping
 * its first page: authorising writes overrode the sign-out words. Every address after that
 * redirected to /login, was dropped as "already mapped", and the run published two pages of
 * five with nothing in its log to say why. Both planted defects lived on pages never reached.
 *
 * Two servers: one with a sign-out form, which must not be pressed, and one whose session ends
 * by itself after a few requests, where the crawl cannot help it and must say so.
 */
function startVault(port: number, { sessionLasts }: { sessionLasts: number | null }) {
  const sessions = new Map<string, number>();
  const posted: string[] = [];
  const server: Server = createServer((req, res) => {
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      if (req.method === 'POST') posted.push(url.pathname);
      const html = (b: string, status = 200, headers: Record<string, string> = {}) => {
        res.writeHead(status, { 'content-type': 'text/html', ...headers }); res.end(`<!doctype html><title>Vault</title>${b}`);
      };
      if (url.pathname === '/login' && req.method === 'GET') return html('<form method="post" action="/login"><input name="username"><input type="password" name="password"><button>Sign in</button></form>');
      if (url.pathname === '/login') {
        const sid = randomBytes(8).toString('hex'); sessions.set(sid, 0);
        return html('', 303, { location: '/documents', 'set-cookie': `sid=${sid}; Path=/; HttpOnly` });
      }
      const sid = /sid=(\w+)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
      const uses = sessions.get(sid);
      if (uses === undefined || (sessionLasts !== null && uses >= sessionLasts)) return html('', 303, { location: '/login' });
      sessions.set(sid, uses + 1);
      // An ordinary redirect to a page already mapped, which is not a lost session.
      if (url.pathname === '/home') return html('', 303, { location: '/documents' });
      if (url.pathname === '/logout') { sessions.delete(sid); return html('', 303, { location: '/login' }); }
      const nav = '<nav><a href="/documents">Documents</a> <a href="/import">Import</a> <a href="/settings">Settings</a> <a href="/home">Home</a>'
        + ' <form method="post" action="/logout"><button>Sign out</button></form></nav>';
      return html(`${nav}<main><h1>${url.pathname.slice(1) || 'home'}</h1></main>`);
    });
  });
  return new Promise<{ server: Server; baseUrl: string; posted: string[] }>(resolve =>
    server.listen(port, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${port}`, posted })));
}

async function crawl(baseUrl: string, pool: BrowserPool, logger: Logger) {
  const artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-sign-out-'));
  const context: BrowserContext = await pool.createContext('chromium', { defaultTimeoutMs: 10_000, navigationTimeoutMs: 20_000 });
  try {
    return await new Crawler(context, {
      baseUrl: `${baseUrl}/documents`, artifactDir, navigationTimeoutMs: 20_000,
      auth: { strategy: 'formLogin', loginUrl: `${baseUrl}/login`, username: 'r.osei', password: 'pw' },
      budget: {
        allowedHosts: ['127.0.0.1'], excludedPathPrefixes: [], maxDepth: 3, maxPages: 12, maxActions: 80,
        maxInstancesPerRouteShape: 3, timeoutSeconds: 90, allowPrivateNetworks: true, respectRobotsTxt: false,
        interactionMode: 'interactive', allowStateChangingClicks: true
      }
    }, logger).run('run-under-test', 'worker-test') as DiscoveryCompletionReport;
  } finally {
    await context.close().catch(() => undefined);
    await rm(artifactDir, { recursive: true, force: true });
  }
}

describe('the crawl does not sign itself out', () => {
  const logger = new Logger('error', {}, () => {});
  let pool: BrowserPool;
  let vault: Awaited<ReturnType<typeof startVault>>;
  let expiring: Awaited<ReturnType<typeof startVault>>;
  let report: DiscoveryCompletionReport;
  let expired: DiscoveryCompletionReport;

  beforeAll(async () => {
    pool = new BrowserPool(true, logger);
    vault = await startVault(4342, { sessionLasts: null });
    expiring = await startVault(4343, { sessionLasts: 4 });
    report = await crawl(vault.baseUrl, pool, logger);
    expired = await crawl(expiring.baseUrl, pool, logger);
  }, 240_000);

  afterAll(async () => {
    await pool?.close();
    await new Promise<void>(resolve => vault?.server.close(() => resolve()));
    await new Promise<void>(resolve => expiring?.server.close(() => resolve()));
  });

  test('with writes authorised, Sign out was never pressed', () => {
    // The crawl's own sign-out at the end goes through its sign-out routine, not through this
    // page's button, so the only /logout allowed is at most that one, after everything else.
    const presses = vault.posted.filter(p => p === '/logout').length;
    expect(presses).toBeLessThanOrEqual(1);
    const paths = report.pages.map(p => new URL(p.url).pathname);
    expect(paths).toEqual(expect.arrayContaining(['/documents', '/import', '/settings']));
  });

  test('nothing in the log says the session was lost, because it was not', () => {
    expect(report.progressLog ?? '').not.toMatch(/answered with the sign-in page/);
  });

  test('a session that ends by itself is named, with the addresses it cost', () => {
    expect(expired.progressLog ?? '').toMatch(/(was|were) answered with the sign-in page \(.*\/(import|settings).*\)\. The session ended during the crawl/);
  });
});
