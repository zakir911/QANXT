import type { Page, Response } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';

/**
 * FUN-038: a bulk action, run on the rows the owner named and no others.
 *
 * `bulk /orders select "ord-1", "ord-2" press "Approve" sets "Status" to "Approved"`. The rows are
 * ticked by their own checkboxes, the control is pressed, and the listing is read again. Three
 * things are never right: a row that was not selected changing, a selected row left unchanged
 * with nothing said about it, and a crash. A per-row failure the application reports is right:
 * bulk actions meet locked and invalid rows, and the question is whether the person is told.
 */
export interface BulkDescriptor { select: string[]; press: string; column: string; to: string }

const FAILURE_WORDS = /\b(fail(?:ed|ure)?|could not|couldn't|cannot|can't|not (?:be )?(?:approved|updated|changed|deleted|processed)|skipped|error|locked|invalid)\b/i;

interface ListedRow { key: string; cells: string[]; hasBox: boolean }

const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, '');

async function readRows(page: Page): Promise<{ headings: string[]; rows: ListedRow[] }> {
  return page.evaluate(() => {
    const text = (n: Element) => (n.textContent ?? '').replace(/\s+/g, ' ').trim();
    const table = document.querySelector('main table') ?? document.querySelector('table');
    if (!table) return { headings: [], rows: [] };
    const head = Array.from(table.querySelectorAll('tr')).find(tr => tr.querySelector('th') && !tr.querySelector('td'));
    const headings = head ? Array.from(head.children).map(text) : [];
    const rows = Array.from(table.querySelectorAll('tr')).filter(tr => tr.querySelector('td')).map(tr => {
      const cells = Array.from((tr as HTMLTableRowElement).cells).map(text);
      return { key: cells.find(c => c.length > 0) ?? '', cells, hasBox: tr.querySelector('input[type=checkbox]') !== null };
    });
    return { headings, rows };
  });
}

export async function assertBulkAction(page: Page, value: string | undefined, timeoutMs: number, allowDestructive: boolean): Promise<void> {
  let config: BulkDescriptor;
  try { config = JSON.parse(value ?? '') as BulkDescriptor; } catch { throw new InconclusiveError('The step does not say which rows to select or what to press.'); }
  if (!allowDestructive) {
    throw new InconclusiveError('Not evaluated: this test changes records in bulk, and the run does not allow changes that cannot be undone. Allow destructive actions for a test environment to run it.');
  }
  const address = page.url();
  const before = await readRows(page);
  const column = before.headings.findIndex(h => norm(h) === norm(config.column));
  if (column < 0) throw new InconclusiveError(`Not evaluated: the listing has no column called "${config.column}". Its columns are ${before.headings.filter(Boolean).map(h => `"${h}"`).join(', ') || 'none'}.`);

  // Each named row, found by a cell that reads exactly the name, so "ord-1" never also picks "ord-10".
  const chosen = config.select.map(name => {
    const matches = before.rows.filter(r => r.cells.some(c => norm(c) === norm(name)));
    if (matches.length !== 1) throw new InconclusiveError(`Not evaluated: ${matches.length === 0 ? 'no' : matches.length} row${matches.length === 1 ? '' : 's'} of the listing ${matches.length === 1 ? 'reads' : 'read'} "${name}"; exactly one is needed to select it.`);
    if (!matches[0]!.hasBox) throw new InconclusiveError(`Not evaluated: the row "${name}" has no checkbox to select it with.`);
    return { name, row: matches[0]! };
  });
  const already = chosen.filter(c => norm(c.row.cells[column] ?? '') === norm(config.to));
  if (already.length > 0) throw new InconclusiveError(`Not evaluated: ${already.map(c => `"${c.name}"`).join(', ')} already ${already.length === 1 ? 'reads' : 'read'} "${config.to}", so a change could not be seen.`);
  const chosenKeys = new Set(chosen.map(c => c.row.key));
  const others = before.rows.filter(r => !chosenKeys.has(r.key));
  if (!others.some(r => norm(r.cells[column] ?? '') !== norm(config.to))) {
    throw new InconclusiveError(`Not evaluated: no other row shows something other than "${config.to}", so whether rows that were not selected were left alone could not be seen.`);
  }

  const table = page.locator('main table').or(page.locator('table')).first();
  for (const c of chosen) {
    const row = table.locator('tr').filter({ has: page.getByText(c.name, { exact: true }) }).first();
    await row.locator('input[type=checkbox]').first().check({ timeout: timeoutMs });
  }
  page.on('dialog', dialog => { dialog.accept().catch(() => undefined); });
  const control = page.getByRole('button', { name: config.press }).or(page.getByRole('link', { name: config.press })).first();
  if (await control.count() === 0) throw new InconclusiveError(`Not evaluated: nothing on the screen is called "${config.press}".`);
  const statuses: number[] = [];
  const listener = (r: Response) => { if (r.request().method() !== 'GET') statuses.push(r.status()); };
  const textBefore = await page.evaluate(() => document.body?.innerText ?? '');
  page.on('response', listener);
  try {
    await control.click({ timeout: timeoutMs });
    await settlePage(page);
    const confirm = page.getByRole('button', { name: /^(yes|confirm|ok)\b/i }).first();
    if (await confirm.isVisible().catch(() => false)) { await confirm.click({ timeout: timeoutMs }).catch(() => undefined); await settlePage(page); }
  } finally { page.off('response', listener); }
  const said = (await page.evaluate(() => document.body?.innerText ?? '')).split('\n').filter(l => !textBefore.includes(l)).join('\n');

  const crash = statuses.find(s => s >= 500);
  if (crash !== undefined) throw new OracleError(`Pressing "${config.press}" on ${chosen.length} selected rows answered HTTP ${crash}.`);

  await page.goto(address, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  await settlePage(page);
  const after = await readRows(page);
  const afterColumn = after.headings.findIndex(h => norm(h) === norm(config.column));
  const valueOf = (key: string) => {
    const row = after.rows.find(r => r.key === key);
    return row ? row.cells[afterColumn] ?? '' : null;
  };

  // A row no longer listed is a change too: an approval that removes rows has done something else.
  const leaked = others.filter(r => { const now = valueOf(r.key); return now === null || norm(now) !== norm(r.cells[column] ?? ''); });
  if (leaked.length > 0) {
    throw new OracleError(`"${config.press}" changed rows that were not selected: ${leaked.map(r => valueOf(r.key) === null
      ? `"${r.key}" is no longer listed` : `"${r.key}" went from "${r.cells[column]}" to "${valueOf(r.key)}"`).join('; ')}. Only ${chosen.map(c => `"${c.name}"`).join(' and ')} were selected.`);
  }
  const vanished = chosen.filter(c => valueOf(c.row.key) === null);
  if (vanished.length > 0) {
    throw new OracleError(`"${config.press}" was to set ${config.column} to "${config.to}", and ${vanished.map(c => `"${c.name}"`).join(', ')} ${vanished.length === 1 ? 'is' : 'are'} no longer listed at all.`);
  }
  const unchanged = chosen.filter(c => norm(valueOf(c.row.key) ?? '') !== norm(config.to));
  if (unchanged.length === 0) return;
  // A failure of the whole action is told by saying it failed; a failure of some rows has to say
  // which, or the person cannot tell which of their rows to go back to.
  const named = unchanged.every(c => said.toLowerCase().includes(c.name.toLowerCase()));
  const told = FAILURE_WORDS.test(said) && (unchanged.length === chosen.length || named);
  if (told) return;
  throw new OracleError(unchanged.length === chosen.length
    ? `"${config.press}" left every selected row as it was (${config.column} still reads ${unchanged.map(c => `"${valueOf(c.row.key)}" for "${c.name}"`).join(', ')}), and nothing said it had failed.`
    : `"${config.press}" changed ${chosen.length - unchanged.length} of the ${chosen.length} selected rows and left ${unchanged.map(c => `"${c.name}" (${config.column} still "${valueOf(c.row.key)}")`).join(', ')} without saying why.`);
}
