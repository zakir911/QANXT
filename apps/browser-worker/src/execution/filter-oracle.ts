import type { Page } from 'playwright';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * FUN-042: does each filter on a listing keep only the rows it names, alone and combined?
 *
 * Asked of select filters, because a choice from a list has an unambiguous answer: a row the
 * filter "Status: Open" keeps must not show another status in a cell of its own. A text
 * search can match fields the table does not show, so a row lacking the typed term is not
 * evidence, and that half is not asked.
 *
 * The filter is driven the way a person drives it: the option is chosen and the form's own
 * submit pressed, or, with no submit, the page is given the change to react to. Then it has to
 * be shown to have applied, by the address carrying the choice or the rows changing. A filter
 * that visibly did nothing reaches no verdict, because the mechanism this test did not find
 * (a button elsewhere, a debounce) is indistinguishable from a broken one.
 *
 * Verdicts are on whole cells. A row fails when one of its cells reads exactly as another
 * option of the same filter and none reads as the chosen one. A filter whose options appear
 * in no cell (the column is not displayed) reaches no verdict.
 */
export interface FilterQuestion { filters: string[] }

interface Option { value: string; label: string }

const IS_ALL = /^(all|any|every|-+|none|select|choose|show all|all \w+)$/i;

async function optionsOf(page: Page, name: string): Promise<Option[]> {
  return page.evaluate((field: string) => {
    const select = document.querySelector(`select[name="${CSS.escape(field)}"]`) as HTMLSelectElement | null;
    if (!select) return [];
    return Array.from(select.options).map(o => ({ value: o.value, label: (o.textContent ?? '').trim() }));
  }, name);
}

async function rowsOf(page: Page): Promise<string[][]> {
  return page.evaluate(() => Array.from(document.querySelectorAll('table tr'))
    .map(tr => Array.from(tr.querySelectorAll('td')).map(td => (td.textContent ?? '').replace(/\s+/g, ' ').trim()))
    .filter(cells => cells.length > 0));
}

async function apply(page: Page, choices: { name: string; value: string }[]): Promise<void> {
  for (const choice of choices) {
    await page.locator(`select[name="${choice.name}"]`).first().selectOption(choice.value);
  }
  const submitted = await page.evaluate((name: string) => {
    const select = document.querySelector(`select[name="${CSS.escape(name)}"]`) as HTMLSelectElement | null;
    const form = select?.form;
    if (!form) return false;
    const button = form.querySelector('button[type=submit], button:not([type]), input[type=submit]') as HTMLElement | null;
    if (!button) return false;
    button.click();
    return true;
  }, choices[0]!.name);
  if (submitted) await page.waitForLoadState('domcontentloaded').catch(() => undefined);
  await page.waitForTimeout(400);
  await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined);
}

const same = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;

export async function assertFiltersNarrow(page: Page, value: string | undefined): Promise<void> {
  let asked: FilterQuestion;
  try { asked = JSON.parse(value ?? '{}') as FilterQuestion; }
  catch { throw new OracleError('assertFiltersNarrow needs a JSON description of the filters to apply.'); }
  const start = page.url();
  const unfiltered = JSON.stringify(await rowsOf(page));

  const filters: { name: string; options: Option[] }[] = [];
  for (const name of asked.filters ?? []) {
    const options = (await optionsOf(page, name)).filter(o => o.value !== '' && o.label !== '' && !IS_ALL.test(o.label));
    // A rows-per-page or other numeric choice is not a filter on what the rows say.
    if (options.length >= 2 && !options.every(o => /^\d+$/.test(o.label))) filters.push({ name, options });
  }
  if (filters.length === 0) {
    throw new InconclusiveError('Not evaluated: no select filter with at least two named options was found on the page, so there was nothing to apply.');
  }

  const violations: string[] = [];
  let judged = 0;
  const notApplied: string[] = [];
  const unseen: string[] = [];

  const check = async (choices: { filter: { name: string; options: Option[] }; option: Option }[]) => {
    await page.goto(start, { waitUntil: 'domcontentloaded' });
    await apply(page, choices.map(c => ({ name: c.filter.name, value: c.option.value })));
    const rows = await rowsOf(page);
    const query = new URL(page.url()).searchParams;
    const said = choices.map(c => `${c.filter.name} = "${c.option.label}"`).join(' and ');
    const applied = choices.every(c => query.get(c.filter.name) === c.option.value) || JSON.stringify(rows) !== unfiltered;
    if (!applied) { notApplied.push(said); return; }
    let anyShown = false;
    for (const row of rows) {
      for (const { filter, option } of choices) {
        const others = filter.options.filter(o => o.value !== option.value).map(o => o.label);
        const shows = row.some(cell => same(cell, option.label));
        const wrong = row.find(cell => others.some(label => same(cell, label)));
        if (shows || wrong) anyShown = true;
        if (wrong && !shows) violations.push(`with ${said}, a row shows "${wrong}" (${row.slice(0, 4).join(' | ')})`);
      }
    }
    if (anyShown || rows.length === 0) judged++; else unseen.push(said);
  };

  for (const filter of filters) {
    for (const option of filter.options.slice(0, 3)) await check([{ filter, option }]);
  }
  if (filters.length >= 2) await check([{ filter: filters[0]!, option: filters[0]!.options[0]! }, { filter: filters[1]!, option: filters[1]!.options[0]! }]);

  if (violations.length > 0) {
    throw new OracleError(`A filter kept rows it excludes: ${violations.slice(0, 4).join('; ')}${violations.length > 4 ? `; and ${violations.length - 4} more` : ''}. `
      + 'Each named cell reads exactly as another option of that filter.');
  }
  if (judged === 0) {
    throw new InconclusiveError('Not evaluated: '
      + (notApplied.length > 0 ? `choosing ${notApplied[0]} changed neither the address nor the rows, so the filter may need a control this test did not find. ` : '')
      + (unseen.length > 0 ? `No cell reads as any option of ${unseen[0]}, so the column it filters is not displayed. ` : '')
      + 'Apply the filter by hand and check the rows.');
  }
}
