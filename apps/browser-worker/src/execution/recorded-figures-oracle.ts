import type { Page } from 'playwright';
import type { RecordedValues } from '../api/control-plane-client.js';
import { InconclusiveError, OracleError } from './form-oracles.js';
import { readNumberOrPercentage } from './calculation-oracles.js';

/**
 * DAT-011: a listing's figures recorded once, and every later run held to them: how many rows it
 * lists, the total of every column that holds only figures, and a few sample rows whose own pages
 * must still open with the same heading. Run before and after a migration or an upgrade, it says
 * whether the move lost rows, changed a total or left an old record unopenable.
 *
 * The first run records; it passes on nothing and says so. A run never replaces the recording:
 * one that did would agree with itself every time and could not catch a migration losing rows.
 */
export interface FigureStore {
  load(name: string): Promise<{ values: RecordedValues; recordedAt: string } | null>;
  save(name: string, values: RecordedValues): Promise<void>;
}

const SAMPLES = 3;
/** A cell that is a figure and nothing else: a sign, a currency, digits with separators, a percentage. */
const WHOLE_FIGURE = /^[-−(]?\s*[£$€¥₹]?\s*[-−]?\d[\d,]*(\.\d+)?\s*%?\)?$/;

/** Reads the listing's figures. Exported for its tests. */
export async function readListing(page: Page): Promise<RecordedValues> {
  const table = await page.evaluate(() => {
    const t = document.querySelector('main table') ?? document.querySelector('table');
    if (!t) return null;
    const headers = Array.from(t.querySelectorAll('tr')).find(tr => tr.querySelector('th') && !tr.querySelector('td'));
    const names = headers ? Array.from(headers.querySelectorAll('th')).map(th => (th.textContent ?? '').replace(/\s+/g, ' ').trim()) : [];
    const rows = Array.from(t.querySelectorAll('tr')).filter(tr => tr.querySelector('td') !== null).map(tr => {
      const anchor = tr.querySelector('a[href]') as HTMLAnchorElement | null;
      return { cells: Array.from(tr.cells).map(c => (c.textContent ?? '').replace(/\s+/g, ' ').trim()), link: anchor ? anchor.href : null };
    });
    return { names, rows };
  });
  if (!table) throw new InconclusiveError('Not evaluated: this screen shows no table, so it has no rows to count or columns to total.');

  const totals: Record<string, number> = {};
  const width = Math.max(0, ...table.rows.map(r => r.cells.length));
  for (let c = 0; c < width; c++) {
    const values = table.rows.map(r => r.cells[c] ?? '');
    // A column counts as figures only when every row holds one: a total over a column of
    // names and the odd number is not a figure anybody stated.
    // and only where the whole cell is a figure: `acc-1` holds a digit and is an identifier.
    const read = values.map(v => (WHOLE_FIGURE.test(v) ? readNumberOrPercentage(v) : null));
    if (values.length === 0 || read.some(v => v === null)) continue;
    const name = table.names[c] || `column ${c + 1}`;
    totals[name] = Math.round(read.reduce((a: number, b) => a + (b as number), 0) * 100) / 100;
  }

  const samples: RecordedValues['samples'] = [];
  const origin = new URL(page.url()).origin;
  for (const row of table.rows.filter(r => r.link && r.link.startsWith(origin)).slice(0, SAMPLES)) {
    samples.push({ text: row.cells.join(' '), link: row.link, heading: await headingAt(page, row.link!) });
  }
  return { rows: table.rows.length, totals, samples };
}

async function headingAt(page: Page, link: string): Promise<string | null> {
  const answer = await page.context().request.get(link, { maxRedirects: 0, failOnStatusCode: false }).catch(() => null);
  if (!answer || answer.status() >= 400) return null;
  const html = await answer.text();
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1];
  return h1 ? h1.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
}

export async function assertRecordedFigures(page: Page, name: string, store: FigureStore | undefined): Promise<void> {
  if (!store) throw new InconclusiveError('Not evaluated: this run has nowhere to keep recorded figures.');
  const now = await readListing(page);
  const recorded = await store.load(name);
  if (!recorded) {
    await store.save(name, now);
    throw new InconclusiveError(
      `Recorded '${name}' now: ${now.rows} rows, ${describeTotals(now.totals)}, ${now.samples.length} sample records. `
      + 'Nothing to compare with yet; later runs are held to these figures.');
  }

  const was = recorded.values;
  const problems: string[] = [];
  if (now.rows !== was.rows) problems.push(`it lists ${now.rows} rows where ${was.rows} were recorded`);
  for (const [column, total] of Object.entries(was.totals)) {
    if (!(column in now.totals)) problems.push(`the ${column} column no longer holds only figures (it totalled ${total})`);
    else if (now.totals[column] !== total) problems.push(`the ${column} column totals ${now.totals[column]} where ${total} was recorded`);
  }
  for (const sample of was.samples) {
    if (!sample.link) continue;
    const heading = await headingAt(page, sample.link);
    if (heading === null) problems.push(`the recorded record "${sample.text}" no longer opens (${sample.link})`);
    else if (sample.heading !== null && heading !== sample.heading) problems.push(`the recorded record at ${sample.link} is headed "${heading}" where "${sample.heading}" was recorded`);
  }
  if (problems.length > 0) {
    throw new OracleError(`Against the figures recorded as '${name}' on ${recorded.recordedAt}: ${problems.join('; ')}. `
      + 'A migration or upgrade that keeps the data leaves all of these as they were.');
  }
}

function describeTotals(totals: Record<string, number>): string {
  const entries = Object.entries(totals);
  return entries.length === 0 ? 'no column of figures' : entries.map(([c, t]) => `${c} totalling ${t}`).join(', ');
}
