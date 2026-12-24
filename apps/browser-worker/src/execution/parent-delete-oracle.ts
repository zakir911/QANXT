import type { Page, Response } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';

/**
 * FUN-034: deleting a record another record depends on.
 *
 * `delete-parent /customers/c-9 press "Delete" with child /orders/o-77 blocked` (or `cascade`).
 * Which of the two is right is the owner's policy. What is never right: the delete going through
 * when the owner said it must be refused, a refusal nobody is told about, and, under cascade, the
 * dependent record still opening after the record it depends on is gone: an orphan.
 */
export interface ParentDeleteDescriptor { press: string; child: string; expect: 'blocked' | 'cascade' }

const REFUSAL_WORDS = /\b(cannot|can't|could not|unable to|not allowed|in use|still (?:has|have|in use|linked|referenced)|has (?:related|dependent|linked|associated|existing)|have (?:related|dependent|linked|associated)|referenced by|depend(?:s|ent|ents|ing)? on (?:it|this)|remove (?:the|its|all) .{1,40} first|delete (?:the|its|all) .{1,40} first)\b/i;

async function answers(page: Page, address: string): Promise<number> {
  const answer = await page.context().request.get(address, { maxRedirects: 0, failOnStatusCode: false }).catch(() => null);
  return answer?.status() ?? 0;
}
const present = (status: number) => status >= 200 && status < 300;

export async function assertParentDelete(page: Page, value: string | undefined, timeoutMs: number, allowDestructive: boolean): Promise<void> {
  let config: ParentDeleteDescriptor;
  try { config = JSON.parse(value ?? '') as ParentDeleteDescriptor; } catch { throw new InconclusiveError('The step does not say what to press or which record depends on this one.'); }
  if (!allowDestructive) {
    throw new InconclusiveError('Not evaluated: this test deletes a record, and the run does not allow changes that cannot be undone. Allow destructive actions for a test environment to run it.');
  }
  const parent = page.url();
  if (!present(await answers(page, parent))) throw new InconclusiveError('Not evaluated: the parent record does not open before anything is pressed.');
  if (!present(await answers(page, config.child))) throw new InconclusiveError(`Not evaluated: the dependent record ${new URL(config.child).pathname} does not open before anything is pressed, so there is nothing to check after.`);

  page.on('dialog', dialog => { dialog.accept().catch(() => undefined); });
  const control = page.getByRole('button', { name: config.press }).or(page.getByRole('link', { name: config.press })).first();
  if (await control.count() === 0) throw new InconclusiveError(`Not evaluated: nothing on the screen is called "${config.press}".`);
  const textBefore = await page.evaluate(() => document.body?.innerText ?? '');
  const statuses: number[] = [];
  const listener = (r: Response) => { if (r.request().method() !== 'GET') statuses.push(r.status()); };
  page.on('response', listener);
  try {
    await control.click({ timeout: timeoutMs });
    await settlePage(page);
    const confirm = page.getByRole('button', { name: /^(yes|confirm|delete|ok)\b/i }).first();
    if (await confirm.isVisible().catch(() => false)) { await confirm.click({ timeout: timeoutMs }).catch(() => undefined); await settlePage(page); }
  } finally { page.off('response', listener); }
  const said = (await page.evaluate(() => document.body?.innerText ?? '')).split('\n').filter(l => !textBefore.includes(l)).join('\n');

  const crash = statuses.find(s => s >= 500);
  if (crash !== undefined) throw new OracleError(`Pressing "${config.press}" on a record another depends on answered HTTP ${crash}. It should ${config.expect === 'blocked' ? 'refuse and say why' : 'delete both'}.`);

  const parentNow = await answers(page, parent);
  const childNow = await answers(page, config.child);
  const child = new URL(config.child).pathname;
  const parentPath = new URL(parent).pathname;
  if (config.expect === 'blocked') {
    if (!present(parentNow)) {
      throw new OracleError(`${parentPath} was deleted (it now answers ${parentNow}) although ${child} depends on it, and the owner states such a delete must be refused.${present(childNow) ? ` ${child} still opens, pointing at a record that is gone.` : ''}`);
    }
    if (!present(childNow)) throw new OracleError(`${parentPath} was kept, but ${child} no longer opens (${childNow}): the delete was refused for the parent and carried out on what depends on it.`);
    const refusal = REFUSAL_WORDS.exec(said)?.[0];
    const refusedStatus = statuses.find(s => s === 409 || s === 422 || s === 400 || s === 403);
    if (!refusal && refusedStatus === undefined) {
      throw new OracleError(`${parentPath} was kept, as the owner states, but nothing said why: no refusal status and no message that it has records depending on it. A refusal nobody sees reads as a delete that did nothing.`);
    }
    return;
  }
  if (present(parentNow)) throw new InconclusiveError(`Not evaluated: ${parentPath} still opens (${parentNow}) after "${config.press}" was pressed, so it is not known to have been deleted.`);
  if (present(childNow)) {
    throw new OracleError(`${parentPath} was deleted, but ${child}, which depends on it, still opens (${childNow}). The owner states the delete is carried through, and a record left pointing at one that is gone is an orphan.`);
  }
}
