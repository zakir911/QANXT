import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertChangeBehaves } from '../src/execution/change-request-oracle.js';
import { assertLayoutAcrossBrowsers } from '../src/execution/cross-browser-layout-oracle.js';
import type { FigureStore } from '../src/execution/recorded-figures-oracle.js';

/**
 * A quote form (CR-42 adds a monthly figure to its answer) and a screen whose layout the
 * modes change, standing in for what another browser would draw.
 *
 *   good       the quote shows "Monthly £10.00" and /quotes lists "Q-120"         pass
 *   wrongsum   the quote shows "Monthly £12.00"                                   fail
 *   refused    the quote answers 422                                              fail
 *   already    /quotes lists "Q-120" before anything is submitted                 not evaluated
 *   moved      the Save button is 40px lower                                      layout fails
 *   nudged     the Save button is 3px lower                                       layout passes within 8px
 *   gone       the Save button is not drawn                                       layout fails
 *   wider      the search field is 60px wider                                     layout fails
 */
type Mode = 'good' | 'wrongsum' | 'refused' | 'already' | 'moved' | 'nudged' | 'gone' | 'wider';

describe('a change request is checked against what it expects, and layout against the reference browser', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  let mode: Mode;
  let quotes: string[];
  let saved: Map<string, unknown>;
  const store: FigureStore = {
    load: async name => saved.has(name) ? { values: saved.get(name) as never, recordedAt: 'now' } : null,
    save: async (name, values) => { saved.set(name, values); }
  };
  const change = (on?: string, destructive = true) => assertChangeBehaves(pg, JSON.stringify({
    ref: 'CR-42', screen: `${base}/quote`, with: [{ field: 'Amount', value: '120' }, { field: 'Term', value: '12' }], press: 'Get quote',
    shows: on ? ['Q-120'] : ['Monthly £10.00'], on: on ? `${base}${on}` : undefined
  }), 5000, destructive).then(() => 'passed', (e: Error) => e);
  const layout = (browser: string) => assertLayoutAcrossBrowsers(pg, JSON.stringify({ screen: `${base}/screen`, tolerance: 8 }), 5000, browser, store)
    .then(() => 'passed', (e: Error) => e);

  beforeAll(async () => {
    server = createServer((req, res) => {
      const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><body style="margin:0;font-family:sans-serif"><main>${body}</main></body>`); };
      const url = new URL(req.url ?? '/', base);
      if (url.pathname === '/quote' && req.method === 'GET') return html(200, '<form method="post"><label>Amount <input name="amount"></label><label>Term <input name="term"></label><button>Get quote</button></form>');
      if (url.pathname === '/quote') {
        let b = ''; req.on('data', c => { b += c; });
        req.on('end', () => {
          if (mode === 'refused') return html(422, 'Unprocessable');
          const f = new URLSearchParams(b); const amount = Number(f.get('amount')); const term = Number(f.get('term'));
          quotes.push(`Q-${amount}`);
          html(200, `<p>Monthly £${(mode === 'wrongsum' ? amount / 10 : amount / term).toFixed(2)}</p>`);
        });
        return;
      }
      if (url.pathname === '/quotes') return html(200, (mode === 'already' ? ['Q-120', ...quotes] : quotes).map(q => `<p>${q}</p>`).join('') || 'none');
      if (url.pathname === '/screen') {
        const top = mode === 'moved' ? 140 : mode === 'nudged' ? 103 : 100;
        const width = mode === 'wider' ? 260 : 200;
        return html(200, `<h1 style="position:absolute;top:10px;left:10px;margin:0">Orders</h1>`
          + `<label style="position:absolute;top:60px;left:10px">Search <input name="q" style="width:${width}px"></label>`
          + (mode === 'gone' ? '' : `<button style="position:absolute;top:${top}px;left:10px;width:80px;height:30px">Save</button>`));
      }
      html(404, 'not found');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    mode = 'good'; quotes = []; saved = new Map();
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a change that does what its request expects passes, on the landing screen and on a named one', async () => {
    expect(await change()).toBe('passed');
    quotes = []; // the first run listed Q-120; the named-screen run must start without it
    expect(await change('/quotes')).toBe('passed');
  }, 30_000);

  test('a change that does something else, or is refused, fails naming the request', async () => {
    mode = 'wrongsum';
    expect(((await change()) as Error).message).toBe('CR-42: after valid data on /quote and "Get quote", /quote does not show "Monthly £10.00", which the change request expects.');
    mode = 'refused';
    expect(((await change()) as Error).message).toBe('CR-42: valid data on /quote (Amount = 120, Term = 12) was answered HTTP 422 after "Get quote".');
  }, 30_000);

  test('a text already shown before the change, or no destructive actions, is not evaluated', async () => {
    mode = 'already';
    const r = await change('/quotes');
    expect(r).toBeInstanceOf(InconclusiveError);
    expect((r as Error).message).toMatch(/^Not evaluated: \/quotes already shows "Q-120" before CR-42 is tried/);
    expect(quotes).toEqual([]);
    expect(await change(undefined, false)).toBeInstanceOf(InconclusiveError);
    expect(quotes).toEqual([]);
  }, 30_000);

  test('the reference browser records, others are compared within the tolerance', async () => {
    const first = await layout('firefox');
    expect(first).toBeInstanceOf(InconclusiveError);
    expect((first as Error).message).toMatch(/no layout of this screen is recorded in chromium/);
    expect(saved.size).toBe(0);
    const recorded = await layout('chromium');
    expect((recorded as Error).message).toMatch(/^Recorded: the layout of this screen in chromium \(\d+ elements\)/);
    expect(saved.has('layout:chromium')).toBe(true);
    expect(await layout('firefox')).toBe('passed');
    mode = 'nudged';
    expect(await layout('webkit')).toBe('passed');
  }, 60_000);

  test('a moved, missing or resized element fails, naming it and the difference', async () => {
    await layout('chromium');
    const expected: Array<[Mode, RegExp]> = [
      ['moved', /^In firefox, this screen's layout differs from chromium by more than 8px: button "Save" is 40px from where it is in chromium\.$/],
      ['gone', /button "Save" is missing/],
      ['wider', /input "q" is 26\dx\d+ where chromium draws it 20\dx\d+/]
    ];
    for (const [m, why] of expected) {
      mode = m;
      const r = await layout('firefox');
      expect(r, m).toBeInstanceOf(OracleError);
      expect((r as Error).message, m).toMatch(why);
    }
    expect(await assertLayoutAcrossBrowsers(pg, JSON.stringify({ screen: `${base}/screen`, tolerance: 8 }), 5000, 'firefox', undefined).catch(e => e)).toBeInstanceOf(InconclusiveError);
  }, 60_000);
});
