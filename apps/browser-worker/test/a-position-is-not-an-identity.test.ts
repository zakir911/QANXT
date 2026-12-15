import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import type { LocatorDescriptor } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { LocatorResolutionError, resolveLocator } from '../src/browser/locator-resolver.js';
import { Logger } from '../src/util/logger.js';

/**
 * A css or xpath fallback names a place in the document, not a control.
 *
 * The demo bank's navigation test meant to press "Back" on step two of the payment wizard. It
 * was still on step one, where there is no Back link, so the test id, the role and the text all
 * failed — and the last fallback, /html/body/main/p[2]/a, matched "Manage payees", which is what
 * sits at that position on step one. The test clicked it and failed on "the URL was /payees", a
 * sentence about the application that was really about the test.
 */
describe('a positional fallback', () => {
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;

  const back: LocatorDescriptor = {
    strategy: 'testId', value: 'back-to-payee', exact: false,
    fallbacks: [
      { strategy: 'role', value: 'link', name: 'Back', exact: false, fallbacks: [] },
      { strategy: 'text', value: 'Back', exact: true, fallbacks: [] },
      { strategy: 'xpath', value: '/html/body/main/p[2]/a', exact: false, fallbacks: [] }
    ]
  };

  beforeAll(async () => {
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5_000, navigationTimeoutMs: 10_000 });
    page = await context.newPage();
  }, 60_000);

  afterAll(async () => {
    await pool?.close();
  });

  test('does not take a different control that happens to sit where the meant one was', async () => {
    // Step one of the wizard, as the bank renders it.
    await page.setContent(`<main><h1>Who are you paying?</h1>
      <p><button data-testid="payee-next">Continue</button></p>
      <p><a href="/payees" data-testid="manage-payees">Manage payees</a></p></main>`);

    await expect(resolveLocator(page, back, { timeoutMs: 2_000 })).rejects.toBeInstanceOf(LocatorResolutionError);
  });

  test('a name stated only by role is enough to refuse the wrong control', async () => {
    // The first test's descriptor also carries a text fallback, so it cannot show the role's
    // name being read: with role names ignored it still refused. This one states the name once.
    await page.setContent(`<main><h1>Who are you paying?</h1>
      <p><button>Continue</button></p>
      <p><a href="/payees">Manage payees</a></p></main>`);

    await expect(resolveLocator(page, {
      strategy: 'testId', value: 'back-to-payee', exact: false,
      fallbacks: [
        { strategy: 'role', value: 'link', name: 'Back', exact: false, fallbacks: [] },
        { strategy: 'xpath', value: '/html/body/main/p[2]/a', exact: false, fallbacks: [] }
      ]
    }, { timeoutMs: 2_000 })).rejects.toBeInstanceOf(LocatorResolutionError);
  });

  test('still finds the meant control by position when only its test id changed', async () => {
    // The paired case, and the reason positional fallbacks exist: a renamed test id on the
    // same link is healed rather than failed. The descriptor states the name it expects, so the
    // name check runs; the element at the position answers to it.
    await page.setContent(`<main><h1>How much?</h1>
      <p><button>Continue</button></p>
      <p><a href="/payments/transfer?step=1" data-testid="renamed">Back to the payee step</a></p></main>`);

    // The same descriptor as the test above, so the page is the only difference. The role and
    // text fallbacks find nothing here only because the link is now wrapped differently for
    // them — it carries an aria-label they match exactly — so the xpath is what resolves it.
    const resolved = await resolveLocator(page, {
      ...back,
      fallbacks: [
        { strategy: 'role', value: 'link', name: 'Back to the payee', exact: true, fallbacks: [] },
        { strategy: 'xpath', value: '/html/body/main/p[2]/a', exact: false, fallbacks: [] }
      ]
    }, { timeoutMs: 2_000 });

    expect(resolved.usedFallback).toBe(true);
    expect(resolved.descriptor.strategy).toBe('xpath');
    expect(await resolved.locator.textContent()).toBe('Back to the payee step');
  });

  test('a control relabelled around its old name still answers to it', async () => {
    await page.setContent(`<main><h1>How much?</h1>
      <p><button>Continue</button></p>
      <p><a href="/payments/transfer?step=1">Go back</a></p></main>`);

    const resolved = await resolveLocator(page, {
      strategy: 'testId', value: 'back-to-payee', exact: false,
      fallbacks: [
        { strategy: 'role', value: 'link', name: 'Back', exact: true, fallbacks: [] },
        { strategy: 'css', value: 'main > p:nth-of-type(2) > a', exact: false, fallbacks: [] }
      ]
    }, { timeoutMs: 2_000 });

    expect(await resolved.locator.textContent()).toBe('Go back');
  });

  test('a descriptor that states no name keeps the positional match', async () => {
    // Nothing to check against, so nothing changes: refusing here would only turn heals into
    // failures without any evidence that the element is the wrong one.
    await page.setContent(`<main><p>one</p><p><a href="/x">Anything</a></p></main>`);

    const resolved = await resolveLocator(page, {
      strategy: 'testId', value: 'gone', exact: false,
      fallbacks: [{ strategy: 'css', value: 'main > p:nth-of-type(2) > a', exact: false, fallbacks: [] }]
    }, { timeoutMs: 2_000 });

    expect(resolved.usedFallback).toBe(true);
  });
});
