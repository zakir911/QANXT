import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { assertBusinessRule } from '../src/execution/business-rules-page.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { parseRules, type SubmissionRule } from '../src/execution/business-rules.js';

/**
 * A rule about a sequence: a limit on a day's total.
 *
 * The demo bank checks its £2,000 daily limit against each payment rather than against the
 * day's total, so three payments of £700 all go through (NB_D09). One submission cannot ask
 * that; three in order can, provided the first two are accepted — which is also the control,
 * since it shows the account can pay and that £700 on its own is fine.
 */

describe('reading a first line', () => {
  test('each first line is one submission of its own, in order', () => {
    const { rules, problems } = parseRules(`
rule DAILY_LIMIT_IS_A_TOTAL
  on      /payments/transfer
  first   payee = p-1, amount = 700.00
  first   payee = p-1, amount = 600.00
  submit  payee = p-1, amount = 800.00
  expect  refused
`);
    expect(problems).toEqual([]);
    const rule = rules[0] as SubmissionRule;
    expect(rule.first).toEqual([[['payee', 'p-1'], ['amount', '700.00']], [['payee', 'p-1'], ['amount', '600.00']]]);
    expect(rule.submit).toEqual([['payee', 'p-1'], ['amount', '800.00']]);
  });

  test('a first line with nothing after it to submit is refused, saying why', () => {
    const { rules, problems } = parseRules(`
rule ORPHAN
  on      /payments/transfer
  first   amount = 700
  expect  totalpaid == 700
`);
    expect(rules).toEqual([]);
    expect(problems[0]!.problem).toContain('says what to submit first');
  });

  test('a malformed first line names itself', () => {
    const { problems } = parseRules(`
rule BAD
  on      /payments/transfer
  first   amount 700
  submit  amount = 1
  expect  refused
`);
    expect(problems[0]!.problem).toContain("a 'first' line reads");
  });
});

describe('a daily limit, checked against the day or against one payment', () => {
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;
  let server: Server;
  let base: string;
  /** The planted defect: the limit compared with this payment alone. */
  let perPaymentOnly = false;
  /** An account with no permission to pay: every submission is refused. */
  let mayNotPay = false;
  let movedToday = 0;
  const amounts: number[] = [];
  const logger = new Logger('error', {}, () => {});
  const FORM = `<form method="post" action="/payments/transfer">
      <input name="payee" value="p-1"><input name="amount" value="5">
      <button type="submit">Pay</button></form>`;

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.method === 'POST') {
        let body = '';
        request.on('data', chunk => { body += chunk; });
        request.on('end', () => {
          const amount = Number(new URLSearchParams(body).get('amount'));
          amounts.push(amount);
          const over = perPaymentOnly ? amount > 2000 : movedToday + amount > 2000;
          if (mayNotPay || amount > 1000 || over) {
            response.writeHead(422, { 'content-type': 'text/html' });
            response.end('<h1>Over your limit</h1>');
            return;
          }
          movedToday += amount;
          response.writeHead(302, { location: '/payments/done' });
          response.end();
        });
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><body>${new URL(request.url ?? '/', 'http://x').pathname === '/payments/done'
        ? '<h1>Payment sent</h1>' : FORM}</body>`);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    pool = new BrowserPool(true, logger);
  }, 60_000);

  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
    perPaymentOnly = false;
    mayNotPay = false;
    movedToday = 0;
    amounts.length = 0;
    await page.goto(`${base}/payments/transfer`);
  });

  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const rule = (last: string, expect: string) => `
rule DAILY_LIMIT_IS_A_TOTAL
  on      /payments/transfer
  means   No more than £2,000 leaves an account in a day, however it is split.
  first   payee = p-1, amount = 700.00
  first   payee = p-1, amount = 700.00
  submit  payee = p-1, amount = ${last}
  expect  ${expect}
`;

  const outcomeOf = async (text: string): Promise<Error | undefined> => {
    try { await assertBusinessRule(page, text); return undefined; }
    catch (error) { return error as Error; }
  };

  test('a limit kept on the day\'s total refuses the third payment, and the rule passes', async () => {
    expect(await outcomeOf(rule('700.00', 'refused'))).toBeUndefined();
    expect(amounts).toEqual([700, 700, 700]);
  });

  test('a limit kept on each payment alone lets the third through, and the rule fails saying so', async () => {
    perPaymentOnly = true;
    const error = await outcomeOf(rule('700.00', 'refused'));
    expect(error).toBeInstanceOf(OracleError);
    expect(error!.message).toContain('after first submitting payee=p-1, amount=700.00, then payee=p-1, amount=700.00 (each accepted)');
    expect(error!.message).toContain('was accepted where the rule says it must be refused');
  });

  test('the paired acceptance: a third payment inside the day\'s total is accepted', async () => {
    expect(await outcomeOf(rule('500.00', 'accepted'))).toBeUndefined();
    expect(movedToday).toBe(1900);
  });

  test('an account that may not pay at all is not a limit being enforced', async () => {
    // Every submission refused: the refusal rule would pass for a reason that has nothing to
    // do with the day's total. The first payment being refused is what says so.
    mayNotPay = true;
    const error = await outcomeOf(rule('700.00', 'refused'));
    expect(error).toBeInstanceOf(InconclusiveError);
    expect(error!.message).toContain('submission 1 of 3');
    expect(error!.message).toContain('was refused rather than accepted');
    expect(amounts).toEqual([700]);
  });
});
