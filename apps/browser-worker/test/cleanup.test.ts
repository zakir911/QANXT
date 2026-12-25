import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { OracleError } from '../src/execution/form-oracles.js';
import { cleanedUp } from '../src/execution/cleanup.js';
import { assertCreatedRecordFollows, createdMarks, marker } from '../src/execution/created-record-oracle.js';

/**
 * Orders listed with a Delete button each (it asks for confirmation).
 *
 *   good          Delete removes the order                                            records removed
 *   nobutton      the list shows orders with no Delete                                fail after a pass
 *   crash         Delete answers 500                                                  fail after a pass
 *   ignored       Delete answers 303 and keeps the order                              fail after a pass
 *   missing       the record never shows on /invoices, so the test itself fails       the test's failure, and still cleaned
 */
type Mode = 'good' | 'nobutton' | 'crash' | 'ignored' | 'missing';

describe('the records a test creates are removed when it ends', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  let mode: Mode;
  let orders: Map<number, string>;
  let next: number;
  const value = (cleanup = true) => JSON.stringify({
    create: `${base}/orders/new`, field: 'Customer', press: 'Save', shows: [`${base}/orders`, `${base}/invoices`],
    cleanup: cleanup ? { list: `${base}/orders?q={value}`, press: 'Delete' } : undefined
  });
  const run = (cleanup = true) => cleanedUp(pg, value(cleanup), 5000, () => assertCreatedRecordFollows(pg, value(cleanup), 5000, true)).then(() => 'passed', (e: Error) => e);

  beforeAll(async () => {
    server = createServer((req, res) => {
      const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><main>${body}</main>`); };
      const url = new URL(req.url ?? '/', base);
      if (url.pathname === '/orders/new') return html(200, '<form method="post" action="/orders"><label>Customer <input name="c"></label><button>Save</button></form>');
      if (url.pathname === '/orders' && req.method === 'POST') {
        let b = ''; req.on('data', c => { b += c; });
        req.on('end', () => { const id = next++; orders.set(id, new URLSearchParams(b).get('c') ?? ''); res.writeHead(303, { location: `/orders/${id}` }); res.end(); });
        return;
      }
      const one = /^\/orders\/(\d+)(\/delete)?$/.exec(url.pathname);
      if (one && !one[2]) return html(200, `<p>${orders.get(Number(one[1])) ?? ''}</p>`);
      if (one && one[2] && req.method === 'POST') {
        req.resume();
        req.on('end', () => {
          if (mode === 'crash') return html(500, 'Internal Server Error');
          if (mode !== 'ignored') orders.delete(Number(one[1]));
          res.writeHead(303, { location: '/orders' }); res.end();
        });
        return;
      }
      if (url.pathname === '/orders') {
        const q = url.searchParams.get('q');
        const rows = [...orders.entries()].filter(([, c]) => q === null || c.includes(q));
        return html(200, `<table>${rows.map(([id, c]) => `<tr><td>${c}</td><td>${mode === 'nobutton' ? '' : `<form method="post" action="/orders/${id}/delete" onsubmit="return confirm('Delete?')"><button>Delete</button></form>`}</td></tr>`).join('')}</table>`);
      }
      if (url.pathname === '/invoices') return html(200, mode === 'missing' ? '<p>No invoices</p>' : [...orders.values()].join(' '));
      html(404, 'not found');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    mode = 'good'; orders = new Map([[0, 'Existing Ltd']]); next = 1;
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a passing test leaves nothing behind but what was there before', async () => {
    expect(await run()).toBe('passed');
    expect([...orders.values()]).toEqual(['Existing Ltd']);
  }, 30_000);

  test('without a cleanup the record stays, as the owner chose', async () => {
    expect(await run(false)).toBe('passed');
    expect(orders.size).toBe(2);
  }, 30_000);

  test('a record that cannot be removed fails a passing test, saying why', async () => {
    const expected: Array<[Mode, RegExp]> = [
      ['nobutton', /^The test passed, but the records it created could not all be removed: QANXT-\w+ is listed on \/orders\?q=QANXT-\w+ with no control called "Delete" beside it\.$/],
      ['crash', /pressing "Delete" beside QANXT-\w+ was answered HTTP 500/],
      ['ignored', /QANXT-\w+ is still listed on \/orders\?q=QANXT-\w+ after "Delete"/]
    ];
    for (const [m, why] of expected) {
      mode = m;
      const result = await run();
      expect(result, m).toBeInstanceOf(OracleError);
      expect((result as Error).message, m).toMatch(why);
    }
  }, 90_000);

  test("a failing test is cleaned up too, and its own failure is what is reported", async () => {
    mode = 'missing';
    const result = await run();
    expect((result as Error).message).toMatch(/\/invoices does not show it/);
    expect([...orders.values()]).toEqual(['Existing Ltd']);
  }, 30_000);

  test('markers are kept per test, even when tests run at the same time', async () => {
    const a: string[] = [], b: string[] = [];
    await Promise.all([
      createdMarks.run(a, async () => { marker(); await new Promise(r => setTimeout(r, 20)); marker(); }),
      createdMarks.run(b, async () => { await new Promise(r => setTimeout(r, 10)); marker(); })
    ]);
    expect(a).toHaveLength(2);
    expect(b).toHaveLength(1);
    expect(a).not.toContain(b[0]);
    marker();
    expect(a).toHaveLength(2);
  });
});
