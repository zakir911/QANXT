import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { fillRequiredControlsOfGetForm } from '../src/discovery/page-extractor.js';
import { Logger } from '../src/util/logger.js';

/**
 * Reaching the second step of a wizard, which needs two things and had neither.
 *
 * `decide` now presses a submit inside a GET form, because HTTP defines GET as safe and that
 * is how a server-rendered wizard advances. On its own that changed nothing: a wizard's first
 * step is a form with required controls and nothing chosen, so the browser refuses the
 * submission and the click does nothing at all — no navigation, no error, no evidence that
 * anything was attempted.
 *
 * Measured in a real browser against a retail banking target's payment wizard:
 *
 *   selectRequired: true, selectValue: "", firstOption: <option value="">Choose a payee</option>
 *   formValid: false
 *   click Continue -> url unchanged
 *
 * With the fill, the same page yields `?step=2`, and from there `?step=3`. Seventeen of that
 * target's thirty-four planted defects live behind those steps.
 *
 * Against a real browser throughout, because the question is what the *browser* will submit.
 * `checkValidity()` reasoned about in Node is not evidence about Chromium.
 */
describe('filling a GET form so its wizard step can submit', () => {
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;
  const logger = new Logger('error', {}, () => {});

  beforeAll(async () => { pool = new BrowserPool(true, logger); }, 60_000);

  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 1500, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
  });

  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
  });

  /** The banking target's step one, markup and all. */
  const STEP_ONE = `
    <form method="get" action="/payments/transfer" data-testid="payee-form">
      <input type="hidden" name="step" value="2">
      <label for="payeeId">Who are you paying?</label>
      <select id="payeeId" name="payeeId" required>
        <option value="">Choose a payee</option>
        <option value="pay-1">Flat deposit</option>
        <option value="pay-2">Energy</option>
      </select>
      <button type="submit" data-testid="payee-next">Continue</button>
    </form>`;

  // The filler takes the control, not a selector for it, and the test calls it the way the
  // crawler does. It used to pass `candidate.selector` straight through, and that is the
  // whole of defect 138: for a control with no id or test id that string is Playwright's own
  // dialect — `button,[role="button"],… >> nth=0` — which `document.querySelector` cannot
  // parse. The evaluate threw inside the page, the caller's `.catch` swallowed it, the
  // required field stayed empty and the click did nothing, silently. These seven tests all
  // passed throughout, because they handed it an id that parses either way.
  const fill = (selector: string) =>
    page.locator(selector).first().evaluate(fillRequiredControlsOfGetForm);

  test('a required select with a placeholder blocks the submission until it is filled', async () => {
    await page.setContent(STEP_ONE);

    expect(await page.evaluate(() => (document.querySelector('form') as HTMLFormElement).checkValidity()))
      .toBe(false);

    const filled = await fill('[data-testid="payee-next"]');

    expect(filled).toEqual(['payeeId']);
    expect(await page.evaluate(() => (document.querySelector('form') as HTMLFormElement).checkValidity()))
      .toBe(true);
    // The first option with a real value, not the placeholder.
    expect(await page.evaluate(() => (document.querySelector('select') as HTMLSelectElement).value))
      .toBe('pay-1');
  });

  test('a POST form is never filled, whatever it requires', async () => {
    await page.setContent(STEP_ONE.replace('method="get"', 'method="post"'));

    expect(await fill('[data-testid="payee-next"]')).toEqual([]);
    expect(await page.evaluate(() => (document.querySelector('select') as HTMLSelectElement).value))
      .toBe('');
  });

  test('a control the application already filled is left as the application left it', async () => {
    await page.setContent(`
      <form method="get">
        <input name="reference" value="the application put this here" required>
        <button type="submit" data-testid="go">Continue</button>
      </form>`);

    expect(await fill('[data-testid="go"]')).toEqual([]);
    expect(await page.evaluate(() => (document.querySelector('input') as HTMLInputElement).value))
      .toBe('the application put this here');
  });

  test('an optional control is left empty, because nothing is blocking the submission', async () => {
    await page.setContent(`
      <form method="get">
        <input name="q">
        <button type="submit" data-testid="go">Search</button>
      </form>`);

    expect(await fill('[data-testid="go"]')).toEqual([]);
  });

  test('a password, a file and a hidden control are never touched', async () => {
    // A hidden field is the application's own state — the wizard's step number lives in one.
    // The other two have no benign value to invent.
    await page.setContent(`
      <form method="get">
        <input type="hidden" name="step" value="2" required>
        <input type="password" name="secret" required>
        <input type="file" name="upload" required>
        <input name="note" required>
        <button type="submit" data-testid="go">Continue</button>
      </form>`);

    expect(await fill('[data-testid="go"]')).toEqual(['note']);
    expect(await page.evaluate(() => (document.querySelector('[name="step"]') as HTMLInputElement).value))
      .toBe('2');
  });

  test('a number field gets a number, not a word', async () => {
    await page.setContent(`
      <form method="get">
        <input type="number" name="amount" required>
        <button type="submit" data-testid="go">Continue</button>
      </form>`);

    await fill('[data-testid="go"]');

    expect(await page.evaluate(() => (document.querySelector('form') as HTMLFormElement).checkValidity()))
      .toBe(true);
  });

  test('a field the application calls an amount gets a number, type declared or not', async () => {
    // The bank's payment wizard mapped as `?step=3&amount=qanxt&reference=`. That address
    // exists only because the application accepts the word: one that validates its amount
    // refuses the submission, step two is never reached, and the run says nothing about why.
    // Seventeen of that target's thirty-four planted defects live behind those steps.
    //
    // Four spellings, because an application declares the kind of a field in four places and
    // most declare it in none of them.
    // One signal per field, so each is the only thing standing between the fixture and the
    // wrong value. Written first with `amount` carrying a pattern and `qty` an inputmode,
    // where the name alone already decided it — and the mutations removing the pattern and
    // the inputmode both passed.
    await page.setContent(`
      <form method="get">
        <input name="f1" required pattern="[0-9]+(\\.[0-9]{2})?">
        <input name="f2" required inputmode="numeric">
        <input name="f3" required placeholder="Amount in GBP">
        <input name="line_total" required>
        <label>Price (£)<input name="f5" required></label>
        <button type="submit" data-testid="go">Continue</button>
      </form>`);

    await fill('[data-testid="go"]');

    const values = await page.evaluate(() => Array.from(
      document.querySelectorAll('input'), (i) => (i as HTMLInputElement).value));
    expect(values).toEqual(['1', '1', '1', '1', '1']);
    expect(await page.evaluate(() => (document.querySelector('form') as HTMLFormElement).checkValidity()))
      .toBe(true);
  });

  test('a field that is only sometimes a number keeps the synthetic value', async () => {
    // The paired case, and the one that keeps the list honest. A reference, a note and a
    // payee name are text, and typing 1 into a reference field is no better than typing a
    // word into an amount — it is the same mistake pointed the other way.
    await page.setContent(`
      <form method="get">
        <input name="reference" required>
        <input name="payee" required>
        <input name="note" required>
        <button type="submit" data-testid="go">Continue</button>
      </form>`);

    await fill('[data-testid="go"]');

    const values = await page.evaluate(() => Array.from(
      document.querySelectorAll('input'), (i) => (i as HTMLInputElement).value));
    expect(values).toEqual(['qanxt', 'qanxt', 'qanxt']);
  });

  test('a field the application calls a date gets a date', async () => {
    await page.setContent(`
      <form method="get">
        <input name="payment_date" required>
        <input name="email_address" required>
        <button type="submit" data-testid="go">Continue</button>
      </form>`);

    await fill('[data-testid="go"]');

    const values = await page.evaluate(() => Array.from(
      document.querySelectorAll('input'), (i) => (i as HTMLInputElement).value));
    expect(values).toEqual(['2026-01-01', 'qanxt@example.invalid']);
  });

  test('a disabled required control does not stop the rest being filled', async () => {
    await page.setContent(`
      <form method="get">
        <input name="locked" required disabled>
        <input name="note" required>
        <button type="submit" data-testid="go">Continue</button>
      </form>`);

    expect(await fill('[data-testid="go"]')).toEqual(['note']);
  });
}, 120_000);
