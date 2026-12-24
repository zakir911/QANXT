import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertRoleChangeApplies } from '../src/execution/role-change-oracle.js';
import { accountPages } from '../src/execution/executor.js';
import type { AuthConfig } from '@qa-nxt/shared-types';

/**
 * FUN-061: the administrator removes tester two's right to order. Sessions are cookies; the
 * fixture's role check, by mode:
 *
 *   live       reads the role on every request                          pass
 *   cached     reads the role into the session at sign-in only          fail: old session keeps it
 *   crash      the change answers 500                                   fail
 *   refused    the change answers 403                                   not evaluated
 *   never      tester two could never order                             not evaluated
 */
type Mode = 'live' | 'cached' | 'crash' | 'refused' | 'never';

describe('a role changed while the account is signed in', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let extra: BrowserContext[];
  let pg: Page;
  let mode: Mode;
  let canOrder: boolean;
  let sessions: Map<string, { user: string; canOrder: boolean }>;
  let changes: number;
  const actors = [{ account: 'tester two', username: 't.two', password: 'pw-two' }];
  const auth = (): AuthConfig => ({ strategy: 'formLogin', loginUrl: `${base}/login`, usernameSelector: '#u', passwordSelector: '#p', submitSelector: '#go' } as AuthConfig);
  const newContext = async () => { const c = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 10_000 }); extra.push(c); return c; };
  const run = async (destructive = true, hooks = true) => {
    const step = JSON.stringify({ account: 'tester two', admin: `${base}/admin/users/u-2`, press: 'Remove ordering', refused: `${base}/orders/new` });
    return assertRoleChangeApplies(pg, step, 5000, destructive,
      hooks ? accountPages(auth(), actors, newContext, { navigationTimeoutMs: 10_000, actionTimeoutMs: 5000 }) : undefined).then(() => 'passed', (e: Error) => e);
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const sid = /sid=(\w+)/.exec(req.headers.cookie ?? '')?.[1];
      const session = sid ? sessions.get(sid) : undefined;
      const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><main>${body}</main>`); };
      const form = '<h1>Sign in</h1><form method="post" action="/login"><input id="u" name="u"><input id="p" name="p" type="password"><button id="go">Sign in</button></form>';
      if (req.method === 'GET' && req.url === '/login') return html(200, form);
      if (req.method === 'POST' && req.url === '/login') {
        let body = ''; req.on('data', c => { body += c; });
        req.on('end', () => {
          const f = new URLSearchParams(body);
          if (f.get('u') !== 't.two' || f.get('p') !== 'pw-two') return html(200, form);
          const id = Math.random().toString(36).slice(2);
          sessions.set(id, { user: 't.two', canOrder });
          res.writeHead(303, { location: '/home', 'set-cookie': `sid=${id}; Path=/` }); res.end();
        });
        return;
      }
      // The administrator's page in this fixture is the test's own, signed in by nothing.
      if (req.method === 'GET' && req.url === '/admin/users/u-2') return html(200, `<h1>tester two</h1><form method="post" action="/admin/users/u-2/role" onsubmit="return confirm('Sure?')"><button>Remove ordering</button></form>`);
      if (req.method === 'POST' && req.url === '/admin/users/u-2/role') {
        req.resume(); changes++;
        if (mode === 'crash') return html(500, '<h1>Internal Server Error</h1>');
        if (mode === 'refused') return html(403, '<h1>Forbidden</h1>');
        canOrder = false;
        return html(200, '<p>Role updated.</p>');
      }
      if (!session) { res.writeHead(303, { location: '/login' }); return res.end(); }
      if (req.method === 'GET' && req.url === '/home') return html(200, '<h1>Home</h1>');
      if (req.method === 'GET' && req.url === '/orders/new') {
        const allowed = mode === 'cached' ? session.canOrder : canOrder;
        return allowed ? html(200, '<h1>New order</h1>') : html(403, '<h1>You cannot place orders</h1>');
      }
      html(404, 'not found');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    mode = 'live'; canOrder = true; sessions = new Map(); changes = 0; extra = [];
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

  test('a right that stops working in the open session passes', async () => {
    expect(await run()).toBe('passed');
    expect(changes).toBe(1);
  }, 60_000);

  test('a right kept by the session made before the change fails', async () => {
    mode = 'cached';
    const result = await run();
    expect(result).toBeInstanceOf(OracleError);
    expect((result as Error).message).toBe('After "Remove ordering", tester two\'s open session still opens /orders/new. A right taken away must stop working in the sessions already signed in, not only at the next sign-in.');
  }, 60_000);

  test('a crash fails, and a refused change is not evaluated', async () => {
    mode = 'crash';
    expect(((await run()) as Error).message).toBe('Pressing "Remove ordering" answered HTTP 500.');
    mode = 'refused'; canOrder = true;
    expect(((await run()) as Error).message).toMatch(/was refused \(403\), so the role did not change/);
  }, 60_000);

  test('a screen the account could never open is not evaluated, and nothing is changed', async () => {
    canOrder = false;
    const result = await run();
    expect(result).toBeInstanceOf(InconclusiveError);
    expect((result as Error).message).toMatch(/tester two cannot open \/orders\/new before the role is changed \(it answers 403\)/);
    expect(changes).toBe(0);
  }, 60_000);

  test('without destructive actions, or without the account, nothing is changed', async () => {
    expect(await run(false)).toBeInstanceOf(InconclusiveError);
    expect(await run(true, false)).toBeInstanceOf(InconclusiveError);
    expect(changes).toBe(0);
  }, 60_000);
});
