import type { Browser, BrowserContext, Page, Response } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { refuseNonHtml } from './focus-oracles.js';
import { problemsAtWidth, readLayoutProblems } from './page-sweeps.js';
import { watchSettling } from '../browser/settle.js';

/**
 * More checks for the audit's P2 and P3 items: how a page behaves outside the one browser
 * set-up a test normally uses (no script, another language, other pixel ratios, a content
 * blocker, offline), what its responses say about caching and compression, and the
 * application-wide questions (a missing address, a health address, indexing). Each one
 * compares against the page as it is normally, or against a control request, so that what is
 * reported is the difference and not the page's ordinary state.
 */

const short = (address: string) => { try { const u = new URL(address); return u.pathname + u.search; } catch { return address; } };
const list = (items: string[], max = 6) => items.slice(0, max).join('; ') + (items.length > max ? `; and ${items.length - max} more` : '');

/** A second context in the same browser carrying the test's session, so the comparison is about the one setting changed. */
async function sibling(page: Page, options: Parameters<Browser['newContext']>[0]): Promise<BrowserContext> {
  const browser = page.context().browser();
  if (!browser) throw new InconclusiveError('Not evaluated: this browser cannot open a second context to compare with.');
  const storageState = await page.context().storageState().catch(() => undefined);
  const viewport = page.viewportSize() ?? { width: 1280, height: 800 };
  return browser.newContext({ viewport, storageState, ignoreHTTPSErrors: true, ...options });
}

async function textOf(page: Page): Promise<string> {
  return page.evaluate(() => (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim()).catch(() => '');
}

// ---------------------------------------------------------------------------------------
// NEG-034: with JavaScript off
// ---------------------------------------------------------------------------------------

export async function assertWorksWithoutScript(page: Page, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const url = page.url();
  const context = await sibling(page, { javaScriptEnabled: false });
  try {
    const other = await context.newPage();
    const answer = await other.goto(url, { waitUntil: 'load', timeout: timeoutMs }).catch(() => null);
    const text = await textOf(other);
    if (answer && answer.status() >= 500) throw new OracleError(`With JavaScript turned off, ${short(url)} answered HTTP ${answer.status()}.`);
    if (text.length < 15) {
      throw new OracleError(`With JavaScript turned off, ${short(url)} is blank: it shows ${text.length === 0 ? 'no text at all' : `only "${text}"`}, not even a message that JavaScript is needed. A <noscript> message, or content rendered on the server, tells a person whose browser blocks scripts what is wrong.`);
    }
    const noscript = await other.evaluate(() => Array.from(document.querySelectorAll('noscript')).some(n => (n.textContent ?? '').trim().length > 0));
    return noscript ? `With JavaScript turned off the page says so: "${text.slice(0, 80)}".` : `With JavaScript turned off the page still shows ${text.length} characters of its own.`;
  } finally {
    await context.close().catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------------------
// PER-005 and DEP-011: what the static files say about caching and compression
// ---------------------------------------------------------------------------------------

interface Asset { url: string; type: string; status: number; headers: Record<string, string>; size: number }

async function loadAssets(page: Page, timeoutMs: number): Promise<{ document: Asset | null; assets: Asset[] }> {
  const origin = new URL(page.url()).origin;
  const seen: Promise<Asset | null>[] = [];
  const onResponse = (response: Response) => {
    const url = response.url();
    if (!url.startsWith(origin)) return;
    seen.push((async () => {
      const body = await response.body().catch(() => null);
      return { url, type: response.request().resourceType(), status: response.status(), headers: response.headers(), size: body?.length ?? 0 };
    })());
  };
  page.on('response', onResponse);
  try {
    await page.goto(page.url(), { waitUntil: 'load', timeout: timeoutMs });
    await settlePage(page);
  } finally {
    page.off('response', onResponse);
  }
  // In address order, so a message lists the same files the same way whichever answered first.
  const all = (await Promise.all(seen)).filter((a): a is Asset => a !== null && a.status >= 200 && a.status < 300).sort((a, b) => a.url.localeCompare(b.url));
  return { document: all.find(a => a.type === 'document') ?? null, assets: all.filter(a => a.type !== 'document') };
}

/** Whether a response can be kept and reused, or at least revalidated cheaply. */
export function cachePolicy(headers: Record<string, string>): 'kept' | 'revalidated' | 'never' {
  const cc = (headers['cache-control'] ?? '').toLowerCase();
  if (/no-store/.test(cc)) return 'never';
  const maxAge = /(?:s-)?max-age=(\d+)/.exec(cc);
  if ((maxAge && Number(maxAge[1]) > 0) || /immutable/.test(cc) || (!cc && headers['expires'] && Date.parse(headers['expires']) > Date.now())) return 'kept';
  if (headers['etag'] || headers['last-modified']) return 'revalidated';
  return 'never';
}

export async function assertStaticFilesCached(page: Page, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const { assets } = await loadAssets(page, timeoutMs);
  const statics = assets.filter(a => ['script', 'stylesheet', 'image', 'font'].includes(a.type) && a.size > 0);
  if (statics.length === 0) throw new InconclusiveError('Not evaluated: the page loads no script, stylesheet, image or font of its own.');
  const never = statics.filter(a => cachePolicy(a.headers) === 'never');
  if (never.length > 0) {
    throw new OracleError(`${never.length} of ${statics.length} static files on ${short(page.url())} can be neither kept nor revalidated by the browser, so every visit downloads them in full: `
      + `${list(never.map(a => `${short(a.url)} (${a.type}, ${Math.round(a.size / 1024)} KB, ${a.headers['cache-control'] ? `Cache-Control "${a.headers['cache-control']}"` : 'no Cache-Control, ETag or Last-Modified'})`))}.`);
  }
  const kept = statics.filter(a => cachePolicy(a.headers) === 'kept').length;
  return `${kept} of ${statics.length} static files are kept by the browser; the other ${statics.length - kept} are revalidated.`;
}

const TEXTUAL = /^(?:text\/|application\/(?:javascript|json|xml|ld\+json|manifest\+json)|image\/svg\+xml)/;

export async function assertTextCompressed(page: Page, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const { document, assets } = await loadAssets(page, timeoutMs);
  const textual = [document, ...assets].filter((a): a is Asset => a !== null && TEXTUAL.test(a.headers['content-type'] ?? '') && a.size >= 1500);
  if (textual.length === 0) throw new InconclusiveError('Not evaluated: nothing the page loaded from its own site is text of 1.5 KB or more.');
  const plain = textual.filter(a => !/\b(?:gzip|br|zstd|deflate)\b/i.test(a.headers['content-encoding'] ?? ''));
  if (plain.length > 0) {
    throw new OracleError(`${plain.length} of ${textual.length} text responses of 1.5 KB or more are sent uncompressed, though the browser asked for gzip or Brotli: `
      + `${list(plain.map(a => `${short(a.url)} (${Math.round(a.size / 1024)} KB ${a.headers['content-type']?.split(';')[0]})`))}.`);
  }
  return `All ${textual.length} text responses of 1.5 KB or more are compressed.`;
}

// ---------------------------------------------------------------------------------------
// MOB-002: either side of each breakpoint the stylesheets declare
// ---------------------------------------------------------------------------------------

/** The widths a stylesheet's media queries switch at, as pairs of widths either side. */
export function breakpointWidths(conditions: string[]): number[] {
  const widths = new Set<number>();
  for (const c of conditions) {
    for (const m of c.matchAll(/\((min|max)-width:\s*([\d.]+)(px|em|rem)\)/g)) {
      const px = Math.round(Number(m[2]) * (m[3] === 'px' ? 1 : 16));
      if (px < 240 || px > 2560) continue;
      // min-width: B applies from B, so B-1 is the last width without it; max-width: B applies up to B.
      if (m[1] === 'min') { widths.add(px - 1); widths.add(px); } else { widths.add(px); widths.add(px + 1); }
    }
  }
  return [...widths].sort((a, b) => a - b);
}

export async function assertBreakpointsHold(page: Page): Promise<void> {
  await refuseNonHtml(page);
  const conditions = await page.evaluate(() => {
    const out: string[] = [];
    const walk = (rules: CSSRuleList) => { for (const r of Array.from(rules)) { if (r instanceof CSSMediaRule) { out.push(r.conditionText); walk(r.cssRules); } else if ('cssRules' in r) walk((r as CSSGroupingRule).cssRules); } };
    for (const s of Array.from(document.styleSheets)) { try { walk(s.cssRules); } catch { /* another site's stylesheet */ } }
    return out;
  });
  const widths = breakpointWidths(conditions).slice(0, 16);
  if (widths.length === 0) throw new InconclusiveError('Not evaluated: the page\'s own stylesheets declare no width breakpoint.');
  const original = page.viewportSize();
  const found: string[] = [];
  try {
    for (const width of widths) {
      const settled = await watchSettling(page);
      await page.setViewportSize({ width, height: 900 });
      await settled.wait({ atLeastMs: 250 });
      const first = await problemsAtWidth(page);
      if (first.length === 0) continue;
      await page.waitForTimeout(400);
      const again = new Set(await problemsAtWidth(page));
      const held = first.filter(p => again.has(p));
      if (held.length > 0) found.push(`at ${width}px: ${held.slice(0, 3).join('; ')}`);
    }
  } finally {
    if (original) await page.setViewportSize(original).catch(() => undefined);
  }
  if (found.length > 0) throw new OracleError(`The layout breaks next to the breakpoints the page's own stylesheets declare, one pixel either side of each: ${found.join(' | ')}. Each was read twice.`);
}

// ---------------------------------------------------------------------------------------
// MOB-004: content kept out of a phone's notch and home bar
// ---------------------------------------------------------------------------------------

export async function assertSafeAreaRespected(page: Page): Promise<void> {
  await refuseNonHtml(page);
  const result = await page.evaluate(() => {
    const viewport = document.querySelector('meta[name=viewport]')?.getAttribute('content') ?? '';
    if (!/viewport-fit\s*=\s*cover/i.test(viewport)) return null;
    const rules: CSSStyleRule[] = [];
    const walk = (list: CSSRuleList) => { for (const r of Array.from(list)) { if (r instanceof CSSStyleRule) rules.push(r); else if ('cssRules' in r) walk((r as CSSGroupingRule).cssRules); } };
    for (const s of Array.from(document.styleSheets)) { try { walk(s.cssRules); } catch { /* another site's */ } }
    const usesInset = (el: Element) => /safe-area-inset/.test(el.getAttribute('style') ?? '')
      || rules.some(r => /safe-area-inset/.test(r.cssText) && (() => { try { return el.matches(r.selectorText); } catch { return false; } })())
      || (el.parentElement !== null && el.parentElement !== document.body && /safe-area-inset/.test(getComputedStyle(el.parentElement).paddingTop + getComputedStyle(el.parentElement).paddingBottom));
    const out: string[] = [];
    for (const e of Array.from(document.querySelectorAll('body *'))) {
      const s = getComputedStyle(e);
      if (s.position !== 'fixed' && s.position !== 'sticky') continue;
      const r = e.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const edge = r.top <= 1 ? 'top' : r.bottom >= innerHeight - 1 ? 'bottom' : null;
      if (!edge || usesInset(e)) continue;
      out.push(`${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''} "${((e as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 30)}" at the ${edge}`);
    }
    return out;
  });
  if (result === null) throw new InconclusiveError('Not evaluated: the page does not ask to draw under a phone\'s notch (no viewport-fit=cover), so the browser keeps it inside the safe area itself.');
  if (result.length > 0) throw new OracleError(`The page asks to draw edge to edge (viewport-fit=cover), but ${result.length} element(s) fixed to the edge of the screen do not use env(safe-area-inset-*), so on a phone with a notch or home bar they sit under it: ${list(result)}.`);
}

// ---------------------------------------------------------------------------------------
// CBR-011: other pixel ratios and browser zoom
// ---------------------------------------------------------------------------------------

async function layoutSummary(page: Page): Promise<Set<string>> {
  const layout = await readLayoutProblems(page);
  const sideways = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth));
  const out = new Set(layout.problems.map(p => `${p.where} ${p.kind}`));
  if (sideways > 1) out.add('the page scrolls sideways');
  return out;
}

export async function assertHoldsAtPixelRatios(page: Page, timeoutMs: number): Promise<void> {
  await refuseNonHtml(page);
  const url = page.url();
  const baseline = await layoutSummary(page);
  const found: string[] = [];
  for (const ratio of [1.25, 1.5, 2]) {
    const context = await sibling(page, { deviceScaleFactor: ratio });
    try {
      const other = await context.newPage();
      await other.goto(url, { waitUntil: 'load', timeout: timeoutMs });
      await settlePage(other);
      const fresh = [...await layoutSummary(other)].filter(p => !baseline.has(p));
      if (fresh.length > 0) found.push(`at a pixel ratio of ${ratio}: ${fresh.slice(0, 3).join('; ')}`);
    } finally {
      await context.close().catch(() => undefined);
    }
  }
  // Browser zoom, which a person sets themselves: 125% at the same window size.
  const zoomed = await (async () => {
    await page.evaluate(() => { (document.documentElement.style as CSSStyleDeclaration & { zoom: string }).zoom = '1.25'; });
    try { await page.waitForTimeout(200); return [...await layoutSummary(page)].filter(p => !baseline.has(p)); }
    finally { await page.evaluate(() => { (document.documentElement.style as CSSStyleDeclaration & { zoom: string }).zoom = ''; }); }
  })();
  if (zoomed.length > 0) found.push(`at 125% browser zoom: ${zoomed.slice(0, 3).join('; ')}`);
  if (found.length > 0) throw new OracleError(`The layout breaks on screens other than the one it was tested on, in ways it does not at a pixel ratio of 1: ${found.join(' | ')}.`);
}

// ---------------------------------------------------------------------------------------
// CBR-012: with a content blocker
// ---------------------------------------------------------------------------------------

/** What a typical content blocker refuses: known advertising and tracking hosts, and paths on the application's own site that look like them. */
export const BLOCKED_HOSTS = /(?:^|\.)(?:doubleclick\.net|googlesyndication\.com|googletagmanager\.com|google-analytics\.com|googleadservices\.com|adservice\.google\.com|facebook\.net|connect\.facebook\.net|hotjar\.com|segment\.(?:io|com)|mixpanel\.com|amplitude\.com|clarity\.ms|criteo\.(?:com|net)|taboola\.com|outbrain\.com|adnxs\.com|scorecardresearch\.com|quantserve\.com)$/i;
export const BLOCKED_PATHS = /\/(?:ads?|adverts?|advertising|analytics|tracking|tracker|track|pixel|beacon|telemetry)(?:[./_-][^/]*)?(?:\/|$|\?)/i;

export function blockerRefuses(url: string): boolean {
  try { const u = new URL(url); return BLOCKED_HOSTS.test(u.hostname) || BLOCKED_PATHS.test(u.pathname); } catch { return false; }
}

export async function assertWorksWithContentBlocker(page: Page, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const url = page.url();
  const read = async (p: Page) => ({ text: (await textOf(p)).length, headings: await p.evaluate(() => Array.from(document.querySelectorAll('h1, h2')).map(h => (h as HTMLElement).innerText.trim()).filter(Boolean)) });
  const errorsWhile = async (p: Page, go: () => Promise<unknown>) => { const errors: string[] = []; const on = (e: Error) => errors.push(e.message); p.on('pageerror', on); try { await go(); } finally { p.off('pageerror', on); } return errors; };
  const before = await read(page);
  const baseErrors = await errorsWhile(page, () => page.goto(url, { waitUntil: 'load', timeout: timeoutMs }).then(() => settlePage(page)));
  const context = await sibling(page, {});
  const refused: string[] = [];
  try {
    await context.route('**/*', route => {
      if (blockerRefuses(route.request().url())) { refused.push(route.request().url()); return route.abort('blockedbyclient'); }
      return route.continue();
    });
    const other = await context.newPage();
    const errors = await errorsWhile(other, () => other.goto(url, { waitUntil: 'load', timeout: timeoutMs }).then(() => settlePage(other)));
    if (refused.length === 0) throw new InconclusiveError('Not evaluated: the page asks for nothing a content blocker would refuse.');
    const after = await read(other);
    const problems: string[] = [];
    const fresh = errors.filter(e => !baseErrors.includes(e));
    if (fresh.length > 0) problems.push(`a script error was raised: ${fresh[0]}`);
    if (after.text < before.text * 0.5) problems.push(`its text fell from ${before.text} to ${after.text} characters`);
    const lost = before.headings.filter(h => !after.headings.includes(h));
    if (before.headings.length > 0 && lost.length === before.headings.length) problems.push(`every heading disappeared (${before.headings.slice(0, 3).map(h => `"${h}"`).join(', ')})`);
    if (problems.length > 0) {
      throw new OracleError(`With a content blocker refusing ${refused.length} request(s) (${list([...new Set(refused.map(short))], 4)}), ${short(url)} breaks: ${problems.join(', and ')}. Many users run one; the page's own content should not depend on advertising or analytics.`);
    }
    return `With ${refused.length} request(s) refused as a content blocker would, the page keeps its content.`;
  } finally {
    await context.close().catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------------------
// LOC-015: a language the application does not offer
// ---------------------------------------------------------------------------------------

const RAW_KEY = /\b[a-z][a-zA-Z]+(?:\.[a-z][a-zA-Z_]+){2,}\b|\{\{\s*[\w.]+\s*\}\}|\b(?:MISSING|missing)[ _]translation\b/g;

export async function assertUnsupportedLanguageHandled(page: Page, timeoutMs: number): Promise<void> {
  await refuseNonHtml(page);
  const url = page.url();
  const beforeText = await textOf(page);
  const beforeKeys = new Set(beforeText.match(RAW_KEY) ?? []);
  const context = await sibling(page, { locale: 'tlh', extraHTTPHeaders: { 'Accept-Language': 'tlh, x-qanxt;q=0.9' } });
  try {
    const other = await context.newPage();
    const errors: string[] = [];
    other.on('pageerror', e => errors.push(e.message));
    const answer = await other.goto(url, { waitUntil: 'load', timeout: timeoutMs }).catch(() => null);
    await settlePage(other);
    const text = await textOf(other);
    const problems: string[] = [];
    if (!answer) problems.push('it did not load');
    else if (answer.status() >= 400) problems.push(`it answered HTTP ${answer.status()}`);
    if (errors.length > 0) problems.push(`it raised a script error: ${errors[0]}`);
    if (text.length < beforeText.length * 0.5) problems.push(`its text fell from ${beforeText.length} to ${text.length} characters`);
    const keys = [...new Set(text.match(RAW_KEY) ?? [])].filter(k => !beforeKeys.has(k));
    if (keys.length > 0) problems.push(`it shows translation keys instead of words: ${keys.slice(0, 5).map(k => `"${k}"`).join(', ')}`);
    if (problems.length > 0) throw new OracleError(`Asked for a language the application does not offer (Accept-Language: tlh), ${short(url)} ${problems.join(', and ')}. It should fall back to its default language.`);
  } finally {
    await context.close().catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------------------
// PER-020: memory after opening a dialog many times
// ---------------------------------------------------------------------------------------

const DIALOG_OPENER = '[aria-haspopup="dialog" i]:visible, [data-bs-toggle="modal"]:visible, [data-toggle="modal"]:visible';

export async function assertNoMemoryGrowth(page: Page, rounds = 30): Promise<string> {
  await refuseNonHtml(page);
  if (page.context().browser()?.browserType().name() !== 'chromium') throw new InconclusiveError('Not evaluated: the heap can only be measured in Chromium.');
  const opener = page.locator(DIALOG_OPENER).first();
  if ((await opener.count()) === 0) throw new InconclusiveError('Not evaluated: the page has no control declaring that it opens a dialog (aria-haspopup="dialog" or a modal toggle).');
  const name = ((await opener.innerText().catch(() => '')) || (await opener.getAttribute('aria-label')) || 'the dialog control').trim().slice(0, 40);
  const cdp = await page.context().newCDPSession(page);
  const heap = async () => { await cdp.send('HeapProfiler.collectGarbage'); await cdp.send('HeapProfiler.collectGarbage'); return (await cdp.send('Runtime.getHeapUsage')).usedSize; };
  const dialogOpen = () => page.evaluate(() => Array.from(document.querySelectorAll('[role=dialog], [role=alertdialog], dialog[open], .modal.show'))
    .some(d => { const r = d.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(d).visibility !== 'hidden'; }));
  const cycle = async () => {
    await opener.click({ timeout: 3000 });
    await page.waitForTimeout(120);
    if (!(await dialogOpen())) throw new InconclusiveError(`Not evaluated: pressing "${name}" opened no dialog.`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(120);
    if (await dialogOpen()) {
      const close = page.locator('[role=dialog] :is(button, [role=button]), dialog :is(button, [role=button])').filter({ hasText: /close|cancel|dismiss|×|✕/i }).first();
      await close.click({ timeout: 2000 }).catch(() => undefined);
      await page.waitForTimeout(120);
      if (await dialogOpen()) throw new InconclusiveError(`Not evaluated: the dialog "${name}" opens could not be closed with Escape or a Close button.`);
    }
  };
  try {
    for (let i = 0; i < 5; i++) await cycle();
    const start = await heap();
    for (let i = 0; i < rounds; i++) await cycle();
    const end = await heap();
    const grew = end - start;
    if (grew > 1_000_000 && grew > start * 0.15) {
      throw new OracleError(`After opening and closing the dialog "${name}" ${rounds} more times, the page's memory grew from ${(start / 1e6).toFixed(1)} MB to ${(end / 1e6).toFixed(1)} MB after garbage collection, about ${Math.round(grew / rounds / 1024)} KB that is never released each time. Something the dialog creates is kept after it closes.`);
    }
    return `Opening and closing "${name}" ${rounds} times left the heap at ${(end / 1e6).toFixed(1)} MB, from ${(start / 1e6).toFixed(1)} MB.`;
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------------------
// PER-021: scrolling without the page stalling
// ---------------------------------------------------------------------------------------

async function stallsWhileScrolling(page: Page): Promise<{ count: number; total: number; longest: number }> {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    const w = window as unknown as { __qanxtLong: number[] };
    w.__qanxtLong = [];
    new PerformanceObserver(list => { for (const e of list.getEntries()) w.__qanxtLong.push(e.duration); }).observe({ type: 'longtask', buffered: false });
  });
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.mouse.move(200, 200);
  for (let y = 0; y < Math.min(height, 20_000); y += 400) { await page.mouse.wheel(0, 400); await page.waitForTimeout(60); }
  await page.waitForTimeout(300);
  const long = await page.evaluate(() => (window as unknown as { __qanxtLong: number[] }).__qanxtLong);
  return { count: long.length, total: Math.round(long.reduce((a, b) => a + Math.max(0, b - 50), 0)), longest: Math.round(Math.max(0, ...long)) };
}

export async function assertScrollsSmoothly(page: Page): Promise<string> {
  await refuseNonHtml(page);
  const tall = await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight * 2);
  if (!tall) throw new InconclusiveError('Not evaluated: the page is not long enough to scroll through.');
  const first = await stallsWhileScrolling(page);
  if (first.count < 3 || first.total < 300) return `Scrolling the page stalled ${first.count} time(s), ${first.total} ms beyond 50 ms in all.`;
  // A busy machine stalls too: report only what happens again.
  const second = await stallsWhileScrolling(page);
  if (second.count < 3 || second.total < 300) return `The first scroll stalled ${first.count} times and the second only ${second.count}, so it is not reported.`;
  throw new OracleError(`Scrolling through the page stalls it: on each of two passes the main thread was blocked ${first.count} and ${second.count} times for over 50 ms (${first.total} and ${second.total} ms beyond 50 ms, the longest ${Math.max(first.longest, second.longest)} ms). A person sees the page judder or stop.`);
}

// ---------------------------------------------------------------------------------------
// Application-wide: FUN-006 a missing address, SMK-005 health, DEP-012 indexing, MOB-015 offline
// ---------------------------------------------------------------------------------------

const NOT_FOUND = /not found|doesn'?t exist|does not exist|no longer (?:exists|available)|couldn'?t find|could not find|can'?t find|cannot find|\b404\b|page is missing|nothing here/i;

export async function assertMissingAddressHandled(page: Page, value: string | undefined, timeoutMs: number): Promise<void> {
  const { base } = JSON.parse(value ?? '{}') as { base?: string };
  const origin = new URL(base ?? page.url()).origin;
  const address = `${origin}/qanxt-no-such-page-${Date.now().toString(36)}`;
  const answer = await page.goto(address, { waitUntil: 'load', timeout: timeoutMs }).catch(() => null);
  if (!answer) throw new InconclusiveError(`Not evaluated: ${short(address)} did not answer at all.`);
  await settlePage(page);
  const status = answer.status();
  const text = await textOf(page);
  const raw = await answer.text().catch(() => '');
  const problems: string[] = [];
  if (status >= 500) problems.push(`it answered HTTP ${status}, an error rather than "not found"`);
  if (!NOT_FOUND.test(text)) problems.push(`the page does not tell the person the address does not exist (it shows ${text.length === 0 ? 'nothing' : `"${text.slice(0, 60)}"`})`);
  // The server rendered a not-found page itself and still said 200: a soft 404 that search
  // engines index and monitoring counts as success. An app shell answering 200 for every
  // address and drawing the message in the browser is the ordinary single-page design.
  else if (status === 200 && NOT_FOUND.test(raw.replace(/<script[\s\S]*?<\/script>/gi, ''))) problems.push('the server wrote a not-found page but answered HTTP 200, so search engines and monitoring read it as a page that exists');
  const links = await page.evaluate(o => Array.from(document.querySelectorAll('a[href]')).filter(a => (a as HTMLElement).offsetParent !== null && (a as HTMLAnchorElement).href.startsWith(o)).length, origin);
  if (links === 0) problems.push('it offers no link back into the application');
  if (problems.length > 0) throw new OracleError(`An address that does not exist (${short(address)}) is not handled: ${problems.join('; ')}.`);
}

const HEALTH_PATHS = ['/health', '/healthz', '/api/health', '/actuator/health', '/status', '/health/ready'];

export function unhealthyParts(body: unknown, path = ''): string[] {
  if (body === null || typeof body !== 'object') return [];
  const out: string[] = [];
  const o = body as Record<string, unknown>;
  const state = String(o.status ?? o.state ?? o.health ?? '').toLowerCase();
  if (/^(down|fail|failed|failing|unhealthy|error|critical|out_of_service)$/.test(state)) out.push(path || 'the service');
  for (const [k, v] of Object.entries(o)) if (v && typeof v === 'object') out.push(...unhealthyParts(v, path ? `${path}.${k}` : k));
  return out;
}

export async function assertHealthAddressHealthy(page: Page, value: string | undefined): Promise<string> {
  const { base, path } = JSON.parse(value ?? '{}') as { base?: string; path?: string };
  const origin = new URL(base ?? page.url()).origin;
  const get = (p: string) => page.request.get(origin + p, { failOnStatusCode: false, timeout: 8000, maxRedirects: 0 }).catch(() => null);
  const control = await get(`/qanxt-no-such-health-${Date.now().toString(36)}`);
  const controlBody = control ? await control.text().catch(() => '') : '';
  for (const p of path ? [path] : HEALTH_PATHS) {
    const answer = await get(p);
    if (!answer) continue;
    const body = await answer.text().catch(() => '');
    // The same answer an address that cannot exist gets is a catch-all (an app shell, a sign-in redirect), not a health address.
    if (control && answer.status() === control.status() && body === controlBody) continue;
    if (!path && answer.status() === 404) continue;
    if (!path && /text\/html/.test(answer.headers()['content-type'] ?? '')) continue;
    if (answer.status() >= 300) throw new OracleError(`The health address ${p} answered HTTP ${answer.status()}${answer.status() >= 500 ? ': the application reports itself unhealthy' : ''}.`);
    let parsed: unknown = null;
    try { parsed = JSON.parse(body); } catch { /* plain text such as "OK" */ }
    const down = unhealthyParts(parsed);
    if (down.length > 0) throw new OracleError(`The health address ${p} answered ${answer.status()} but reports ${down.length === 1 ? 'a part' : `${down.length} parts`} down: ${down.join(', ')}.`);
    return `The health address ${p} answered ${answer.status()}${parsed ? ' with every part it lists up' : ''}; an address that cannot exist answered ${control?.status() ?? 'nothing'}.`;
  }
  throw new InconclusiveError(`Not evaluated: no health address answered differently from one that cannot exist (tried ${(path ? [path] : HEALTH_PATHS).join(', ')}). State one with \`health /path\`.`);
}

export async function assertNotIndexable(page: Page, value: string | undefined): Promise<void> {
  const { base, environment } = JSON.parse(value ?? '{}') as { base?: string; environment?: string };
  if (!environment || /^production$/i.test(environment)) throw new InconclusiveError('Not evaluated: this application is not marked as a non-production environment, where being indexed is expected.');
  const origin = new URL(base ?? page.url()).origin;
  const robots = await page.request.get(`${origin}/robots.txt`, { failOnStatusCode: false, timeout: 8000 }).catch(() => null);
  const robotsText = robots && robots.status() === 200 && !/text\/html/.test(robots.headers()['content-type'] ?? '') ? await robots.text() : '';
  // "User-agent: *" followed, in its group, by "Disallow: /".
  const blocksAll = /user-agent:\s*\*[^\S\n]*\n(?:(?!user-agent:)[^\n]*\n)*?\s*disallow:\s*\/\s*(?:\n|$)/i.test(robotsText + '\n');
  if (blocksAll) return;
  const home = await page.request.get(origin + '/', { failOnStatusCode: false, timeout: 8000 }).catch(() => null);
  const header = home?.headers()['x-robots-tag'] ?? '';
  const html = home ? await home.text().catch(() => '') : '';
  const meta = /<meta[^>]+name=["']robots["'][^>]+content=["'][^"']*noindex/i.test(html) || /<meta[^>]+content=["'][^"']*noindex[^"']*["'][^>]+name=["']robots["']/i.test(html);
  if (/noindex/i.test(header) || meta) return;
  throw new OracleError(`This ${environment} environment can be indexed by search engines: robots.txt ${robotsText ? 'does not disallow everything' : 'is missing'}, and the home page carries no noindex (neither an X-Robots-Tag header nor a robots meta tag). A test site in search results leaks unreleased features and test data.`);
}

export async function assertWorksOffline(page: Page, value: string | undefined, timeoutMs: number): Promise<string> {
  const { base } = JSON.parse(value ?? '{}') as { base?: string };
  const origin = new URL(base ?? page.url()).origin;
  if (!page.url().startsWith(origin)) await page.goto(origin + '/', { waitUntil: 'load', timeout: timeoutMs });
  await settlePage(page);
  const manifestHref = await page.evaluate(() => (document.querySelector('link[rel=manifest]') as HTMLLinkElement | null)?.href ?? null);
  if (!manifestHref) throw new InconclusiveError('Not evaluated: the application declares no web app manifest, so it does not claim to be installable or to work offline.');
  const manifestAnswer = await page.request.get(manifestHref, { failOnStatusCode: false, timeout: 8000 }).catch(() => null);
  let manifest: Record<string, unknown> = {};
  try { manifest = JSON.parse(manifestAnswer ? await manifestAnswer.text() : ''); } catch { throw new OracleError(`The web app manifest ${short(manifestHref)} ${manifestAnswer ? `answered ${manifestAnswer.status()} with something that is not JSON` : 'did not answer'}.`); }
  const missing = ['name', 'start_url', 'icons'].filter(k => k === 'name' ? !manifest.name && !manifest.short_name : !manifest[k] || (k === 'icons' && (manifest.icons as unknown[]).length === 0));
  if (missing.length > 0) throw new OracleError(`The web app manifest ${short(manifestHref)} lacks ${missing.join(', ')}, which a browser needs to install the application.`);
  const start = new URL(String(manifest.start_url), manifestHref).href;
  const controlled = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return false;
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) return false;
    await Promise.race([navigator.serviceWorker.ready, new Promise(r => setTimeout(r, 5000))]);
    return true;
  });
  if (!controlled) throw new OracleError(`The application has a web app manifest but registers no service worker, so once installed it shows the browser's own offline error without a connection.`);
  // Let the worker take control and fill its cache, then load the start address once while online so it is cached.
  await page.goto(start, { waitUntil: 'load', timeout: timeoutMs });
  await settlePage(page);
  await page.waitForTimeout(500);
  // The browser's own HTTP cache would serve the page just loaded, which proves nothing about a
  // person opening the installed application cold. Only what the service worker keeps may answer.
  const cdp = await page.context().newCDPSession(page).catch(() => null);
  await cdp?.send('Network.setCacheDisabled', { cacheDisabled: true }).catch(() => undefined);
  await page.context().setOffline(true);
  try {
    const answer = await page.goto(start, { waitUntil: 'load', timeout: timeoutMs }).catch((e: Error) => e);
    if (answer instanceof Error) throw new OracleError(`Offline, the start address ${short(start)} does not open: ${answer.message.split('\n')[0]}. The service worker serves nothing for it.`);
    const text = await textOf(page);
    if (text.length < 15) throw new OracleError(`Offline, the start address ${short(start)} opens blank.`);
    return `Offline, the start address ${short(start)} opens and shows "${text.slice(0, 60)}".`;
  } finally {
    await page.context().setOffline(false).catch(() => undefined);
    await cdp?.send('Network.setCacheDisabled', { cacheDisabled: false }).catch(() => undefined);
    await cdp?.detach().catch(() => undefined);
  }
}

/** The nearest-rank percentile of a list of times: the smallest value at or above that share of them. */
export function percentile(times: number[], share: number): number {
  const sorted = [...times].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] ?? 0;
}

/**
 * API-028: does a read answer within the time the owner stated, at the 95th percentile?
 * One warm-up call is not counted. Every counted call must answer 2xx: the time an error takes
 * says nothing about how fast the read is, so a refusal or failure stops it without a verdict.
 * The calls go one after another as the page's own session, so this measures a single user's
 * wait and not the server under load.
 */
export async function assertResponseTimeWithin(page: Page, value: string | undefined, clock: () => number = () => performance.now()): Promise<string> {
  const { base, method = 'GET', path, limitMs, samples = 20 } = JSON.parse(value ?? '{}') as { base?: string; method?: string; path?: string; limitMs?: number; samples?: number };
  if (!path || !limitMs) throw new InconclusiveError('Not evaluated: no address and limit were stated.');
  const url = new URL(path, new URL(base ?? page.url()).origin + '/').toString();
  const call = async () => {
    const started = clock();
    const answer = await page.request.fetch(url, { method, failOnStatusCode: false, timeout: Math.max(10000, limitMs * 10), maxRedirects: 0 });
    if (method !== 'HEAD') await answer.body().catch(() => undefined);
    return { status: answer.status(), ms: clock() - started };
  };
  const warm = await call();
  if (warm.status < 200 || warm.status >= 300) throw new InconclusiveError(`Not evaluated: ${method} ${path} answered ${warm.status}, and the time an error takes says nothing about how fast the read is.`);
  const times: number[] = [];
  for (let i = 0; i < samples; i++) {
    const r = await call();
    if (r.status < 200 || r.status >= 300) throw new InconclusiveError(`Not evaluated: call ${i + 1} of ${samples} to ${method} ${path} answered ${r.status}, so the timings are not of the read.`);
    times.push(r.ms);
  }
  const p95 = percentile(times, 0.95); const p50 = percentile(times, 0.5); const slowest = Math.max(...times);
  const over = times.filter(t => t > limitMs).length;
  const summary = `${samples} calls to ${method} ${path}: median ${Math.round(p50)} ms, 95th percentile ${Math.round(p95)} ms, slowest ${Math.round(slowest)} ms`;
  if (p95 > limitMs) throw new OracleError(`${summary}. The stated limit is ${limitMs} ms, and ${over} of ${samples} calls took longer.`);
  return `${summary}, within the stated ${limitMs} ms${over > 0 ? `; ${over} of ${samples} calls took longer, which the 95th percentile allows` : ''}.`;
}

const LOST_CONNECTION_WORDS = /disconnected|reconnect|offline|connection (?:lost|closed|interrupted)|lost (?:the )?connection|live updates? (?:paused|stopped)|refresh (?:the|this) page/i;

/**
 * API-026: when a live connection drops, does the page recover or say so?
 *
 * The worker visits the mapped pages in turn until one opens a socket at an address discovery
 * recorded, and leaves it open for two seconds: a socket the page closes by itself is one-shot and
 * is not judged. The server side is then closed with 1012 (service restart). Within the wait the
 * page passes by opening a new connection to the same address, by falling back to HTTP requests,
 * or by telling the person the connection was lost. Doing none of these is the failure: the screen
 * goes on showing data that is no longer being updated, and nobody is told.
 */
export async function assertSocketReconnects(page: Page, value: string | undefined, waitMs = 10000): Promise<string> {
  const { pages = [], paths = [] } = JSON.parse(value ?? '{}') as { pages?: string[]; paths?: string[] };
  if (paths.length === 0 || pages.length === 0) throw new InconclusiveError('Not evaluated: no live connection was recorded by discovery, so there is nothing to drop.');
  const wanted = (url: URL) => paths.includes(url.pathname);
  for (const address of pages.slice(0, 8)) {
    const opened: Array<{ at: number; route: import('playwright').WebSocketRoute; closedByPage: boolean }> = [];
    await page.routeWebSocket(wanted, route => {
      const entry = { at: Date.now(), route, closedByPage: false };
      opened.push(entry);
      route.connectToServer();
      route.onClose(() => { entry.closedByPage = true; });
    });
    try {
      await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => undefined);
      const started = Date.now();
      while (opened.length === 0 && Date.now() - started < 4000) await page.waitForTimeout(100);
      if (opened.length === 0) continue;
      await page.waitForTimeout(2000);
      const first = opened[0]!;
      const socketPath = new URL(first.route.url()).pathname;
      if (first.closedByPage) continue;
      let requests = 0;
      const count = (r: import('playwright').Request) => { if (['fetch', 'xhr', 'eventsource'].includes(r.resourceType())) requests++; };
      page.on('request', count);
      const droppedAt = Date.now();
      await first.route.close({ code: 1012, reason: 'QA NXT: server restart' });
      try {
        while (Date.now() - droppedAt < waitMs) {
          if (opened.length > 1) return `After the live connection to ${socketPath} on ${new URL(address).pathname} was closed by the server, the page opened a new one ${((opened[1]!.at - droppedAt) / 1000).toFixed(1)} s later.`;
          if (requests > 0) return `After the live connection to ${socketPath} on ${new URL(address).pathname} was closed by the server, the page did not reopen it but went on fetching from the server (${requests} request${requests === 1 ? '' : 's'}).`;
          const text = await page.locator('body').innerText({ timeout: 1000 }).catch(() => '');
          if (LOST_CONNECTION_WORDS.test(text)) return `After the live connection to ${socketPath} on ${new URL(address).pathname} was closed by the server, the page told the person: "${(LOST_CONNECTION_WORDS.exec(text)?.[0] ?? '').trim()}".`;
          await page.waitForTimeout(250);
        }
      } finally { page.off('request', count); }
      throw new OracleError(`After the live connection to ${socketPath} on ${new URL(address).pathname} was closed by the server (1012, a restart), the page opened no new connection, made no request and said nothing for ${waitMs / 1000} s. It goes on showing what it last received as if it were current.`);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => undefined);
    }
  }
  throw new InconclusiveError(`Not evaluated: none of the ${Math.min(pages.length, 8)} pages visited kept a connection open to ${paths.join(', ')} for two seconds, so a live connection to drop was not found.`);
}
