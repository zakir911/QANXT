import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertControlBoundaries } from '../src/execution/page-sweeps.js';

/** ACC-007, WCAG 1.4.11: the edge of a field against what is behind it. */
describe('field boundaries', () => {
  let pool: BrowserPool; let context: BrowserContext; let page: Page;
  beforeAll(async () => { pool = new BrowserPool(true, new Logger('error', {}, () => {})); context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 }); page = await context.newPage(); }, 60_000);
  afterAll(async () => { await context?.close().catch(() => undefined); await pool?.close?.().catch(() => undefined); });
  const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as Error);
  const field = (style: string, behind = '#ffffff', label = 'Payee name') =>
    page.setContent(`<body style="margin:0;background:${behind}"><label for="f">${label}</label><input id="f" style="${style}"></body>`);

  test('a grey border of 3:1 or more passes, and so does an underline alone', async () => {
    await field('border:1px solid #767676');
    expect(await failure(assertControlBoundaries(page))).toBeUndefined();
    await field('border:none;border-bottom:2px solid #595959');
    expect(await failure(assertControlBoundaries(page))).toBeUndefined();
  }, 60_000);

  test('a pale border on white fails, naming the field and its ratio', async () => {
    await field('border:1px solid #dddddd');
    const e = await failure(assertControlBoundaries(page));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('"Payee name" (1.36:1)');
  }, 60_000);

  test('a fill that stands out from the page is a boundary, and one that does not is not', async () => {
    await field('border:none;background:#6b6b6b;color:#fff');
    expect(await failure(assertControlBoundaries(page))).toBeUndefined();
    await field('border:none;background:#f4f4f4');
    expect(await failure(assertControlBoundaries(page))).toBeInstanceOf(OracleError);
  }, 60_000);

  test('the background measured is the one behind the field, not white', async () => {
    // A white border on a dark panel is a strong edge, and the same white border on white is none.
    await field('border:1px solid #ffffff;background:transparent', '#1f2937');
    expect(await failure(assertControlBoundaries(page))).toBeUndefined();
    await field('border:1px solid #ffffff;background:transparent', '#ffffff');
    expect(await failure(assertControlBoundaries(page))).toBeInstanceOf(OracleError);
  }, 60_000);

  test('checkboxes and buttons are not asked, and a page with no field says so', async () => {
    await page.setContent('<body><input type="checkbox" style="border:none"><button style="border:none;background:#fff">Go</button></body>');
    const e = await failure(assertControlBoundaries(page));
    expect(e).toBeInstanceOf(InconclusiveError);
    expect(e!.message).toContain('no visible text box');
  }, 60_000);

  test('a field over a background image is not judged and is counted', async () => {
    await page.setContent('<body><div style="background-image:linear-gradient(#000,#fff)"><input aria-label="Search" style="border:1px solid #eee"></div></body>');
    const e = await failure(assertControlBoundaries(page));
    expect(e).toBeInstanceOf(InconclusiveError);
    expect(e!.message).toContain('background image (1)');
  }, 60_000);
});
