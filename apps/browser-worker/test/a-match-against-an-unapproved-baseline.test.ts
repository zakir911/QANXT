import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { describeVisual } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { runVisualCheck, type BaselineStore } from '../src/execution/visual-runner.js';

/**
 * A match against a baseline nobody approved is not the same verdict as a match against one a
 * person agreed to. The first says the page has not changed since it was first captured; only the
 * second says it looks as agreed. A difference is a difference whichever it is compared with.
 */
const viewport = { width: 320, height: 200 };
const PAGE = (colour: string) => `<body style="margin:0;background:${colour}"><h1>Orders</h1></body>`;

const storeWith = (png: Buffer | null, approved: boolean | undefined) => {
  const saved: Buffer[] = [];
  const store: BaselineStore = {
    load: async () => png,
    save: async (_key, image) => { saved.push(image); return 'baselines/new.png'; },
    attach: async (name, kind) => `artifacts/${name}-${kind}.png`,
    ...(approved === undefined ? {} : { approved: () => approved })
  };
  return { store, saved };
};

describe('a visual check and the approval of its baseline', () => {
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;
  let white: Buffer;

  beforeAll(async () => {
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
    await page.setContent(PAGE('white'));
    const first = storeWith(null, undefined);
    await runVisualCheck(page, { descriptor: { viewport }, store: first.store, browser: 'chromium', defaultName: 'orders' });
    white = first.saved[0]!;
  }, 60_000);

  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
  });

  const check = (store: BaselineStore) =>
    runVisualCheck(page, { descriptor: { viewport }, store, browser: 'chromium', defaultName: 'orders' });

  test('the first capture becomes a baseline and nothing is compared', async () => {
    expect(white).toBeInstanceOf(Buffer);
    await page.setContent(PAGE('white'));
    expect((await check(storeWith(null, undefined).store)).verdict).toBe('newBaseline');
  });

  test('a match against an approved baseline is a match', async () => {
    await page.setContent(PAGE('white'));
    expect((await check(storeWith(white, true).store)).verdict).toBe('match');
  });

  test('a match against a baseline nobody approved says so, and how to fix it', async () => {
    await page.setContent(PAGE('white'));
    const comparison = await check(storeWith(white, false).store);
    expect(comparison.verdict).toBe('matchUnapproved');
    expect(describeVisual(comparison)).toMatch(/nobody has approved that baseline.*Approve the baseline/);
  });

  test('a store that cannot say whether it was approved is read as not approved', async () => {
    await page.setContent(PAGE('white'));
    expect((await check(storeWith(white, undefined).store)).verdict).toBe('matchUnapproved');
  });

  test('a changed page differs whether or not its baseline was approved', async () => {
    await page.setContent(PAGE('#c00'));
    expect((await check(storeWith(white, false).store)).verdict).toBe('differs');
    expect((await check(storeWith(white, true).store)).verdict).toBe('differs');
  });
});
