import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertExploratoryWalk, generator } from '../src/execution/exploratory-walk.js';

/**
 * A small signed-in application: a home screen linking to orders, a profile form and sign out.
 *
 *   good          every screen keeps the rules                                      pass, sign out never pressed
 *   crashsearch   the orders search answers 500 for odd input                       fail
 *   scripterror   the profile screen throws in its own script                       fail
 *   consoleerror  the orders screen logs an error from its own script               fail
 *   wide          the orders screen is 2000px wide                                  fail
 *   lose          the profile screen shows a sign-in form                            fail
 *   badstart      the home screen answers 500                                       fail at the start
 */
type Mode = 'good' | 'crashsearch' | 'scripterror' | 'consoleerror' | 'wide' | 'lose' | 'badstart';

describe('an exploratory walk checks the rules every screen keeps after each step', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  let mode: Mode;
  let signedOut: boolean;
  let posts: number;
  const walk = (steps = 40, seed = 7, destructive = true) => assertExploratoryWalk(pg, JSON.stringify({ start: `${base}/`, steps, seed }), 5000, destructive)
    .then(() => 'passed', (e: Error) => e);

  beforeAll(async () => {
    server = createServer((req, res) => {
      const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><html><body><nav><a href="/">Home</a> <a href="/orders">Orders</a> <a href="/profile">Profile</a> <a href="/logout">Sign out</a></nav><main>${body}</main></body></html>`); };
      const url = new URL(req.url ?? '/', base);
      if (url.pathname === '/logout') { signedOut = true; return html(200, '<form><input type="password"></form>'); }
      if (url.pathname === '/') return mode === 'badstart' ? html(500, 'Internal Server Error') : html(200, '<h1>Home</h1><p>Welcome back.</p>');
      if (url.pathname === '/orders') {
        const q = url.searchParams.get('q');
        if (mode === 'crashsearch' && q !== null && q !== '' && !/^\w+$/.test(q)) return html(500, 'Internal Server Error');
        const extra = mode === 'wide' ? '<div style="width:2000px">wide table</div>' : mode === 'consoleerror' ? '<script>console.error("orders failed to load")</script>' : '';
        return html(200, `<h1>Orders</h1><form method="get"><label>Search <input name="q"></label><button>Search</button></form><a href="/orders/1">Order 1</a>${extra}`);
      }
      if (url.pathname === '/orders/1') return html(200, '<h1>Order 1</h1><button type="button">Delete order</button>');
      if (url.pathname === '/profile') {
        if (req.method === 'POST') { posts++; req.resume(); req.on('end', () => { res.writeHead(303, { location: '/profile' }); res.end(); }); return; }
        if (mode === 'lose') return html(200, '<h1>Sign in</h1><form><label>User <input name="u"></label><label>Password <input type="password" name="p"></label></form>');
        const bad = mode === 'scripterror' ? '<script>undefinedFunction()</script>' : '';
        return html(200, `<h1>Profile</h1><form method="post"><label>Name <input name="name"></label><textarea name="bio"></textarea><button>Save</button></form>${bad}`);
      }
      html(404, 'not found');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    mode = 'good'; signedOut = false; posts = 0;
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('the same seed gives the same walk, and different seeds differ', () => {
    const a = generator(7), b = generator(7), c = generator(8);
    const first = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(first);
    expect([c(), c(), c()]).not.toEqual(first);
    expect(first.every(x => x >= 0 && x < 1)).toBe(true);
  });

  test('an application that keeps every rule passes, and sign out is never pressed', async () => {
    for (const seed of [1, 2, 3]) expect(await walk(40, seed), `seed ${seed}`).toBe('passed');
    expect(signedOut).toBe(false);
    expect(posts).toBeGreaterThan(0);
  }, 180_000);

  test('without writes allowed, no form is submitted', async () => {
    // Several seeds, because any one walk may never be on the profile form when it picks a step.
    for (const seed of [1, 2, 3, 4, 5]) expect(await walk(40, seed, false), `seed ${seed}`).toBe('passed');
    expect(posts).toBe(0);
  }, 240_000);

  test('each broken rule fails at the step it broke, with the seed and the walk so far', async () => {
    const expected: Array<[Mode, RegExp]> = [
      ['crashsearch', /GET \/orders\?q=.+ answered HTTP 500/],
      ['scripterror', /an uncaught script error: undefinedFunction is not defined/],
      ['consoleerror', /a console error from the application: orders failed to load/],
      ['wide', /\/orders can be scrolled sideways by \d+px at 1280px wide/],
      ['lose', /the session was lost: \/profile shows a sign-in form/]
    ];
    for (const [m, why] of expected) {
      mode = m;
      // A fresh browser each time: Back must not reach a page the previous mode answered.
      await context.close();
      context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
      pg = await context.newPage();
      const result = await walk(60, 7);
      expect(result, m).toBeInstanceOf(OracleError);
      expect((result as Error).message, m).toMatch(why);
      expect((result as Error).message, m).toMatch(/^An exploratory walk from \/ \(seed 7\) broke a rule every screen must keep at step \d+: .*The walk so far: .*The same seed repeats the same walk\.$/s);
    }
    expect(signedOut).toBe(false);
  }, 300_000);

  test('a start that already breaks a rule fails before any step; an unreadable step is not evaluated', async () => {
    mode = 'badstart';
    expect(((await walk()) as Error).message).toBe('The walk\'s start, /, already breaks a rule every screen must keep: GET / answered HTTP 500.');
    expect(await assertExploratoryWalk(pg, 'nope', 5000, true).catch(e => e)).toBeInstanceOf(InconclusiveError);
  }, 60_000);
});
