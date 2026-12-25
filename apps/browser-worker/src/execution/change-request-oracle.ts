import type { Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { fill, path, press } from './created-record-oracle.js';

/**
 * SAN-002: a new or changed feature, given valid data, produces the behaviour its change request
 * expects. The owner writes the request's reference, the screen, the valid values, the control and
 * the text that must appear afterwards: on the screen the application moves to, or on a named one.
 *
 * Each expected text must be absent before the submission (read on the screen it is expected on);
 * a text that was already there proves nothing about the change, and the test says so rather than
 * passing.
 */
export interface ChangeDescriptor { ref: string; screen: string; with: Array<{ field: string; value: string }>; press: string; shows: string[]; on?: string }

const text = (page: Page) => page.evaluate(() => document.body?.innerText ?? '').catch(() => '');

export async function assertChangeBehaves(page: Page, value: string | undefined, timeoutMs: number, allowDestructive: boolean): Promise<void> {
  let d: ChangeDescriptor;
  try { d = JSON.parse(value ?? '') as ChangeDescriptor; } catch { throw new InconclusiveError('The step does not say which change to try.'); }
  if (!allowDestructive) throw new InconclusiveError(`Not evaluated: trying ${d.ref} submits a form, and the run does not allow changes that cannot be undone. Allow destructive actions for a test environment to run it.`);
  const open = async (address: string) => { await page.goto(address, { waitUntil: 'domcontentloaded', timeout: timeoutMs }); await settlePage(page); };

  await open(d.on ?? d.screen);
  const before = await text(page);
  const already = d.shows.filter(s => before.includes(s));
  if (already.length > 0) throw new InconclusiveError(`Not evaluated: ${path(d.on ?? d.screen)} already shows ${already.map(s => `"${s}"`).join(', ')} before ${d.ref} is tried, so seeing it afterwards would prove nothing. Expect a text the change itself produces.`);

  if (d.on) await open(d.screen);
  for (const pair of d.with) await fill(page, pair.field, pair.value, timeoutMs);
  const status = await press(page, d.press, timeoutMs);
  if (status >= 400) throw new OracleError(`${d.ref}: valid data on ${path(d.screen)} (${d.with.map(p => `${p.field} = ${p.value}`).join(', ')}) was answered HTTP ${status} after "${d.press}".`);
  const landed = page.url();
  if (d.on) await open(d.on);
  const after = await text(page);
  const missing = d.shows.filter(s => !after.includes(s));
  if (missing.length > 0) {
    throw new OracleError(`${d.ref}: after valid data on ${path(d.screen)} and "${d.press}", ${path(d.on ?? landed)} does not show ${missing.map(s => `"${s}"`).join(', ')}, which the change request expects.`);
  }
}
