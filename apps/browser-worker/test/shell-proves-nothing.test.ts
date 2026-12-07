import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { BrowserContext } from 'playwright';
import type { DiscoveryCompletionReport } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Crawler } from '../src/discovery/crawler.js';
import { Logger } from '../src/util/logger.js';

/**
 * A client-rendered application: one shell for every address, the screen drawn in the browser.
 *
 * This is the shape that broke the lab bank. Every private route answers 200, at the address
 * asked for, with no password field in the markup — so the credential-free probe read all
 * eight of them as public and the product reported that a banking application needs no
 * session for anything. Two security checks lost every address they had to work with, and a
 * detection went with them.
 *
 * The product cannot tell a served page from a shell by fetching it, so it must not try. It
 * asks for an address the application cannot be routing; when that comes back the same way,
 * it abstains and leaves every page recorded as needing a session, which is the cautious
 * reading and the honest one.
 */
describe('an application that serves one shell for every address', () => {
  let server: Server;
  let pool: BrowserPool;
  let context: BrowserContext;
  let artifactDir: string;
  let report: DiscoveryCompletionReport;

  const logger = new Logger('error', {}, () => {});
  const SHELL = '<!doctype html><html><body><div id="root"></div><script src="/app.js"></script></body></html>';

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      // The sign-in is the one address rendered on the server, so the crawl can sign in at
      // all. Everything else — real route or not — gets the shell.
      if (path === '/sign-in' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<form method="post" action="/sign-in">
          <label for="u">Username</label><input id="u" name="username" />
          <label for="p">Password</label><input id="p" type="password" name="password" />
          <button type="submit">Sign in</button></form>`);
        return;
      }
      if (path === '/sign-in' && req.method === 'POST') {
        res.writeHead(302, { location: '/', 'set-cookie': 'sid=s1; Path=/' });
        res.end();
        return;
      }
      if (path === '/app.js') {
        res.writeHead(200, { 'content-type': 'application/javascript' });
        res.end(`document.getElementById('root').innerHTML =
          '<nav><a href="/accounts">Accounts</a><a href="/statements">Statements</a></nav><h1>Screen</h1>';`);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(SHELL);
    });

    await new Promise<void>(resolve => server.listen(4327, '127.0.0.1', resolve));

    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-shell-'));
    pool = new BrowserPool(true, logger);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 10_000, navigationTimeoutMs: 20_000 });

    const crawler = new Crawler(context, {
      baseUrl: 'http://127.0.0.1:4327',
      artifactDir,
      navigationTimeoutMs: 20_000,
      auth: {
        strategy: 'formLogin',
        loginUrl: 'http://127.0.0.1:4327/sign-in',
        username: 'a.khan',
        password: 'secret'
      },
      budget: {
        allowedHosts: ['127.0.0.1'],
        excludedPathPrefixes: [],
        maxDepth: 2,
        maxPages: 8,
        maxActions: 30,
        maxInstancesPerRouteShape: 2,
        timeBudgetSeconds: 90,
        allowPrivateNetworks: true
      }
    }, logger);

    report = await crawler.run();
  }, 180_000);

  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise<void>(resolve => server?.close(() => resolve()));
  });

  test('no page is cleared as public on the strength of an answer that is the shell', () => {
    // Before the catch-all probe this crawl cleared every page it mapped. The pages a
    // reader sees as public here would be pages behind a sign-in.
    const pages = report.pages.filter(p => new URL(p.url).pathname !== '/sign-in');
    expect(pages.length).toBeGreaterThan(0);
    const cleared = pages.filter(p => !p.requiresAuthentication).map(p => new URL(p.url).pathname);
    expect(cleared).toEqual([]);
  });

  test('the run says why it could not separate the public pages out', () => {
    const log = report.progressLog ?? '';
    expect(log).toMatch(/cannot show\s+whether a page needs a session|address it cannot be routing/);
  });
});
