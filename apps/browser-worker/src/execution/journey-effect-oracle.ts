import type { Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { namedValuesFrom, normaliseName, readNamedValues } from './business-rules-page.js';
import { create, fill, marker, path, press, type CreateDescriptor } from './created-record-oracle.js';

/**
 * E2E-009: a journey's result checked against the rule, on another screen. A payment of 10 must
 * move the balance by -10, whatever the confirmation message says.
 * E2E-008 / DAT-009: a submission forced to fail part-way (the owner states the value that makes
 * a later step refuse it) must leave what came before as it was: the figure unchanged, and no
 * part of the record anywhere.
 *
 * Another test or a background job may move the same figure, so a wrong reading is taken again
 * from a fresh start before it counts: a defect reproduces, a coincidence does not.
 */
export interface EffectDescriptor extends CreateDescriptor { figure: string; on: string; by?: number; refused?: boolean; nothingOn?: string[] }

async function figure(page: Page, d: EffectDescriptor, timeoutMs: number): Promise<number> {
  const response = await page.goto(d.on, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => null);
  await settlePage(page);
  if (!response || response.status() >= 400) throw new InconclusiveError(`Not evaluated: ${path(d.on)} does not open (${response?.status() ?? 'no answer'}), so ${d.figure} cannot be read.`);
  const read = namedValuesFrom(await readNamedValues(page));
  const name = normaliseName(d.figure);
  if (read.ambiguous.includes(name)) throw new InconclusiveError(`Not evaluated: ${path(d.on)} shows two different figures called "${d.figure}".`);
  const value = read.values.get(name);
  if (value === undefined) throw new InconclusiveError(`Not evaluated: ${path(d.on)} shows no figure called "${d.figure}". It shows: ${[...read.values.keys()].slice(0, 12).join(', ') || 'none'}.`);
  return value;
}

const round = (n: number) => Math.round(n * 100) / 100;
const close = (a: number, b: number) => Math.abs(a - b) < 0.005;

/** Submits the record without requiring it to be saved; reports whether it was. */
async function submit(page: Page, d: EffectDescriptor, mark: string, timeoutMs: number): Promise<{ status: number; accepted: boolean }> {
  await page.goto(d.create, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  await settlePage(page);
  await fill(page, d.field, mark, timeoutMs);
  for (const extra of d.with ?? []) await fill(page, extra.field, extra.value, timeoutMs);
  const status = await press(page, d.press, timeoutMs);
  const body = await page.evaluate(() => document.body?.innerText ?? '');
  const stayed = path(page.url()) === path(d.create);
  // Accepted: answered below 400 and moved on to a screen showing the record. A form shown again
  // with what was typed in it is the ordinary way a server-rendered application refuses.
  return { status, accepted: status < 400 && !stayed && body.includes(mark) };
}

async function traces(page: Page, screens: string[], mark: string, timeoutMs: number): Promise<string[]> {
  const found: string[] = [];
  for (const screen of screens) {
    await page.goto(screen, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => null);
    await settlePage(page);
    if ((await page.evaluate(() => document.body?.innerText ?? '')).includes(mark)) found.push(path(screen));
  }
  return found;
}

export async function assertJourneyEffect(page: Page, value: string | undefined, timeoutMs: number, allowDestructive: boolean): Promise<void> {
  let d: EffectDescriptor;
  try { d = JSON.parse(value ?? '') as EffectDescriptor; } catch { throw new InconclusiveError('The step does not say what to submit or which figure to read.'); }
  if (!allowDestructive) throw new InconclusiveError('Not evaluated: this test submits a record, and the run does not allow changes that cannot be undone. Allow destructive actions for a test environment to run it.');
  const readings: string[] = [];

  for (let attempt = 1; attempt <= 2; attempt++) {
    const before = await figure(page, d, timeoutMs);
    const mark = marker();
    if (d.refused) {
      const sent = await submit(page, d, mark, timeoutMs);
      if (sent.status >= 500) throw new OracleError(`The submission on ${path(d.create)} that should be refused part-way answered HTTP ${sent.status}.`);
      if (sent.accepted) throw new InconclusiveError(`Not evaluated: the submission on ${path(d.create)} was accepted, so no failure was forced. Check the value the line gives for the step that should refuse it.`);
      const after = await figure(page, d, timeoutMs);
      const left = await traces(page, [d.on, ...(d.nothingOn ?? [])], mark, timeoutMs);
      if (close(after, before) && left.length === 0) return;
      readings.push(`${d.figure} ${before} → ${after}${left.length ? `, and ${mark} shows on ${left.join(', ')}` : ''}`);
    } else {
      await create(page, d, mark, timeoutMs);
      const after = await figure(page, d, timeoutMs);
      if (close(round(after - before), d.by ?? 0)) return;
      readings.push(`${before} → ${after}, a change of ${round(after - before)}`);
    }
  }
  if (d.refused) {
    throw new OracleError(`A submission on ${path(d.create)} was refused, but not cleanly: ${readings.join('; then again, ')}. What came before the failing step must be left as it was.`);
  }
  throw new OracleError(`After a submission on ${path(d.create)}, ${d.figure} on ${path(d.on)} should change by ${d.by}; it went ${readings.join('; then again, ')}.`);
}
