import type { Page, Response } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';

/**
 * FUN-068 / INT-020: an import screen, given files built from its own column headings.
 *
 *   valid      two rows, each carrying a unique marker in the first column; both must then show
 *   duplicate  the same file again; a marker shown twice on the listing is a row imported twice
 *   bad rows   good, bad, good; the bad row must be named by its number and must not be imported
 *   empty      headings only; no crash, no row
 *   malformed  bytes that are not the declared shape; no crash, no row, and something said
 *
 * A bad value is only used where it is known to be wrong: an email column gets an address with no
 * @, a number column a word, a date column the thirteenth month, or the owner states one. Without
 * one there is no row the application is obliged to refuse, and the bad-row case says so.
 */
export interface ImportDescriptor { screen: string; field: string; press: string; columns: string[]; shows: string; bad?: { column: string; value: string } }

const marker = () => `QANXT-${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
const path = (address: string) => { const u = new URL(address); return u.pathname + u.search; };
const csvCell = (v: string) => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
const csv = (rows: string[][]) => rows.map(r => r.map(csvCell).join(',')).join('\n') + '\n';

const kind = (column: string) =>
  /e-?mail/i.test(column) ? 'email'
  : /\b(amount|price|qty|quantity|total|age|count|number|cost|rate|balance)\b/i.test(column) ? 'number'
  : /\b(date|dob|born|due|start|end)\b/i.test(column) ? 'date' : 'text';
const goodValue = (column: string, mark: string, i: number) =>
  ({ email: `${mark.toLowerCase()}@example.test`, number: String(10 + i), date: '2026-01-15', text: `${mark} ${column}` })[kind(column)];
const badValue = (column: string) => ({ email: 'not-an-email', number: 'abc', date: '2026-13-45', text: null })[kind(column)];

export function importFiles(d: ImportDescriptor, marks: string[]): { valid: string; badRows: string | null; badColumn: string | null; empty: string } {
  const row = (mark: string, i: number) => d.columns.map((c, k) => k === 0 ? mark : goodValue(c, mark, i));
  const valid = csv([d.columns, row(marks[0]!, 0), row(marks[1]!, 1)]);
  const bad = d.bad ?? d.columns.slice(1).map(c => ({ column: c, value: badValue(c) })).find(b => b.value !== null) as { column: string; value: string } | undefined;
  let badRows: string | null = null;
  if (bad && d.columns.includes(bad.column)) {
    const wrong = row(marks[3]!, 3).map((v, k) => d.columns[k] === bad.column ? bad.value : v);
    badRows = csv([d.columns, row(marks[2]!, 2), wrong, row(marks[4]!, 4)]);
  }
  return { valid, badRows, badColumn: bad?.column ?? null, empty: csv([d.columns]) };
}

async function upload(page: Page, d: ImportDescriptor, name: string, body: string | Buffer, timeoutMs: number): Promise<{ status: number; text: string }> {
  await page.goto(d.screen, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  await settlePage(page);
  const input = page.getByLabel(d.field, { exact: true }).or(page.locator(`input[type=file][name="${d.field}" i]`)).first();
  if (await input.count() === 0) throw new InconclusiveError(`Not evaluated: no file field on ${path(d.screen)} is labelled "${d.field}".`);
  await input.setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.isBuffer(body) ? body : Buffer.from(body) });
  const control = page.getByRole('button', { name: d.press, exact: true }).first();
  if (await control.count() === 0) throw new InconclusiveError(`Not evaluated: nothing on ${path(d.screen)} is called "${d.press}".`);
  let status = 0;
  const listener = (r: Response) => { if (r.request().method() !== 'GET') status = Math.max(status, r.status()); };
  page.on('response', listener);
  try { await control.click({ timeout: timeoutMs }); await settlePage(page); } finally { page.off('response', listener); }
  return { status, text: await page.evaluate(() => document.body?.innerText ?? '') };
}

async function listing(page: Page, address: string, timeoutMs: number): Promise<string> {
  const response = await page.goto(address, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => null);
  await settlePage(page);
  if (!response || response.status() >= 400) throw new InconclusiveError(`Not evaluated: ${path(address)}, where imported records should show, does not open (${response?.status() ?? 'no answer'}).`);
  return page.evaluate(() => document.body?.innerText ?? '');
}
const count = (text: string, mark: string) => text.split(mark).length - 1;

export async function assertImportHandlesFiles(page: Page, value: string | undefined, timeoutMs: number, allowDestructive: boolean): Promise<void> {
  let d: ImportDescriptor;
  try { d = JSON.parse(value ?? '') as ImportDescriptor; } catch { throw new InconclusiveError('The step does not say which import screen to use.'); }
  if (!allowDestructive) throw new InconclusiveError('Not evaluated: this test imports records, and the run does not allow changes that cannot be undone. Allow destructive actions for a test environment to run it.');
  const marks = Array.from({ length: 5 }, marker);
  const files = importFiles(d, marks);
  const failures: string[] = [];
  const notes: string[] = [];

  const first = await upload(page, d, 'valid.csv', files.valid, timeoutMs);
  if (first.status >= 500) throw new OracleError(`Importing a valid file of ${d.columns.length} columns and 2 rows on ${path(d.screen)} answered HTTP ${first.status}.`);
  if (first.status >= 400) throw new InconclusiveError(`Not evaluated: a valid file built from the columns ${d.columns.join(', ')} was refused (${first.status}). Check the columns the line names.`);
  let list = await listing(page, d.shows, timeoutMs);
  const missing = marks.slice(0, 2).filter(m => count(list, m) === 0);
  if (missing.length > 0) failures.push(`a valid file of 2 rows was accepted but ${path(d.shows)} does not show ${missing.length === 2 ? 'either row' : `the row ${missing[0]}`}`);

  if (missing.length === 0) {
    const again = await upload(page, d, 'valid.csv', files.valid, timeoutMs);
    if (again.status >= 500) failures.push(`importing the same file a second time answered HTTP ${again.status}`);
    else {
      list = await listing(page, d.shows, timeoutMs);
      const twice = marks.slice(0, 2).filter(m => count(list, m) > 1);
      if (twice.length > 0) failures.push(`importing the same file twice shows ${twice.join(' and ')} twice on ${path(d.shows)}, so a duplicate file creates duplicate records`);
    }
  }

  if (files.badRows === null) notes.push(`no column has a value known to be wrong, so no bad row was tried; add bad "Column" = "value" to the line`);
  else {
    const bad = await upload(page, d, 'bad-rows.csv', files.badRows, timeoutMs);
    if (bad.status >= 500) failures.push(`a file whose second row has ${files.badColumn} wrong answered HTTP ${bad.status}`);
    else {
      const named = /\b(?:row|line|record)\s*(?:no\.?|number|#)?\s*:?\s*(2|3)\b/i.test(bad.text);
      if (!named) failures.push(`a file whose second row has ${files.badColumn} wrong did not say which row was wrong (no "row 2" or "line 3" on the answer)`);
      list = await listing(page, d.shows, timeoutMs);
      if (count(list, marks[3]!) > 0) failures.push(`the bad row (${marks[3]}, with ${files.badColumn} wrong) was imported and shows on ${path(d.shows)}`);
    }
  }

  const empty = await upload(page, d, 'empty.csv', files.empty, timeoutMs);
  if (empty.status >= 500) failures.push(`a file with headings and no rows answered HTTP ${empty.status}`);

  const garbage = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0xfe, 0x22, 0x2c, 0x0a, 0x22, 0x22, 0x22, 0x0a]);
  const malformed = await upload(page, d, 'malformed.csv', garbage, timeoutMs);
  if (malformed.status >= 500) failures.push(`a malformed file answered HTTP ${malformed.status}`);
  else if (malformed.status < 400 && !/(error|invalid|could not|couldn't|unable|failed|not a|wrong|reject|problem|no rows|0 rows|nothing)/i.test(malformed.text)) {
    failures.push('a malformed file was accepted without a word saying anything was wrong');
  }

  if (failures.length > 0) {
    throw new OracleError(`The import on ${path(d.screen)}: ${failures.join('; ')}.${notes.length ? ` (${notes.join('; ')}.)` : ''}`);
  }
  if (notes.length > 0) throw new InconclusiveError(`The valid, duplicate, empty and malformed files were handled, but ${notes.join('; ')}.`);
}
