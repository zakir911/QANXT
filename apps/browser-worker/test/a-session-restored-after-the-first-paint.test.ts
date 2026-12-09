import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext } from 'playwright';
import type { AuthConfig } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { checkSessionSurvivesLoad } from '../src/browser/session.js';
import { Logger } from '../src/util/logger.js';

/**
 * The live half of defect 130, against a real browser and two real applications.
 *
 * Before a crawl decides how to move through an application it asks one question: does a
 * fresh page load keep the user signed in? "No" means the session lives in the page, and
 * discovery must then move through the application from inside — by its links and its
 * router — because loading an address would only ever produce a signed-out shell.
 *
 * That question used to be answered by the first look at a probe tab, and "signed out" won
 * on sight. So an application that paints its sign-in screen and *then* replaces it, once it
 * has read a token out of storage, answered "no" — and about one run in ten published a whole
 * application as three pages, which reads as a product that cannot see an application rather
 * than as a flake.
 *
 * Both applications below are served by the same server and differ in one thing: whether the
 * sign-in screen is replaced. The restoring one must read as surviving a load, and the one
 * that stays signed out must still read as not surviving it. The second assertion is the
 * point: a check that answered "survives" for everything would pass the first test alone.
 */
describe('a session restored after the first paint still survives a page load', () => {
  let server: Server;
  let pool: BrowserPool;
  let context: BrowserContext;
  let baseUrl: string;

  const logger = new Logger('error', {}, () => {});

  /** A sign-in screen, then the dashboard in its place once the token is read back. */
  const RESTORES = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Restoring</title></head>
<body><main id="root">
  <form><label for="p">Password</label><input id="p" name="password" type="password" /></form>
</main>
<script>
  // What a token-based sign-in does: render the sign-in screen, then read the token and
  // replace it. 700ms is slower than most, and well inside the window the probe watches.
  setTimeout(() => {
    document.getElementById('root').innerHTML =
      '<h1>Accounts</h1><table><tr><td>Current</td><td>1,204.33</td></tr></table>';
  }, 700);
</script></body></html>`;

  /** A sign-in screen that stays, which is what a session living in the page looks like. */
  const STAYS_SIGNED_OUT = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in</title></head>
<body><main>
  <form><label for="p">Password</label><input id="p" name="password" type="password" /></form>
</main></body></html>`;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(path === '/stays-out' ? STAYS_SIGNED_OUT : RESTORES);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    pool = new BrowserPool(true, logger);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 10_000, navigationTimeoutMs: 20_000 });
  }, 120_000);

  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close();
    await new Promise<void>(resolve => server?.close(() => resolve()));
  });

  const auth = (): AuthConfig => ({
    strategy: 'formLogin',
    loginUrl: `${baseUrl}/sign-in`,
    username: 'tester',
    password: 'secret'
  }) as AuthConfig;

  test('an application that restores its session reads as surviving a page load', async () => {
    const page = await context.newPage();
    try {
      await page.goto(`${baseUrl}/accounts`, { waitUntil: 'domcontentloaded' });

      const survives = await checkSessionSurvivesLoad(page, auth(), 20_000);

      expect(survives, 'the sign-in screen was replaced, so the session did survive the load').toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);

  test('an application that stays signed out still reads as not surviving one', async () => {
    const page = await context.newPage();
    try {
      await page.goto(`${baseUrl}/stays-out`, { waitUntil: 'domcontentloaded' });

      const survives = await checkSessionSurvivesLoad(page, auth(), 20_000);

      expect(survives, 'the sign-in screen held, which is the whole signal the check exists for').toBe(false);
    } finally {
      await page.close();
    }
  }, 60_000);

  test('the probe leaves the page it was asked about signed in and where it was', async () => {
    const page = await context.newPage();
    try {
      await page.goto(`${baseUrl}/accounts`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Accounts');

      await checkSessionSurvivesLoad(page, auth(), 20_000);

      // The probe is a second tab on purpose: an application that allows one session would
      // be signed out by reloading the first one, and the check must not change what it is
      // measuring.
      expect(page.url()).toBe(`${baseUrl}/accounts`);
      expect(await page.locator('h1').textContent()).toBe('Accounts');
      expect(context.pages()).toHaveLength(1, 'the probe tab is closed again');
    } finally {
      await page.close();
    }
  }, 60_000);
});
