import type { Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage, type Observations } from './form-oracles.js';
import { documentStatus } from './resources-oracle.js';

/**
 * What an application's owner stated about who sees what, checked as that account.
 *
 * `landing teller /teller/home`, `access teller /admin refused`, `access supervisor /admin
 * "Freeze account" offered`: things only the owner knows, and the reason they are written down.
 * Each is read off the page the test arrived at, as the account the test signed in as.
 *
 * A refusal is any of the ways applications refuse: the page answering 401, 403 or 404, a move
 * to a sign-in page, or the page saying so in words. A server error is none of them and decides
 * nothing, because a crash is not a permission.
 */
export type AccessExpectation = 'lands' | 'allowed' | 'refused' | 'offered' | 'withheld';

export interface AccessDescriptor {
  expect: AccessExpectation;
  path: string;
  control?: string;
  /** API-015: an endpoint rather than a screen, called with this method in the account's own session. */
  method?: 'GET' | 'HEAD';
}

/**
 * API-015: whether an endpoint is open to the signed-in account, asked with the account's own
 * session (the page's request context carries its cookies) and without following a redirect,
 * so a move to the sign-in page is seen as the refusal it is. 401, 403 and 404 refuse; 2xx
 * allows; a redirect to a sign-in address refuses. A server error decides nothing, and nor does
 * any other answer, which is said rather than read either way.
 */
export async function assertEndpointAccess(page: Page, config: AccessDescriptor, baseUrl: string, timeoutMs: number): Promise<void> {
  const url = new URL(config.path, baseUrl).toString();
  const call = `${config.method} ${config.path}`;
  const response = await page.request.fetch(url, {
    method: config.method, maxRedirects: 0, failOnStatusCode: false, timeout: timeoutMs,
    headers: { accept: 'application/json, text/plain, */*' }
  });
  const status = response.status();
  const location = response.headers()['location'] ?? '';
  let movedTo = '';
  try { movedTo = location ? new URL(location, url).pathname : ''; } catch { movedTo = location; }
  // 410 is how a retired API version says it is gone (API-023): stated as `refused`.
  const refused = status === 401 || status === 403 || status === 404 || status === 410 || (status >= 300 && status < 400 && SIGN_IN_PATH.test(movedTo));
  const allowed = status >= 200 && status < 300;
  if (status >= 500) throw new InconclusiveError(`${call} answered HTTP ${status}. A server error is neither a refusal nor a permission.`);
  if (!refused && !allowed)
    throw new InconclusiveError(`${call} answered HTTP ${status}${location ? ` (to ${movedTo})` : ''}, which is neither a refusal nor a success, so it says nothing about this account's access.`);
  if (config.expect === 'refused' && allowed)
    throw new OracleError(`Expected ${call} to be refused to this account, but it answered HTTP ${status} with the account's own session.`);
  if (config.expect === 'allowed' && refused)
    throw new OracleError(`Expected ${call} to be open to this account, but it answered HTTP ${status}${movedTo ? ` and moved to ${movedTo}` : ''}.`);
}

/** Words applications use to refuse. Whole phrases only: a settings page titled "Permissions"
 * is not a refusal. */
export const REFUSAL_WORDS = /\b(access denied|access is denied|not authori[sz]ed|unauthori[sz]ed|forbidden|you do not have (?:the )?permission|you don't have (?:the )?permission|you are not allowed|not allowed to (?:view|access|see|open|do))\b/i;
const SIGN_IN_PATH = /(^|\/)(log-?in|sign-?in|auth(?:enticate)?)(\/|$)/i;

/** Whether a page path is the stated one; `{id}` stands for one segment. */
export function pathMatches(stated: string, actual: string): boolean {
  const trim = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p) || '/';
  const escaped = trim(stated).split(/(\{[^}]+\})/).map(part => /^\{[^}]+\}$/.test(part) ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('');
  return new RegExp(`^${escaped}$`, 'i').test(trim(actual));
}

export interface PageReading {
  status?: number;
  path: string;
  passwordShown: boolean;
  refusalText?: string;
}

/** Why a reading counts as a refusal, or nothing when it does not. */
export function refusalReasons(stated: string, reading: PageReading): string[] {
  const reasons: string[] = [];
  if (reading.status === 401 || reading.status === 403 || reading.status === 404) reasons.push(`the page answered HTTP ${reading.status}`);
  const moved = !pathMatches(stated, reading.path);
  if (moved && (reading.passwordShown || SIGN_IN_PATH.test(reading.path))) reasons.push(`it sent the account to a sign-in page (${reading.path})`);
  if (reading.refusalText) reasons.push(`the page says "${reading.refusalText}"`);
  return reasons;
}

async function read(page: Page, obs: Observations): Promise<PageReading> {
  await settlePage(page);
  await obs.settle();
  const answered = documentStatus(obs);
  let path = '/';
  try { path = new URL(page.url()).pathname; } catch { /* about:blank */ }
  const passwordShown = await page.locator('input[type=password]').evaluateAll(
    nodes => nodes.some(n => { const r = (n as HTMLElement).getBoundingClientRect(); return r.width > 0 && r.height > 0; })).catch(() => false);
  const text = await page.evaluate(() => (document.body?.innerText ?? '').slice(0, 20_000)).catch(() => '');
  const refusal = REFUSAL_WORDS.exec(text)?.[0];
  return { status: answered?.status, path, passwordShown, refusalText: refusal };
}

/** Controls whose name is `name`, split into those offered (shown and usable) and the rest. */
async function controlsNamed(page: Page, name: string): Promise<{ offered: number; withheld: number }> {
  return page.evaluate((wanted: string) => {
    const fold = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
    const target = fold(wanted);
    let offered = 0;
    let withheld = 0;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(
      'button, a[href], [role=button], [role=link], [role=menuitem], [role=tab], input[type=submit], input[type=button]'))) {
      const label = fold(el.getAttribute('aria-label') ?? (el as HTMLInputElement).value ?? '');
      const text = fold(el.innerText ?? '');
      if (label !== target && text !== target) continue;
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const shown = box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      const usable = !(el as HTMLButtonElement).disabled && el.getAttribute('aria-disabled') !== 'true';
      if (shown && usable) offered++; else withheld++;
    }
    return { offered, withheld };
  }, name);
}

export async function assertAccess(page: Page, obs: Observations, value: string | undefined, timeoutMs: number, baseUrl?: string): Promise<void> {
  let config: AccessDescriptor;
  try { config = JSON.parse(value ?? '') as AccessDescriptor; } catch { throw new InconclusiveError('The step does not say what access to expect.'); }
  if (config.method) {
    if (config.expect !== 'allowed' && config.expect !== 'refused') throw new InconclusiveError(`An endpoint is allowed or refused, not "${config.expect}".`);
    return assertEndpointAccess(page, config, baseUrl ?? page.url(), timeoutMs);
  }
  const reading = await read(page, obs);
  if (reading.status !== undefined && reading.status >= 500)
    throw new InconclusiveError(`${config.path} answered HTTP ${reading.status}. A server error is not a refusal and not a permission, so it decides nothing about access.`);
  const refused = refusalReasons(config.path, reading);

  switch (config.expect) {
    case 'lands': {
      if (reading.passwordShown && !pathMatches(config.path, reading.path))
        throw new InconclusiveError(`After signing in the page still shows a password field at ${reading.path}, so where this account lands could not be read.`);
      if (!pathMatches(config.path, reading.path))
        throw new OracleError(`Expected this account to land on ${config.path} after signing in, but it landed on ${reading.path}.`);
      return;
    }
    case 'refused': {
      if (refused.length === 0)
        throw new OracleError(`Expected ${config.path} to be refused to this account, but it was shown: it answered `
          + `${reading.status !== undefined ? `HTTP ${reading.status}` : 'without a page load'} at ${reading.path}, with no sign-in page and no refusal on it.`);
      return;
    }
    case 'allowed': {
      if (refused.length > 0) throw new OracleError(`Expected ${config.path} to be open to this account, but ${refused.join(', and ')}.`);
      if (!pathMatches(config.path, reading.path))
        throw new OracleError(`Expected ${config.path} to be open to this account, but it was moved to ${reading.path}.`);
      return;
    }
    case 'offered':
    case 'withheld': {
      const control = config.control ?? '';
      if (refused.length > 0)
        throw new InconclusiveError(`${config.path} itself was refused to this account (${refused.join(', and ')}), so whether it offers "${control}" cannot be read from it.`);
      // A control drawn after the page settles is still offered, so the reading is repeated for a
      // while: as soon as it appears for "offered", and for the whole wait for "withheld".
      const until = Date.now() + Math.min(timeoutMs, config.expect === 'offered' ? 10_000 : 3_000);
      let seen = await controlsNamed(page, control);
      while (Date.now() < until && seen.offered === 0) {
        await page.waitForTimeout(250);
        seen = await controlsNamed(page, control);
      }
      if (config.expect === 'offered' && seen.offered === 0)
        throw new OracleError(seen.withheld > 0
          ? `Expected "${control}" to be offered to this account on ${config.path}, but it is there and cannot be used (hidden or disabled).`
          : `Expected "${control}" to be offered to this account on ${config.path}, but no control of that name is on the page.`);
      if (config.expect === 'withheld' && seen.offered > 0)
        throw new OracleError(`Expected "${control}" to be withheld from this account on ${config.path}, but it is shown and can be used.`);
      return;
    }
    default:
      throw new InconclusiveError(`"${String(config.expect)}" is not an access expectation this check knows.`);
  }
}

export interface SearchDescriptor {
  /** Matched only as the whole term, as typed: no case or partial variants are tried. */
  exact?: boolean; term: string; finds: string }

const fold = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

async function runSearch(page: Page, obs: Observations, term: string, timeoutMs: number): Promise<boolean> {
  const box = page.locator('input[type=search]:visible, [role=searchbox]:visible').first();
  const named = page.getByRole('textbox', { name: /search|filter|find|query|keyword/i }).first();
  const placeheld = page.locator('input[placeholder*="search" i]:visible, input[placeholder*="filter" i]:visible, input[placeholder*="find" i]:visible').first();
  // The common shape with no search vocabulary on the box at all: a lone text box in a form
  // whose button says Search, as in "Description contains [   ] (Search)".
  const inSearchForm = page.locator('form', { has: page.getByRole('button', { name: /^(search|find|filter|go)$/i }) })
    .locator('input:not([type]):visible, input[type=text]:visible').first();
  const input = await box.count() > 0 ? box : await named.count() > 0 ? named : await placeheld.count() > 0 ? placeheld
    : await inSearchForm.count() > 0 ? inSearchForm : null;
  if (!input) return false;
  const before = `${page.url()}\n${await page.evaluate(() => document.body?.innerText ?? '').catch(() => '')}`;
  await input.fill(term, { timeout: timeoutMs });
  await input.press('Enter', { timeout: timeoutMs }).catch(() => undefined);
  await settlePage(page);
  await obs.settle();
  const after = `${page.url()}\n${await page.evaluate(() => document.body?.innerText ?? '').catch(() => '')}`;
  if (after === before) {
    const button = page.getByRole('button', { name: /^(search|find|go|filter|apply)$/i }).first();
    if (await button.count() > 0) {
      await button.click({ timeout: timeoutMs }).catch(() => undefined);
      await settlePage(page);
      await obs.settle();
    }
  }
  return true;
}

/**
 * A search on data the owner knows: searching `term` shows `finds`, and searching for something
 * that cannot exist does not. The second half is the control. A page that lists every record
 * whatever is typed would otherwise pass, and a search that ignores its input is the defect most
 * worth finding.
 */
export async function assertSearchFinds(page: Page, obs: Observations, value: string | undefined, timeoutMs: number): Promise<void> {
  let config: SearchDescriptor;
  try { config = JSON.parse(value ?? '') as SearchDescriptor; } catch { throw new InconclusiveError('The step does not say what to search for.'); }
  const text = async () => fold(await page.evaluate(() => document.body?.innerText ?? '').catch(() => ''));
  if (!await runSearch(page, obs, config.term, timeoutMs))
    throw new InconclusiveError('No search box was found on this screen (a search input, a searchbox, or a text box named search, filter or find).');
  if (!(await text()).includes(fold(config.finds)))
    throw new OracleError(`Searching for "${config.term}" did not show "${config.finds}".`);
  const nonsense = `qanxt-no-match-${Math.random().toString(36).slice(2, 10)}`;
  await runSearch(page, obs, nonsense, timeoutMs);
  if ((await text()).includes(fold(config.finds)))
    throw new InconclusiveError(`"${config.finds}" is shown after searching for "${nonsense}" as well, so finding it says nothing about the search: either the search did not run, or it ignores what is typed.`);

  // FUN-039: the same search as people type it. Each variant runs after a search that shows
  // nothing, so a result left on the screen by the one before cannot pass it.
  const missed: string[] = [];
  for (const variant of searchVariants(config.term, config.exact === true)) {
    await runSearch(page, obs, nonsense, timeoutMs);
    await runSearch(page, obs, variant.term, timeoutMs);
    if (!(await text()).includes(fold(config.finds))) missed.push(`"${variant.term}" (${variant.what})`);
  }
  if (missed.length > 0) {
    throw new OracleError(`Searching for "${config.term}" shows "${config.finds}", and searching for ${missed.join(', ')} does not. `
      + 'People type a search in any case, with stray spaces, and often only the start of a word.'
      + (config.exact ? '' : ' If this search is meant to match only the whole term exactly as typed, add "exact" to the search line.'));
  }
}

/** The forms of a term people actually type. `exact` keeps only the one every search should
 *  survive: stray spaces. */
export function searchVariants(term: string, exact: boolean): Array<{ term: string; what: string }> {
  const variants: Array<{ term: string; what: string }> = [{ term: `  ${term}  `, what: 'with spaces around it' }];
  if (exact) return variants;
  const swapped = [...term].map(c => c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()).join('');
  if (swapped !== term) variants.push({ term: swapped, what: 'in a different case' });
  const part = term.trim().slice(0, Math.max(3, Math.ceil(term.trim().length * 0.6)));
  if (part.length < term.trim().length) variants.push({ term: part, what: 'its first part' });
  return variants;
}
