import type { Page } from 'playwright';
import { watchSettling } from '../browser/settle.js';
import { InconclusiveError, OracleError, settlePage, type Observations } from './form-oracles.js';
import { refuseNonHtml } from './focus-oracles.js';

/**
 * Checks asked of every page that need no knowledge of the application: what is drawn on
 * top of what, whether a loading indicator ever goes away, consent that was given for the
 * user, keyboards that do not fit the field, motion nobody can stop, and tracking that
 * starts before anyone agreed to it.
 *
 * Each rule is narrow on purpose. A false bug costs more than a missed one, so where a
 * page shape is common and harmless (a skip link parked off screen, an ellipsis that is
 * the design, a progress bar that reports progress) the rule steps around it and says so
 * in its own comment.
 */

// ---------------------------------------------------------------------------------------
// Layout: overlapping, covered, cut-off and clipped
// ---------------------------------------------------------------------------------------

export interface LayoutProblem { kind: 'overlap' | 'covered' | 'cut-off' | 'clipped-text'; where: string; detail: string }

/** Runs in the page. Returns what is wrong with the layout as drawn, at the current viewport. */
export async function readLayoutProblems(page: Page): Promise<{ problems: LayoutProblem[]; overlay: string | null }> {
  return page.evaluate(() => {
    const problems: Array<{ kind: 'overlap' | 'covered' | 'cut-off' | 'clipped-text'; where: string; detail: string }> = [];
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const describe = (el: Element): string => {
      const tag = el.tagName.toLowerCase();
      const id = el.id ? `#${el.id}` : '';
      const testId = el.getAttribute('data-testid');
      const name = (el.getAttribute('aria-label') || (el as HTMLElement).innerText || (el as HTMLInputElement).value || el.getAttribute('title') || '')
        .replace(/\s+/g, ' ').trim().slice(0, 40);
      return `${tag}${id}${testId ? `[data-testid=${testId}]` : ''}${name ? ` "${name}"` : ''}`;
    };
    const shown = (el: Element): boolean => {
      for (let node: Element | null = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
        if (node.getAttribute('aria-hidden') === 'true') return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width >= 4 && rect.height >= 4;
    };
    // Visually-hidden helpers (sr-only, skip links) are 1px or clipped by design.
    const visuallyHidden = (el: Element): boolean => {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return rect.width <= 2 || rect.height <= 2 || /rect\(0/.test(style.clip) || style.clipPath === 'inset(50%)';
    };

    // A fixed layer covering most of the window (a dialog, a consent banner) covers
    // everything on purpose until it is dismissed, so "covered" cannot be judged under it.
    let overlay: string | null = null;
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      const style = getComputedStyle(el);
      if (style.position !== 'fixed' || !shown(el)) continue;
      const rect = el.getBoundingClientRect();
      const area = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0)) * Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
      if (area > 0.4 * vw * vh) { overlay = describe(el); break; }
    }

    const controls = Array.from(document.querySelectorAll(
      'a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=switch]'
    )).filter(el => shown(el) && !visuallyHidden(el)).slice(0, 200);

    // Overlap: two controls drawn over each other, neither inside the other.
    const rects = controls.map(el => el.getBoundingClientRect());
    for (let i = 0; i < controls.length; i++) {
      for (let j = i + 1; j < controls.length; j++) {
        const a = controls[i]!, b = controls[j]!;
        if (a.contains(b) || b.contains(a)) continue;
        // A control and the label drawn over it are one control.
        if ((a instanceof HTMLLabelElement && a.control === b) || (b instanceof HTMLLabelElement && b.control === a)) continue;
        const ra = rects[i]!, rb = rects[j]!;
        const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (w <= 0 || h <= 0) continue;
        const smaller = Math.min(ra.width * ra.height, rb.width * rb.height);
        if (w * h > 0.25 * smaller) {
          problems.push({ kind: 'overlap', where: describe(a), detail: `drawn over ${describe(b)} (${Math.round(100 * w * h / smaller)}% of the smaller one)` });
        }
      }
    }

    // Cut off: part of a control lies past the window's edge on a page that cannot scroll
    // that way, so the part is unreachable. Entirely off screen is usually deliberate (an
    // off-canvas menu, a parked skip link) and is not reported.
    const scrollsSideways = document.documentElement.scrollWidth > vw + 1;
    for (const el of controls) {
      const r = el.getBoundingClientRect();
      if (r.left < -1 && r.right > 0) problems.push({ kind: 'cut-off', where: describe(el), detail: `starts ${Math.round(-r.left)}px past the left edge of the window` });
      else if (!scrollsSideways && r.left < vw && r.right > vw + 1) problems.push({ kind: 'cut-off', where: describe(el), detail: `runs ${Math.round(r.right - vw)}px past the right edge of a page that cannot scroll sideways` });
    }

    // Covered: scrolled to the middle of the window, the point at the control's centre is
    // something else that is not part of it.
    if (!overlay) {
      const startX = window.scrollX, startY = window.scrollY;
      for (const el of controls) {
        if (getComputedStyle(el).pointerEvents === 'none') continue;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        if (x < 0 || y < 0 || x > vw || y > vh) continue;
        const hit = document.elementFromPoint(x, y);
        if (!hit || hit === el || el.contains(hit) || hit.contains(el)) continue;
        if (hit instanceof HTMLLabelElement && hit.control === el) continue;
        if (el instanceof HTMLLabelElement && el.control === hit) continue;
        problems.push({ kind: 'covered', where: describe(el), detail: `a click at its centre lands on ${describe(hit)}` });
      }
      window.scrollTo(startX, startY);
    }

    // Clipped text: an element whose own text is wider or taller than the box that hides
    // the rest. An ellipsis or a title is the design saying "there is more", so neither
    // counts; nor does a box that scrolls.
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      const own = Array.from(el.childNodes).some(n => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim().length > 1);
      if (!own || !shown(el) || visuallyHidden(el) || el.hasAttribute('title')) continue;
      const style = getComputedStyle(el);
      const hidesX = style.overflowX === 'hidden' || style.overflowX === 'clip';
      const hidesY = style.overflowY === 'hidden' || style.overflowY === 'clip';
      const html = el as HTMLElement;
      if (hidesX && style.textOverflow !== 'ellipsis' && html.scrollWidth > html.clientWidth + 2) {
        problems.push({ kind: 'clipped-text', where: describe(el), detail: `its text is ${html.scrollWidth}px wide in a ${html.clientWidth}px box that hides the rest, with no ellipsis` });
      } else if (hidesY && style.webkitLineClamp === 'none' && html.scrollHeight > html.clientHeight + 4 && html.clientHeight > 0) {
        problems.push({ kind: 'clipped-text', where: describe(el), detail: `its text is ${html.scrollHeight}px tall in a ${html.clientHeight}px box that hides the rest` });
      }
      if (problems.length > 60) break;
    }
    return { problems, overlay };
  });
}

export async function assertLayoutSound(page: Page, settleMs = 800): Promise<void> {
  await settlePage(page);
  const first = await readLayoutProblems(page);
  if (first.problems.length === 0) {
    if (first.overlay) {
      throw new InconclusiveError(`${first.overlay} covers most of the window, so whether controls are covered underneath it `
        + 'cannot be judged; overlapping and cut-off controls and clipped text were checked and none was found.');
    }
    return;
  }
  // Read again after a pause, so an element caught mid-transition is not reported.
  await page.waitForTimeout(settleMs);
  const again = await readLayoutProblems(page);
  const key = (p: LayoutProblem) => `${p.kind}|${p.where}|${p.detail.replace(/\d+/g, '#')}`;
  const still = new Set(again.problems.map(key));
  const held = first.problems.filter(p => still.has(key(p)));
  if (held.length === 0) return;
  const label: Record<LayoutProblem['kind'], string> = {
    'overlap': 'overlaps another control', 'covered': 'is covered', 'cut-off': 'is cut off', 'clipped-text': 'has text cut off'
  };
  const described = held.slice(0, 6).map(p => `${p.where} ${label[p.kind]}: ${p.detail}`).join('; ');
  throw new OracleError(`${held.length === 1 ? 'One element' : `${held.length} elements`} on the page cannot be used or read as drawn: `
    + `${described}${held.length > 6 ? `; and ${held.length - 6} more` : ''}. Each was read twice, a moment apart, at `
    + `a ${await page.evaluate(() => document.documentElement.clientWidth)}px-wide window.`);
}

// ---------------------------------------------------------------------------------------
// Loading indicators that never go away
// ---------------------------------------------------------------------------------------

/** Runs in the page: loading indicators visible right now. */
export async function visibleLoadingIndicators(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const shown = (el: Element): boolean => {
      for (let node: Element | null = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      }
      const r = el.getBoundingClientRect();
      return r.width >= 8 && r.height >= 8;
    };
    // A progress bar that states its progress is reporting, not stuck: only an indefinite
    // one counts. Class names count only as a whole word of the class list.
    const candidates = Array.from(document.querySelectorAll('[aria-busy="true"],[role=progressbar]:not([aria-valuenow]),progress:not([value]),[class]'))
      .filter(el => el.matches('[aria-busy="true"],[role=progressbar],progress')
        || Array.from(el.classList).some(c => /^(?:spinner|loader|loading|skeleton|skeleton-[\w-]+|is-loading|spinner-[\w-]+)$/i.test(c)));
    return candidates.filter(shown).slice(0, 10).map(el => {
      const id = el.id ? `#${el.id}` : '';
      const cls = el.getAttribute('class') ? `.${el.getAttribute('class')!.trim().split(/\s+/).slice(0, 2).join('.')}` : '';
      const busy = el.getAttribute('aria-busy') === 'true' ? '[aria-busy=true]' : '';
      return `${el.tagName.toLowerCase()}${id}${cls}${busy}`;
    });
  });
}

export async function assertLoadingEnds(page: Page, value?: string): Promise<void> {
  const limitMs = Math.max(1000, Number(value) || 10_000);
  await page.waitForLoadState('load').catch(() => undefined);
  const started = Date.now();
  let showing = await visibleLoadingIndicators(page);
  while (showing.length > 0 && Date.now() - started < limitMs) {
    await page.waitForTimeout(250);
    showing = await visibleLoadingIndicators(page);
  }
  if (showing.length === 0) return;
  throw new OracleError(`A loading indicator was still showing ${Math.round(limitMs / 1000)} seconds after the page loaded: `
    + `${showing.join(', ')}. A spinner or skeleton that never ends is a request that failed or never returned without `
    + 'the page telling the user; an indefinite progress bar or aria-busy="true" left on says the same to a screen reader.');
}

// ---------------------------------------------------------------------------------------
// Consent ticked on the user's behalf
// ---------------------------------------------------------------------------------------

const MARKETING = /\b(?:newsletter|marketing|promotion(?:s|al)?|special offers?|offers and|news and updates|partners?|third[- ]part(?:y|ies)|email me|send me|sms updates|text me|personali[sz]ed ads?|advertis)/i;
const NOT_MARKETING = /\b(?:terms|conditions|privacy policy|remember me|keep me signed|stay signed|i am over|i have read)\b/i;

/** Pure: is this label asking for marketing consent? */
export function asksForMarketingConsent(label: string): boolean {
  return MARKETING.test(label) && !NOT_MARKETING.test(label);
}

export async function assertNoPreTickedConsent(page: Page): Promise<void> {
  await settlePage(page);
  const ticked = await page.evaluate(() => {
    const labelOf = (el: Element): string => {
      const input = el as HTMLInputElement;
      const parts: string[] = [];
      if (input.labels) for (const l of Array.from(input.labels)) parts.push(l.innerText);
      const aria = el.getAttribute('aria-label'); if (aria) parts.push(aria);
      for (const id of (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)) parts.push(document.getElementById(id)?.innerText ?? '');
      if (parts.length === 0) parts.push((el.parentElement as HTMLElement | null)?.innerText ?? '');
      return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 140);
    };
    return [
      ...Array.from(document.querySelectorAll('input[type=checkbox]')).filter(el => (el as HTMLInputElement).defaultChecked || (el as HTMLInputElement).checked),
      ...Array.from(document.querySelectorAll('[role=checkbox][aria-checked=true],[role=switch][aria-checked=true]'))
    ].map(el => ({ label: labelOf(el), name: el.getAttribute('name') ?? el.id ?? '' }));
  });
  const found = ticked.filter(t => asksForMarketingConsent(t.label));
  if (found.length === 0) return;
  throw new OracleError(`${found.length === 1 ? 'A box asking' : `${found.length} boxes asking`} for marketing consent `
    + `${found.length === 1 ? 'is' : 'are'} already ticked when the page opens: ${found.map(f => `"${f.label}"${f.name ? ` (${f.name})` : ''}`).join('; ')}. `
    + 'Consent has to be given by the person, so a box ticked for them records an agreement nobody made '
    + '(GDPR recital 32 and the ePrivacy rules say pre-ticked boxes are not consent).');
}

// ---------------------------------------------------------------------------------------
// The keyboard a phone shows for each field
// ---------------------------------------------------------------------------------------

export interface FieldKeyboard {
  label: string; type: string; inputMode: string; autocomplete: string;
  /** The name and id it is submitted under, as words: says what it holds when the label is a question. */
  submittedAs?: string;
}

const EXPECTATIONS: Array<{ means: RegExp; unless?: RegExp; keyboard: string; types: string[]; modes: string[] }> = [
  { means: /\be-?mail\b/i, unless: /\b(?:or|\/)\s*(?:user ?name|phone|mobile)|user ?name\s*(?:or|\/)/i, keyboard: 'an email keyboard', types: ['email'], modes: ['email'] },
  { means: /\b(?:phone|mobile|telephone|cell)\b/i, unless: /\b(?:or|\/)\s*e-?mail|e-?mail\s*(?:or|\/)|\bmodel\b/i, keyboard: 'a phone keypad', types: ['tel'], modes: ['tel', 'numeric'] },
  { means: /\b(?:one[- ]time (?:code|password)|otp|verification code|security code|pin)\b/i, keyboard: 'a number pad', types: ['number', 'tel'], modes: ['numeric', 'decimal', 'tel'] },
  { means: /\b(?:amount|price|quantity|qty)\b/i, keyboard: 'a number pad', types: ['number'], modes: ['numeric', 'decimal'] }
];

/** Pure: the keyboard a field should bring up and does not, or undefined when it is right or unknown. */
export function wrongKeyboard(field: FieldKeyboard): string | undefined {
  if (!['text', 'search', ''].includes(field.type)) return undefined;
  for (const rule of EXPECTATIONS) {
    const says = `${field.label} ${field.submittedAs ?? ''}`;
    if (!rule.means.test(says) || rule.unless?.test(says)) continue;
    if (rule.types.includes(field.type) || rule.modes.includes(field.inputMode)) return undefined;
    // autocomplete says what the value is, and mobile keyboards follow it for these two.
    if (rule.types[0] === 'email' && /\bemail\b/.test(field.autocomplete)) return undefined;
    if (rule.types[0] === 'tel' && /\btel\b/.test(field.autocomplete)) return undefined;
    return rule.keyboard;
  }
  return undefined;
}

export async function assertInputKeyboards(page: Page): Promise<void> {
  await settlePage(page);
  const fields = await page.evaluate(() => Array.from(document.querySelectorAll('input')).filter(el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && !el.readOnly && !el.disabled;
  }).map(el => {
    const parts: string[] = [];
    if (el.labels) for (const l of Array.from(el.labels)) parts.push(l.innerText);
    // The name it is submitted under says what it holds even when the label is a question
    // ("How much?"), so it is read too, split into words.
    parts.push(el.getAttribute('aria-label') ?? '', el.placeholder ?? '');
    return {
      label: parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 100) || el.name || el.id,
      submittedAs: `${el.name} ${el.id}`.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' '),
      type: (el.getAttribute('type') ?? '').toLowerCase(),
      inputMode: (el.getAttribute('inputmode') ?? '').toLowerCase(),
      autocomplete: (el.getAttribute('autocomplete') ?? '').toLowerCase()
    };
  }));
  const wrong = fields.map(f => ({ f, want: wrongKeyboard(f) })).filter(x => x.want);
  if (wrong.length === 0) return;
  throw new OracleError(`${wrong.length === 1 ? 'A field brings' : `${wrong.length} fields bring`} up a full text keyboard on a phone where the value needs `
    + `another: ${wrong.map(w => `"${w.f.label}" (type="${w.f.type || 'text'}", wants ${w.want})`).join('; ')}. Setting the type, or `
    + 'inputmode, or autocomplete tells the phone which keyboard to show.');
}

// ---------------------------------------------------------------------------------------
// Motion that cannot be stopped (WCAG 2.2.2)
// ---------------------------------------------------------------------------------------

async function movingThings(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const describe = (el: Element) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.getAttribute('class') ? `.${el.getAttribute('class')!.trim().split(/\s+/)[0]}` : ''}`;
    const big = (el: Element) => { const r = el.getBoundingClientRect(); return r.width >= 64 && r.height >= 64; };
    for (const el of Array.from(document.querySelectorAll('marquee,blink'))) found.push(`${describe(el)} (a scrolling element)`);
    // Small spinning things are loading indicators and stop on their own; motion that
    // matters is large and runs for more than five seconds or forever.
    for (const animation of document.getAnimations()) {
      const target = (animation.effect as KeyframeEffect | null)?.target as Element | null;
      if (!target || animation.playState !== 'running' || !big(target)) continue;
      const timing = animation.effect?.getComputedTiming();
      const total = timing?.endTime;
      if (total === Infinity || (typeof total === 'number' && total > 5000)) found.push(`${describe(target)} (an animation that runs ${total === Infinity ? 'forever' : `${Math.round(Number(total) / 1000)}s`})`);
    }
    for (const video of Array.from(document.querySelectorAll('video'))) {
      if (!video.paused && !video.controls && big(video) && (video.loop || video.duration > 5)) found.push(`${describe(video)} (a video playing with no controls)`);
    }
    return Array.from(new Set(found)).slice(0, 8);
  });
}

async function carouselsThatMove(page: Page, watchMs: number): Promise<string[]> {
  const read = () => page.evaluate(() => Array.from(document.querySelectorAll(
    '[aria-roledescription=carousel],[class*=carousel],[class*=slider],[class*=slideshow],[class*=swiper]'
  )).slice(0, 10).map(el => {
    const inner = el.querySelector('*') as HTMLElement | null;
    return {
      where: `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}.${(el.getAttribute('class') ?? '').trim().split(/\s+/)[0]}`,
      state: [el.scrollLeft, inner ? getComputedStyle(inner).transform : '', (el as HTMLElement).innerText.slice(0, 80)].join('|')
    };
  }));
  const before = await read();
  if (before.length === 0) return [];
  await page.waitForTimeout(watchMs);
  const after = new Map((await read()).map(c => [c.where, c.state]));
  return before.filter(c => after.has(c.where) && after.get(c.where) !== c.state).map(c => `${c.where} (changes slide on its own)`);
}

export async function assertMotionCanStop(page: Page, watchMs = 6000): Promise<void> {
  await settlePage(page);
  const moving = [...await movingThings(page), ...await carouselsThatMove(page, watchMs)];
  if (moving.length === 0) return;
  const control = await page.evaluate(() => Array.from(document.querySelectorAll('button,[role=button],a'))
    .some(el => /\b(?:pause|stop|play|hide animation|reduce motion)\b/i.test(`${el.getAttribute('aria-label') ?? ''} ${(el as HTMLElement).innerText} ${el.getAttribute('title') ?? ''}`)));
  if (control) return;
  throw new OracleError(`Content on the page moves for more than five seconds and nothing offers to pause, stop or hide it: `
    + `${moving.join('; ')}. WCAG 2.2.2 requires a way to stop moving content that starts on its own and plays beside `
    + 'other content; it is what lets someone who is distracted or made unwell by motion read the rest of the page.');
}

// ---------------------------------------------------------------------------------------
// Tracking before consent, and personal data sent to other sites
// ---------------------------------------------------------------------------------------

export const TRACKER_HOSTS = [
  'google-analytics.com', 'googletagmanager.com', 'doubleclick.net', 'googleadservices.com', 'connect.facebook.net',
  'facebook.com/tr', 'hotjar.com', 'hotjar.io', 'cdn.segment.com', 'api.segment.io', 'mixpanel.com', 'clarity.ms',
  'snap.licdn.com', 'px.ads.linkedin.com', 'static.ads-twitter.com', 'analytics.tiktok.com', 'amplitude.com',
  'fullstory.com', 'heapanalytics.com', 'criteo.com', 'criteo.net', 'taboola.com', 'outbrain.com', 'bat.bing.com',
  'quantserve.com', 'scorecardresearch.com'
];
export const TRACKER_COOKIES = /^(?:_ga|_ga_\w+|_gid|_gat\w*|_gcl_\w+|_fbp|_fbc|_hj\w+|_clck|_clsk|ajs_anonymous_id|ajs_user_id|mp_\w+_mixpanel|amplitude_id\w*|_uetsid|_uetvid|IDE|li_sugr|_ttp|_pin_unauth|__qca)$/;
const EMAIL = /[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

/** Pure: which requested addresses go to a known tracker. */
export function trackerRequests(urls: string[]): string[] {
  const hits = new Set<string>();
  for (const url of urls) {
    let host = '', path = '';
    try { const u = new URL(url); host = u.hostname; path = u.pathname; } catch { continue; }
    const match = TRACKER_HOSTS.find(t => {
      const [h, p] = t.split(/(?=\/)/);
      return (host === h || host.endsWith(`.${h}`)) && (!p || path.startsWith(p));
    });
    if (match) hits.add(match);
  }
  return [...hits];
}

/** Pure: requests to another site carrying an email address in the address itself. */
export function personalDataToOtherSites(urls: string[], pageUrl: string): string[] {
  let own = '';
  try { own = siteOf(new URL(pageUrl).hostname); } catch { return []; }
  const hits = new Set<string>();
  for (const url of urls) {
    try {
      const u = new URL(url);
      if (siteOf(u.hostname) === own) continue;
      if (EMAIL.test(decodeURIComponent(u.search + u.hash))) hits.add(u.hostname);
    } catch { /* unreadable address */ }
  }
  return [...hits];
}

function siteOf(host: string): string {
  if (/^[\d.]+$/.test(host) || host === 'localhost') return host;
  const parts = host.split('.');
  return parts.slice(-2).join('.');
}

export async function assertNoTrackingWithoutConsent(page: Page, obs: Observations): Promise<void> {
  await settlePage(page);
  await obs.settle();
  // The evidence recorder keeps documents and fetches; a tracking pixel is an image and a
  // tag is a script, so the browser's own list of everything this document loaded is read too.
  const loaded = await page.evaluate(() => performance.getEntriesByType('resource').map(e => e.name)).catch(() => [] as string[]);
  const urls = [...obs.network().slice(obs.networkMarkAtLastNavigation?.() ?? 0).map(e => e.url), ...loaded];
  const trackers = trackerRequests(urls);
  const cookies = (await page.context().cookies()).map(c => c.name).filter(n => TRACKER_COOKIES.test(n));
  const leaks = personalDataToOtherSites(urls, page.url());
  const banner = await page.evaluate(() => Array.from(document.querySelectorAll('button,a,[role=button]'))
    .some(el => /\b(?:accept|agree|allow)(?: all)?(?: cookies)?\b|\breject\b|\bdecline\b|\bmanage (?:cookies|preferences)\b/i.test((el as HTMLElement).innerText ?? ''))
    && /\bcookie/i.test(document.body.innerText));

  const problems: string[] = [];
  if (trackers.length > 0 || cookies.length > 0) {
    const what = [trackers.length ? `requests to ${trackers.join(', ')}` : '', cookies.length ? `cookies ${[...new Set(cookies)].join(', ')}` : '']
      .filter(Boolean).join(' and ');
    problems.push(banner
      ? `the page asks about cookies but tracks before anyone answers: ${what}`
      : `the page tracks without asking: ${what}, and nothing on it asks for consent`);
  }
  if (leaks.length > 0) problems.push(`an email address is sent in the address of a request to ${leaks.join(', ')}, another site`);
  if (problems.length === 0) return;
  throw new OracleError(`${problems.join('; ')}. Read from the requests and cookies the page made on its own, before any `
    + 'consent was given. Analytics and advertising cookies need consent first under GDPR and the ePrivacy rules, and '
    + 'personal data in an address ends up in the other site\'s logs.');
}

// ---------------------------------------------------------------------------------------
// Sortable columns sort
// ---------------------------------------------------------------------------------------

export type CellKind = 'number' | 'date' | 'text';
const NUMBER_CELL = /^[-+−]?\s*[£$€¥₹]?\s*[-+−]?\d[\d,\s]*(?:\.\d+)?\s*%?$/;
const EMPTY_CELL = /^(?:|-|—|–|n\/?a|none)$/i;

/** Pure: what kind of value a column holds, judged only when every non-empty cell agrees. */
export function columnKind(cells: string[]): CellKind {
  const filled = cells.map(c => c.trim()).filter(c => !EMPTY_CELL.test(c));
  if (filled.length > 0 && filled.every(c => NUMBER_CELL.test(c))) return 'number';
  if (filled.length > 0 && filled.every(c => /\d/.test(c) && !Number.isNaN(Date.parse(c)) && !NUMBER_CELL.test(c))) return 'date';
  return 'text';
}

const numberOf = (c: string) => Number(c.replace(/[−]/g, '-').replace(/[^\d.\-]/g, ''));

/** Pure: is the column in order, either way round? Empty cells are ignored wherever they sit. */
export function columnOrder(cells: string[], kind: CellKind): 'ascending' | 'descending' | 'unsorted' | 'unjudged' {
  const filled = cells.map(c => c.trim()).filter(c => !EMPTY_CELL.test(c));
  if (new Set(filled).size < 3) return 'unjudged';
  const cmp = (a: string, b: string) => kind === 'number' ? numberOf(a) - numberOf(b)
    : kind === 'date' ? Date.parse(a) - Date.parse(b)
      : a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  let up = true, down = true;
  for (let i = 1; i < filled.length; i++) {
    const d = cmp(filled[i - 1]!, filled[i]!);
    if (d > 0) up = false;
    if (d < 0) down = false;
  }
  return up ? 'ascending' : down ? 'descending' : 'unsorted';
}

async function readColumn(page: Page, column: number): Promise<string[]> {
  return page.evaluate(index => {
    const table = Array.from(document.querySelectorAll('table')).find(t => t.querySelectorAll('tbody tr').length >= 3);
    if (!table) return [];
    return Array.from(table.querySelectorAll('tbody tr'))
      .map(row => (row.children[index] as HTMLElement | undefined)?.innerText ?? '')
      .map(text => text.replace(/\s+/g, ' ').trim());
  }, column);
}

export async function assertColumnsSort(page: Page): Promise<void> {
  await settlePage(page);
  const headers = await page.evaluate(() => {
    const table = Array.from(document.querySelectorAll('table')).find(t => t.querySelectorAll('tbody tr').length >= 3);
    if (!table) return [];
    const ths = Array.from(table.querySelectorAll('thead th, tr:first-child th'));
    return ths.map((th, index) => ({
      index: (th as HTMLTableCellElement).cellIndex >= 0 ? (th as HTMLTableCellElement).cellIndex : index,
      label: (th as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
      sortable: th.hasAttribute('aria-sort') || !!th.querySelector('button, a, [role="button"]')
    })).filter(h => h.sortable && h.label !== '').slice(0, 6);
  });
  if (headers.length === 0) throw new InconclusiveError('No table with three or more rows has a column header offered as sortable (a button, a link or aria-sort in the header).');

  const problems: string[] = [];
  const judged: string[] = [];
  for (const header of headers) {
    const before = await readColumn(page, header.index);
    const press = async () => {
      const th = page.locator('table').filter({ has: page.locator('tbody tr:nth-child(3)') }).first().locator('th').nth(header.index);
      const target = th.locator('button, a, [role="button"]').first();
      await ((await target.count()) > 0 ? target : th).click({ timeout: 5000 });
      await page.waitForLoadState('load').catch(() => undefined);
      await settlePage(page);
      return readColumn(page, header.index);
    };
    let first: string[];
    try { first = await press(); } catch { continue; }
    let kind = columnKind(first);
    let order = columnOrder(first, kind);
    if (order === 'unsorted') {
      // Read again: a table that re-renders after a fetch may be caught half-way.
      await page.waitForTimeout(600);
      first = await readColumn(page, header.index);
      kind = columnKind(first);
      order = columnOrder(first, kind);
    }
    if (order === 'unjudged') continue;
    if (order !== 'unsorted') { judged.push(`"${header.label}" ${order}`); continue; }
    if (kind !== 'text') {
      problems.push(`"${header.label}" holds ${kind === 'number' ? 'numbers' : 'dates'} and was not in order after its header was pressed (${first.slice(0, 6).join(', ')}…)`);
      continue;
    }
    // Text may be ordered by a key the table does not show (status by priority). That is
    // judged only when pressing the header changes nothing at all, twice.
    let second: string[];
    try { second = await press(); } catch { continue; }
    if (first.join('\u0000') === before.join('\u0000') && second.join('\u0000') === before.join('\u0000')) {
      problems.push(`"${header.label}" is offered as sortable, and pressing it twice left the rows exactly as they were, in no order (${first.slice(0, 6).join(', ')}…)`);
    } else {
      judged.push(`"${header.label}" reorders by a key the table does not show, which is not judged`);
    }
  }
  if (problems.length > 0) {
    throw new OracleError(`A column the table offers to sort does not sort: ${problems.join('; ')}. A user sorting to find the largest `
      + 'or the latest is shown the wrong row first.');
  }
  if (judged.length === 0) throw new InconclusiveError('No sortable column held three or more different values to put in order.');
}

// ---------------------------------------------------------------------------------------
// The pager moves
// ---------------------------------------------------------------------------------------

export async function readRows(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const table = Array.from(document.querySelectorAll('table')).find(t => t.querySelectorAll('tbody tr').length > 0)
      ?? document.querySelector('table');
    // innerText of a row that is not drawn is its whole text, so a row a filter or a client-side
    // pager hides would be read as shown; only rows with a box on the page count.
    const shown = (r: Element) => r.getClientRects().length > 0;
    if (table) return Array.from(table.querySelectorAll('tbody tr')).filter(shown).map(r => (r as HTMLElement).innerText.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const list = document.querySelector('[role="list"], ul.results, ol.results');
    return list ? Array.from(list.children).filter(shown).map(r => (r as HTMLElement).innerText.replace(/\s+/g, ' ').trim()).filter(Boolean) : [];
  });
}

const PAGER_CONTROL = (which: 'next' | 'previous') => which === 'next'
  ? { rel: 'next', words: /^(?:next(?: page)?|›|»|>|→)$/i, aria: /\bnext\b/i }
  : { rel: 'prev', words: /^(?:prev(?:ious)?(?: page)?|‹|«|<|←)$/i, aria: /\bprev(?:ious)?\b/i };

async function pagerControl(page: Page, which: 'next' | 'previous') {
  const spec = PAGER_CONTROL(which);
  const rel = page.locator(`a[rel~="${spec.rel}"]`).first();
  if ((await rel.count()) > 0 && await rel.isVisible().catch(() => false)) return rel;
  const candidates = page.locator('a, button');
  const count = Math.min(await candidates.count(), 300);
  for (let i = 0; i < count; i++) {
    const c = candidates.nth(i);
    const text = ((await c.innerText().catch(() => '')) ?? '').trim();
    const aria = (await c.getAttribute('aria-label').catch(() => null)) ?? '';
    if ((spec.words.test(text) || spec.aria.test(aria)) && await c.isVisible().catch(() => false)) return c;
  }
  return null;
}

const isDisabled = async (control: import('playwright').Locator) =>
  (await control.isDisabled().catch(() => false))
  || (await control.getAttribute('aria-disabled').catch(() => null)) === 'true'
  || /\bdisabled\b/.test((await control.getAttribute('class').catch(() => null)) ?? '');

export async function assertPagerMoves(page: Page): Promise<void> {
  await settlePage(page);
  const next = await pagerControl(page, 'next');
  if (!next) throw new InconclusiveError('The page offers no Next control, so there is no second page to compare.');
  if (await isDisabled(next)) throw new InconclusiveError('Next is disabled: everything fits on one page.');
  const firstPage = await readRows(page);
  if (firstPage.length === 0) throw new InconclusiveError('The first page shows no rows to compare.');

  await next.click({ timeout: 5000 });
  await page.waitForLoadState('load').catch(() => undefined);
  await settlePage(page);
  let secondPage = await readRows(page);
  if (secondPage.join('\u0000') === firstPage.join('\u0000')) {
    await page.waitForTimeout(800);
    secondPage = await readRows(page);
  }

  const problems: string[] = [];
  if (secondPage.length === 0) {
    problems.push('Next was enabled and led to a page with no rows: the pager offered a page that does not exist');
  } else if (secondPage.join('\u0000') === firstPage.join('\u0000')) {
    problems.push(`Next showed exactly the same ${firstPage.length} rows again`);
  } else {
    const onFirst = new Set(firstPage);
    const repeated = secondPage.filter(r => onFirst.has(r));
    const uniqueOnFirst = new Set(firstPage).size === firstPage.length;
    if (repeated.length >= 2 && uniqueOnFirst) {
      problems.push(`${repeated.length} rows appear on both the first and second page (for example "${(repeated[0] ?? '').slice(0, 80)}"), so a row is shown twice and another is skipped`);
    }
  }

  if (problems.length === 0) {
    const previous = await pagerControl(page, 'previous');
    if (previous && !(await isDisabled(previous))) {
      await previous.click({ timeout: 5000 });
      await page.waitForLoadState('load').catch(() => undefined);
      await settlePage(page);
      let back = await readRows(page);
      if (back.join('\u0000') !== firstPage.join('\u0000')) { await page.waitForTimeout(800); back = await readRows(page); }
      if (back.join('\u0000') !== firstPage.join('\u0000')) {
        problems.push('Previous did not bring back the rows the first page showed');
      }
    }
  }
  if (problems.length > 0) {
    throw new OracleError(`The pager does not move through the list correctly: ${problems.join('; ')}.`);
  }
}

/** The total a list states about itself ("Showing 1-10 of 23", "23 results"), or null. */
export function statedTotal(text: string): number | null {
  const of = /\b\d[\d,]*\s*(?:-|–|to)\s*\d[\d,]*\s+of\s+(\d[\d,]*)\b/i.exec(text);
  const count = of ?? /\b(\d[\d,]*)\s+(?:results?|items?|records?|rows?|entries|matches)\b/i.exec(text);
  return count ? Number(count[1]!.replace(/,/g, '')) : null;
}

/**
 * NEG-024: the pager reaches the end of the list correctly, whatever the list's size. Every page
 * but the last is full, the last holds the remainder and is not empty, Next stops there, no row is
 * on two pages, and the rows add up to the total the list states. Where the list ends exactly on a
 * page, or one row past it, are the two boundaries that go wrong, and the result says which one
 * this list is at.
 */
export async function assertPagerReachesEnd(page: Page, maxPages = 25): Promise<string> {
  await settlePage(page);
  const total = statedTotal(await page.locator('body').innerText().catch(() => ''));
  const pages: string[][] = [await readRows(page)];
  if (pages[0]!.length === 0) throw new InconclusiveError('The list shows no rows, so its pages cannot be walked.');
  // A list with no pager at all has no end to walk to: only a total it states can be checked.
  const pager = await pagerControl(page, 'next');
  if (!pager) {
    if (total === null) throw new InconclusiveError('The list has no Next control and states no total, so there is no end of the list to reach.');
    if (total !== pages[0]!.length)
      throw new OracleError(`The pager does not reach the end of the list correctly: the list says it holds ${total} but shows ${pages[0]!.length} and offers no Next control${total > pages[0]!.length ? `, so ${total - pages[0]!.length} row(s) can never be reached` : ''}.`);
    return `The list has no pager and shows all ${total} rows it says it holds.`;
  }
  let ended = false;
  while (pages.length < maxPages) {
    const next = await pagerControl(page, 'next');
    if (!next || await isDisabled(next)) { ended = true; break; }
    const before = pages[pages.length - 1]!.join('\u0000');
    await next.click({ timeout: 5000 });
    await page.waitForLoadState('load').catch(() => undefined);
    await settlePage(page);
    let rows = await readRows(page);
    if (rows.join('\u0000') === before) { await page.waitForTimeout(800); rows = await readRows(page); }
    pages.push(rows);
  }
  if (!ended) throw new InconclusiveError(`Next was still enabled after ${maxPages} pages, so the end of the list was not reached.`);

  const problems: string[] = [];
  const size = pages[0]!.length; const last = pages[pages.length - 1]!; const shown = pages.reduce((n, p) => n + p.length, 0);
  if (pages.length > 1 && last.length === 0)
    problems.push(`Next was enabled on page ${pages.length - 1} and led to an empty page ${pages.length}: the pager offered a page that does not exist`);
  pages.slice(0, -1).forEach((p, i) => { if (i > 0 && p.length !== size) problems.push(`page ${i + 1} holds ${p.length} rows where every page before the last holds ${size}`); });
  if (last.length > size) problems.push(`the last page holds ${last.length} rows, more than the ${size} on a full page`);
  const seen = new Map<string, number>();
  pages.forEach((p, i) => p.forEach(r => { if (seen.has(r) && seen.get(r) !== i + 1 && new Set(p).size === p.length) problems.push(`"${r.slice(0, 60)}" is on page ${seen.get(r)} and page ${i + 1}`); else seen.set(r, i + 1); }));
  if (total !== null && total !== shown)
    problems.push(`the list says it holds ${total} but its ${pages.length} page(s) show ${shown}${total > shown ? `, so ${total - shown} row(s) can never be reached` : ''}`);
  if (problems.length > 0) throw new OracleError(`The pager does not reach the end of the list correctly: ${problems.slice(0, 6).join('; ')}.`);

  const boundary = pages.length === 1 ? 'everything fits on one page and Next is disabled'
    : last.length === size ? 'the list ends exactly on a page boundary, and Next stops there'
    : last.length === 1 ? 'the list ends one row past a full page, and that row has a page of its own'
    : `the last page holds the remaining ${last.length}`;
  return `Walked ${pages.length} page(s) of up to ${size} row(s) to the end: ${boundary}${total !== null ? `; the ${shown} rows shown match the stated total` : ''}.`;
}

// ---------------------------------------------------------------------------------------
// Core Web Vitals
// ---------------------------------------------------------------------------------------

/** Google's boundaries. A page fails only past "poor": a test machine is not a user's phone. */
export const VITALS = {
  lcp: { good: 2500, poor: 4000 }, cls: { good: 0.1, poor: 0.25 }, inp: { good: 200, poor: 500 }
} as const;

export interface Vitals { lcpMs: number | null; cls: number; inpMs: number | null }

/** Pure: CLS as Chrome scores it — the worst window of shifts at most 1s apart, 5s long. */
export function clsFromShifts(shifts: Array<{ t: number; value: number }>): number {
  let worst = 0, window = 0, start = -Infinity, last = -Infinity;
  for (const s of [...shifts].sort((a, b) => a.t - b.t)) {
    if (s.t - last > 1000 || s.t - start > 5000) { window = 0; start = s.t; }
    window += s.value; last = s.t; worst = Math.max(worst, window);
  }
  return Math.round(worst * 1000) / 1000;
}

/** Pure: which vitals are past "poor", in words. */
export function poorVitals(v: Vitals): string[] {
  const out: string[] = [];
  if (v.lcpMs !== null && v.lcpMs > VITALS.lcp.poor) out.push(`the largest element took ${Math.round(v.lcpMs)} ms to appear (LCP; good is under ${VITALS.lcp.good}, poor over ${VITALS.lcp.poor})`);
  if (v.cls > VITALS.cls.poor) out.push(`content moved by a layout shift score of ${v.cls} while the page loaded (CLS; good is under ${VITALS.cls.good}, poor over ${VITALS.cls.poor})`);
  if (v.inpMs !== null && v.inpMs > VITALS.inp.poor) out.push(`a key press took ${Math.round(v.inpMs)} ms to be answered on screen (INP; good is under ${VITALS.inp.good}, poor over ${VITALS.inp.poor})`);
  return out;
}

async function readVitals(page: Page): Promise<Vitals> {
  await page.waitForLoadState('load').catch(() => undefined);
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    const w = window as unknown as { __qanxtEvents?: number[] };
    w.__qanxtEvents = [];
    try {
      new PerformanceObserver(list => { for (const e of list.getEntries()) w.__qanxtEvents!.push(e.duration); })
        .observe({ type: 'event', durationThreshold: 16 } as PerformanceObserverInit);
    } catch { /* event timing not supported */ }
  });
  // A key that does nothing, so responsiveness is measured without acting on the application.
  await page.locator('body').focus().catch(() => undefined);
  const settled1 = await watchSettling(page);
  await page.keyboard.press('Shift');
  await settled1.wait({ atLeastMs: 400 });
  return page.evaluate(() => new Promise<{ lcpMs: number | null; shifts: Array<{ t: number; value: number }>; inpMs: number | null }>(resolve => {
    let lcp: number | null = null;
    const shifts: Array<{ t: number; value: number }> = [];
    try {
      new PerformanceObserver(l => { for (const e of l.getEntries()) { const x = e as PerformanceEntry & { renderTime?: number; loadTime?: number }; lcp = Math.max(lcp ?? 0, x.renderTime || x.loadTime || x.startTime); } })
        .observe({ type: 'largest-contentful-paint', buffered: true });
    } catch { /* unsupported */ }
    try {
      new PerformanceObserver(l => { for (const e of l.getEntries()) { const x = e as PerformanceEntry & { value: number; hadRecentInput: boolean }; if (!x.hadRecentInput) shifts.push({ t: x.startTime, value: x.value }); } })
        .observe({ type: 'layout-shift', buffered: true });
    } catch { /* unsupported */ }
    setTimeout(() => {
      const events = (window as unknown as { __qanxtEvents?: number[] }).__qanxtEvents ?? [];
      resolve({ lcpMs: lcp, shifts, inpMs: events.length > 0 ? Math.max(...events) : 0 });
    }, 300);
  })).then(r => ({ lcpMs: r.lcpMs, cls: clsFromShifts(r.shifts), inpMs: r.inpMs }));
}

export async function assertWebVitals(page: Page): Promise<string> {
  let vitals = await readVitals(page);
  let poor = poorVitals(vitals);
  if (poor.length > 0) {
    // Once more from a fresh load: a cold cache or a busy machine is not the page's fault.
    await page.reload({ waitUntil: 'load' }).catch(() => undefined);
    const again = await readVitals(page);
    vitals = { lcpMs: again.lcpMs === null || vitals.lcpMs === null ? again.lcpMs ?? vitals.lcpMs : Math.min(again.lcpMs, vitals.lcpMs),
               cls: Math.min(again.cls, vitals.cls),
               inpMs: again.inpMs === null || vitals.inpMs === null ? again.inpMs ?? vitals.inpMs : Math.min(again.inpMs, vitals.inpMs) };
    poor = poorVitals(vitals);
  }
  const summary = `LCP ${vitals.lcpMs === null ? 'not measured' : `${Math.round(vitals.lcpMs)} ms`}, CLS ${vitals.cls}, INP ${vitals.inpMs === null ? 'not measured' : `${Math.round(vitals.inpMs)} ms`}`;
  if (poor.length > 0) {
    throw new OracleError(`On two loads, ${poor.join('; ')}. Measured: ${summary}. These are the figures search engines and users judge a page by.`);
  }
  if (vitals.lcpMs === null) throw new InconclusiveError(`This browser reported no largest contentful paint, so loading speed could not be judged (${summary}).`);
  return summary;
}

// ---------------------------------------------------------------------------------------
// Another site is down
// ---------------------------------------------------------------------------------------

async function ownContent(page: Page): Promise<{ text: number; headings: string[] }> {
  return page.evaluate(() => ({
    text: (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().length,
    headings: Array.from(document.querySelectorAll('h1, h2')).map(h => (h as HTMLElement).innerText.trim()).filter(Boolean).slice(0, 10)
  }));
}

export async function assertSurvivesThirdPartyFailure(page: Page): Promise<void> {
  await settlePage(page);
  const origin = new URL(page.url()).origin;
  const before = await ownContent(page);
  const others = await page.evaluate(o => [...new Set(performance.getEntriesByType('resource')
    .map(e => { try { return new URL(e.name).origin; } catch { return o; } }).filter(x => x !== o && /^https?:/.test(x)))], origin);
  if (others.length === 0) throw new InconclusiveError('The page loads nothing from another site, so there is no outside service to fail.');
  if (before.text === 0) throw new InconclusiveError('The page shows no text of its own to compare.');

  const blocked = (url: string) => { try { return new URL(url).origin !== origin; } catch { return false; } };
  const handler = (route: import('playwright').Route) => blocked(route.request().url()) ? route.abort('connectionrefused') : route.continue();
  await page.route('**/*', handler);
  try {
    await page.reload({ waitUntil: 'load', timeout: 20_000 }).catch(() => undefined);
    await settlePage(page);
    let after = await ownContent(page);
    if (after.text < before.text * 0.3) { await page.waitForTimeout(2000); after = await ownContent(page); }
    const lostHeadings = before.headings.filter(h => !after.headings.includes(h));
    const problems: string[] = [];
    if (after.text < before.text * 0.3) problems.push(`its text fell from ${before.text} to ${after.text} characters`);
    if (before.headings.length > 0 && lostHeadings.length === before.headings.length) problems.push(`every heading it had (${before.headings.slice(0, 3).map(h => `"${h}"`).join(', ')}) disappeared`);
    const spinning = await visibleLoadingIndicators(page);
    if (spinning.length > 0) { await page.waitForTimeout(5000); if ((await visibleLoadingIndicators(page)).length > 0) problems.push(`it was still showing a loading indicator (${spinning[0]}) after five seconds`); }
    if (problems.length > 0) {
      throw new OracleError(`With ${others.length === 1 ? 'the one other site' : `the ${others.length} other sites`} it depends on unreachable (${others.slice(0, 4).join(', ')}), the page `
        + `${problems.join(', and ')}. When an analytics, font, chat or payment provider is down, the page's own content should still show.`);
    }
  } finally {
    await page.unroute('**/*', handler).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------------------
// Every common width
// ---------------------------------------------------------------------------------------

/** Phones (320 is WCAG 1.4.10's reflow width), large phones, tablet, laptop, desktop. */
export const COMMON_WIDTHS = [320, 360, 390, 430, 768, 1024, 1366, 1920] as const;

export async function problemsAtWidth(page: Page): Promise<string[]> {
  const layout = await readLayoutProblems(page);
  const sideways = await page.evaluate(() => {
    const doc = document.documentElement;
    return doc.scrollWidth > doc.clientWidth + 1 ? doc.scrollWidth - doc.clientWidth : 0;
  });
  const label: Record<LayoutProblem['kind'], string> = {
    'overlap': 'overlaps another control', 'covered': 'is covered', 'cut-off': 'is cut off', 'clipped-text': 'has text cut off'
  };
  const out = layout.problems.map(p => `${p.where} ${label[p.kind]}`);
  if (sideways > 0) out.push(`the page scrolls sideways by ${sideways}px`);
  return out;
}

export async function assertLayoutAcrossWidths(page: Page, widths: readonly number[] = COMMON_WIDTHS): Promise<void> {
  await settlePage(page);
  const original = page.viewportSize();
  const found: string[] = [];
  try {
    for (const width of widths) {
      const settled2 = await watchSettling(page);
      await page.setViewportSize({ width, height: width < 768 ? 800 : 900 });
      await settled2.wait({ atLeastMs: 300 });
      const first = await problemsAtWidth(page);
      if (first.length === 0) continue;
      await page.waitForTimeout(500);
      const again = new Set(await problemsAtWidth(page));
      const held = first.filter(p => again.has(p));
      if (held.length > 0) found.push(`at ${width}px: ${held.slice(0, 3).join('; ')}${held.length > 3 ? `; and ${held.length - 3} more` : ''}`);
    }
  } finally {
    if (original) await page.setViewportSize(original).catch(() => undefined);
  }
  if (found.length > 0) {
    throw new OracleError(`The layout breaks at ${found.length === 1 ? 'one common width' : `${found.length} of ${widths.length} common widths`}: `
      + `${found.join(' | ')}. Each was read twice. 320px is the width WCAG 1.4.10 requires content to fit without scrolling sideways.`);
  }
}

/**
 * ACC-009, WCAG 1.4.4: text made twice as large, alone, without the page zooming with it.
 *
 * Whole-page zoom is reflow, which the widths above cover: 200% of a 1280px window lays out as
 * 640px. What they cannot see is a person who enlarges text only, which every browser offers and
 * which breaks a layout built from boxes of fixed height. The root font size is doubled, so
 * everything sized in rem or em grows as it would; the page is then read for text cut off,
 * controls overlapping and sideways scrolling, at a desktop width so a problem is the text's and
 * not the window's. A problem that was already there before the text grew is not counted.
 *
 * Text sized in pixels does not grow this way, and it is not a failure: browsers scale it with
 * the whole page. Where body text grows by less than half, nothing was enlarged, and the check
 * says so rather than passing.
 */
export async function assertTextResizes(page: Page): Promise<void> {
  await settlePage(page);
  await refuseNonHtml(page);
  const original = page.viewportSize();
  const sizeOfText = () => page.evaluate(() => {
    const candidates = Array.from(document.querySelectorAll('p, li, td, label, a, span, h1, h2, h3, button'))
      .filter(el => (el.textContent ?? '').trim().length > 2 && (el as HTMLElement).offsetParent !== null).slice(0, 40);
    if (candidates.length === 0) return 0;
    return candidates.reduce((sum, el) => sum + parseFloat(getComputedStyle(el).fontSize || '0'), 0) / candidates.length;
  });
  try {
    const settled3 = await watchSettling(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await settled3.wait({ atLeastMs: 300 });
    const before = new Set(await problemsAtWidth(page));
    const textBefore = await sizeOfText();
    await page.evaluate(() => {
      const style = document.createElement('style');
      style.id = 'qanxt-text-200';
      style.textContent = 'html { font-size: 200% !important; }';
      document.head.appendChild(style);
    });
    await page.waitForTimeout(400);
    const textAfter = await sizeOfText();
    if (textBefore === 0 || textAfter < textBefore * 1.5) {
      throw new InconclusiveError(`Doubling the text size changed the page's text from ${textBefore.toFixed(1)}px to ${textAfter.toFixed(1)}px on average: `
        + 'it is sized in pixels, which browsers enlarge with the whole page rather than on its own, and the reflow widths cover that.');
    }
    const first = (await problemsAtWidth(page)).filter(p => !before.has(p));
    if (first.length > 0) {
      await page.waitForTimeout(500);
      const again = new Set(await problemsAtWidth(page));
      const held = first.filter(p => again.has(p));
      if (held.length > 0) {
        throw new OracleError(`With text at 200% (${textBefore.toFixed(1)}px to ${textAfter.toFixed(1)}px on average) at 1280px: `
          + `${held.slice(0, 4).join('; ')}${held.length > 4 ? `; and ${held.length - 4} more` : ''}. None of these was there before the text grew, `
          + 'and each was read twice. WCAG 1.4.4 asks that text can be doubled without losing content or function.');
      }
    }
  } finally {
    await page.evaluate(() => document.getElementById('qanxt-text-200')?.remove()).catch(() => undefined);
    if (original) await page.setViewportSize(original).catch(() => undefined);
  }
}

/**
 * ACC-007, WCAG 1.4.11: a box a person types into has to be seen to be one.
 *
 * axe-core measures the contrast of text, not of the edge of a field, so a text box drawn with a
 * pale grey border on white passes every automated rule and is invisible to someone with low
 * vision. Each visible text box, list and text area is read for what draws its edge: a border at
 * least one pixel wide, on any side (an underline is a boundary), or a fill that differs from what
 * is behind it. The stronger of the two has to reach 3:1 against the background behind the field.
 *
 * Buttons are not asked: their text identifies them. Checkboxes and radio buttons drawn by the
 * browser itself are exempt under the criterion. A field over a background image is not judged,
 * because the colour behind it is not one colour, and the result counts it.
 */
export async function assertControlBoundaries(page: Page): Promise<void> {
  await settlePage(page);
  await refuseNonHtml(page);
  const read = await page.evaluate(() => {
    const rgba = (value: string): [number, number, number, number] | null => {
      const m = value.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const parts = m[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts.length > 3 ? parts[3]! : 1];
    };
    const lum = ([r, g, b]: number[]) => {
      const c = [r!, g!, b!].map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
    };
    const ratio = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
    const over = (top: number[], below: number[]) => { const a = top[3] ?? 1; return [0, 1, 2].map(i => top[i]! * a + below[i]! * (1 - a)); };
    /** What is painted behind an element: the first ancestor with a fill, blended down to white. */
    const behind = (el: Element): number[] | 'image' => {
      const layers: number[][] = [];
      for (let node = el.parentElement; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.backgroundImage && style.backgroundImage !== 'none') return 'image';
        const c = rgba(style.backgroundColor);
        if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
      }
      return layers.reverse().reduce((acc, layer) => over(layer, acc), [255, 255, 255]);
    };
    const describe = (el: Element) => {
      const label = (el as HTMLInputElement).labels?.[0]?.textContent?.trim()
        || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || el.id || el.tagName.toLowerCase();
      return `"${label.replace(/\s+/g, ' ').slice(0, 40)}"`;
    };
    const fields = Array.from(document.querySelectorAll('input, select, textarea')).filter(el => {
      const type = (el as HTMLInputElement).type?.toLowerCase() ?? '';
      if (/^(hidden|checkbox|radio|submit|button|reset|image|range|color|file)$/.test(type)) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 4 && r.height > 4 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0;
    }).slice(0, 60);
    const weak: string[] = [];
    let judged = 0; let overImages = 0;
    for (const el of fields) {
      const back = behind(el);
      if (back === 'image') { overImages++; continue; }
      const s = getComputedStyle(el);
      if (s.backgroundImage && s.backgroundImage !== 'none') { overImages++; continue; }
      judged++;
      let best = 1;
      for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
        const width = parseFloat(s.getPropertyValue(`border-${side.toLowerCase()}-width`));
        const style = s.getPropertyValue(`border-${side.toLowerCase()}-style`);
        const colour = rgba(s.getPropertyValue(`border-${side.toLowerCase()}-color`));
        if (width >= 1 && style !== 'none' && style !== 'hidden' && colour && colour[3] > 0) best = Math.max(best, ratio(over(colour, back), back));
      }
      const fill = rgba(s.backgroundColor);
      if (fill && fill[3] > 0) best = Math.max(best, ratio(over(fill, back), back));
      if (best < 3) weak.push(`${describe(el)} (${best.toFixed(2)}:1)`);
    }
    return { weak, judged, overImages };
  });
  if (read.judged === 0) {
    throw new InconclusiveError(read.overImages > 0
      ? `Every field on the page sits over a background image (${read.overImages}), so the colour behind its edge is not one colour and was not judged.`
      : 'The page has no visible text box, list or text area to judge.');
  }
  if (read.weak.length > 0) {
    throw new OracleError(`${read.weak.length} of ${read.judged} field${read.judged === 1 ? '' : 's'} cannot be told from the page around ${read.weak.length === 1 ? 'it' : 'them'}: `
      + `${read.weak.slice(0, 6).join(', ')}${read.weak.length > 6 ? `, and ${read.weak.length - 6} more` : ''}. Neither the border nor the fill of each reaches 3:1 against the background `
      + 'behind it, which WCAG 1.4.11 asks of what identifies a control.'
      + (read.overImages > 0 ? ` ${read.overImages} field${read.overImages === 1 ? '' : 's'} over a background image ${read.overImages === 1 ? 'was' : 'were'} not judged.` : ''));
  }
}
