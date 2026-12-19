import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { extractForms, type RawForm } from '../src/discovery/form-extractor.js';
import { Logger } from '../src/util/logger.js';

/**
 * IdentitySense's settings screen, the third time round. Its tests pressed "on": a switch.
 *
 * The screen has no form element. Its fields sit inside a tab panel; each card carries a
 * "More info" button and a switch drawn as `<button role="switch" value="on">` with no text,
 * so the extractor named every switch by its value, "on". "Save Changes" sits below the tab
 * panel, after more than twenty buttons, and is disabled until something changes. The implicit
 * form's container held the fields and not the save button, the button list stopped at twenty,
 * and the last button left was a switch.
 */
describe('a settings screen with no form element', () => {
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

  const card = (title: string) => `
    <div class="card"><div class="row"><span>${title}</span><button type="button" aria-label="More info">i</button></div>
      <input type="range" min="0" max="100" value="60"><input type="text" value="60">
      <button type="button" role="switch" aria-checked="true" value="on"></button></div>`;

  const settings = (saveDisabled: boolean) => `
    <nav>${['Dashboard', 'Verifications', 'Logs', 'Settings'].map(n => `<button type="button">${n}</button>`).join('')}</nav>
    <main><div role="tablist">${['Verification', 'Webhook', 'Documents', 'General'].map(n => `<button role="tab" type="button">${n}</button>`).join('')}</div>
      <div class="panels"><div role="tabpanel">${['Liveliness', 'Pass', 'Fail', 'Retries', 'Blink', 'Smile'].map(card).join('')}</div></div>
      <footer><button type="button">Reset To Default</button><button type="button"${saveDisabled ? ' disabled' : ''}>Save Changes</button></footer>
    </main>`;

  const formOf = async (body: string): Promise<RawForm> => {
    await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Settings</title></head><body>${body}</body></html>`);
    const forms = await page.evaluate(extractForms, 50) as RawForm[];
    expect(forms).toHaveLength(1);
    return forms[0]!;
  };

  test('the save button below the fields is found, even when it is disabled until something changes', async () => {
    const form = await formOf(settings(true));
    const save = form.buttons.find(b => b.label === 'Save Changes');

    expect(save, form.buttons.map(b => b.label).join(' | ')).toBeDefined();
    expect(save!.disabled).toBe(true);
  });

  test('a switch or a tab is a control, never one of the form\'s buttons, and is never named by its value', async () => {
    const form = await formOf(settings(false));

    expect(form.buttons.map(b => b.label)).not.toContain('on');
    expect(form.buttons.map(b => b.label)).not.toContain('Verification');
  });

  test('a form element\'s own buttons are unaffected', async () => {
    const form = await formOf(`<form><label>Name <input name="n"></label><button>Save</button></form><footer><button type="button">Save draft</button></footer>`);

    expect(form.buttons.map(b => b.label)).toEqual(['Save']);
  });
});
