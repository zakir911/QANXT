import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertBusinessRule } from '../src/execution/business-rules-page.js';
import { parseRules } from '../src/execution/business-rules.js';

/**
 * FUN-076: a dashboard widget compared with the records behind it on another screen.
 *
 *   /dash/good   "Open orders 3", "Unpaid £150.50" — the lists hold 3 open orders and £150.50   pass
 *   /dash/bad    "Open orders 4", "Unpaid £120.00"                                              fail
 */
const ORDERS = `<table data-testid="orders"><thead><tr><th>Order</th><th>Status</th></tr></thead><tbody>
<tr><td>O-1</td><td>Open</td></tr><tr><td>O-2</td><td>Open</td></tr><tr><td>O-3</td><td>Open</td></tr></tbody></table>`;
const INVOICES = (blank: boolean) => `<table id="invoices"><thead><tr><th>Invoice</th><th>Amount</th></tr></thead><tbody>
<tr><td>I-1</td><td>£100.25</td></tr><tr><td>I-2</td><td>${blank ? '' : '£50.25'}</td></tr></tbody></table>`;
const DASH = (open: string, unpaid: string) => `<!doctype html><h1>Dashboard</h1>
<dl><dt>Open orders</dt><dd>${open}</dd><dt>Unpaid</dt><dd>${unpaid}</dd></dl>`;

const rule = (dash: string, lines: string) => `rule WIDGETS_MATCH
  on      /dash/${dash}
  means   The dashboard's figures are the lists behind them.
${lines}`;
const COUNT = `  from    listed = count of orders on /orders
  expect  openOrders == listed
  within  0`;
const SUM = `  from    owed = sum Amount of invoices on /invoices
  expect  unpaid == owed`;

describe('a rule reads a figure from another screen', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  const logger = new Logger('error', {}, () => {});
  const ask = async (path: string, text: string) => { await pg.goto(`${base}${path}`); return assertBusinessRule(pg, text); };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0]!;
      const body = path === '/orders' ? ORDERS
        : path === '/invoices' ? INVOICES(false)
        : path === '/invoices-blank' ? INVOICES(true)
        : path === '/dash/good' ? DASH('3', '£150.50')
        : path === '/dash/bad' ? DASH('4', '£120.00')
        : null;
      res.writeHead(body === null ? 404 : 200, { 'content-type': 'text/html' });
      res.end(body ?? 'not found');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
  }, 60_000);
  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a count and a sum that match the lists pass', async () => {
    await expect(ask('/dash/good', rule('good', COUNT))).resolves.toBeUndefined();
    await expect(ask('/dash/good', rule('good', SUM))).resolves.toBeUndefined();
  }, 60_000);

  test('a widget that disagrees with its list fails, with both figures', async () => {
    await expect(ask('/dash/bad', rule('bad', COUNT))).rejects.toThrow(OracleError);
    const sum = ask('/dash/bad', rule('bad', SUM));
    await expect(sum).rejects.toThrow(OracleError);
    await expect(sum).rejects.toThrow(/120/);
  }, 60_000);

  test('the rule screen is left as it was read: the source is opened in its own tab', async () => {
    await ask('/dash/good', rule('good', COUNT));
    expect(new URL(pg.url()).pathname).toBe('/dash/good');
    expect(context.pages()).toHaveLength(1);
  }, 60_000);

  test('a source that cannot be read is not evaluated, never a zero', async () => {
    const missing = ask('/dash/good', rule('good', COUNT.replace('/orders', '/gone')));
    await expect(missing).rejects.toThrow(InconclusiveError);
    await expect(missing).rejects.toThrow(/answered 404/);
    const noTable = ask('/dash/good', rule('good', COUNT.replace('count of orders', 'count of shipments')));
    await expect(noTable).rejects.toThrow(/no table called 'shipments'/);
    const noColumn = ask('/dash/good', rule('good', SUM.replace('sum Amount', 'sum Balance')));
    await expect(noColumn).rejects.toThrow(/has no column 'Balance'/);
    const blank = ask('/dash/good', rule('good', SUM.replace('/invoices', '/invoices-blank')));
    await expect(blank).rejects.toThrow(InconclusiveError);
    await expect(blank).rejects.toThrow(/row 2 .* has no figure in 'Amount'/);
  }, 60_000);

  test('the parser reads both shapes and refuses what it cannot use', () => {
    const { rules, problems } = parseRules(rule('good', COUNT) + '\n' + rule('good', SUM).replace('WIDGETS_MATCH', 'OWED'));
    expect(problems).toEqual([]);
    expect(rules.map(r => r.kind === 'calculation' && r.sources)).toEqual([
      [{ name: 'listed', kind: 'count', table: 'orders', screen: '/orders' }],
      [{ name: 'owed', kind: 'sum', column: 'Amount', table: 'invoices', screen: '/invoices' }]]);
    const offSite = parseRules(rule('good', COUNT.replace('/orders', 'https://elsewhere.test/orders'))).problems;
    expect(offSite[0]!.problem).toMatch(/starting with '\/'/);
    const unused = parseRules(rule('good', COUNT.replace('openOrders == listed', 'openOrders == 3'))).problems;
    expect(unused[0]!.problem).toMatch(/never uses it/);
    const onSubmit = parseRules(rule('good', `  from listed = count of orders on /orders\n  submit a = 1\n  expect refused`)).problems;
    expect(onSubmit[0]!.problem).toMatch(/cannot, so write the comparison as a rule of its own/);
    const shape = parseRules(rule('good', `  from listed = orders\n  expect openOrders == 3`)).problems;
    expect(shape[0]!.problem).toMatch(/a 'from' line reads/);
  });
});
