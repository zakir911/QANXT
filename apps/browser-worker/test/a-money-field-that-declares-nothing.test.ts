import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { extractForms, type RawForm } from '../src/discovery/form-extractor.js';
import { Logger } from '../src/util/logger.js';

/**
 * A money field that declares nothing about itself.
 *
 * `type`, `inputmode`, `pattern` and `autocomplete` are the application saying what a field
 * holds, and where any is present it is authoritative. Plenty of real forms declare none:
 * the banking lab's amount is `<input name="amount" required>` with a label reading
 * "Amount (£)", which is how a great many money fields are actually written.
 *
 * Treated as plain text it was filled with a marker string, so **no valid submission ever
 * reached the end of that payment flow**. The server answered 500 to every one, four planted
 * defects collapsed onto that single finding, and every refusal at the final step became
 * uninterpretable — a refusal with no accepted submission beside it establishes nothing.
 *
 * Both halves matter here. A field whose words say "figure" has to read as one, and a field
 * whose words say "name" must not: filling a reference or a nickname with 12.50 would trade
 * one broken submission for another.
 */
describe('a text box whose own words say it holds a figure', () => {
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;
  const logger = new Logger('error', {}, () => {});

  beforeAll(async () => {
    pool = new BrowserPool(true, logger);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 8000, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
  }, 120_000);

  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close();
  });

  const kindOf = async (markup: string, fieldName: string): Promise<string | undefined> => {
    await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Form</title></head>
<body><form method="post" action="/x">${markup}<button type="submit">Send</button></form></body></html>`);
    const forms = await page.evaluate(extractForms) as RawForm[];
    return forms[0]?.fields.find(f => f.name === fieldName)?.controlType;
  };

  test('the banking lab\'s own amount field reads as a figure', async () => {
    // Verbatim from test-lab/northwind-bank: no type, no inputmode, no pattern.
    const kind = await kindOf(
      '<label for="amount">Amount (£)</label><input id="amount" name="amount" required>', 'amount');

    expect(kind).toBe('decimal');
  });

  test.each([
    ['Total', 'total'],
    ['Fee', 'fee'],
    ['Interest rate', 'rate'],
    ['Quantity', 'quantity'],
    ['Weight', 'weight'],
    ['Discount %', 'discount']
  ])('a field labelled "%s" reads as a figure', async (labelText, name) => {
    const kind = await kindOf(`<label for="f">${labelText}</label><input id="f" name="${name}" required>`, name);

    expect(kind).toBe('decimal');
  });

  test('a currency symbol beside the field is enough on its own', async () => {
    const kind = await kindOf(
      '<label for="f">How much to send</label><input id="f" name="sendMe" placeholder="£0.00" required>', 'sendMe');

    expect(kind).toBe('decimal');
  });

  test.each([
    ['Reference the payee will see', 'reference'],
    ['Nickname', 'nickname'],
    ['Full name', 'fullName'],
    ['Reference number', 'refNumber'],
    ['Property value', 'propertyValue'],
    ['Notes', 'notes']
  ])('a field labelled "%s" is left as text', async (labelText, name) => {
    // The other half of the rule. "number" and "value" are deliberately not read as figures:
    // a reference number is not a figure, and filling one with 12.50 trades one broken
    // submission for another.
    const kind = await kindOf(`<label for="f">${labelText}</label><input id="f" name="${name}" required>`, name);

    expect(kind).toBe('text');
  });

  test('a declared type is never overridden by the label', async () => {
    // The application saying what the field holds outranks any reading of its words. An
    // email box labelled "Billing total email" is still an email box.
    const kind = await kindOf(
      '<label for="f">Billing total email</label><input id="f" name="billTo" type="email" required>', 'billTo');

    expect(kind).toBe('email');
  });

  test('a declared inputmode still wins', async () => {
    const kind = await kindOf(
      '<label for="f">Amount (£)</label><input id="f" name="amt" inputmode="numeric" required>', 'amt');

    expect(kind).toBe('numericText');
  });
});
