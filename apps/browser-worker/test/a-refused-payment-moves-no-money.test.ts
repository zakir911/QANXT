import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { assertBusinessRule } from '../src/execution/business-rules-page.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { parseRules } from '../src/execution/business-rules.js';

/**
 * NB_D15's shape: an endpoint that debits the account and then refuses the payment answers
 * exactly as one that refuses first. Only the account screen, read before and after, tells them
 * apart — which is what an `unchanged` line on a submission rule asks for.
 */

describe('reading an unchanged line', () => {
  test('it belongs to a submission rule and names a figure and a screen', () => {
    const { rules, problems } = parseRules(`
rule A_REFUSED_PAYMENT_MOVES_NO_MONEY
  on        /payments/transfer
  means     A refused payment leaves the account as it was.
  submit    payee = nobody, amount = 10
  expect    refused
  unchanged cleared balance on /accounts/acc-1
`);
    expect(problems).toEqual([]);
    expect(rules).toHaveLength(1);
    const rule = rules[0]!;
    expect(rule.kind).toBe('submission');
    expect(rule.kind === 'submission' && rule.unchanged)
      .toEqual([{ field: 'cleared balance', screen: '/accounts/acc-1' }]);
  });

  test('on a calculation rule it is refused, because nothing is sent to compare across', () => {
    const { rules, problems } = parseRules(`
rule TOTAL
  on        /invoice
  expect    total == net + tax
  unchanged total on /invoice
`);
    expect(rules).toEqual([]);
    expect(problems.map(p => p.problem).join(' ')).toContain('only means something beside a submission');
  });

  test('a line with no screen is a problem with its own line number', () => {
    const { problems } = parseRules(`
rule R
  on        /pay
  submit    amount = 1
  expect    refused
  unchanged balance
`);
    expect(problems).toHaveLength(1);
    expect(problems[0]!.line).toBe(6);
    expect(problems[0]!.problem).toContain("'<what a screen shows> on <address>'");
  });
});

describe('a refused submission, and the account it should have left alone', () => {
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;
  let server: Server;
  let base: string;
  let balance = 1000;
  /** Whether the stub debits before it refuses: the defect, or the correct order. */
  let debitsFirst = false;
  /** Whether the stub accepts the payment, so the acceptance path can be exercised. */
  let accepts = false;
  /** Something else moving the balance once, during the first submission only. */
  let driftsOnce = false;
  /** Something else moving the balance during both submissions, by different amounts. */
  let driftsUnevenly = false;
  let accountMarkup = (b: number) => `<dl><dt>Cleared balance</dt><dd>£${b.toFixed(2)}</dd></dl>`;
  let posts = 0;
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
          posts += 1;
          const fields = new URLSearchParams(body);
          const amount = Number(fields.get('amount'));
          if (accepts) {
            balance -= amount;
            response.writeHead(302, { location: '/payments/done' });
            response.end();
            return;
          }
          if (debitsFirst) balance -= amount;
          if (driftsOnce && posts === 1) balance += 3.5;
          if (driftsUnevenly) balance += posts === 1 ? 3.5 : 1.25;
          response.writeHead(422, { 'content-type': 'text/html' });
          response.end('<h1>We could not find that payee</h1>');
        });
        return;
      }
      const path = new URL(request.url ?? '/', 'http://x').pathname;
      if (path === '/accounts/gone') { response.writeHead(404); response.end(); return; }
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if (path === '/accounts/acc-1') response.end(`<!doctype html><body>${accountMarkup(balance)}</body>`);
      else response.end(`<!doctype html><body>${FORM}</body>`);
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
    balance = 1000;
    debitsFirst = false;
    accepts = false;
    driftsOnce = false;
    driftsUnevenly = false;
    posts = 0;
    accountMarkup = (b: number) => `<dl><dt>Cleared balance</dt><dd>£${b.toFixed(2)}</dd></dl>`;
    await page.goto(`${base}/payments/transfer`);
  });

  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const rule = (screen = '/accounts/acc-1', expect = 'refused', field = 'cleared balance') => `
rule A_REFUSED_PAYMENT_MOVES_NO_MONEY
  on        /payments/transfer
  means     A refused payment leaves the account as it was.
  submit    payee = nobody, amount = 10
  expect    ${expect}
  unchanged ${field} on ${screen}
`;

  const outcomeOf = async (text: string): Promise<Error | undefined> => {
    try { await assertBusinessRule(page, text); return undefined; }
    catch (error) { return error as Error; }
  };

  test('a refusal that left the balance alone passes', async () => {
    expect(await outcomeOf(rule())).toBeUndefined();
    expect(posts).toBe(1);
    expect(balance).toBe(1000);
  });

  test('a refusal that debited the account first fails, with both readings', async () => {
    debitsFirst = true;
    const error = await outcomeOf(rule());
    expect(error).toBeInstanceOf(OracleError);
    expect(error!.message).toContain('was refused, as the rule says, and it still changed');
    expect(error!.message).toContain("'cleared balance' on /accounts/acc-1 read £1000.00 before");
    expect(error!.message).toContain('and £990.00 after it');
    expect(error!.message).toContain('moved it by the same amount');
    expect(posts).toBe(2);
  });

  test('a change that does not reproduce is not put down to the submission', async () => {
    // Another test paying from the same account, or interest posting, between the readings.
    driftsOnce = true;
    const error = await outcomeOf(rule());
    expect(error).toBeInstanceOf(InconclusiveError);
    expect(error!.message).toContain('did not change it the same way');
  });

  test('two changes of different sizes are not one cause either', async () => {
    driftsUnevenly = true;
    const error = await outcomeOf(rule());
    expect(error).toBeInstanceOf(InconclusiveError);
    expect(error!.message).toContain('did not change it the same way');
    expect(posts).toBe(2);
  });

  test('a refusal that leaves the figure alone sends one submission, not two', async () => {
    expect(await outcomeOf(rule())).toBeUndefined();
    expect(posts).toBe(1);
  });

  test('a figure the screen does not show stops the rule before anything is sent', async () => {
    accountMarkup = () => '<p>Nothing here</p>';
    const error = await outcomeOf(rule());
    expect(error).toBeInstanceOf(InconclusiveError);
    expect(error!.message).toContain('that screen does not show it');
    expect(posts).toBe(0);
  });

  test('a screen that answers an error is inconclusive, naming the status', async () => {
    const error = await outcomeOf(rule('/accounts/gone'));
    expect(error).toBeInstanceOf(InconclusiveError);
    expect(error!.message).toContain('answered 404');
    expect(posts).toBe(0);
  });

  test('the submission is sent from the page it was on, not from the account screen', async () => {
    expect(await outcomeOf(rule())).toBeUndefined();
    expect(new URL(page.url()).pathname).not.toBe('/accounts/acc-1');
    expect(context.pages()).toHaveLength(1);
  });

  test('a verdict the rule did not expect is reported as that, unchanged figure or not', async () => {
    accepts = true;
    const error = await outcomeOf(rule());
    expect(error).toBeInstanceOf(OracleError);
    expect(error!.message).toContain('accepted where the rule says it must be refused');
  });

  test('an accepted payment the owner says moves nothing is held to that too', async () => {
    accepts = true;
    const error = await outcomeOf(rule('/accounts/acc-1', 'accepted'));
    expect(error).toBeInstanceOf(OracleError);
    expect(error!.message).toContain('was accepted, as the rule says, and it still changed');
  });
});

describe('an owner\'s sentence wrapped onto a second line', () => {
  test('an indented line after means continues it', () => {
    const { rules, problems } = parseRules(`
rule R
  on      /pay
  means   A refused payment leaves the account it
          would have been paid from exactly as it was.
  submit  amount = 1
  expect  refused
`);
    expect(problems).toEqual([]);
    expect(rules[0]!.means)
      .toBe('A refused payment leaves the account it would have been paid from exactly as it was.');
  });

  test('the same line after any other key is still named as a mistake', () => {
    const { problems } = parseRules(`
rule R
  on      /pay
  submit  amount = 1
          and something else
  expect  refused
`);
    expect(problems).toHaveLength(1);
    expect(problems[0]!.line).toBe(5);
  });
});
