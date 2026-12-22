import type { Browser, Page } from 'playwright';
import { InconclusiveError, OracleError } from './form-oracles.js';
import { findBrokenValues, readSamples, type BrokenValue } from './broken-values-oracle.js';

/**
 * Does the page still work for a person whose browser is set to another language, region and
 * time zone (LOC-009)?
 *
 * Whether 03/04/2026 or 4 March 2026 is the right way to show a date is the owner's decision,
 * so that is not judged. What is judged is what no owner wants: a page that reads fine in the
 * browser's default locale and, in another one, prints "Invalid Date" or NaN (a date or number
 * parsed back from text written in one locale's format) or throws from its own script.
 *
 * Each locale is read in a separate context carrying the same session, so the only difference
 * from the default reading is the locale and the time zone. A value or an error is reported
 * only when the default reading of the same page does not show it: a page already broken for
 * everyone is the broken-values check's to report, not this one's. The dates each locale shows
 * are recorded with the verdict for a person to review, because that part needs the owner.
 */

export interface LocaleSetting { locale: string; timezoneId: string }

/** Four settings that differ in every way that breaks code: day/month order, the decimal
 *  comma, a non-Latin script, and offsets either side of UTC including a half hour. */
export const LOCALES: LocaleSetting[] = [
  { locale: 'en-US', timezoneId: 'America/Los_Angeles' },
  { locale: 'de-DE', timezoneId: 'Europe/Berlin' },
  { locale: 'ja-JP', timezoneId: 'Asia/Tokyo' },
  { locale: 'hi-IN', timezoneId: 'Asia/Kolkata' }
];

export interface LocaleReading {
  setting: LocaleSetting;
  url: string;
  signInShown: boolean;
  broken: BrokenValue[];
  errors: string[];
  dates: string[];
}

const DATE_LIKE = /\b(?:\d{1,4}[/.\-]\d{1,2}[/.\-]\d{1,4}|\d{1,2}\s+[A-Za-zÀ-ÿ]{3,}\.?\s+\d{4}|[A-Za-zÀ-ÿ]{3,}\.?\s+\d{1,2},?\s+\d{4}|\d{4}年\d{1,2}月\d{1,2}日)/g;

/** The date-like strings on a page, for the person reviewing how each locale shows them. */
export function datesIn(texts: string[]): string[] {
  const seen = new Set<string>();
  for (const text of texts) for (const m of text.matchAll(DATE_LIKE)) if (seen.size < 6) seen.add(m[0].trim());
  return [...seen];
}

/**
 * What a locale introduced. Only values and errors the default reading does not have count,
 * and an error is compared by its message alone, because a stack trace carries line numbers
 * that are the same and addresses that need not be.
 */
export function introducedBy(baseline: { broken: BrokenValue[]; errors: string[] }, reading: { broken: BrokenValue[]; errors: string[] }) {
  const knownValues = new Set(baseline.broken.map(b => b.shown));
  const knownErrors = new Set(baseline.errors);
  return {
    broken: reading.broken.filter(b => !knownValues.has(b.shown)),
    errors: reading.errors.filter(e => !knownErrors.has(e))
  };
}

async function read(browser: Browser, page: Page, setting: LocaleSetting | null, timeoutMs: number): Promise<LocaleReading> {
  const viewport = page.viewportSize() ?? { width: 1280, height: 800 };
  const context = await browser.newContext({
    viewport,
    storageState: await page.context().storageState(),
    ...(setting ? { locale: setting.locale, timezoneId: setting.timezoneId } : {})
  });
  try {
    const other = await context.newPage();
    const errors: string[] = [];
    other.on('pageerror', error => { if (errors.length < 10) errors.push(String(error.message ?? error).slice(0, 200)); });
    await other.goto(page.url(), { waitUntil: 'load', timeout: timeoutMs });
    await other.waitForTimeout(800);
    const first = findBrokenValues(await readSamples(other));
    await other.waitForTimeout(700);
    const again = new Set(findBrokenValues(await readSamples(other)).map(b => `${b.where}|${b.shown}`));
    const texts = (await readSamples(other)).map(s => s.text);
    return {
      setting: setting ?? { locale: 'default', timezoneId: 'default' },
      url: other.url(),
      signInShown: await other.locator('input[type="password"]:visible').count() > 0,
      broken: first.filter(b => again.has(`${b.where}|${b.shown}`)),
      errors,
      dates: datesIn(texts)
    };
  } finally {
    await context.close().catch(() => undefined);
  }
}

export async function assertWorksInEveryLocale(page: Page, timeoutMs: number, settings: LocaleSetting[] = LOCALES): Promise<string> {
  const browser = page.context().browser();
  if (!browser) throw new InconclusiveError('This page has no browser that can open a second context, so it could not be read in other locales.');

  // The control: the same page, opened the same way, with nothing changed but the locale.
  // Reading the page the test is already on would compare a page that has been used with
  // pages that have just loaded.
  const signInHere = await page.locator('input[type="password"]:visible').count() > 0;
  const baseline = await read(browser, page, null, timeoutMs);
  // Every reading opens a new context, so if the session does not travel, all of them land on
  // the sign-in screen, agree with each other and pass. The default reading is held against the
  // page the test is actually on.
  if (baseline.signInShown !== signInHere || new URL(baseline.url).pathname !== new URL(page.url()).pathname) {
    throw new InconclusiveError(
      `The page could not be opened again with the same session (a fresh context ${baseline.signInShown && !signInHere ? 'showed a sign-in form' : `went to ${new URL(baseline.url).pathname}`}), `
      + 'so whether it works in other locales was not established. A session held in the page rather than in cookies cannot be carried to a second context.');
  }
  const readings: LocaleReading[] = [];
  for (const setting of settings) readings.push(await read(browser, page, setting, timeoutMs));

  const lost = readings.filter(r => r.signInShown !== baseline.signInShown || new URL(r.url).pathname !== new URL(baseline.url).pathname);
  if (lost.length === readings.length) {
    const first = lost[0]!;
    throw new InconclusiveError(`In every other locale the page ${first.signInShown ? 'showed a sign-in form' : `went to ${new URL(first.url).pathname}`} where the default reading did not, so the pages compared would not be the same page.`);
  }

  const faults: string[] = [];
  for (const r of readings) {
    if (lost.includes(r)) continue;
    const added = introducedBy(baseline, r);
    const where = `${r.setting.locale} (${r.setting.timezoneId})`;
    for (const b of added.broken.slice(0, 3)) faults.push(`in ${where}, "${b.shown}" in ${b.where} (${b.kind})`);
    for (const e of added.errors.slice(0, 2)) faults.push(`in ${where}, the page's script failed: ${e}`);
  }

  const shown = [baseline, ...readings.filter(r => !lost.includes(r))]
    .filter(r => r.dates.length > 0)
    .map(r => `${r.setting.locale}: ${r.dates.slice(0, 3).join(', ')}`);
  const review = shown.length > 0 ? ` Dates as each locale shows them, for review: ${shown.join('; ')}.` : '';

  if (faults.length > 0) {
    throw new OracleError(
      `The page breaks in another locale: ${faults.slice(0, 6).join('; ')}. The default reading of the same page shows `
      + 'none of this, so the difference is the language, region and time zone and nothing else. The usual cause is a date '
      + 'or number written in one locale\'s format and parsed back as if it were another\'s.' + review);
  }
  const skipped = lost.length > 0 ? ` ${lost.map(r => r.setting.locale).join(', ')} could not be read with the session and say nothing.` : '';
  return `Read in ${readings.length - lost.length} locales besides the default with no value its code failed to produce and no script error.${skipped}${review}`;
}
