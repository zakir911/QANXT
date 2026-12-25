import type { Locator, Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { refuseNonHtml } from './focus-oracles.js';
import { readForm, save, type FieldValues } from './edit-isolation-oracle.js';
import { watchSettling } from '../browser/settle.js';

/**
 * Checks of the controls on a page and of what a form does with what was typed into it, for the
 * audit's P2 and P3 items. Each drives the control the way a person does and reads back the
 * state it is left in. None submits a form the application would keep, apart from the ones that
 * say so, which ask for a refusal and save nothing.
 */

const list = (items: string[], max = 6) => items.slice(0, max).join('; ') + (items.length > max ? `; and ${items.length - max} more` : '');
const MARK = () => `qanxt ${Math.random().toString(36).slice(2, 7)}`;

async function labelOf(control: Locator): Promise<string> {
  return control.evaluate((el) => {
    const c = el as HTMLInputElement;
    const byFor = c.id ? document.querySelector(`label[for="${CSS.escape(c.id)}"]`) : null;
    // A label wrapping a drop-down also holds its options' text; only the label's own words name it.
    const own = (l: Element | null | undefined) => { if (!l) return ''; const copy = l.cloneNode(true) as Element; copy.querySelectorAll('select, option, input, textarea').forEach(x => x.remove()); return copy.textContent ?? ''; };
    return (c.getAttribute('aria-label') || own(byFor) || own(c.closest('label')) || c.name || c.id || c.tagName).replace(/\s+/g, ' ').trim().slice(0, 40);
  }).catch(() => '?');
}

// ---------------------------------------------------------------------------------------
// FUN-011: a radio group holds one answer
// ---------------------------------------------------------------------------------------

export async function assertRadioGroupsExclusive(page: Page): Promise<string> {
  await refuseNonHtml(page);
  const groups = await page.evaluate(() => {
    const byName = new Map<string, number>();
    for (const r of Array.from(document.querySelectorAll('input[type=radio]:not([disabled])'))) {
      const name = (r as HTMLInputElement).name;
      if (name && (r as HTMLElement).offsetParent !== null) byName.set(name, (byName.get(name) ?? 0) + 1);
    }
    const custom = Array.from(document.querySelectorAll('[role=radiogroup]')).filter(g => g.querySelectorAll('[role=radio]').length >= 2).length;
    return { native: [...byName.entries()].filter(([, n]) => n >= 2).map(([name]) => name), custom };
  });
  if (groups.native.length === 0 && groups.custom === 0) throw new InconclusiveError('Not evaluated: the page has no group of two or more radio buttons.');
  const problems: string[] = [];
  for (const name of groups.native.slice(0, 6)) {
    const radios = page.locator(`input[type=radio][name="${name.replace(/"/g, '\\"')}"]:visible`);
    const label = await labelOf(radios.first());
    await radios.nth(0).check({ timeout: 3000, force: true }).catch(() => undefined);
    await radios.nth(1).check({ timeout: 3000, force: true }).catch(() => undefined);
    const state = await radios.evaluateAll(rs => rs.map(r => (r as HTMLInputElement).checked));
    if (state.filter(Boolean).length !== 1 || !state[1]) problems.push(`in the group "${name}" (first option "${label}"), choosing the second option left ${state.filter(Boolean).length} chosen`);
  }
  const customGroups = page.locator('[role=radiogroup]');
  for (let i = 0; i < Math.min(groups.custom, 4); i++) {
    const g = customGroups.nth(i);
    const radios = g.locator('[role=radio]');
    if ((await radios.count()) < 2) continue;
    const name = (await g.getAttribute('aria-label')) ?? `group ${i + 1}`;
    await radios.nth(0).click({ timeout: 3000 }).catch(() => undefined);
    await radios.nth(1).click({ timeout: 3000 }).catch(() => undefined);
    const state = await radios.evaluateAll(rs => rs.map(r => r.getAttribute('aria-checked') === 'true'));
    if (state.filter(Boolean).length !== 1 || !state[1]) problems.push(`in the group "${name}", choosing the second option left ${state.filter(Boolean).length} marked aria-checked`);
  }
  if (problems.length > 0) throw new OracleError(`A radio group does not hold one answer: ${list(problems)}.`);
  return `${groups.native.length + groups.custom} radio group(s) each held one answer.`;
}

// ---------------------------------------------------------------------------------------
// FUN-012: a Select all box over a list
// ---------------------------------------------------------------------------------------

export async function assertSelectAllFollows(page: Page): Promise<string> {
  await refuseNonHtml(page);
  // A "select all" box: labelled so, or the one checkbox in a table's header over rows that each have one.
  const head = page.locator('table:has(tbody input[type=checkbox]) thead input[type=checkbox], input[type=checkbox][aria-label*="all" i], label:has-text("Select all") input[type=checkbox]').first();
  if ((await head.count()) === 0) throw new InconclusiveError('Not evaluated: the page has no "select all" checkbox over a list.');
  const table = head.locator('xpath=ancestor::table[1]');
  const rowBoxes = (await table.count()) > 0 ? table.locator('tbody input[type=checkbox]') : page.locator('input[type=checkbox]:not([aria-label*="all" i])');
  const total = await rowBoxes.count();
  if (total < 2) throw new InconclusiveError('Not evaluated: the list has fewer than two rows to select.');
  const problems: string[] = [];
  if (await head.isChecked()) await head.uncheck({ timeout: 3000 }).catch(() => undefined);
  await head.check({ timeout: 3000 });
  const after = await rowBoxes.evaluateAll(bs => bs.map(b => (b as HTMLInputElement).checked));
  if (after.some(c => !c)) problems.push(`ticking it left ${after.filter(c => !c).length} of ${total} rows unticked`);
  await rowBoxes.first().uncheck({ timeout: 3000 }).catch(() => undefined);
  const partial = await head.evaluate(h => ({ checked: (h as HTMLInputElement).checked, indeterminate: (h as HTMLInputElement).indeterminate || h.getAttribute('aria-checked') === 'mixed' }));
  if (partial.checked && !partial.indeterminate) problems.push('with one row then unticked, it still says every row is selected (neither unticked nor shown as partly selected)');
  await head.uncheck({ timeout: 3000 }).catch(() => undefined);
  await head.check({ timeout: 3000 }).catch(() => undefined);
  await head.uncheck({ timeout: 3000 }).catch(() => undefined);
  const cleared = await rowBoxes.evaluateAll(bs => bs.filter(b => (b as HTMLInputElement).checked).length);
  if (cleared > 0) problems.push(`unticking it left ${cleared} row(s) ticked`);
  if (problems.length > 0) throw new OracleError(`The "select all" box over ${total} rows does not follow them: ${problems.join('; ')}.`);
  return `"Select all" ticked and cleared all ${total} rows and showed a partial selection.`;
}

// ---------------------------------------------------------------------------------------
// FUN-013: option lists without repeats or blank choices
// ---------------------------------------------------------------------------------------

export async function assertOptionListsClean(page: Page): Promise<string> {
  await refuseNonHtml(page);
  const selects = await page.evaluate(() => Array.from(document.querySelectorAll('select')).filter(s => (s as HTMLElement).offsetParent !== null).map(s => {
    const id = s.id;
    const own = (l: Element | null | undefined) => { if (!l) return ''; const copy = l.cloneNode(true) as Element; copy.querySelectorAll('select, option, input, textarea').forEach(x => x.remove()); return copy.textContent ?? ''; };
    const label = (s.getAttribute('aria-label') || own(id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null) || own(s.closest('label')) || s.name || 'a list').replace(/\s+/g, ' ').trim().slice(0, 40);
    return { label, options: Array.from((s as HTMLSelectElement).options).map((o, i) => ({ text: o.text.replace(/\s+/g, ' ').trim(), value: o.value, i, disabled: o.disabled })) };
  }));
  if (selects.length === 0) throw new InconclusiveError('Not evaluated: the page has no drop-down list.');
  const problems: string[] = [];
  for (const s of selects) {
    const seen = new Map<string, number>();
    for (const o of s.options) if (o.text) seen.set(o.text.toLowerCase(), (seen.get(o.text.toLowerCase()) ?? 0) + 1);
    const repeated = [...seen.entries()].filter(([, n]) => n > 1).map(([t, n]) => `"${s.options.find(o => o.text.toLowerCase() === t)!.text}" ${n} times`);
    if (repeated.length > 0) problems.push(`"${s.label}" offers ${repeated.join(', ')}`);
    // A blank first entry with no value is the usual "choose one"; a blank choice later in the list, or one that submits a value, is not.
    const blank = s.options.filter(o => o.text === '' && (o.i > 0 || o.value !== ''));
    if (blank.length > 0) problems.push(`"${s.label}" has ${blank.length} choice(s) with no text`);
  }
  if (problems.length > 0) throw new OracleError(`A drop-down list offers repeated or empty choices: ${list(problems)}.`);
  return `${selects.length} drop-down list(s) offer each choice once.`;
}

// ---------------------------------------------------------------------------------------
// FUN-015: several values in one control, and a search with no match
// ---------------------------------------------------------------------------------------

export async function assertMultiValueControls(page: Page): Promise<string> {
  await refuseNonHtml(page);
  const multi = page.locator('select[multiple]:visible');
  const combos = page.locator('input[role=combobox]:visible, [role=combobox]:visible input, input[list]:visible');
  if ((await multi.count()) === 0 && (await combos.count()) === 0) throw new InconclusiveError('Not evaluated: the page has no multi-select, combobox or input with suggestions.');
  const problems: string[] = [];
  let asked = 0;
  for (let i = 0; i < Math.min(await multi.count(), 3); i++) {
    const s = multi.nth(i);
    const values = await s.evaluate(el => Array.from((el as HTMLSelectElement).options).filter(o => !o.disabled && o.value).map(o => o.value));
    if (values.length < 2) continue;
    asked++;
    const label = await labelOf(s);
    await s.selectOption(values.slice(0, 2));
    const chosen = await s.evaluate(el => Array.from((el as HTMLSelectElement).selectedOptions).map(o => o.value));
    if (chosen.length !== 2) problems.push(`"${label}" kept ${chosen.length} of the 2 values chosen`);
    await s.selectOption(values.slice(1, 2));
    const left = await s.evaluate(el => Array.from((el as HTMLSelectElement).selectedOptions).map(o => o.value));
    if (left.length !== 1 || left[0] !== values[1]) problems.push(`"${label}" did not let the first value be removed`);
  }
  for (let i = 0; i < Math.min(await combos.count(), 3); i++) {
    const c = combos.nth(i);
    asked++;
    const label = await labelOf(c);
    await c.fill('');
    await c.pressSequentially('zqxjv', { delay: 30 });
    await page.waitForTimeout(700);
    const state = await c.evaluate((el) => {
      const input = el as HTMLInputElement;
      const listId = input.getAttribute('aria-controls') || input.getAttribute('aria-owns');
      const listbox = (listId ? document.getElementById(listId) : null) ?? document.querySelector('[role=listbox]');
      const options = listbox ? Array.from(listbox.querySelectorAll('[role=option]')).filter(o => (o as HTMLElement).offsetParent !== null && !/no (results|matches|options)|nothing found|not found/i.test(o.textContent ?? '')) : [];
      const datalist = input.list ? Array.from(input.list.options).filter(o => o.value.toLowerCase().includes('zqxjv')).length : 0;
      const said = /no (results|matches|options)|nothing found|not found|no .* found/i.test(document.body.innerText);
      return { options: options.length + datalist, said, listbox: !!listbox, datalist: !!input.list };
    });
    if (state.options > 0) problems.push(`"${label}" still offers ${state.options} suggestion(s) for "zqxjv", which matches nothing`);
    else if (state.listbox && !state.datalist && !state.said) problems.push(`"${label}" shows an empty list for "zqxjv" without saying nothing matched`);
    await c.fill('');
  }
  if (asked === 0) throw new InconclusiveError('Not evaluated: no multi-select had two values to choose.');
  if (problems.length > 0) throw new OracleError(`A control taking several values or suggesting matches does not behave: ${list(problems)}.`);
  return `${asked} multi-value control(s) added and removed values and said when nothing matched.`;
}

// ---------------------------------------------------------------------------------------
// FUN-016: a date picked agrees with the field, and a disabled day cannot be picked
// ---------------------------------------------------------------------------------------

export async function assertDatePickerAgrees(page: Page): Promise<string> {
  await refuseNonHtml(page);
  const opener = page.locator('button[aria-label*="date" i]:visible, button[aria-label*="calendar" i]:visible, [aria-haspopup=dialog][aria-label*="date" i]:visible, input[aria-haspopup]:visible').first();
  if ((await opener.count()) === 0) throw new InconclusiveError('Not evaluated: the page has no calendar control to open (a native date field is drawn by the browser and cannot be driven).');
  const field = await opener.evaluateHandle((b) => {
    if (b.tagName === 'INPUT') return b;
    const wrap = b.closest('.date, .datepicker, [class*=date], label, div') ?? b.parentElement;
    return wrap?.querySelector('input:not([type=hidden])') ?? null;
  });
  const input = field.asElement() as import('playwright').ElementHandle<HTMLInputElement> | null;
  if (!input) throw new InconclusiveError('Not evaluated: no field could be found beside the calendar control.');
  const problems: string[] = [];
  await opener.click({ timeout: 3000 });
  const grid = page.locator('[role=grid]:visible, [role=dialog]:visible table, .datepicker:visible table, [class*=calendar]:visible table').first();
  if ((await grid.count()) === 0) throw new InconclusiveError('Not evaluated: opening the calendar control showed no calendar.');
  const day = grid.locator('button:not([disabled]):not([aria-disabled=true]), td:not(.disabled):not([aria-disabled=true])').filter({ hasText: /^\s*15\s*$/ }).first();
  if ((await day.count()) === 0) throw new InconclusiveError('Not evaluated: the calendar shows no 15th to pick.');
  await day.click({ timeout: 3000 });
  await page.waitForTimeout(200);
  const picked = await input.evaluate(el => el.value);
  if (!/(^|\D)15(\D|$)/.test(picked)) problems.push(`picking the 15th left the field holding "${picked}"`);
  const disabled = await (async () => {
    await opener.click({ timeout: 3000 }).catch(() => undefined);
    const off = grid.locator('button[disabled], button[aria-disabled=true], td.disabled, td[aria-disabled=true]').filter({ hasText: /^\s*\d{1,2}\s*$/ }).first();
    if ((await off.count()) === 0) return null;
    const text = (await off.innerText()).trim();
    await off.click({ timeout: 2000, force: true }).catch(() => undefined);
    await page.waitForTimeout(200);
    return { text, value: await input.evaluate(el => el.value) };
  })();
  if (disabled && disabled.value !== picked) problems.push(`pressing the disabled day ${disabled.text} changed the field to "${disabled.value}"`);
  if (problems.length > 0) throw new OracleError(`The calendar and its field disagree: ${problems.join('; ')}.`);
  return `Picking the 15th filled "${picked}"${disabled ? `, and the disabled day ${disabled.text} could not be picked` : ''}.`;
}

// ---------------------------------------------------------------------------------------
// FUN-017: dragging reorders a list
// ---------------------------------------------------------------------------------------

export async function assertReorderWorks(page: Page, allowDestructive: boolean, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const items = page.locator('[draggable=true]:visible');
  if ((await items.count()) < 3) throw new InconclusiveError('Not evaluated: the page has no list of three or more items that can be dragged.');
  const read = () => items.evaluateAll(es => es.map(e => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim()));
  const before = await read();
  await items.nth(0).dragTo(items.nth(2), { timeout: 5000 });
  await page.waitForTimeout(300);
  const after = await read();
  if (after.join('|') === before.join('|')) throw new OracleError(`Dragging "${before[0]}" onto "${before[2]}" left the list in the same order (${before.slice(0, 4).join(', ')}).`);
  if (!allowDestructive) return `Dragging moved "${before[0]}": the order became ${after.slice(0, 4).join(', ')}. Whether it is kept after a reload was not asked, as that saves a change.`;
  await page.reload({ waitUntil: 'load', timeout: timeoutMs });
  await settlePage(page);
  const kept = await read();
  if (kept.join('|') !== after.join('|')) throw new OracleError(`Dragging reordered the list to ${after.slice(0, 4).join(', ')}, but after a reload it was back to ${kept.slice(0, 4).join(', ')}: the new order was not saved.`);
  return `The order ${after.slice(0, 4).join(', ')} was kept after a reload.`;
}

// ---------------------------------------------------------------------------------------
// FUN-018: a dialog closes every usual way and blocks the page behind it
// ---------------------------------------------------------------------------------------

const OPENER = '[aria-haspopup="dialog" i]:visible, [data-bs-toggle="modal"]:visible, [data-toggle="modal"]:visible';
const DIALOG = '[role=dialog]:visible, [role=alertdialog]:visible, dialog[open], .modal.show';

export async function assertDialogsCloseAndBlock(page: Page): Promise<string> {
  await refuseNonHtml(page);
  const opener = page.locator(OPENER).first();
  if ((await opener.count()) === 0) throw new InconclusiveError('Not evaluated: the page has no control declaring that it opens a dialog.');
  const name = ((await opener.innerText().catch(() => '')) || (await opener.getAttribute('aria-label')) || 'the dialog control').trim().slice(0, 40);
  const open = async () => { await opener.click({ timeout: 3000 }); await page.waitForTimeout(200); return (await page.locator(DIALOG).count()) > 0; };
  const isOpen = async () => (await page.locator(DIALOG).count()) > 0;
  if (!(await open())) throw new InconclusiveError(`Not evaluated: pressing "${name}" opened no dialog.`);
  const problems: string[] = [];
  // While open, the page behind takes no click: whatever is at the opener's own position is the dialog or its backdrop.
  const behind = await opener.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit === el || (hit !== null && el.contains(hit));
  });
  if (behind) problems.push(`while it is open, "${name}" behind it can still be clicked`);
  const ways: Array<[string, () => Promise<void>]> = [
    ['Escape', async () => { await page.keyboard.press('Escape'); }],
    ['its close (×) button', async () => { await page.locator(DIALOG).first().locator('button[aria-label*="close" i], button:has-text("×"), button:has-text("✕"), .btn-close, [data-bs-dismiss]').first().click({ timeout: 2000 }); }],
    ['its Cancel button', async () => { await page.locator(DIALOG).first().getByRole('button', { name: /^(cancel|close|no)$/i }).first().click({ timeout: 2000 }); }]
  ];
  let tried = 0;
  for (const [way, close] of ways) {
    if (!(await isOpen()) && !(await open())) break;
    try { await close(); } catch { continue; }
    tried++;
    await page.waitForTimeout(250);
    if (await isOpen()) problems.push(`it does not close with ${way}`);
  }
  if (await isOpen()) await page.keyboard.press('Escape').catch(() => undefined);
  if (problems.length > 0) throw new OracleError(`The dialog "${name}" opens: ${problems.join('; ')}.`);
  return `The dialog "${name}" opens blocked the page behind it and closed ${tried} way(s).`;
}

// ---------------------------------------------------------------------------------------
// USA-002: the main action is on the first screen at every size
// ---------------------------------------------------------------------------------------

export async function assertPrimaryActionVisible(page: Page, value: string | undefined): Promise<void> {
  await refuseNonHtml(page);
  const sizes = (() => { try { return (JSON.parse(value ?? '{}') as { viewports?: Array<{ width: number; height: number; name?: string }> }).viewports ?? []; } catch { return []; } })();
  const viewports = sizes.length > 0 ? sizes : [{ width: 1366, height: 768, name: 'laptop' }, { width: 768, height: 1024, name: 'tablet' }, { width: 390, height: 844, name: 'phone' }];
  const original = page.viewportSize();
  const below: string[] = [];
  let action = '';
  try {
    for (const v of viewports) {
      const settled = await watchSettling(page);
      await page.setViewportSize({ width: v.width, height: v.height });
      await settled.wait({ atLeastMs: 250 });
      await page.evaluate(() => window.scrollTo(0, 0));
      const found = await page.evaluate(() => {
        const candidates = Array.from(document.querySelectorAll('main button[type=submit], main input[type=submit], form button[type=submit], form input[type=submit], form button:not([type]), .btn-primary, [data-primary]'))
          .filter(e => (e as HTMLElement).offsetParent !== null && !(e as HTMLButtonElement).disabled);
        const first = candidates[0] as HTMLElement | undefined;
        if (!first) return null;
        const r = first.getBoundingClientRect();
        return { name: (first.innerText || (first as HTMLInputElement).value || first.getAttribute('aria-label') || 'the main action').trim().slice(0, 30), top: Math.round(r.top + window.scrollY), bottom: Math.round(r.bottom), height: window.innerHeight };
      });
      if (!found) throw new InconclusiveError('Not evaluated: the page has no main action (a submit or primary button).');
      action = found.name;
      if (found.bottom > found.height) below.push(`at ${v.width}x${v.height}${v.name ? ` (${v.name})` : ''} it starts ${found.top - found.height}px below the first screen`);
    }
  } finally {
    if (original) await page.setViewportSize(original).catch(() => undefined);
  }
  if (below.length > 0) throw new OracleError(`The page's main action "${action}" is not on the first screen: ${below.join('; ')}. A person has to scroll to find what the page is for.`);
}

// ---------------------------------------------------------------------------------------
// FUN-022, FUN-027, FUN-026: what a form does with what was typed
// ---------------------------------------------------------------------------------------

async function fieldErrors(form: Locator): Promise<Record<string, string | null>> {
  return form.evaluate((f) => {
    const out: Record<string, string | null> = {};
    for (const c of Array.from((f as HTMLFormElement).elements) as HTMLInputElement[]) {
      if (!c.name || ['hidden', 'submit', 'button'].includes(c.type)) continue;
      const described = (c.getAttribute('aria-describedby') ?? '').split(/\s+/).map(id => document.getElementById(id)?.textContent?.trim() ?? '').filter(Boolean).join(' ');
      const errorBeside = c.closest('.field, .form-group, label, div')?.querySelector('.error, .field-error, .invalid-feedback, [role=alert]')?.textContent?.trim() ?? '';
      out[c.name] = c.getAttribute('aria-invalid') === 'true' ? (described || errorBeside || 'marked invalid') : (errorBeside || null);
    }
    return out;
  });
}

export async function assertRequiredErrorsTogether(page: Page, form: Locator, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const info = await form.evaluate((f) => ({
    novalidate: (f as HTMLFormElement).noValidate,
    required: (Array.from((f as HTMLFormElement).elements) as HTMLInputElement[]).filter(c => c.name && (c.required || c.getAttribute('aria-required') === 'true') && c.type !== 'hidden' && !c.disabled).map(c => c.name)
  }));
  if (info.required.length < 2) throw new InconclusiveError('Not evaluated: the form has fewer than two required fields.');
  if (!info.novalidate) throw new InconclusiveError('Not evaluated: the form leaves validation to the browser, which reports one field at a time by design.');
  for (const name of info.required) await form.locator(`[name="${name.replace(/"/g, '\\"')}"]`).first().fill('').catch(() => undefined);
  await save(page, form, timeoutMs);
  const errors = await fieldErrors(form).catch(() => ({} as Record<string, string | null>));
  const shown = info.required.filter(n => errors[n]);
  if (shown.length === 0) throw new InconclusiveError('Not evaluated: submitting the form empty showed no error beside any field (the refusal, if any, is reported by the empty-submission test).');
  const missing = info.required.filter(n => !errors[n]);
  if (missing.length > 0) throw new OracleError(`Submitted empty, the form marked ${shown.length} of its ${info.required.length} required fields (${shown.join(', ')}) and said nothing about ${missing.join(', ')}. A person fixes the first errors, submits again, and only then learns about the rest.`);
  return `Submitted empty, all ${info.required.length} required fields were marked at once.`;
}

export async function assertCorrectionKeepsValues(page: Page, form: Locator, value: string | undefined, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const spec = (() => { try { return JSON.parse(value ?? '{}') as { field?: string; invalid?: string; fill?: Record<string, string> }; } catch { return {}; } })();
  if (!spec.field || spec.invalid === undefined) throw new InconclusiveError('Not evaluated: no field with a value the form must refuse was given.');
  for (const [name, v] of Object.entries(spec.fill ?? {})) {
    const c = form.locator(`[name="${name.replace(/"/g, '\\"')}"]`).first();
    const tag = await c.evaluate(el => `${el.tagName}:${(el as HTMLInputElement).type}`).catch(() => '');
    if (tag.startsWith('SELECT')) await c.selectOption(v).catch(() => undefined);
    else if (/checkbox|radio/.test(tag)) await c.check().catch(() => undefined);
    else await c.fill(v).catch(() => undefined);
  }
  const target = form.locator(`[name="${spec.field.replace(/"/g, '\\"')}"]`).first();
  await target.fill(spec.invalid);
  const before: FieldValues = await readForm(form);
  await save(page, form, timeoutMs);
  const stillHere = await form.count() > 0 && await form.locator(`[name="${spec.field.replace(/"/g, '\\"')}"]`).count() > 0;
  if (!stillHere) throw new InconclusiveError(`Not evaluated: after "${spec.invalid}" in ${spec.field} the page left the form, so it was not refused in place.`);
  const after = await readForm(form);
  const lost = Object.keys(before).filter(n => n !== spec.field && before[n] !== '' && after[n] !== before[n]).map(n => `${n} ("${before[n]}" became "${after[n] ?? ''}")`);
  if (lost.length > 0) throw new OracleError(`After the form refused "${spec.invalid}" in ${spec.field}, ${lost.length} other field(s) lost what was typed: ${list(lost)}. A person has to type them again.`);
  return `After refusing "${spec.invalid}" in ${spec.field}, every other field kept its value.`;
}

export async function assertCancelDiscards(page: Page, form: Locator, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const cancel = form.getByRole('button', { name: /^(cancel|discard|close)$/i }).or(form.getByRole('link', { name: /^(cancel|discard)$/i }))
    .or(page.getByRole('link', { name: /^cancel$/i })).first();
  if ((await cancel.count()) === 0) throw new InconclusiveError('Not evaluated: the form has no Cancel.');
  const text = form.locator('input[type=text]:visible, input:not([type]):visible, textarea:visible').first();
  if ((await text.count()) === 0) throw new InconclusiveError('Not evaluated: the form has no text field to type into.');
  const name = (await text.getAttribute('name')) ?? 'the first text field';
  const address = page.url();
  const marker = MARK();
  await text.fill(marker);
  let dialog = '';
  page.once('dialog', d => { dialog = d.message(); void d.accept(); });
  await Promise.all([page.waitForLoadState('load', { timeout: timeoutMs }).catch(() => undefined), cancel.click({ timeout: 3000 })]);
  await settlePage(page);
  await page.goto(address, { waitUntil: 'load', timeout: timeoutMs });
  await settlePage(page);
  const kept = await page.evaluate(m => Array.from(document.querySelectorAll('input, textarea')).some(i => (i as HTMLInputElement).value.includes(m)) || document.body.innerText.includes(m), marker);
  if (kept) throw new OracleError(`"${marker}" typed into ${name} and then cancelled is still there when the form is opened again: Cancel kept what it should have thrown away.`);
  return `Cancel discarded what was typed${dialog ? `, after asking "${dialog.slice(0, 60)}"` : ''}.`;
}

// ---------------------------------------------------------------------------------------
// MOB-011, REC-009, E2E-005: a form put aside and come back to
// ---------------------------------------------------------------------------------------

async function fillTextFields(form: Locator): Promise<Record<string, string>> {
  const typed: Record<string, string> = {};
  const fields = form.locator('input[type=text]:visible, input:not([type]):visible, input[type=email]:visible, textarea:visible');
  for (let i = 0; i < Math.min(await fields.count(), 4); i++) {
    const f = fields.nth(i);
    const n = await f.getAttribute('name');
    if (!n) continue;
    const isEmail = (await f.getAttribute('type')) === 'email';
    const v = isEmail ? `qanxt${i}@example.test` : `qanxt kept ${i}`;
    await f.fill(v).catch(() => undefined);
    typed[n] = v;
  }
  return typed;
}

export async function assertSurvivesBeingHidden(page: Page, form: Locator): Promise<string> {
  await refuseNonHtml(page);
  const typed = await fillTextFields(form);
  if (Object.keys(typed).length === 0) throw new InconclusiveError('Not evaluated: the form has no text field with a name.');
  const errors: string[] = [];
  const on = (e: Error) => errors.push(e.message);
  page.on('pageerror', on);
  try {
    // What a phone does when another app comes to the front and then goes away again.
    await page.evaluate(async () => {
      const set = (state: 'hidden' | 'visible') => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event(state === 'hidden' ? 'pagehide' : 'pageshow'));
        window.dispatchEvent(new Event(state === 'hidden' ? 'blur' : 'focus'));
      };
      set('hidden'); await new Promise(r => setTimeout(r, 1500)); set('visible');
    });
    await page.waitForTimeout(500);
  } finally {
    page.off('pageerror', on);
  }
  const after = await readForm(form).catch(() => ({} as FieldValues));
  const lost = Object.entries(typed).filter(([n, v]) => after[n] !== v).map(([n, v]) => `${n} ("${v}" became "${after[n] ?? '(gone)'}")`);
  const problems = [...lost.length > 0 ? [`${lost.length} field(s) lost what was typed: ${list(lost)}`] : [], ...errors.length > 0 ? [`a script error was raised: ${errors[0]}`] : []];
  if (problems.length > 0) throw new OracleError(`After the page was hidden and shown again, as when a phone switches to another app and back, ${problems.join('; and ')}.`);
  return `After being hidden and shown again, all ${Object.keys(typed).length} fields kept what was typed.`;
}

export async function assertReopensSafely(page: Page, form: Locator, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const browser = page.context().browser();
  if (!browser) throw new InconclusiveError('Not evaluated: this browser cannot open a second context.');
  const address = page.url();
  const typed = await fillTextFields(form);
  // The browser is closed mid-form; what it kept (cookies and storage) is all that comes back.
  const state = await page.context().storageState();
  const context = await browser.newContext({ storageState: state, viewport: page.viewportSize() ?? undefined });
  try {
    const again = await context.newPage();
    const errors: string[] = [];
    again.on('pageerror', e => errors.push(e.message));
    const answer = await again.goto(address, { waitUntil: 'load', timeout: timeoutMs }).catch(() => null);
    await settlePage(again);
    const problems: string[] = [];
    if (!answer || answer.status() >= 400) problems.push(answer ? `it answered HTTP ${answer.status()}` : 'it did not open');
    if (errors.length > 0) problems.push(`it raised a script error: ${errors[0]}`);
    const signIn = await again.locator('input[type=password]:visible').count() > 0 && await page.locator('input[type=password]:visible').count() === 0;
    if (signIn) problems.push('it asks for the password again, so the session was not kept');
    const formAgain = again.locator('form').filter({ has: again.locator(Object.keys(typed).map(n => `[name="${n.replace(/"/g, '\\"')}"]`).join(', ') || 'input') }).first();
    if ((await formAgain.count()) === 0 && !signIn) problems.push('the form is not there');
    if (problems.length > 0) throw new OracleError(`Reopened after the browser was closed mid-form, ${address} ${problems.join('; ')}.`);
    const restored = (await formAgain.count()) > 0 ? Object.entries(await readForm(formAgain)).filter(([n, v]) => typed[n] && v === typed[n]).length : 0;
    return restored > 0 ? `Reopened, the form came back with ${restored} of ${Object.keys(typed).length} values restored as a draft.` : 'Reopened, the form opened empty and without error, which is a safe state.';
  } finally {
    await context.close().catch(() => undefined);
  }
}

export async function assertJourneyResumesElsewhere(page: Page, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const browser = page.context().browser();
  if (!browser) throw new InconclusiveError('Not evaluated: this browser cannot open a second context.');
  const address = page.url();
  const read = (p: Page) => p.evaluate(() => ({
    headings: Array.from(document.querySelectorAll('h1, h2')).map(h => (h as HTMLElement).innerText.trim()).filter(Boolean).slice(0, 5),
    signIn: document.querySelectorAll('input[type=password]').length > 0
  }));
  const here = await read(page);
  // Another device signed in as the same person: the same session, a new browser of a different shape.
  const state = await page.context().storageState();
  const context = await browser.newContext({ storageState: state, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const other = await context.newPage();
    const answer = await other.goto(address, { waitUntil: 'load', timeout: timeoutMs }).catch(() => null);
    await settlePage(other);
    const there = await read(other);
    const problems: string[] = [];
    if (!answer || answer.status() >= 400) problems.push(answer ? `it answered HTTP ${answer.status()}` : 'it did not open');
    if (there.signIn && !here.signIn) problems.push('it asks to sign in again');
    const lost = here.headings.filter(h => !there.headings.includes(h));
    if (here.headings.length > 0 && lost.length === here.headings.length) problems.push(`it shows none of the headings it showed (${here.headings.map(h => `"${h}"`).join(', ')})`);
    if (problems.length > 0) throw new OracleError(`Continued on a phone with the same session, ${address} ${problems.join('; ')}.`);
    return `Continued on a phone with the same session, the page showed ${there.headings.length} of its headings.`;
  } finally {
    await context.close().catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------------------
// LOC-002: switching language keeps what was typed
// ---------------------------------------------------------------------------------------

export async function assertLanguageSwitchKeepsValues(page: Page, form: Locator, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const switcher = page.locator('select[name*=lang i]:visible, select[aria-label*=language i]:visible, select[id*=lang i]:visible, a[hreflang]:visible, button[lang]:visible, [aria-label*="language" i] a:visible').first();
  if ((await switcher.count()) === 0) throw new InconclusiveError('Not evaluated: the page has no language control.');
  const typed = await fillTextFields(form);
  if (Object.keys(typed).length === 0) throw new InconclusiveError('Not evaluated: the form has no text field with a name.');
  const before = await page.evaluate(() => document.documentElement.lang);
  const isSelect = await switcher.evaluate(el => el.tagName === 'SELECT');
  await Promise.all([
    page.waitForLoadState('load', { timeout: timeoutMs }).catch(() => undefined),
    isSelect ? switcher.evaluate((el) => { const s = el as HTMLSelectElement; const next = Array.from(s.options).find(o => !o.selected && o.value); if (next) { s.value = next.value; s.dispatchEvent(new Event('change', { bubbles: true })); } }) : switcher.click({ timeout: 3000 })
  ]);
  await settlePage(page);
  const after = await page.evaluate(() => document.documentElement.lang);
  const values = await page.evaluate((names) => Object.fromEntries(names.map(n => [n, (document.querySelector(`[name="${CSS.escape(n)}"]`) as HTMLInputElement | null)?.value ?? null])), Object.keys(typed));
  const lost = Object.entries(typed).filter(([n, v]) => values[n] !== v).map(([n, v]) => `${n} ("${v}" became "${values[n] ?? '(gone)'}")`);
  if (lost.length > 0) throw new OracleError(`Switching the language${before !== after ? ` from ${before || '(none)'} to ${after || '(none)'}` : ''} part-way through the form lost what was typed in ${lost.length} field(s): ${list(lost)}.`);
  return `Switching the language${before !== after ? ` from ${before} to ${after}` : ''} kept all ${Object.keys(typed).length} values.`;
}

// ---------------------------------------------------------------------------------------
// FUN-005: a breadcrumb leads to each level above
// ---------------------------------------------------------------------------------------

export async function assertBreadcrumbsLead(page: Page, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const crumbs = await page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label*="breadcrumb" i], [aria-label*="breadcrumb" i], .breadcrumb, ol.breadcrumbs');
    if (!nav) return null;
    return Array.from(nav.querySelectorAll('a[href]')).map(a => ({ text: (a as HTMLElement).innerText.trim(), href: (a as HTMLAnchorElement).href })).filter(c => c.text);
  });
  if (!crumbs) throw new InconclusiveError('Not evaluated: the page has no breadcrumb.');
  if (crumbs.length === 0) throw new OracleError('The breadcrumb has no link to any level above this page.');
  const here = page.url();
  const problems: string[] = [];
  for (const c of crumbs.slice(0, 5)) {
    const answer = await page.request.get(c.href, { failOnStatusCode: false, timeout: timeoutMs }).catch(() => null);
    if (!answer || answer.status() >= 400) problems.push(`"${c.text}" (${new URL(c.href).pathname}) ${answer ? `answers ${answer.status()}` : 'does not answer'}`);
    else if (c.href.split('#')[0] === here.split('#')[0] && c !== crumbs[crumbs.length - 1]) problems.push(`"${c.text}" points back at this page`);
  }
  if (problems.length > 0) throw new OracleError(`The breadcrumb does not lead to each level above: ${list(problems)}.`);
  return `Each of the ${crumbs.length} breadcrumb levels opens.`;
}
