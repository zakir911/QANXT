import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { assertFieldsHaveVisibleLabels } from '../src/execution/visible-labels-oracle.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';

/** USA-003: labels a person can read, where they look for them. */
let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); }, 60_000);
afterAll(async () => { await browser?.close(); });

const SR = 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)';
const FORMS: Record<string, string> = {
  above: `<label for="e">Email</label><br><input id="e"><br><label for="p">Phone</label> <input id="p">`,
  wrapped: `<label>Email <input></label>`,
  labelledby: `<span id="t">Postcode</span> <input aria-labelledby="t">`,
  checkbox: `<input type="checkbox" id="c"> <label for="c">Remember me</label>`,
  floating: `<div style="position:relative"><input id="f" style="padding-top:14px"><label for="f" style="position:absolute;left:4px;top:0;font-size:10px">City</label></div>`,
  'search-button': `<div><input type="search" aria-label="Search orders"><button>Search</button></div>`,
  'placeholder-only': `<input placeholder="Email address"><br><label for="n">Name</label> <input id="n">`,
  'aria-only': `<input aria-label="Nickname">`,
  'sr-only-label': `<label for="s" style="${SR}">Surname</label><input id="s" placeholder="Surname">`,
  'hidden-labelledby': `<span id="h" style="display:none">Town</span><input aria-labelledby="h" placeholder="Town">`,
  'search-no-button': `<input type="search" placeholder="Search">`,
  below: `<input id="b"><br><br><label for="b">Amount</label>`,
  far: `<label for="x">Reference</label><input id="x" style="margin-left:300px">`,
  'checkbox-left-far': `<label for="k">Agree</label><input type="checkbox" id="k" style="margin-left:200px">`,
  nameless: `<input>`,
  'text-label-right': `<input id="r"> <label for="r">Name</label>`,
  'search-export-button': `<div><input type="search" placeholder="Search orders"><button>Export</button></div>`,
  'email-beside-search-button': `<div><input placeholder="Email"><button>Search</button></div>`,
  'checkbox-right-far': `<input type="checkbox" id="q"><label for="q" style="margin-left:200px">Subscribe</label>`,
  none: `<button>Go</button><input type="hidden" name="t">`
};

async function check(name: string) {
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><form id="f1">${FORMS[name]}</form>`);
  try { return { ok: await assertFieldsHaveVisibleLabels(page.locator('#f1')), error: null as Error | null }; }
  catch (e) { return { ok: null, error: e as Error }; }
  finally { await page.close(); }
}

describe('fields a person can read the label of', () => {
  test.each(['above', 'wrapped', 'labelledby', 'checkbox', 'floating', 'search-button', 'nameless'])('%s passes', async name => {
    const r = await check(name);
    expect(r.error).toBeNull();
    expect(r.ok).toMatch(/^All \d+ fields the form shows have a visible label/);
  }, 30_000);

  test('a field named only by its placeholder fails, and its labelled neighbour does not', async () => {
    const r = await check('placeholder-only');
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toBe('A field the form shows has no label a person can read where they look for it: "Email address" is named only by its placeholder, so nothing on the screen says what it is once something is typed.');
  }, 30_000);

  test.each([
    ['aria-only', /"Nickname" is named only by its aria-label, so nothing on the screen says what it is\./],
    ['sr-only-label', /"Surname" is named only by its placeholder/],
    ['hidden-labelledby', /"Town" is named only by its placeholder/],
    ['search-no-button', /"Search" is named only by its placeholder/],
    ['below', /"Amount" has its label "Amount" below it, not beside or above it/],
    ['far', /"Reference" has its label "Reference" away from it/],
    ['checkbox-left-far', /"Agree" has its label "Agree" away from it/],
    ['text-label-right', /"Name" has its label "Name" away from it/],
    ['search-export-button', /"Search orders" is named only by its placeholder/],
    ['email-beside-search-button', /"Email" is named only by its placeholder/],
    ['checkbox-right-far', /"Subscribe" has its label "Subscribe" away from it/]
  ])('%s fails', async (name, message) => {
    const r = await check(name);
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(message);
  }, 30_000);

  test('a form with no field to label reaches no verdict', async () => {
    expect((await check('none')).error).toBeInstanceOf(InconclusiveError);
  }, 30_000);
});
