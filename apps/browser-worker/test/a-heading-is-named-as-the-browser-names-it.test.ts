import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { extractPage, type RawPageCapture } from '../src/discovery/page-extractor.js';
import { Logger } from '../src/util/logger.js';

/**
 * A control is recorded under the name the browser gives it, so a test can find it by that name.
 *
 * IdentitySense's monitor heading carries a status badge inside it. Its text content is
 * "Live MonitorLive"; the browser, and Playwright with it, call it "Live Monitor Live", because
 * the badge is not laid out inline. Two tests looked for the glued name and failed on a page that
 * showed the heading, and one of them was filed as a Major bug.
 */
describe('a name from content', () => {
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;

  beforeAll(async () => {
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
  }, 120_000);

  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close();
  });

  const headingName = async (html: string): Promise<string | null> => {
    await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title>
      <style>.badge{display:inline-flex;padding:2px 6px}</style></head><body><main>${html}</main></body></html>`);
    const captured = await page.evaluate(extractPage, 50) as RawPageCapture;
    return captured.elements.find(e => e.tagName === 'h1')?.accessibleName ?? null;
  };

  test('a badge inside a heading is set apart, and the browser finds the heading by that name', async () => {
    const name = await headingName('<h1>Live Monitor<span class="badge">Live</span></h1>');

    expect(name).toBe('Live Monitor Live');
    expect(await page.getByRole('heading', { name: name!, exact: true }).count(),
      'the name must be one the runner can find the heading by').toBe(1);
  });

  test('inline markup inside a word is not split', async () => {
    // The paired case: spacing every element apart would turn "Totals" into "Total s".
    expect(await headingName('<h1>Total<b>s</b> for <em>March</em></h1>')).toBe('Totals for March');
    expect(await page.getByRole('heading', { name: 'Totals for March', exact: true }).count()).toBe(1);
  });

  test('hidden content is left out of the name', async () => {
    expect(await headingName('<h1>Settings<span aria-hidden="true">⚙</span><span style="display:none">debug</span></h1>')).toBe('Settings');
  });
});
