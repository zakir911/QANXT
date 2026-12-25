import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertDateBoundaryCounted } from '../src/execution/date-boundary-oracle.js';
import { assertRawTotal, sumAt } from '../src/execution/raw-total-oracle.js';

/**
 * Orders with a date, a report filtered by date, an API of the orders and a sales total.
 *
 *   good          inclusive dates, local time, total from every order                pass
 *   exclusive     "to" excludes its own day                                          fail (dates)
 *   tzshift       a time is stored an hour on, so 23:59 lands in the next day         fail (datetime only)
 *   doublespan    a span covering two months lists a month-end order twice           fail
 *   firstpage     the total adds only the orders the first page draws                fail (total)
 *   crash         the report answers 500                                             fail
 */
type Mode = 'good' | 'exclusive' | 'tzshift' | 'doublespan' | 'firstpage' | 'crash';

describe('a report counts a boundary record once, and its total comes from the records', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  let mode: Mode;
  let input: 'date' | 'datetime-local';
  let orders: Array<{ customer: string; when: string; amount: number }>;
  const dates = (destructive = true) => assertDateBoundaryCounted(pg, JSON.stringify({
    create: `${base}/orders/new`, field: 'Customer', date: 'Order date', press: 'Save', report: `${base}/reports/orders?from={from}&to={to}`
  }), 5000, destructive).then(() => 'passed', (e: Error) => e);
  const total = () => assertRawTotal(pg, JSON.stringify({ screen: `${base}/reports/sales`, figure: 'Total', source: `${base}/api/orders`, field: 'orders[].amount' }), 5000)
    .then(() => 'passed', (e: Error) => e);

  beforeAll(async () => {
    server = createServer((req, res) => {
      const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><main>${body}</main>`); };
      const url = new URL(req.url ?? '/', base);
      if (req.method === 'GET' && url.pathname === '/orders/new') return html(200, `<form method="post" action="/orders"><label>Customer <input name="c"></label><label>Order date <input type="${input}" name="d"></label><button>Save</button></form>`);
      if (req.method === 'POST' && url.pathname === '/orders') {
        let b = ''; req.on('data', c => { b += c; });
        req.on('end', () => {
          const f = new URLSearchParams(b);
          let when = f.get('d') ?? '';
          if (mode === 'tzshift' && when.includes('T')) when = new Date(Date.parse(`${when}:00Z`) + 3600_000).toISOString().slice(0, 16);
          orders.push({ customer: f.get('c') ?? '', when, amount: 10 });
          res.writeHead(303, { location: `/orders/${orders.length - 1}` }); res.end();
        });
        return;
      }
      const one = /^\/orders\/(\d+)$/.exec(url.pathname);
      if (one) return html(200, `<p>${orders[Number(one[1])]?.customer}</p>`);
      if (url.pathname === '/reports/orders') {
        if (mode === 'crash') return html(500, 'Internal Server Error');
        const from = url.searchParams.get('from')!, to = url.searchParams.get('to')!;
        const inRange = (o: { when: string }) => { const day = o.when.slice(0, 10); return day >= from && (mode === 'exclusive' ? day < to : day <= to); };
        let rows = orders.filter(inRange);
        if (mode === 'doublespan' && from.slice(0, 7) !== to.slice(0, 7)) rows = [...rows.filter(o => o.when.slice(0, 7) === from.slice(0, 7)), ...rows];
        return html(200, `<ul>${rows.map(o => `<li>${o.customer}</li>`).join('')}</ul>`);
      }
      if (url.pathname === '/api/orders') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ orders })); }
      if (url.pathname === '/reports/sales') {
        const counted = mode === 'firstpage' ? orders.slice(0, 2) : orders;
        return html(200, `<table><tr><td>Total</td><td>£${counted.reduce((s, o) => s + o.amount, 0).toFixed(2)}</td></tr></table>`);
      }
      html(404, 'not found');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    mode = 'good'; input = 'date';
    orders = [{ customer: 'Old', when: '2026-01-02', amount: 5 }, { customer: 'Older', when: '2026-01-01', amount: 7.5 }, { customer: 'Oldest', when: '2025-12-30', amount: 2.25 }];
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('inclusive day reports pass for a date field and for a date and time field', async () => {
    expect(await dates()).toBe('passed');
    input = 'datetime-local';
    expect(await dates()).toBe('passed');
    expect(orders.slice(-2).map(o => o.when)).toEqual(['2026-03-31T23:59', '2026-03-31T00:00']);
  }, 60_000);

  test('an exclusive end, a time zone shift, or a doubled span fails, naming the report asked', async () => {
    mode = 'exclusive';
    expect(((await dates()) as Error).message).toMatch(/^the record dated 2026-03-31 appears nowhere in the report for 2026-03-31 alone\. A record/);
    mode = 'tzshift'; input = 'date';
    expect(await dates()).toBe('passed');
    input = 'datetime-local';
    const shifted = (await dates()) as Error;
    expect(shifted).toBeInstanceOf(OracleError);
    expect(shifted.message).toMatch(/^the record dated 2026-03-31 23:59 appears nowhere in the report for 2026-03-31 alone; the record dated 2026-03-31 23:59 appears once in the report for the day after \(2026-04-01\)\. .*whatever the time zone/);
    mode = 'doublespan'; input = 'date';
    expect(((await dates()) as Error).message).toMatch(/appears 2 times in the report for 2026-03-30 to 2026-04-01/);
    mode = 'crash';
    expect(((await dates()) as Error).message).toMatch(/answered HTTP 500/);
  }, 120_000);

  test('a report address without both dates, or no destructive actions, is not evaluated', async () => {
    expect(await assertDateBoundaryCounted(pg, JSON.stringify({ create: `${base}/orders/new`, field: 'Customer', date: 'Order date', press: 'Save', report: `${base}/reports/orders?on={from}` }), 5000, true).catch(e => e)).toBeInstanceOf(InconclusiveError);
    const before = orders.length;
    expect(await dates(false)).toBeInstanceOf(InconclusiveError);
    expect(orders).toHaveLength(before);
  }, 30_000);

  test('a total that matches its records passes; one computed from the first page fails', async () => {
    expect(await total()).toBe('passed');
    mode = 'firstpage';
    expect(((await total()) as Error).message).toBe('Total on /reports/sales reads 12.5, but the 3 records at /api/orders add up to 14.75 (orders[].amount). The total must come from the records, not from what the page chose to show.');
  }, 30_000);

  test('the records are added at the path the line names, and a path that is not a list is a reason', () => {
    expect(sumAt({ items: [{ a: 1 }, { a: '2.5' }] }, 'items[].a')).toEqual({ total: 3.5, rows: 2 });
    expect(sumAt([{ p: { q: 2 } }, { p: { q: 3 } }], '[].p.q')).toEqual({ total: 5, rows: 2 });
    expect(sumAt({ items: {} }, 'items[].a')).toEqual({ problem: "the value at 'items' is not a list of records" });
    expect(sumAt({ items: [{ a: 'x' }] }, 'items[].a')).toEqual({ problem: 'record 1 has no figure at \'a\' ("x")' });
    expect(sumAt({ items: [] }, 'items.a')).toHaveProperty('problem');
  });

  test('records at another system the operator has not allowed are not read', async () => {
    const other = await assertRawTotal(pg, JSON.stringify({ screen: `${base}/reports/sales`, figure: 'Total', source: 'http://records.elsewhere.test/api', field: '[].a' }), 5000).catch(e => e);
    expect(other).toBeInstanceOf(InconclusiveError);
    expect((other as Error).message).toMatch(/has not allowed/);
  }, 30_000);
});
