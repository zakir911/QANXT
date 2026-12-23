import type { Page } from 'playwright';
import { OracleError, settlePage, type Observations } from './form-oracles.js';

/**
 * A script, stylesheet, font, image or media file the page asked for and did not get.
 *
 * Kept apart from the execution's network record on purpose. That record holds documents and
 * API calls, and failure analysis reads every failed entry in it as a reason a test failed: a
 * missing logo written there would start explaining unrelated failures as "a request failed".
 * Only the check that asks about the page's own files reads this list.
 */
export interface ResourceLoad {
  url: string;
  resourceType: string;
  /** The status the server answered, when it answered. */
  statusCode?: number;
  /** Why the browser gave up, when the server never answered. */
  failureText?: string;
}

/** The kinds of file a page asks for to draw itself. */
export const PAGE_RESOURCE_TYPES = new Set(['script', 'stylesheet', 'image', 'font', 'media']);

/** What the step's value may say. Both default to true. */
interface ResourcesDescriptor {
  /** Whether the page's own document must have answered 2xx. */
  document?: boolean;
  /** Whether the page's own scripts, styles, fonts and images must have loaded. */
  resources?: boolean;
  /** Whether every link the page shows to its own site must lead somewhere. Defaults to false:
   *  it sends a request per link, so only the test that asks for it pays for it. */
  links?: boolean;
}

/** A link as the page draws it. */
export interface PageLink {
  href: string;
  text: string;
  /** Set when the anchor is wired to do something other than open the address: a
   *  `data-method`, a `data-confirm`, an onclick handler, or a `download`. */
  wired?: boolean;
}

/** Words in a link's address or text meaning that following it changes something. */
const STATE_CHANGING = /\b(log[-_ ]?out|sign[-_ ]?out|logoff|delete|remove|destroy|unsubscribe|revoke|deactivate|purge|reset)\b/i;

/** The most links one page is asked about. A page with hundreds is a listing, and the same
 *  shape repeated tells nothing the first thirty did not. */
export const MAX_LINKS_CHECKED = 30;

/**
 * The links worth requesting: the page's own site only, each address once, without the
 * fragment, and none whose following could change something.
 *
 * Another site's link is left out for the reason third-party files are: a refusal from a
 * site that blocks automated requests, or the test machine's network, would read as the
 * application's broken link. A link that signs out, deletes, or is wired to a script is
 * left out because a GET to it is not a harmless question.
 */
export function linksToCheck(links: PageLink[], pageUrl: string): { url: string; text: string }[] {
  let origin: string;
  try { origin = new URL(pageUrl).origin; } catch { return []; }
  const seen = new Set<string>();
  const out: { url: string; text: string }[] = [];
  for (const link of links) {
    if (link.wired) continue;
    let url: URL;
    try { url = new URL(link.href, pageUrl); } catch { continue; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    if (url.origin !== origin) continue;
    if (STATE_CHANGING.test(url.pathname + url.search) || STATE_CHANGING.test(link.text)) continue;
    url.hash = '';
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    out.push({ url: url.href, text: link.text.trim().slice(0, 60) });
    if (out.length >= MAX_LINKS_CHECKED) break;
  }
  return out;
}

/**
 * Whether an answer means the link leads nowhere. 404 and 410 say the address does not exist
 * and 5xx that it breaks; 401 and 403 are left out on purpose, because a link to a screen this
 * account may not open can be a correct refusal, and calling it broken would be a false bug.
 */
export function linkIsBroken(status: number | undefined): boolean {
  return status === 404 || status === 410 || (status !== undefined && status >= 500);
}

/**
 * Whether a resource failure belongs to the page under test.
 *
 * Same origin only. A third-party file failing is as often the test machine's network as the
 * application, and a check that cannot tell the two apart must not call either a defect. The
 * browser's own request for /favicon.ico is left out because the page never asked for it:
 * Chromium fetches it whether or not the page names one.
 *
 * `net::ERR_ABORTED` is a request the browser cancelled because the page moved on, which is
 * navigation and not a missing file.
 */
export function brokenOwnResources(loads: ResourceLoad[], pageUrl: string): ResourceLoad[] {
  let origin: string;
  try { origin = new URL(pageUrl).origin; } catch { return []; }
  const seen = new Set<string>();
  return loads.filter(load => {
    if (!PAGE_RESOURCE_TYPES.has(load.resourceType)) return false;
    let url: URL;
    try { url = new URL(load.url); } catch { return false; }
    if (url.origin !== origin) return false;
    if (url.pathname === '/favicon.ico') return false;
    const broken = (load.statusCode ?? 0) >= 400
      || (load.statusCode === undefined && load.failureText !== undefined && !/ERR_ABORTED/i.test(load.failureText));
    if (!broken || seen.has(load.url)) return false;
    seen.add(load.url);
    return true;
  });
}

/**
 * The status the page's own document finally answered with, following redirects.
 *
 * Undefined when the page was reached without a document load — an application that renders
 * in the browser and was moved by its own router — because then there is no answer to judge.
 */
export function documentStatus(obs: Observations): { status: number; url: string } | undefined {
  const since = obs.network().slice(obs.networkMarkAtLastNavigation());
  const documents = since.filter(e => e.resourceType === 'document' && e.statusCode !== undefined);
  const final = [...documents].reverse().find(e => e.statusCode! < 300 || e.statusCode! >= 400);
  return final ? { status: final.statusCode!, url: final.url } : undefined;
}

function describe(load: ResourceLoad): string {
  const what = load.resourceType === 'stylesheet' ? 'stylesheet' : load.resourceType;
  const how = load.statusCode !== undefined ? `HTTP ${load.statusCode}` : (load.failureText ?? 'no answer');
  return `${what} ${load.url} (${how})`;
}

/**
 * The page opened with a successful answer and every file of its own loaded.
 *
 * Two things a "the page opens" test never asked. A page can answer 404 with a perfectly
 * ordinary-looking body — a styled "not found" screen, or the real content behind the wrong
 * status — and pass every check that reads only what is drawn. And a page whose logo, script
 * or stylesheet is missing still opens: the missing script is a button that does nothing, the
 * missing stylesheet is a page laid out as plain text, and nothing failed on the server.
 *
 * Images are also read from the page itself, because an image the browser had cached as broken
 * or one injected after load raises no fresh request: an `<img>` that finished loading with no
 * width is broken whatever the network said.
 */
export async function assertResourcesLoad(page: Page, obs: Observations, value?: string): Promise<void> {
  let config: ResourcesDescriptor = {};
  try { config = value ? JSON.parse(value) as ResourcesDescriptor : {}; } catch { config = {}; }
  await settlePage(page);
  await obs.settle();
  const problems: string[] = [];

  if (config.document !== false) {
    const answered = documentStatus(obs);
    if (answered && answered.status >= 400) {
      problems.push(`the page itself answered HTTP ${answered.status} (${answered.url}), so whatever it shows is an error page`);
    }
  }

  if (config.resources !== false) {
    const pageUrl = page.url();
    const recorded = obs.resources ? obs.resources().slice(obs.resourceMarkAtLastNavigation?.() ?? 0) : [];
    const broken = brokenOwnResources(recorded, pageUrl);
    const drawn = await page.evaluate(() => Array.from(document.images)
      .filter(img => img.complete && img.naturalWidth === 0 && (img.currentSrc || img.src) && !(img.currentSrc || img.src).startsWith('data:'))
      .map(img => img.currentSrc || img.src)).catch(() => [] as string[]);
    let origin = '';
    try { origin = new URL(pageUrl).origin; } catch { /* about:blank */ }
    for (const src of drawn) {
      try {
        if (new URL(src).origin !== origin || broken.some(b => b.url === src)) continue;
      } catch { continue; }
      broken.push({ url: src, resourceType: 'image', failureText: 'the image finished loading with nothing to draw' });
    }
    if (broken.length > 0) {
      problems.push(`${broken.length === 1 ? 'one of its own files did' : `${broken.length} of its own files did`} not load: `
        + broken.slice(0, 5).map(describe).join('; ') + (broken.length > 5 ? `; and ${broken.length - 5} more` : ''));
    }
  }

  if (config.links === true) {
    const pageUrl = page.url();
    const drawn = await page.evaluate(() => Array.from(document.querySelectorAll('a[href]')).map(a => {
      const el = a as HTMLAnchorElement;
      return {
        href: el.getAttribute('href') ?? '',
        text: (el.innerText || el.getAttribute('aria-label') || '').trim(),
        wired: el.hasAttribute('data-method') || el.hasAttribute('data-confirm') || el.hasAttribute('onclick') || el.hasAttribute('download')
      };
    })).catch(() => [] as PageLink[]);
    const broken: string[] = [];
    for (const link of linksToCheck(drawn, pageUrl)) {
      try {
        const answer = await page.request.get(link.url, { maxRedirects: 5, timeout: 10_000, failOnStatusCode: false });
        if (linkIsBroken(answer.status())) broken.push(`"${link.text || link.url}" → ${link.url} (HTTP ${answer.status()})`);
      } catch (error) {
        broken.push(`"${link.text || link.url}" → ${link.url} (${(error as Error).message.split('\n')[0]})`);
      }
    }
    if (broken.length > 0) {
      problems.push(`${broken.length === 1 ? 'one link it shows leads' : `${broken.length} links it shows lead`} nowhere: `
        + broken.slice(0, 5).join('; ') + (broken.length > 5 ? `; and ${broken.length - 5} more` : ''));
    }
  }

  if (problems.length > 0) {
    const asked = config.links === true && config.document === false && config.resources === false
      ? 'Expected every link the page shows to its own site to lead somewhere'
      : 'Expected the page to answer successfully and load its own files';
    throw new OracleError(`${asked}, but ${problems.join(', and ')}.`);
  }
}
