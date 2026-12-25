import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import {
  assertDarkModeReadable, assertImagesSound, assertLeadsSomewhere, assertOneFormatPerKind, assertOwnTitle, assertPersonalAutocomplete,
  assertSkipLinkWorks, assertSpecificControlNames, assertTargetSize, assertTextSpacingHolds, expectedAutocomplete, formatsIn
} from '../src/execution/page-audits.js';

/** One page per case; each check has a page that keeps its rule and one or more that break it. */
const PAGES: Record<string, string> = {
  '/auto-good': '<form><label>Email <input name="e" autocomplete="email"></label><label>Full name <input name="n" autocomplete="name"></label><label>Find a customer by email <input type="search" name="q"></label></form>',
  '/auto-bad': '<form><label>Email <input name="e"></label><label>Phone <input name="p" autocomplete="off"></label><label>Postcode <input name="z" autocomplete="postal-code"></label></form>',
  '/auto-none': '<form><label>Quantity <input name="q"></label></form>',
  '/spacing-good': '<p style="width:300px">A paragraph that wraps freely and grows taller when the text spacing grows.</p>',
  '/spacing-bad': '<div style="width:300px;height:20px;overflow:hidden;line-height:20px">A line that just fits in its fixed box</div>',
  '/spacing-ellipsis': '<div style="width:190px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">A label that fits as drawn</div>',
  '/spacing-preclipped': '<div style="width:60px;white-space:nowrap;overflow:hidden">Already cut off before anything changed</div>',
  '/skip-good': '<a href="#main">Skip to main content</a><nav><a href="/a">A</a><a href="/b">B</a></nav><main id="main" tabindex="-1"><a href="/c">First in main</a></main>',
  '/skip-missing-target': '<a href="#content">Skip to content</a><nav><a href="/a">A</a></nav><main><a href="/c">C</a></main>',
  '/skip-stays': '<a href="#main" onclick="event.preventDefault()">Skip to main content</a><nav><a href="/a">A</a><a href="/b">B</a></nav><main id="main"><a href="/c">C</a></main>',
  '/skip-hash': '<a href="#">Skip to content</a><nav><a href="/a">A</a></nav><main><a href="/c">C</a></main>',
  '/skip-none': '<nav><a href="/a">A</a></nav><main><a href="/c">C</a></main>',
  '/target-good': '<button style="width:44px;height:44px">A</button> <button style="width:44px;height:44px">B</button><p><a href="/t">Terms</a> and conditions apply to this application<br><a href="/p">Privacy</a> notes explain what is kept and for how long.</p>',
  '/target-bad': '<div><button style="width:16px;height:16px;padding:0;margin:0">x</button><button style="width:16px;height:16px;padding:0;margin:0">y</button></div>',
  '/target-spaced': '<button style="width:16px;height:16px;padding:0;margin:0">x</button><div style="height:60px"></div><button style="width:16px;height:16px;padding:0">y</button>',
  '/dark-good': '<style>body{background:#fff;color:#111} @media (prefers-color-scheme: dark){body{background:#111;color:#eee}}</style><p>Readable both ways</p>',
  '/dark-bad': '<style>body{background:#fff;color:#111} @media (prefers-color-scheme: dark){body{background:#111} p{color:#333}}</style><p>Grey on black in dark mode</p>',
  '/dark-none': '<p>No dark scheme</p>',
  '/formats-good': '<p>Paid 2026-03-01 and 2026-03-31: £1,234.56 and £12.00</p>',
  '/formats-bad': '<p>Paid 2026-03-01 and 31/03/2026: £1,234.56 and 1.234,56 €</p>',
  '/img-good': '<img alt="square" src="/sq.svg" width="40" height="40"><img alt="photo" src="/wide.svg" style="width:80px;height:40px"><img alt="cropped" src="/wide.png" style="width:40px;height:40px;object-fit:cover">',
  '/img-bad': '<img alt="missing" src="/nope.png" width="40" height="40"><img alt="squashed" src="/wide.png" style="width:40px;height:40px">',
  '/title-good': '<title>Orders</title><link rel="icon" href="/icon.svg"><p>x</p>',
  '/title-empty': '<title></title><link rel="icon" href="/icon.svg"><p>x</p>',
  '/title-noicon': '<title>Orders</title><p>x</p>',
  '/names-good': '<a href="/fees">Read more about fees</a><a href="/x" aria-label="Read more about interest">Read more</a><button>Save the order</button>',
  '/names-bad': '<a href="/a">Click here</a><a href="/b">Click here</a><button>Submit</button>',
  '/lead-good': '<p>Done.</p><a href="/">Back to the dashboard</a>',
  '/lead-bad': '<p>Thank you. Your request was received.</p>'
};

describe('page checks for the audit\'s P2 and P3 items', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  const open = async (path: string) => { await pg.goto(`${base}${path}`, { waitUntil: 'load' }); return pg; };
  const outcome = (p: Promise<unknown>) => p.then(() => 'passed', (e: Error) => e);

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', base);
      if (url.pathname === '/sq.svg' || url.pathname === '/wide.svg' || url.pathname === '/icon.svg') {
        res.writeHead(200, { 'content-type': 'image/svg+xml' });
        return res.end(url.pathname === '/wide.svg' ? '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40"/></svg>' : '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40"/></svg>');
      }
      if (url.pathname === '/wide.png') {
        // An 8x4 PNG: drawn at 40x40 it is stretched.
        res.writeHead(200, { 'content-type': 'image/png' });
        return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAAEklEQVR4nGP4z8CAFWEXJUsCAFpeH+EeQoQoAAAAAElFTkSuQmCC', 'base64'));
      }
      const body = PAGES[url.pathname];
      if (!body) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found'); }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en"><head>${body.startsWith('<title>') ? '' : '<title>Page</title>'}</head><body style="margin:8px;font:16px sans-serif">${body}</body></html>`);
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  }, 60_000);
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('personal fields must say what they hold (ACC-005, USA-008)', async () => {
    expect(expectedAutocomplete('Email address')).toBe('email');
    expect(expectedAutocomplete('Mobile')).toBe('tel');
    expect(expectedAutocomplete('Surname')).toBe('family-name');
    expect(expectedAutocomplete('Email server address')).toBe('email');
    expect(expectedAutocomplete('Quantity')).toBeUndefined();
    expect(await outcome(assertPersonalAutocomplete(await open('/auto-good')))).toBe('passed');
    const bad = await outcome(assertPersonalAutocomplete(await open('/auto-bad'))) as Error;
    expect(bad).toBeInstanceOf(OracleError);
    expect(bad.message).toBe('2 of 3 fields asking about the user do not say what they hold, so browsers and assistive tools cannot fill or announce them (WCAG 1.3.5): "Email" has no autocomplete (expected email); "Phone" has autocomplete="off" (expected tel).');
    expect(await outcome(assertPersonalAutocomplete(await open('/auto-none')))).toBeInstanceOf(InconclusiveError);
  }, 30_000);

  test('text spacing must not cut text off (ACC-010)', async () => {
    expect(await outcome(assertTextSpacingHolds(await open('/spacing-good')))).toBe('passed');
    expect(await outcome(assertTextSpacingHolds(await open('/spacing-ellipsis')))).toBe('passed');
    expect(await outcome(assertTextSpacingHolds(await open('/spacing-preclipped')))).toBe('passed');
    const bad = await outcome(assertTextSpacingHolds(await open('/spacing-bad'))) as Error;
    expect(bad).toBeInstanceOf(OracleError);
    expect(bad.message).toMatch(/1 piece\(s\) of text are cut off that were whole before: div "A line that just fits in its fixed box"\.$/);
    // The spacing is taken away again, so later checks see the page as it was.
    expect(await pg.evaluate(() => getComputedStyle(document.body).letterSpacing)).toBe('normal');
  }, 30_000);

  test('a skip link must move focus past the navigation (ACC-014)', async () => {
    expect(await outcome(assertSkipLinkWorks(await open('/skip-good')))).toBe('passed');
    expect(((await outcome(assertSkipLinkWorks(await open('/skip-missing-target')))) as Error).message).toBe('The skip link "Skip to content" points at #content, and nothing on the page has that id.');
    expect(((await outcome(assertSkipLinkWorks(await open('/skip-stays')))) as Error).message).toMatch(/^After pressing the skip link "Skip to main content", the next Tab reached a "A", which is not past the navigation/);
    expect(((await outcome(assertSkipLinkWorks(await open('/skip-hash')))) as Error).message).toBe('The skip link "Skip to content" points at "#", which goes nowhere.');
    expect(await outcome(assertSkipLinkWorks(await open('/skip-none')))).toBeInstanceOf(InconclusiveError);
  }, 30_000);

  test('small controls close together fail; inline links and spaced ones do not (ACC-020)', async () => {
    expect(await outcome(assertTargetSize(await open('/target-good')))).toBe('passed');
    expect(await outcome(assertTargetSize(await open('/target-spaced')))).toBe('passed');
    expect(((await outcome(assertTargetSize(await open('/target-bad')))) as Error).message).toBe('2 control(s) are smaller than 24 by 24 pixels and too close to another control to be pressed reliably (WCAG 2.5.8): button "x" is 16x16px; button "y" is 16x16px.');
  }, 30_000);

  test('dark mode must keep contrast (UIV-011)', async () => {
    expect(await outcome(assertDarkModeReadable(await open('/dark-good'), 5000))).toBe('passed');
    const bad = await outcome(assertDarkModeReadable(await open('/dark-bad'), 5000)) as Error;
    expect(bad).toBeInstanceOf(OracleError);
    expect(bad.message).toMatch(/^In dark mode, 1 element\(s\) fail WCAG colour contrast: p\.$/);
    expect(await outcome(assertDarkModeReadable(await open('/dark-none'), 5000))).toBeInstanceOf(InconclusiveError);
    expect(await pg.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(false);
  }, 60_000);

  test('one page writes each kind of value one way (UIV-016)', async () => {
    expect(formatsIn('2026-03-01 and 2026-03-31').dates.size).toBe(1);
    expect(formatsIn('31 March 2026 and Mar 31, 2026').dates.size).toBe(2);
    expect(await outcome(assertOneFormatPerKind(await open('/formats-good')))).toBe('passed');
    expect(((await outcome(assertOneFormatPerKind(await open('/formats-bad')))) as Error).message).toBe('On one page, dates are written 2 ways ("2026-03-01", "31/03/2026"), and amounts are written 2 ways ("£1,234.56", "1.234,56 €"). A reader comparing values should see one format for each kind.');
  }, 30_000);

  test('a broken or stretched image fails; one drawn at its own shape passes (UIV-018)', async () => {
    expect(await outcome(assertImagesSound(await open('/img-good')))).toBe('passed');
    const bad = await outcome(assertImagesSound(await open('/img-bad'))) as Error;
    expect(bad.message).toBe('2 image(s) are broken or distorted: "missing" did not load; "squashed" is drawn 40x40 from a 8x4 image, stretched by 50%.');
  }, 30_000);

  test('a page needs its own title and the site an icon (UIV-017)', async () => {
    expect(await outcome(assertOwnTitle(await open('/title-good'), JSON.stringify({ others: [{ route: '/x', title: 'Invoices' }] })))).toBe('passed');
    expect(((await outcome(assertOwnTitle(await open('/title-good'), JSON.stringify({ others: [{ route: '/orders/archive', title: 'orders' }] })))) as Error).message)
      .toBe('its title "Orders" is the same as /orders/archive, so the tabs cannot be told apart.');
    expect(((await outcome(assertOwnTitle(await open('/title-empty'), undefined))) as Error).message).toMatch(/^the page has no title/);
    expect(((await outcome(assertOwnTitle(await open('/title-noicon'), undefined))) as Error).message).toBe('the site icon /favicon.ico answers 404.');
  }, 30_000);

  test('controls named only "Click here" or "Submit" fail (USA-018)', async () => {
    expect(await outcome(assertSpecificControlNames(await open('/names-good')))).toBe('passed');
    expect(((await outcome(assertSpecificControlNames(await open('/names-bad')))) as Error).message).toMatch(/^Controls named only "Click here" \(2 times\), "Submit" do not say what they do/);
  }, 30_000);

  test('a page with no way onward fails (USA-009)', async () => {
    expect(await outcome(assertLeadsSomewhere(await open('/lead-good')))).toBe('passed');
    expect(((await outcome(assertLeadsSomewhere(await open('/lead-bad')))) as Error).message).toBe('/lead-bad has no link and no control: a person who lands here can only use the browser\'s Back button.');
  }, 30_000);
});
