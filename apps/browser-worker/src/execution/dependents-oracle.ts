import type { Page, Response } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';

/**
 * INT-002: a change made in one module reaching the screens that depend on it.
 *
 * `affects /orders/o-1 press "Cancel order" then /invoices/inv-1 shows "Void" and /shipments/s-1
 * shows "Cancelled"`. Each dependent screen is read before anything is pressed, so a screen that
 * already shows the words cannot pass by having shown them all along. After the control is
 * pressed, every dependent screen has to open and show what the owner states.
 */
export interface DependentsDescriptor { press: string; then: Array<{ screen: string; shows: string }> }

async function read(page: Page, address: string, timeoutMs: number): Promise<{ status: number; text: string }> {
  const tab = await page.context().newPage();
  try {
    const response = await tab.goto(address, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await settlePage(tab);
    return { status: response?.status() ?? 0, text: await tab.evaluate(() => document.body?.innerText ?? '') };
  } finally { await tab.close().catch(() => undefined); }
}

export async function assertDependentsFollow(page: Page, value: string | undefined, timeoutMs: number, allowDestructive: boolean): Promise<void> {
  let config: DependentsDescriptor;
  try { config = JSON.parse(value ?? '') as DependentsDescriptor; } catch { throw new InconclusiveError('The step does not say what to press or which screens depend on the record.'); }
  if (!Array.isArray(config.then) || config.then.length === 0) throw new InconclusiveError('The step names no dependent screen.');
  if (!allowDestructive) {
    throw new InconclusiveError('Not evaluated: this test changes a record for good, and the run does not allow changes that cannot be undone. Allow destructive actions for a test environment to run it.');
  }
  const path = (address: string) => new URL(address).pathname;
  for (const d of config.then) {
    const before = await read(page, d.screen, timeoutMs);
    if (before.status === 0 || before.status >= 400) throw new InconclusiveError(`Not evaluated: ${path(d.screen)} does not open before anything is pressed (${before.status || 'no answer'}).`);
    if (before.text.toLowerCase().includes(d.shows.toLowerCase())) {
      throw new InconclusiveError(`Not evaluated: ${path(d.screen)} already shows "${d.shows}" before anything is pressed, so it could not show the change reaching it.`);
    }
  }

  page.on('dialog', dialog => { dialog.accept().catch(() => undefined); });
  const control = page.getByRole('button', { name: config.press }).or(page.getByRole('link', { name: config.press })).first();
  if (await control.count() === 0) throw new InconclusiveError(`Not evaluated: nothing on the screen is called "${config.press}".`);
  const statuses: number[] = [];
  const listener = (r: Response) => { if (r.request().method() !== 'GET') statuses.push(r.status()); };
  page.on('response', listener);
  try {
    await control.click({ timeout: timeoutMs });
    await settlePage(page);
    const confirm = page.getByRole('button', { name: /^(yes|confirm|ok)\b/i }).first();
    if (await confirm.isVisible().catch(() => false)) { await confirm.click({ timeout: timeoutMs }).catch(() => undefined); await settlePage(page); }
  } finally { page.off('response', listener); }
  const crash = statuses.find(s => s >= 500);
  if (crash !== undefined) throw new OracleError(`Pressing "${config.press}" answered HTTP ${crash}.`);
  const refused = statuses.find(s => s >= 400);
  if (refused !== undefined) throw new InconclusiveError(`Not evaluated: pressing "${config.press}" was refused (${refused}), so there was no change to follow.`);

  const missing: string[] = [];
  for (const d of config.then) {
    const after = await read(page, d.screen, timeoutMs);
    if (after.status === 0 || after.status >= 400) missing.push(`${path(d.screen)} no longer opens (${after.status || 'no answer'})`);
    else if (!after.text.toLowerCase().includes(d.shows.toLowerCase())) missing.push(`${path(d.screen)} does not show "${d.shows}"`);
  }
  if (missing.length > 0) {
    const reached = config.then.length - missing.length;
    throw new OracleError(`After "${config.press}", ${missing.join('; ')}.${reached > 0 ? ` ${reached} of the ${config.then.length} dependent screens did show the change.` : ''} A change has to reach every screen that depends on the record.`);
  }
}
