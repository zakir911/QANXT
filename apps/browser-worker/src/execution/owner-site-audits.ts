import type { Page, Request } from 'playwright';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * Checks against something the owner stated in the business rules: the build that should be
 * deployed, a page budget, a click limit, a glossary, a style guide, the logo, a field's default,
 * the cookie policy and the third-party services the application depends on. Each one is asked
 * only because the owner stated what is right; none of them guesses a policy.
 */

const short = (address: string) => { try { const u = new URL(address); return u.pathname + u.search; } catch { return address; } };
const list = (items: string[], max = 6) => items.slice(0, max).join('; ') + (items.length > max ? `; and ${items.length - max} more` : '');
const at = (base: string | undefined, path: string, page: Page) => new URL(path, new URL(base ?? page.url()).origin + '/').toString();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function open(page: Page, address: string): Promise<boolean> {
  const answer = await page.goto(address, { waitUntil: 'load', timeout: 20000 }).catch(() => null);
  return answer !== null && answer.status() < 400;
}

/** SMK-006: the build the application says it is, against the build meant to be deployed. */
export async function assertVersionShown(page: Page, value: string | undefined): Promise<string> {
  const { base, path, version } = JSON.parse(value ?? '{}') as { base?: string; path?: string; version?: string };
  if (!path || !version) throw new InconclusiveError('Not evaluated: no version and address were stated.');
  const url = at(base, path, page);
  const answer = await page.request.get(url, { failOnStatusCode: false, timeout: 15000 });
  if (answer.status() >= 400) throw new InconclusiveError(`Not evaluated: ${short(url)} answered ${answer.status()}, so what it says about the build could not be read.`);
  const text = (await answer.text().catch(() => '')).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ');
  if (new RegExp(`(^|[^\\w.])v?${escape(version)}(?![\\w]|\\.\\d)`, 'i').test(text)) return `${short(url)} shows ${version}, the build meant to be deployed.`;
  const seen = [...new Set([...text.matchAll(/(?:^|[^\w.])v?(\d+\.\d+(?:\.\d+){0,2}(?:[-+][\w.]+)?)(?![\w.])/g)].map(m => m[1]!))];
  throw new OracleError(seen.length > 0
    ? `${short(url)} does not show ${version}, the build meant to be deployed; it shows ${list(seen, 4)}. A different build may have been deployed.`
    : `${short(url)} does not show ${version}, the build meant to be deployed, and shows no version number at all.`);
}

/** PER-004: bytes, requests and unused script on each page against a stated budget. */
export async function assertPageBudget(page: Page, value: string | undefined): Promise<string> {
  const { pages = [], maxBytes, maxRequests, maxUnusedShare } = JSON.parse(value ?? '{}') as { pages?: string[]; maxBytes?: number; maxRequests?: number; maxUnusedShare?: number };
  if (pages.length === 0) throw new InconclusiveError('Not evaluated: no page was mapped to weigh.');
  const over: string[] = []; const measured: string[] = [];
  for (const address of pages.slice(0, 8)) {
    const requests: Request[] = [];
    const seen = (r: Request) => { requests.push(r); };
    page.on('request', seen);
    const coverage = maxUnusedShare !== undefined && page.coverage ? page.coverage : undefined;
    if (coverage) await coverage.startJSCoverage({ resetOnNavigation: false }).catch(() => undefined);
    try {
      if (!await open(page, address)) continue;
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
    } finally { page.off('request', seen); }
    let bytes = 0;
    for (const r of requests) {
      const sizes = await r.sizes().catch(() => null);
      if (sizes) bytes += sizes.responseBodySize + sizes.responseHeadersSize;
    }
    const kb = Math.round(bytes / 1024);
    const parts = [`${kb} KB`, `${requests.length} requests`];
    const problems: string[] = [];
    if (maxBytes !== undefined && bytes > maxBytes) problems.push(`${kb} KB against ${Math.round(maxBytes / 1024)} KB`);
    if (maxRequests !== undefined && requests.length > maxRequests) problems.push(`${requests.length} requests against ${maxRequests}`);
    if (coverage) {
      const entries = await coverage.stopJSCoverage().catch(() => []);
      let total = 0; let used = 0;
      for (const entry of entries) {
        const length = entry.source?.length ?? 0; if (length === 0) continue;
        total += length;
        used += usedBytes(length, entry.functions.flatMap(f => f.ranges));
      }
      if (total > 0) {
        const unused = 1 - used / total;
        parts.push(`${Math.round(unused * 100)}% of script unused`);
        if (unused > maxUnusedShare!) problems.push(`${Math.round(unused * 100)}% of its script never ran, against ${Math.round(maxUnusedShare! * 100)}%`);
      }
    }
    measured.push(`${short(address)}: ${parts.join(', ')}`);
    if (problems.length > 0) over.push(`${short(address)}: ${problems.join(', ')}`);
  }
  if (measured.length === 0) throw new InconclusiveError(`Not evaluated: none of the ${Math.min(pages.length, 8)} pages opened.`);
  if (over.length > 0) throw new OracleError(`Over the stated page budget on ${over.length} of ${measured.length} pages: ${list(over)}.`);
  return `Within the stated budget on all ${measured.length} pages: ${list(measured)}.`;
}

/**
 * Bytes of a script that ran, from V8's block coverage. V8 reports the whole script as one
 * top-level function that ran, with each function or block that did not run as a range nested
 * inside it with a count of zero; the innermost range covering a byte decides it. Painting ranges
 * outermost first, so inner ones overwrite, gives that.
 */
export function usedBytes(length: number, ranges: Array<{ startOffset: number; endOffset: number; count: number }>): number {
  const ran = new Uint8Array(length);
  const ordered = [...ranges].sort((a, b) => a.startOffset - b.startOffset || (b.endOffset - b.startOffset) - (a.endOffset - a.startOffset));
  for (const r of ordered) ran.fill(r.count > 0 ? 1 : 0, Math.max(0, r.startOffset), Math.min(length, r.endOffset));
  let used = 0;
  for (const b of ran) used += b;
  return used;
}

/** USA-001: is a screen reachable from the start page within the stated number of clicks? */
export async function assertReachableWithin(page: Page, value: string | undefined): Promise<string> {
  const { base, target, clicks } = JSON.parse(value ?? '{}') as { base?: string; target?: string; clicks?: number };
  if (!target || !clicks) throw new InconclusiveError('Not evaluated: no screen and click limit were stated.');
  const start = at(base, '/', page);
  const origin = new URL(start).origin;
  const goal = new URL(target, start).pathname.replace(/\/+$/, '') || '/';
  const key = (u: string) => { const x = new URL(u); return (x.pathname.replace(/\/+$/, '') || '/') + x.search; };
  const seen = new Set<string>([key(start)]); let frontier = [start]; let opened = 0;
  for (let depth = 1; depth <= clicks; depth++) {
    const next: string[] = [];
    for (const address of frontier) {
      if (opened >= 120) break;
      if (!await open(page, address)) continue; opened++;
      const links = await page.$$eval('a[href]', anchors => anchors
        .filter(a => { const r = (a as HTMLElement).getBoundingClientRect(); const s = getComputedStyle(a); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden'; })
        .map(a => (a as HTMLAnchorElement).href)).catch(() => [] as string[]);
      for (const href of links) {
        let u: URL; try { u = new URL(href); } catch { continue; }
        if (u.origin !== origin || /\b(logout|sign-?out|log-?out)\b/i.test(u.pathname)) continue;
        u.hash = '';
        if ((u.pathname.replace(/\/+$/, '') || '/') === goal) return `${goal} is reached in ${depth} click${depth === 1 ? '' : 's'} from the start page, within the stated ${clicks}.`;
        if (!seen.has(key(u.toString()))) { seen.add(key(u.toString())); next.push(u.toString()); }
      }
    }
    frontier = next;
  }
  if (opened >= 120) throw new InconclusiveError(`Not evaluated: ${opened} pages were followed without reaching ${goal} within ${clicks} clicks, and the search stopped there.`);
  throw new OracleError(`${goal} cannot be reached from the start page in ${clicks} click${clicks === 1 ? '' : 's'} or fewer by following the links a person sees (${opened} pages followed). The stated limit for this task is ${clicks}.`);
}

/** UIV-015: a term the glossary says is wrong, anywhere on the mapped pages. */
export async function assertGlossary(page: Page, value: string | undefined): Promise<string> {
  const { pages = [], terms = [] } = JSON.parse(value ?? '{}') as { pages?: string[]; terms?: Array<{ right: string; wrong: string[] }> };
  if (terms.length === 0 || pages.length === 0) throw new InconclusiveError('Not evaluated: no glossary or no page to read.');
  const found: string[] = []; let read = 0;
  for (const address of pages.slice(0, 12)) {
    if (!await open(page, address)) continue; read++;
    const text = await page.evaluate(() => (document.body?.innerText ?? '').replace(/\s+/g, ' ')).catch(() => '');
    for (const term of terms) for (const wrong of term.wrong) {
      const m = new RegExp(`(?<![\\w-])${escape(wrong)}(?![\\w-])`, 'i').exec(text);
      if (m) found.push(`"${m[0]}" on ${short(address)} where the glossary says "${term.right}" (…${text.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30).trim()}…)`);
    }
  }
  if (read === 0) throw new InconclusiveError('Not evaluated: none of the pages opened.');
  if (found.length > 0) throw new OracleError(`${found.length} use${found.length === 1 ? '' : 's'} of a name the glossary rules out: ${list(found, 5)}.`);
  return `None of the ${terms.reduce((n, t) => n + t.wrong.length, 0)} names the glossary rules out appears on the ${read} pages read.`;
}

/** UIV-008: fonts and colours in use against the style guide's approved values. */
export async function assertStyleGuide(page: Page, value: string | undefined): Promise<string> {
  const { pages = [], fonts = [], colours = [] } = JSON.parse(value ?? '{}') as { pages?: string[]; fonts?: string[]; colours?: string[] };
  if (pages.length === 0 || (fonts.length === 0 && colours.length === 0)) throw new InconclusiveError('Not evaluated: no style guide or no page to read.');
  const approvedFonts = new Set(fonts.map(f => f.toLowerCase().replace(/["']/g, '').trim()));
  const approvedColours = new Set(colours.map(normaliseColour).filter((c): c is string => c !== null));
  const offFont = new Map<string, string>(); const offColour = new Map<string, string>(); let read = 0;
  for (const address of pages.slice(0, 8)) {
    if (!await open(page, address)) continue; read++;
    const used = await page.evaluate(() => {
      const out: Array<{ font: string; color: string; background: string; where: string }> = [];
      for (const el of Array.from(document.querySelectorAll('body *'))) {
        const r = (el as HTMLElement).getBoundingClientRect(); if (r.width === 0 || r.height === 0) continue;
        const own = Array.from(el.childNodes).some(n => n.nodeType === 3 && (n.textContent ?? '').trim().length > 0);
        const s = getComputedStyle(el);
        const where = el.tagName.toLowerCase() + (el.id ? `#${el.id}` : '') + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/)[0] : '');
        out.push({ font: own ? s.fontFamily : '', color: own ? s.color : '', background: s.backgroundColor, where });
      }
      return out.slice(0, 4000);
    }).catch(() => []);
    for (const u of used) {
      if (approvedFonts.size > 0 && u.font) {
        const first = u.font.split(',')[0]!.replace(/["']/g, '').trim().toLowerCase();
        if (first && !approvedFonts.has(first) && !offFont.has(first)) offFont.set(first, `${u.where} on ${short(address)}`);
      }
      if (approvedColours.size > 0) for (const c of [u.color, u.background]) {
        const n = normaliseColour(c); if (n === null) continue;
        if (!approvedColours.has(n) && !offColour.has(n)) offColour.set(n, `${u.where} on ${short(address)}`);
      }
    }
  }
  if (read === 0) throw new InconclusiveError('Not evaluated: none of the pages opened.');
  const problems = [
    ...[...offFont].map(([f, w]) => `font "${f}" (first seen on ${w})`),
    ...[...offColour].map(([c, w]) => `colour ${c} (first seen on ${w})`)
  ];
  if (problems.length > 0) throw new OracleError(`${problems.length} value${problems.length === 1 ? '' : 's'} not in the style guide on the ${read} pages read: ${list(problems, 8)}.`);
  return `Every font and colour on the ${read} pages read is one the style guide approves.`;
}

/** A colour as #rrggbb; null for transparent or anything unreadable. */
export function normaliseColour(colour: string): string | null {
  const c = colour.trim().toLowerCase();
  let m = /^#([0-9a-f]{3})$/.exec(c);
  if (m) return '#' + m[1]!.split('').map(x => x + x).join('');
  if ((m = /^#([0-9a-f]{6})$/.exec(c))) return '#' + m[1];
  m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(c);
  if (!m) return null;
  if (m[4] !== undefined && (m[4] === '0' || m[4] === '0%' || Number(m[4].replace('%', '')) === 0)) return null;
  return '#' + [m[1], m[2], m[3]].map(x => Number(x).toString(16).padStart(2, '0')).join('');
}

/** UIV-010: the logo is neither stretched nor drawn larger than its own pixels. */
export async function assertLogoUndistorted(page: Page, value: string | undefined): Promise<string> {
  const { base, selector } = JSON.parse(value ?? '{}') as { base?: string; selector?: string };
  if (!selector) throw new InconclusiveError('Not evaluated: no logo was named.');
  if (!await open(page, at(base, '/', page))) throw new InconclusiveError('Not evaluated: the start page did not open.');
  const logo = await page.$eval(selector, el => {
    const img = el.tagName === 'IMG' ? el as HTMLImageElement : el.querySelector('img');
    const box = (img ?? el).getBoundingClientRect();
    const fit = img ? getComputedStyle(img).objectFit : '';
    return { isImage: !!img, svg: !!img && /\.svg(\?|$)/i.test(img.currentSrc || img.src), complete: img?.complete ?? false,
      naturalWidth: img?.naturalWidth ?? 0, naturalHeight: img?.naturalHeight ?? 0, width: box.width, height: box.height, fit, ratio: window.devicePixelRatio };
  }).catch(() => null);
  if (!logo) throw new OracleError(`The logo ${selector} is not on the start page.`);
  if (!logo.isImage) throw new InconclusiveError(`Not evaluated: ${selector} is not an image, so its own size cannot be compared.`);
  if (!logo.complete || logo.naturalWidth === 0) throw new OracleError(`The logo ${selector} did not load.`);
  const problems: string[] = [];
  const natural = logo.naturalWidth / logo.naturalHeight; const drawn = logo.width / logo.height;
  if (!['contain', 'cover', 'scale-down'].includes(logo.fit) && Math.abs(drawn / natural - 1) > 0.03)
    problems.push(`it is drawn at ${Math.round(logo.width)}×${Math.round(logo.height)}, a shape of ${drawn.toFixed(2)} where the image is ${logo.naturalWidth}×${logo.naturalHeight} (${natural.toFixed(2)}), so it is stretched`);
  if (!logo.svg && logo.naturalWidth < logo.width * Math.min(logo.ratio, 2) * 0.98)
    problems.push(`its image is ${logo.naturalWidth} pixels wide and is drawn ${Math.round(logo.width)} wide at a pixel ratio of ${logo.ratio}, so it is enlarged and looks soft`);
  if (problems.length > 0) throw new OracleError(`The logo ${selector}: ${problems.join('; ')}.`);
  return `The logo ${selector} keeps its shape and has enough pixels for how it is drawn (${logo.naturalWidth}×${logo.naturalHeight} shown at ${Math.round(logo.width)}×${Math.round(logo.height)}).`;
}

/** FUN-023, DAT-003: a field's value when the screen opens, against the value stated. */
export async function assertFieldDefault(page: Page, value: string | undefined): Promise<string> {
  const { base, path, field, expected } = JSON.parse(value ?? '{}') as { base?: string; path?: string; field?: string; expected?: string };
  if (!path || field === undefined || expected === undefined) throw new InconclusiveError('Not evaluated: no screen, field and value were stated.');
  if (!await open(page, at(base, path, page))) throw new InconclusiveError(`Not evaluated: ${path} did not open.`);
  // A label wrapping a list carries the list's options in its name, so an exact match misses it;
  // a loose match is used only when it finds exactly one field.
  let control = page.getByLabel(field, { exact: true });
  if (await control.count() === 0) control = page.getByLabel(field);
  const count = await control.count();
  if (count === 0) throw new InconclusiveError(`Not evaluated: no field labelled "${field}" on ${path}.`);
  if (count > 1) throw new InconclusiveError(`Not evaluated: ${count} fields on ${path} are labelled "${field}", so which one is meant is not clear.`);
  const actual = await control.evaluate(el => {
    if (el instanceof HTMLSelectElement) return el.selectedOptions[0]?.textContent?.trim() ?? '';
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) return el.checked ? 'checked' : 'unchecked';
    return (el as HTMLInputElement | HTMLTextAreaElement).value ?? '';
  });
  const same = actual.trim() === expected.trim();
  if (!same) throw new OracleError(`"${field}" on ${path} opens as ${actual === '' ? 'empty' : `"${actual}"`}; the stated default is ${expected === '' ? 'empty' : `"${expected}"`}.`);
  return `"${field}" on ${path} opens as ${expected === '' ? 'empty' : `"${expected}"`}, as stated.`;
}

/** CMP-003: cookies the application sets that the cookie policy does not list. */
export async function assertCookiesListed(page: Page, value: string | undefined): Promise<string> {
  const { pages = [], allowed = [] } = JSON.parse(value ?? '{}') as { pages?: string[]; allowed?: string[] };
  if (allowed.length === 0 || pages.length === 0) throw new InconclusiveError('Not evaluated: no cookie policy or no page to visit.');
  const patterns = allowed.map(a => new RegExp(`^${a.split('*').map(escape).join('.*')}$`, 'i'));
  let read = 0;
  for (const address of pages.slice(0, 8)) if (await open(page, address)) read++;
  if (read === 0) throw new InconclusiveError('Not evaluated: none of the pages opened.');
  const cookies = await page.context().cookies();
  const unlisted = [...new Map(cookies.filter(c => !patterns.some(p => p.test(c.name))).map(c => [c.name, c])).values()];
  if (unlisted.length > 0) throw new OracleError(`${unlisted.length} cookie${unlisted.length === 1 ? ' is' : 's are'} set that the cookie policy does not list: ${list(unlisted.map(c => `${c.name} (from ${c.domain})`), 8)}.`);
  return `All ${cookies.length} cookies set while visiting ${read} pages are listed in the cookie policy.`;
}

/** SMK-016: each third-party service the application depends on answers as stated. */
export async function assertServicesAnswer(page: Page, value: string | undefined): Promise<string> {
  const { services = [] } = JSON.parse(value ?? '{}') as { services?: Array<{ url: string; status: number }> };
  if (services.length === 0) throw new InconclusiveError('Not evaluated: no third-party service was stated.');
  const failed: string[] = []; const ok: string[] = [];
  for (const s of services) {
    const answer = await page.request.get(s.url, { failOnStatusCode: false, timeout: 15000, maxRedirects: 0 }).catch((e: Error) => e);
    if (answer instanceof Error) failed.push(`${s.url} did not answer (${answer.message.split('\n')[0]})`);
    else if (answer.status() !== s.status) failed.push(`${s.url} answered ${answer.status()}, not ${s.status}`);
    else ok.push(new URL(s.url).host);
  }
  if (failed.length > 0) throw new OracleError(`${failed.length} of ${services.length} third-party service${services.length === 1 ? '' : 's'} did not answer as stated: ${list(failed)}. Tests that depend on them may fail for that reason rather than the application's.`);
  return `All ${services.length} third-party services answered as stated: ${ok.join(', ')}.`;
}
