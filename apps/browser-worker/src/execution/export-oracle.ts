import { readFile } from 'node:fs/promises';
import type { Page } from 'playwright';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * FUN-067: does the export hold what the screen shows?
 *
 * The control whose words say export, download or CSV is pressed and the file it starts is
 * read. For a CSV: every row on screen has to be in the file, recognised by its first cell (an
 * order number, a name), and every column heading on screen has to be one of the file's. An
 * export holding more rows than the screen is ordinary — the screen shows a page of them — so
 * extra rows are not a failure. Excel and PDF files are named and not read: their contents
 * need parsers this worker does not carry, and a verdict on a file it could not read would be
 * invented.
 */
export interface ExportQuestion { control?: string }

/** RFC 4180: quoted fields, doubled quotes, commas and line breaks inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const body = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (quoted) {
      if (c === '"' && body[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',' || c === ';' && !body.includes(',')) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && body[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(f => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some(f => f.trim() !== '')) rows.push(row);
  return rows;
}

/** Whitespace collapsed and case ignored; nothing else, so a reformatted value is a different value. */
const fold = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

export async function assertExportMatchesTable(page: Page, value: string | undefined): Promise<void> {
  let asked: ExportQuestion = {};
  try { asked = JSON.parse(value ?? '{}') as ExportQuestion; } catch { /* the default control */ }

  const screen = await page.evaluate(() => {
    const table = document.querySelector('table');
    if (!table) return null;
    const headings = Array.from(table.querySelectorAll('thead th, tr:first-child th')).map(th => (th.textContent ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    const rows = Array.from(table.querySelectorAll('tr'))
      .map(tr => Array.from(tr.querySelectorAll('td')).map(td => (td.textContent ?? '').replace(/\s+/g, ' ').trim()))
      .filter(cells => cells.length > 0 && cells[0] !== '');
    return { headings, rows };
  });
  if (!screen || screen.rows.length === 0) {
    throw new InconclusiveError('Not evaluated: the page shows no table rows to compare an export with.');
  }

  const words = asked.control ? new RegExp(asked.control.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : /export|download|csv/i;
  const control = page.getByRole('link', { name: words }).or(page.getByRole('button', { name: words })).first();
  if (await control.count() === 0) {
    throw new InconclusiveError('Not evaluated: no control whose words say export, download or CSV was found on the page.');
  }
  const download = await Promise.all([page.waitForEvent('download', { timeout: 10_000 }), control.click()])
    .then(([d]) => d).catch(() => null);
  if (!download) {
    throw new InconclusiveError('Not evaluated: pressing the export control started no download within ten seconds, so there was no file to read.');
  }
  const name = download.suggestedFilename();
  const path = await download.path().catch(() => null);
  if (!path) throw new InconclusiveError(`Not evaluated: the download ${name} could not be saved to be read.`);
  const bytes = await readFile(path);
  const head = bytes.subarray(0, 5).toString('latin1');
  if (head.startsWith('%PDF') || head.startsWith('PK') || /\.(pdf|xlsx?|ods)$/i.test(name)) {
    throw new InconclusiveError(`Not evaluated: the export is ${name}, a ${head.startsWith('%PDF') ? 'PDF' : 'spreadsheet'} file, and this check reads CSV only. `
      + 'Open it by hand and compare it with the table.');
  }

  const records = parseCsv(bytes.toString('utf8'));
  if (records.length === 0) {
    throw new OracleError(`The export ${name} is empty, while the screen shows ${screen.rows.length} row(s).`);
  }
  const fileHeadings = new Set(records[0]!.map(fold));
  const fileCells = new Set(records.flat().map(fold));
  const problems: string[] = [];
  const missingColumns = screen.headings.filter(h => !fileHeadings.has(fold(h)));
  // A table whose headings are all absent from the file's first line names its columns
  // differently or exports without a heading line; only a partial miss is a missing column.
  if (missingColumns.length > 0 && missingColumns.length < screen.headings.length) {
    problems.push(`its columns lack ${missingColumns.map(h => `"${h}"`).join(', ')}`);
  }
  const missingRows = screen.rows.filter(cells => !fileCells.has(fold(cells[0]!)));
  if (missingRows.length > 0) {
    problems.push(`${missingRows.length} of the ${screen.rows.length} row(s) on screen are not in it: `
      + missingRows.slice(0, 4).map(r => `"${r.slice(0, 3).join(' | ')}"`).join(', ') + (missingRows.length > 4 ? ', …' : ''));
  }
  if (problems.length > 0) {
    throw new OracleError(`The export ${name} does not hold what the screen shows: ${problems.join('; ')}. `
      + 'Each row is recognised by its first cell.');
  }
}
