import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertDependentsFollow } from '../src/execution/dependents-oracle.js';

/**
 * INT-002: cancelling order o-1 should void invoice inv-1 and cancel shipment s-1. The fixture's
 * cancel handler, by mode:
 *
 *   both       updates the invoice and the shipment                       pass
 *   one        updates the invoice only                                   fail: shipment not told
 *   gone       updates the invoice, deletes the shipment page             fail: no longer opens
 *   crash      500                                                        fail
 *   refused    403                                                        not evaluated
 *   early      the invoice already reads "Void" before anything happens   not evaluated
 */
type Mode = 'both' | 'one' | 'gone' | 'crash' | 'refused' | 'early';

describe('a change reaching the screens that depend on the record', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  let mode: Mode;
  let invoice: string;
  let shipment: string | null;
  let posts: number;
  const run = async (destructive = true) => {
    await pg.goto(`${base}/orders/o-1`);
    const step = JSON.stringify({ press: 'Cancel order', then: [
      { screen: `${base}/invoices/inv-1`, shows: 'Void' }, { screen: `${base}/shipments/s-1`, shows: 'Cancelled' }] });
    return assertDependentsFollow(pg, step, 5000, destructive).then(() => 'passed', (e: Error) => e);
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><main>${body}</main>`); };
      if (req.method === 'GET' && req.url === '/orders/o-1') return html(200, `<h1>Order o-1</h1><form method="post" action="/orders/o-1/cancel" onsubmit="return confirm('Cancel?')"><button>Cancel order</button></form>`);
      // The status is drawn by script from character codes, so the word is not in the raw document.
      if (req.method === 'GET' && req.url === '/invoices/inv-1') return html(200, `<h1>Invoice inv-1</h1><p id="s"></p><script>document.getElementById('s').textContent = 'Status: ' + String.fromCharCode(${[...invoice].map(c => c.charCodeAt(0)).join(',')})</script>`);
      if (req.method === 'GET' && req.url === '/shipments/s-1') return shipment === null ? html(404, '<h1>Not found</h1>') : html(200, `<h1>Shipment s-1</h1><p>Status: ${shipment}</p>`);
      if (req.method === 'POST' && req.url === '/orders/o-1/cancel') {
        req.resume(); posts++;
        if (mode === 'crash') return html(500, '<h1>Internal Server Error</h1>');
        if (mode === 'refused') return html(403, '<h1>Forbidden</h1>');
        invoice = 'Void';
        if (mode === 'both') shipment = 'Cancelled';
        if (mode === 'gone') shipment = null;
        return html(200, '<p>Order cancelled.</p>');
      }
      html(404, 'not found');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    mode = 'both'; invoice = 'Issued'; shipment = 'Packed'; posts = 0;
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a change that reaches every dependent screen passes, read as each screen draws itself', async () => {
    expect(await run()).toBe('passed');
    expect(posts).toBe(1);
  }, 30_000);

  test('a dependent screen left showing the old state fails, naming it and how many did follow', async () => {
    mode = 'one';
    const result = await run();
    expect(result).toBeInstanceOf(OracleError);
    expect((result as Error).message).toBe('After "Cancel order", /shipments/s-1 does not show "Cancelled". 1 of the 2 dependent screens did show the change. A change has to reach every screen that depends on the record.');
  }, 30_000);

  test('a dependent screen that stops opening fails', async () => {
    mode = 'gone';
    expect(((await run()) as Error).message).toMatch(/^After "Cancel order", \/shipments\/s-1 no longer opens \(404\)\./);
  }, 30_000);

  test('a crash fails, and a refusal is not evaluated', async () => {
    mode = 'crash';
    expect(((await run()) as Error).message).toBe('Pressing "Cancel order" answered HTTP 500.');
    mode = 'refused';
    expect(((await run()) as Error).message).toMatch(/was refused \(403\), so there was no change to follow/);
  }, 30_000);

  test('a dependent screen already showing the words is not evaluated, and nothing is pressed', async () => {
    invoice = 'Void';
    const result = await run();
    expect(result).toBeInstanceOf(InconclusiveError);
    expect((result as Error).message).toMatch(/\/invoices\/inv-1 already shows "Void" before anything is pressed/);
    expect(posts).toBe(0);
  }, 30_000);

  test('a dependent screen that does not open first is not evaluated, and nothing is pressed', async () => {
    shipment = null;
    expect(((await run()) as Error).message).toMatch(/\/shipments\/s-1 does not open before anything is pressed \(404\)/);
    expect(posts).toBe(0);
  }, 30_000);

  test('nothing is pressed unless destructive actions are allowed', async () => {
    expect(await run(false)).toBeInstanceOf(InconclusiveError);
    expect(posts).toBe(0);
  }, 30_000);
});
