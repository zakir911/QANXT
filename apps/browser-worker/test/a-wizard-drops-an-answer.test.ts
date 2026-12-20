import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { assertFormAccepted, assertStepCarriesAnswers, InconclusiveError } from '../src/execution/form-oracles.js';
import { PreconditionNotMetError, runAction, type ActionContext } from '../src/execution/action-runner.js';
import { extractForms, type RawForm } from '../src/discovery/form-extractor.js';
import { Logger } from '../src/util/logger.js';

/**
 * The two verbs a wizard spread across addresses needs, against a real browser.
 *
 * `assertStepCarriesAnswers` asks the question no suite built from one screen can: does this
 * step still hold what the steps before it were told? A three-step payment flow keeps its
 * part-finished state on the server, and dropping one field of it breaks nothing visible —
 * the step renders, its form is valid, the submit works, and the customer confirms a payment
 * carrying an amount they never typed. Both labs have exactly that planted (NB_D31, FP_D15).
 *
 * `assertPreconditionMet` is the other half, and it is about honesty rather than detection.
 * Every test of a later step starts by driving the wizard to it. If that prologue does not
 * arrive, the test's own question was never asked: letting its oracle run would judge the
 * application from whichever screen the browser landed on, and calling that a failure would
 * file a defect against behaviour nothing observed. It ends the execution as blocked.
 */
describe('a wizard that drops an answer between its steps', () => {
  let server: Server;
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;
  let base: string;

  const logger = new Logger('error', {}, () => {});

  /** A confirmation step that summarises the flow, with one value optionally dropped. */
  const confirm = (amount: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Confirm</title></head>
<body><main data-testid="confirm-form">
  <h1>Check and confirm</h1>
  <dl>
    <dt>To</dt><dd data-testid="confirm-payee">QANXT-a1b2c3d4</dd>
    <dt>Amount</dt><dd data-testid="confirm-amount">${amount}</dd>
  </dl>
  <button type="submit">Confirm payment</button>
</main></body></html>`;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';

      // Written before the branches below, so a branch that needs its own status has to come
      // first. The crash page does.
      if (path === '/crash-with-a-trace') {
        res.writeHead(500, { 'content-type': 'text/html' });
        return res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Payment failed</title></head>
<body><h1>Payment failed</h1>
  <form data-testid="crashing-form"><input name="amount" value="x"><button type="submit">Pay</button></form>
  <pre>Error: cannot coerce "QANXT-99887766" to numeric
    at NorthwindOrm.coerce (/srv/app/orm/coerce.js:44:11)
    at PaymentRepository.debit (/srv/app/repo/payments.js:88:19)</pre></body></html>`);
      }

      res.writeHead(200, { 'content-type': 'text/html' });
      if (path === '/carries') return res.end(confirm('QANXT-99887766'));
      if (path === '/drops') return res.end(confirm(''));
      if (path === '/summarises-nothing') {
        return res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Confirm</title></head>
<body><main><h1>Check and confirm</h1><button type="submit">Confirm payment</button></main></body></html>`);
      }
      if (path === '/form-that-crashes') {
        return res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Pay</title></head>
<body><form data-testid="crashing-form" method="post" action="/crash-with-a-trace">
  <input name="amount" value="QANXT-99887766"><button type="submit">Pay</button>
</form></body></html>`);
      }
      if (path === '/next-step-with-an-empty-field') {
        // A wizard's next step, carrying the field itself and showing it blank. The
        // banking lab's step two after the customer has gone back: the control is right
        // there, empty, and the old reading called that no verdict.
        return res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Amount</title></head>
<body><form><label for="amount">Amount</label><input id="amount" name="amount" value=""></form></body></html>`);
      }
      if (path === '/confirmation-step') {
        return res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Confirm</title></head>
<body><h1>Check and confirm</h1>
  <form method="post" action="/payments/transfer">
    <input type="hidden" name="csrf" value="tok">
    <input type="hidden" name="payeeId" value="pay-1">
    <input type="hidden" name="amount" value="42.00">
    <button type="submit">Confirm payment</button>
  </form></body></html>`);
      }
      if (path === '/sign-out-only') {
        return res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Home</title></head>
<body><form method="post" action="/sign-out">
    <input type="hidden" name="csrf" value="tok">
    <button type="submit">Sign out</button>
  </form></body></html>`);
      }
      if (path === '/held-in-a-field') {
        return res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Amount</title></head>
<body><form><input name="payee" value="QANXT-a1b2c3d4"><input name="amount" value="QANXT-99887766"></form></body></html>`);
      }
      return res.end('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Elsewhere</title></head><body><p>Somewhere else entirely</p></body></html>');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    pool = new BrowserPool(true, logger);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 8000, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
  }, 120_000);

  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close();
    await new Promise<void>(resolve => server?.close(() => resolve()));
  });

  const entered = JSON.stringify({
    values: [
      { label: 'Payee', value: 'QANXT-a1b2c3d4' },
      { label: 'Amount', value: 'QANXT-99887766' }
    ]
  });

  test('a step that carries every answer passes', async () => {
    await page.goto(`${base}/carries`);

    await expect(assertStepCarriesAnswers(page, entered)).resolves.toBeUndefined();
  });

  test('a step that dropped one answer fails and names the field and its value', async () => {
    await page.goto(`${base}/drops`);

    await expect(assertStepCarriesAnswers(page, entered)).rejects.toThrow(/Amount \(QANXT-99887766\)/);
    // The one it did carry is named too, because that is what establishes the screen is
    // showing the answers back rather than showing nothing.
    await expect(assertStepCarriesAnswers(page, entered)).rejects.toThrow(/Payee/);
  });

  test('a step that shows nothing back reaches no verdict, rather than reporting a loss', async () => {
    // A bare "Confirm payment" button is a correct design. It is also exactly what a step
    // that lost the whole flow looks like, and the two cannot be told apart from here, so
    // nothing is claimed. Without this rule every wizard whose last step is a button would
    // be reported for dropping everything.
    await page.goto(`${base}/summarises-nothing`);

    await expect(assertStepCarriesAnswers(page, entered)).rejects.toThrow(InconclusiveError);
  });

  test('an answer held in a control counts as carried, not only one printed as prose', async () => {
    // The next step of a wizard frequently shows what you entered as a filled-in field
    // rather than as text, and a field's value is not in the page's innerText.
    await page.goto(`${base}/held-in-a-field`);

    await expect(assertStepCarriesAnswers(page, entered)).resolves.toBeUndefined();
  });

  const enteredWithControl = JSON.stringify({
    values: [{ label: 'Amount', value: 'QANXT-99887766', control: { strategy: 'css', value: '#amount' } }]
  });

  test('a step whose own field is empty is a loss, not an abstention', async () => {
    // The whole reason this distinction exists. With one value asked about, "lost it" and
    // "shows nothing" are the same observation, so the banking wizard's emptied amount —
    // the defect the oracle was written for — came back as no verdict on a screen whose own
    // input was sitting there blank.
    await page.goto(`${base}/next-step-with-an-empty-field`);

    await expect(assertStepCarriesAnswers(page, enteredWithControl))
      .rejects.toThrow(/its own field for Amount \(QANXT-99887766\) is empty/);
    await expect(assertStepCarriesAnswers(page, enteredWithControl))
      .rejects.not.toThrow(InconclusiveError);
  });

  test('a step whose own field holds the value still passes', async () => {
    await page.goto(`${base}/held-in-a-field`);

    await expect(assertStepCarriesAnswers(page, enteredWithControl)).resolves.toBeUndefined();
  });

  test('a summary screen with no such control still reaches no verdict', async () => {
    // The abstention is kept for the case it was written for: a page that shows none of
    // what was entered and carries no control for it may simply not summarise anything,
    // and a bare "Confirm payment" button is a correct design.
    await page.goto(`${base}/summarises-nothing`);

    await expect(assertStepCarriesAnswers(page, enteredWithControl)).rejects.toThrow(InconclusiveError);
  });

  let recorded: { method: string; url: string; statusCode: number; kind: string }[] = [];

  test('a crash that hands back a stack trace says so in the failure that reports the crash', async () => {
    // Two findings, not one: a malformed value crashes the handler, and the error page gives
    // away the database layer and a file path. `assertNoServerError` looks for exactly that
    // and is in every suite that submits — but when the submission crashes, the acceptance
    // oracle fails first and the test stops, so the step that would read the disclosure never
    // runs. On the banking lab the report said "returned HTTP 500" and never that the page
    // carried "at NorthwindOrm.coerce": a reader was told the endpoint is broken and not what
    // it leaked. Driven through the real oracle, not its helper, because the whole fault was
    // an ordering one.
    recorded = [];
    const watch = (response: { request(): { method(): string }; url(): string; status(): number }) =>
      recorded.push({
        method: response.request().method(), url: response.url(),
        statusCode: response.status(), kind: 'document'
      });
    // Loaded first, listening second: the listener only has to see the submission, and
    // registering it across the initial load made that navigation never settle.
    await page.goto(`${base}/form-that-crashes`, { waitUntil: 'domcontentloaded' });
    page.on('response', watch);
    try {
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded' }).catch(() => undefined),
        page.click('button[type="submit"]')
      ]);
    } finally {
      page.off('response', watch);
    }
    expect(recorded.some(r => r.statusCode === 500), 'the submission has to have crashed').toBe(true);

    await expect(
      assertFormAccepted(page, page.locator('[data-testid="crashing-form"]'), observations(), 2000)
    ).rejects.toThrow(/returned HTTP 500 and the error page shows internal detail: "at NorthwindOrm\.coerce/);
  });

  test('a precondition that was met is a pass and nothing more', async () => {
    await page.goto(`${base}/carries`);

    await expect(runAction(page, {
      action: 'assertPreconditionMet',
      description: 'Confirm the wizard reached the confirmation step',
      target: { strategy: 'testId', value: 'confirm-form' },
      expected: 'The confirmation step was not reached.'
    }, actionContext())).resolves.toBeUndefined();
  });

  test('a prologue that did not arrive blocks the test instead of failing it', async () => {
    await page.goto(`${base}/elsewhere`);

    await expect(runAction(page, {
      action: 'assertPreconditionMet',
      description: 'Confirm the wizard reached the confirmation step',
      target: { strategy: 'testId', value: 'confirm-form' },
      expected: 'The confirmation step was not reached by completing 2 earlier steps.'
    }, actionContext()))
      .rejects.toThrow(PreconditionNotMetError);
  });

  test('the reason it gives is the designer\'s, so the report says which flow failed', async () => {
    await page.goto(`${base}/elsewhere`);

    await expect(runAction(page, {
      action: 'assertPreconditionMet',
      description: 'Confirm the wizard reached the confirmation step',
      target: { strategy: 'testId', value: 'confirm-form' },
      expected: 'Check and confirm was not reached by completing 2 earlier steps.'
    }, actionContext()))
      .rejects.toThrow(/Check and confirm was not reached by completing 2 earlier steps/);
  });

  test('a confirmation step that is a submit over hidden fields is still a form', async () => {
    // The most important screen in a payment flow, and it had no suite at all: `fields`
    // holds what a tester can type into, a confirmation step has none, and a form with no
    // fields was dropped outright. Right for a sign-out button in a form of its own; wrong
    // for a submit over hidden fields carrying the payee, the amount and the reference.
    await page.goto(`${base}/confirmation-step`);

    const forms = await page.evaluate(extractForms) as RawForm[];

    const confirm = forms.find(form => form.hiddenFieldNames.includes('amount'));
    expect(confirm, `forms found: ${forms.map(f => f.key).join(', ')}`).toBeDefined();
    expect(confirm!.fields).toHaveLength(0);
    expect(confirm!.buttons.some(b => b.type === 'submit')).toBe(true);
  });

  test('what the hidden fields carry is recorded, and the token never is', async () => {
    // A request rebuilt from the names alone is an empty body, which the bank refuses with a
    // 422 before any check reaches the question it was asking. The token is left out because
    // a probe must be able to send the request without one, and a stored token is a credential.
    await page.goto(`${base}/confirmation-step`);

    const forms = await page.evaluate(extractForms) as RawForm[];
    const confirm = forms.find(form => form.hiddenFieldNames.includes('amount'));

    expect(confirm!.hiddenFieldValues).toEqual({ payeeId: 'pay-1', amount: '42.00' });
  });

  test('a sign-out button in a form of its own is still not a form to test', async () => {
    // The other half of the rule. A lone anti-forgery token is not data the form carries,
    // it is the mechanism that lets it be carried, so this stays excluded: there is no
    // field-level question to ask about a button.
    await page.goto(`${base}/sign-out-only`);

    const forms = await page.evaluate(extractForms) as RawForm[];

    expect(forms).toHaveLength(0);
  });

  /** The minimum the acceptance oracle needs: the requests this page made, settled. */
  function observations() {
    return {
      network: () => recorded, console: () => [] as never[],
      settle: async () => undefined,
      networkMarkAtLastNavigation: () => 0,
      networkMarkBeforeLastAction: () => 0,
      urlBeforeLastAction: () => undefined,
      urlAtLastNavigation: () => undefined,
      textDigestBeforeLastAction: () => undefined
    } as never;
  }

  function actionContext(): ActionContext {
    return {
      defaultTimeoutMs: 2500,
      allowScriptExecution: false,
      allowedHosts: ['127.0.0.1'],
      allowPrivateNetworks: true,
      baseUrl: base,
      resolveValue: raw => raw,
      resolveTemplate: raw => raw
    } as ActionContext;
  }
});
