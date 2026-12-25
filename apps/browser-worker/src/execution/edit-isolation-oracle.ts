import type { Locator, Page } from 'playwright';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * Does saving one field of an edit form change only that field (FUN-031)?
 *
 * An update handler that rebuilds the whole record from the request, maps a field under the
 * wrong name, or clears what the form did not send changes fields nobody touched. The user
 * corrected a phone number and lost their address. No validation test sees it, because each
 * submits a whole form and checks the answer, never what the record holds afterwards.
 *
 * What this does: reads every field the form shows, changes the one under test to a marked
 * value, saves with the form's own button, opens the form again and reads every field again.
 * The edited field must hold the new value and every other field what it held before. Then
 * the old value is put back.
 *
 * Narrow on purpose:
 * - A save the application refused (the form came back with an error) says nothing about
 *   isolation, so it is inconclusive, as is a save that did not keep the new value.
 * - Other tests write to the same record in parallel. A field that now holds a value the test
 *   suite marks as its own (`qanxt`, `QA NXT`) was written by another test, so it is
 *   inconclusive, not a defect; so is a change that does not reproduce on a second reading.
 */

export type FieldValues = Record<string, string>;

const OURS = /qanxt|qa nxt/i;

export async function readForm(form: Locator): Promise<FieldValues> {
  return form.evaluate((el: Element) => {
    const out: Record<string, string> = {};
    for (const control of Array.from((el as HTMLFormElement).elements)) {
      const c = control as HTMLInputElement;
      if (!c.name || c.disabled) continue;
      const type = (c.type || '').toLowerCase();
      if (['hidden', 'submit', 'button', 'reset', 'image', 'password', 'file'].includes(type)) continue;
      if (type === 'checkbox' || type === 'radio') {
        if (type === 'radio' && !c.checked) { if (!(c.name in out)) out[c.name] = ''; continue; }
        out[type === 'checkbox' ? `${c.name}[${c.value}]` : c.name] = type === 'checkbox' ? String(c.checked) : c.value;
        continue;
      }
      out[c.name] = (c.value ?? '').trim();
    }
    return out;
  });
}

/** Fields whose value differs, other than the one that was edited. */
export function changedOthers(before: FieldValues, after: FieldValues, edited: string): Array<{ name: string; from: string; to: string }> {
  return Object.keys(before)
    .filter(name => name !== edited && name in after && before[name] !== after[name])
    .map(name => ({ name, from: before[name] ?? '', to: after[name] ?? '' }));
}

export async function save(page: Page, form: Locator, timeoutMs: number): Promise<void> {
  const submit = form.locator('button[type=submit], input[type=submit], button:not([type])').first();
  await Promise.all([
    page.waitForLoadState('load', { timeout: timeoutMs }).catch(() => undefined),
    submit.click({ timeout: timeoutMs })
  ]);
  await page.waitForLoadState('networkidle', { timeout: Math.min(timeoutMs, 5000) }).catch(() => undefined);
}

async function refusal(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const invalid = document.querySelector('[aria-invalid="true"]');
    const alert = Array.from(document.querySelectorAll('[role="alert"], .error, .field-error, .invalid-feedback'))
      .map(e => (e.textContent ?? '').trim()).find(t => t.length > 0);
    return alert ?? (invalid ? `a field marked invalid (${(invalid as HTMLInputElement).name || invalid.id})` : null);
  });
}

export async function assertEditTouchesOnlyItsField(
  page: Page, field: Locator, reopen: () => Promise<void>, timeoutMs = 15000, settleMs = 1000
): Promise<string> {
  const name = await field.evaluate((el: Element) => (el as HTMLInputElement).name || '');
  if (!name) throw new InconclusiveError('The field to edit has no name, so what the form sends for it cannot be told apart from the rest.');
  const form = field.locator('xpath=ancestor::form[1]');
  if (await form.count() === 0) throw new InconclusiveError('The field is not inside a form, so there is no save to make.');

  const before = await readForm(form);
  const original = before[name] ?? '';
  if (Object.keys(before).length < 2) throw new InconclusiveError('The form shows no other field, so there is nothing an edit could disturb.');

  const marked = `qanxt edit ${Math.random().toString(36).slice(2, 7)}`;
  await field.fill(marked, { timeout: timeoutMs });
  await save(page, form, timeoutMs);
  const refused = await refusal(page);
  if (refused) throw new InconclusiveError(`The application refused the change (${refused}), so whether a save touches only its field could not be seen.`);

  const readAgain = async (): Promise<FieldValues> => {
    await reopen();
    const f = page.locator(`form:has([name="${name.replace(/"/g, '\\"')}"])`).first();
    await f.waitFor({ timeout: timeoutMs });
    return readForm(f);
  };

  try {
    let after = await readAgain();
    if (after[name] !== marked) {
      throw new InconclusiveError(`After saving, the form showed "${after[name] ?? '(nothing)'}" for ${name} rather than the value saved, so the save was not kept and isolation could not be judged.`);
    }
    let changed = changedOthers(before, after, name);
    if (changed.length > 0) {
      await page.waitForTimeout(settleMs);
      after = await readAgain();
      changed = changedOthers(before, after, name);
    }
    const theirs = changed.filter(c => OURS.test(c.to));
    const real = changed.filter(c => !OURS.test(c.to));
    if (real.length > 0) {
      const list = real.slice(0, 6).map(c => `${c.name} went from "${c.from}" to "${c.to}"`).join('; ');
      throw new OracleError(
        `Saving a change to ${name} alone changed ${real.length === 1 ? 'another field' : `${real.length} other fields`}: ${list}. `
        + 'The form was read before the edit and twice after reopening it; only one field was typed into. '
        + 'The usual causes are an update that rebuilds the record from the request, a field mapped under another name, '
        + 'and a value the form does not send being cleared.'
      );
    }
    if (theirs.length > 0) {
      throw new InconclusiveError(`${theirs.map(c => c.name).join(', ')} changed to a value another test writes, so a parallel test reached the record; isolation could not be judged.`);
    }
    return `Saving ${name} alone kept the other ${Object.keys(before).length - 1} field(s) as they were.`;
  } finally {
    // Put the record back, best effort: a failed restore must not hide the verdict.
    try {
      await reopen();
      const f = page.locator(`form:has([name="${name.replace(/"/g, '\\"')}"])`).first();
      await f.locator(`[name="${name.replace(/"/g, '\\"')}"]`).first().fill(original, { timeout: timeoutMs });
      await save(page, f, timeoutMs);
    } catch { /* the record keeps the marked value; the verdict stands */ }
  }
}
