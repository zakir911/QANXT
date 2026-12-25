import type { Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { create, marker, path, type CreateDescriptor } from './created-record-oracle.js';

/**
 * DAT-014: a record dated on a boundary is counted once, in the right period, by a report.
 *
 * The record is dated the last day of a month. Where the field takes a time as well, one record is
 * made at 23:59 and another at 00:00 on that day, which is where a report converting between time
 * zones moves a record into the next or the previous day. The report is then asked for that day,
 * the day before, the day after, and the three days together: the record must appear once in the
 * day and the span, and not at all in the neighbours.
 */
export interface DateBoundaryDescriptor extends CreateDescriptor { date: string; report: string }

const DAY = '2026-03-31', BEFORE = '2026-03-30', AFTER = '2026-04-01';

async function reportCount(page: Page, template: string, from: string, to: string, mark: string, timeoutMs: number): Promise<number> {
  const address = template.replace(/\{from\}/g, from).replace(/\{to\}/g, to);
  const response = await page.goto(address, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => null);
  await settlePage(page);
  const status = response?.status() ?? 0;
  if (status >= 500) throw new OracleError(`The report ${path(address)} answered HTTP ${status}.`);
  if (status === 0 || status >= 400) throw new InconclusiveError(`Not evaluated: the report ${path(address)} does not open (${status || 'no answer'}).`);
  return (await page.evaluate(() => document.body?.innerText ?? '')).split(mark).length - 1;
}

export async function assertDateBoundaryCounted(page: Page, value: string | undefined, timeoutMs: number, allowDestructive: boolean): Promise<void> {
  let d: DateBoundaryDescriptor;
  try { d = JSON.parse(value ?? '') as DateBoundaryDescriptor; } catch { throw new InconclusiveError('The step does not say how to create a dated record or which report to read.'); }
  if (!allowDestructive) throw new InconclusiveError('Not evaluated: this test creates records, and the run does not allow changes that cannot be undone. Allow destructive actions for a test environment to run it.');
  if (!d.report.includes('{from}') || !d.report.includes('{to}')) throw new InconclusiveError('Not evaluated: the report address needs {from} and {to} where the dates go.');

  await page.goto(d.create, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  await settlePage(page);
  const box = page.getByLabel(d.date, { exact: true }).first();
  if (await box.count() === 0) throw new InconclusiveError(`Not evaluated: no field on ${path(d.create)} is labelled "${d.date}".`);
  const type = (await box.getAttribute('type'))?.toLowerCase() ?? 'text';
  const values = type === 'datetime-local' ? [`${DAY}T23:59`, `${DAY}T00:00`] : [DAY];

  const records: Array<{ mark: string; when: string }> = [];
  for (const when of values) {
    const mark = marker();
    await create(page, { ...d, with: [...(d.with ?? []), { field: d.date, value: when }] }, mark, timeoutMs);
    records.push({ mark, when: when.replace('T', ' ') });
  }

  const asks: Array<{ from: string; to: string; expect: number; said: string }> = [
    { from: DAY, to: DAY, expect: 1, said: `for ${DAY} alone` },
    { from: BEFORE, to: BEFORE, expect: 0, said: `for the day before (${BEFORE})` },
    { from: AFTER, to: AFTER, expect: 0, said: `for the day after (${AFTER})` },
    { from: BEFORE, to: AFTER, expect: 1, said: `for ${BEFORE} to ${AFTER}` }
  ];
  const failures: string[] = [];
  for (const record of records) {
    for (const ask of asks) {
      const n = await reportCount(page, d.report, ask.from, ask.to, record.mark, timeoutMs);
      if (n !== ask.expect) failures.push(`the record dated ${record.when} appears ${n === 0 ? 'nowhere' : n === 1 ? 'once' : `${n} times`} in the report ${ask.said}`);
    }
  }
  if (failures.length > 0) {
    throw new OracleError(`${failures.join('; ')}. A record on a period's boundary must be counted once, in its own period${type === 'datetime-local' ? ', whatever the time zone the report works in' : ''}.`);
  }
}
