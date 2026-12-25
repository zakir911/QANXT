import type { Page, Request } from 'playwright';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * Three checks asked of mapped pages, each decided by watching what the page does rather than
 * by reading its markup:
 *  - PER-017: a data call the page sends twice while it loads, reproduced on a second load, and
 *    the slowest calls with their timings;
 *  - CBR-010: a form filled the way a password manager fills it (values set, no keystrokes) keeps
 *    the values and enables its submit exactly as typing does;
 *  - USA-011: something drawn as clickable (a pointer cursor, or underlined link-coloured text)
 *    that does nothing when pressed;
 *  - CBR-008: a page loaded in a browser that lacks a feature it may use throws no script error.
 */

const short = (address: string) => { try { const u = new URL(address); return u.pathname + u.search; } catch { return address; } };
const list = (items: string[], max = 6) => items.slice(0, max).join('; ') + (items.length > max ? `; and ${items.length - max} more` : '');
const pagesOf = (value: string | undefined) => (JSON.parse(value ?? '{}') as { pages?: string[] }).pages ?? [];
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function open(page: Page, address: string): Promise<boolean> {
  const answer = await page.goto(address, { waitUntil: 'load', timeout: 20000 }).catch(() => null);
  return answer !== null && answer.status() < 400;
}

interface Call { key: string; ms: number }

/** The data calls (fetch and XHR) a page sends from the start of its load until settleMs after it. */
async function callsDuringLoad(page: Page, address: string, settleMs: number): Promise<Call[] | null> {
  const started = new Map<Request, number>(); const calls: Call[] = [];
  const onRequest = (r: Request) => { if (['fetch', 'xhr'].includes(r.resourceType())) started.set(r, Date.now()); };
  const onDone = (r: Request) => { const t = started.get(r); if (t !== undefined) calls.push({ key: `${r.method()} ${short(r.url())}`, ms: Date.now() - t }); };
  page.on('request', onRequest); page.on('requestfinished', onDone); page.on('requestfailed', onDone);
  try {
    if (!(await open(page, address))) return null;
    await pause(settleMs);
    return calls;
  } finally { page.off('request', onRequest); page.off('requestfinished', onDone); page.off('requestfailed', onDone); }
}

const repeated = (calls: Call[]) => {
  const counts = new Map<string, number>();
  for (const c of calls) if (c.key.startsWith('GET ')) counts.set(c.key, (counts.get(c.key) ?? 0) + 1);
  return new Map([...counts].filter(([, n]) => n > 1));
};

/** PER-017: no page asks for the same data twice while it loads; the slowest calls are listed with timings. */
export async function assertNoRepeatedRequests(page: Page, value: string | undefined, settleMs = 1500): Promise<string> {
  const found: string[] = []; const slow: Array<Call & { page: string }> = []; let opened = 0; let total = 0;
  for (const address of pagesOf(value).slice(0, 8)) {
    const first = await callsDuringLoad(page, address, settleMs);
    if (!first) continue;
    opened++; total += first.length;
    slow.push(...first.map(c => ({ ...c, page: short(address) })));
    const once = repeated(first);
    if (once.size === 0) continue;
    // A duplicate must reproduce on a second load: a one-off retry after a dropped connection is not the page's design.
    const second = repeated((await callsDuringLoad(page, address, settleMs)) ?? []);
    for (const [key, n] of once) if (second.has(key)) found.push(`${key} was sent ${n} times while ${short(address)} loaded, and ${second.get(key)} times on a second load`);
  }
  if (opened === 0) throw new InconclusiveError('Not evaluated: no mapped page could be opened.');
  const slowest = slow.sort((a, b) => b.ms - a.ms).slice(0, 3).map(c => `${c.key} ${c.ms} ms (${c.page})`);
  const timings = slowest.length ? ` Slowest data calls: ${slowest.join('; ')}.` : '';
  if (found.length > 0)
    throw new OracleError(`A page asks the server for the same data more than once while it loads, which costs time and server load on every visit: ${list(found)}.${timings}`);
  return total === 0
    ? `None of the ${opened} page(s) sent a data call while loading, so there was nothing to repeat.`
    : `On ${opened} page(s), no data call was sent twice while the page loaded (${total} call(s) in all).${timings}`;
}

const SAMPLE: Record<string, string> = {
  email: 'qa.autofill@example.com', tel: '+441234567890', number: '5', url: 'https://example.com',
  password: 'Autofill-Check-9x!', search: 'autofill', text: 'Autofill Check'
};
const RISKY = /\b(delete|remove|cancel|pay|confirm|submit|send|archive|sign ?out|log ?out|transfer|purchase|buy|order)\b/i;

interface FormState { values: string[]; submitDisabled: boolean | null; name: string }

/** Opens the page and fills the first form with fillable fields, by typing or as a password manager does. */
async function fillForm(page: Page, address: string, how: 'typed' | 'set'): Promise<FormState | null> {
  if (!(await open(page, address))) return null;
  const fields = await page.evaluate((sample) => {
    const visible = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
    for (const [index, form] of Array.from(document.forms).entries()) {
      const inputs = Array.from(form.querySelectorAll('input')).filter(i => {
        const type = (i.getAttribute('type') ?? 'text').toLowerCase();
        return type in sample && visible(i) && !i.disabled && !i.readOnly;
      });
      if (inputs.length === 0) continue;
      return { index, fields: inputs.map(i => ({ type: (i.getAttribute('type') ?? 'text').toLowerCase(), at: Array.from(form.querySelectorAll('input')).indexOf(i) })) };
    }
    return null;
  }, SAMPLE);
  if (!fields) return null;
  const form = page.locator('form').nth(fields.index);
  for (const field of fields.fields) {
    const input = form.locator('input').nth(field.at); const text = SAMPLE[field.type] ?? SAMPLE.text!;
    if (how === 'typed') { await input.click(); await input.pressSequentially(text); }
    else await input.evaluate((el: HTMLInputElement, v) => {
      // What a password manager does: the value is set through the element's own setter, then input
      // and change are fired. No key is pressed and the field is never focused.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
    }, text);
  }
  // A user then moves to the button; that blur is when many forms re-read their fields.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await pause(500);
  return form.evaluate((f: HTMLFormElement, at) => {
    const inputs = Array.from(f.querySelectorAll('input'));
    const submit = f.querySelector('button[type=submit], input[type=submit], button:not([type])') as HTMLButtonElement | null;
    const label = f.getAttribute('aria-label') ?? f.querySelector('h1,h2,h3,legend')?.textContent?.trim() ?? f.id ?? 'the form';
    return { values: at.map(i => inputs[i]?.value ?? ''), submitDisabled: submit ? submit.disabled || submit.getAttribute('aria-disabled') === 'true' : null, name: label || 'the form' };
  }, fields.fields.map(f => f.at));
}

/** CBR-010: a form filled by a password manager or the browser's autofill keeps its values and works as when typed. */
export async function assertAutofillAccepted(page: Page, value: string | undefined): Promise<string> {
  for (const address of pagesOf(value).slice(0, 8)) {
    const typed = await fillForm(page, address, 'typed');
    if (!typed) continue;
    const set = await fillForm(page, address, 'set');
    if (!set) continue;
    const where = `"${typed.name}" on ${short(address)}`;
    const lost = set.values.map((v, i) => (v === '' && typed.values[i] !== '' ? i + 1 : 0)).filter(i => i > 0);
    if (lost.length > 0)
      throw new OracleError(`Filled as a password manager fills it, ${where} emptied field ${lost.join(', ')} again once the user moved on, though typed values stayed. Users of autofill would submit an incomplete form.`);
    if (typed.submitDisabled === false && set.submitDisabled === true)
      throw new OracleError(`Filled as a password manager fills it, ${where} kept its submit disabled, though the same values typed key by key enabled it. The form listens for keystrokes rather than for the value.`);
    if (typed.submitDisabled === true)
      throw new InconclusiveError(`Not evaluated: ${where} kept its submit disabled even with values typed, so what enables it is not known and autofill cannot be compared.`);
    return `Filled as a password manager fills it (values set, no keystrokes), ${where} kept all ${set.values.length} value(s)`
      + (set.submitDisabled === null ? ', and it has no submit button to compare.' : ' and its submit was enabled, as when typed.');
  }
  throw new InconclusiveError('Not evaluated: no mapped page had a form with a field that can be filled.');
}

/** USA-011: something drawn as clickable does something when pressed. */
export async function assertNoDeadClicks(page: Page, value: string | undefined): Promise<string> {
  const dead: string[] = []; let tried = 0; let opened = 0;
  for (const address of pagesOf(value).slice(0, 6)) {
    if (!(await open(page, address))) continue;
    opened++;
    const count = await page.evaluate((risky) => {
      const INTERACTIVE = 'a,button,input,select,textarea,label,summary,option,[onclick],[tabindex],[contenteditable=true],[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option],[role=combobox]';
      const body = getComputedStyle(document.body).color;
      const looks = (e: HTMLElement) => {
        const s = getComputedStyle(e);
        if (s.cursor === 'pointer') return !(e.parentElement && getComputedStyle(e.parentElement).cursor === 'pointer');
        return s.textDecorationLine.includes('underline') && s.color !== body && (e.innerText ?? '').trim().length > 0 && e.children.length === 0;
      };
      let n = 0;
      for (const e of Array.from(document.body.querySelectorAll<HTMLElement>('*'))) {
        e.removeAttribute('data-qanxt-looks');
        if (n >= 10 || e.closest(INTERACTIVE) || e.querySelector(INTERACTIVE)) continue;
        const r = e.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || !looks(e) || new RegExp(risky, 'i').test(e.innerText ?? '')) continue;
        e.setAttribute('data-qanxt-looks', String(n++));
      }
      return n;
    }, RISKY.source);
    for (let i = 0; i < count; i++) {
      const target = page.locator(`[data-qanxt-looks="${i}"]`);
      if ((await target.count()) === 0) continue;
      const name = await target.evaluate((e: HTMLElement) => `${e.tagName.toLowerCase()} "${(e.innerText ?? '').trim().slice(0, 40)}"`);
      await page.evaluate(() => {
        const w = window as unknown as { __qanxtChanges: number; __qanxtObserver?: MutationObserver };
        w.__qanxtChanges = 0; w.__qanxtObserver?.disconnect();
        w.__qanxtObserver = new MutationObserver(m => { w.__qanxtChanges += m.length; });
        w.__qanxtObserver.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
      });
      let requests = 0; const onRequest = () => { requests++; };
      let dialog = false; const onDialog = (d: { dismiss(): Promise<void> }) => { dialog = true; void d.dismiss(); };
      const before = page.url(); page.on('request', onRequest); page.on('dialog', onDialog);
      try {
        tried++;
        await target.click({ timeout: 3000 }).catch(() => undefined);
        await pause(700);
        // The click's own hover and focus can touch the element's attributes; only changes beyond it count.
        const changes = await page.evaluate(() => (window as unknown as { __qanxtChanges?: number }).__qanxtChanges ?? 0).catch(() => 1);
        if (page.url() === before && requests === 0 && !dialog && changes === 0) dead.push(`${short(address)}: ${name}`);
      } finally { page.off('request', onRequest); page.off('dialog', onDialog); }
      if (page.url() !== before) { if (!(await open(page, address))) break; }
    }
  }
  if (opened === 0) throw new InconclusiveError('Not evaluated: no mapped page could be opened.');
  if (dead.length > 0)
    throw new OracleError(`Possible confusion point: something drawn as clickable (a pointer cursor or link-styled text) did nothing when pressed, so users will click it and wonder: ${list(dead)}.`);
  return tried === 0
    ? `On ${opened} page(s), nothing was drawn as clickable outside the real controls.`
    : `On ${opened} page(s), each of the ${tried} thing(s) drawn as clickable outside the real controls did something when pressed.`;
}

/**
 * CBR-008: browser features an older or locked-down browser lacks, and how each is taken away
 * before the page's own scripts run. Storage throws rather than vanishing, which is what Safari's
 * private mode and a browser blocking site data do.
 */
export const FEATURES: Record<string, string> = {
  IntersectionObserver: 'delete window.IntersectionObserver;',
  ResizeObserver: 'delete window.ResizeObserver;',
  clipboard: "Object.defineProperty(Navigator.prototype, 'clipboard', { get: () => undefined, configurable: true });",
  share: "Object.defineProperty(Navigator.prototype, 'share', { get: () => undefined, configurable: true });",
  Notification: 'delete window.Notification;',
  serviceWorker: "Object.defineProperty(Navigator.prototype, 'serviceWorker', { get: () => undefined, configurable: true });",
  localStorage: "Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('The operation is insecure.', 'SecurityError'); }, configurable: true });",
  sessionStorage: "Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('The operation is insecure.', 'SecurityError'); }, configurable: true });",
};

/** The script errors a page throws while loading, in a fresh context with these features taken away. */
async function errorsWithout(page: Page, address: string, removed: string[], settleMs: number): Promise<string[] | null> {
  // A context of its own, so the init script never touches the test's page, carrying the session so a
  // signed-in page is not read as its sign-in screen.
  const context = await page.context().browser()!.newContext({ storageState: await page.context().storageState() });
  try {
    if (removed.length) await context.addInitScript(removed.map(f => `try { ${FEATURES[f]} } catch (e) {}`).join('\n'));
    const fresh = await context.newPage(); const errors: string[] = [];
    fresh.on('pageerror', e => errors.push(e.message.split('\n')[0]!.slice(0, 160)));
    const answer = await fresh.goto(address, { waitUntil: 'load', timeout: 20000 }).catch(() => null);
    if (!answer || answer.status() >= 400) return null;
    await pause(settleMs);
    return errors;
  } finally { await context.close(); }
}

/** CBR-008: a page still loads without a script error when a feature it may use is missing. */
export async function assertFeatureFallbacks(page: Page, value: string | undefined, settleMs = 800): Promise<string> {
  const all = Object.keys(FEATURES); const problems: string[] = []; let checked = 0; const skipped: string[] = [];
  for (const address of pagesOf(value).slice(0, 4)) {
    // The control: the page as it is. An error it throws anyway is not caused by a missing feature.
    const control = await errorsWithout(page, address, [], settleMs);
    if (control === null) continue;
    if (control.length > 0) { skipped.push(short(address)); continue; }
    checked++;
    const without = await errorsWithout(page, address, all, settleMs);
    if (!without || without.length === 0) continue;
    // Name the feature: each one taken away alone.
    const culprits: string[] = [];
    for (const feature of all) {
      const errors = await errorsWithout(page, address, [feature], settleMs);
      if (errors && errors.length > 0) culprits.push(`${feature} ("${errors[0]}")`);
    }
    problems.push(`${short(address)} without ${culprits.length ? culprits.join(', ') : `these features together ("${without[0]}")`}`);
  }
  if (problems.length > 0)
    throw new OracleError(`A page throws a script error in a browser that lacks a feature it uses, instead of carrying on without it: ${list(problems)}.`);
  if (checked === 0)
    throw new InconclusiveError(skipped.length
      ? `Not evaluated: ${list(skipped)} already throw a script error with every feature present, so a missing feature cannot be told apart.`
      : 'Not evaluated: no mapped page could be opened.');
  return `On ${checked} page(s), no script error was thrown with ${all.join(', ')} missing.`
    + (skipped.length ? ` Not checked: ${list(skipped)}, which throw an error anyway.` : '');
}
