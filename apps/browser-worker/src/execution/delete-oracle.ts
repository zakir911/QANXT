import type { Dialog, Locator, Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';

/**
 * FUN-033: the record the test itself just created can be deleted, the application asks first,
 * and afterwards the record is gone.
 *
 * Only ever a record this test made: the step runs straight after the save, on the page the
 * application moved to, and only when that page shows the test's own marker. It never runs where
 * destructive tests are not permitted.
 *
 * 1. The page's Delete (or Remove) control is pressed and the confirmation is dismissed; the
 *    record must still be there. Deleting with no confirmation at all fails.
 * 2. Pressed again and confirmed. The record's own address must then answer 404/410 or no longer
 *    show the marker, and the page the application moved to must not list it.
 * 3. Where that page has a search box, the marker is searched for. A search for a marker that was
 *    never saved comes first, so a page that repeats the search words is not read as a hit.
 */

const DELETE = /^\s*(?:delete|remove)\b/i;
const CONFIRM = /^\s*(?:delete|remove|yes|confirm|ok|continue)\b/i;
const CANCEL = /^\s*(?:cancel|no|keep|back|close)\b/i;
const UNDO = /^\s*undo\b/i;
export let UNDO_WINDOW_MS = 6000;
/** For tests: how long an Undo offer is given to pass before the record is looked for. */
export function setUndoWindow(ms: number): void { UNDO_WINDOW_MS = ms; }

async function visibleControl(scope: Page | Locator, pattern: RegExp): Promise<Locator | null> {
  for (const role of ['button', 'link'] as const) {
    const all = scope.getByRole(role, { name: pattern });
    const n = await all.count().catch(() => 0);
    for (let i = 0; i < n; i++) {
      const c = all.nth(i);
      if (await c.isVisible().catch(() => false) && await c.isEnabled().catch(() => false)) return c;
    }
  }
  return null;
}

async function openDialog(page: Page): Promise<Locator | null> {
  const d = page.locator('[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"]');
  const n = await d.count().catch(() => 0);
  for (let i = n - 1; i >= 0; i--) if (await d.nth(i).isVisible().catch(() => false)) return d.nth(i);
  return null;
}

const text = (page: Page) => page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
const count = (haystack: string, needle: string) => haystack.toLowerCase().split(needle.toLowerCase()).length - 1;

type Asked = { how: 'native' | 'dialog' | 'page'; confirm: () => Promise<void>; cancel: () => Promise<void> } | { how: 'none' } | null;

/** Presses Delete and reports how, if at all, the application asked first. */
async function pressDelete(page: Page, recordUrl: string, answer: 'accept' | 'dismiss'): Promise<Asked> {
  const control = await visibleControl(page, DELETE);
  if (!control) return null;
  let native: Dialog | null = null;
  const onDialog = async (d: Dialog) => { native = d; if (answer === 'accept') await d.accept(); else await d.dismiss(); };
  page.once('dialog', onDialog);
  await control.click();
  await settlePage(page);
  await page.waitForTimeout(300);
  page.off('dialog', onDialog);
  if (native) return { how: 'native', confirm: async () => undefined, cancel: async () => undefined };
  const modal = await openDialog(page);
  if (modal) {
    return {
      how: 'dialog',
      confirm: async () => { const c = await visibleControl(modal, CONFIRM); if (!c) throw new InconclusiveError('Not evaluated: the confirmation offers no button to confirm with.'); await c.click(); await settlePage(page); },
      cancel: async () => { const c = await visibleControl(modal, CANCEL); if (c) await c.click(); else await page.keyboard.press('Escape'); await settlePage(page); }
    };
  }
  if (page.url() !== recordUrl) {
    const confirmOnPage = await visibleControl(page, CONFIRM);
    if (confirmOnPage) return {
      how: 'page',
      confirm: async () => { await confirmOnPage.click(); await settlePage(page); },
      cancel: async () => { await page.goto(recordUrl, { waitUntil: 'domcontentloaded' }); await settlePage(page); }
    };
  }
  return { how: 'none' };
}

export async function assertCreatedRecordDeletes(page: Page, value: string | undefined, allowDestructive: boolean): Promise<void> {
  let marker: string;
  try { marker = (JSON.parse(value ?? '') as { marker: string }).marker; } catch { marker = ''; }
  if (!marker) throw new OracleError('assertCreatedRecordDeletes needs the marker the test saved.');
  if (!allowDestructive) throw new InconclusiveError('Not evaluated: this environment does not permit destructive tests, so the record was not deleted.');

  const recordUrl = page.url();
  if (!(await text(page)).includes(marker))
    throw new InconclusiveError(`Not evaluated: the page the application moved to does not show the saved record (${marker}), so there is no record of this test's own to delete here.`);
  if (!(await visibleControl(page, DELETE)))
    throw new InconclusiveError('Not evaluated: the saved record\'s page offers no Delete or Remove control.');

  // 1. Asked first, and a refusal keeps the record.
  const first = await pressDelete(page, recordUrl, 'dismiss');
  if (!first) throw new InconclusiveError('Not evaluated: the Delete control could not be pressed.');
  if (first.how === 'none') {
    // USA-005: deleting at once is sound when it can be undone. An Undo offered straight after
    // is pressed, and the record has to come back.
    const undo = await visibleControl(page, UNDO);
    if (!undo) {
      await page.goto(recordUrl, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
      await settlePage(page);
      if (!(await text(page)).includes(marker))
        throw new OracleError('Pressing Delete removed the record at once: the application neither asked for confirmation nor offered to undo it.');
      throw new InconclusiveError('Not evaluated: pressing Delete neither asked for confirmation nor removed the record.');
    }
    // Wait for what pressing Undo does (a request finishing or the page moving) before leaving:
    // navigating while the application's restore request is still in flight cancels it, and the
    // record staying deleted would then be this check's doing, read as the application's.
    const before = page.url();
    const reacted = Promise.race([
      page.waitForURL(url => url.toString() !== before, { timeout: 8_000 }),
      page.waitForEvent('requestfinished', { timeout: 8_000 })
    ]).catch(() => undefined);
    await undo.click();
    await reacted;
    await settlePage(page);
    // A restore can land a moment after its answer, so the record is looked for more than once.
    let restored = false;
    for (const deadline = Date.now() + 5_000; !restored && Date.now() < deadline;) {
      await page.goto(recordUrl, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
      await settlePage(page);
      restored = (await text(page)).includes(marker);
      if (!restored) await page.waitForTimeout(500);
    }
    if (!restored)
      throw new OracleError('Pressing Delete removed the record without asking and offered Undo, but Undo did not bring the record back.');
    // Undone means it stays: an application that deletes a moment after the press shows the
    // record at once whether or not Undo did anything, so it is looked for again once that
    // moment has passed.
    await page.waitForTimeout(UNDO_WINDOW_MS);
    await page.goto(recordUrl, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
    await settlePage(page);
    if (!(await text(page)).includes(marker))
      throw new OracleError(`Pressing Delete removed the record without asking and offered Undo, but Undo did not bring the record back: it was still there straight afterwards and gone ${Math.round(UNDO_WINDOW_MS / 1000)}s later.`);
  } else {
    await first.cancel();
    await page.goto(recordUrl, { waitUntil: 'domcontentloaded' });
    await settlePage(page);
    if (!(await text(page)).includes(marker))
      throw new OracleError(`The application asked before deleting (${first.how === 'native' ? 'a browser confirmation' : 'a confirmation'}), but the record was gone after the confirmation was refused.`);
  }

  // 2. Confirmed (or, where Undo is the safeguard, left alone): gone from its own address and
  // from where the application went.
  const second = await pressDelete(page, recordUrl, 'accept');
  if (!second) throw new InconclusiveError('Not evaluated: the Delete control was not there the second time.');
  if (first.how === 'none') {
    if (second.how !== 'none') throw new InconclusiveError('Not evaluated: Delete asked for confirmation the second time but not the first.');
    // An application that offers Undo may only delete once the offer has passed.
    await page.waitForTimeout(UNDO_WINDOW_MS);
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => undefined);
    await settlePage(page);
  } else {
    if (second.how === 'none') throw new InconclusiveError('Not evaluated: the second press of Delete did not ask again.');
    await second.confirm();
  }
  const after = page.url();
  const afterText = await text(page);
  const problems: string[] = [];
  if (after !== recordUrl && afterText.includes(marker)) problems.push(`it is still listed on ${new URL(after).pathname}`);

  const response = await page.goto(recordUrl, { waitUntil: 'domcontentloaded' }).catch(() => null);
  await settlePage(page);
  const status = response?.status() ?? 0;
  if (status !== 404 && status !== 410 && (await text(page)).includes(marker)) problems.push(`its own address ${new URL(recordUrl).pathname} still shows it (${status})`);

  // 3. Search, controlled by a marker that never existed.
  if (after !== recordUrl) {
    await page.goto(after, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
    await settlePage(page);
    const box = page.locator('input[type="search"], [role="searchbox"], input[name="q"], input[name="search"]').first();
    if (await box.isVisible().catch(() => false)) {
      const search = async (term: string) => {
        await box.fill(term); await box.press('Enter'); await settlePage(page); await page.waitForTimeout(300);
        return count(await text(page), term);
      };
      const control = 'QANXT-00000000';
      const echoes = await search(control);
      await page.goto(after, { waitUntil: 'domcontentloaded' }).catch(() => undefined); await settlePage(page);
      if (await box.isVisible().catch(() => false) && (await search(marker)) > echoes) problems.push('searching for it still finds it');
    }
  }

  if (problems.length > 0)
    throw new OracleError(`The deletion of the test's own record (${marker}) was carried out, but ${problems.join(', and ')}.`);
}
