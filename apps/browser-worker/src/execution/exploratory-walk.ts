import type { ConsoleMessage, Page, Response } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';

/**
 * EXP-002 / EXP-003 / EXP-006: an exploratory walk with general rules checked after every step.
 *
 * From a start screen the walk takes a number of steps, each chosen by a seeded generator so a
 * failing walk can be repeated exactly: follow a link, type unusual data into a field, submit a
 * form (only when the run allows writes), go Back, reload, open the screen in several more tabs, or
 * jump straight to a screen seen earlier, skipping the steps between. After each step it checks
 * what is true of every screen of every application:
 *
 *   - no document or request of this application answered 5xx;
 *   - no uncaught script error, and no console error from this application's own scripts (a
 *     browser's "Failed to load resource" line is the network, not a script, and is left out);
 *   - the layout is not broken: the screen cannot be scrolled sideways at a desktop width;
 *   - the session is not lost: a walk that started signed in does not land on a sign-in form.
 *
 * Controls that end the session or destroy data (sign out, delete, remove, close account) are
 * never pressed, whatever the run allows.
 */
export interface WalkDescriptor { start: string; steps?: number; seed?: number }

const DANGEROUS = /\b(log ?out|sign ?out|delete|remove|destroy|deactivate|close (my )?account|unsubscribe|reset|purge|erase)\b/i;
const ODD_DATA = ['null', 'undefined', '-1', '0', '99999999999999999999', '1e309', ' ', '<b>x</b>', "O'Brien \"quoted\"", 'ünïcødé 日本語', '😀👍🏽', 'a'.repeat(5000), '../../etc/passwd', '%00', '2026-02-30', '\u202Eevil'];

export function generator(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

type Step = 'link' | 'type' | 'submit' | 'back' | 'reload' | 'tabs' | 'skip';

export async function assertExploratoryWalk(page: Page, value: string | undefined, timeoutMs: number, allowDestructive: boolean): Promise<void> {
  let d: WalkDescriptor;
  try { d = JSON.parse(value ?? '') as WalkDescriptor; } catch { throw new InconclusiveError('The step does not say where the walk starts.'); }
  const origin = new URL(d.start).origin;
  const steps = Math.max(1, Math.min(d.steps ?? 25, 200));
  const seed = d.seed ?? 1;
  const random = generator(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const log: string[] = [];
  const problems: string[] = [];
  const seen: string[] = [];
  const short = (u: string) => { try { const x = new URL(u); return x.origin === origin ? x.pathname + x.search : u; } catch { return u; } };

  const watch = (p: Page) => {
    p.on('response', (r: Response) => {
      if (r.status() >= 500 && r.url().startsWith(origin)) problems.push(`${r.request().method()} ${short(r.url())} answered HTTP ${r.status()}`);
    });
    p.on('pageerror', (e: Error) => problems.push(`an uncaught script error: ${e.message.split('\n')[0]}`));
    p.on('console', (m: ConsoleMessage) => {
      if (m.type() !== 'error' || /^Failed to load resource:/i.test(m.text().trim())) return;
      const at = m.location()?.url ?? '';
      if (at === '' || at.startsWith(origin)) problems.push(`a console error from the application: ${m.text().split('\n')[0]!.slice(0, 160)}`);
    });
    p.on('dialog', dialog => { void dialog.dismiss().catch(() => undefined); });
  };
  watch(page);

  const signInShown = (p: Page) => p.evaluate(() => {
    const visible = (e: Element) => (e as HTMLElement).offsetParent !== null || getComputedStyle(e).position === 'fixed';
    const passwords = Array.from(document.querySelectorAll('input[type=password]')).filter(visible);
    // A change-password form has a password field too, and several of them; a sign-in form has one.
    return passwords.length === 1 && !/(new|change|confirm|repeat)\s*password/i.test(document.body.innerText);
  }).catch(() => false);
  const overflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth).catch(() => 0);

  const check = async (p: Page, where: string) => {
    await settlePage(p);
    const wider = await overflow(p);
    if (wider > 40) problems.push(`${short(p.url())} can be scrolled sideways by ${wider}px at ${p.viewportSize()?.width ?? '?'}px wide (${where})`);
    if (startedSignedIn && await signInShown(p)) problems.push(`the session was lost: ${short(p.url())} shows a sign-in form (${where})`);
  };

  await page.setViewportSize({ width: 1280, height: 800 });
  const first = await page.goto(d.start, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => null);
  if (!first) throw new InconclusiveError(`Not evaluated: the walk's start, ${short(d.start)}, could not be opened.`);
  await settlePage(page);
  const startedSignedIn = !(await signInShown(page));
  seen.push(page.url());
  const wideAtStart = await overflow(page);
  if (wideAtStart > 40) problems.push(`${short(page.url())} can be scrolled sideways by ${wideAtStart}px at 1280px wide`);
  if (problems.length > 0) throw new OracleError(`The walk's start, ${short(d.start)}, already breaks a rule every screen must keep: ${[...new Set(problems)].join('; ')}.`);

  for (let n = 1; n <= steps; n++) {
    const before = problems.length;
    const choices: Step[] = ['link', 'link', 'link', 'type', 'type', 'back', 'reload', 'tabs', 'skip'];
    if (allowDestructive) choices.push('submit', 'submit');
    const step = pick(choices);
    let did = '';
    try {
      if (step === 'link') {
        const links = await page.locator('a[href]').evaluateAll((as, o) => as
          .filter(a => (a as HTMLElement).offsetParent !== null)
          .map(a => ({ href: (a as HTMLAnchorElement).href, text: (a.textContent ?? '').trim().slice(0, 40) }))
          .filter(l => l.href.startsWith(o as string) && !l.href.includes('#') && !/\.(pdf|zip|csv|xlsx?)$/i.test(l.href)), origin);
        const safe = links.filter(l => !DANGEROUS.test(l.text) && !DANGEROUS.test(l.href));
        if (safe.length === 0) { did = 'no link to follow'; }
        else { const l = pick(safe); did = `followed "${l.text || short(l.href)}" to ${short(l.href)}`; await page.goto(l.href, { waitUntil: 'domcontentloaded', timeout: timeoutMs }); }
      } else if (step === 'type' || step === 'submit') {
        const fields = page.locator('input:not([type=hidden]):not([type=password]):not([type=file]):not([type=checkbox]):not([type=radio]):not([disabled]):not([readonly]), textarea:not([disabled])');
        const count = await fields.count();
        if (count === 0) { did = 'no field to type into'; }
        else {
          const at = Math.floor(random() * count);
          const data = pick(ODD_DATA);
          const field = fields.nth(at);
          const name = (await field.getAttribute('name')) ?? (await field.getAttribute('id')) ?? `field ${at + 1}`;
          await field.fill(data, { timeout: 3000 }).catch(() => undefined);
          did = `typed ${JSON.stringify(data.length > 30 ? `${data.slice(0, 12)}… (${data.length} characters)` : data)} into ${name}`;
          if (step === 'submit') {
            const form = field.locator('xpath=ancestor::form[1]');
            const submit = form.locator('button:not([type=button]):not([type=reset]), input[type=submit]').first();
            const label = (await submit.textContent().catch(() => '')) ?? '';
            if (await submit.count() > 0 && !DANGEROUS.test(label)) { await submit.click({ timeout: 3000 }).catch(() => undefined); did += ` and pressed "${label.trim() || 'submit'}"`; }
          }
        }
      } else if (step === 'back') {
        did = 'went Back'; await page.goBack({ waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => undefined);
      } else if (step === 'reload') {
        did = 'reloaded'; await page.reload({ waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => undefined);
      } else if (step === 'tabs') {
        const here = page.url();
        did = `opened ${short(here)} in 3 more tabs`;
        const tabs = await Promise.all([0, 1, 2].map(() => page.context().newPage()));
        try {
          for (const tab of tabs) watch(tab);
          await Promise.all(tabs.map(tab => tab.goto(here, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => null)));
          for (const [i, tab] of tabs.entries()) await check(tab, `step ${n}, tab ${i + 2}`);
        } finally { await Promise.all(tabs.map(tab => tab.close().catch(() => undefined))); }
      } else {
        const target = pick(seen);
        did = `jumped straight to ${short(target)}, skipping the steps between`;
        await page.goto(target, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => undefined);
      }
    } catch (e) {
      did = `${did || step} (it could not be done: ${(e as Error).message.split('\n')[0]})`;
    }
    if (page.url().startsWith(origin) && !seen.includes(page.url())) seen.push(page.url());
    await check(page, `step ${n}`);
    log.push(`${n}. ${did}`);
    if (problems.length > before) {
      throw new OracleError(`An exploratory walk from ${short(d.start)} (seed ${seed}) broke a rule every screen must keep at step ${n}: ${[...new Set(problems.slice(before))].join('; ')}. `
        + `The walk so far: ${log.slice(-6).join(' ')}${log.length > 6 ? ` (and ${log.length - 6} earlier steps)` : ''}. The same seed repeats the same walk.`);
    }
  }
}
