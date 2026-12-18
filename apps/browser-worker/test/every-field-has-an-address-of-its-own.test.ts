import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import type { LocatorDescriptor } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { extractForms, type RawForm } from '../src/discovery/form-extractor.js';
import { Logger } from '../src/util/logger.js';

/**
 * Every field discovery records has an address that finds it and nothing else.
 *
 * IdentitySense's settings screen is built from repeated cards with the same nesting, and its
 * threshold inputs carry no id, name, label or test id. The fallback path stopped at six
 * levels, so two cards' inputs got the same path; every test of the form refused to choose
 * ("matched 2 elements. Narrow the locator") and 87 of its tests never touched it.
 */
describe('a field with nothing of its own to be found by', () => {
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

  // Deeper than six levels from the input to where the cards differ, as IdentitySense's are:
  // written first at four levels, the old six-level path reached the cards' own positions and
  // the fixture passed with the defect in place.
  const card = (title: string) =>
    `<section><div><div><div><div><div><div><span>${title}</span><div><input type="number" min="0" max="100"></div></div></div></div></div></div></div></section>`;

  const locatorsOf = async (body: string): Promise<LocatorDescriptor[]> => {
    await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Settings</title></head><body>${body}</body></html>`);
    const forms = await page.evaluate(extractForms) as RawForm[];
    return forms.flatMap(f => f.fields.map(field => field.locator));
  };

  const matches = (locator: LocatorDescriptor) => page.locator(locator.value).count();

  test('repeated cards give each unnamed input a path that matches it alone', async () => {
    const locators = await locatorsOf(`<form><div>${card('Liveliness')}${card('Pass')}${card('Fail')}</div><button>Save</button></form>`);

    expect(locators).toHaveLength(3);
    for (const locator of locators) {
      expect(locator.strategy).toBe('css');
      expect(await matches(locator)).toBe(1);
    }
    expect(new Set(locators.map(l => l.value)).size).toBe(3);
  });

  test('a path taken while one card is drawn still finds one field once the rest have rendered', async () => {
    // The shortest path unique at discovery time was the address, so a screen that drew its
    // cards one after another gave a path that matched two by the time a test ran.
    const [locator] = await locatorsOf(`<form><div id="cards">${card('Liveliness')}</div><button>Save</button></form>`);
    expect(locator).toBeDefined();

    await page.evaluate(html => document.getElementById('cards')!.insertAdjacentHTML('beforeend', html), card('Pass') + card('Fail'));

    expect(await matches(locator!)).toBe(1);
    expect(await page.locator(locator!.value).evaluate(el => el.closest('section')!.textContent)).toBe('Liveliness');
  });

  test('a name two forms share is not used as the address', async () => {
    const locators = await locatorsOf(`<form><input name="email"><button>Sign up</button></form>
      <form><input name="email"><button>Subscribe</button></form>`);

    expect(locators).toHaveLength(2);
    for (const locator of locators) {
      expect(locator.value).not.toBe('[name="email"]');
      expect(await matches(locator)).toBe(1);
    }
  });

  test('a name the page uses once is still the address', async () => {
    // The paired case: a unique name is a better address than a path, and stays first.
    const locators = await locatorsOf(`<form><input name="email"><button>Sign up</button></form>`);

    expect(locators[0]!.value).toBe('[name="email"]');
  });

  test('a button whose name repeats on the page is found by where it is', async () => {
    // Six "More info" buttons on the settings screen; the role-and-name locator matched all six.
    await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Settings</title></head><body>
      <form>${['A', 'B', 'C'].map(t => `<section><div><div><div><div><div><div><span>${t}</span><button type="button">More info</button><input type="number"></div></div></div></div></div></div></section>`).join('')}
      <button type="submit">Save</button></form></body></html>`);
    const forms = await page.evaluate(extractForms) as RawForm[];
    const buttons = forms[0]!.buttons.filter(b => b.label === 'More info');

    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(button.locator.strategy).toBe('css');
      expect(await page.locator(button.locator.value).count()).toBe(1);
    }
    // The paired case: a name the page uses once is still the address.
    expect(forms[0]!.buttons.find(b => b.label === 'Save')!.locator).toMatchObject({ strategy: 'role', name: 'Save' });
  });

  test('an unlabelled field is named from the text beside it, not "field-0"', async () => {
    await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Settings</title></head><body>
      <form><div><span>Liveliness Threshold</span><input type="range" min="50" max="100"></div><button type="submit">Save</button></form></body></html>`);
    const forms = await page.evaluate(extractForms) as RawForm[];
    const field = forms[0]!.fields[0]!;

    expect(field.accessibleName).toBe('Liveliness Threshold (slider)');
    expect(field.hasAssociatedLabel).toBe(false);
    expect(field.label).toBeNull();
  });
});
