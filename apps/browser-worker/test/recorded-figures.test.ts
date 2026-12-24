import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertRecordedFigures, readListing, type FigureStore } from '../src/execution/recorded-figures-oracle.js';
import type { RecordedValues } from '../src/api/control-plane-client.js';

/**
 * DAT-011: a listing's figures recorded once, and later runs held to them. The fixture is one
 * application whose data a test changes between two runs, as a migration might:
 *
 *   rows      which accounts the listing shows
 *   balance   acc-2's balance
 *   heading   acc-1's page heading
 *   gone      acc-1's page answers 404
 */
interface State { rows: string[]; balance: string; heading: string; gone: boolean; table: boolean }
const fresh = (): State => ({ rows: ['acc-1', 'acc-2', 'acc-3'], balance: '£1,250.50', heading: 'Account acc-1', gone: false, table: true });

describe('a listing held to the figures recorded before', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  let state: State;
  let kept: Map<string, { values: RecordedValues; recordedAt: string }>;
  let saves: number;
  const store: FigureStore = {
    load: async name => kept.get(name) ?? null,
    save: async (name, values) => { saves++; kept.set(name, { values, recordedAt: '2026-12-01' }); }
  };
  const run = async () => {
    await pg.goto(`${base}/accounts`);
    return assertRecordedFigures(pg, 'accounts', store).then(() => 'passed', (e: Error) => e);
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = req.url ?? '/';
      if (path === '/accounts') {
        const amounts: Record<string, string> = { 'acc-1': '£100.00', 'acc-2': state.balance, 'acc-3': '£9.50' };
        const rows = state.rows.map(r => `<tr><td><a href="/accounts/${r}">${r}</a></td><td>Holder ${r}</td><td>${amounts[r]}</td></tr>`).join('');
        const elsewhere = `<tr><td><a href="${base.replace('127.0.0.1', 'localhost')}/accounts/acc-9">acc-9</a></td><td>Holder</td><td>£0.00</td></tr>`;
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(state.table
          ? `<!doctype html><main><table><tr><th>Account</th><th>Holder</th><th>Balance</th></tr>${elsewhere}${rows}</table></main>`
          : '<!doctype html><main><p>No accounts view here.</p></main>');
      }
      const one = /^\/accounts\/(acc-\d)$/.exec(path)?.[1];
      if (one && !(one === 'acc-1' && state.gone)) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(`<!doctype html><h1>${one === 'acc-1' ? state.heading : `Account ${one}`}</h1>`);
      }
      res.writeHead(404); res.end('not found');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    state = fresh(); kept = new Map(); saves = 0;
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('the first run records the figures, says so, and passes on nothing', async () => {
    const result = await run();
    expect(result).toBeInstanceOf(InconclusiveError);
    expect((result as Error).message).toBe("Recorded 'accounts' now: 4 rows, Balance totalling 1360, 3 sample records. Nothing to compare with yet; later runs are held to these figures.");
    expect(saves).toBe(1);
  }, 30_000);

  test('the same data on a later run passes, and the recording is never replaced', async () => {
    await run();
    expect(await run()).toBe('passed');
    expect(saves).toBe(1);
  }, 30_000);

  test('a row lost in the move is caught by the count', async () => {
    await run();
    state.rows = ['acc-1', 'acc-2'];
    const result = await run();
    expect(result).toBeInstanceOf(OracleError);
    expect((result as Error).message).toMatch(/^Against the figures recorded as 'accounts' on 2026-12-01: it lists 3 rows where 4 were recorded; the Balance column totals 1350.5 where 1360 was recorded\. A migration/);
    expect(saves).toBe(1);
  }, 30_000);

  test('a figure changed in the move is caught by its column total', async () => {
    await run();
    state.balance = '£1,250.05';
    const result = await run();
    expect(result).toBeInstanceOf(OracleError);
    expect((result as Error).message).toMatch(/the Balance column totals 1359\.55 where 1360 was recorded\./);
    expect((result as Error).message).not.toMatch(/rows where/);
  }, 30_000);

  test('an old record that no longer opens is caught', async () => {
    await run();
    state.gone = true;
    expect(((await run()) as Error).message).toMatch(/the recorded record "acc-1 Holder acc-1 £100\.00" no longer opens \(http:\/\/127\.0\.0\.1:\d+\/accounts\/acc-1\)\./);
  }, 30_000);

  test('an old record that opens as something else is caught by its heading', async () => {
    await run();
    state.heading = 'Account not found';
    expect(((await run()) as Error).message).toMatch(/is headed "Account not found" where "Account acc-1" was recorded/);
  }, 30_000);

  test('a column that stops holding only figures is named', async () => {
    await run();
    state.balance = 'n/a';
    expect(((await run()) as Error).message).toMatch(/the Balance column no longer holds only figures \(it totalled 1360\)/);
  }, 30_000);

  test('a screen with no table is not evaluated and records nothing', async () => {
    state.table = false;
    expect(await run()).toBeInstanceOf(InconclusiveError);
    expect(saves).toBe(0);
  }, 30_000);

  test('only columns of figures are totalled, and only links on this application are sampled', async () => {
    await pg.goto(`${base}/accounts`);
    const read = await readListing(pg);
    expect(Object.keys(read.totals)).toEqual(['Balance']);
    expect(read.samples.map(s => s.text)).toEqual(['acc-1 Holder acc-1 £100.00', 'acc-2 Holder acc-2 £1,250.50', 'acc-3 Holder acc-3 £9.50']);
    expect(read.samples.every(s => s.heading?.startsWith('Account acc-'))).toBe(true);
  }, 30_000);

  test('a run with nowhere to keep figures is not evaluated', async () => {
    await pg.goto(`${base}/accounts`);
    await expect(assertRecordedFigures(pg, 'accounts', undefined)).rejects.toBeInstanceOf(InconclusiveError);
  }, 30_000);
});
