import type { Browser, BrowserContext, Page } from 'playwright';
import { watchSettling } from '../browser/settle.js';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * MOB-013: does the page cope when location, camera, microphone or notifications are refused?
 *
 * The page is opened twice in fresh windows with the session of the test's own window: once with
 * those permissions granted (and a position to report), once with nothing granted, which a
 * browser with no one to answer its prompt treats as refused. In each, a control whose name
 * mentions location, camera, scanning or notifications is pressed, since most pages ask only when
 * a person asks for the feature.
 *
 * What is judged is what refusal adds: a script error, or a page left nearly empty, that the
 * granted reading does not have. An error both readings share is not about the permission. A page
 * that asks for none of these reaches no verdict.
 */

export const ASKING_CONTROL = /\b(?:use my location|my location|locate|near me|current location|location|camera|scan|take a photo|photo|notifications?|notify|enable alerts)\b/i;

const WATCH = `(() => {
  const asked = (window.__qanxtAsked = []);
  const wrap = (obj, name, label) => { if (!obj || typeof obj[name] !== 'function') return; const f = obj[name].bind(obj);
    obj[name] = (...a) => { asked.push(label); return f(...a); }; };
  if (navigator.geolocation) { wrap(navigator.geolocation, 'getCurrentPosition', 'location'); wrap(navigator.geolocation, 'watchPosition', 'location'); }
  if (navigator.mediaDevices) wrap(navigator.mediaDevices, 'getUserMedia', 'camera or microphone');
  if (window.Notification) wrap(window.Notification, 'requestPermission', 'notifications');
})();`;

export interface PermissionReading { asked: string[]; errors: string[]; textLength: number }

/** What refusing added over granting. Null when nothing was asked. */
export function refusalProblems(granted: PermissionReading, refused: PermissionReading): string[] | null {
  const asked = [...new Set([...granted.asked, ...refused.asked])];
  if (asked.length === 0) return null;
  const problems: string[] = [];
  const known = new Set(granted.errors);
  const added = refused.errors.filter(e => !known.has(e));
  if (added.length > 0) problems.push(`refusing it raises a script error the granted page does not: ${added.slice(0, 2).map(e => `"${e}"`).join(', ')}`);
  if (granted.textLength >= 80 && refused.textLength < granted.textLength * 0.25)
    problems.push(`refusing it leaves the page nearly empty (${refused.textLength} characters of text against ${granted.textLength} when granted)`);
  return problems;
}

async function readWith(browser: Browser, page: Page, grant: boolean, timeoutMs: number): Promise<PermissionReading> {
  const context: BrowserContext = await browser.newContext({
    storageState: await page.context().storageState(),
    viewport: page.viewportSize() ?? undefined,
    ...(grant ? { permissions: ['geolocation', 'camera', 'microphone', 'notifications'], geolocation: { latitude: 51.5072, longitude: -0.1276 } } : {})
  });
  try {
    await context.addInitScript(WATCH);
    const tab = await context.newPage();
    const errors: string[] = [];
    tab.on('pageerror', e => { if (errors.length < 10) errors.push(String(e.message ?? e).slice(0, 160)); });
    await tab.goto(page.url(), { waitUntil: 'load', timeout: timeoutMs });
    await tab.waitForTimeout(500);
    for (const role of ['button', 'link'] as const) {
      const control = tab.getByRole(role, { name: ASKING_CONTROL }).first();
      if (await control.isVisible().catch(() => false)) {
        const settled1 = await watchSettling(tab);
        await control.click({ timeout: 5000 }).catch(() => undefined);
        await settled1.wait({ atLeastMs: 1200 });
        break;
      }
    }
    const asked = await tab.evaluate(() => (window as unknown as { __qanxtAsked?: string[] }).__qanxtAsked ?? []).catch(() => []);
    const textLength = (await tab.evaluate(() => document.body?.innerText ?? '').catch(() => '')).trim().length;
    return { asked, errors, textLength };
  } finally { await context.close(); }
}

export async function assertPermissionsHandled(page: Page, timeoutMs: number): Promise<string> {
  const browser = page.context().browser();
  if (!browser) throw new InconclusiveError('Not evaluated: no browser to open other windows in.');
  const granted = await readWith(browser, page, true, timeoutMs);
  const refused = await readWith(browser, page, false, timeoutMs);
  const problems = refusalProblems(granted, refused);
  if (problems === null) throw new InconclusiveError('Not evaluated: the page asked for no location, camera, microphone or notification permission, on loading or from a control that names one.');
  const asked = [...new Set([...granted.asked, ...refused.asked])].join(', ');
  if (problems.length > 0) throw new OracleError(`The page asks for ${asked}, and ${problems.join('; and ')}. Both readings used the same session and page; only the permission differed.`);
  return `The page asks for ${asked} and works with the permission granted and refused.`;
}
