import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertColumnsSort, assertPagerMoves, columnKind, columnOrder } from '../src/execution/page-sweeps.js';

/**
 * A listing that sorts and pages correctly, and twins that each get one thing wrong. The
 * state lives in the address (?sort=, ?page=), as a server-rendered listing keeps it.
 */
const ROWS = [
  ['INV-104', 'Echo', '1,250.00', '2026-03-02', 'Open'], ['INV-101', 'Bolt', '75.50', '2026-01-15', 'Paid'],
  ['INV-109', 'Cog', '980.00', '2026-02-20', 'Overdue'], ['INV-102', 'Dyna', '12.00', '2026-04-11', 'Open'],
  ['INV-107', 'Acme', '3,400.00', '2026-01-02', 'Paid'], ['INV-105', 'Flux', '410.25', '2026-03-30', 'Open']
];
const STATUS_RANK: Record<string, number> = { Overdue: 0, Open: 1, Paid: 2 };

function render(path: string): string {
  const url = new URL(path, 'http://x');
  const flaw = url.pathname.slice(1);
  const sort = url.searchParams.get('sort');
  const pageNo = Number(url.searchParams.get('page') ?? '1');
  let rows = [...ROWS];
  const num = (s: string) => Number(s.replace(/,/g, ''));
  if (sort === 'amount') rows.sort((a, b) => flaw === 'sorts-as-text' ? a[2]!.localeCompare(b[2]!) : num(a[2]!) - num(b[2]!));
  if (sort === 'date') rows.sort((a, b) => a[3]!.localeCompare(b[3]!));
  if (sort === 'status') rows.sort((a, b) => STATUS_RANK[a[4]!]! - STATUS_RANK[b[4]!]!);
  if (sort === 'customer' && flaw !== 'dead-header') rows.sort((a, b) => a[1]!.localeCompare(b[1]!));
  const size = 2;
  const start = flaw === 'overlap' ? (pageNo - 1) * (size - 1) : (pageNo - 1) * size;
  const shown = flaw === 'same-page' ? rows.slice(0, size) : rows.slice(start, start + size);
  const last = Math.ceil(rows.length / size) + (flaw === 'phantom' ? 1 : 0);
  const link = (label: string, params: Record<string, string>) => `<a href="/${flaw}?${new URLSearchParams(params)}">${label}</a>`;
  const table = (body: string[][]) => `<table><thead><tr><th>Number</th><th>${link('Customer', { sort: 'customer' })}</th>
      <th>${link('Amount', { sort: 'amount' })}</th><th>${link('Date', { sort: 'date' })}</th><th>${link('Status', { sort: 'status' })}</th></tr></thead>
      <tbody>${body.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  if (url.searchParams.has('paged')) {
    const nav = `<nav aria-label="Pagination">${pageNo > 1 ? link('Previous', { paged: '1', page: String(flaw === 'prev-broken' ? pageNo : pageNo - 1) }) : ''}
      ${pageNo < last ? link('Next', { paged: '1', page: String(pageNo + 1) }) : '<span>Next</span>'}</nav>`;
    return table(shown) + nav;
  }
  return table(rows);
}

describe('pure rules', () => {
  test('a column is a number or date column only when every filled cell agrees', () => {
    expect(columnKind(['£1,250.00', '75.50', '—', '-3'])).toBe('number');
    expect(columnKind(['2026-03-02', '2 Jan 2026', ''])).toBe('date');
    expect(columnKind(['12', 'twelve'])).toBe('text');
  });
  test('order is judged either way round, ignoring empty cells, and needs three different values', () => {
    expect(columnOrder(['1', '—', '5', '9'], 'number')).toBe('ascending');
    expect(columnOrder(['9', '5', '1'], 'number')).toBe('descending');
    expect(columnOrder(['1,250.00', '12.00', '3,400.00'], 'number')).toBe('unsorted');
    expect(columnOrder(['a', 'a', 'b'], 'text')).toBe('unjudged');
    expect(columnOrder(['item 2', 'item 10', 'item 30'], 'text')).toBe('ascending');
  });
});

describe('in a real browser', () => {
  let server: Server; let base: string; let pool: BrowserPool; let context: BrowserContext; let page: Page;
  const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as Error);
  beforeAll(async () => {
    server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<!doctype html><title>t</title>${render(req.url ?? '/')}`); });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
  });
  afterAll(async () => { await context?.close().catch(() => undefined); await pool.shutdown?.(); server.close(); });

  test('a listing whose headers sort passes, a status column ordered by priority included', async () => {
    await page.goto(`${base}/ok`);
    expect(await failure(assertColumnsSort(page))).toBeUndefined();
  }, 30_000);

  test('amounts sorted as text are reported', async () => {
    await page.goto(`${base}/sorts-as-text`);
    const e = await failure(assertColumnsSort(page));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('"Amount" holds numbers');
  }, 30_000);

  test('a header offered as sortable that changes nothing is reported', async () => {
    await page.goto(`${base}/dead-header`);
    const e = await failure(assertColumnsSort(page));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('"Customer" is offered as sortable');
  }, 30_000);

  test('a pager that moves through the list passes, Previous included', async () => {
    await page.goto(`${base}/ok?paged=1&page=1`);
    expect(await failure(assertPagerMoves(page))).toBeUndefined();
  }, 30_000);

  test.each([
    ['same-page', 'exactly the same 2 rows'],
    ['phantom', 'a page with no rows']
  ])('a pager that %s is reported', async (flaw, says) => {
    await page.goto(`${base}/${flaw}?paged=1&page=${flaw === 'phantom' ? 3 : 1}`);
    const e = await failure(assertPagerMoves(page));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain(says);
  }, 30_000);

  test('a Previous that does not return to the first page is reported', async () => {
    await page.goto(`${base}/prev-broken?paged=1&page=1`);
    const e = await failure(assertPagerMoves(page));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('Previous did not bring back');
  }, 30_000);

  test('a disabled Next button cannot be judged, and a status column ordered by priority is not reported', async () => {
    await context.route('**/disabled-next', route => route.fulfill({ contentType: 'text/html',
      body: '<table><tbody><tr><td>a</td></tr><tr><td>b</td></tr></tbody></table><button disabled>Next</button>' }));
    await page.goto(`${base}/disabled-next`);
    const e = await failure(assertPagerMoves(page));
    expect(e).toBeInstanceOf(InconclusiveError);
    expect(e!.message).toContain('disabled');
  }, 30_000);

  test('a pager that hides rows in the page rather than removing them passes', async () => {
    // All rows are in the document and Next only changes which are drawn. Hidden rows used to be
    // read as shown, so both pages read as all four rows and the pager was reported as stuck.
    await context.route('**/client-pager', route => route.fulfill({ contentType: 'text/html', body: `<table><tbody>${['A1 x', 'A2 y', 'A3 z', 'A4 w'].map((r, i) => `<tr ${i > 1 ? 'hidden' : ''}><td>${r}</td></tr>`).join('')}</tbody></table>
      <button onclick="for(const [i,r] of [...document.querySelectorAll('tr')].entries())r.hidden=i<2">Next</button>` }));
    await page.goto(`${base}/client-pager`);
    expect(await failure(assertPagerMoves(page))).toBeUndefined();
  }, 30_000);

  test('a pager whose pages overlap is reported', async () => {
    await context.route('**/*', async route => {
      const u = new URL(route.request().url());
      if (u.pathname === '/overlap2') {
        const n = Number(u.searchParams.get('page') ?? '1');
        const rows = (n === 1 ? ['A1 x', 'A2 y', 'A3 z'] : ['A2 y', 'A3 z', 'A4 w']).map(r => `<tr><td>${r}</td></tr>`).join('');
        return route.fulfill({ contentType: 'text/html', body: `<table><tbody>${rows}</tbody></table><a href="/overlap2?page=${n + 1}" rel="next">Next</a>` });
      }
      return route.continue();
    });
    await page.goto(`${base}/overlap2?page=1`);
    const e = await failure(assertPagerMoves(page));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('2 rows appear on both');
  }, 30_000);

  test('no Next control, or a disabled one, cannot be judged', async () => {
    await page.goto(`${base}/ok`);
    expect(await failure(assertPagerMoves(page))).toBeInstanceOf(InconclusiveError);
    await page.goto(`${base}/ok?paged=1&page=3`);
    expect(await failure(assertPagerMoves(page))).toBeInstanceOf(InconclusiveError);
  }, 30_000);
});

import { assertLayoutAcrossWidths } from '../src/execution/page-sweeps.js';
describe('every common width', () => {
  let pool: BrowserPool; let context: BrowserContext; let page: Page;
  beforeAll(async () => { pool = new BrowserPool(true, new Logger('error', {}, () => {})); context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 }); page = await context.newPage(); }, 60_000);
  afterAll(async () => { await context?.close().catch(() => undefined); await pool?.close?.().catch(() => undefined); });
  const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as Error);

  test('a page with a fixed 400px block breaks only below 400px, and the window is put back', async () => {
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.setContent('<body style="margin:0"><div style="width:400px;height:50px;background:#ccc">Account summary</div></body>');
    const e = await failure(assertLayoutAcrossWidths(page));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('at 320px: the page scrolls sideways by 80px');
    expect(e!.message).toContain('at 390px');
    expect(e!.message).not.toContain('at 430px');
    expect(page.viewportSize()).toEqual({ width: 1200, height: 800 });
  }, 60_000);

  test('a fluid page passes at every width', async () => {
    await page.setContent('<body style="margin:0"><div style="max-width:400px;height:50px;background:#ccc">Account summary</div></body>');
    expect(await failure(assertLayoutAcrossWidths(page))).toBeUndefined();
  }, 60_000);

  test('controls that collide only on a large phone are reported at that width', async () => {
    await page.setContent(`<style>.a,.b{position:absolute;top:10px;width:120px;height:40px} .a{left:10px} .b{left:200px}
      @media (min-width:420px) and (max-width:440px){ .b{left:40px} }</style><button class="a">Save</button><button class="b">Delete</button>`);
    const e = await failure(assertLayoutAcrossWidths(page));
    expect(e!.message).toContain('at 430px');
    expect(e!.message).not.toContain('at 390px');
  }, 60_000);
});
