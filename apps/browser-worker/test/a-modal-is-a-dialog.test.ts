import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { modalViolations } from '../src/execution/modal-accessibility.js';
import { checkAccessibility } from '../src/execution/accessibility-runner.js';

/**
 * A modal nothing but the eye can tell is a modal (NB_D32): a div drawn over a dimmed backdrop,
 * with no role and no focus handling. axe passes it, because nothing in the markup says what it
 * is. The paired cases are the point: a real dialog, a native one, and the fixed elements that
 * are not modals at all — a cookie banner and a sticky header — must all stay quiet.
 */

const BACKDROP = '<div class="backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:40"></div>';
const PAGE_BEHIND = '<main><h1>Payment sent</h1><a href="/accounts">Back to the account</a><button>Print</button></main>';

const bankModal = `${PAGE_BEHIND}
  <div data-testid="confirm-dialog" style="position:fixed;inset:20% 25%;background:#fff;padding:24px;z-index:50">
    <h2>Keep this reference</h2><p>Your payment reference is shown above.</p>
    <button type="button" data-testid="dialog-close">Close</button>
  </div>${BACKDROP}`;

const properDialog = `${PAGE_BEHIND}
  <div role="dialog" aria-modal="true" aria-labelledby="t" id="d" style="position:fixed;inset:20% 25%;background:#fff;z-index:50">
    <h2 id="t">Keep this reference</h2>
    <button id="first">Copy</button><button id="last">Close</button>
  </div>${BACKDROP}
  <script>
    const d = document.getElementById('d');
    document.getElementById('first').focus();
    d.addEventListener('keydown', e => {
      if (e.key !== 'Tab') return;
      const items = d.querySelectorAll('button');
      const first = items[0], last = items[items.length - 1];
      if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    });
  </script>`;

const nativeDialog = `${PAGE_BEHIND}
  <dialog id="n" style="width:50vw;height:40vh"><h2>Keep this reference</h2><button>Close</button></dialog>
  <script>document.getElementById('n').showModal();</script>`;

const cookieBanner = `${PAGE_BEHIND}
  <div style="position:fixed;left:0;right:0;bottom:0;height:30vh;background:#fff;z-index:50">
    We use cookies. <button>Accept</button></div>`;

const stickyHeader = `<header style="position:fixed;top:0;left:0;right:0;height:20vh;background:#fff;z-index:50">
    <a href="/">Home</a><a href="/accounts">Accounts</a></header>${PAGE_BEHIND}`;

describe('a modal that is drawn as one and not marked as one', () => {
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;

  beforeAll(async () => { pool = new BrowserPool(true, new Logger('error', {}, () => {})); }, 60_000);
  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
  });

  const show = (body: string) => page.setContent(`<!doctype html><html lang="en"><meta charset="utf-8"><title>t</title><body>${body}</body></html>`);
  const ids = async () => (await modalViolations(page)).map(v => v.id).sort();

  test('the bank\'s confirmation modal is neither announced nor holds focus', async () => {
    await show(bankModal);
    const found = await modalViolations(page);
    expect(found.map(v => v.id).sort()).toEqual(['qanxt-modal-focus-escapes', 'qanxt-modal-not-announced']);
    expect(found[0]!.nodes[0]!.target).toBe('[data-testid="confirm-dialog"]');
    expect(found.every(v => v.impact === 'serious')).toBe(true);
  });

  test('a dialog with a role and a focus trap is quiet', async () => {
    await show(properDialog);
    expect(await ids()).toEqual([]);
  });

  test('a native modal dialog is quiet', async () => {
    await show(nativeDialog);
    expect(await ids()).toEqual([]);
  });

  test('a role on its own is not enough when Tab still walks out', async () => {
    await show(bankModal.replace('data-testid="confirm-dialog"', 'data-testid="confirm-dialog" role="dialog"'));
    expect(await ids()).toEqual(['qanxt-modal-focus-escapes']);
  });

  test('a cookie banner and a sticky header are not modals', async () => {
    await show(cookieBanner);
    expect(await ids()).toEqual([]);
    await show(stickyHeader);
    expect(await ids()).toEqual([]);
  });

  test('a small floating button above the backdrop is not a second modal', async () => {
    // A chat or help button is fixed and sits above everything; it is not a dialog.
    await show(properDialog + '<div style="position:fixed;right:8px;bottom:8px;width:56px;height:56px;z-index:60"><button>Chat</button></div>');
    expect(await ids()).toEqual([]);
  });

  test('an open dialog element drawn over its own backdrop counts as announced', async () => {
    await show(`<dialog open data-testid="d" style="position:fixed;top:20%;left:25%;width:50vw;height:40vh;margin:0;z-index:50"><h2>Keep this</h2>
      <button id="only">Close</button></dialog>${BACKDROP}<script>document.getElementById('only').focus();</script>`);
    expect(await ids()).not.toContain('qanxt-modal-not-announced');
  });

  test('focus that stays in for one press and leaves on the next has escaped', async () => {
    await show(`<div role="dialog" data-testid="d" style="position:fixed;inset:20% 25%;background:#fff;z-index:50">
      <button id="a">Copy</button><button id="b">Close</button></div>${BACKDROP}${PAGE_BEHIND}
      <script>document.getElementById('a').focus();</script>`);
    expect(await ids()).toEqual(['qanxt-modal-focus-escapes']);
  });

  test('focus passing to the browser itself, with nothing behind to reach, has not escaped', async () => {
    await show(`<main><h1>Payment sent</h1><p>Nothing to press here.</p></main>
      <div role="dialog" data-testid="d" style="position:fixed;inset:20% 25%;background:#fff;z-index:50">
      <button id="only">Close</button></div>${BACKDROP}<script>document.getElementById('only').focus();</script>`);
    expect(await ids()).toEqual([]);
  });

  test('a loading overlay with nothing to press is a status, not a dialog', async () => {
    await show(`${PAGE_BEHIND}<div style="position:fixed;inset:30% 30%;background:#fff;z-index:50">Please wait…</div>${BACKDROP}`);
    expect(await ids()).toEqual([]);
  });

  test('a full-page scan reports it through the ordinary accessibility result, and an ignored rule stays ignored', async () => {
    await show(bankModal);
    const result = await checkAccessibility(page);
    expect(result.violations.map(v => v.id)).toContain('qanxt-modal-not-announced');
    expect(result.counts.serious).toBeGreaterThanOrEqual(2);

    await show(bankModal);
    const quiet = await checkAccessibility(page, { ignoreRules: [{ rule: 'qanxt-modal-not-announced', because: 'known' }] });
    expect(quiet.violations.map(v => v.id)).not.toContain('qanxt-modal-not-announced');
  });
});
