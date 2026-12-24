import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertBusinessRule } from '../src/execution/business-rules-page.js';
import { parseRules } from '../src/execution/business-rules.js';

/**
 * INT-006: a retry after a lost answer must not take the payment twice.
 *
 *   naive    every request is a new payment                       fail: the retry pays again
 *   keyed    the form's hidden key is remembered; a repeat is a no-op    pass
 *   inert    accepts and changes nothing                          not evaluated
 *   refuses  every payment is refused                             fail: the rule says accepted
 *   drift    a repeat is recognised, but a fee posts meanwhile    not evaluated: not the submission's change
 */
const RULE = (mode: string, extra = '') => `rule PAYMENT_RETRY_TAKES_ONCE
  on      /m/${mode}/pay
  means   A payment retried after a lost answer is taken once.
  submit  amount = 25.00
  expect  accepted
  once    balance on /m/${mode}/account
${extra}`;

describe('a retry after a lost answer', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  const balances = new Map<string, number>();
  const seenKeys = new Set<string>();
  let rendered = 0;
  const posts: string[] = [];
  const ask = async (mode: string, text = RULE(mode)) => {
    balances.set(mode, 100);
    posts.length = 0;
    await pg.goto(`${base}/m/${mode}/pay`);
    return assertBusinessRule(pg, text);
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const [, , mode, what] = (req.url ?? '/').split('?')[0]!.split('/');
      const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><main>${body}</main>`); };
      if (what === 'account') return html(200, `<dl><dt>Balance</dt><dd>£${(balances.get(mode!) ?? 100).toFixed(2)}</dd></dl>`);
      if (what !== 'pay') return html(404, 'no');
      if (req.method === 'GET') {
        return html(200, `<form method="post"><input type="hidden" name="key" value="k${++rendered}">`
          + '<label>Amount <input name="amount" value="10.00"></label><button>Pay</button></form>');
      }
      let raw = '';
      req.on('data', c => { raw += c; });
      req.on('end', () => {
        const form = new URLSearchParams(raw);
        posts.push(raw);
        if (mode === 'refuses') return html(422, '<p role="alert">Payments are suspended.</p>');
        const key = form.get('key') ?? '';
        const repeat = seenKeys.has(key);
        seenKeys.add(key);
        if (mode === 'drift' && repeat) balances.set(mode, (balances.get(mode) ?? 100) - 1.5);
        else if (mode !== 'inert' && !(mode === 'keyed' && repeat)) balances.set(mode!, (balances.get(mode!) ?? 100) - Number(form.get('amount')));
        return html(200, '<p>Payment received</p>');
      });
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

  test('a server that takes every request as a new payment pays twice, and the figures are quoted', async () => {
    const message = await ask('naive').then(() => 'passed', (e: Error) => `${e.constructor.name}: ${e.message}`);
    expect(message).toMatch(/^OracleError: A payment retried after a lost answer is taken once\. — submitting amount=25\.00 was accepted \('balance' on \/m\/naive\/account £100\.00 → £75\.00\), and the same request sent again, as a client that never heard the answer would send it, was accepted and made the same change a second time \('balance' on \/m\/naive\/account £75\.00 → £50\.00\)/);
    // The retry is the same request: the same hidden key, the same amount.
    expect(posts).toHaveLength(2);
    expect(posts[1]).toBe(posts[0]);
    expect(posts[0]).toMatch(/key=k\d+/);
  }, 60_000);

  test('a server that remembers the form\'s key takes the payment once and passes', async () => {
    await expect(ask('keyed')).resolves.toBeUndefined();
    expect(balances.get('keyed')).toBe(75);
    expect(posts).toHaveLength(2);
  }, 60_000);

  test('a submission that changes nothing cannot show a retry repeating it', async () => {
    await expect(ask('inert')).rejects.toThrow(InconclusiveError);
    await expect(ask('inert')).rejects.toThrow(/was accepted and changed none of 'balance' on \/m\/inert\/account, so whether a retry repeats it cannot be seen/);
  }, 60_000);

  test('a different change after the retry cannot be put down to it, and is not called a repeat', async () => {
    await expect(ask('drift')).rejects.toThrow(InconclusiveError);
    await expect(ask('drift')).rejects.toThrow(/after the retry 'balance' on \/m\/drift\/account £75\.00 → £73\.50, which is not the change the submission made/);
  }, 60_000);

  test('a refused payment fails on the rule and is never retried', async () => {
    await expect(ask('refuses')).rejects.toThrow(/submitting amount=25\.00 was refused where the rule says it must be accepted/);
    expect(posts).toHaveLength(1);
  }, 60_000);

  test('a figure the screen does not show stops the rule before anything is sent', async () => {
    await expect(ask('naive', RULE('naive').replace('once    balance', 'once    available'))).rejects.toThrow(
      /says 'available' on \/m\/naive\/account changes once, retry included, and that screen does not show it/);
    expect(posts).toHaveLength(0);
  }, 60_000);

  test('a once line is read only beside an accepted submission sent one at a time', () => {
    const { rules, problems } = parseRules(RULE('naive'));
    expect(problems).toEqual([]);
    expect(rules[0]).toMatchObject({ kind: 'submission', once: [{ field: 'balance', screen: '/m/naive/account' }] });
    expect(parseRules(RULE('naive').replace('expect  accepted', 'expect  refused')).problems[0]!.problem)
      .toMatch(/a retry must not repeat the submission, which only means something for a submission that is accepted and sent one at a time/);
    expect(parseRules(RULE('naive').replace('expect  accepted', 'expect  accepted at most 1') + '  together 2').problems[0]!.problem)
      .toMatch(/a retry must not repeat the submission/);
    expect(parseRules('rule X\n  on /a\n  expect a == b\n  once balance on /acc').problems[0]!.problem)
      .toMatch(/a retry must not repeat a change, which only means something beside a submission/);
    expect(parseRules(RULE('naive', '  once balance').replace(/  once    balance on \S+\n/, '')).problems[0]!.problem)
      .toMatch(/a 'once' line reads '<what a screen shows> on <address>'/);
  });
});
