import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { assertFocusReaches } from '../src/execution/form-oracles.js';
import { Logger } from '../src/util/logger.js';

/**
 * IdentitySense's settings screen has a switch and a "More info" button between its threshold
 * fields. The tab-order check demanded one Tab from field to field and reported a keyboard
 * defect for focus landing, correctly, on the button.
 */
describe('Tab to the next field', () => {
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;

  beforeAll(async () => {
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
    context = await pool.createContext('chromium', { defaultTimeoutMs: 8000, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
  }, 120_000);

  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close();
  });

  const settings = `
    <label>Pass Threshold <input id="pass" type="text"></label>
    <button type="button" aria-label="More info">i</button>
    <button type="button" role="switch" aria-label="Face Match Auto-Pass" aria-checked="true"></button>
    <label>Fail Threshold <input id="fail" type="text"></label>`;

  test('passes over the buttons and switches between two fields', async () => {
    await page.setContent(settings);
    await page.focus('#pass');
    await page.keyboard.press('Tab');
    await expect(assertFocusReaches(page.locator('#fail'), 2000)).resolves.toBeUndefined();
  }, 30_000);

  test('another field reached first is still the defect', async () => {
    await page.setContent(`
      <label>Pass Threshold <input id="pass" type="text"></label>
      <button type="button">More info</button>
      <label>Max Retries <input id="retries" type="number"></label>
      <label>Fail Threshold <input id="fail" type="text"></label>`);
    await page.focus('#pass');
    await page.keyboard.press('Tab');
    await expect(assertFocusReaches(page.locator('#fail'), 2000)).rejects.toThrow(/reached another field first: input#retries "Max Retries/);
  }, 30_000);

  test('a field Tab never reaches is the defect', async () => {
    await page.setContent(`
      <label>Pass Threshold <input id="pass" type="text"></label>
      ${Array.from({ length: 12 }, (_, i) => `<button type="button">Action ${i}</button>`).join('')}
      <label>Fail Threshold <input id="fail" type="text"></label>`);
    await page.focus('#pass');
    await page.keyboard.press('Tab');
    await expect(assertFocusReaches(page.locator('#fail'), 2000)).rejects.toThrow(/8 more presses did not get there/);
  }, 30_000);

  test('a field that already has focus passes at once', async () => {
    await page.setContent(settings);
    await page.focus('#fail');
    await expect(assertFocusReaches(page.locator('#fail'), 2000)).resolves.toBeUndefined();
  }, 30_000);
});
