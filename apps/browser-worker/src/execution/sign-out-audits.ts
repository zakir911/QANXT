import type { Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage, routeOf } from './form-oracles.js';
import { refuseNonHtml } from './focus-oracles.js';

/**
 * SEC-062: after signing out, the browser's Back button must not show the private page again.
 *
 * The page is read while signed in, its sign-out control is pressed, and the session must visibly
 * end. Then Back is pressed and the page given a moment to settle, because an application may
 * redraw from the browser's copy and then send the visitor away. Private lines still on screen
 * after that are the failure, and a reload says which kind: if the reload still shows them, the
 * sign-out never ended the session; if only Back did, the browser kept a copy it was allowed to.
 */

export const SIGN_OUT = /^(sign|log)\s?-?\s?out\b|^(sign|log) me out\b/i;

/** The page's own words: main content, without navigation, controls or forms. */
async function privateLines(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const root = (document.querySelector('main, [role=main]') ?? document.body).cloneNode(true) as HTMLElement;
    root.querySelectorAll('nav, header, footer, button, a, form, script, style, [role=alert], [role=status]').forEach(e => e.remove());
    document.body.append(root); root.style.cssText = 'position:absolute;left:-99999px';
    const text = root.innerText; root.remove();
    return [...new Set(text.split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(l => l.length >= 4))];
  }).catch(() => []);
}

const showing = (now: string[], before: string[]) => before.filter(l => now.includes(l));

export async function assertBackAfterSignOut(page: Page, timeoutMs: number): Promise<string> {
  await refuseNonHtml(page);
  const where = page.url();
  const before = await privateLines(page);
  if (before.length === 0) throw new InconclusiveError(`Not evaluated: ${routeOf(where)} shows no text of its own to look for after signing out.`);
  const control = page.getByRole('button', { name: SIGN_OUT }).or(page.getByRole('link', { name: SIGN_OUT })).or(page.getByRole('menuitem', { name: SIGN_OUT })).first();
  if ((await control.count()) === 0 || !(await control.isVisible().catch(() => false))) {
    throw new InconclusiveError(`Not evaluated: ${routeOf(where)} shows no Sign out or Log out control to press.`);
  }
  await Promise.all([page.waitForLoadState('load', { timeout: timeoutMs }).catch(() => undefined), control.click({ timeout: 5000 })]);
  await settlePage(page);
  const out = await privateLines(page);
  // Judged by what the screen shows, not by the address: a sign-out link to `#` changes the address
  // and nothing else, and an application may sign out without leaving the page.
  if (showing(out, before).length === before.length) {
    throw new InconclusiveError(`Not evaluated: after pressing Sign out, ${routeOf(where)} still shows everything it showed, so the sign-out did not visibly happen.`);
  }
  const signedOutAt = page.url();
  await page.goBack({ waitUntil: 'load', timeout: timeoutMs }).catch(() => undefined);
  await settlePage(page);
  // An application may redraw the kept copy and then send the visitor away.
  await page.waitForTimeout(1500);
  await settlePage(page);
  const back = await privateLines(page);
  const seen = showing(back, before);
  // Most of the page, not a heading the sign-in screen happens to share.
  if (seen.length === 0 || seen.length < Math.min(2, before.length)) {
    return `After signing out at ${routeOf(signedOutAt)}, Back showed ${routeOf(page.url())} without the private page's content.`;
  }
  const quoted = seen.slice(0, 2).map(l => `"${l.slice(0, 60)}"`).join(' and ');
  await page.reload({ waitUntil: 'load', timeout: timeoutMs }).catch(() => undefined);
  await settlePage(page);
  const reloaded = showing(await privateLines(page), before);
  if (reloaded.length >= Math.min(2, before.length)) {
    throw new OracleError(`After signing out, Back and then a reload still show ${routeOf(where)} with ${quoted}: the sign-out did not end the session.`);
  }
  throw new OracleError(`After signing out, Back shows ${routeOf(where)} again with ${quoted}, from the browser's own copy. Anyone at this computer can read it; the page needs Cache-Control: no-store.`);
}
