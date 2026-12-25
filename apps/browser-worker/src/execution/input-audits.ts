import type { Locator, Page, Request } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { refuseNonHtml } from './focus-oracles.js';

/**
 * Checks of what a form's fields do with what is typed or pasted into them, for the audit's P2
 * and P3 items. None submits the form; the autosave check watches for the application's own
 * requests and the wizard check presses only Next.
 */

const TEXT_FIELDS = 'input[type=text]:visible, input:not([type]):visible, input[type=search]:visible, textarea:visible';

async function nameOf(field: Locator): Promise<string> {
  return field.evaluate((el) => {
    const c = el as HTMLInputElement;
    const byFor = c.id ? document.querySelector(`label[for="${CSS.escape(c.id)}"]`)?.textContent : '';
    return (c.getAttribute('aria-label') || byFor || c.closest('label')?.textContent || c.name || c.placeholder || 'a field').replace(/\s+/g, ' ').trim().slice(0, 40);
  });
}

async function textFields(form: Locator, max = 5): Promise<Locator[]> {
  const fields = form.locator(TEXT_FIELDS);
  const out: Locator[] = [];
  for (let i = 0; i < Math.min(await fields.count(), max); i++) {
    const f = fields.nth(i);
    // A field with a pattern or a numeric keyboard is not meant for free text.
    if (await f.evaluate(el => !!(el as HTMLInputElement).pattern || /numeric|decimal|tel/.test(el.getAttribute('inputmode') ?? '') || (el as HTMLInputElement).readOnly)) continue;
    out.push(f);
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// LOC-005: text in other scripts is kept as typed
// ---------------------------------------------------------------------------------------

export const SCRIPTS = ['東京都渋谷区 山田', 'مرحبا بالعالم', 'Ünïcödé Łódź', 'नमस्ते दुनिया', '👩🏽‍💻 ok'];

export async function assertOtherScriptsKept(page: Page, form: Locator): Promise<string> {
  await refuseNonHtml(page);
  const fields = await textFields(form);
  if (fields.length === 0) throw new InconclusiveError('Not evaluated: the form has no free-text field.');
  const changed: string[] = [];
  for (const field of fields) {
    const name = await nameOf(field);
    const max = await field.evaluate(el => (el as HTMLInputElement).maxLength);
    for (const text of SCRIPTS) {
      if (max > 0 && max < text.length) continue;
      await field.fill('');
      await field.pressSequentially(text, { delay: 5 });
      await field.blur();
      const value = await field.inputValue();
      if (value !== text) { changed.push(`${name}: "${text}" became "${value}"`); break; }
    }
    await field.fill('');
  }
  if (changed.length > 0) throw new OracleError(`A field does not keep text in other scripts as typed: ${changed.join('; ')}. A person's name or address written in their own script is altered before it is even sent.`);
  return `${fields.length} field(s) kept Japanese, Arabic, accented Latin, Devanagari and emoji text as typed.`;
}

// ---------------------------------------------------------------------------------------
// NEG-007: a very long paste does not freeze the page
// ---------------------------------------------------------------------------------------

export async function assertHugePasteResponsive(page: Page, form: Locator): Promise<string> {
  await refuseNonHtml(page);
  const fields = await textFields(form, 3);
  if (fields.length === 0) throw new InconclusiveError('Not evaluated: the form has no free-text field.');
  // A text area is where a long text belongs; otherwise the first free-text field.
  const areas = await Promise.all(fields.map(f => f.evaluate(el => el.tagName === 'TEXTAREA')));
  const field = fields[Math.max(0, areas.indexOf(true))]!;
  const name = await nameOf(field);
  await field.focus();
  const result = await field.evaluate(async (el) => {
    const input = el as HTMLInputElement;
    const text = 'x'.repeat(100_000);
    let longest = 0;
    const observer = 'PerformanceObserver' in window ? new PerformanceObserver(list => { for (const e of list.getEntries()) longest = Math.max(longest, e.duration); }) : null;
    try { observer?.observe({ type: 'longtask', buffered: false }); } catch { /* not offered */ }
    const start = performance.now();
    document.execCommand('insertText', false, text);
    // The page answers again when a frame can be drawn.
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const took = performance.now() - start;
    await new Promise(r => setTimeout(r, 100));
    observer?.disconnect();
    return { took: Math.round(took), longest: Math.round(longest), length: input.value.length, max: input.maxLength };
  });
  await field.fill('').catch(() => undefined);
  const problems: string[] = [];
  if (result.took > 2000) problems.push(`the page did not answer for ${(result.took / 1000).toFixed(1)} s after the paste`);
  if (result.max > 0 && result.length > result.max) problems.push(`it holds ${result.length} characters though it allows ${result.max}`);
  if (problems.length > 0) throw new OracleError(`Pasting 100,000 characters into ${name}: ${problems.join('; ')}.`);
  return `Pasting 100,000 characters into ${name} took ${result.took} ms to draw${result.longest ? ` (longest task ${result.longest} ms)` : ''} and left ${result.length} characters${result.max > 0 ? ` of the ${result.max} allowed` : ''}.`;
}

// ---------------------------------------------------------------------------------------
// NEG-008: pasted markup does not survive as markup
// ---------------------------------------------------------------------------------------

const PASTED = '<b>Bold</b> <img src=x onerror="window.__qanxtPasted=1"><script>window.__qanxtPasted=1</script> text';

export async function assertPastedMarkupClean(page: Page, form: Locator): Promise<string> {
  await refuseNonHtml(page);
  const plain = await textFields(form, 3);
  const rich = form.locator('[contenteditable=""]:visible, [contenteditable=true]:visible');
  if (plain.length === 0 && (await rich.count()) === 0) throw new InconclusiveError('Not evaluated: the form has no field to paste into.');
  const paste = (target: Locator) => target.evaluate((el, html) => {
    (el as HTMLElement).focus();
    const data = new DataTransfer();
    data.setData('text/html', html);
    data.setData('text/plain', 'Bold text');
    const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    // When the application does not handle the paste, the browser pastes it, cleaning the markup
    // itself; that is the browser's work, not the application's, so plain text stands in for it.
    if (el.dispatchEvent(event)) document.execCommand('insertText', false, 'Bold text');
  }, PASTED);
  const problems: string[] = [];
  for (const field of plain) {
    const name = await nameOf(field);
    await field.fill('');
    await paste(field);
    const value = await field.inputValue();
    if (/<[a-z/][^>]*>/i.test(value)) problems.push(`${name} holds the markup as text: "${value.slice(0, 60)}"`);
    await field.fill('');
  }
  for (let i = 0; i < Math.min(await rich.count(), 2); i++) {
    const editor = rich.nth(i);
    await paste(editor);
    await page.waitForTimeout(200);
    const html = await editor.innerHTML();
    if (/<script|onerror=|onload=|javascript:/i.test(html)) problems.push(`the editor keeps active content from the paste: "${html.slice(0, 80)}"`);
  }
  const ran = await page.evaluate(() => (window as unknown as { __qanxtPasted?: number }).__qanxtPasted === 1);
  if (ran) problems.push('a script in the pasted markup ran');
  if (problems.length > 0) throw new OracleError(`Pasting formatted text with markup: ${problems.join('; ')}.`);
  return 'Pasted markup arrived as plain text in plain fields and without active content in editors.';
}

// ---------------------------------------------------------------------------------------
// FUN-028: a draft saved as it is typed is restored
// ---------------------------------------------------------------------------------------

export async function assertDraftRestored(page: Page, form: Locator, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const fields = await textFields(form, 3);
  if (fields.length === 0) throw new InconclusiveError('Not evaluated: the form has no free-text field.');
  const saves: string[] = [];
  const watch = (r: Request) => { if (['POST', 'PUT', 'PATCH'].includes(r.method()) && r.resourceType() !== 'document') saves.push(`${r.method()} ${new URL(r.url()).pathname}`); };
  const before = await page.evaluate(() => JSON.stringify({ ...localStorage }).length);
  page.on('request', watch);
  const typed: Array<[Locator, string, string]> = [];
  try {
    for (const [i, f] of fields.entries()) {
      const v = `qanxt draft ${i} ${Math.random().toString(36).slice(2, 6)}`;
      await f.fill('');
      await f.pressSequentially(v, { delay: 10 });
      typed.push([f, v, await nameOf(f)]);
    }
    await page.waitForTimeout(4000);
  } finally {
    page.off('request', watch);
  }
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }).length);
  const local = stored > before;
  if (saves.length === 0 && !local) throw new InconclusiveError('Not evaluated: nothing was saved while typing (no request and nothing new in local storage) in 4 s, so the form keeps no draft.');
  const names = await Promise.all(typed.map(([f]) => f.getAttribute('name')));
  await page.reload({ waitUntil: 'load', timeout: timeoutMs });
  await settlePage(page);
  await page.waitForTimeout(500);
  const values = await page.evaluate((ns) => ns.map(n => n ? (document.querySelector(`[name="${CSS.escape(n)}"]`) as HTMLInputElement | null)?.value ?? null : null), names);
  const lost = typed.filter(([, v], i) => values[i] !== v).map(([, v, name], i) => `${name} ("${v}" became "${values[i] ?? '(gone)'}")`);
  const how = saves.length > 0 ? `the form saved a draft (${[...new Set(saves)].slice(0, 2).join(', ')})` : 'the form wrote a draft to local storage';
  if (lost.length > 0) throw new OracleError(`While typing, ${how}, but after a reload ${lost.length} of ${typed.length} field(s) came back without it: ${lost.join('; ')}.`);
  return `${how[0]!.toUpperCase()}${how.slice(1)}, and a reload restored all ${typed.length} values.`;
}

// ---------------------------------------------------------------------------------------
// NEG-028: the same wizard in two tabs keeps each tab's answers
// ---------------------------------------------------------------------------------------

export async function assertWizardTabsSeparate(page: Page, form: Locator, value: string | undefined, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const spec = (() => { try { return JSON.parse(value ?? '{}') as { next?: string }; } catch { return {}; } })();
  const fields = await textFields(form, 2);
  if (fields.length === 0) throw new InconclusiveError('Not evaluated: the first step has no free-text field to answer differently in each tab.');
  const names = (await Promise.all(fields.map(f => f.getAttribute('name')))).filter((n): n is string => !!n);
  if (names.length === 0) throw new InconclusiveError('Not evaluated: the first step\'s fields have no names.');
  const address = page.url();
  const second = await page.context().newPage();
  try {
    await second.goto(address, { waitUntil: 'load', timeout: timeoutMs });
    await settlePage(second);
    const answer = async (p: Page, word: string) => {
      for (const n of names) await p.locator(`[name="${n.replace(/"/g, '\\"')}"]`).first().fill(`${word} ${n}`);
    };
    const press = async (p: Page) => {
      const next = spec.next ? p.getByRole('button', { name: spec.next }).first() : p.locator('form button[type=submit], form button:not([type]), form input[type=submit]').first();
      await Promise.all([p.waitForLoadState('load', { timeout: timeoutMs }).catch(() => undefined), next.click({ timeout: 3000 })]);
      await settlePage(p);
    };
    await answer(page, 'alpha');
    await answer(second, 'bravo');
    await press(page);
    await press(second);
    // The first tab is read again as it stands now, the way a person returning to it would see it.
    await page.reload({ waitUntil: 'load', timeout: timeoutMs }).catch(() => undefined);
    await settlePage(page);
    const text = await page.evaluate(() => document.body.innerText + ' ' + Array.from(document.querySelectorAll('input, textarea')).map(i => (i as HTMLInputElement).value).join(' '));
    const own = text.includes('alpha');
    const other = text.includes('bravo');
    if (other && !own) throw new OracleError(`With the wizard open in two tabs of one session, the first tab now shows the second tab's answers ("bravo …") in place of its own ("alpha …"). The application keeps one wizard per session, so one tab silently overwrites the other.`);
    if (!own && !other) throw new InconclusiveError('Not evaluated: the next step shows neither tab\'s answers, so whose answers it carries cannot be read.');
    return `With the wizard open in two tabs, the first tab kept its own answers${other ? ' (the second tab\'s were also shown)' : ''}.`;
  } finally {
    await second.close().catch(() => undefined);
  }
}
