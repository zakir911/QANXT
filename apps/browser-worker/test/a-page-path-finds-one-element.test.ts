import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { extractPage, type RawPageCapture } from '../src/discovery/page-extractor.js';
import { Logger } from '../src/util/logger.js';

/**
 * The page extractor's last-resort path matches one element, and keeps matching one.
 *
 * The general test planner designs page tests from this path. It stopped at six levels and
 * gave a position only where a tag had same-tag siblings, so a settings screen built from
 * repeated cards gave several controls one path, and the tests using it refused to choose
 * ("matched 2 elements. Narrow the locator").
 */
describe('a page path', () => {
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

  const card = (title: string) =>
    `<section><div><div><div><div><div><div><span>${title}</span><div><input type="number" aria-label="Threshold"></div></div></div></div></div></div></div></section>`;

  const capture = async (body: string): Promise<RawPageCapture> => {
    await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Settings</title></head><body>${body}</body></html>`);
    return page.evaluate(extractPage, 200) as Promise<RawPageCapture>;
  };

  test('repeated cards give each control a path that matches it alone', async () => {
    const captured = await capture(`<main>${card('Liveliness')}${card('Pass')}${card('Fail')}</main>`);
    const inputs = captured.elements.filter(e => e.tagName === 'input');

    expect(inputs).toHaveLength(3);
    for (const input of inputs) expect(await page.locator(input.cssSelector!).count()).toBe(1);
    expect(new Set(inputs.map(i => i.cssSelector)).size).toBe(3);
  });

  test('a path taken while one card is drawn still finds one control once the rest render', async () => {
    const captured = await capture(`<main id="cards">${card('Liveliness')}</main>`);
    const input = captured.elements.find(e => e.tagName === 'input')!;

    await page.evaluate(html => document.getElementById('cards')!.insertAdjacentHTML('beforeend', html), card('Pass') + card('Fail'));

    expect(await page.locator(input.cssSelector!).count()).toBe(1);
    expect(await page.locator(input.cssSelector!).evaluate(el => el.closest('section')!.textContent)).toBe('Liveliness');
  });

  test('an id the page uses once is still the address', async () => {
    // The paired case: a unique id beats any path, and a repeated one is not an id at all.
    const captured = await capture(`<main><input id="amount" aria-label="Amount"><div><input id="dup" aria-label="A"></div><div><input id="dup" aria-label="B"></div></main>`);
    const amount = captured.elements.find(e => e.elementId === 'amount')!;
    const duplicates = captured.elements.filter(e => e.elementId === 'dup');

    expect(amount.cssSelector).toBe('#amount');
    expect(duplicates).toHaveLength(2);
    for (const element of duplicates) {
      expect(element.cssSelector).not.toBe('#dup');
      expect(await page.locator(element.cssSelector!).count()).toBe(1);
    }
  });
});
