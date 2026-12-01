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
 * A page that answers a caller with no session is recorded as public, not protected.
 *
 * `inferRequiresAuthentication` flagged every page in an authenticated crawl as needing the
 * session. Its comment said a page was treated as behind authentication if reaching it
 * required one; the code established only that the crawl held one. Nothing ever asked the
 * application.
 *
 * The flag is read by the surface builder, to decide which checks a page gets, and by
 * `authz.missing`, to decide whether an unauthenticated 200 is a leak. On a university
 * registry whose password-reset page is public by design, the scan reported "Protected data is
 * served to an unauthenticated caller" against it.
 *
 * This application has four pages and three shapes of refusal, which is what the three ways a
 * framework turns away an anonymous caller look like from outside:
 *
 *   `/reset`     public by design — 200 with no session, and the flag must be cleared
 *   `/grades`    403 with no session
 *   `/students`  302 to the sign-in page with no session
 *   `/timetable` 200 with no session, but it is the sign-in form rendered in place
 *
 * Only the first is public. The other three must stay protected, because calling a protected
 * page public turns a real finding into silence.
 */
describe('a crawl that signed in', () => {
  let server: Server;
  let pool: BrowserPool;
  let context: BrowserContext;
  let artifactDir: string;
  let report: DiscoveryCompletionReport;

  const logger = new Logger('error', {}, () => {});

  const SIGN_IN_FORM = `<form method="post" action="/sign-in">
      <label for="u">Username</label><input id="u" name="username" />
      <label for="p">Password</label><input id="p" type="password" name="password" />
      <button type="submit">Sign in</button></form>`;

  const nav = `<nav><a href="/grades">Grades</a><a href="/students">Students</a>
      <a href="/timetable">Timetable</a><a href="/reset">Reset your password</a></nav>`;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      const signedIn = (req.headers.cookie ?? '').includes('sid=s1');
      const html = (body: string, status = 200) => {
        res.writeHead(status, { 'content-type': 'text/html' });
        res.end(body);
      };

      if (path === '/sign-in') {
        if (req.method === 'POST') {
          res.writeHead(302, { location: '/', 'set-cookie': 'sid=s1; Path=/' });
          res.end();
          return;
        }
        html(`<h1>Sign in</h1>${SIGN_IN_FORM}`);
        return;
      }

      if (path === '/') {
        if (!signedIn) { res.writeHead(302, { location: '/sign-in' }); res.end(); return; }
        html(`<h1>Registry</h1>${nav}`);
        return;
      }

      // Public by design: somebody who cannot sign in has to be able to reach it.
      if (path === '/reset') {
        html(`<h1>Reset your password</h1>${signedIn ? nav : ''}
          <form method="post" action="/reset"><label for="e">Email</label>
          <input id="e" name="email" /><button type="submit">Send</button></form>`);
        return;
      }

      // Refuses outright.
      if (path === '/grades') {
        if (!signedIn) { html('<h1>Forbidden</h1>', 403); return; }
        html(`<h1>Grades</h1>${nav}<table><tr><td>70</td></tr></table>`);
        return;
      }

      // Refuses by redirecting to the sign-in page.
      if (path === '/students') {
        if (!signedIn) { res.writeHead(302, { location: '/sign-in' }); res.end(); return; }
        html(`<h1>Students</h1>${nav}<table><tr><td>Sara Ahmed</td></tr></table>`);
        return;
      }

      // Refuses by rendering the sign-in form in place, at 200, under the original address.
      if (path === '/timetable') {
        if (!signedIn) { html(`<h1>Please sign in</h1>${SIGN_IN_FORM}`); return; }
        html(`<h1>Timetable</h1>${nav}<table><tr><td>Monday</td></tr></table>`);
        return;
      }

      res.writeHead(404, { 'content-type': 'text/html' });
      res.end('<h1>Not found</h1>');
    });

    await new Promise<void>(resolve => server.listen(4321, '127.0.0.1', resolve));

    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-session-'));
    pool = new BrowserPool(true, logger);
    context = await pool.createContext('chromium', {
      defaultTimeoutMs: 10_000, navigationTimeoutMs: 20_000
    });

    const crawler = new Crawler(context, {
      baseUrl: 'http://127.0.0.1:4321',
      artifactDir,
      navigationTimeoutMs: 20_000,
      auth: {
        strategy: 'formLogin',
        loginUrl: 'http://127.0.0.1:4321/sign-in',
        username: 'l.chen',
        password: 'secret'
      },
      budget: {
        allowedHosts: ['127.0.0.1'],
        excludedPathPrefixes: [],
        maxDepth: 3,
        maxPages: 20,
        maxActions: 60,
        maxInstancesPerRouteShape: 3,
        timeoutSeconds: 120,
        allowPrivateNetworks: true,
        respectRobotsTxt: false
      }
    }, logger);

    report = await crawler.run('run-session', 'worker-test');
  }, 240_000);

  afterAll(async () => {
    await pool?.close();
    await new Promise<void>(resolve => server?.close(() => resolve()));
  });

  const page = (route: string) => report.pages.find(p => p.route === route);

  test('the crawl signed in and mapped the pages behind the session', () => {
    // The premise. Without a session the whole question is moot and every assertion below
    // would pass for the wrong reason.
    expect(page('/grades'), 'the crawl must have reached a page only a session reaches')
      .toBeDefined();
    expect(page('/students')).toBeDefined();
    expect(page('/reset')).toBeDefined();
  });

  test('the public page is recorded as not needing a session', () => {
    expect(page('/reset')!.requiresAuthentication).toBe(false);
  });

  test('a page that answers 403 without a session stays protected', () => {
    expect(page('/grades')!.requiresAuthentication).toBe(true);
  });

  test('a page that redirects to sign-in without a session stays protected', () => {
    expect(page('/students')!.requiresAuthentication).toBe(true);
  });

  test('a page that renders the sign-in form in place stays protected', () => {
    // The one a status check alone gets wrong: 200, at the address asked for, and refused.
    expect(page('/timetable')).toBeDefined();
    expect(page('/timetable')!.requiresAuthentication).toBe(true);
  });

  test('the exploration log says which pages were found public and why it matters', () => {
    expect(report.progressLog).toMatch(/answered a caller with no session/);
    expect(report.progressLog).toContain('/reset');
  });
});
