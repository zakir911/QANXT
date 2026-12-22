import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { assertBusinessRule } from '../src/execution/business-rules-page.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { parseRules, type SubmissionRule } from '../src/execution/business-rules.js';

/**
 * Two payments at the same instant (the demo bank's NB_D14).
 *
 * A handler that reads the balance, decides, and then writes lets two simultaneous payments
 * both read the same balance, so an account holding £1,000 pays out £600 twice. One payment at
 * a time never shows it. The owner states how many of the simultaneous copies may be taken.
 */

describe('reading a together line', () => {
  const read = (body: string) => parseRules(`rule RACE\n  on /payments/transfer\n  submit amount = 600\n${body}`);

  test('together and accepted at most make one rule', () => {
    const { rules, problems } = read('  together 2\n  expect accepted at most 1');
    expect(problems).toEqual([]);
    const rule = rules[0] as SubmissionRule;
    expect(rule.together).toBe(2);
    expect(rule.acceptedAtMost).toBe(1);
    expect(rule.mustBe).toBe('accepted');
  });

  test.each([
    ['  together 2\n  expect refused', 'does not say how many may be accepted'],
    ['  expect accepted at most 1', "expected a 'together <number>' line"],
    ['  together 2\n  expect accepted at most 2', 'so no outcome could break it'],
    ['  together 1\n  expect accepted at most 0', 'from 2 to 10'],
    ['  together 50\n  expect accepted at most 1', 'from 2 to 10'],
    ['  together 2\n  first amount = 1\n  expect accepted at most 1', "a 'first' or 'unchanged' line"]
  ])('%j is refused: %s', (body, problem) => {
    const { rules, problems } = read(body);
    expect(rules).toEqual([]);
    expect(problems.map(p => p.problem).join(' ')).toContain(problem);
  });
});

describe('two payments at once, against a racing balance check and a serialised one', () => {
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;
  let server: Server;
  let base: string;
  let racing = true;
  let mayNotPay = false;
  let balance = 1000;
  let queue: Promise<void> = Promise.resolve();
  const logger = new Logger('error', {}, () => {});
  const FORM = `<form method="post" action="/payments/transfer"><input name="amount" value="5"><button>Pay</button></form>`;
  const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(200, { 'content-type': 'text/html' });
        return response.end(`<!doctype html><body>${FORM}</body>`);
      }
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => {
        const amount = Number(new URLSearchParams(body).get('amount'));
        const decide = async () => {
          const read = balance;          // read
          await pause(60);               // the time between reading and writing
          if (mayNotPay || amount > read) {
            response.writeHead(422, { 'content-type': 'text/html' });
            return response.end('<h1>Insufficient funds</h1>');
          }
          balance = read - amount;       // write
          response.writeHead(302, { location: '/payments/done' });
          response.end();
        };
        // The corrected twin decides one payment at a time, as a row lock would.
        if (racing) void decide();
        else queue = queue.then(decide);
      });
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
    racing = true; mayNotPay = false; balance = 1000;
    await page.goto(`${base}/payments/transfer`);
  });

  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const RULE = `
rule NO_OVERDRAFT_BY_RACE
  on       /payments/transfer
  means    Two payments the account cannot afford together are never both taken.
  submit   amount = 600
  together 2
  expect   accepted at most 1
`;
  const outcome = async () => { try { await assertBusinessRule(page, RULE); return undefined; } catch (e) { return e as Error; } };

  test('a balance check that races lets both through, and the rule fails naming both answers', async () => {
    const failure = await outcome();
    expect(failure).toBeInstanceOf(OracleError);
    expect(failure!.message).toContain('2 were accepted, where the rule allows at most 1');
    expect(balance).toBe(400);
  });

  test('the twin that decides one at a time takes one and refuses the other, and the rule passes', async () => {
    racing = false;
    expect(await outcome()).toBeUndefined();
    expect(balance).toBe(400);
  });

  test('an account that may not pay at all says nothing about the race', async () => {
    mayNotPay = true;
    expect(await outcome()).toBeInstanceOf(InconclusiveError);
  });
});
