import { AsyncLocalStorage } from 'node:async_hooks';
import type { Page, Response } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';

/**
 * FUN-030 / INT-001: a record created on one screen is found everywhere it should appear.
 * REG-014 / DEP-002: a record created in an earlier run, on an earlier build, still opens, shows
 * what it was given, and can still be edited.
 *
 * The owner names the screen a record is created on, the field that carries a unique marker,
 * any other values the form needs, and the control that saves it. The marker is the record's
 * fingerprint: no other record can show it, so a screen showing it is showing this record.
 */
export interface CreateDescriptor { create: string; field: string; with?: Array<{ field: string; value: string }>; press: string }
export interface FollowDescriptor extends CreateDescriptor { shows: string[] }
export interface KeepDescriptor extends CreateDescriptor { name: string; edit?: { press: string; save: string } }
export interface KeptStore {
  load(name: string): Promise<{ values: unknown; recordedAt: string } | null>;
  save(name: string, values: object): Promise<void>;
}

/** SEC-104: the markers a test hands out, per test, so the records they name can be removed after it.
 *  Kept per asynchronous context, because one worker runs several executions at once. */
export const createdMarks = new AsyncLocalStorage<string[]>();
export const marker = () => { const m = `QANXT-${Math.random().toString(36).slice(2, 10).toUpperCase()}`; createdMarks.getStore()?.push(m); return m; };
export const path = (address: string) => { const u = new URL(address); return u.pathname + u.search; };

export async function fill(page: Page, field: string, value: string, timeoutMs: number): Promise<void> {
  const box = page.getByLabel(field, { exact: true }).first();
  if (await box.count() === 0) throw new InconclusiveError(`Not evaluated: no field on ${path(page.url())} is labelled "${field}".`);
  const tag = await box.evaluate(e => e.tagName.toLowerCase());
  if (tag === 'select') await box.selectOption({ label: value }, { timeout: timeoutMs }).catch(() => box.selectOption(value, { timeout: timeoutMs }));
  else await box.fill(value, { timeout: timeoutMs });
}

/** Presses a control and returns the worst status a non-GET request answered with (0 when none). */
export async function press(page: Page, name: string, timeoutMs: number): Promise<number> {
  const control = page.getByRole('button', { name, exact: true }).or(page.getByRole('link', { name, exact: true })).first();
  if (await control.count() === 0) throw new InconclusiveError(`Not evaluated: nothing on ${path(page.url())} is called "${name}".`);
  let worst = 0;
  const listener = (r: Response) => { if (r.request().method() !== 'GET') worst = Math.max(worst, r.status()); };
  page.on('response', listener);
  try { await control.click({ timeout: timeoutMs }); await settlePage(page); } finally { page.off('response', listener); }
  return worst;
}

async function shows(page: Page, address: string, text: string, timeoutMs: number): Promise<string | null> {
  const response = await page.goto(address, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => null);
  await settlePage(page);
  const status = response?.status() ?? 0;
  if (status === 0 || status >= 400) return `${path(address)} does not open (${status || 'no answer'})`;
  const body = await page.evaluate(() => document.body?.innerText ?? '');
  return body.includes(text) ? null : `${path(address)} does not show it`;
}

/** Creates the record with `value` in the marked field; returns the address the application moved to. */
export async function create(page: Page, d: CreateDescriptor, value: string, timeoutMs: number): Promise<string> {
  await page.goto(d.create, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  await settlePage(page);
  await fill(page, d.field, value, timeoutMs);
  for (const extra of d.with ?? []) await fill(page, extra.field, extra.value, timeoutMs);
  const status = await press(page, d.press, timeoutMs);
  if (status >= 500) throw new OracleError(`Saving the record on ${path(d.create)} answered HTTP ${status}.`);
  if (status >= 400) throw new InconclusiveError(`Not evaluated: saving the record on ${path(d.create)} was refused (${status}), so there is no record to follow. Check the values the line gives the form.`);
  const landed = page.url();
  const body = await page.evaluate(() => document.body?.innerText ?? '');
  if (!body.includes(value)) {
    throw new OracleError(`After "${d.press}" on ${path(d.create)}, the application moved to ${path(landed)}, which does not show the ${d.field} it was given (${value}).`);
  }
  return landed;
}

export async function assertCreatedRecordFollows(page: Page, value: string | undefined, timeoutMs: number, allowDestructive: boolean): Promise<void> {
  let d: FollowDescriptor;
  try { d = JSON.parse(value ?? '') as FollowDescriptor; } catch { throw new InconclusiveError('The step does not say where the record is created or where it must appear.'); }
  if (!allowDestructive) throw new InconclusiveError('Not evaluated: this test creates a record, and the run does not allow changes that cannot be undone. Allow destructive actions for a test environment to run it.');
  const mark = marker();
  await create(page, d, mark, timeoutMs);
  const missing: string[] = [];
  for (const screen of d.shows) {
    const why = await shows(page, screen.replace(/\{value\}/g, encodeURIComponent(mark)), mark, timeoutMs);
    if (why) missing.push(why);
  }
  if (missing.length > 0) {
    throw new OracleError(`A record created on ${path(d.create)} with ${d.field} ${mark} was saved and shown, but ${missing.join('; ')}. ${d.shows.length - missing.length} of the ${d.shows.length} screens that should show it did.`);
  }
}

export async function assertRecordKept(page: Page, value: string | undefined, timeoutMs: number, allowDestructive: boolean, store: KeptStore | undefined): Promise<void> {
  let d: KeepDescriptor;
  try { d = JSON.parse(value ?? '') as KeepDescriptor; } catch { throw new InconclusiveError('The step does not say which record to keep.'); }
  if (!allowDestructive) throw new InconclusiveError('Not evaluated: this test creates and edits a record, and the run does not allow changes that cannot be undone. Allow destructive actions for a test environment to run it.');
  if (!store) throw new InconclusiveError('Not evaluated: this run has nowhere to keep the record between runs.');
  const kept = await store.load(d.name);
  const values = kept?.values as { url?: string; marker?: string } | undefined;
  if (!kept || !values?.url || !values.marker) {
    const mark = marker();
    const url = await create(page, d, mark, timeoutMs);
    if (path(url) === path(d.create)) {
      throw new InconclusiveError(`Not evaluated: after saving, the application stayed on ${path(d.create)}, so the record has no address of its own to open on a later run.`);
    }
    await store.save(d.name, { url, marker: mark });
    throw new InconclusiveError(`Recorded: a record was created at ${path(url)} with ${d.field} ${mark} and shown back. Every later run, on whatever build is then deployed, opens it again and ${d.edit ? 'edits it' : 'reads it'}.`);
  }
  const since = `created on ${kept.recordedAt.slice(0, 10)}`;
  const why = await shows(page, values.url, values.marker, timeoutMs);
  if (why) throw new OracleError(`The record ${since}, at ${path(values.url)}, no longer works: ${why === `${path(values.url)} does not show it` ? `it does not show its ${d.field} (${values.marker})` : why}. Records made on an earlier build must still open after an upgrade.`);
  if (!d.edit) return;
  // Change the marked field and put it back, so the kept record is the same for the next run.
  for (const [to, step] of [[marker(), 'changed'], [values.marker, 'restored']] as const) {
    await page.goto(values.url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await settlePage(page);
    if (await press(page, d.edit.press, timeoutMs) >= 400) throw new OracleError(`Pressing "${d.edit.press}" on the record ${since} was refused or failed.`);
    await fill(page, d.field, to, timeoutMs);
    const status = await press(page, d.edit.save, timeoutMs);
    if (status >= 400) throw new OracleError(`Saving the record ${since} after an edit answered HTTP ${status}. Records made on an earlier build must still be editable.`);
    const after = await shows(page, values.url, to, timeoutMs);
    if (after) throw new OracleError(`The record ${since} was edited (${d.field} ${step} to ${to}) and saved, but ${after}.`);
  }
}
