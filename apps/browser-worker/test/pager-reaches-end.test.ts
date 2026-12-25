import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { assertPagerReachesEnd, statedTotal } from '../src/execution/page-sweeps.js';

/** A server-paged list. bug: 'off-by-one' offers Next past a full last page; 'drop-last' never serves the remainder; 'overlap' repeats a row. */
function list(url: URL): string {
  const n = Number(url.searchParams.get('n')), size = 10, page = Number(url.searchParams.get('page') ?? '1'), bug = url.searchParams.get('bug') ?? '';
  const pagesTotal = bug === 'drop-last' ? Math.floor(n / size) : Math.ceil(n / size);
  const from = (page - 1) * size - (bug === 'overlap' && page > 1 ? 1 : 0);
  const rows = Array.from({ length: Math.max(0, Math.min(size, n - from)) }, (_, i) => `<tr><td>Order ${from + i + 1}</td></tr>`).slice(0, page > pagesTotal ? 0 : bug === 'short-middle' && page === 2 ? size - 1 : size).join('');
  const more = bug === 'off-by-one' ? page <= pagesTotal : page < pagesTotal;
  const link = (p: number) => { const u = new URL(url); u.searchParams.set('page', String(p)); return u.pathname + u.search; };
  const next = url.searchParams.get('nopager') ? '' : more ? `<a rel="next" href="${link(page + 1)}">Next</a>` : '<button disabled>Next</button>';
  const said = url.searchParams.get('silent') ? '' : `<p>Showing ${from + 1}–${from + size} of ${n}</p>`;
  return `<!doctype html><html lang="en"><head><title>Orders</title></head><body><h1>Orders</h1>${said}<table><tbody>${rows}</tbody></table>${next}</body></html>`;
}

let server: Server; let base = ''; let pool: BrowserPool; let page: Page; let close: () => Promise<void>;
beforeAll(async () => {
  server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(list(new URL(req.url ?? '/', 'http://x'))); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  const context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15000 } as never);
  page = await context.newPage(); close = () => context.close();
}, 60000);
afterAll(async () => { await close?.(); await pool?.close(); server?.close(); });
const walk = async (query: string) => { await page.goto(`${base}/orders?${query}`); return assertPagerReachesEnd(page); };

describe('NEG-024: the pager reaches the end of the list correctly at every boundary', () => {
  test('the stated total is read from either wording, and nothing else', () => {
    expect(statedTotal('Showing 11–20 of 1,234 orders')).toBe(1234);
    expect(statedTotal('23 results')).toBe(23);
    expect(statedTotal('Order 12 of the day')).toBeNull();
  });
  test('exactly one page, exactly two pages, and one row past a page each pass and say which boundary', async () => {
    expect(await walk('n=7')).toBe('Walked 1 page(s) of up to 7 row(s) to the end: everything fits on one page and Next is disabled; the 7 rows shown match the stated total.');
    expect(await walk('n=20')).toBe('Walked 2 page(s) of up to 10 row(s) to the end: the list ends exactly on a page boundary, and Next stops there; the 20 rows shown match the stated total.');
    expect(await walk('n=21')).toBe('Walked 3 page(s) of up to 10 row(s) to the end: the list ends one row past a full page, and that row has a page of its own; the 21 rows shown match the stated total.');
    expect(await walk('n=25&silent=1')).toBe('Walked 3 page(s) of up to 10 row(s) to the end: the last page holds the remaining 5.');
  });
  test('a list with no pager is checked only against a total it states, and otherwise gives no verdict', async () => {
    await expect(walk('n=7&nopager=1&silent=1')).rejects.toThrow('The list has no Next control and states no total, so there is no end of the list to reach.');
    expect(await walk('n=7&nopager=1')).toBe('The list has no pager and shows all 7 rows it says it holds.');
    await expect(walk('n=12&nopager=1')).rejects.toThrow('the list says it holds 12 but shows 10 and offers no Next control, so 2 row(s) can never be reached');
  });
  test('Next offered past a full last page fails', async () => {
    await expect(walk('n=20&bug=off-by-one&silent=1')).rejects.toThrow('Next was enabled on page 2 and led to an empty page 3: the pager offered a page that does not exist');
  });
  test('a remainder that is never served fails against the stated total', async () => {
    await expect(walk('n=21&bug=drop-last')).rejects.toThrow('the list says it holds 21 but its 2 page(s) show 20, so 1 row(s) can never be reached');
  });
  test('a page before the last that is not full fails, naming it', async () => {
    await expect(walk('n=35&bug=short-middle&silent=1')).rejects.toThrow('page 2 holds 9 rows where every page before the last holds 10');
  });
  test('a row on two pages fails', async () => {
    await expect(walk('n=15&bug=overlap&silent=1')).rejects.toThrow('"Order 10" is on page 1 and page 2');
  });
  test('an empty list, and a pager that never ends, give no verdict', async () => {
    await expect(walk('n=0')).rejects.toThrow('The list shows no rows, so its pages cannot be walked.');
    await page.goto(`${base}/orders?n=400`);
    await expect(assertPagerReachesEnd(page, 3)).rejects.toThrow('Next was still enabled after 3 pages, so the end of the list was not reached.');
  });
});
