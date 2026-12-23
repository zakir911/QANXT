import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertFiltersNarrow } from '../src/execution/filter-oracle.js';

/**
 * FUN-042: each select filter applied alone and two together, every row read.
 *
 *   /orders        correct, filtered on the server by a GET form                     pass
 *   /leaky         "Open" also keeps the "On hold" rows                              fail
 *   /combined      each filter works alone; together only the first applies          fail
 *   /scripted      correct, filtered in the page when a select changes               pass
 *   /inert         the selects are in no form and nothing listens to them           not evaluated
 *   /no-column     correct, but the status is not displayed; the region still reads   pass
 *   /bare          correct, but neither filtered column is displayed                not evaluated
 */
const ORDERS = [
  { id: 'O-1', status: 'Open', region: 'North' }, { id: 'O-2', status: 'Closed', region: 'North' },
  { id: 'O-3', status: 'On hold', region: 'South' }, { id: 'O-4', status: 'Open', region: 'South' },
  { id: 'O-5', status: 'Closed', region: 'South' }, { id: 'O-6', status: 'On hold', region: 'North' }
];
const select = (name: string, values: string[], chosen?: string) => `<select name="${name}"><option value="">All</option>`
  + values.map(v => `<option value="${v}"${v === chosen ? ' selected' : ''}>${v}</option>`).join('') + '</select>';

function page(path: string, query: URLSearchParams): string {
  const status = query.get('status') ?? '';
  const region = query.get('region') ?? '';
  const keep = ORDERS.filter(o => {
    if (path === '/scripted' || path === '/inert') return true;
    const statusOk = !status || (path === '/leaky' && status === 'Open' ? o.status !== 'Closed' : o.status === status);
    const regionOk = !region || path === '/combined' && status !== '' || o.region === region;
    return statusOk && regionOk;
  });
  const showStatus = path !== '/no-column' && path !== '/bare';
  const showRegion = path !== '/bare';
  const rows = keep.map(o => `<tr data-status="${o.status}" data-region="${o.region}"><td>${o.id}</td>${showStatus ? `<td>${o.status}</td>` : ''}${showRegion ? `<td>${o.region}</td>` : ''}</tr>`).join('');
  const controls = `${select('status', ['Open', 'Closed', 'On hold'], status)} ${select('region', ['North', 'South'], region)}`;
  const filters = path === '/scripted' || path === '/inert' ? `<div>${controls}</div>` : `<form method="get" action="${path}">${controls}<button>Apply</button></form>`;
  const script = path === '/scripted' ? `<script>
    const run = () => { const s = document.querySelector('[name=status]').value, r = document.querySelector('[name=region]').value;
      document.querySelectorAll('tbody tr').forEach(tr => { tr.hidden = (s && tr.dataset.status !== s) || (r && tr.dataset.region !== r); if (tr.hidden) tr.remove(); }); };
    document.querySelectorAll('select').forEach(el => el.addEventListener('change', run));</script>` : '';
  return `<!doctype html><title>Orders</title><h1>Orders</h1>${filters}<table><thead><tr><th>Order</th>${showStatus ? '<th>Status</th>' : ''}${showRegion ? '<th>Region</th>' : ''}</tr></thead><tbody>${rows}</tbody></table>${script}`;
}

describe('a filter keeps only the rows it names', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  const logger = new Logger('error', {}, () => {});
  const asked = JSON.stringify({ filters: ['status', 'region'] });
  const ask = async (path: string) => { await pg.goto(`${base}${path}`); return assertFiltersNarrow(pg, asked); };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(page(url.pathname, url.searchParams));
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
  }, 60_000);
  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a correct server-side filter passes alone and combined', async () => {
    await expect(ask('/orders')).resolves.toBeUndefined();
  }, 60_000);

  test('a filter that keeps rows of another option fails, naming the row', async () => {
    const result = ask('/leaky');
    await expect(result).rejects.toThrow(OracleError);
    await expect(result).rejects.toThrow(/with status = "Open", a row shows "On hold" \(O-3 \| On hold \| South\)/);
  }, 60_000);

  test('filters that work alone but not together fail on the combination only', async () => {
    const result = ask('/combined');
    await expect(result).rejects.toThrow(OracleError);
    await expect(result).rejects.toThrow(/with status = "Open" and region = "North", a row shows "South"/);
    await expect(result).rejects.not.toThrow(/with status = "Open", a row/);
  }, 60_000);

  test('a correct filter applied in the page on change passes', async () => {
    await expect(ask('/scripted')).resolves.toBeUndefined();
  }, 60_000);

  test('a filter that visibly does nothing is not evaluated', async () => {
    const result = ask('/inert');
    await expect(result).rejects.toThrow(InconclusiveError);
    await expect(result).rejects.toThrow(/changed neither the address nor the rows/);
  }, 60_000);

  test('a status that is not displayed is not judged, while the displayed region still is', async () => {
    // The status column is absent, so no row can show the wrong status; the region still reads.
    await expect(ask('/no-column')).resolves.toBeUndefined();
  }, 60_000);

  test('a listing that displays no filtered column is not evaluated', async () => {
    const result = ask('/bare');
    await expect(result).rejects.toThrow(InconclusiveError);
    await expect(result).rejects.toThrow(/No cell reads as any option of status = "Open"/);
  }, 60_000);

  // Three correct listings that a looser reading would misjudge.
  const special = (path: string, query: URLSearchParams) => {
    const status = query.get('status') ?? '';
    const keep = ORDERS.filter(o => !status || o.status === status);
    const per = query.get('per') ?? '10';
    const cells = (o: typeof ORDERS[number], i: number) =>
      path === '/history' ? `<td>${o.id}</td><td>${o.status}</td><td>${o.status === 'Open' ? 'Closed' : 'Open'}</td>`
        : path === '/paged' ? `<td>${o.id}</td><td>${o.status}</td><td>${i % 2 ? '10' : '25'}</td>`
          : `<td>${o.id}</td><td>${o.status} (since May)</td>`;
    const perSelect = path === '/paged' ? `<select name="per"><option value="10"${per === '10' ? ' selected' : ''}>10</option><option value="25"${per === '25' ? ' selected' : ''}>25</option></select>` : '';
    return `<!doctype html><title>Orders</title><form method="get" action="${path}">${select('status', ['Open', 'Closed', 'On hold'], status)}${perSelect}<button>Apply</button></form>`
      + `<table><tbody>${keep.map((o, i) => `<tr>${cells(o, i)}</tr>`).join('')}</tbody></table>`;
  };
  const askSpecial = async (path: string, filters: string[]) => {
    await pg.route(`${base}${path}**`, route => {
      const url = new URL(route.request().url());
      return route.fulfill({ status: 200, contentType: 'text/html', body: special(url.pathname, url.searchParams) });
    });
    await pg.goto(`${base}${path}`);
    return assertFiltersNarrow(pg, JSON.stringify({ filters }));
  };

  test('a row that shows the chosen option and, elsewhere, another is kept correctly', async () => {
    // A "previous status" column: Open rows read "Closed" in it. The row still shows Open.
    await expect(askSpecial('/history', ['status'])).resolves.toBeUndefined();
  }, 60_000);

  test('a rows-per-page choice is not read as a filter on what the rows say', async () => {
    // Choosing 25 leaves rows whose quantity reads 10, which is not a filter keeping them.
    await expect(askSpecial('/paged', ['status', 'per'])).resolves.toBeUndefined();
  }, 60_000);

  test('a cell that carries more than the label is not read as showing it', async () => {
    const result = askSpecial('/annotated', ['status']);
    await expect(result).rejects.toThrow(InconclusiveError);
  }, 60_000);
});
