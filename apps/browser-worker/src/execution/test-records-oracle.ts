import type { Page } from 'playwright';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * DAT-006: records QA NXT's own tests made, looked for on a listing after they were made.
 *
 * Two defects show here and nowhere else. A value made fresh for one execution (`qanxt-<12 hex>`
 * from `${unique:…}`, or `qanxt<time><random>` from a business rule's `{unique}`) can only have
 * been submitted once, so finding it on two rows means one submission made two records: a
 * double insert, a retry the server took twice, a save that wrote and then wrote again. And a
 * listed record whose own link answers 404 or 410 is an orphan: the list holds a row the record
 * behind it no longer backs.
 *
 * The stable form markers (`QANXT-<hash>`, the same on every run) are counted but never called
 * duplicates: two runs of one test leave two records with one marker, which is ordinary. A
 * listing that shows nothing a test made says so and is not evaluated, because there was nothing
 * to look at, which is not the same as nothing being wrong.
 */
const ONE_EXECUTION = /\bqanxt-[0-9a-f]{12}\b|\bqanxt[0-9a-z]{10,16}\b/gi;
const STABLE = /\bQANXT-[0-9a-f]{6,}\b|\bqanxt\b|\bQA NXT\b/i;

interface ListedRow { text: string; link: string | null }

export function duplicatedTokens(rows: readonly ListedRow[]): Array<{ token: string; rows: string[] }> {
  const where = new Map<string, Set<number>>();
  rows.forEach((row, index) => {
    for (const match of row.text.match(ONE_EXECUTION) ?? []) {
      const token = match.toLowerCase();
      where.set(token, (where.get(token) ?? new Set()).add(index));
    }
  });
  return [...where].filter(([, at]) => at.size > 1)
    .map(([token, at]) => ({ token, rows: [...at].map(i => rows[i]!.text.slice(0, 120)) }));
}

export async function assertTestRecordsOnce(page: Page): Promise<void> {
  const rows: ListedRow[] = await page.evaluate(() => {
    const shown = (el: Element) => (el as HTMLElement).offsetParent !== null || getComputedStyle(el).position === 'fixed';
    const candidates = [
      // A header row is not a record. The browser puts it in the implied tbody of a table
      // written without one, so a row made only of header cells is left out by what it holds.
      ...Array.from(document.querySelectorAll('table tr')).filter(tr => tr.querySelector('td') !== null),
      ...Array.from(document.querySelectorAll('[role="row"]')),
      ...Array.from(document.querySelectorAll('main li, main [class*="card" i], main article'))
    ];
    const seen = new Set<Element>();
    return candidates.filter(el => !seen.has(el) && seen.add(el) && shown(el)
      // A row inside another candidate is part of it, not a record of its own.
      && !candidates.some(other => other !== el && other.contains(el) && other.tagName === 'TR'))
      .map(el => {
        const anchor = el.querySelector('a[href]') as HTMLAnchorElement | null;
        // A table row's cells joined with a space: textContent would run "r1" into "Supplier".
        const raw = el instanceof HTMLTableRowElement ? Array.from(el.cells).map(c => c.textContent ?? '').join(' ') : (el.textContent ?? '');
        return { text: raw.replace(/\s+/g, ' ').trim(), link: anchor ? anchor.href : null };
      })
      .filter(row => row.text.length > 0);
  });

  const marked = rows.filter(row => STABLE.test(row.text) || (row.text.match(ONE_EXECUTION) ?? []).length > 0);
  if (marked.length === 0) {
    throw new InconclusiveError(`Not evaluated: of ${rows.length} rows this listing shows, none is a record a QA NXT test made, `
      + 'so whether one is listed twice or left without its record cannot be seen. Run it after the form tests that submit here.');
  }

  const twice = duplicatedTokens(marked);
  if (twice.length > 0) {
    throw new OracleError(`${twice.length === 1 ? 'A value' : `${twice.length} values`} made for one execution, and so submitted once, `
      + `${twice.length === 1 ? 'is' : 'are'} listed on more than one row: `
      + twice.map(t => `'${t.token}' on ${t.rows.length} rows (${t.rows.map(r => `"${r}"`).join(', ')})`).join('; ')
      + '. One submission made more than one record: a double insert, or a retry the server took twice.');
  }

  const origin = new URL(page.url()).origin;
  const orphans: string[] = [];
  for (const row of marked.filter(r => r.link !== null && r.link.startsWith(origin) && !r.link.includes('#')).slice(0, 5)) {
    const answer = await page.context().request.get(row.link!, { maxRedirects: 0, failOnStatusCode: false }).catch(() => null);
    if (answer && (answer.status() === 404 || answer.status() === 410)) orphans.push(`"${row.text.slice(0, 120)}" links to ${new URL(row.link!).pathname}, which answered ${answer.status()}`);
  }
  if (orphans.length > 0) {
    throw new OracleError(`A record a QA NXT test made is listed and its own page is gone: ${orphans.join('; ')}. `
      + 'The listing holds a row the record behind it no longer backs, which is an orphan left by a delete or a failed save.');
  }
}
