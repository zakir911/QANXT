import type { Locator, Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage, routeOf } from './form-oracles.js';
import { refuseNonHtml } from './focus-oracles.js';

/**
 * FUN-037 and FUN-035: actions on a record that exists — duplicating it, and deleting then
 * restoring it. Both change data, so both need writes allowed. Each reads the record's own page
 * before and after, line by line, and ignores lines that carry the record's id or a time, which a
 * copy or a restore legitimately changes.
 */

const TIME = /\b\d{1,2}:\d{2}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b|\bago\b|\btoday\b|\bjust now\b/i;

/** The record's lines: what its page says, one line per piece of text, without the controls' own words. */
async function recordLines(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const root = (document.querySelector('main, [role=main]') ?? document.body).cloneNode(true) as HTMLElement;
    root.querySelectorAll('button, nav, script, style, form, [role=alert], [role=status]').forEach(e => e.remove());
    document.body.append(root); root.style.cssText = 'position:absolute;left:-99999px';
    const text = root.innerText; root.remove();
    return text.split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(l => l.length > 0);
  });
}

/** The part of the path that names this record: what differs between two record addresses. */
function idOf(a: string, b: string): string[] {
  const pa = new URL(a).pathname.split('/'); const pb = new URL(b).pathname.split('/');
  return [...pa.filter((s, i) => s !== pb[i]), ...pb.filter((s, i) => s !== pa[i])].filter(s => s.length > 0);
}

const stable = (lines: string[], ids: string[]) => lines.filter(l => !TIME.test(l) && !ids.some(id => l.includes(id)));

async function press(page: Page, control: Locator, timeoutMs: number): Promise<void> {
  // A confirmation the browser asks for is answered yes: the test was allowed to make this change.
  const accept = (d: import('playwright').Dialog) => { void d.accept().catch(() => undefined); };
  page.on('dialog', accept);
  try {
    await Promise.all([page.waitForLoadState('load', { timeout: timeoutMs }).catch(() => undefined), control.click({ timeout: 5000 })]);
    await settlePage(page);
  } finally { page.off('dialog', accept); }
}

/** A confirming button in a dialog the application drew itself, pressed when there is one. */
async function confirmIfAsked(page: Page, words: RegExp, timeoutMs: number): Promise<void> {
  const confirm = page.locator('dialog[open], [role=dialog], [role=alertdialog], .modal').getByRole('button', { name: words }).first();
  if (await confirm.isVisible().catch(() => false)) await press(page, confirm, timeoutMs);
}

export async function assertDuplicateMakesCopy(page: Page, allowDestructive: boolean, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const control = page.getByRole('button', { name: /^(duplicate|copy|clone|make a copy)\b/i }).or(page.getByRole('link', { name: /^(duplicate|copy|clone|make a copy)\b/i })).first();
  if ((await control.count()) === 0) throw new InconclusiveError('Not evaluated: the page offers no Duplicate, Copy or Clone action.');
  if (!allowDestructive) throw new InconclusiveError('Not evaluated: duplicating a record creates one, and this run does not allow writes.');
  const source = page.url();
  const before = await recordLines(page);
  await press(page, control, timeoutMs);
  // A copy may open as a form to save first.
  if (page.url() === source || /\/(new|create|copy|duplicate|clone)\b/i.test(new URL(page.url()).pathname)) {
    // Never the Duplicate control again: pressing it twice makes two copies.
    const save = page.getByRole('button', { name: /^(save|create|confirm|ok)\b/i }).first();
    if (await save.isVisible().catch(() => false)) await press(page, save, timeoutMs);
  }
  const copy = page.url();
  if (copy === source) throw new InconclusiveError(`Not evaluated: after duplicating, the page is still ${routeOf(source)}, so where the copy is is not something the page says.`);
  const ids = idOf(source, copy);
  const copied = await recordLines(page);
  const missing = stable(before, ids).filter(l => !copied.some(c => c.includes(l)));
  await page.goto(source, { waitUntil: 'load', timeout: timeoutMs });
  await settlePage(page);
  const after = await recordLines(page);
  const changed = stable(before, ids).filter(l => !after.includes(l));
  const problems: string[] = [];
  if (missing.length > 0) problems.push(`the copy at ${routeOf(copy)} does not show ${missing.slice(0, 3).map(l => `"${l}"`).join(', ')}${missing.length > 3 ? ` and ${missing.length - 3} more` : ''}`);
  if (changed.length > 0) problems.push(`the original at ${routeOf(source)} no longer shows ${changed.slice(0, 3).map(l => `"${l}"`).join(', ')}`);
  if (problems.length > 0) throw new OracleError(`Duplicating the record made ${routeOf(copy)}, but ${problems.join(', and ')}.`);
  return `Duplicating made a new record at ${routeOf(copy)} showing everything the original shows, and the original is unchanged.`;
}

export async function assertDeleteRestores(page: Page, allowDestructive: boolean, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const control = page.getByRole('button', { name: /^(delete|remove|archive|move to (trash|bin))\b/i }).first();
  if ((await control.count()) === 0) throw new InconclusiveError('Not evaluated: the page offers no Delete, Remove or Archive action.');
  if (!allowDestructive) throw new InconclusiveError('Not evaluated: deleting a record changes data, and this run does not allow writes.');
  const source = page.url();
  const before = await recordLines(page);
  await press(page, control, timeoutMs);
  await confirmIfAsked(page, /^(delete|remove|archive|yes|confirm|ok)\b/i, timeoutMs);
  const restoreWords = /^(undo|restore|recover|undelete|unarchive)\b/i;
  let restore = page.getByRole('button', { name: restoreWords }).or(page.getByRole('link', { name: restoreWords })).first();
  if ((await restore.count()) === 0) {
    const bin = page.getByRole('link', { name: /\b(trash|bin|deleted|archived?|recycle)\b/i }).first();
    if ((await bin.count()) > 0) {
      await press(page, bin, timeoutMs);
      const heading = before[0] ?? '';
      const row = page.locator('tr, li, [role=row], article').filter({ hasText: heading }).first();
      restore = (await row.count()) > 0 ? row.getByRole('button', { name: restoreWords }).or(row.getByRole('link', { name: restoreWords })).first()
        : page.getByRole('button', { name: restoreWords }).first();
    }
  }
  if ((await restore.count()) === 0) throw new InconclusiveError(`Not evaluated: the record was deleted and nothing offered to undo or restore it (no Undo or Restore, and no trash or archive to find it in). A permanent delete may be the design.`);
  await press(page, restore, timeoutMs);
  const answer = await page.goto(source, { waitUntil: 'load', timeout: timeoutMs });
  await settlePage(page);
  if (!answer || answer.status() >= 400) throw new OracleError(`The record was deleted and restored, and ${routeOf(source)} then answered ${answer ? `HTTP ${answer.status()}` : 'nothing'}: the restore did not bring it back at its address.`);
  const after = await recordLines(page);
  const lost = stable(before, []).filter(l => !after.includes(l));
  if (lost.length > 0) throw new OracleError(`The record was deleted and restored, and ${routeOf(source)} no longer shows ${lost.slice(0, 3).map(l => `"${l}"`).join(', ')}${lost.length > 3 ? ` and ${lost.length - 3} more` : ''}: the restore brought it back incomplete.`);
  return `The record was deleted and restored, and ${routeOf(source)} shows everything it showed before.`;
}
