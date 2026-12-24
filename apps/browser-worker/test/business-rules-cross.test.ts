import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { allowedRuleOrigins, assertBusinessRule, valueAtPath } from '../src/execution/business-rules-page.js';
import { parseRules } from '../src/execution/business-rules.js';

/**
 * INT-003: two modules that must agree on a total. INT-022: two systems that must agree on a count.
 *
 *   /orders/{id}     the order screen, "Order total"
 *   /invoices/{id}   the invoice for it, "Invoice total": 1 agrees, 2 does not
 *   /api/stock       this application's JSON, { "onHand": { "units": 40 } }
 *   other system     /ledger/1 { "total": "£150.00" }, /ledger/2 { "total": 150 }, /count { "items": [..3] }
 */
const page = (body: string) => `<!doctype html><main>${body}</main>`;
const ORDER = (total: string) => page(`<h1>Order</h1><dl><dt>Order total</dt><dd>${total}</dd><dt>Lines</dt><dd>3</dd></dl>`);
const INVOICE = (total: string, twice = false) => page(`<h1>Invoice</h1><dl><dt>Invoice total</dt><dd>${total}</dd>${twice ? '<dt>Invoice total</dt><dd>£1.00</dd>' : ''}</dl>`);

const rule = (on: string, lines: string) => `rule TOTALS_AGREE
  on      ${on}
  means   The invoice is for what was ordered.
${lines}`;

describe('a rule compares a total across modules and across systems', () => {
  let app: Server;
  let other: Server;
  let base: string;
  let otherBase: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  const otherCookies: string[] = [];
  const logger = new Logger('error', {}, () => {});
  const ask = async (path: string, text: string) => { await pg.goto(`${base}${path}`); return assertBusinessRule(pg, text); };
  const before = process.env.QANXT_RULE_SOURCE_ORIGINS;

  beforeAll(async () => {
    app = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0]!;
      const json = (o: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (path === '/api/stock') return json({ onHand: { units: 40 } });
      if (path === '/api/bounce') { res.writeHead(302, { location: `${otherBase}/ledger/1` }); return res.end(); }
      if (path === '/api/text') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<p>not json</p>'); }
      const body = path === '/orders/1' || path === '/orders/2' ? ORDER('£150.00')
        : path === '/invoices/1' ? INVOICE('£150.00')
        : path === '/invoices/2' ? INVOICE('£120.00')
        : path === '/invoices/3' ? INVOICE('£150.00', true)
        : path === '/stock' ? page('<dl><dt>Units on hand</dt><dd>40</dd></dl>')
        : path === '/stock-off' ? page('<dl><dt>Units on hand</dt><dd>38</dd></dl>')
        : null;
      // The application's own session, which must never travel to the other system.
      res.writeHead(body === null ? 404 : 200, { 'content-type': 'text/html', 'set-cookie': 'sid=app-session; Path=/' });
      res.end(body ?? 'not found');
    });
    other = createServer((req, res) => {
      otherCookies.push(req.headers.cookie ?? '');
      const path = (req.url ?? '/').split('?')[0]!;
      const json = (o: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (path === '/ledger/1') return json({ total: '£150.00' });
      if (path === '/ledger/2') return json({ total: 120 });
      if (path === '/count') return json({ items: [{}, {}, {}] });
      if (path === '/odd') return json({ total: null });
      res.writeHead(500); res.end();
    });
    await new Promise<void>(done => app.listen(0, '127.0.0.1', done));
    await new Promise<void>(done => other.listen(0, 'localhost', done));
    base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    otherBase = `http://localhost:${(other.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
  }, 60_000);
  beforeEach(async () => {
    delete process.env.QANXT_RULE_SOURCE_ORIGINS;
    otherCookies.length = 0;
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterEach(() => { if (before === undefined) delete process.env.QANXT_RULE_SOURCE_ORIGINS; else process.env.QANXT_RULE_SOURCE_ORIGINS = before; });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => app?.close(done));
    await new Promise(done => other?.close(done));
  });

  const FIGURE = `  from    ordered = figure Order total on /orders/{id}
  expect  invoiceTotal == ordered`;

  test('INT-003: an invoice that agrees with its order passes, and one that does not fails with both figures', async () => {
    await expect(ask('/invoices/1', rule('/invoices/{id}', FIGURE))).resolves.toBeUndefined();
    const off = ask('/invoices/2', rule('/invoices/{id}', FIGURE));
    await expect(off).rejects.toThrow(OracleError);
    await expect(off).rejects.toThrow(/120/);
    await expect(ask('/invoices/2', rule('/invoices/{id}', FIGURE))).rejects.toThrow(/150/);
  }, 60_000);

  test('a figure the other screen does not show, or shows twice differently, is not evaluated and says which', async () => {
    const missing = ask('/invoices/1', rule('/invoices/{id}', `  from    ordered = figure Grand total on /orders/{id}
  expect  invoiceTotal == ordered`));
    await expect(missing).rejects.toThrow(InconclusiveError);
    await expect(ask('/invoices/1', rule('/invoices/{id}', `  from    ordered = figure Grand total on /orders/{id}
  expect  invoiceTotal == ordered`))).rejects.toThrow(/shows no figure called 'Grand total'. It shows: 'ordertotal', 'lines'/);
    const twice = ask('/stock', rule('/stock', `  from    billed = figure Invoice total on /invoices/3
  expect  unitsOnHand <= billed`));
    await expect(twice).rejects.toThrow(/shows 'Invoice total' with two different figures/);
  }, 60_000);

  test('INT-022: a count on this application\'s own JSON is compared with the screen', async () => {
    const JSON_RULE = `  from    held = json onHand.units of /api/stock
  expect  unitsOnHand == held
  within  0`;
    await expect(ask('/stock', rule('/stock', JSON_RULE))).resolves.toBeUndefined();
    await expect(ask('/stock-off', rule('/stock-off', JSON_RULE))).rejects.toThrow(OracleError);
  }, 60_000);

  test('another system is read only once the operator has allowed it, and then it is compared', async () => {
    const LEDGER = (n: number) => `  from    booked = json total of ${otherBase}/ledger/${n}
  expect  invoiceTotal == booked`;
    const refused = ask('/invoices/1', rule('/invoices/{id}', LEDGER(1)));
    await expect(refused).rejects.toThrow(InconclusiveError);
    await expect(ask('/invoices/1', rule('/invoices/{id}', LEDGER(1)))).rejects.toThrow(/another system \(http:\/\/localhost:\d+\) the operator has not allowed. Name its origin in QANXT_RULE_SOURCE_ORIGINS/);
    expect(otherCookies, 'nothing was sent to a system nobody allowed').toEqual([]);
    // Nor by way of this application's own address redirecting there: a redirect is not followed.
    await expect(ask('/invoices/1', rule('/invoices/{id}', `  from    booked = json total of /api/bounce
  expect  invoiceTotal == booked`))).rejects.toThrow(/answered 302/);
    expect(otherCookies, 'a redirect did not carry the request to a system nobody allowed').toEqual([]);

    process.env.QANXT_RULE_SOURCE_ORIGINS = `https://elsewhere.test, ${otherBase}/ignored-path`;
    await expect(ask('/invoices/1', rule('/invoices/{id}', LEDGER(1)))).resolves.toBeUndefined();
    const disagree = ask('/invoices/1', rule('/invoices/{id}', LEDGER(2)));
    await expect(disagree).rejects.toThrow(OracleError);
    expect(otherCookies.length).toBeGreaterThan(0);
    expect(otherCookies.every(c => !c.includes('app-session')), 'the application\'s session never went to the other system').toBe(true);

    await expect(ask('/orders/1', rule('/orders/{id}', `  from    counted = json items.length of ${otherBase}/count
  expect  lines == counted
  within  0`))).resolves.toBeUndefined();
  }, 60_000);

  test('an answer that is an error, not JSON, or holds no figure at the path is not evaluated, never a zero', async () => {
    process.env.QANXT_RULE_SOURCE_ORIGINS = otherBase;
    const one = (lines: string) => ask('/invoices/1', rule('/invoices/{id}', `${lines}\n  expect  invoiceTotal == booked`));
    await expect(one(`  from    booked = json total of ${otherBase}/missing`)).rejects.toThrow(/answered 500/);
    await expect(one(`  from    booked = json total of /api/text`)).rejects.toThrow(/its answer is not JSON \(text\/html\)/);
    await expect(one(`  from    booked = json totals.net of /api/stock`)).rejects.toThrow(/the answer has nothing at 'totals'/);
    await expect(one(`  from    booked = json total of ${otherBase}/odd`)).rejects.toThrow(/the value at 'total' is null, which is not a figure/);
  }, 60_000);
});

describe('the cross-screen and cross-system sources are read and refused by shape', () => {
  test('figure and json lines parse into sources', () => {
    const { rules, problems } = parseRules(rule('/invoices/{id}', `  from    ordered = figure Order total on /orders/{id}
  from    booked = json data.0.total of https://ledger.example.test/api/invoices/{id}
  expect  invoiceTotal == ordered + booked - booked`));
    expect(problems).toEqual([]);
    expect(rules[0]).toMatchObject({ kind: 'calculation', sources: [
      { name: 'ordered', kind: 'figure', field: 'Order total', screen: '/orders/{id}' },
      { name: 'booked', kind: 'json', field: 'data.0.total', screen: 'https://ledger.example.test/api/invoices/{id}' }] });
  });

  test('a figure from another origin, a json path that is not dotted names, or an address that is neither is a stated problem', () => {
    const problem = (line: string) => parseRules(rule('/x', `${line}\n  expect  a == b`)).problems.map(p => p.problem).join(' | ');
    expect(problem('  from    b = figure Total on https://elsewhere.test/x')).toMatch(/a rule never takes the browser somewhere else/);
    expect(problem('  from    b = json totals[0] of /api/x')).toMatch(/a 'json' path is names and indexes joined by dots/);
    expect(problem('  from    b = json total of ftp://elsewhere.test/x')).toMatch(/another system's http\(s\) address, and 'ftp:\/\/elsewhere.test\/x' is neither/);
    expect(problem('  from    b = json total of //elsewhere.test/x')).toMatch(/is neither/);
    expect(problem('  from    b = average Total of t on /x')).toMatch(/'<name> = figure <field> on <address>' or '<name> = json <path> of <address>'/);
  });

  test('a value at a path: nested names, an index, a length, and a figure written as text', () => {
    const doc = { totals: { net: 120.5 }, items: [{ price: '£1,200.50' }, { price: 3 }], label: 'none' };
    expect(valueAtPath(doc, 'totals.net')).toEqual({ value: 120.5 });
    expect(valueAtPath(doc, 'items.length')).toEqual({ value: 2 });
    expect(valueAtPath(doc, 'items.0.price')).toEqual({ value: 1200.5 });
    expect(valueAtPath(doc, 'items.1.price')).toEqual({ value: 3 });
    expect(valueAtPath(doc, 'label')).toEqual({ problem: "the value at 'label' is \"none\", which is not a figure" });
    expect(valueAtPath(doc, 'totals.gross')).toEqual({ problem: "the answer has nothing at 'totals.gross'" });
    expect(valueAtPath(null, 'a')).toEqual({ problem: "the answer has nothing at 'a'" });
  });

  test('the operator\'s allowed origins are origins only, http or https', () => {
    expect([...allowedRuleOrigins('https://a.test/path, http://b.test:8080 , ftp://c.test, nonsense,')]).toEqual(['https://a.test', 'http://b.test:8080']);
    expect(allowedRuleOrigins('').size).toBe(0);
  });
});
