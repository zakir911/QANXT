import type { Browser, Page } from 'playwright';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * FUN-052, DAT-004: does a saved date or time read back correctly in other time zones?
 *
 * The record the application moved to after the save is opened in three fresh windows, each with
 * the session and the locale of the test's own window and a different time zone: the one the
 * value was saved from, Los Angeles (behind UTC, with daylight saving) and Kolkata (ahead, by a
 * half hour). Nothing else differs, so what changes between the readings is the time zone.
 *
 * - A date has no time zone. It must be the same day in every reading. A day earlier in
 *   Los Angeles is a date parsed as midnight UTC and shown in local time.
 * - A date and time may be kept as the wall-clock time typed, or as an instant converted for
 *   whoever is looking. Both are correct designs. Either the typed time or the instant converted
 *   with the offset in force on that date is accepted. Anything else fails, including a fixed
 *   winter offset on a date after the daylight-saving change.
 *
 * When the reading in the saving zone does not show the value, the page does not show the record,
 * and nothing is claimed.
 */

export interface TimeValue { label: string; entered: string; kind: 'date' | 'datetime' }

export const VIEWING_ZONES = ['America/Los_Angeles', 'Asia/Kolkata'] as const;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The ways a page commonly writes a calendar day, as patterns that do not match inside a longer number. */
export function dayPatterns(y: number, m: number, d: number): RegExp[] {
  const mm = String(m).padStart(2, '0'); const dd = String(d).padStart(2, '0');
  const name = MONTHS[m - 1]!; const short = name.slice(0, 3);
  const edge = (s: string) => new RegExp(`(?<![\\d])${s}(?![\\d])`, 'i');
  return [
    edge(`${y}-${mm}-${dd}`), edge(`${y}/${mm}/${dd}`),
    edge(`0?${m}/0?${d}/${y}`), edge(`0?${d}/0?${m}/${y}`), edge(`0?${d}\\.0?${m}\\.${y}`),
    edge(`${d}(?:st|nd|rd|th)?\\s+(?:${name}|${short}\\.?)\\s+${y}`),
    edge(`(?:${name}|${short}\\.?)\\s+${d}(?:st|nd|rd|th)?,?\\s+${y}`),
    edge(`${y}年${m}月${d}日`)
  ];
}

/** A time of day written as 24-hour, or as 12-hour with or without its am/pm. */
export function timePattern(h: number, min: number): RegExp {
  const mm = String(min).padStart(2, '0');
  const twelve = h % 12 === 0 ? 12 : h % 12;
  const meridiem = h < 12 ? 'a\\.?m\\.?' : 'p\\.?m\\.?';
  const other = h < 12 ? 'p\\.?m\\.?' : 'a\\.?m\\.?';
  return new RegExp(`(?<![\\d:])(?:${String(h).padStart(2, '0')}|${h}):${mm}(?::\\d{2})?(?!\\d)(?!\\s*(?:${other}))|(?<![\\d:])0?${twelve}:${mm}(?::\\d{2})?\\s*(?:${meridiem})`, 'i');
}

/** Minutes a zone is ahead of UTC at an instant. */
export function offsetMinutes(zone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
    .formatToParts(at).reduce<Record<string, number>>((acc, p) => { if (p.type !== 'literal') acc[p.type] = Number(p.value); return acc; }, {});
  const asUtc = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour! % 24, parts.minute!);
  return Math.round((asUtc - at.getTime()) / 60000);
}

/** The wall-clock reading in `zone` of a time typed as wall-clock in `from`. */
export function convert(entered: string, from: string, zone: string): { y: number; m: number; d: number; h: number; min: number } {
  const [date, time] = entered.split('T');
  const [y, m, d] = date!.split('-').map(Number) as [number, number, number];
  const [h, min] = time!.split(':').map(Number) as [number, number];
  // Typed wall-clock time in `from` to an instant: guess, then correct by the offset there.
  let instant = Date.UTC(y, m - 1, d, h, min);
  instant -= offsetMinutes(from, new Date(instant)) * 60000;
  instant = Date.UTC(y, m - 1, d, h, min) - offsetMinutes(from, new Date(instant)) * 60000;
  const shown = new Date(instant + offsetMinutes(zone, new Date(instant)) * 60000);
  return { y: shown.getUTCFullYear(), m: shown.getUTCMonth() + 1, d: shown.getUTCDate(), h: shown.getUTCHours(), min: shown.getUTCMinutes() };
}

const has = (text: string, patterns: RegExp[]) => patterns.some(p => p.test(text));

export interface ZoneReading { zone: string; text: string }

/** The verdict from three readings, without a browser. Returns null for a pass. */
export function judge(value: TimeValue, savedIn: string, readings: ZoneReading[]): { fail?: string; inconclusive?: string } | null {
  const home = readings.find(r => r.zone === savedIn);
  if (!home) return { inconclusive: 'Not evaluated: the record was not read in the time zone it was saved from.' };
  const [date] = value.entered.split('T');
  const [y, m, d] = date!.split('-').map(Number) as [number, number, number];

  if (value.kind === 'date') {
    const day = dayPatterns(y, m, d);
    if (!has(home.text, day)) return { inconclusive: `Not evaluated: the page the application moved to does not show ${value.label} (${value.entered}), so it does not show the record.` };
    const wrong: string[] = [];
    for (const r of readings.filter(r => r.zone !== savedIn)) {
      if (has(r.text, day)) continue;
      const before = new Date(Date.UTC(y, m - 1, d - 1)); const after = new Date(Date.UTC(y, m - 1, d + 1));
      const shifted = has(r.text, dayPatterns(before.getUTCFullYear(), before.getUTCMonth() + 1, before.getUTCDate())) ? 'a day earlier'
        : has(r.text, dayPatterns(after.getUTCFullYear(), after.getUTCMonth() + 1, after.getUTCDate())) ? 'a day later' : 'not at all';
      wrong.push(`in ${r.zone} it shows ${shifted}`);
    }
    if (wrong.length === 0) return null;
    return { fail: `${value.label} was saved as ${value.entered} and reads back as that day in ${savedIn}, but ${wrong.join(' and ')}. `
      + 'A date has no time zone; it was turned into midnight in one zone and shown in another.' };
  }

  const [h, min] = value.entered.split('T')[1]!.split(':').map(Number) as [number, number];
  const typed = timePattern(h, min);
  if (!has(home.text, [typed]) || !has(home.text, dayPatterns(y, m, d)))
    return { inconclusive: `Not evaluated: the page the application moved to does not show ${value.label} (${value.entered.replace('T', ' ')}) in ${savedIn}, so it does not show the record.` };
  const wrong: string[] = [];
  for (const r of readings.filter(r => r.zone !== savedIn)) {
    const wall = has(r.text, [typed]) && has(r.text, dayPatterns(y, m, d));
    const c = convert(value.entered, savedIn, r.zone);
    const instant = has(r.text, [timePattern(c.h, c.min)]) && has(r.text, dayPatterns(c.y, c.m, c.d));
    if (wall || instant) continue;
    const expected = `${c.y}-${String(c.m).padStart(2, '0')}-${String(c.d).padStart(2, '0')} ${String(c.h).padStart(2, '0')}:${String(c.min).padStart(2, '0')}`;
    wrong.push(`in ${r.zone} it shows neither ${value.entered.replace('T', ' ')} as typed nor ${expected}, the same moment there`);
  }
  if (wrong.length === 0) return null;
  return { fail: `${value.label} was saved as ${value.entered.replace('T', ' ')} from ${savedIn}, but ${wrong.join(' and ')}. `
    + 'The time was converted with the wrong offset (a fixed one across daylight saving, the wrong direction, or twice).' };
}

export async function assertTimeSurvivesTimeZones(page: Page, value: string | undefined, timeoutMs: number): Promise<void> {
  let asked: TimeValue;
  try { asked = JSON.parse(value ?? '') as TimeValue; } catch { throw new OracleError('assertTimeSurvivesTimeZones needs the field, the value typed and its kind.'); }
  if (!asked?.entered || (asked.kind !== 'date' && asked.kind !== 'datetime') || (asked.kind === 'datetime' && !asked.entered.includes('T')))
    throw new OracleError('assertTimeSurvivesTimeZones needs the field, the value typed and its kind.');
  const browser: Browser | null = page.context().browser();
  if (!browser) throw new InconclusiveError('Not evaluated: no browser to open other time zones in.');
  const savedIn = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const locale = await page.evaluate(() => navigator.language);
  const state = await page.context().storageState();
  const readings: ZoneReading[] = [];
  for (const zone of [savedIn, ...VIEWING_ZONES.filter(z => z !== savedIn)]) {
    const context = await browser.newContext({ storageState: state, timezoneId: zone, locale, viewport: page.viewportSize() ?? undefined });
    try {
      const other = await context.newPage();
      await other.goto(page.url(), { waitUntil: 'load', timeout: timeoutMs });
      await other.waitForTimeout(500);
      readings.push({ zone, text: await other.evaluate(() => document.body?.innerText ?? '') });
    } finally { await context.close(); }
  }
  const verdict = judge(asked, savedIn, readings);
  if (verdict?.fail) throw new OracleError(verdict.fail);
  if (verdict?.inconclusive) throw new InconclusiveError(verdict.inconclusive);
}
