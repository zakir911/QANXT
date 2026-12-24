import type { Page } from 'playwright';
import { watchSettling } from '../browser/settle.js';
import type { LocatorDescriptor } from '@qa-nxt/shared-types';
import { buildLocator } from '../browser/locator-resolver.js';
import { InconclusiveError, OracleError, serialiseForm, submitDirectly } from './form-oracles.js';

/**
 * NEG-023: a form with an "Add item" control, tried with no items, with as many as it allows,
 * and with one more than that.
 *
 * Nothing here is assumed about the limit. The control is pressed until the form stops offering
 * another item: the control is disabled or hidden, or a press adds no field. That count is the
 * limit the form declares, and only a declared limit is held against the server.
 *
 *   - **The most the form allows**, each new item filled like the one beside it and submitted.
 *     The form offered every one of those items, so a server error is a defect. A refusal is
 *     reported as not evaluated, because the values typed into the new items are this check's,
 *     not the owner's.
 *   - **One more than that**, sent to the server directly, with the item's field names counted
 *     on from the last one. It must be refused: anything that is not this form can send it.
 *     Where the names carry no counter to count on, or the form never stopped offering items,
 *     this part is not asked and the result says so.
 *   - **None**, every item's fields left out of the submission. Whether an empty list is
 *     allowed is the application's decision, so only a server error fails this part.
 */
export interface RepeatableGroupCheck {
  form?: LocatorDescriptor;
  add: LocatorDescriptor;
  addLabel?: string;
  /** Presses before the form is taken to set no limit. */
  cap?: number;
}

/** A name with its digit runs replaced, so two items' copies of one field read alike. */
export const skeletonOf = (name: string): string => name.replace(/\d+/g, '#');

/**
 * The name the next item would give this field: the one digit run that differs from the
 * previous item's copy, counted on by one. Null where no single counter separates them.
 */
export function nextName(name: string, siblings: string[]): string | null {
  const runs = (n: string) => n.match(/\d+/g) ?? [];
  const own = runs(name);
  for (const sibling of siblings) {
    if (sibling === name || skeletonOf(sibling) !== skeletonOf(name)) continue;
    const other = runs(sibling);
    const differing = own.map((run, i) => (run === other[i] ? -1 : i)).filter(i => i >= 0);
    if (differing.length !== 1) continue;
    const at = differing[0]!;
    if (Number(own[at]) !== Number(other[at]) + 1) continue;
    let index = -1;
    return name.replace(/\d+/g, run => (++index === at ? String(Number(run) + 1) : run));
  }
  return null;
}

export async function assertRepeatableGroup(page: Page, value: string | undefined): Promise<void> {
  let check: RepeatableGroupCheck;
  try {
    check = JSON.parse(value ?? '{}') as RepeatableGroupCheck;
  } catch {
    throw new OracleError('assertRepeatableGroup needs a JSON description of the form and its add control.');
  }
  if (!check.add) throw new OracleError('assertRepeatableGroup needs the add control to press.');
  const cap = Math.max(2, Math.min(check.cap ?? 25, 60));
  const label = check.addLabel ? `"${check.addLabel}"` : 'the add control';
  const namesNow = async () => (await serialiseForm(page, check.form))?.fields.map(([n]) => n) ?? [];
  const add = buildLocator(page, check.add).first();

  const before = new Set(await namesNow());
  const groups: string[][] = [];
  let declaredLimit = false;
  for (let press = 0; press < cap; press++) {
    const offered = await add.isVisible().catch(() => false) && await add.isEnabled().catch(() => false);
    if (!offered) { declaredLimit = true; break; }
    const known = new Set([...before, ...groups.flat()]);
    const settled1 = await watchSettling(page);
    await add.click({ timeout: 5_000 });
    await settled1.wait({ atLeastMs: 150 });
    const added = (await namesNow()).filter(n => !known.has(n));
    if (added.length === 0) { declaredLimit = true; break; }
    groups.push(added);
  }
  if (groups.length === 0) {
    throw new InconclusiveError(`Pressing ${label} added no field to the form, so there is no item to count.`);
  }

  // Each new item filled like the item beside it: the valid values the test already typed.
  for (const group of groups) {
    for (const name of group) {
      const control = buildLocator(page, check.form ?? { strategy: 'css', value: 'form' } as LocatorDescriptor)
        .locator(`[name="${name.replace(/"/g, '\\"')}"]`).first();
      const siblings = [...before].filter(n => skeletonOf(n) === skeletonOf(name));
      await fillLike(page, check, control, siblings[0]);
    }
  }

  const items = groups.length;
  const notes: string[] = [];
  const atMost = await submitDirectly(page, { form: check.form, browserRefused: false });
  if (atMost.verdict === 'failed') {
    throw new OracleError(`With ${items} item${items === 1 ? '' : 's'} added, as many as the form offers, the server failed: ${atMost.detail}`);
  }
  if (atMost.verdict === 'refused') {
    notes.push(`with ${items} items added the submission was refused (${atMost.status}); the values typed into the new items are this check's own, so that is not held against the application`);
  }

  const all = await namesNow();
  let beyondRefused = false;
  if (!declaredLimit) {
    notes.push(`the form still offered another item after ${cap} presses, so it declares no limit and one more than a limit was not sent`);
  } else {
    const last = groups[groups.length - 1]!;
    const extra: Record<string, string> = {};
    const values = new Map((await serialiseForm(page, check.form))?.fields ?? []);
    for (const name of last) {
      const next = nextName(name, all);
      if (next === null || all.includes(next)) { extra['__none__'] = ''; break; }
      extra[next] = values.get(name) ?? '';
    }
    if ('__none__' in extra) {
      notes.push('the new items\' field names carry no counter to count on, so one more item than the form allows was not sent');
    } else {
      const beyond = await submitDirectly(page, { form: check.form, overrides: extra, browserRefused: false });
      if (beyond.verdict === 'failed') {
        throw new OracleError(`One item more than the form allows (${items} added, then ${Object.keys(extra).join(', ')}) made the server fail: ${beyond.detail}`);
      }
      if (beyond.verdict === 'accepted') {
        throw new OracleError(`The form stops offering items after ${label} has added ${items}, and the server accepted one more `
          + `(${Object.keys(extra).join(', ')}): ${beyond.detail} The limit is enforced only by the form, so anything that is not this form can exceed it.`);
      }
      beyondRefused = true;
    }
  }

  // None: every field that has a copy in an added item is an item's field.
  const skeletons = new Set(groups.flat().map(skeletonOf));
  const itemFields = all.filter(n => skeletons.has(skeletonOf(n)));
  const none = await submitDirectly(page, { form: check.form, omit: itemFields, browserRefused: false })
    .catch((error: unknown) => {
      if (error instanceof OracleError && /no named fields/.test(error.message)) return null;
      throw error;
    });
  if (none?.verdict === 'failed') {
    throw new OracleError(`With no items at all the server failed rather than refusing or accepting: ${none.detail}`);
  }
  if (none === null) notes.push('the form carries nothing but its items, so a submission with none was not sent');

  // A pass needs the most the form allows to have been accepted. Without it, a refusal of one
  // more is indistinguishable from a server that refuses this check's values whatever the count.
  void beyondRefused;
  if (atMost.verdict !== 'accepted') {
    throw new InconclusiveError(`Nothing about the item limit could be established: ${notes.join('; ')}.`);
  }
}

async function fillLike(
  page: Page,
  check: RepeatableGroupCheck,
  control: ReturnType<Page['locator']>,
  sibling: string | undefined
): Promise<void> {
  const formLocator = buildLocator(page, check.form ?? { strategy: 'css', value: 'form' } as LocatorDescriptor);
  const source = sibling ? formLocator.locator(`[name="${sibling.replace(/"/g, '\\"')}"]`).first() : null;
  const tag = await control.evaluate(el => `${el.tagName.toLowerCase()}:${(el as HTMLInputElement).type ?? ''}`).catch(() => '');
  const current = await control.inputValue().catch(() => '');
  const like = source ? await source.inputValue().catch(() => '') : '';
  if (tag.startsWith('select')) {
    const options = await control.evaluate(el => Array.from((el as HTMLSelectElement).options).map(o => o.value));
    const pick = options.includes(like) ? like : options.find(o => o !== '') ?? '';
    if (pick) await control.selectOption(pick);
    return;
  }
  if (/checkbox|radio|hidden|file/.test(tag) || current !== '') return;
  const fallback = /number|range/.test(tag) ? '1' : 'QA NXT item';
  await control.fill(like || fallback);
}
