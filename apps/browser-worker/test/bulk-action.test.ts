import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertBulkAction } from '../src/execution/bulk-action-oracle.js';

/**
 * FUN-038: approve ord-1 and ord-10 in bulk. ord-1 and ord-10 are both named so a match on "ord-1"
 * that also picked "ord-10" would be visible. The fixture's bulk handler, by mode:
 *
 *   good        approves exactly the ticked rows                                pass
 *   leaky       approves every row                                              fail: unselected changed
 *   silent      approves nothing, says "Done"                                    fail: nothing changed
 *   refused     approves nothing, says "Approval failed: the period is closed"  pass: told
 *   partial     approves ord-1 only, says "Done"                                 fail: ord-10 left
 *   partialtold approves ord-1 only, says "ord-10 could not be approved"        pass: told which
 *   partialvague approves ord-1 only, says "Some orders could not be approved" fail: which is not said
 *   removes     deletes the ticked rows instead                              fail: no longer listed
 *   removesother approves the ticked rows and deletes ord-2                     fail: unselected row gone
 *   crash       500                                                             fail: crash
 */
type Mode = 'good' | 'leaky' | 'silent' | 'refused' | 'partial' | 'partialtold' | 'partialvague' | 'removes' | 'removesother' | 'crash';
const ALL = ['ord-1', 'ord-2', 'ord-10'];
const IDS = [...ALL];

describe('a bulk action changes the selected rows and no others', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  let mode: Mode;
  let status: Record<string, string>;
  let flash: string;
  let posts: number;
  const step = (extra: Partial<Record<string, unknown>> = {}) => JSON.stringify({ select: ['ord-1', 'ord-10'], press: 'Approve selected', column: 'Status', to: 'Approved', ...extra });
  const run = async (destructive = true, extra: Partial<Record<string, unknown>> = {}) => {
    await pg.goto(`${base}/orders`);
    return assertBulkAction(pg, step(extra), 5000, destructive).then(() => 'passed', (e: Error) => e);
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/orders') {
        const rows = IDS.map(id => `<tr><td><input type="checkbox" name="ids" value="${id}" aria-label="Select ${id}"></td><td>${id}</td><td>${status[id]}</td></tr>`).join('');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        const shown = flash; flash = '';
        return res.end(`<!doctype html><main>${shown ? `<p role="status">${shown}</p>` : ''}<form method="post" action="/orders/bulk" onsubmit="return confirm('Approve?')"><table><tr><th></th><th>Order</th><th>Status</th></tr>${rows}</table><button type="submit">Approve selected</button></form></main>`);
      }
      if (req.method === 'POST' && req.url === '/orders/bulk') {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          posts++;
          const ticked = new URLSearchParams(body).getAll('ids');
          if (mode === 'crash') { res.writeHead(500, { 'content-type': 'text/html' }); return res.end('<h1>Internal Server Error</h1>'); }
          if (mode === 'removes') { for (const id of ticked) { delete status[id]; IDS.splice(IDS.indexOf(id), 1); } }
          if (mode === 'removesother') { delete status['ord-2']; IDS.splice(IDS.indexOf('ord-2'), 1); }
          const apply = mode === 'removes' ? [] : mode === 'removesother' ? ticked : mode === 'leaky' ? IDS : mode === 'good' ? ticked : mode.startsWith('partial') ? ticked.slice(0, 1) : [];
          for (const id of apply) status[id] = 'Approved';
          flash = mode === 'refused' ? 'Approval failed: the period is closed.' : mode === 'partialtold' ? `${ticked[1]} could not be approved: it is locked.` : mode === 'partialvague' ? 'Some orders could not be approved.' : 'Done.';
          res.writeHead(303, { location: '/orders' }); res.end();
        });
        return;
      }
      res.writeHead(404); res.end();
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    IDS.splice(0, IDS.length, ...ALL);
    mode = 'good'; status = { 'ord-1': 'Pending', 'ord-2': 'Pending', 'ord-10': 'Pending' }; flash = ''; posts = 0;
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('approving exactly the ticked rows passes, through the browser confirmation', async () => {
    expect(await run()).toBe('passed');
    expect(status).toEqual({ 'ord-1': 'Approved', 'ord-2': 'Pending', 'ord-10': 'Approved' });
  }, 30_000);

  test('a bulk action that also changes a row nobody selected fails, naming it', async () => {
    mode = 'leaky';
    const result = await run();
    expect(result).toBeInstanceOf(OracleError);
    expect((result as Error).message).toBe('"Approve selected" changed rows that were not selected: "ord-2" went from "Pending" to "Approved". Only "ord-1" and "ord-10" were selected.');
  }, 30_000);

  test('nothing changed and nothing said is a failure', async () => {
    mode = 'silent';
    expect(((await run()) as Error).message).toBe('"Approve selected" left every selected row as it was (Status still reads "Pending" for "ord-1", "Pending" for "ord-10"), and nothing said it had failed.');
  }, 30_000);

  test('nothing changed, with the failure said, passes', async () => {
    mode = 'refused';
    expect(await run()).toBe('passed');
  }, 30_000);

  test('a row left out of the action without a word fails, naming the row', async () => {
    mode = 'partial';
    expect(((await run()) as Error).message).toBe('"Approve selected" changed 1 of the 2 selected rows and left "ord-10" (Status still "Pending") without saying why.');
  }, 30_000);

  test('a row left out with the application saying which one passes', async () => {
    mode = 'partialtold';
    expect(await run()).toBe('passed');
  }, 30_000);

  test('a partial failure that does not say which row was left out fails', async () => {
    mode = 'partialvague';
    expect(((await run()) as Error).message).toMatch(/left "ord-10" \(Status still "Pending"\) without saying why/);
  }, 30_000);

  test('an action that removes the selected rows instead of setting the value fails', async () => {
    mode = 'removes';
    expect(((await run()) as Error).message).toBe('"Approve selected" was to set Status to "Approved", and "ord-1", "ord-10" are no longer listed at all.');
  }, 30_000);

  test('an action that removes a row nobody selected fails, naming it', async () => {
    mode = 'removesother';
    expect(((await run()) as Error).message).toBe('"Approve selected" changed rows that were not selected: "ord-2" is no longer listed. Only "ord-1" and "ord-10" were selected.');
  }, 30_000);

  test('a crash fails', async () => {
    mode = 'crash';
    expect(((await run()) as Error).message).toBe('Pressing "Approve selected" on 2 selected rows answered HTTP 500.');
  }, 30_000);

  test('nothing is sent unless destructive actions are allowed', async () => {
    expect(await run(false)).toBeInstanceOf(InconclusiveError);
    expect(posts).toBe(0);
  }, 30_000);

  test('a row already showing the new value, or a missing row or column, is not evaluated and sends nothing', async () => {
    status['ord-1'] = 'Approved';
    expect(((await run()) as Error).message).toMatch(/"ord-1" already reads "Approved"/);
    status['ord-1'] = 'Pending';
    expect(((await run(true, { select: ['ord-7'] })) as Error).message).toMatch(/no rows of the listing read "ord-7"/);
    expect(((await run(true, { column: 'State' })) as Error).message).toMatch(/no column called "State"\. Its columns are "Order", "Status"/);
    expect(posts).toBe(0);
  }, 30_000);

  test('when every other row already shows the new value, leaving them alone cannot be seen', async () => {
    status['ord-2'] = 'Approved';
    expect(((await run()) as Error).message).toMatch(/no other row shows something other than "Approved"/);
    expect(posts).toBe(0);
  }, 30_000);
});
