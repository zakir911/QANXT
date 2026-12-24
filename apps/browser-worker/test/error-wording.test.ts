import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { assertErrorExplains, explains } from '../src/execution/error-wording-oracle.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';

/** USA-004: an error that says what to change, against one that only says no. */
describe('which messages explain', () => {
  test.each([
    ['Email is required', 'Email'],
    ['Required', 'Email'],
    ['Enter an email address like name@example.com', 'Email'],
    ['Must be at least 8 characters', 'Password'],
    ['Choose a date after today', 'Start'],
    ['Postcode not recognised', 'Postcode'],
    ['Please fill out this field.', 'Name']
  ])('"%s" explains', (message, label) => expect(explains(message, label)).toBe(true));

  test.each([
    ['Invalid', 'Email'],
    ['Invalid input', 'Email'],
    ['This field is invalid.', 'Email'],
    ['Error', 'Email'],
    ['Incorrect value!', 'Amount'],
    ['Something went wrong', 'Amount'],
    ['Please check your input', 'Amount'],
    ['Validation failed', 'Amount'],
    ['Oops', 'Amount'],
    ['Invalid value', 'Value'],
    ['Not accepted', 'Amount'],
    ['', 'Amount']
  ])('"%s" does not', (message, label) => expect(explains(message, label)).toBe(false));
});

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); }, 60_000);
afterAll(async () => { await browser?.close(); });

const PAGES: Record<string, string> = {
  described: `<label for="e">Email</label><input id="e" aria-invalid="true" aria-describedby="e-err"><p id="e-err">Enter an email like name@example.com</p>`,
  beside: `<div><label for="e">Email</label><input id="e"><span class="field-error">Email is required</span></div>`,
  native: `<label for="e">Email</label><input id="e" required>`,
  generic: `<label for="e">Email</label><input id="e" aria-invalid="true" aria-describedby="e-err"><p id="e-err">Invalid</p>`,
  'generic-beside': `<div><label for="a">Amount</label><input id="a"><span role="alert">Error</span></div>`,
  'marked-only': `<label for="e">Email</label><input id="e" aria-invalid="true" style="border:2px solid red">`,
  'hidden-message': `<label for="e">Email</label><input id="e" aria-invalid="true" aria-describedby="e-err"><p id="e-err" hidden>Email is required</p>`,
  clean: `<label for="e">Email</label><input id="e" value="a@b.co">`
};

async function check(name: string) {
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><form>${PAGES[name]}</form>`);
  try { return { ok: await assertErrorExplains(page, page.locator('input').first()), error: null as Error | null }; }
  catch (e) { return { ok: null, error: e as Error }; }
  finally { await page.close(); }
}

describe('reading the message on the page', () => {
  test.each(['described', 'beside', 'native'])('%s passes', async name => {
    const r = await check(name);
    expect(r.error).toBeNull();
    expect(r.ok).toMatch(/^Email's message says what to change/);
  }, 30_000);

  test.each([
    ['generic', /Email's error says only "Invalid"/],
    ['generic-beside', /Amount's error says only "Error"/],
    ['marked-only', /Email is marked invalid, but no message says what is wrong/],
    ['hidden-message', /Email is marked invalid, but no message says what is wrong/]
  ])('%s fails', async (name, message) => {
    const r = await check(name);
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(message);
  }, 30_000);

  test('a field not reported invalid reaches no verdict', async () => {
    expect((await check('clean')).error).toBeInstanceOf(InconclusiveError);
  }, 30_000);
});
