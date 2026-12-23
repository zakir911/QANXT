import type { Browser, BrowserContext, Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { TRACKER_COOKIES, TRACKER_HOSTS, trackerRequests } from './page-sweeps.js';

/**
 * CMP-002: a consent banner's choices are honoured, each read in a browser of its own.
 *
 *   Reject    then a reload: no tracker request and no tracker cookie.
 *   Accept    what loads is recorded, so withdrawal has something to stop.
 *   Withdraw  the page's own cookie settings reopened and declined, then a reload: no tracker
 *             request. A cookie the tracker set is listed beside it.
 *
 * Fresh contexts, so one answer never leaks into the next and the signed-in session is not
 * touched. Tracker addresses are answered by a stub inside the browser: the check never contacts
 * an analytics or advertising service, and their requests are still seen.
 *
 * Abstains, saying why, where nothing asks for consent (the tracking-before-consent check covers
 * that), where no reject choice is offered, and for withdrawal where accepting loaded nothing
 * (there is nothing to stop) or the page offers no way back to its settings.
 */
const CONSENT_TEXT = /\bcookie|\bconsent\b|\bprivacy (?:choices|preferences|settings)\b/i;
const REJECT = /^(?:reject(?: all)?(?: cookies)?|decline(?: all)?|deny(?: all)?|refuse(?: all)?|necessary (?:cookies )?only|only (?:necessary|essential)(?: cookies)?|use (?:necessary|essential) cookies only|no,? thanks|disagree)$/i;
const ACCEPT = /^(?:accept(?: all)?(?: cookies)?|allow(?: all)?(?: cookies)?|agree(?: (?:and|&) (?:close|continue))?|i agree|ok(?:ay)?,? (?:i agree|got it)|got it|yes,? i(?:'m| am) happy)$/i;
const REOPEN = /\b(?:cookie (?:settings|preferences|choices)|manage (?:cookies|consent|preferences)|privacy (?:settings|choices|preferences)|change (?:cookie|consent) (?:settings|preferences)|withdraw consent|your privacy choices)\b/i;
const WITHDRAW = /^(?:reject(?: all)?(?: cookies)?|decline(?: all)?|deny(?: all)?|withdraw(?: consent)?|revoke(?: consent)?|necessary (?:cookies )?only|only (?:necessary|essential)(?: cookies)?|turn off|disable all|opt out)$/i;

interface Reading { requests: string[]; cookies: string[] }

/** A window with no cookies whose tracker addresses are answered inside the browser. Exported for its test. */
export async function freshContext(browser: Browser): Promise<{ context: BrowserContext; requests: string[] }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ignoreHTTPSErrors: false });
  const requests: string[] = [];
  context.on('request', r => { requests.push(r.url()); });
  const pattern = new RegExp(`^https?://(?:[^/]*\\.)?(?:${TRACKER_HOSTS.map(h => h.split('/')[0]!.replace(/\./g, '\\.')).join('|')})(?:[:/]|$)`, 'i');
  await context.route(pattern, route => route.fulfill({ status: 204, body: '' }));
  return { context, requests };
}

async function controlNamed(page: Page, name: RegExp): Promise<{ click: () => Promise<void>; label: string } | null> {
  const found = await page.evaluate(source => {
    const re = new RegExp(source, 'i');
    const all = Array.from(document.querySelectorAll('button, a, [role=button], input[type=button], input[type=submit]')) as HTMLElement[];
    const index = all.findIndex(el => {
      const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || s.visibility === 'hidden') return false;
      const label = ((el as HTMLInputElement).value || el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
      return re.test(label);
    });
    if (index < 0) return null;
    const el = all[index]!;
    return { index, label: ((el as HTMLInputElement).value || el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim() };
  }, name.source);
  if (!found) return null;
  return {
    label: found.label,
    click: () => page.locator('button, a, [role=button], input[type=button], input[type=submit]').nth(found.index).click({ timeout: 5_000 })
  };
}

async function settle(page: Page): Promise<void> {
  await settlePage(page);
  await page.waitForTimeout(700);
}

async function read(context: BrowserContext, requests: string[], since: number): Promise<Reading> {
  const cookies = (await context.cookies()).map(c => c.name).filter(n => TRACKER_COOKIES.test(n));
  return { requests: trackerRequests(requests.slice(since)), cookies: [...new Set(cookies)] };
}

const describe = (r: Reading) => [r.requests.length ? `requests to ${r.requests.join(', ')}` : '', r.cookies.length ? `cookies ${r.cookies.join(', ')}` : '']
  .filter(Boolean).join(' and ') || 'nothing';

export async function assertConsentHonoured(page: Page): Promise<void> {
  const url = page.url();
  const browser = page.context().browser();
  if (!browser) throw new InconclusiveError('No browser to open a fresh window in, so consent could not be asked from a clean start.');

  // ---- Reject --------------------------------------------------------------------------
  const rejected = await freshContext(browser);
  try {
    const p = await rejected.context.newPage();
    await p.goto(url, { waitUntil: 'domcontentloaded' });
    await settle(p);
    const asks = CONSENT_TEXT.test(await p.evaluate(() => document.body?.innerText ?? '').catch(() => ''));
    const reject = asks ? await controlNamed(p, REJECT) : null;
    const accept = asks ? await controlNamed(p, ACCEPT) : null;
    if (!asks || (!reject && !accept)) throw new InconclusiveError('Nothing on the page asks for consent from a clean start, so there are no choices to test (tracking without asking is a separate check).');
    if (!reject) throw new InconclusiveError(`The consent banner offers "${accept!.label}" and no way to reject, so whether a refusal is honoured cannot be asked. Rejecting should be as easy as accepting.`);
    await reject.click();
    await settle(p);
    const mark = rejected.requests.length;
    await p.reload({ waitUntil: 'domcontentloaded' });
    await settle(p);
    const after = await read(rejected.context, rejected.requests, 0);
    const afterReload = trackerRequests(rejected.requests.slice(mark));
    if (after.requests.length > 0 || after.cookies.length > 0)
      throw new OracleError(`After pressing "${reject.label}", the page still tracks: ${describe(after)}${afterReload.length ? ` (and again after a reload: ${afterReload.join(', ')})` : ''}. `
        + 'A refusal has to stop analytics and advertising: GDPR and the ePrivacy rules need consent before they run.');
  } finally { await rejected.context.close(); }

  // ---- Accept, then withdraw -----------------------------------------------------------
  const accepted = await freshContext(browser);
  try {
    const p = await accepted.context.newPage();
    await p.goto(url, { waitUntil: 'domcontentloaded' });
    await settle(p);
    const accept = await controlNamed(p, ACCEPT);
    if (!accept) throw new InconclusiveError('A refusal was honoured. The banner offers no accept choice in a fresh window, so withdrawing consent could not be tried.');
    await accept.click();
    await settle(p);
    const given = await read(accepted.context, accepted.requests, 0);
    if (given.requests.length === 0 && given.cookies.length === 0)
      throw new InconclusiveError('A refusal was honoured. Accepting loaded no known tracker either, so there is nothing for a withdrawal to stop and it was not tried.');
    const reopen = await controlNamed(p, REOPEN);
    if (!reopen) throw new OracleError(`After accepting, the page loads ${describe(given)} and offers no way back to its cookie settings (no "cookie settings", "manage cookies" or "privacy choices" control). `
      + 'Withdrawing consent has to be as easy as giving it (GDPR article 7(3)).');
    await reopen.click();
    await settle(p);
    const withdraw = await controlNamed(p, WITHDRAW);
    if (!withdraw) throw new InconclusiveError(`"${reopen.label}" opened, and it offers no reject or withdraw choice this check recognises, so withdrawal could not be completed.`);
    await withdraw.click();
    await settle(p);
    const mark = accepted.requests.length;
    await p.reload({ waitUntil: 'domcontentloaded' });
    await settle(p);
    const after = trackerRequests(accepted.requests.slice(mark));
    const left = (await read(accepted.context, accepted.requests, mark)).cookies;
    if (after.length > 0)
      throw new OracleError(`After "${reopen.label}" and "${withdraw.label}", the page still loads ${after.join(', ')} on the next visit`
        + `${left.length ? `, and the cookies ${left.join(', ')} are still set` : ''}. Consent was withdrawn, so tracking has to stop (GDPR article 7(3)).`);
  } finally { await accepted.context.close(); }
}
