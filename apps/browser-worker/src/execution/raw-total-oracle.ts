import type { Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { allowedRuleOrigins, namedValuesFrom, normaliseName, readNamedValues } from './business-rules-page.js';
import { path } from './created-record-oracle.js';

/**
 * DAT-013: a report's total recalculated from the raw records rather than from the rows the page
 * chose to draw. The owner names the figure, and a JSON source of the records with the field to
 * add up: `items[].amount` adds `amount` over the array at `items`; `[].amount` over a bare array.
 * A page that leaves rows out, or a total computed from a stale cache, agrees with itself and
 * disagrees with this.
 */
export interface RawTotalDescriptor { screen: string; figure: string; source: string; field: string; tolerance?: number }

export function sumAt(document: unknown, field: string): { total: number; rows: number } | { problem: string } {
  const match = /^(.*)\[\]\.(.+)$/.exec(field);
  if (!match) return { problem: `"${field}" does not say which array to add up; write it as items[].amount, or [].amount for a bare array` };
  let at: unknown = document;
  for (const part of match[1] ? match[1].split('.') : []) {
    if (at === null || typeof at !== 'object' || !(part in (at as Record<string, unknown>))) return { problem: `the answer has nothing at '${match[1]}'` };
    at = (at as Record<string, unknown>)[part];
  }
  if (!Array.isArray(at)) return { problem: `the value at '${match[1] || 'the top'}' is not a list of records` };
  let total = 0;
  for (const [i, row] of at.entries()) {
    let v: unknown = row;
    for (const part of match[2]!.split('.')) v = v !== null && typeof v === 'object' ? (v as Record<string, unknown>)[part] : undefined;
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
    if (!Number.isFinite(n)) return { problem: `record ${i + 1} has no figure at '${match[2]}' (${JSON.stringify(v)?.slice(0, 40) ?? 'nothing'})` };
    total += n;
  }
  return { total: Math.round(total * 100) / 100, rows: at.length };
}

export async function assertRawTotal(page: Page, value: string | undefined, timeoutMs: number): Promise<void> {
  let d: RawTotalDescriptor;
  try { d = JSON.parse(value ?? '') as RawTotalDescriptor; } catch { throw new InconclusiveError('The step does not say which total to check or where its records are.'); }
  const screen = new URL(d.screen), source = new URL(d.source);
  if (source.origin !== screen.origin && !allowedRuleOrigins().has(source.origin)) {
    throw new InconclusiveError(`Not evaluated: the records are at another system (${source.origin}) the operator has not allowed. Name its origin in QANXT_RULE_SOURCE_ORIGINS on the worker to have it read.`);
  }
  const read = async () => {
    const response = await page.context().request.get(d.source, { timeout: timeoutMs, failOnStatusCode: false });
    if (response.status() >= 400) throw new InconclusiveError(`Not evaluated: the records at ${path(d.source)} answered ${response.status()}.`);
    let document: unknown;
    try { document = await response.json(); } catch { throw new InconclusiveError(`Not evaluated: ${path(d.source)} did not answer with JSON.`); }
    const sum = sumAt(document, d.field);
    if ('problem' in sum) throw new InconclusiveError(`Not evaluated: ${sum.problem}.`);
    const opened = await page.goto(d.screen, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => null);
    await settlePage(page);
    if (!opened || opened.status() >= 400) throw new InconclusiveError(`Not evaluated: ${path(d.screen)} does not open (${opened?.status() ?? 'no answer'}).`);
    const values = namedValuesFrom(await readNamedValues(page));
    const shown = values.values.get(normaliseName(d.figure));
    if (shown === undefined) throw new InconclusiveError(`Not evaluated: ${path(d.screen)} shows no single figure called "${d.figure}".`);
    return { shown, ...sum };
  };
  const tolerance = d.tolerance ?? 0.005;
  const first = await read();
  if (Math.abs(first.shown - first.total) <= tolerance) return;
  // Records may be added between the two reads; a defect survives a second pair, a race does not.
  const second = await read();
  if (Math.abs(second.shown - second.total) <= tolerance) return;
  throw new OracleError(`${d.figure} on ${path(d.screen)} reads ${second.shown}, but the ${second.rows} records at ${path(d.source)} add up to ${second.total} (${d.field}). The total must come from the records, not from what the page chose to show.`);
}
