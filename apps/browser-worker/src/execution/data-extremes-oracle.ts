import type { Page, Route } from 'playwright';
import { InconclusiveError, OracleError } from './form-oracles.js';
import { CONTROLS, measure, type Measure } from './text-expansion-oracle.js';

/**
 * UIV-030: does the layout hold with no data and with very long data?
 *
 * The page's own same-origin JSON answers are rewritten on the way in, and the page reloaded
 * once for each state:
 * - empty: every list is emptied and every string blanked;
 * - long: every string of three characters or more is stretched past 80 characters with
 *   one long word (which cannot wrap), and every list is made five times as long.
 * Each state is measured as the normal page is: a control or heading now cut off, and
 * sideways scrolling that was not there. Only what the state introduced counts. A page that
 * fetched no JSON is not judged here (its text is lengthened by the 40%-longer check instead).
 */

const LONG_WORD = 'W' + 'w'.repeat(79);
export type Extreme = 'empty' | 'long';

export function rewrite(value: unknown, mode: Extreme): unknown {
  if (Array.isArray(value)) {
    if (mode === 'empty') return [];
    const items = value.map(v => rewrite(v, mode));
    const out: unknown[] = [];
    for (let i = 0; i < 5 && out.length < 200; i++) out.push(...items);
    return out.slice(0, Math.max(200, items.length));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, rewrite(v, mode)]));
  }
  if (typeof value === 'string') {
    if (mode === 'empty') return '';
    return value.length >= 3 ? `${value}${LONG_WORD}` : value;
  }
  return value;
}

async function load(page: Page, url: string, mode: Extreme | null, timeoutMs: number): Promise<{ measured: Measure; rewritten: number }> {
  const origin = new URL(url).origin;
  let rewritten = 0;
  const handler = async (route: Route) => {
    const request = route.request();
    if (request.method() !== 'GET' || !['fetch', 'xhr'].includes(request.resourceType()) || !request.url().startsWith(origin)) return route.fallback();
    const response = await route.fetch().catch(() => null);
    if (!response) return route.fallback();
    const type = response.headers()['content-type'] ?? '';
    if (!mode || !/json/i.test(type) || response.status() !== 200) return route.fulfill({ response });
    let body: unknown;
    try { body = JSON.parse(await response.text()); } catch { return route.fulfill({ response }); }
    rewritten++;
    return route.fulfill({ response, body: JSON.stringify(rewrite(body, mode)), headers: { ...response.headers(), 'content-length': '' } });
  };
  await page.route('**/*', handler);
  try {
    await page.goto(url, { waitUntil: 'load', timeout: timeoutMs });
    await page.waitForLoadState('networkidle', { timeout: Math.min(timeoutMs, 5000) }).catch(() => undefined);
    await page.evaluate((selector) => {
      for (const el of Array.from(document.querySelectorAll(selector)))
        el.setAttribute('data-qanxt-text', (el.textContent ?? '').trim().replace(/\s+/g, ' ').replace(/Ww{20,}/g, ''));
    }, CONTROLS);
    return { measured: await measure(page), rewritten };
  } finally {
    await page.unroute('**/*', handler);
  }
}

export async function assertLayoutWithDataExtremes(page: Page, timeoutMs: number): Promise<string> {
  const url = page.url();
  try {
    const normal = await load(page, url, null, timeoutMs);
    const results: Array<{ mode: Extreme; problems: string[] }> = [];
    let judged = 0;
    for (const mode of ['empty', 'long'] as const) {
      const state = await load(page, url, mode, timeoutMs);
      if (state.rewritten === 0) continue;
      judged++;
      const known = new Set(normal.measured.clipped);
      const clipped = state.measured.clipped.filter(c => !known.has(c));
      const problems: string[] = [];
      if (clipped.length > 0) problems.push(`${clipped.length === 1 ? 'a control or heading is' : `${clipped.length} controls and headings are`} cut off: ${clipped.slice(0, 5).join(', ')}`);
      if (state.measured.pageOverflow > 8 && normal.measured.pageOverflow <= 8) problems.push(`the page scrolls sideways by ${state.measured.pageOverflow}px`);
      results.push({ mode, problems });
    }
    if (judged === 0) throw new InconclusiveError('Not evaluated: the page fetched no JSON from its own server, so its data could not be emptied or lengthened here.');
    const failing = results.filter(r => r.problems.length > 0);
    if (failing.length > 0) {
      const say = (r: { mode: Extreme; problems: string[] }) => `${r.mode === 'empty' ? 'With no data (every list emptied)' : 'With very long data (long values, five times the rows)'}, ${r.problems.join(' and ')}`;
      throw new OracleError(`${failing.map(say).join('. ')}. The same page with its normal data had neither.`);
    }
    return `The layout holds with no data and with very long data (${results.map(r => r.mode).join(' and ')} judged).`;
  } finally {
    await page.goto(url, { waitUntil: 'load', timeout: timeoutMs }).catch(() => undefined);
  }
}
