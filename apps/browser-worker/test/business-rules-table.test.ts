import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { assertBusinessRule } from '../src/execution/business-rules-page.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import {
  cellsForRow, checkRule, openAddressFor, parseRules, rowIsAskable, valueKey, type TableRule
} from '../src/execution/business-rules.js';

/**
 * The third rule shape: a statement about a table's rows and across them. A rate card says a
 * weight on a band boundary belongs to the upper band; the quote screen is where that is kept or
 * broken, and only a rule that puts each row's boundary to the quote and compares the answer
 * with the *next* row's rate can say which.
 */

const BOUNDARY = `
rule BOUNDARY_TAKES_THE_UPPER_BAND
  on      /carriers/{id}/rates
  means   A weight exactly on a band boundary belongs to the upper band.
  each    row of rate-bands
  open    /carriers/{id}/quote?weight={row.To (kg)}
  expect  ratePerKg == next.ratePerKg
  within  0.001
`;

const CONTIGUOUS = `
rule BANDS_ARE_CONTIGUOUS
  on      /carriers/{id}/rates
  means   Each band starts where the one before it ends.
  each    row of rate-bands
  expect  row.fromKg == previous.toKg
  within  0
`;

const only = (text: string) => {
  const { rules, problems } = parseRules(text);
  expect(problems).toEqual([]);
  expect(rules).toHaveLength(1);
  return rules[0] as TableRule;
};

describe('reading a table rule', () => {
  test('each and open make a table rule, keeping the comparison', () => {
    const rule = only(BOUNDARY);
    expect(rule.kind).toBe('table');
    expect(rule.table).toBe('rate-bands');
    expect(rule.open).toBe('/carriers/{id}/quote?weight={row.To (kg)}');
    expect(rule.comparison).toBe('==');
    expect(rule.within).toBe(0.001);
  });

  test('a table rule needs no open line when it compares rows with each other', () => {
    expect(only(CONTIGUOUS).open).toBeNull();
  });

  test('row, next and previous outside a table rule are refused, naming them', () => {
    const { rules, problems } = parseRules('rule X\n on /a\n expect next.rate == 1');
    expect(rules).toEqual([]);
    expect(problems[0]!.problem).toMatch(/'next\.rate'.*each row of <table>/);
  });

  test('open without each is refused', () => {
    const { problems } = parseRules('rule X\n on /a\n open /b?x={row.a}\n expect total == 1');
    expect(problems[0]!.problem).toMatch(/not which table/);
  });

  test('a table rule naming nothing in a row is refused', () => {
    const { problems } = parseRules('rule X\n on /a\n each row of t\n expect total == 1');
    expect(problems[0]!.problem).toMatch(/names nothing in a row/);
  });

  test('a table rule that also submits is refused: it is read-only', () => {
    const { problems } = parseRules('rule X\n on /a\n each row of t\n submit a = 1\n expect refused');
    expect(problems[0]!.problem).toMatch(/read-only/);
  });

  test('an open address off the application is refused', () => {
    const { problems } = parseRules('rule X\n on /a\n each row of t\n open https://elsewhere.test/q?w={row.a}\n expect row.a == 1');
    expect(problems[0]!.problem).toMatch(/starting with '\/'/);
  });

  test('a protocol-relative open address is refused too: it starts with / and leaves the application', () => {
    const { problems } = parseRules('rule X\n on /a\n each row of t\n open //elsewhere.test/q?w={row.a}\n expect row.a == 1');
    expect(problems[0]!.problem).toMatch(/never takes the browser somewhere else/);
  });

  test('a fill that is neither a route parameter nor a cell is refused', () => {
    const { problems } = parseRules('rule X\n on /a\n each row of t\n open /q?w={next.a}\n expect row.a == 1');
    expect(problems[0]!.problem).toMatch(/neither a route parameter/);
  });

  test('a malformed each line is named', () => {
    const { problems } = parseRules('rule X\n on /a\n each rate-bands\n expect row.a == 1');
    expect(problems[0]!.problem).toMatch(/'row of <table>'/);
  });
});

describe('the pieces a row is checked with', () => {
  const rows = [new Map([['fromkg', 0], ['tokg', 50], ['rateperkg', 2.4]]),
                new Map([['fromkg', 50], ['tokg', 250], ['rateperkg', 1.6]])];

  test('a row cell and a screen figure never share a key', () => {
    expect(valueKey('next.rate')).toBe('next:rate');
    expect(valueKey('nextRate')).toBe('nextrate');
  });

  test('a screen that shows "Next rate per kg" does not answer for next.ratePerKg', () => {
    const rule = only(BOUNDARY);
    const outcome = checkRule(rule, new Map([['ratePerKg', 2.4], ['Next rate per kg', 2.4]]), new Map(),
      cellsForRow(rows, 1));
    expect(outcome.outcome).toBe('cannotTell');
  });

  test('the last row is not asked a question about the next one, nor the first about the previous', () => {
    expect(rowIsAskable(only(BOUNDARY), 2, 1)).toBe(false);
    expect(rowIsAskable(only(BOUNDARY), 2, 0)).toBe(true);
    expect(rowIsAskable(only(CONTIGUOUS), 2, 0)).toBe(false);
    expect(rowIsAskable(only(CONTIGUOUS), 2, 1)).toBe(true);
  });

  test('the address is filled from the row and from the route it was read on', () => {
    const target = openAddressFor(only(BOUNDARY), new Map([['tokg', '50']]), 'http://x.test/carriers/c-7/rates');
    expect(target).toEqual({ address: '/carriers/c-7/quote?weight=50' });
  });

  test('an empty cell is a problem stated, not an empty parameter sent', () => {
    const target = openAddressFor(only(BOUNDARY), new Map([['tokg', '']]), 'http://x.test/carriers/c-7/rates');
    expect(target).toEqual({ problem: expect.stringMatching(/no 'row\.To \(kg\)'/) });
  });
});

describe('a table rule against a real rate card and quote', () => {
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;
  let server: Server;
  let base: string;
  /** 'upper' is what the card states; 'lower' is the boundary defect. */
  let boundary: 'upper' | 'lower' = 'upper';
  let quoteStatus = 200;
  let tables = 1;
  /** A weight the quote screen answers 500 for, to leave one row unevaluated. */
  let failWeight: number | null = null;
  let bandCount = 4;
  const logger = new Logger('error', {}, () => {});
  const bands = [{ from: 0, to: 50, rate: 2.4 }, { from: 50, to: 250, rate: 1.6 },
                 { from: 250, to: 1000, rate: 1.05 }, { from: 1000, to: null as number | null, rate: 0.7 }];
  const bandFor = (w: number) => boundary === 'upper'
    ? bands.find(b => w >= b.from && (b.to === null || w < b.to))!
    : bands.find(b => w > b.from && (b.to === null || w <= b.to)) ?? bands[0]!;
  const card = () => `<table data-testid="rate-bands"><thead><tr><th>From (kg)</th><th>To (kg)</th><th>Rate per kg</th></tr></thead>
    <tbody>${bands.slice(0, bandCount).map(b => `<tr><td>${b.from}</td><td>${b.to ?? 'and above'}</td><td>£${b.rate.toFixed(2)}</td></tr>`).join('')}</tbody></table>`;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://x');
      let body = '';
      let status = 200;
      if (url.pathname === '/carriers/c-1/rates') body = Array.from({ length: tables }, card).join('');
      else if (url.pathname === '/carriers/c-1/quote') {
        status = Number(url.searchParams.get('weight')) === failWeight ? 500 : quoteStatus;
        const band = bandFor(Number(url.searchParams.get('weight')));
        body = `<dl><dt>Rate per kg</dt><dd>£${band.rate.toFixed(2)}</dd></dl>`;
      } else status = 404;
      response.writeHead(status, { 'content-type': 'text/html' });
      response.end(`<!doctype html><html><body>${body}</body></html>`);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    pool = new BrowserPool(true, logger);
  }, 60_000);

  beforeEach(async () => {
    boundary = 'upper'; quoteStatus = 200; tables = 1; failWeight = null; bandCount = 4;
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
    await page.goto(`${base}/carriers/c-1/rates`);
  });

  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const outcomeOf = async (rule: string): Promise<'passed' | Error> => {
    try { await assertBusinessRule(page, rule); return 'passed'; } catch (error) { return error as Error; }
  };

  test('a quote that keeps the stated boundary passes (the paired control)', async () => {
    expect(await outcomeOf(BOUNDARY)).toBe('passed');
  });

  test('a quote that rates the boundary in the lower band fails, naming the row and the arithmetic', async () => {
    boundary = 'lower';
    const error = await outcomeOf(BOUNDARY);
    expect(error).toBeInstanceOf(OracleError);
    expect((error as Error).message).toMatch(/does not hold on 3 of 3 row\(s\)/);
    expect((error as Error).message).toMatch(/row 1 \(0\).*2\.4 == 1\.6/);
  });

  test('the browser is put back on the rate card afterwards', async () => {
    boundary = 'lower';
    await outcomeOf(BOUNDARY);
    expect(new URL(page.url()).pathname).toBe('/carriers/c-1/rates');
  });

  test('a quote screen that answers an error is not a verdict on the rule', async () => {
    quoteStatus = 500;
    const error = await outcomeOf(BOUNDARY);
    expect(error).toBeInstanceOf(InconclusiveError);
    expect((error as Error).message).toMatch(/answered 500/);
  });

  test('two tables answering to the name is refused rather than one picked', async () => {
    tables = 2;
    await page.goto(`${base}/carriers/c-1/rates`);
    const error = await outcomeOf(BOUNDARY);
    expect(error).toBeInstanceOf(InconclusiveError);
    expect((error as Error).message).toMatch(/2 tables answering/);
  });

  test('a table the screen does not have is named with the tables it does have', async () => {
    const error = await outcomeOf(BOUNDARY.replace('row of rate-bands', 'row of fee-bands'));
    expect(error).toBeInstanceOf(InconclusiveError);
    expect((error as Error).message).toMatch(/no table called 'fee-bands'.*'rate-bands'/);
  });

  test('a rule across rows of one table, with no open line, holds on a contiguous card', async () => {
    expect(await outcomeOf(CONTIGUOUS)).toBe('passed');
  });

  test('the same rule fails on a card with a gap between bands', async () => {
    bands[2]!.from = 260;
    try {
      await page.goto(`${base}/carriers/c-1/rates`);
      const error = await outcomeOf(CONTIGUOUS);
      expect(error).toBeInstanceOf(OracleError);
      expect((error as Error).message).toMatch(/1 of 3 row\(s\).*row 3 \(260\)/);
    } finally { bands[2]!.from = 250; }
  });

  test('rows that held do not carry a row that could not be asked: the rule is not observed to hold', async () => {
    failWeight = 250;
    const error = await outcomeOf(BOUNDARY);
    expect(error).toBeInstanceOf(InconclusiveError);
    expect((error as Error).message).toMatch(/could not be asked of 1 of 3 row\(s\).*row 2 \(50\).*answered 500/);
  });

  test('a table with no row the rule can be asked of is not a pass', async () => {
    bandCount = 1;
    await page.goto(`${base}/carriers/c-1/rates`);
    const error = await outcomeOf(BOUNDARY);
    expect(error).toBeInstanceOf(InconclusiveError);
    expect((error as Error).message).toMatch(/applies to no row/);
  });

  test('a cell the row does not have is named as a cell, not as a screen figure', async () => {
    const error = await outcomeOf(CONTIGUOUS.replace('previous.toKg', 'previous.ceilingKg'));
    expect(error).toBeInstanceOf(InconclusiveError);
    expect((error as Error).message).toMatch(/'previous\.ceilingKg' is not a figure in this row/);
  });
});
