import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertBusinessRule } from '../src/execution/business-rules-page.js';
import { callRuleFunction, dayNumber, isoDate, parseRules, readDate } from '../src/execution/business-rules.js';

/**
 * FUN-051: date arithmetic over a month end, a leap day and a year end, against a stated rule.
 *
 *   /loan?mode=good   next payment = start + 1 month, kept inside a shorter month; term end = start + 1 day
 *   /loan?mode=naive  next payment by JavaScript's setMonth, so 31 January + 1 month = 3 March
 */
const LOAN = `<!doctype html><main><h1>Loan</h1>
  <label for="start">Start date</label><input id="start" name="start" type="date" value="2027-06-15">
  <dl><dt>Next payment</dt><dd id="next"></dd><dt>Cooling-off ends</dt><dd id="cool"></dd></dl>
  <script>
    const naive = location.search.includes('naive');
    const show = d => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    const recalc = () => {
      const [y, m, d] = document.getElementById('start').value.split('-').map(Number);
      if (!y) return;
      let next;
      if (naive) { next = new Date(Date.UTC(y, m - 1, d)); next.setUTCMonth(next.getUTCMonth() + 1); }
      else { const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); next = new Date(Date.UTC(y, m, Math.min(d, last))); }
      document.getElementById('next').textContent = show(next);
      document.getElementById('cool').textContent = show(new Date(Date.UTC(y, m - 1, d + 1)));
    };
    document.getElementById('start').addEventListener('change', recalc);
    recalc();
  </script></main>`;

const RULE = (extra: string) => `rule NEXT_PAYMENT_ONE_MONTH_ON
  on      /loan
  means   The first payment falls one calendar month after the start, on the last day of a shorter month.
  expect  nextpayment == addmonths(startdate, 1)
${extra}`;
const MONTH_ENDS = '  try     start = 2027-01-31, 2028-01-31, 2027-06-15';

describe('date rules', () => {
  test('a date is read only where it can be read one way', () => {
    expect(readDate('2027-01-31')).toBe(dayNumber(2027, 1, 31));
    expect(readDate('31 Jan 2027')).toBe(dayNumber(2027, 1, 31));
    expect(readDate('31st January 2027')).toBe(dayNumber(2027, 1, 31));
    expect(readDate('January 31, 2027')).toBe(dayNumber(2027, 1, 31));
    expect(readDate('Sun, 31 Jan 2027')).toBe(dayNumber(2027, 1, 31));
    for (const not of ['01/02/2027', '2027-02-29', '31 Foo 2027', '31 Janitor 2027', '£31.00', 'soon', '', undefined]) expect(readDate(not), String(not)).toBeNull();
    expect(readDate('2028-02-29')).toBe(dayNumber(2028, 2, 29));
  });

  test('a month or a year added to a day the month lacks lands on its last day', () => {
    const d = (s: string) => readDate(s)!;
    expect(isoDate(callRuleFunction('addmonths', [d('2027-01-31'), 1]))).toBe('2027-02-28');
    expect(isoDate(callRuleFunction('addmonths', [d('2028-01-31'), 1]))).toBe('2028-02-29');
    expect(isoDate(callRuleFunction('addmonths', [d('2027-12-31'), 2]))).toBe('2028-02-29');
    expect(isoDate(callRuleFunction('addmonths', [d('2027-03-31'), -1]))).toBe('2027-02-28');
    expect(isoDate(callRuleFunction('addyears', [d('2028-02-29'), 1]))).toBe('2029-02-28');
    expect(isoDate(callRuleFunction('addyears', [d('2028-02-29'), 4]))).toBe('2032-02-29');
    expect(isoDate(callRuleFunction('endofmonth', [d('2028-02-10')]))).toBe('2028-02-29');
    expect(isoDate(callRuleFunction('endofmonth', [d('2027-12-31')]))).toBe('2027-12-31');
    expect(isoDate(d('2027-12-31') + 1)).toBe('2028-01-01');
    expect(callRuleFunction('addmonths', [d('2027-01-31'), 1.5])).toBeNaN();
    expect(callRuleFunction('endofmonth', [0.5])).toBeNaN();
  });

  test('a try line is read, and only beside a rule about the figures on a screen', () => {
    const { rules, problems } = parseRules(RULE(MONTH_ENDS));
    expect(problems).toEqual([]);
    expect(rules[0]).toMatchObject({ kind: 'calculation', tries: { field: 'start', values: ['2027-01-31', '2028-01-31', '2027-06-15'] } });
    expect(parseRules(RULE('  try     start')).problems[0]!.problem).toMatch(/a 'try' line reads '<field> = <value>, <value>, \.\.\.'/);
    expect(parseRules(`rule X\n  on /loan\n  submit start = 2027-01-31\n  try start = 2027-01-31\n  expect refused`).problems[0]!.problem)
      .toMatch(/tries values in a field, which a rule about the figures on a screen can do; a submission or table rule cannot/);
  });

  describe('against a screen that calculates a date', () => {
    let server: Server;
    let base: string;
    let pool: BrowserPool;
    let context: BrowserContext;
    let pg: Page;
    const ask = async (mode: string, text: string) => { await pg.goto(`${base}/loan?mode=${mode}`); return assertBusinessRule(pg, text); };

    beforeAll(async () => {
      server = createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'text/html' });
        // A second form on the screen with its own start date: which one the rule means cannot be told.
        res.end((req.url ?? '').includes('twice') ? LOAN.replace('</main>', '<form><input name="start" type="date"></form></main>') : LOAN);
      });
      await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      pool = new BrowserPool(true, new Logger('error', {}, () => {}));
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

    test('a screen that keeps a month end inside the shorter month holds on every value tried', async () => {
      await expect(ask('good', RULE(MONTH_ENDS))).resolves.toBeUndefined();
    }, 60_000);

    test('a screen that rolls 31 January into March breaks on exactly the month ends, named in dates', async () => {
      const run = ask('naive', RULE(MONTH_ENDS));
      await expect(run).rejects.toThrow(OracleError);
      const message = await ask('naive', RULE(MONTH_ENDS)).catch((e: Error) => e.message);
      expect(message).toMatch(/^NEXT_PAYMENT_ONE_MONTH_ON broke on 2 of 3 values tried\. with start = 2027-01-31: /);
      expect(message).toMatch(/the screen gives 2027-03-03 where the rule gives 2027-02-28 \(nextpayment shown as '3 Mar 2027', startdate shown as '2027-01-31'\)/);
      expect(message).toMatch(/with start = 2028-01-31: .*the screen gives 2028-03-02 where the rule gives 2028-02-29/);
      expect(message).not.toMatch(/2027-06-15/);
    }, 60_000);

    test('without a try line the rule is checked on the date the screen opened with, which is no month end', async () => {
      await expect(ask('naive', RULE(''))).resolves.toBeUndefined();
    }, 60_000);

    test('the turn of a year: the day after 31 December is 1 January of the next year', async () => {
      const yearEnd = `rule COOLING_OFF_ONE_DAY\n  on /loan\n  expect coolingoffends == startdate + 1\n  try start = 2027-12-31, 2028-02-28`;
      await expect(ask('good', yearEnd)).resolves.toBeUndefined();
      await expect(ask('good', yearEnd.replace('startdate + 1', 'startdate + 2'))).rejects.toThrow(/broke on 2 of 2 values tried/);
    }, 60_000);

    test('a field the screen does not have is not evaluated, and the screen\'s fields are named', async () => {
      const run = ask('good', RULE('  try     begin = 2027-01-31'));
      await expect(run).rejects.toThrow(InconclusiveError);
      await expect(ask('good', RULE('  try     begin = 2027-01-31'))).rejects.toThrow(/tries values in 'begin', and this screen has no field by that name \(it has 'start'\)/);
    }, 60_000);

    test('two fields by the name the rule tries is not evaluated, never one of them chosen', async () => {
      await expect(ask('good&twice', RULE(MONTH_ENDS))).rejects.toThrow(/tries values in 'start', and this screen has 2 fields by that name/);
    }, 60_000);

    test('a value the field cannot take is not evaluated rather than judged', async () => {
      await expect(ask('good', RULE('  try     start = not-a-date'))).rejects.toThrow(InconclusiveError);
    }, 60_000);
  });
});
