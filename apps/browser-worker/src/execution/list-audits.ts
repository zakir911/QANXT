import type { Locator, Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { refuseNonHtml } from './focus-oracles.js';
import { readRows } from './page-sweeps.js';

/**
 * Checks of a list's state for the audit's P2 and P3 items: a filter that clears, a page size
 * that holds, the state a list is left in after a record is opened, accents in a search, and
 * cells that hold what they show. Each reads the list the page draws; none changes a record.
 */

const SEARCH = 'input[type=search]:visible, input[name*=search i]:visible, input[name=q]:visible, input[aria-label*="search" i]:visible, input[placeholder*="search" i]:visible, input[aria-label*="filter" i]:visible, input[placeholder*="filter" i]:visible';

async function searchBox(page: Page): Promise<Locator> {
  const box = page.locator(SEARCH).first();
  if ((await box.count()) === 0) throw new InconclusiveError('Not evaluated: the page has no search or filter box over its list.');
  return box;
}

async function apply(page: Page, box: Locator, text: string): Promise<string[]> {
  await box.fill(text);
  // A box inside a form is submitted with Enter; one that filters as it is typed into has already done so.
  const inForm = await box.evaluate(el => !!(el as HTMLInputElement).form);
  if (inForm) await Promise.all([page.waitForLoadState('load').catch(() => undefined), box.press('Enter')]);
  await page.waitForTimeout(600);
  await settlePage(page);
  return readRows(page);
}

/** A word from a row that is not in every row, so filtering by it narrows the list. */
export function narrowingWord(rows: string[]): string | null {
  const words = (r: string) => new Set(r.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 4 && !/^\d+$/.test(w)));
  for (const row of rows) for (const w of words(row)) if (rows.some(r => !words(r).has(w))) return w;
  return null;
}

// ---------------------------------------------------------------------------------------
// FUN-043: clearing a filter brings every row back
// ---------------------------------------------------------------------------------------

export async function assertFilterClears(page: Page): Promise<string> {
  await refuseNonHtml(page);
  const box = await searchBox(page);
  const all = await readRows(page);
  if (all.length < 2) throw new InconclusiveError('Not evaluated: the list shows fewer than two rows to filter.');
  const word = narrowingWord(all);
  if (!word) throw new InconclusiveError('Not evaluated: no word appears in some rows and not others, so no filter would narrow the list.');
  const filtered = await apply(page, await searchBox(page), word);
  if (filtered.length >= all.length) throw new InconclusiveError(`Not evaluated: filtering by "${word}" did not narrow the list (${all.length} rows before, ${filtered.length} after), so clearing it proves nothing.`);
  const cleared = await apply(page, await searchBox(page).catch(() => box), '');
  if (cleared.length !== all.length) throw new OracleError(`Clearing the filter "${word}" left ${cleared.length} rows where the list showed ${all.length} before it was filtered: ${cleared.length < all.length ? 'rows stay hidden after the filter is gone' : 'rows were added'}.`);
  return `Filtering by "${word}" showed ${filtered.length} of ${all.length} rows, and clearing it brought all ${all.length} back.`;
}

// ---------------------------------------------------------------------------------------
// LOC-013: a search finds a word whether or not its accents are typed
// ---------------------------------------------------------------------------------------

const strip = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '');

export async function assertSearchIgnoresAccents(page: Page): Promise<string> {
  await refuseNonHtml(page);
  await searchBox(page);
  const all = await readRows(page);
  const word = all.flatMap(r => r.split(/[^\p{L}]+/u)).find(w => w.length >= 4 && strip(w) !== w);
  if (!word) throw new InconclusiveError('Not evaluated: no row holds a word with an accent to search for.');
  const withAccents = await apply(page, await searchBox(page), word);
  if (withAccents.length === 0) throw new InconclusiveError(`Not evaluated: searching for "${word}" as written found nothing, so the search does not match words in rows.`);
  const without = await apply(page, await searchBox(page), strip(word));
  await apply(page, await searchBox(page), '');
  if (without.length === 0) throw new OracleError(`Searching for "${strip(word)}" found nothing, though "${word}" finds ${withAccents.length} row(s): a person who types without accents, as most keyboards make easiest, does not find the record.`);
  return `"${strip(word)}" found ${without.length} row(s), as "${word}" found ${withAccents.length}.`;
}

// ---------------------------------------------------------------------------------------
// FUN-046: a larger page size holds through sorting
// ---------------------------------------------------------------------------------------

const PAGE_SIZE = 'select[name*="size" i]:visible, select[name*="per" i]:visible, select[name*="limit" i]:visible, select[aria-label*="per page" i]:visible, select[aria-label*="page size" i]:visible, select[aria-label*="rows" i]:visible';

function pagePosition(text: string): { at: number; of: number } | null {
  const m = /page\s+(\d+)\s+(?:of|\/)\s+(\d+)/i.exec(text);
  return m ? { at: Number(m[1]), of: Number(m[2]) } : null;
}

export async function assertPageSizeHolds(page: Page): Promise<string> {
  await refuseNonHtml(page);
  const size = page.locator(PAGE_SIZE).first();
  if ((await size.count()) === 0) throw new InconclusiveError('Not evaluated: the list offers no page-size control.');
  const options = await size.evaluate(el => Array.from((el as HTMLSelectElement).options).map(o => o.value).filter(v => /^\d+$/.test(v)));
  const current = Number(await size.inputValue());
  const bigger = options.map(Number).filter(n => n > current).sort((a, b) => a - b)[0];
  if (!bigger) throw new InconclusiveError('Not evaluated: the page-size control offers nothing larger than the size shown.');
  const before = await readRows(page);
  await Promise.all([page.waitForLoadState('load').catch(() => undefined), size.selectOption(String(bigger))]);
  await page.waitForTimeout(600);
  await settlePage(page);
  const problems: string[] = [];
  const widened = await readRows(page);
  if (widened.length === 0) problems.push(`choosing ${bigger} rows a page left the list empty`);
  else if (widened.length < before.length) problems.push(`choosing ${bigger} rows a page showed ${widened.length}, fewer than the ${before.length} shown at ${current}`);
  else if (widened.length > bigger) problems.push(`choosing ${bigger} rows a page showed ${widened.length}`);
  // Sorting must keep the chosen size, and never land beyond the last page.
  const header = page.locator('table th[aria-sort] button, table th[aria-sort], table th button, table th a').first();
  if (problems.length === 0 && (await header.count()) > 0) {
    await Promise.all([page.waitForLoadState('load').catch(() => undefined), header.click({ timeout: 3000 }).catch(() => undefined)]);
    await page.waitForTimeout(600);
    await settlePage(page);
    const sorted = await readRows(page);
    const chosen = Number(await page.locator(PAGE_SIZE).first().inputValue().catch(() => '0'));
    if (sorted.length === 0) problems.push('sorting then left the list empty');
    else if (chosen !== bigger && sorted.length !== widened.length) problems.push(`sorting put the page size back to ${chosen || 'its default'} (${sorted.length} rows)`);
  }
  const position = pagePosition(await page.evaluate(() => document.body.innerText));
  if (position && position.at > position.of) problems.push(`the list says page ${position.at} of ${position.of}, a page that does not exist`);
  if (problems.length > 0) throw new OracleError(`Changing how many rows a page shows breaks the list: ${problems.join('; ')}.`);
  return `At ${bigger} rows a page the list showed ${widened.length} rows${position ? ` and page ${position.at} of ${position.of}` : ''}.`;
}

// ---------------------------------------------------------------------------------------
// FUN-047: a list keeps its filter and sort when a record is opened and left
// ---------------------------------------------------------------------------------------

async function listState(page: Page) {
  return page.evaluate((sel) => {
    const box = document.querySelector(sel.split(', ').map(s => s.replace(':visible', '')).join(', ')) as HTMLInputElement | null;
    const sorted = document.querySelector('th[aria-sort="ascending"], th[aria-sort="descending"]');
    return { filter: box?.value ?? '', sort: sorted ? `${(sorted as HTMLElement).innerText.trim()} ${sorted.getAttribute('aria-sort')}` : '', query: location.search };
  }, SEARCH);
}

export async function assertListStateKept(page: Page, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const all = await readRows(page);
  if (all.length < 2) throw new InconclusiveError('Not evaluated: the list shows fewer than two rows.');
  const box = page.locator(SEARCH).first();
  const word = narrowingWord(all);
  if ((await box.count()) > 0 && word) await apply(page, box, word);
  const header = page.locator('table th[aria-sort] button, table th[aria-sort]').first();
  if ((await header.count()) > 0) {
    await Promise.all([page.waitForLoadState('load').catch(() => undefined), header.click({ timeout: 3000 }).catch(() => undefined)]);
    await settlePage(page);
  }
  const set = await listState(page);
  if (!set.filter && !set.sort) throw new InconclusiveError('Not evaluated: the list could not be filtered or sorted (no search box with a narrowing word, and no header with aria-sort).');
  const rowsSet = await readRows(page);
  // The first row a person can see: a filtered list may keep its hidden rows in the document.
  const link = page.locator('table tbody tr a[href]:visible, [role=list] a[href]:visible, ul.results a[href]:visible').first();
  if ((await link.count()) === 0) throw new InconclusiveError('Not evaluated: no row links to a record.');
  const listAddress = page.url();
  await Promise.all([page.waitForLoadState('load', { timeout: timeoutMs }).catch(() => undefined), link.click({ timeout: 3000 })]);
  await settlePage(page);
  if (page.url() === listAddress) throw new InconclusiveError('Not evaluated: opening the first row did not leave the list.');
  await page.goBack({ waitUntil: 'load', timeout: timeoutMs }).catch(() => undefined);
  await settlePage(page);
  await page.waitForTimeout(400);
  const back = await listState(page);
  const rowsBack = await readRows(page);
  const lost: string[] = [];
  // A box that comes back holding the word over an unfiltered list is as lost as an empty one: the
  // browser restores what was typed, and only the application can restore what it did with it.
  if (set.filter && (back.filter !== set.filter || rowsBack.join('\u0000') !== rowsSet.join('\u0000'))) lost.push(`the filter "${set.filter}" (the box now holds "${back.filter}", and the list shows ${rowsBack.length} rows where it showed ${rowsSet.length})`);
  if (set.sort && back.sort !== set.sort) lost.push(`the sort by ${set.sort} (now ${back.sort || 'unsorted'})`);
  if (lost.length > 0) throw new OracleError(`After opening a record and pressing Back, the list lost ${lost.join(' and ')}. A person working down a filtered list has to set it up again for every record.`);
  return `After opening a record and pressing Back, the list kept ${[set.filter && `the filter "${set.filter}"`, set.sort && `the sort by ${set.sort}`].filter(Boolean).join(' and ')}.`;
}

// ---------------------------------------------------------------------------------------
// UIV-022: a cell holds what it shows
// ---------------------------------------------------------------------------------------

export async function assertCellsHoldText(page: Page): Promise<string> {
  await refuseNonHtml(page);
  const result = await page.evaluate(() => {
    const cells = Array.from(document.querySelectorAll('td, [role=cell], [role=gridcell]')).filter(c => (c as HTMLElement).offsetParent !== null) as HTMLElement[];
    const spilling: string[] = [];
    for (const cell of cells) {
      const text = cell.innerText.trim();
      if (!text) continue;
      const style = getComputedStyle(cell);
      // Text cut with an ellipsis, or a cell that scrolls, is a choice; text drawn over the next cell is not.
      if (style.textOverflow === 'ellipsis' || /auto|scroll|hidden/.test(style.overflowX)) continue;
      const box = cell.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(cell);
      const ink = range.getBoundingClientRect();
      if (ink.right > box.right + 2 || ink.left < box.left - 2) spilling.push(`"${text.slice(0, 40)}" (${Math.round(ink.width)}px of text in a ${Math.round(box.width)}px cell)`);
    }
    return { count: cells.length, spilling };
  });
  if (result.count === 0) throw new InconclusiveError('Not evaluated: the page has no table cells.');
  if (result.spilling.length > 0) throw new OracleError(`${result.spilling.length} table cell(s) draw their text over the next: ${result.spilling.slice(0, 5).join('; ')}. A long name or number is unreadable where it overlaps.`);
  return `All ${result.count} cells hold their text.`;
}
