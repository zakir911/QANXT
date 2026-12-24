import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertAccountCloses } from '../src/execution/account-close-oracle.js';
import { accountPages, freshSignIn } from '../src/execution/executor.js';
import type { AuthConfig } from '@qa-nxt/shared-types';

/**
 * FUN-059: tester two closes their own account. The fixture signs in with a form and keeps
 * sessions in a cookie. Its close handler, by mode:
 *
 *   proper     closes the account and ends its sessions                    pass
 *   stillin    marks it closed, but sign-in still works                    fail
 *   lingers    refuses new sign-ins, the open session keeps working        fail
 *   crash      500                                                         fail
 *   broken     sign-in never works, before or after                        not evaluated
 */
type Mode = 'proper' | 'stillin' | 'lingers' | 'crash' | 'broken';

describe('a closed account stops working', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let extra: BrowserContext[];
  let pg: Page;
  let mode: Mode;
  let closed: boolean;
  let sessions: Map<string, string>;
  let closes: number;
  /** How the fixture answers a visitor with no session: sent to /login, shown the sign-in form where they are, or sent to a farewell page. */
  let signedOutShape: 'redirect' | 'inplace' | 'farewell';
  let fresh: { made: number; closed: number };
  const actors = [{ account: 'tester two', username: 't.two', password: 'pw-two' }];
  const auth = (): AuthConfig => ({ strategy: 'formLogin', loginUrl: `${base}/login`, usernameSelector: '#u', passwordSelector: '#p', submitSelector: '#go' } as AuthConfig);
  const options = { navigationTimeoutMs: 10_000, actionTimeoutMs: 5000 };
  const newContext = async () => { const c = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 10_000 }); extra.push(c); return c; };
  const freshContext = async () => { const c = await newContext(); fresh.made++; c.on('close', () => { fresh.closed++; }); return c; };
  const run = async (destructive = true, hooks = true) => {
    await pg.goto(`${base}/`);
    const step = JSON.stringify({ account: 'tester two', screen: `${base}/settings/close`, press: 'Close my account' });
    return assertAccountCloses(pg, step, 5000, destructive,
      hooks ? accountPages(auth(), actors, newContext, options) : undefined,
      hooks ? freshSignIn(auth(), actors, freshContext, options) : undefined).then(() => 'passed', (e: Error) => e);
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const cookie = /sid=(\w+)/.exec(req.headers.cookie ?? '')?.[1];
      const who = cookie ? sessions.get(cookie) : undefined;
      const html = (status: number, body: string, headers: Record<string, string> = {}) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }); res.end(`<!doctype html><main>${body}</main>`); };
      const form = '<h1>Sign in</h1><form method="post" action="/login"><input id="u" name="u"><input id="p" name="p" type="password"><button id="go">Sign in</button></form>';
      if (req.method === 'GET' && req.url === '/login') return html(200, form);
      if (req.method === 'POST' && req.url === '/login') {
        let body = ''; req.on('data', c => { body += c; });
        req.on('end', () => {
          const f = new URLSearchParams(body);
          const ok = mode !== 'broken' && f.get('u') === 't.two' && f.get('p') === 'pw-two' && (!closed || mode === 'stillin');
          if (!ok) return html(200, `<p role="alert">Those details did not work.</p>${form}`);
          const sid = Math.random().toString(36).slice(2);
          sessions.set(sid, 't.two');
          res.writeHead(303, { location: '/home', 'set-cookie': `sid=${sid}; Path=/; HttpOnly` }); res.end();
        });
        return;
      }
      if (req.method === 'GET' && req.url === '/goodbye') return html(200, '<h1>Sorry to see you go</h1>');
      if (!who) {
        if (signedOutShape === 'inplace') return html(200, form);
        res.writeHead(303, { location: signedOutShape === 'farewell' ? '/goodbye' : '/login' }); return res.end();
      }
      if (req.method === 'GET' && req.url === '/home') return html(200, '<h1>Home</h1><a href="/settings/close">Close account</a>');
      if (req.method === 'GET' && req.url === '/settings/close') return html(200, `<h1>Close your account</h1><form method="post" action="/settings/close" onsubmit="return confirm('Sure?')"><button>Close my account</button></form>`);
      if (req.method === 'POST' && req.url === '/settings/close') {
        req.resume(); closes++;
        if (mode === 'crash') return html(500, '<h1>Internal Server Error</h1>');
        closed = true;
        if (mode !== 'lingers') sessions.clear();
        return html(200, '<p>Your account is closed.</p>');
      }
      if (req.method === 'GET' && req.url === '/') return html(200, '<h1>Home</h1>');
      html(404, 'not found');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    mode = 'proper'; signedOutShape = 'redirect'; fresh = { made: 0, closed: 0 }; closed = false; sessions = new Map(); closes = 0; extra = [];
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    for (const c of extra) await c.close().catch(() => undefined);
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('an account that closes, refuses new sign-ins and ends its session passes', async () => {
    expect(await run()).toBe('passed');
    expect(closes).toBe(1);
  }, 60_000);

  test('a session that ends is recognised by a sign-in form drawn where the screen was, or by being sent elsewhere', async () => {
    signedOutShape = 'inplace';
    expect(await run()).toBe('passed');
    signedOutShape = 'farewell';
    closed = false; sessions = new Map();
    expect(await run()).toBe('passed');
  }, 60_000);

  test('every fresh sign-in is made in a context of its own that is closed afterwards', async () => {
    expect(await run()).toBe('passed');
    expect(fresh.made).toBe(2);
    expect(fresh.closed).toBe(2);
  }, 60_000);

  test('a closed account that can still sign in fails', async () => {
    mode = 'stillin';
    const result = await run();
    expect(result).toBeInstanceOf(OracleError);
    expect((result as Error).message).toBe('tester two closed their account with "Close my account", and a new sign-in as tester two still succeeds. A closed account must not sign in.');
  }, 60_000);

  test('a session that outlives the account fails', async () => {
    mode = 'lingers';
    expect(((await run()) as Error).message).toBe('tester two closed their account, and new sign-ins are refused, but the session it was closed from still opens /settings/close. A closed account\'s open sessions must end with it.');
  }, 60_000);

  test('a crash fails', async () => {
    mode = 'crash';
    expect(((await run()) as Error).message).toBe('Pressing "Close my account" as tester two answered HTTP 500.');
  }, 60_000);

  test('a sign-in that never worked is not evaluated, and nothing is closed', async () => {
    mode = 'broken';
    const result = await run();
    expect(result).toBeInstanceOf(InconclusiveError);
    expect((result as Error).message).toMatch(/signing in as tester two did not work before anything was closed/);
    expect(closes).toBe(0);
  }, 60_000);

  test('without destructive actions, or without the other account, nothing is closed', async () => {
    expect(await run(false)).toBeInstanceOf(InconclusiveError);
    expect(await run(true, false)).toBeInstanceOf(InconclusiveError);
    expect(closes).toBe(0);
  }, 60_000);
});
