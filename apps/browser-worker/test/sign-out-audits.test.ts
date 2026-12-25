import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertBackAfterSignOut, SIGN_OUT } from '../src/execution/sign-out-audits.js';

/**
 * A cookie-session application. Modes:
 *  good      the private page says no-store and sign-out ends the session
 *  cached    sign-out ends the session but the page lets the browser keep a copy
 *  lingering sign-out only redirects; the session lives on
 *  guarded   keeps a copy, but redraws from it and then sends the visitor to sign in
 *  link      good, with sign-out as a plain link
 *  none      no sign-out control;  dud  a sign-out control that does nothing;  empty  no text of its own
 */
describe('Back after signing out (SEC-062)', () => {
  let server: Server; let base = ''; let pool: BrowserPool; let context: BrowserContext; let pg: Page;
  const sessions = new Set<string>(); let next = 1;
  const outcome = (p: Promise<unknown>) => p.then(v => (typeof v === 'string' ? v : 'passed'), (e: Error) => e);

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      const mode = url.searchParams.get('mode') ?? 'good';
      const sid = /sid=(\w+)/.exec(req.headers.cookie ?? '')?.[1];
      const live = sid !== undefined && sessions.has(sid);
      const html = (body: string, headers: Record<string, string> = {}) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }); res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Acme</title></head><body><header>Acme Bank online</header><main>${body}</main></body></html>`); };
      const go = (to: string, headers: Record<string, string> = {}) => { res.writeHead(303, { location: to, ...headers }); res.end(); };
      if (url.pathname === '/start') { const s = String(next++); sessions.add(s); return go(`/account?mode=${mode}`, { 'set-cookie': `sid=${s}; Path=/; HttpOnly` }); }
      if (url.pathname === '/login') return html('<h1>Sign in</h1><p>Acme Bank online</p><form><input type="password" aria-label="Password"></form>');
      if (url.pathname === '/logout') {
        if (mode !== 'lingering' && sid) sessions.delete(sid);
        return go('/login', mode === 'lingering' ? {} : { 'set-cookie': 'sid=; Path=/; Max-Age=0' });
      }
      if (url.pathname === '/account') {
        if (!live) return go('/login');
        const signOut = mode === 'none' ? '' : mode === 'dud' ? '<a href="#">Sign out</a>'
          : mode === 'link' ? `<a href="/logout?mode=${mode}">Log out</a>`
          : `<form method="post" action="/logout?mode=${mode}"><button>Sign out</button></form>`;
        const guard = mode === 'guarded' ? `<script>addEventListener('pageshow', e => { if (e.persisted || performance.getEntriesByType('navigation')[0]?.type === 'back_forward') setTimeout(() => fetch('/alive', { credentials: 'same-origin' }).then(r => { if (r.status !== 200) location.replace('/login'); }), 800); });</script>` : '';
        // The bank's name is on the sign-in page too: one shared line is not the private page.
        const content = mode === 'empty' ? '' : '<p>Acme Bank online</p><h1>Your accounts</h1><p>Current account 12-34-56 balance £4,210.77</p><p>Savings account balance £18,002.10</p>';
        return html(`${content}<nav>${signOut}</nav>${guard}`, mode === 'good' || mode === 'link' ? { 'cache-control': 'no-store' } : {});
      }
      if (url.pathname === '/alive') { res.writeHead(live ? 200 : 401); return res.end(); }
      res.writeHead(404); res.end();
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  afterAll(async () => { await pool?.close().catch(() => undefined); await new Promise(done => server?.close(done)); });

  const signedIn = async (mode: string) => {
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 10000 });
    pg = await context.newPage();
    await pg.goto(`${base}/start?mode=${mode}`, { waitUntil: 'load' });
    return pg;
  };
  const run = async (mode: string) => { try { return await outcome(assertBackAfterSignOut(await signedIn(mode), 5000)); } finally { await context.close(); } };

  test('the sign-out words it presses, and the ones it does not', () => {
    for (const w of ['Sign out', 'Log out', 'Logout', 'sign-out', 'Log me out']) expect(w).toMatch(SIGN_OUT);
    for (const w of ['Sign up', 'Signed out recently', 'Checkout', 'Log in']) expect(w).not.toMatch(SIGN_OUT);
  });

  test('a private page that says no-store is gone after signing out and pressing Back, by form or by link', async () => {
    expect(await run('good')).toMatch(/^After signing out at \/login, Back showed \/login without the private page's content\.$/);
    expect(await run('link')).toMatch(/without the private page's content/);
  }, 60_000);

  test("a page the browser was allowed to keep is reported as the browser's copy", async () => {
    const e = await run('cached');
    expect(e).toBeInstanceOf(OracleError);
    expect((e as Error).message).toMatch(/^After signing out, Back shows \/account\?mode=cached again with "Acme Bank online" and "Your accounts", from the browser's own copy\..*Cache-Control: no-store\.$/);
  }, 60_000);

  test('a sign-out that leaves the session alive is reported as that', async () => {
    const e = await run('lingering');
    expect(e).toBeInstanceOf(OracleError);
    expect((e as Error).message).toMatch(/Back and then a reload still show \/account\?mode=lingering .*the sign-out did not end the session\.$/);
  }, 60_000);

  test('a kept copy the application takes back once it is shown passes', async () => {
    expect(await run('guarded')).toMatch(/^After signing out at \/login, Back showed \/login without/);
  }, 60_000);

  test('no control, a control that does nothing, or a page with no text of its own reaches no verdict', async () => {
    for (const [mode, why] of [['none', /shows no Sign out or Log out control/], ['dud', /the sign-out did not visibly happen/], ['empty', /shows no text of its own/]] as const) {
      const e = await run(mode);
      expect(e, mode).toBeInstanceOf(InconclusiveError);
      expect((e as Error).message).toMatch(why);
    }
  }, 90_000);
});
