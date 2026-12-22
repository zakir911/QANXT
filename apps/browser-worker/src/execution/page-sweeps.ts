import type { Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage, type Observations } from './form-oracles.js';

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

const TRACKER_HOSTS = [
  'google-analytics.com', 'googletagmanager.com', 'doubleclick.net', 'googleadservices.com', 'connect.facebook.net',
  'facebook.com/tr', 'hotjar.com', 'hotjar.io', 'cdn.segment.com', 'api.segment.io', 'mixpanel.com', 'clarity.ms',
  'snap.licdn.com', 'px.ads.linkedin.com', 'static.ads-twitter.com', 'analytics.tiktok.com', 'amplitude.com',
  'fullstory.com', 'heapanalytics.com', 'criteo.com', 'criteo.net', 'taboola.com', 'outbrain.com', 'bat.bing.com',
  'quantserve.com', 'scorecardresearch.com'
];
const TRACKER_COOKIES = /^(?:_ga|_ga_\w+|_gid|_gat\w*|_gcl_\w+|_fbp|_fbc|_hj\w+|_clck|_clsk|ajs_anonymous_id|ajs_user_id|mp_\w+_mixpanel|amplitude_id\w*|_uetsid|_uetvid|IDE|li_sugr|_ttp|_pin_unauth|__qca)$/;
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

async function readRows(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const table = Array.from(document.querySelectorAll('table')).find(t => t.querySelectorAll('tbody tr').length > 0)
      ?? document.querySelector('table');
    if (table) return Array.from(table.querySelectorAll('tbody tr')).map(r => (r as HTMLElement).innerText.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const list = document.querySelector('[role="list"], ul.results, ol.results');
    return list ? Array.from(list.children).map(r => (r as HTMLElement).innerText.replace(/\s+/g, ' ').trim()).filter(Boolean) : [];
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
