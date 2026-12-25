import type { Dialog, Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { create, marker, path, press, type CreateDescriptor } from './created-record-oracle.js';

/**
 * E2E-004: a record's whole life, as the owner states it: created, then moved through each state
 * by a control on its own page, each move shown by the word the state carries.
 * TSC-003: a state that needs data first (an approved order) is reached by creating that data and
 * making each earlier move, never by opening an address and hoping a record is in that state.
 *
 * Each word must be new after its move: a record already showing "Approved" before "Approve" was
 * pressed proves nothing about the move.
 */
export interface LifecycleDescriptor extends CreateDescriptor { steps: Array<{ press: string; shows: string }> }

async function read(page: Page, address: string, timeoutMs: number): Promise<{ status: number; text: string }> {
  const response = await page.goto(address, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => null);
  await settlePage(page);
  return { status: response?.status() ?? 0, text: await page.evaluate(() => document.body?.innerText ?? '') };
}
const has = (text: string, word: string) => new RegExp(`(^|[^\\p{L}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}]|$)`, 'iu').test(text);

export async function assertLifecycle(page: Page, value: string | undefined, timeoutMs: number, allowDestructive: boolean): Promise<void> {
  let d: LifecycleDescriptor;
  try { d = JSON.parse(value ?? '') as LifecycleDescriptor; } catch { throw new InconclusiveError('The step does not say how the record is created or which states it moves through.'); }
  if (!allowDestructive) throw new InconclusiveError('Not evaluated: this test creates a record and moves it through its states, and the run does not allow changes that cannot be undone. Allow destructive actions for a test environment to run it.');
  const mark = marker();
  const record = await create(page, d, mark, timeoutMs);
  if (path(record) === path(d.create)) throw new InconclusiveError(`Not evaluated: after saving, the application stayed on ${path(d.create)}, so the record has no page of its own to move it from.`);
  const accept = (dialog: Dialog) => { void dialog.accept().catch(() => undefined); };
  page.on('dialog', accept);
  try {
    const done: string[] = ['created'];
    for (const [i, step] of d.steps.entries()) {
      const where = `step ${i + 1} of ${d.steps.length} ("${step.press}"), after ${done.join(', ')}`;
      const before = await read(page, record, timeoutMs);
      if (before.status >= 400) throw new OracleError(`The record at ${path(record)} no longer opens (${before.status}) before ${where}.`);
      if (has(before.text, step.shows)) throw new InconclusiveError(`Not evaluated: the record already shows "${step.shows}" before ${where}, so the move cannot be told apart. Name a word only that state shows.`);
      const control = page.getByRole('button', { name: step.press, exact: true }).or(page.getByRole('link', { name: step.press, exact: true }));
      if (await control.count() === 0) throw new OracleError(`At ${where}, the record at ${path(record)} offers no control called "${step.press}", so it cannot reach "${step.shows}".`);
      const status = await press(page, step.press, timeoutMs);
      if (status >= 400) throw new OracleError(`At ${where}, pressing "${step.press}" was answered HTTP ${status}; the stated life of the record says this move is allowed.`);
      const after = await read(page, record, timeoutMs);
      if (after.status >= 400) throw new OracleError(`After ${where}, the record at ${path(record)} no longer opens (${after.status}).`);
      if (!has(after.text, step.shows)) throw new OracleError(`After ${where}, the record at ${path(record)} does not show "${step.shows}".`);
      done.push(step.shows);
    }
  } finally {
    page.off('dialog', accept);
  }
}
