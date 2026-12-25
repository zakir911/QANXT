import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertLifecycle } from '../src/execution/lifecycle-oracle.js';

/**
 * An order: created as Draft, then Approve → Approved, Ship → Shipped, Archive → Archived.
 *
 *   good          every move works; Archive asks for confirmation                   pass
 *   noship        Ship answers 409                                                  fail at step 2
 *   silent        Archive is answered 200 and nothing changes                        fail at step 3
 *   nobutton      an approved order offers no Ship                                  fail at step 2
 *   gone          an archived order answers 404                                     fail after step 3
 *   nopage        saving shows the order on the form's own address, with no page of its own   not evaluated
 *   preset        a new order already says "Approved"                               not evaluated
 */
type Mode = 'good' | 'nopage' | 'noship' | 'silent' | 'nobutton' | 'gone' | 'preset';

describe('a record moves through every state of its stated life', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  let mode: Mode;
  let orders: Array<{ customer: string; state: string }>;
  const run = (destructive = true) => assertLifecycle(pg, JSON.stringify({
    create: `${base}/orders/new`, field: 'Customer', press: 'Save',
    steps: [{ press: 'Approve', shows: 'Approved' }, { press: 'Ship', shows: 'Shipped' }, { press: 'Archive', shows: 'Archived' }]
  }), 5000, destructive).then(() => 'passed', (e: Error) => e);

  beforeAll(async () => {
    server = createServer((req, res) => {
      const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><main>${body}</main>`); };
      const url = new URL(req.url ?? '/', base);
      if (req.method === 'GET' && url.pathname === '/orders/new') return html(200, `<form method="post" action="${mode === 'nopage' ? '/orders/new' : '/orders'}"><label>Customer <input name="c"></label><button>Save</button></form>`);
      if (req.method === 'POST' && url.pathname === '/orders/new') { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => html(200, `<p>Saved ${new URLSearchParams(b).get('c')}</p>`)); return; }
      if (req.method === 'POST' && url.pathname === '/orders') {
        let b = ''; req.on('data', c => { b += c; });
        req.on('end', () => { orders.push({ customer: new URLSearchParams(b).get('c') ?? '', state: mode === 'preset' ? 'Approved' : 'Draft' }); res.writeHead(303, { location: `/orders/${orders.length - 1}` }); res.end(); });
        return;
      }
      const one = /^\/orders\/(\d+)(?:\/(approve|ship|archive))?$/.exec(url.pathname);
      const o = one ? orders[Number(one[1])] : undefined;
      if (one && o && req.method === 'GET') {
        if (mode === 'gone' && o.state === 'Archived') return html(404, 'Not found');
        const actions = { Draft: ['Approve'], Approved: mode === 'nobutton' ? [] : ['Ship'], Shipped: ['Archive'], Archived: [] }[o.state as 'Draft'] ?? [];
        const confirm = (a: string) => a === 'Archive' ? ' onsubmit="return confirm(\'Archive this order?\')"' : '';
        return html(200, `<h1>Order for ${o.customer}</h1><p>Status: ${o.state}</p>${actions.map(a => `<form method="post" action="/orders/${one[1]}/${a.toLowerCase()}"${confirm(a)}><button>${a}</button></form>`).join('')}`);
      }
      if (one && o && req.method === 'POST' && one[2]) {
        req.resume();
        req.on('end', () => {
          if (one[2] === 'ship' && mode === 'noship') return html(409, 'Conflict');
          if (!(one[2] === 'archive' && mode === 'silent')) o.state = { approve: 'Approved', ship: 'Shipped', archive: 'Archived' }[one[2]!]!;
          res.writeHead(303, { location: `/orders/${one[1]}` }); res.end();
        });
        return;
      }
      html(404, 'not found');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    mode = 'good'; orders = [];
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a record created and moved through every state, confirming where asked, passes', async () => {
    expect(await run()).toBe('passed');
    expect(orders[0]!.state).toBe('Archived');
  }, 60_000);

  test('a move refused, ignored, missing, or a record that disappears fails, naming the step', async () => {
    const expected: Array<[Mode, string]> = [
      ['noship', 'At step 2 of 3 ("Ship"), after created, Approved, pressing "Ship" was answered HTTP 409; the stated life of the record says this move is allowed.'],
      ['silent', 'After step 3 of 3 ("Archive"), after created, Approved, Shipped, the record at /orders/0 does not show "Archived".'],
      ['nobutton', 'At step 2 of 3 ("Ship"), after created, Approved, the record at /orders/0 offers no control called "Ship", so it cannot reach "Shipped".'],
      ['gone', 'After step 3 of 3 ("Archive"), after created, Approved, Shipped, the record at /orders/0 no longer opens (404).']
    ];
    for (const [m, message] of expected) {
      mode = m; orders = [];
      const result = await run();
      expect(result, m).toBeInstanceOf(OracleError);
      expect((result as Error).message, m).toBe(message);
    }
  }, 120_000);

  test('a word shown before its move, or no destructive actions, is not evaluated', async () => {
    mode = 'preset';
    const result = await run();
    expect(result).toBeInstanceOf(InconclusiveError);
    expect((result as Error).message).toMatch(/already shows "Approved" before step 1 of 3/);
    mode = 'nopage';
    expect(((await run()) as Error).message).toMatch(/stayed on \/orders\/new, so the record has no page of its own/);
    mode = 'good'; orders = [];
    expect(await run(false)).toBeInstanceOf(InconclusiveError);
    expect(orders).toHaveLength(0);
  }, 60_000);
});
