import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { BrowserContext } from 'playwright';
import type { DiscoveryCompletionReport } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Crawler } from '../src/discovery/crawler.js';
import { Logger } from '../src/util/logger.js';

/**
 * A page reachable only from the sign-in screen.
 *
 * The sign-in page is mapped before signing in, because afterwards the application redirects a
 * signed-in visitor away from it. Its links were read and recorded on the page — and then
 * dropped, because the queue that follows links is seeded after that capture, from the landing
 * URL and the owner's route list. So anything linked only from the sign-in screen was never
 * mapped.
 *
 * Password reset lives there. So do registration, help, terms and a public branch locator; on
 * most applications the sign-in page is the only place any of them is linked from. Found on a
 * target built to measure the detection rate against an application the product had not seen:
 * nine routes went unreached and `/account/reset` was one of them, with a reset flow behind it
 * whose tokens turned out to be sequential.
 *
 * The other half of the property is that these links go through the same rules as any other,
 * which matters most for a "Sign out" link: following one from the sign-in page would end the
 * session the crawl is about to establish.
 */
describe('a page linked only from the sign-in screen', () => {
  let server: Server;
  let pool: BrowserPool;
  let context: BrowserContext;
  let artifactDir: string;
  let report: DiscoveryCompletionReport;

  const logger = new Logger('error', {}, () => {});
  let signOutHits = 0;

  beforeAll(async () => {
    const shell = (title: string, body: string) =>
      `<!doctype html><title>${title}</title><h1>${title}</h1>${body}`;

    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      const signedIn = (req.headers.cookie ?? '').includes('lab=in');
      const html = (markup: string) => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(markup);
      };

      if (path === '/sign-in') {
        // Three links and a form. One is a public page reachable from nowhere else, one is
        // a page the application also links from inside, and one must never be followed.
        return html(shell('Sign in', `
          <form method="post" action="/sign-in">
            <input name="username" /><input name="password" type="password" />
            <button type="submit">Sign in</button>
          </form>
          <a href="/account/reset">Forgotten your password?</a>
          <a href="/help">Help</a>
          <a href="/sign-out">Sign out</a>`));
      }

      if (path === '/sign-in' && req.method === 'POST') return html(shell('in', ''));

      if (path === '/account/reset') {
        return html(shell('Reset your password', `
          <form method="post" action="/account/reset">
            <label for="u">Username</label><input id="u" name="username" />
            <button type="submit">Request a reset</button>
          </form>
          <a href="/sign-in">Back</a>`));
      }

      if (path === '/help') return html(shell('Help', '<a href="/sign-in">Back</a>'));

      if (path === '/sign-out') {
        signOutHits += 1;
        return html(shell('Signed out', '<a href="/sign-in">Sign in</a>'));
      }

      if (path === '/dashboard') {
        if (!signedIn) { res.writeHead(302, { location: '/sign-in' }); return res.end(); }
        return html(shell('Dashboard', '<a href="/records">Records</a><a href="/help">Help</a>'));
      }

      if (path === '/records') {
        if (!signedIn) { res.writeHead(302, { location: '/sign-in' }); return res.end(); }
        return html(shell('Records', '<table><tr><td>1</td></tr></table><a href="/dashboard">Back</a>'));
      }

      res.writeHead(404, { 'content-type': 'text/html' });
      res.end(shell('Not found', ''));
    });

    // The sign-in POST needs its own branch before the GET one above; Node matches in order,
    // so it is handled here by method on the same path.
    server.removeAllListeners('request');
    server.on('request', (req, res) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      if (req.method === 'POST' && path === '/sign-in') {
        res.writeHead(302, { location: '/dashboard', 'set-cookie': 'lab=in; Path=/' });
        return res.end();
      }
      const signedIn = (req.headers.cookie ?? '').includes('lab=in');
      const shellOf = (title: string, body: string) =>
        `<!doctype html><title>${title}</title><h1>${title}</h1>${body}`;
      const html = (markup: string) => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(markup);
      };

      if (path === '/sign-in') {
        return html(shellOf('Sign in', `
          <form method="post" action="/sign-in">
            <input name="username" /><input name="password" type="password" />
            <button type="submit">Sign in</button>
          </form>
          <a href="/account/reset">Forgotten your password?</a>
          <a href="/help">Help</a>
          <a href="/sign-out">Sign out</a>`));
      }
      if (path === '/account/reset') {
        return html(shellOf('Reset your password', `
          <form method="post" action="/account/reset">
            <label for="u">Username</label><input id="u" name="username" />
            <button type="submit">Request a reset</button>
          </form><a href="/sign-in">Back</a>`));
      }
      if (path === '/help') return html(shellOf('Help', '<a href="/sign-in">Back</a>'));
      if (path === '/sign-out') { signOutHits += 1; return html(shellOf('Signed out', '')); }
      if (path === '/dashboard' || path === '/') {
        if (!signedIn) { res.writeHead(302, { location: '/sign-in' }); return res.end(); }
        return html(shellOf('Dashboard', '<a href="/records">Records</a><a href="/help">Help</a>'));
      }
      if (path === '/records') {
        if (!signedIn) { res.writeHead(302, { location: '/sign-in' }); return res.end(); }
        return html(shellOf('Records', '<table><tr><td>1</td></tr></table>'));
      }
      res.writeHead(404, { 'content-type': 'text/html' });
      res.end(shellOf('Not found', ''));
    });

    await new Promise<void>(resolve => server.listen(4323, '127.0.0.1', resolve));

    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-signin-links-'));
    pool = new BrowserPool(true, logger);
    context = await pool.createContext('chromium', {
      defaultTimeoutMs: 10_000, navigationTimeoutMs: 20_000
    });

    const crawler = new Crawler(context, {
      baseUrl: 'http://127.0.0.1:4323/',
      artifactDir,
      navigationTimeoutMs: 20_000,
      auth: {
        strategy: 'formLogin',
        loginUrl: 'http://127.0.0.1:4323/sign-in',
        username: 'anyone', password: 'anything'
      },
      budget: {
        allowedHosts: ['127.0.0.1'],
        excludedPathPrefixes: [],
        maxDepth: 3, maxPages: 20, maxActions: 60,
        maxInstancesPerRouteShape: 3, timeoutSeconds: 120,
        allowPrivateNetworks: true, respectRobotsTxt: false
      }
    }, logger);

    report = await crawler.run('run-signin-links', 'worker-test');
  }, 180_000);

  afterAll(async () => {
    await pool?.close();
    await new Promise<void>(resolve => server?.close(() => resolve()));
    if (artifactDir) await rm(artifactDir, { recursive: true, force: true });
  });

  const routes = () => report.pages.map(p => p.route);

  test('the premise: the crawl signed in and mapped the application behind it', () => {
    // Without this the rest could pass on a crawl that never got past the sign-in screen,
    // where every link on it is trivially reachable.
    expect(routes()).toContain('/dashboard');
    expect(routes()).toContain('/sign-in');
  });

  test('the password-reset page is mapped, though only the sign-in screen links to it', () => {
    expect(routes()).toContain('/account/reset');
  });

  test('its form is extracted, so the flow can be tested rather than only listed', () => {
    // A route on the map with no form is a page a reader can see and a test engine cannot
    // use. The reset flow is worth reaching precisely because it has a form.
    const reset = report.pages.find(p => p.route === '/account/reset');
    expect(reset).toBeDefined();
    expect(reset!.forms.length).toBeGreaterThan(0);
  });

  test('a link whose words say it changes something is still not followed', () => {
    // The other half. These links go through `collectLinks`, so the rule that keeps a crawl
    // from altering the application still applies — and following "Sign out" here would end
    // the session the crawl is about to establish.
    expect(signOutHits).toBe(0);
    expect(routes()).not.toContain('/sign-out');
  });

  test('the sign-in page is not queued again as one of its own links', () => {
    // It links back to itself from /account/reset and /help, and it is already visited; a
    // second entry would spend a page of the budget to re-map the screen the crawl started on.
    expect(routes().filter(route => route === '/sign-in')).toHaveLength(1);
  });
});
