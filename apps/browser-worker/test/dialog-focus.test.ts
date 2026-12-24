import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertDialogFocus } from '../src/execution/modal-accessibility.js';

/**
 * ACC-017: a dialog opened from the keyboard, with modes for where focus goes.
 *   good    focus moves in on open and back to the opener on close          pass
 *   stays   focus stays on the opener while the dialog is open              fail
 *   drops   on close focus falls to the page                                fail
 *   stuck   neither Escape nor a Close control shuts it                     fail
 *   button  Escape does nothing, but its own Close button works             pass
 */
const page = (mode: string) => `<body>
  <button id="open" aria-haspopup="dialog">Details</button>
  <button id="danger" aria-haspopup="dialog">Delete account</button>
  <div id="d" role="dialog" aria-modal="${mode.startsWith('nonmodal') ? 'false' : 'true'}" hidden><h2>Payment details</h2><input aria-label="Reference"><button id="close">Close</button></div>
  <script>
    const d = document.getElementById('d'), open = document.getElementById('open');
    const shut = () => { d.hidden = true; if ('${mode}' !== 'drops') open.focus(); else document.activeElement.blur(); };
    open.addEventListener('click', () => { d.hidden = '${mode}' === 'nonmodal-opens' ? false : !d.hidden; if ('${mode}' !== 'stays' && !'${mode}'.startsWith('nonmodal')) d.querySelector('input').focus(); });
    document.getElementById('danger').addEventListener('click', () => { document.title = 'deleted'; });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !d.hidden && '${mode}' !== 'stuck' && '${mode}' !== 'button') shut(); });
    document.getElementById('close').addEventListener('click', () => { if ('${mode}' !== 'stuck') shut(); });
  </script></body>`;

describe('focus in and out of a dialog', () => {
  let pool: BrowserPool; let context: BrowserContext; let pg: Page;
  beforeAll(async () => { pool = new BrowserPool(true, new Logger('error', {}, () => {})); context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 }); pg = await context.newPage(); }, 60_000);
  afterAll(async () => { await context?.close().catch(() => undefined); await pool?.close?.().catch(() => undefined); });
  // A page of its own each time: setContent keeps the window, and with it the last fixture's listeners.
  const ask = async (mode: string) => { await pg.close().catch(() => undefined); pg = await context.newPage(); await pg.setContent(page(mode)); return assertDialogFocus(pg).then(() => undefined, (e: unknown) => e as Error); };

  test('focus that goes in and comes back passes, and a control that acts is never pressed', async () => {
    expect(await ask('good')).toBeUndefined();
    expect(await pg.title()).not.toBe('deleted');
  }, 60_000);

  test('focus left behind the dialog fails', async () => {
    const e = await ask('stays');
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('"Details" opens a dialog and focus stays on the button behind it');
  }, 60_000);

  test('focus dropped on the page when the dialog closes fails', async () => {
    const e = await ask('drops');
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('leaves focus on the top of the page, not back on "Details"');
  }, 60_000);

  test('a dialog that cannot be closed from the keyboard fails, and one closed by its own button passes', async () => {
    const e = await ask('stuck');
    expect(e!.message).toContain('closes neither with Escape nor with a Close or Cancel control');
    expect(await ask('button')).toBeUndefined();
  }, 60_000);

  test('a page with nothing that opens a dialog says so', async () => {
    await pg.setContent('<button>Pay now</button><p>Nothing else.</p>');
    expect(await assertDialogFocus(pg).then(() => undefined, (e: unknown) => e as Error)).toBeInstanceOf(InconclusiveError);
  }, 60_000);

  test('a panel declared non-modal is not asked where focus goes, and says so', async () => {
    // freight-platform's notification drawer: role=dialog, aria-modal="false", focus left on its button.
    const e = await ask('nonmodal');
    expect(e).toBeInstanceOf(InconclusiveError);
    expect(e!.message).toContain('declared non-modal');
    expect(await pg.locator('#d').isHidden()).toBe(true);
    // One whose button only opens it is closed with Escape, so the page is left as it was found.
    expect(await ask('nonmodal-opens')).toBeInstanceOf(InconclusiveError);
    expect(await pg.locator('#d').isHidden()).toBe(true);
  }, 60_000);

  /** TSC-015: a dialog that opens only once its content has been fetched. Read at a fixed 400ms
   * it was not open yet, and the check gave up as "none opened one"; it is now read once the
   * page has finished, and the defect in it (focus left behind) is reported. */
  test('a dialog that opens after a slow fetch is still checked', async () => {
    await pg.close().catch(() => undefined);
    pg = await context.newPage();
    await pg.route('https://app.test/details.json', route => setTimeout(() => void route.fulfill({
      status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"title":"Payment details"}'
    }), 900));
    await pg.setContent(`<body><button id="open" aria-haspopup="dialog">Details</button>
      <div id="d" role="dialog" aria-modal="true" hidden><h2></h2><input aria-label="Reference"><button id="close">Close</button></div>
      <script>
        const d = document.getElementById('d');
        document.getElementById('open').addEventListener('click', async () => {
          const body = await (await fetch('https://app.test/details.json')).json();
          d.querySelector('h2').textContent = body.title; d.hidden = false;
        });
        document.addEventListener('keydown', e => { if (e.key === 'Escape') { d.hidden = true; document.getElementById('open').focus(); } });
      </script></body>`);
    const e = await assertDialogFocus(pg).then(() => undefined, (error: unknown) => error as Error);
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('"Details" opens a dialog and focus stays on the button behind it');
  }, 60_000);
});
