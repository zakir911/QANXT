import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertTextResizes } from '../src/execution/page-sweeps.js';

/** ACC-009, WCAG 1.4.4: text made twice as large on its own. */
describe('text at 200%', () => {
  let pool: BrowserPool; let context: BrowserContext; let page: Page;
  beforeAll(async () => { pool = new BrowserPool(true, new Logger('error', {}, () => {})); context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 }); page = await context.newPage(); }, 60_000);
  afterAll(async () => { await context?.close().catch(() => undefined); await pool?.close?.().catch(() => undefined); });
  const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as Error);

  test('text in rem that wraps and grows its box passes, and the page is put back', async () => {
    await page.setViewportSize({ width: 1000, height: 700 });
    await page.setContent('<body style="margin:0;font-size:1rem"><p>Your statement is ready to download.</p><button style="font-size:1rem;padding:.5rem">Download statement</button></body>');
    expect(await failure(assertTextResizes(page))).toBeUndefined();
    expect(page.viewportSize()).toEqual({ width: 1000, height: 700 });
    expect(await page.evaluate(() => document.getElementById('qanxt-text-200'))).toBeNull();
  }, 60_000);

  test('text in rem in a box of fixed height that hides the rest fails, naming the box', async () => {
    await page.setContent('<body style="margin:0;font-size:1rem"><p>Balance</p><div id="notice" style="height:30px;width:600px;overflow:hidden;font-size:1rem;line-height:1.4">Payments made after 4pm arrive the next working day</div></body>');
    const e = await failure(assertTextResizes(page));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('div#notice');
    expect(e!.message).toContain('has text cut off');
  }, 60_000);

  test('a problem that was there before the text grew is not counted', async () => {
    await page.setContent('<body style="margin:0;font-size:1rem"><p>Balance shown below</p><div id="old" style="height:10px;width:40px;overflow:hidden;font-size:16px">A long label that never fitted</div></body>');
    expect(await failure(assertTextResizes(page))).toBeUndefined();
  }, 60_000);

  test('text sized in pixels is not enlarged this way, and the check says so rather than passing', async () => {
    await page.setContent('<body style="margin:0;font-size:16px"><p style="font-size:16px">Your statement is ready.</p></body>');
    const e = await failure(assertTextResizes(page));
    expect(e).toBeInstanceOf(InconclusiveError);
    expect(e!.message).toContain('sized in pixels');
  }, 60_000);
});
