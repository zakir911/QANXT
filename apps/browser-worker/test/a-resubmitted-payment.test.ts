import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { BrowserContext, Page } from 'playwright';
import type { BrowserAction } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { runAction, type ActionContext } from '../src/execution/action-runner.js';
import { EvidenceCollector } from '../src/execution/evidence-collector.js';
import { InconclusiveError, referencesIn } from '../src/execution/form-oracles.js';
import { SecretMasker } from '../src/security/masker.js';
import { Logger } from '../src/util/logger.js';

/**
 * What the server does with a payment it has already received.
 *
 * The duplicate-submission test presses submit twice. On the demo bank the first press posts
 * the confirmation and the page moves on, so one request reaches the server and the test said
 * "ask the endpoint directly to find out what the handler does" — on the endpoint that moves
 * money, where a resubmitted confirmation is a second payment (NB_D13). Now it asks: the same
 * request again, with the browser's session, judged by what the server answers.
 *
 * Three handlers, because the three answers mean different things: a new payment reference
 * (a second record, the defect), a refusal (the property, observed), and the same answer
 * (a sign-in accepted twice is the application working, and nothing says otherwise).
 */
describe('a submission the page would not send twice', () => {
  let server: Server;
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;
  let collector: EvidenceCollector;
  let workDir: string;
  let base: string;
  let payments = 0;
  let elsewhere = 0;
  const seen = new Set<string>();
  const logger = new Logger('error', {}, () => {});

  const confirm = (action: string) => `<!doctype html><html lang="en"><title>Confirm</title>
    <h1>Check and confirm</h1><p>Paying Halvorsen Ltd £25.00</p>
    <form method="post" action="${action}" data-testid="confirm-form">
      <input type="hidden" name="payeeId" value="pay-1"><input type="hidden" name="amount" value="25.00">
      <button type="submit" data-testid="confirm-submit">Confirm payment</button>
    </form>`;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        res.setHeader('content-type', 'text/html');
        if (req.method === 'GET') return res.end(confirm(path.replace('/confirm', '')));
        // A new payment and a new reference every time it is asked. NB_D13.
        if (path === '/pay') {
          payments += 1;
          return res.end(`<h1>Payment sent</h1><p>Your reference is NW${100000 + payments}.</p>
            <p>Account ACC-4410 · statement STM-2026</p>`);
        }
        // Recognises a repeat by what it carries.
        if (path === '/pay-once') {
          if (seen.has(body)) { res.statusCode = 409; return res.end('<h1>Already sent</h1>'); }
          seen.add(body);
          return res.end('<h1>Payment sent</h1><p>Your reference is NW200001.</p>');
        }
        // A different page the second time — the session ended, say — which names something
        // the first answer never carried a kind of.
        if (path === '/elsewhere') {
          elsewhere += 1;
          return res.end(elsewhere === 1
            ? '<h1>Saved</h1><p>Account ACC-4410</p>'
            : '<h1>Sign in</h1><p>See help article KB-30211</p>');
        }
        // The same answer however often it is asked: a sign-in, a settings save.
        return res.end('<h1>Welcome back</h1><p>Account ACC-4410</p>');
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    workDir = await mkdtemp(join(tmpdir(), 'qanxt-resubmit-'));
    pool = new BrowserPool(true, logger);
  }, 60_000);

  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 6000, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
    collector = new EvidenceCollector(workDir, new SecretMasker(), logger);
    collector.attach(page);
  });

  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise<void>(resolve => server?.close(() => resolve()));
    if (workDir) await rm(workDir, { recursive: true, force: true });
  });

  const actionContext = (replay: boolean): ActionContext => ({
    defaultTimeoutMs: 6000, allowScriptExecution: false, allowedHosts: ['127.0.0.1'], allowPrivateNetworks: true,
    baseUrl: base, resolveValue: raw => raw, resolveTemplate: raw => raw,
    observations: {
      network: () => collector.getNetworkEvents(), console: () => collector.getConsoleEvents(),
      settle: () => collector.settle(), networkMarkAtLastNavigation: () => 0,
      urlAtLastNavigation: () => undefined, urlBeforeLastAction: () => undefined,
      textDigestBeforeLastAction: () => undefined, networkMarkBeforeLastAction: () => 0,
      ...(replay ? { replaySubmission: (m: (method: string, url: string) => boolean) => collector.replaySubmission(m) } : {}),
      workDir
    }
  });

  const pressedTwice = async (route: string, replay = true) => {
    await page.goto(`${base}${route}/confirm`);
    await page.getByTestId('confirm-submit').click();
    await page.waitForLoadState('load');
    // Exactly what the designed test asserts.
    return runAction(page, {
      action: 'assertRequests', description: 'sends one submission',
      value: JSON.stringify({ method: 'POST', urlContains: route, maxCount: 1, premiseMinCount: 2, countUnrefusedOnly: true })
    } as BrowserAction, actionContext(replay));
  };

  test('a resubmitted payment that makes a second payment is a defect, with both references', async () => {
    const result = pressedTwice('/pay');

    await expect(result).rejects.toThrow(/resubmitted \(HTTP 200\) and answered with a new reference, NW100002, where the first answer carried NW100001/);
    expect(payments).toBe(2);
  });

  test('a handler that refuses the repeat passes, because that is the property observed', async () => {
    await expect(pressedTwice('/pay-once')).resolves.not.toThrow();
  });

  test('the same answer twice reaches no verdict: a sign-in accepted twice is the application working', async () => {
    const result = pressedTwice('/sign-in');

    await expect(result).rejects.toThrow(InconclusiveError);
    await expect(result).rejects.toThrow(/Ask the endpoint directly/);
  });

  test('a new value is only a second record when it is the same kind of reference the first answer carried', async () => {
    // A help-article number on a sign-in page is not a second payment.
    await expect(pressedTwice('/elsewhere')).rejects.toThrow(InconclusiveError);
  });

  test('with nothing able to replay, the test says what it could not do, as before', async () => {
    await expect(pressedTwice('/pay', false)).rejects.toThrow(InconclusiveError);
  });

  test('a reference is letters and digits in what a reader sees, never an amount or a hidden value', () => {
    expect(referencesIn('<p>Your reference is NW100001, paid £2,450.00 on 2026-11-02 at 12:30</p>'
      + '<input type="hidden" name="token" value="TK99887766"><script>var id = "JS12345"</script>'))
      .toEqual(['NW100001']);
  });
});
