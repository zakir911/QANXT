import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertFocusVisible, assertNoKeyboardTrap } from '../src/execution/focus-oracles.js';
import { assertTextResizes, assertControlBoundaries } from '../src/execution/page-sweeps.js';
import { assertDialogFocus } from '../src/execution/modal-accessibility.js';
import { createServer, type Server } from 'node:http';

/** ACC-016: focus seen, and not under a fixed header. */
describe('focus is visible', () => {
  let pool: BrowserPool; let context: BrowserContext; let page: Page;
  beforeAll(async () => { pool = new BrowserPool(true, new Logger('error', {}, () => {})); context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 }); page = await context.newPage(); await page.setViewportSize({ width: 800, height: 600 }); }, 60_000);
  afterAll(async () => { await context?.close().catch(() => undefined); await pool?.close?.().catch(() => undefined); });
  const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as Error);
  const controls = '<a href="#a">Statements</a> <button>Pay</button> <label for="q">Search</label><input id="q">';

  test('the browser\'s own focus ring passes', async () => {
    await page.setContent(`<body style="margin:20px">${controls}</body>`);
    expect(await failure(assertFocusVisible(page))).toBeUndefined();
  }, 60_000);

  test('outline:none with nothing in its place fails on every control, naming each', async () => {
    await page.setContent(`<style>*:focus { outline: none; }</style><body style="margin:20px">${controls}</body>`);
    const e = await failure(assertFocusVisible(page));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('focus cannot be seen on 3 of 3 controls');
    expect(e!.message).toContain('"Pay"');
    expect(e!.message).toContain('"Search"');
  }, 60_000);

  test('a style of its own in place of the ring passes', async () => {
    await page.setContent(`<style>*:focus { outline: none; box-shadow: 0 0 0 3px #1d4ed8; }</style><body style="margin:20px">${controls}</body>`);
    expect(await failure(assertFocusVisible(page))).toBeUndefined();
  }, 60_000);

  test('one control without a ring among good ones is the one named', async () => {
    await page.setContent(`<style>#pay:focus { outline: none; }</style><body style="margin:20px"><a href="#a">Statements</a> <button id="pay">Pay</button></body>`);
    const e = await failure(assertFocusVisible(page));
    expect(e!.message).toContain('focus cannot be seen on 1 of 2 controls');
    expect(e!.message).toContain('"Pay"');
    expect(e!.message).not.toContain('"Statements"');
  }, 60_000);

  test('a control under a fixed banner fails as hidden', async () => {
    await page.setContent(`<body style="margin:0"><div id="banner" style="position:fixed;top:0;left:0;right:0;height:60px;background:#eee">Cookie notice</div>
      <div style="padding-top:20px"><button>Accept terms</button></div></body>`);
    const e = await failure(assertFocusVisible(page));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('"Accept terms" under div#banner');
  }, 60_000);

  test('a page that keeps focus going round two of its controls is walked once round, as a keyboard user would be held', async () => {
    await page.setContent(`<style>*:focus { outline: none; }</style><body style="margin:20px"><button id="a">One</button> <button id="b">Two</button>
      <script>document.addEventListener('keydown', e => { if (e.key === 'Tab' && document.activeElement?.id === 'b') { e.preventDefault(); document.getElementById('a').focus(); } });</script>
      <button id="c">Three</button></body>`);
    const e = await failure(assertFocusVisible(page));
    expect(e!.message).toContain('focus cannot be seen on 2 of 2 controls');
    expect(e!.message).not.toContain('"Three"');
  }, 60_000);

  test('a page with nothing to Tab to says so', async () => {
    await page.setContent('<body><p>Nothing to press here.</p></body>');
    expect(await failure(assertFocusVisible(page))).toBeInstanceOf(InconclusiveError);
  }, 60_000);
});

describe('no keyboard trap', () => {
  let pool: BrowserPool; let context: BrowserContext; let page: Page;
  beforeAll(async () => { pool = new BrowserPool(true, new Logger('error', {}, () => {})); context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 }); page = await context.newPage(); }, 60_000);
  afterAll(async () => { await context?.close().catch(() => undefined); await pool?.close?.().catch(() => undefined); });
  const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as Error);
  const trap = (holder: string) => `<script>document.addEventListener('keydown', e => { if (e.key === 'Tab' && !e.shiftKey && document.activeElement?.id === 'two') { e.preventDefault(); document.getElementById('one').focus(); } });</script>`;

  test('a page Tab walks off the end of passes', async () => {
    await page.setContent('<a href="#x">Home</a><button>Pay</button><input aria-label="Search">');
    expect(await failure(assertNoKeyboardTrap(page))).toBeUndefined();
  }, 60_000);

  test('a widget that holds focus with controls left beyond it fails, naming what cannot be reached', async () => {
    await page.setContent(`<div id="editor"><button id="one">Bold</button><button id="two">Italic</button></div><button>Save</button><a href="#h">Help</a>${trap('editor')}`);
    const e = await failure(assertNoKeyboardTrap(page));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('inside #editor');
    expect(e!.message).toContain('"Save", "Help"');
  }, 60_000);

  test('focus held inside an open dialog is what a dialog does, and passes', async () => {
    await page.setContent(`<button>Behind</button><div role="dialog" aria-modal="true" style="position:fixed;top:0"><button id="one">OK</button><button id="two">Cancel</button></div>${trap('d')}`);
    await page.focus('#one'); await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    expect(await failure(assertNoKeyboardTrap(page))).toBeUndefined();
  }, 60_000);

  test('Tab moving through the parts of a date box is not a circle', async () => {
    // Chromium's date box takes a Tab for its day, its month and its year while the focused
    // element stays the box. Read as a return to a control already visited, the long-journey
    // lab's start-date step was reported as trapping the keyboard before "Continue" and "Back".
    await page.setContent('<a href="#x">Skip</a><label>Start <input type="date" id="d"></label><button>Continue</button><a href="#b">Back</a>');
    expect(await failure(assertNoKeyboardTrap(page))).toBeUndefined();
  }, 60_000);

  test('one control that keeps every Tab is still a trap', async () => {
    await page.setContent(`<button id="one">Stuck</button><button>Save</button><script>document.addEventListener('keydown', e => { if (e.key === 'Tab' && document.activeElement?.id === 'one') e.preventDefault(); });</script>`);
    const e = await failure(assertNoKeyboardTrap(page));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('"Save"');
  }, 60_000);

  test('a page that wraps focus round every control on purpose passes', async () => {
    // A disabled button and an element taken out of the Tab order are not controls Tab should reach.
    await page.setContent(`<button id="one">First</button><button disabled>Unavailable</button><div tabindex="-1">Panel</div><button id="two">Last</button>${trap('x')}`);
    expect(await failure(assertNoKeyboardTrap(page))).toBeUndefined();
  }, 60_000);
});

describe('a document that is not a web page', () => {
  let pool: BrowserPool; let context: BrowserContext; let server: Server; let base = '';
  beforeAll(async () => {
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    server = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('Statement\n2026-12-01 Coffee 3.20\n'); });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  }, 60_000);
  afterAll(async () => { await context?.close().catch(() => undefined); await pool?.close?.().catch(() => undefined); server?.close(); });

  test('every one of the five keyboard and visual checks declines a text download rather than judging the browser\'s viewer', async () => {
    for (const check of [assertFocusVisible, assertNoKeyboardTrap, assertTextResizes, assertControlBoundaries, assertDialogFocus]) {
      const page = await context.newPage(); await page.goto(`${base}/statement.txt`);
      const e = await (check as (p: Page) => Promise<void>)(page).then(() => undefined, (x: unknown) => x as Error);
      expect(e, check.name).toBeInstanceOf(InconclusiveError);
      expect(e!.message, check.name).toContain('serves text/plain, not a web page');
      await page.close();
    }
  }, 120_000);
});
