import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertJourneyEffect } from '../src/execution/journey-effect-oracle.js';

/**
 * A payment at /payments/new moves the balance on /accounts/acc-1. A payment to "nobody" must be
 * refused, by the payee check, which comes after the debit in the flawed modes.
 *
 *   good          debits the amount; refuses "nobody" before anything                 pass both
 *   double        debits twice the amount                                             fail (by)
 *   debitfirst    debits, then refuses "nobody" without putting the money back        fail (refused)
 *   partial       refuses "nobody" but leaves the transaction on /transactions        fail (refused)
 *   crash         500 for "nobody"                                                    fail (refused)
 *   refuse200     refuses "nobody" by showing the form again with 200, as server pages do  pass
 *   accepts       pays "nobody"                                                       not evaluated
 *   noise         someone else moves the balance once, during the first attempt      pass (retried)
 */
type Mode = 'good' | 'refuse200' | 'double' | 'debitfirst' | 'partial' | 'crash' | 'accepts' | 'noise';

describe('a journey moves another screen by what the rule says, and a refused one leaves nothing', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  let mode: Mode;
  let balance: number;
  let transactions: string[];
  let noiseDone: boolean;
  const pay = (destructive = true) => assertJourneyEffect(pg, JSON.stringify({
    create: `${base}/payments/new`, field: 'Reference', with: [{ field: 'Amount', value: '10' }, { field: 'Payee', value: 'Acme' }], press: 'Pay',
    figure: 'Balance', on: `${base}/accounts/acc-1`, by: -10
  }), 5000, destructive).then(() => 'passed', (e: Error) => e);
  const refuse = () => assertJourneyEffect(pg, JSON.stringify({
    create: `${base}/payments/new`, field: 'Reference', with: [{ field: 'Amount', value: '10' }, { field: 'Payee', value: 'nobody' }], press: 'Pay',
    figure: 'Balance', on: `${base}/accounts/acc-1`, refused: true, nothingOn: [`${base}/transactions`]
  }), 5000, true).then(() => 'passed', (e: Error) => e);

  beforeAll(async () => {
    server = createServer((req, res) => {
      const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><main>${body}</main>`); };
      const url = new URL(req.url ?? '/', base);
      const form = (error = '', ref = '') => `<h1>Pay</h1>${error}<form method="post" action="/payments"><label>Reference <input name="ref" value="${ref}"></label><label>Amount <input name="amount"></label><label>Payee <input name="payee"></label><button>Pay</button></form>`;
      if (req.method === 'GET' && url.pathname === '/payments/new') return html(200, form());
      if (req.method === 'GET' && url.pathname === '/accounts/acc-1') {
        if (mode === 'noise' && !noiseDone && transactions.length === 1) { balance += 5; noiseDone = true; }
        return html(200, `<h1>Current account</h1><dl><dt>Balance</dt><dd>£${balance.toFixed(2)}</dd></dl>`);
      }
      if (req.method === 'GET' && url.pathname === '/transactions') return html(200, `<ul>${transactions.map(t => `<li>${t}</li>`).join('')}</ul>`);
      const shown = /^\/payments\/(\d+)$/.exec(url.pathname);
      if (req.method === 'GET' && shown) return html(200, `<p>Paid: ${transactions[Number(shown[1])] ?? ''}</p>`);
      if (req.method === 'POST' && url.pathname === '/payments') {
        let b = ''; req.on('data', c => { b += c; });
        req.on('end', () => {
          const f = new URLSearchParams(b);
          const amount = Number(f.get('amount')); const ref = f.get('ref') ?? '';
          const bad = f.get('payee') === 'nobody' && mode !== 'accepts';
          if (bad) {
            if (mode === 'crash') return html(500, 'Internal Server Error');
            if (mode === 'debitfirst') balance -= amount;
            if (mode === 'partial') transactions.push(ref);
            return html(mode === 'refuse200' ? 200 : 422, form('<p role="alert">No such payee.</p>', ref));
          }
          balance -= mode === 'double' ? 2 * amount : amount;
          transactions.push(ref);
          res.writeHead(303, { location: `/payments/${transactions.length - 1}` }); res.end();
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
    mode = 'good'; balance = 100; transactions = []; noiseDone = false;
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a payment that moves the balance by its amount passes, and a clean refusal passes', async () => {
    expect(await pay()).toBe('passed');
    expect(balance).toBe(90);
    expect(await refuse()).toBe('passed');
    expect(balance).toBe(90);
    mode = 'refuse200';
    expect(await refuse()).toBe('passed');
  }, 60_000);

  test('a payment that moves the balance by the wrong amount fails, on two readings', async () => {
    mode = 'double';
    expect(((await pay()) as Error).message).toBe('After a submission on /payments/new, Balance on /accounts/acc-1 should change by -10; it went 100 → 80, a change of -20; then again, 80 → 60, a change of -20.');
  }, 60_000);

  test('a refusal that kept the debit, or left the record behind, fails; a crash fails', async () => {
    mode = 'debitfirst';
    expect(((await refuse()) as Error).message).toBe('A submission on /payments/new was refused, but not cleanly: Balance 100 → 90; then again, Balance 90 → 80. What came before the failing step must be left as it was.');
    mode = 'partial'; balance = 100;
    expect(((await refuse()) as Error).message).toMatch(/Balance 100 → 100, and QANXT-\w+ shows on \/transactions; then again/);
    mode = 'crash';
    expect(((await refuse()) as Error).message).toMatch(/answered HTTP 500/);
  }, 60_000);

  test('a refusal that was accepted, a figure the screen lacks, or no destructive actions is not evaluated', async () => {
    mode = 'accepts';
    expect(((await refuse()) as Error)).toBeInstanceOf(InconclusiveError);
    mode = 'good';
    const missing = await assertJourneyEffect(pg, JSON.stringify({ create: `${base}/payments/new`, field: 'Reference', press: 'Pay', figure: 'Available', on: `${base}/accounts/acc-1`, by: -10 }), 5000, true).catch((e: Error) => e);
    expect((missing as Error).message).toMatch(/shows no figure called "Available"\. It shows: balance/);
    balance = 100;
    expect(await pay(false)).toBeInstanceOf(InconclusiveError);
    expect(balance).toBe(100);
  }, 60_000);

  test('a figure moved by someone else once is read again rather than reported', async () => {
    mode = 'noise';
    expect(await pay()).toBe('passed');
    expect(noiseDone).toBe(true);
    expect(transactions).toHaveLength(2);
  }, 60_000);

  test('a wrong effect is an OracleError', async () => {
    mode = 'double';
    expect(await pay()).toBeInstanceOf(OracleError);
  }, 60_000);
});
