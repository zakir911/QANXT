import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertCreatedRecordFollows, assertRecordKept, type KeptStore } from '../src/execution/created-record-oracle.js';

/**
 * An order created on /orders/new should appear on its own page, the list, the search, and the
 * invoice screen; and an order made on an earlier run should still open and take an edit.
 *
 *   good          everything shows the order                                     pass
 *   nolist        the list leaves new orders out                                 fail, naming /orders
 *   nosearch      the search finds nothing                                       fail, naming the search
 *   noinvoice     the invoice screen never shows the order                       fail, other module
 *   nodetail      the order's own page leaves the customer out                   fail
 *   crash         saving answers 500                                             fail
 *   refused       saving answers 422                                             not evaluated
 *   ignoreedit    an edit is answered 200 and not kept                           fail (keep)
 *   editcrash     an edit answers 500                                            fail (keep)
 */
type Mode = 'good' | 'nolist' | 'nosearch' | 'noinvoice' | 'nodetail' | 'crash' | 'refused' | 'ignoreedit' | 'editcrash';

describe('a created record is found where it should be, and survives later runs', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  let mode: Mode;
  let orders: Map<string, { customer: string; amount: string }>;
  let kept: Map<string, { values: unknown; recordedAt: string }>;
  const store: KeptStore = {
    load: async name => kept.get(name) ?? null,
    save: async (name, values) => { kept.set(name, { values, recordedAt: '2026-11-01T10:00:00Z' }); }
  };
  const follow = (destructive = true) => assertCreatedRecordFollows(pg, JSON.stringify({
    create: `${base}/orders/new`, field: 'Customer', with: [{ field: 'Amount', value: '12.50' }], press: 'Save order',
    shows: [`${base}/orders`, `${base}/orders?q={value}`, `${base}/invoices`]
  }), 5000, destructive).then(() => 'passed', (e: Error) => e);
  const keep = (edit = true) => assertRecordKept(pg, JSON.stringify({
    name: 'kept order', create: `${base}/orders/new`, field: 'Customer', with: [{ field: 'Amount', value: '5' }], press: 'Save order',
    edit: edit ? { press: 'Edit', save: 'Save order' } : undefined
  }), 5000, true, store).then(() => 'passed', (e: Error) => e);

  beforeAll(async () => {
    server = createServer((req, res) => {
      const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><main>${body}</main>`); };
      const url = new URL(req.url ?? '/', base);
      const form = (action: string, customer = '') => `<form method="post" action="${action}"><label>Customer <input name="customer" value="${customer}"></label><label>Amount <input name="amount"></label><button>Save order</button></form>`;
      const body = () => new Promise<URLSearchParams>(done => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => done(new URLSearchParams(b))); });
      if (req.method === 'GET' && url.pathname === '/orders/new') return html(200, `<h1>New order</h1>${form('/orders')}`);
      if (req.method === 'POST' && url.pathname === '/orders') {
        void body().then(f => {
          if (mode === 'crash') return html(500, '<h1>Internal Server Error</h1>');
          if (mode === 'refused') return html(422, '<p>Amount is required.</p>');
          const id = `o-${orders.size}`;
          orders.set(id, { customer: f.get('customer') ?? '', amount: f.get('amount') ?? '' });
          res.writeHead(303, { location: `/orders/${id}` }); res.end();
        });
        return;
      }
      const one = /^\/orders\/(o-\d+)(\/edit)?$/.exec(url.pathname);
      if (one && req.method === 'GET') {
        const o = orders.get(one[1]!);
        if (!o) return html(404, '<h1>Not found</h1>');
        if (one[2]) return html(200, `<h1>Edit</h1>${form(`/orders/${one[1]}/edit`, o.customer)}`);
        return html(200, `<h1>Order ${one[1]}</h1><p>${mode === 'nodetail' ? '' : o.customer}</p><p>£${o.amount}</p><a href="/orders/${one[1]}/edit">Edit</a>`);
      }
      if (one && req.method === 'POST') {
        void body().then(f => {
          if (mode === 'editcrash') return html(500, '<h1>Internal Server Error</h1>');
          if (mode !== 'ignoreedit') orders.get(one[1]!)!.customer = f.get('customer') ?? '';
          res.writeHead(303, { location: `/orders/${one[1]}` }); res.end();
        });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/orders') {
        const q = url.searchParams.get('q');
        const rows = [...orders.values()].filter(o => q === null ? mode !== 'nolist' : mode !== 'nosearch' && o.customer.includes(q));
        return html(200, `<h1>Orders</h1><ul>${rows.map(o => `<li>${o.customer}</li>`).join('')}</ul>`);
      }
      if (req.method === 'GET' && url.pathname === '/invoices') return html(200, `<h1>Invoices</h1>${mode === 'noinvoice' ? '' : [...orders.values()].map(o => `<p>Invoice for ${o.customer}</p>`).join('')}`);
      html(404, 'not found');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    mode = 'good'; orders = new Map([['o-0', { customer: 'Existing Ltd', amount: '1' }]]); kept = new Map();
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a record found on its page, the list, the search and the other module passes', async () => {
    expect(await follow()).toBe('passed');
  }, 30_000);

  test('each screen that leaves it out fails, by name', async () => {
    for (const [m, where] of [['nolist', /\/orders does not show it/], ['nosearch', /\/orders\?q=QANXT-\w+ does not show it/], ['noinvoice', /\/invoices does not show it\. 2 of the 3 screens/]] as const) {
      mode = m;
      const result = await follow();
      expect(result).toBeInstanceOf(OracleError);
      expect((result as Error).message).toMatch(where);
    }
  }, 60_000);

  test('a saved record whose own page leaves the value out fails', async () => {
    mode = 'nodetail';
    expect(((await follow()) as Error).message).toMatch(/moved to \/orders\/o-\d+, which does not show the Customer it was given \(QANXT-\w+\)/);
  }, 30_000);

  test('a crash fails, a refusal is not evaluated, and nothing is created without destructive actions', async () => {
    mode = 'crash';
    expect(((await follow()) as Error).message).toBe('Saving the record on /orders/new answered HTTP 500.');
    mode = 'refused';
    expect(await follow()).toBeInstanceOf(InconclusiveError);
    mode = 'good';
    const before = orders.size;
    expect(await follow(false)).toBeInstanceOf(InconclusiveError);
    expect(orders.size).toBe(before);
  }, 30_000);

  test('the first run records the record, and a later run opens it, edits it and puts it back', async () => {
    const first = await keep();
    expect(first).toBeInstanceOf(InconclusiveError);
    expect((first as Error).message).toMatch(/^Recorded: a record was created at \/orders\/o-1 with Customer QANXT-\w+/);
    const original = (kept.get('kept order')!.values as { marker: string }).marker;
    expect(await keep()).toBe('passed');
    expect(orders.get('o-1')!.customer).toBe(original);
  }, 60_000);

  test('a kept record that no longer opens after an upgrade fails, saying when it was made', async () => {
    await keep();
    orders.delete('o-1');
    expect(((await keep()) as Error).message).toBe('The record created on 2026-11-01, at /orders/o-1, no longer works: /orders/o-1 does not open (404). Records made on an earlier build must still open after an upgrade.');
  }, 60_000);

  test('a kept record that lost its value, ignores an edit, or fails on one fails', async () => {
    await keep();
    orders.get('o-1')!.customer = 'someone else';
    expect(((await keep(false)) as Error).message).toMatch(/no longer works: it does not show its Customer \(QANXT-\w+\)/);
    kept.clear(); await keep();
    mode = 'ignoreedit';
    expect(((await keep()) as Error).message).toMatch(/was edited \(Customer changed to QANXT-\w+\) and saved, but \/orders\/o-\d+ does not show it/);
    mode = 'good'; kept.clear(); await keep();
    mode = 'editcrash';
    expect(((await keep()) as Error).message).toMatch(/after an edit answered HTTP 500/);
  }, 60_000);
});
