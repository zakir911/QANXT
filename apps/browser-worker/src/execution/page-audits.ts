import type { Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { refuseNonHtml } from './focus-oracles.js';
import { checkAccessibility } from './accessibility-runner.js';

/**
 * Page checks that need no knowledge of the application, added for the audit's P2 and P3 items.
 * Each one runs on the page as the test opened it, reads what is drawn, and reports every
 * problem it finds at once. Where a page shape is common and harmless the check steps around it
 * and says so in its comment, because a false bug costs more than a missed one.
 */

const short = (address: string) => { try { const u = new URL(address); return u.pathname + u.search; } catch { return address; } };
const list = (items: string[], max = 8) => items.slice(0, max).join('; ') + (items.length > max ? `; and ${items.length - max} more` : '');

// ---------------------------------------------------------------------------------------
// ACC-005, USA-008: personal fields say what they hold
// ---------------------------------------------------------------------------------------

/** The autocomplete token a field with this label should carry, or undefined when the label is not personal. */
export function expectedAutocomplete(label: string): string | undefined {
  const l = label.toLowerCase();
  if (/\b(e-?mail)\b/.test(l)) return 'email';
  if (/\b(phone|mobile|telephone|tel)\b/.test(l)) return 'tel';
  if (/\b(first|given)\s*name\b|\bforename\b/.test(l)) return 'given-name';
  if (/\b(last|family)\s*name\b|\bsurname\b/.test(l)) return 'family-name';
  if (/\bfull\s*name\b|^\s*name\s*$|\byour name\b/.test(l)) return 'name';
  if (/\b(post\s*code|postal code|zip)\b/.test(l)) return 'postal-code';
  if (/\b(address line|street|address)\b/.test(l) && !/e-?mail|ip|web/.test(l)) return 'street-address or address-line1';
  if (/\b(town|city)\b/.test(l)) return 'address-level2';
  if (/\bcountry\b/.test(l)) return 'country or country-name';
  if (/\b(date of birth|birth ?date|dob)\b/.test(l)) return 'bday';
  return undefined;
}

export async function assertPersonalAutocomplete(page: Page): Promise<void> {
  await refuseNonHtml(page);
  const fields = await page.evaluate(() => Array.from(document.querySelectorAll('input:not([type=hidden]):not([type=password]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]), select, textarea'))
    .filter(e => (e as HTMLElement).offsetParent !== null)
    .map(e => {
      const input = e as HTMLInputElement;
      const byFor = input.id ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`) : null;
      const label = (input.getAttribute('aria-label') || byFor?.textContent || input.closest('label')?.textContent || input.placeholder || input.name || '').replace(/\s+/g, ' ').trim();
      return { label, autocomplete: (input.getAttribute('autocomplete') ?? '').trim().toLowerCase(), search: input.type === 'search' || input.getAttribute('role') === 'searchbox' };
    }));
  const missing: string[] = [];
  let personal = 0;
  for (const f of fields) {
    if (f.search) continue;
    const want = expectedAutocomplete(f.label);
    if (!want) continue;
    personal++;
    // "off" is a choice the application made on purpose (a one-time code, a search); it is still
    // reported, because WCAG 1.3.5 asks for the purpose on fields about the user.
    if (f.autocomplete === '' || f.autocomplete === 'off' || f.autocomplete === 'on') missing.push(`"${f.label}" has ${f.autocomplete ? `autocomplete="${f.autocomplete}"` : 'no autocomplete'} (expected ${want})`);
  }
  if (personal === 0) throw new InconclusiveError('Not evaluated: the page has no field asking for a name, email, phone, address or date of birth.');
  if (missing.length > 0) throw new OracleError(`${missing.length} of ${personal} fields asking about the user do not say what they hold, so browsers and assistive tools cannot fill or announce them (WCAG 1.3.5): ${list(missing)}.`);
}

// ---------------------------------------------------------------------------------------
// ACC-010: WCAG 1.4.12 text spacing
// ---------------------------------------------------------------------------------------

const SPACING_CSS = '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';

async function clippedText(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const e of Array.from(document.querySelectorAll('body *'))) {
      const el = e as HTMLElement;
      if (!el.innerText || el.children.length > 0 && el.innerText.trim() === '') continue;
      if (el.offsetParent === null) continue;
      const own = Array.from(el.childNodes).some(n => n.nodeType === 3 && (n.textContent ?? '').trim().length > 0);
      if (!own) continue;
      const s = getComputedStyle(el);
      const hidesX = s.overflowX === 'hidden' || s.overflowX === 'clip';
      const hidesY = s.overflowY === 'hidden' || s.overflowY === 'clip';
      // An ellipsis is the design announcing it shortens text; the full text is usually a title.
      if (s.textOverflow === 'ellipsis') continue;
      // A visually-hidden helper is 1px by design.
      if (el.clientWidth <= 2 || el.clientHeight <= 2) continue;
      if ((hidesX && el.scrollWidth > el.clientWidth + 2) || (hidesY && el.scrollHeight > el.clientHeight + 2)) {
        out.push(`${el.tagName.toLowerCase()} "${el.innerText.replace(/\s+/g, ' ').trim().slice(0, 40)}"`);
      }
    }
    return out;
  });
}

export async function assertTextSpacingHolds(page: Page): Promise<void> {
  await refuseNonHtml(page);
  const before = new Set(await clippedText(page));
  const tag = await page.addStyleTag({ content: SPACING_CSS });
  try {
    await page.waitForTimeout(150);
    const after = (await clippedText(page)).filter(t => !before.has(t));
    if (after.length > 0) throw new OracleError(`With the text spacing WCAG 1.4.12 lets a reader set (line height 1.5, letter spacing 0.12em, word spacing 0.16em, paragraph spacing 2em), ${after.length} piece(s) of text are cut off that were whole before: ${list(after)}.`);
  } finally {
    await tag.evaluate(e => (e as Element).remove()).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------------------
// ACC-014: a skip link moves focus past the navigation
// ---------------------------------------------------------------------------------------

export async function assertSkipLinkWorks(page: Page): Promise<void> {
  await refuseNonHtml(page);
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0); });
  await page.locator('body').focus().catch(() => undefined);
  await page.keyboard.press('Tab');
  const first = await page.evaluate(() => {
    const a = document.activeElement as HTMLAnchorElement | null;
    if (!a || a === document.body) return null;
    return { text: (a.innerText || a.getAttribute('aria-label') || '').trim(), href: a.getAttribute('href') ?? '' };
  });
  if (!first || !/skip|jump to|go to (main )?content/i.test(first.text) || !first.href.startsWith('#')) {
    throw new InconclusiveError(`Not evaluated: the first control reached by Tab is ${first ? `"${first.text || 'unnamed'}"` : 'nothing'}, not a skip link. Whether the page needs one is axe's "bypass" rule, run by the accessibility test.`);
  }
  const target = first.href.slice(1);
  if (target === '') throw new OracleError(`The skip link "${first.text}" points at "#", which goes nowhere.`);
  const exists = await page.evaluate(t => document.getElementById(t) !== null || document.getElementsByName(t).length > 0, target);
  if (!exists) throw new OracleError(`The skip link "${first.text}" points at #${target}, and nothing on the page has that id.`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  await page.keyboard.press('Tab');
  const landed = await page.evaluate(t => {
    const target = document.getElementById(t) ?? document.getElementsByName(t)[0];
    const active = document.activeElement;
    if (!target || !active) return { ok: false, at: 'nothing' };
    const inside = target === active || target.contains(active) || !!(target.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING);
    const nav = active.closest('nav, header, [role=navigation], [role=banner]');
    return { ok: inside && !nav, at: `${active.tagName.toLowerCase()} "${((active as HTMLElement).innerText || active.getAttribute('aria-label') || '').trim().slice(0, 40)}"` };
  }, target);
  if (!landed.ok) throw new OracleError(`After pressing the skip link "${first.text}", the next Tab reached ${landed.at}, which is not past the navigation: focus did not move to #${target}.`);
}

// ---------------------------------------------------------------------------------------
// ACC-020: WCAG 2.5.8 target size (minimum)
// ---------------------------------------------------------------------------------------

export async function assertTargetSize(page: Page): Promise<void> {
  await refuseNonHtml(page);
  const small = await page.evaluate(() => {
    const targets = Array.from(document.querySelectorAll('button, a[href], input:not([type=hidden]), select, [role=button], [role=link], [role=checkbox], [role=tab]'))
      .filter(e => (e as HTMLElement).offsetParent !== null)
      .map(e => ({ e, r: e.getBoundingClientRect() }))
      .filter(t => t.r.width > 0 && t.r.height > 0);
    const out: string[] = [];
    for (const t of targets) {
      if (t.r.width >= 24 && t.r.height >= 24) continue;
      // Inline exception: a link inside a sentence is sized by the text around it.
      const parent = t.e.parentElement;
      if (t.e.tagName === 'A' && parent && /^(P|LI|TD|SPAN|DD|LABEL)$/.test(parent.tagName) && (parent.textContent ?? '').trim().length > (t.e.textContent ?? '').trim().length + 15) continue;
      // A checkbox or radio inside its label takes the label's size as its target.
      if ((t.e as HTMLInputElement).type === 'checkbox' || (t.e as HTMLInputElement).type === 'radio') {
        const label = t.e.closest('label') ?? (t.e.id ? document.querySelector(`label[for="${CSS.escape(t.e.id)}"]`) : null);
        if (label) { const lr = label.getBoundingClientRect(); if (lr.height >= 24 && lr.width >= 24) continue; }
      }
      // Spacing exception: a 24px circle on its centre touches no other target.
      const cx = t.r.left + t.r.width / 2, cy = t.r.top + t.r.height / 2;
      const crowded = targets.some(o => o !== t && !o.e.contains(t.e) && !t.e.contains(o.e) && Math.hypot(Math.max(o.r.left - cx, 0, cx - o.r.right), Math.max(o.r.top - cy, 0, cy - o.r.bottom)) < 12);
      if (!crowded) continue;
      const name = ((t.e as HTMLElement).innerText || t.e.getAttribute('aria-label') || (t.e as HTMLInputElement).name || '').trim().slice(0, 30);
      out.push(`${t.e.tagName.toLowerCase()}${name ? ` "${name}"` : ''} is ${Math.round(t.r.width)}x${Math.round(t.r.height)}px`);
    }
    return out;
  });
  if (small.length > 0) throw new OracleError(`${small.length} control(s) are smaller than 24 by 24 pixels and too close to another control to be pressed reliably (WCAG 2.5.8): ${list(small)}.`);
}

// ---------------------------------------------------------------------------------------
// UIV-011: dark mode
// ---------------------------------------------------------------------------------------

export async function assertDarkModeReadable(page: Page, timeoutMs: number): Promise<void> {
  await refuseNonHtml(page);
  const supports = await page.evaluate(() => {
    const sheets = Array.from(document.styleSheets);
    const rule = (r: CSSRule): boolean => (r instanceof CSSMediaRule && /prefers-color-scheme:\s*dark/.test(r.conditionText)) || ('cssRules' in r && Array.from((r as CSSGroupingRule).cssRules ?? []).some(rule));
    const css = sheets.some(s => { try { return Array.from(s.cssRules).some(rule); } catch { return false; } });
    const meta = /dark/.test(document.querySelector('meta[name=color-scheme]')?.getAttribute('content') ?? '') || /dark/.test(getComputedStyle(document.documentElement).colorScheme);
    return css || meta;
  });
  if (!supports) throw new InconclusiveError('Not evaluated: the page declares no dark colour scheme (no prefers-color-scheme rule and no color-scheme), so a reader asking for dark mode sees the same page.');
  await page.emulateMedia({ colorScheme: 'dark' });
  try {
    await page.reload({ waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await settlePage(page);
    const result = await checkAccessibility(page, { standards: ['wcag2aa'] });
    const contrast = result.violations.filter(v => v.id === 'color-contrast');
    if (contrast.length > 0) {
      const nodes = contrast.flatMap(v => v.nodes).map(n => String(n.target));
      throw new OracleError(`In dark mode, ${nodes.length} element(s) fail WCAG colour contrast: ${list(nodes)}.`);
    }
  } finally {
    await page.emulateMedia({ colorScheme: 'light' }).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------------------
// UIV-016: one format per kind of value
// ---------------------------------------------------------------------------------------

const DATE_FORMATS: Array<[string, RegExp]> = [
  ['2026-03-31', /\b\d{4}-\d{2}-\d{2}\b/g],
  ['31/03/2026', /\b\d{1,2}\/\d{1,2}\/\d{4}\b/g],
  ['31.03.2026', /\b\d{1,2}\.\d{1,2}\.\d{4}\b/g],
  ['31 Mar 2026', /\b\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{4}\b/g],
  ['Mar 31, 2026', /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}, \d{4}\b/g]
];
const MONEY_FORMATS: Array<[string, RegExp]> = [
  ['£1,234.56', /[£$€]\s?\d{1,3}(?:,\d{3})*\.\d{2}\b/g],
  ['£1234.56', /[£$€]\s?\d{4,}\.\d{2}\b/g],
  ['1.234,56 €', /\b\d{1,3}(?:\.\d{3})*,\d{2}\s?[€£$]/g],
  ['GBP 1,234.56', /\b(?:GBP|USD|EUR)\s?\d[\d,]*\.\d{2}\b/g],
  ['£1,234', /[£$€]\s?\d{1,3}(?:,\d{3})+(?![.\d])/g]
];

export function formatsIn(text: string): { dates: Map<string, string>; money: Map<string, string> } {
  const read = (formats: Array<[string, RegExp]>) => {
    const found = new Map<string, string>();
    for (const [name, re] of formats) { const m = text.match(re); if (m) found.set(name, m[0]); }
    return found;
  };
  const dates = read(DATE_FORMATS);
  // 1,234 without pence beside amounts with pence is two formats; £1234.56 and £12.00 are not
  // distinguishable below a thousand, so the thousands forms only count with a separator choice.
  return { dates, money: read(MONEY_FORMATS) };
}

export async function assertOneFormatPerKind(page: Page): Promise<void> {
  await refuseNonHtml(page);
  const text = await page.evaluate(() => document.body?.innerText ?? '');
  const { dates, money } = formatsIn(text);
  const problems: string[] = [];
  if (dates.size > 1) problems.push(`dates are written ${dates.size} ways (${[...dates.values()].map(v => `"${v}"`).join(', ')})`);
  if (money.size > 1) problems.push(`amounts are written ${money.size} ways (${[...money.values()].map(v => `"${v}"`).join(', ')})`);
  if (problems.length > 0) throw new OracleError(`On one page, ${problems.join(', and ')}. A reader comparing values should see one format for each kind.`);
}

// ---------------------------------------------------------------------------------------
// UIV-018: images load and are not stretched
// ---------------------------------------------------------------------------------------

export async function assertImagesSound(page: Page): Promise<void> {
  await refuseNonHtml(page);
  await page.evaluate(async () => {
    for (const img of Array.from(document.images)) { img.loading = 'eager'; }
    await Promise.all(Array.from(document.images).map(img => img.complete ? null : new Promise(r => { img.onload = img.onerror = r; setTimeout(r, 3000); })));
  });
  const problems = await page.evaluate(() => Array.from(document.images).flatMap(img => {
    const name = img.alt || img.getAttribute('src') || 'an image';
    const r = img.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || img.offsetParent === null) return [];
    if (img.complete && img.naturalWidth === 0) return [`"${name}" did not load`];
    const fit = getComputedStyle(img).objectFit;
    if (fit === 'cover' || fit === 'contain' || fit === 'scale-down') return [];
    if (/\.svg(\?|$)/i.test(img.currentSrc)) return [];
    const natural = img.naturalWidth / img.naturalHeight, drawn = r.width / r.height;
    const skew = Math.abs(drawn - natural) / natural;
    return skew > 0.05 ? [`"${name}" is drawn ${Math.round(r.width)}x${Math.round(r.height)} from a ${img.naturalWidth}x${img.naturalHeight} image, stretched by ${Math.round(skew * 100)}%`] : [];
  }));
  if (problems.length > 0) throw new OracleError(`${problems.length} image(s) are broken or distorted: ${list(problems)}.`);
}

// ---------------------------------------------------------------------------------------
// UIV-017: a page has its own title, and the site an icon
// ---------------------------------------------------------------------------------------

export async function assertOwnTitle(page: Page, value: string | undefined): Promise<void> {
  await refuseNonHtml(page);
  let others: Array<{ route: string; title: string }> = [];
  try { others = (JSON.parse(value ?? '{}') as { others?: typeof others }).others ?? []; } catch { others = []; }
  const title = (await page.title()).trim();
  const problems: string[] = [];
  if (title === '') problems.push('the page has no title, so a tab, a bookmark and a screen reader all announce nothing');
  else {
    const same = others.filter(o => o.title.trim().toLowerCase() === title.toLowerCase()).map(o => o.route);
    if (same.length > 0) problems.push(`its title "${title}" is the same as ${same.slice(0, 5).join(', ')}${same.length > 5 ? ` and ${same.length - 5} more` : ''}, so the tabs cannot be told apart`);
  }
  const icon = await page.evaluate(() => (document.querySelector('link[rel~=icon]') as HTMLLinkElement | null)?.href ?? new URL('/favicon.ico', location.href).href);
  const answer = await page.request.get(icon, { failOnStatusCode: false, timeout: 5000 }).catch(() => null);
  const type = answer?.headers()['content-type'] ?? '';
  if (!answer || answer.status() >= 400 || /text\/html/.test(type)) problems.push(`the site icon ${short(icon)} ${answer ? (answer.status() >= 400 ? `answers ${answer.status()}` : 'answers a web page') : 'does not answer'}`);
  if (problems.length > 0) throw new OracleError(`${problems.join('; and ')}.`);
}

// ---------------------------------------------------------------------------------------
// USA-018: controls say what they do
// ---------------------------------------------------------------------------------------

const GENERIC = /^(click here|here|submit|ok|okay|go|more|read more|learn more|link|button|continue here|this)$/i;

export async function assertSpecificControlNames(page: Page): Promise<void> {
  await refuseNonHtml(page);
  const vague = await page.evaluate(src => {
    const generic = new RegExp(src, 'i');
    const seen = new Map<string, number>();
    for (const e of Array.from(document.querySelectorAll('a[href], button, input[type=submit], [role=button]'))) {
      if ((e as HTMLElement).offsetParent === null) continue;
      const visible = ((e as HTMLElement).innerText || (e as HTMLInputElement).value || '').replace(/\s+/g, ' ').trim();
      const accessible = (e.getAttribute('aria-label') || '').trim();
      // An accessible name that adds what the visible word leaves out ("Read more about fees") is the fix.
      if (!generic.test(visible) || (accessible && !generic.test(accessible))) continue;
      seen.set(visible, (seen.get(visible) ?? 0) + 1);
    }
    return [...seen.entries()].map(([t, n]) => `"${t}"${n > 1 ? ` (${n} times)` : ''}`);
  }, GENERIC.source);
  if (vague.length > 0) throw new OracleError(`Controls named only ${vague.join(', ')} do not say what they do out of context, which is how a screen reader's list of links presents them. Name the action or the destination, as in "Download the statement" or "Read more about fees".`);
}

// ---------------------------------------------------------------------------------------
// USA-009: a page leads somewhere
// ---------------------------------------------------------------------------------------

export async function assertLeadsSomewhere(page: Page): Promise<void> {
  await refuseNonHtml(page);
  const ways = await page.evaluate(() => {
    const here = location.href.split('#')[0];
    const links = Array.from(document.querySelectorAll('a[href]')).filter(a => (a as HTMLElement).offsetParent !== null)
      .map(a => (a as HTMLAnchorElement).href.split('#')[0] ?? '').filter(h => h !== '' && h !== here && !h.startsWith('javascript:'));
    const buttons = Array.from(document.querySelectorAll('button, [role=button], [role=link], input[type=submit]')).filter(b => (b as HTMLElement).offsetParent !== null && !(b as HTMLButtonElement).disabled);
    return { links: links.length, buttons: buttons.length };
  });
  if (ways.links === 0 && ways.buttons === 0) throw new OracleError(`${short(page.url())} has no link and no control: a person who lands here can only use the browser's Back button.`);
}
