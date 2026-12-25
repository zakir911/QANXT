import type { Dialog, Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { create, fill, marker, path, press, type CreateDescriptor } from './created-record-oracle.js';

/**
 * CMP-005: a request to correct or to erase personal data is honoured everywhere the data appears.
 *
 * Both work on a record the test creates itself, carrying a unique marker, so no real person's data
 * is touched and every screen showing the marker is showing this record.
 *
 *   correct: the marked field is changed to a second marker and saved. Every named screen must show
 *            the new value and no longer the old one. A search, report or export still holding the
 *            old value is a correction that did not reach it. `{value}` in an address is the value
 *            being looked for.
 *   erase:   every named screen must show the record first (otherwise its absence later proves
 *            nothing). The erase control is pressed on the record's own page. Afterwards the record's
 *            page must no longer show it, and neither may any named screen.
 */
export interface DataRequestDescriptor extends CreateDescriptor {
  kind: 'correct' | 'erase';
  screens: string[];
  edit?: string;
  save?: string;
  erase?: string;
}

async function read(page: Page, address: string, timeoutMs: number): Promise<{ status: number; text: string }> {
  const response = await page.goto(address, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => null);
  await settlePage(page);
  return { status: response?.status() ?? 0, text: await page.evaluate(() => document.body?.innerText ?? '').catch(() => '') };
}

const at = (screen: string, value: string) => screen.replace(/\{value\}/g, encodeURIComponent(value));

export async function assertDataRequestHonoured(page: Page, value: string | undefined, timeoutMs: number, allowDestructive: boolean): Promise<void> {
  let d: DataRequestDescriptor;
  try { d = JSON.parse(value ?? '') as DataRequestDescriptor; } catch { throw new InconclusiveError('The step does not say which request to make.'); }
  if (!allowDestructive) throw new InconclusiveError('Not evaluated: this test creates a record and changes or erases it, and the run does not allow changes that cannot be undone. Allow destructive actions for a test environment to run it.');
  const old = marker();
  const record = await create(page, d, old, timeoutMs);

  if (d.kind === 'correct') {
    const fresh = marker();
    if (d.edit) {
      const opened = await press(page, d.edit, timeoutMs);
      if (opened >= 400) throw new OracleError(`Pressing "${d.edit}" on the record at ${path(record)} answered HTTP ${opened}, so it cannot be corrected.`);
    }
    await fill(page, d.field, fresh, timeoutMs);
    const saved = await press(page, d.save ?? d.press, timeoutMs);
    if (saved >= 400) throw new OracleError(`Saving a correction of ${d.field} on the record at ${path(record)} answered HTTP ${saved}.`);
    const problems: string[] = [];
    for (const screen of [record, ...d.screens]) {
      const now = await read(page, at(screen, fresh), timeoutMs);
      if (now.status === 0 || now.status >= 400) { problems.push(`${path(at(screen, fresh))} does not open (${now.status || 'no answer'})`); continue; }
      if (!now.text.includes(fresh)) problems.push(`${path(at(screen, fresh))} does not show the corrected value`);
      const before = screen.includes('{value}') ? await read(page, at(screen, old), timeoutMs) : now;
      if (before.text.includes(old)) problems.push(`${path(at(screen, old))} still shows the old value`);
    }
    if (problems.length > 0) throw new OracleError(`${d.field} was corrected from ${old} to ${fresh} and saved, but ${problems.join('; ')}. A correction must reach every place the data is shown.`);
    return;
  }

  for (const screen of d.screens) {
    const before = await read(page, at(screen, old), timeoutMs);
    if (!before.text.includes(old)) throw new InconclusiveError(`Not evaluated: ${path(at(screen, old))} does not show the new record (${old}) before it is erased, so its absence afterwards would prove nothing. Name only screens that show the record.`);
  }
  await page.goto(record, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  await settlePage(page);
  const control = d.erase ?? 'Delete';
  const accept = (dialog: Dialog) => { void dialog.accept().catch(() => undefined); };
  page.on('dialog', accept);
  let status: number;
  try { status = await press(page, control, timeoutMs); } finally { page.off('dialog', accept); }
  if (status >= 400) throw new OracleError(`Pressing "${control}" on the record at ${path(record)} answered HTTP ${status}, so the erasure was not done.`);
  const left: string[] = [];
  const own = await read(page, record, timeoutMs);
  if (own.status > 0 && own.status < 400 && own.text.includes(old)) left.push(`its own page, ${path(record)}, still shows it`);
  for (const screen of d.screens) if ((await read(page, at(screen, old), timeoutMs)).text.includes(old)) left.push(`${path(at(screen, old))} still shows it`);
  if (left.length > 0) throw new OracleError(`The record ${old} was erased with "${control}", but ${left.join('; ')}. Erased data must be gone from every place it was shown.`);
}
