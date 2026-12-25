import type { Page, Request } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { path, press } from './created-record-oracle.js';

/**
 * CMP-009: personal data typed into a form must not leave for analytics, tag managers, error
 * reporters or logs: not in an address, not in a request body. The browser sees every request
 * the page makes, so the test types recognisable synthetic data, submits, opens one more screen
 * (many trackers fire on the next page view), and reads everything that went out.
 *
 * Watched: every request to another host, and requests to this application's own host whose
 * address names collection (analytics, tracking, beacons, logs, error reports). The application's
 * own form submission is where the data is meant to go and is not watched. Server logs are not
 * read: they are not visible from the browser.
 */
export interface LeakDescriptor { screen: string; fields: string[]; press: string; then?: string }

const COLLECTION = /\/(collect|track|tracking|analytics|beacon|events?|log|logs|telemetry|metrics|sentry|errors?|rum|pixel|gtm|ga)(\/|\?|$|\.)/i;

export function syntheticFor(field: string, tag: string): string {
  if (/e-?mail/i.test(field)) return `qanxt.${tag}@example.test`;
  if (/phone|mobile|tel/i.test(field)) return `07700900${tag.replace(/\D/g, '').padEnd(3, '0').slice(0, 3)}`;
  if (/post\s*code|zip/i.test(field)) return 'SW1A 1AA';
  return `Qanxt${tag}`;
}

const decodeAll = (s: string) => { let out = s; for (let i = 0; i < 2; i++) { try { out = decodeURIComponent(out.replace(/\+/g, ' ')); } catch { break; } } return out; };

export async function assertNoPersonalDataLeaks(page: Page, value: string | undefined, timeoutMs: number, allowDestructive: boolean): Promise<void> {
  let d: LeakDescriptor;
  try { d = JSON.parse(value ?? '') as LeakDescriptor; } catch { throw new InconclusiveError('The step does not say which form carries personal data.'); }
  if (!allowDestructive) throw new InconclusiveError('Not evaluated: this test submits a form, and the run does not allow changes that cannot be undone. Allow destructive actions for a test environment to run it.');
  const origin = new URL(d.screen).origin;
  const tag = Math.random().toString(36).slice(2, 8);
  const typed = d.fields.map(field => ({ field, value: syntheticFor(field, tag) }));
  const outgoing: Array<{ to: string; text: string }> = [];
  const listener = (r: Request) => {
    const url = r.url();
    if (!/^https?:/.test(url)) return;
    const mine = new URL(url).origin === origin;
    if (mine && !COLLECTION.test(new URL(url).pathname)) return;
    outgoing.push({ to: mine ? `${path(url)} (this application's collection address)` : new URL(url).host, text: decodeAll(url) + '\n' + decodeAll(r.postData() ?? '') });
  };
  page.context().on('request', listener);
  try {
    await page.goto(d.screen, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await settlePage(page);
    for (const t of typed) {
      const box = page.getByLabel(t.field, { exact: true }).first();
      if (await box.count() === 0) throw new InconclusiveError(`Not evaluated: no field on ${path(d.screen)} is labelled "${t.field}".`);
      await box.fill(t.value, { timeout: timeoutMs });
      await box.blur().catch(() => undefined);
    }
    await press(page, d.press, timeoutMs);
    await page.waitForTimeout(1500);
    if (d.then) { await page.goto(d.then, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => undefined); await settlePage(page); await page.waitForTimeout(1000); }
  } finally {
    page.context().off('request', listener);
  }
  const leaks: string[] = [];
  for (const t of typed) {
    const needles = [t.value, t.value.toLowerCase(), t.value.replace(/\s/g, '')];
    const where = [...new Set(outgoing.filter(o => needles.some(n => o.text.includes(n))).map(o => o.to))];
    if (where.length > 0) leaks.push(`${t.field} (${t.value}) was sent to ${where.join(', ')}`);
  }
  if (leaks.length > 0) {
    throw new OracleError(`Personal data typed into ${path(d.screen)} left for collection: ${leaks.join('; ')}. Analytics, tag managers and error reports must not receive what a person types.`);
  }
}
