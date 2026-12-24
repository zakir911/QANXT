import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import type { AuthConfig } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertWorkflow, parseWorkflow } from '../src/execution/workflow-oracle.js';
import { performLogin } from '../src/browser/authenticator.js';
import { accountPages } from '../src/execution/executor.js';

/**
 * E2E-002: one request crosses three roles. A requester submits it, a manager approves it, a
 * clerk fulfils it, and the requester may not approve their own request.
 *
 *   good       every move checked against the account making it          pass
 *   selfok     the server lets the requester approve                     fail on the refusal
 *   clerkapproves  the clerk may re-approve a fulfilled request (stated) and, wrongly, a pending one   fail
 */
type Mode = 'good' | 'selfok' | 'clerkapproves';
const USERS: Record<string, { password: string; role: string }> = {
  ana: { password: 'pw-ana', role: 'requester' },
  kim: { password: 'pw-kim', role: 'manager' },
  raj: { password: 'pw-raj', role: 'clerk' }
};
const records = new Map<string, string>();
const signIns: string[] = [];

const WORKFLOW = (mode: string, extra = '') => `workflow REQUEST_TO_FULFILMENT
  means   A requester submits, a manager approves, a clerk fulfils; nobody approves their own request.
  record  /m/${mode}/record
  status  Status
  move    draft -> pending       by requester ana  on /m/${mode}/actions  submit action = submit   press Submit
  move    pending -> approved    by manager kim    on /m/${mode}/actions  submit action = approve  press Approve
  move    approved -> fulfilled  by clerk raj      on /m/${mode}/actions  submit action = fulfil   press Fulfil
  move    fulfilled -> draft     by manager kim    on /m/${mode}/actions  submit action = reset    press Reset
  refuse  pending                by requester ana  on /m/${mode}/actions  submit action = approve  press Approve
${extra}`;

describe('a workflow crosses roles, each move made by the account that owns it', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  const logger = new Logger('error', {}, () => {});
  const auth = (): AuthConfig => ({ strategy: 'formLogin', loginUrl: `${base}/login`, username: 'owner', password: 'pw-owner' });
  const actors = [
    { account: 'requester ana', username: 'ana', password: 'pw-ana' },
    { account: 'manager kim', username: 'kim', password: 'pw-kim' },
    { account: 'clerk raj', username: 'raj', password: 'pw-raj' }
  ];
  const options = { navigationTimeoutMs: 15_000, actionTimeoutMs: 3000 };
  const others: BrowserContext[] = [];
  const newContext = async () => { const c = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 }); others.push(c); return c; };
  type PageAs = ((account: string) => Promise<Page | string>) | null;
  const ask = async (mode: string, text = WORKFLOW(mode), as: PageAs = accountPages(auth(), actors, newContext, options)) => {
    records.set(mode, 'draft');
    signIns.length = 0;
    await pg.goto(`${base}/m/${mode}/record`);
    return assertWorkflow(pg, text, as ?? undefined);
  };

  beforeAll(async () => {
    USERS.owner = { password: 'pw-owner', role: 'owner' };
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      const who = /who=(\w+)/.exec(req.headers.cookie ?? '')?.[1];
      const html = (status: number, body: string, headers: Record<string, string> = {}) => {
        res.writeHead(status, { 'content-type': 'text/html', ...headers }); res.end(`<!doctype html>${body}`);
      };
      if (url.pathname === '/login' && req.method === 'GET') {
        return html(200, '<form method="post" action="/login"><label>Username <input name="username"></label><label>Password <input type="password" name="password"></label><button>Sign in</button></form>');
      }
      let raw = '';
      req.on('data', c => { raw += c; });
      req.on('end', () => {
        const form = new URLSearchParams(raw);
        if (url.pathname === '/login') {
          const user = form.get('username') ?? '';
          if (USERS[user]?.password !== form.get('password')) return html(401, 'Wrong<form method="post" action="/login"><input name="username"><input type="password" name="password"><button>Sign in</button></form>');
          signIns.push(user);
          return html(302, '', { location: '/home', 'set-cookie': `who=${user}; Path=/` });
        }
        if (!who) return html(302, '', { location: '/login' });
        if (url.pathname === '/home') return html(200, `<h1>Signed in as ${who}</h1>`);
        const [, , mode, page] = url.pathname.split('/') as [string, string, Mode, string];
        const state = records.get(mode) ?? 'draft';
        if (page === 'record') return html(200, `<h1>Request</h1><dl><dt>Status</dt><dd>${state}</dd><dt>Viewer</dt><dd>${who}</dd></dl>`);
        if (page !== 'actions') return html(404, 'no');
        if (req.method === 'GET') {
          return html(200, ['Submit', 'Approve', 'Fulfil', 'Reset'].map(b =>
            `<form method="post"><input type="hidden" name="action" value="${b.toLowerCase()}"><button>${b}</button></form>`).join(''));
        }
        const role = USERS[who]!.role;
        const rules: Record<string, { from: string; to: string; roles: string[] }> = {
          submit: { from: 'draft', to: 'pending', roles: ['requester'] },
          approve: { from: 'pending', to: 'approved', roles: mode === 'selfok' ? ['manager', 'requester'] : ['manager'] },
          fulfil: { from: 'approved', to: 'fulfilled', roles: ['clerk'] },
          reset: { from: 'fulfilled', to: 'draft', roles: ['manager'] }
        };
        // A clerk may re-open a fulfilled request as approved (stated policy in the test below),
        // and this server also, wrongly, lets the clerk approve a pending one.
        if (mode === 'clerkapproves' && form.get('action') === 'approve' && role === 'clerk' && (state === 'fulfilled' || state === 'pending')) {
          records.set(mode, 'approved');
          return html(200, 'Done');
        }
        const rule = rules[form.get('action') ?? ''];
        if (!rule || rule.from !== state) return html(409, 'Not allowed now');
        if (!rule.roles.includes(role)) return html(403, 'You may not do that');
        records.set(mode, rule.to);
        return html(200, 'Done');
      });
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
  }, 60_000);
  beforeEach(async () => {
    for (const c of others.splice(0)) await c.close().catch(() => undefined);
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
    const login = await performLogin(pg, auth(), options);
    expect(login.succeeded).toBe(true);
  });
  afterAll(async () => {
    for (const c of others.splice(0)) await c.close().catch(() => undefined);
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('each move is made by its own account, and the record is read back as the test\'s own', async () => {
    await expect(ask('good')).resolves.toBeUndefined();
    expect(records.get('good')).toBe('draft');
    const { texts } = { texts: await pg.locator('dd').allTextContents() };
    expect(texts).toContain('owner');
    // Each actor signed in once, in a context of its own, and the test's own session was never
    // signed out to make room: the record was read as the owner throughout.
    expect([...signIns].sort()).toEqual(['ana', 'kim', 'raj']);
  }, 120_000);

  test('a requester able to approve their own request fails on the stated refusal', async () => {
    const r = ask('selfok');
    await expect(r).rejects.toThrow(OracleError);
    await expect(ask('selfok')).rejects.toThrow(/in pending, action=approve on \/m\/selfok\/actions by requester ana \(line 9\) was accepted where the workflow says a pending record refuses it/);
  }, 120_000);

  test('the same submission by a different account is a different move, so a disallowed approve by the clerk is still tried', async () => {
    // The clerk approving is not in the table. It is not the manager's move, so it is sent, and
    // the good server refuses it: the record stays pending and the walk passes.
    const { workflow } = parseWorkflow(WORKFLOW('good', '  move    pending -> approved    by clerk raj      on /m/good/actions  submit action = approve  press Approve'));
    expect(workflow!.moves.filter(m => m.from === 'pending').map(m => m.by)).toEqual(['manager kim', 'clerk raj']);
    await expect(ask('good', WORKFLOW('good').replace('  refuse', '  refuse  pending  by clerk raj  on /m/good/actions  submit action = approve  press Approve\n  refuse'))).resolves.toBeUndefined();
  }, 120_000);

  test('the same submission by another account, allowed only elsewhere, is tried where it is not allowed', async () => {
    // The manager's approve is allowed in pending; the clerk's identical approve is allowed only
    // from fulfilled. Being the same form is not being the same move, so in pending the clerk's
    // is sent, and this server accepts it.
    const extra = '  move    fulfilled -> approved  by clerk raj      on /m/clerkapproves/actions  submit action = approve  press Approve';
    await expect(ask('clerkapproves', WORKFLOW('clerkapproves', extra))).rejects.toThrow(
      /in pending, the move 'fulfilled -> approved' \(line 10, action=approve on \/m\/clerkapproves\/actions by clerk raj\) was accepted and the record moved to approved/);
  }, 120_000);

  test('a step made by an account the test does not carry is not evaluated, and says which', async () => {
    await expect(ask('good', WORKFLOW('good'), null)).rejects.toThrow(
      /has steps made by "requester ana", "manager kim", "clerk raj", and this test carries no other account to sign in as/);
    const missing = ask('good', WORKFLOW('good').replace(/clerk raj/g, 'clerk zed'));
    await expect(missing).rejects.toThrow(InconclusiveError);
    await expect(ask('good', WORKFLOW('good').replace(/clerk raj/g, 'clerk zed'))).rejects.toThrow(
      /could not act as clerk zed — the account "clerk zed" was not sent with this test/);
  }, 120_000);

  test('an account whose sign-in fails is not evaluated, never read as the move being refused', async () => {
    const wrong = [actors[0]!, { ...actors[1]!, password: 'not-it' }, actors[2]!];
    await expect(ask('good', WORKFLOW('good'), accountPages(auth(), wrong, newContext, options))).rejects.toThrow(/could not act as manager kim — signing in as manager kim failed/);
  }, 120_000);

  test('only a form sign-in can change hands inside a test', async () => {
    const pageAs = accountPages({ strategy: 'bearerToken', bearerToken: 'x' }, actors, newContext, options);
    expect(await pageAs('manager kim')).toMatch(/signs in by bearerToken, which belongs to the primary account/);
    expect(others, 'no browser was opened for an account that cannot sign in').toEqual([]);
  });

  test('a by clause is read on moves and refusals, and the line shape names it', () => {
    const { workflow, problems } = parseWorkflow(WORKFLOW('good'));
    expect(problems).toEqual([]);
    expect(workflow!.moves.map(m => m.by)).toEqual(['requester ana', 'manager kim', 'clerk raj', 'manager kim']);
    expect(workflow!.refusals[0]).toMatchObject({ state: 'pending', by: 'requester ana', screen: '/m/good/actions' });
    const plain = parseWorkflow(WORKFLOW('good').replace(/\s+by [a-z]+ [a-z]+/g, ''));
    expect(plain.workflow!.moves.every(m => m.by === undefined)).toBe(true);
    expect(parseWorkflow('workflow X\n  record /r\n  status S\n  move a to b').problems.join(' ')).toMatch(/'<from> -> <to> \[by <account>\] on <address>/);
  });
});
