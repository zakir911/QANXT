import type { Browser, Page } from 'playwright';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * MOB-009: does the page still work on a slow mobile connection?
 *
 * Read twice in fresh windows carrying the session of the test's own window: once as the network
 * allows, once over the Chrome DevTools "Slow 3G" profile (2 s latency, 400 kbit/s each way).
 * Slow is expected; broken is not. Fails when, on the slow connection, the page
 * - never shows its content within the limit,
 * - raises a script error the normal reading does not (a request given up on by the page's own
 *   timer is the usual cause), or
 * - is left with under half the text the normal reading shows (an error box in place of data).
 * Both load times are recorded. Packet loss is not simulated: this Chromium cannot.
 */

export const SLOW_3G = { offline: false, latency: 2000, downloadThroughput: 50_000, uploadThroughput: 50_000 };

export interface NetworkReading { loadMs: number | null; errors: string[]; text: string }

export function slowProblems(normal: NetworkReading, slow: NetworkReading, limitMs: number): string[] {
  const problems: string[] = [];
  if (slow.loadMs === null) problems.push(`it had not finished loading after ${Math.round(limitMs / 1000)} s`);
  const known = new Set(normal.errors);
  const added = slow.errors.filter(e => !known.has(e));
  if (added.length > 0) problems.push(`it raises a script error the normal connection does not: ${added.slice(0, 2).map(e => `"${e}"`).join(', ')}`);
  const n = normal.text.trim().length; const s = slow.text.trim().length;
  if (n >= 80 && s < n * 0.5) problems.push(`it shows ${s} characters of text against ${n} on the normal connection`);
  return problems;
}

async function read(browser: Browser, page: Page, throttle: boolean, limitMs: number): Promise<NetworkReading> {
  const context = await browser.newContext({ storageState: await page.context().storageState(), viewport: page.viewportSize() ?? undefined });
  try {
    const tab = await context.newPage();
    const errors: string[] = [];
    tab.on('pageerror', e => { if (errors.length < 10) errors.push(String(e.message ?? e).slice(0, 160)); });
    if (throttle) {
      const cdp = await context.newCDPSession(tab);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', SLOW_3G);
    }
    const started = Date.now();
    let loadMs: number | null = null;
    try {
      await tab.goto(page.url(), { waitUntil: 'load', timeout: limitMs });
      loadMs = Date.now() - started;
      await tab.waitForLoadState('networkidle', { timeout: Math.max(1000, limitMs - loadMs) }).catch(() => undefined);
      await tab.waitForTimeout(throttle ? 1500 : 300);
    } catch { /* not loaded within the limit */ }
    // A page still navigating has no document to read, and waiting for one would never end.
    const text = loadMs === null ? '' : await tab.evaluate(() => document.body?.innerText ?? '').catch(() => '');
    return { loadMs, errors, text };
  } finally { await context.close(); }
}

export async function assertUsableOnSlowNetwork(page: Page, limitMs = 45_000): Promise<string> {
  const browser = page.context().browser();
  if (!browser || browser.browserType().name() !== 'chromium')
    throw new InconclusiveError('Not evaluated: network throttling needs Chromium.');
  const normal = await read(browser, page, false, limitMs);
  if (normal.loadMs === null) throw new InconclusiveError('Not evaluated: the page did not load on the normal connection either.');
  const slow = await read(browser, page, true, limitMs);
  const problems = slowProblems(normal, slow, limitMs);
  const times = `Loaded in ${normal.loadMs} ms normally and ${slow.loadMs === null ? `not within ${limitMs} ms` : `${slow.loadMs} ms`} on Slow 3G.`;
  if (problems.length > 0) throw new OracleError(`On a slow mobile connection (Slow 3G: 2 s latency, 400 kbit/s) ${problems.join('; and ')}. ${times}`);
  return times;
}
