import type { Page, Response } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';

/**
 * FUN-059: an account closed by its owner stops working.
 *
 * `close-account tester two on /settings/close press "Close my account"`. The account must sign
 * in before anything is closed: a sign-in that fails afterwards proves nothing if it failed before.
 * The account then closes itself from its own session. Two things must hold: a new sign-in is
 * refused, and the session it closed from no longer opens the application's screens. What
 * happens to the account's data is the owner's policy and is left to a person.
 */
export interface AccountCloseDescriptor { account: string; screen: string; press: string }

type SignIn = (account: string) => Promise<{ succeeded: boolean; message: string } | string>;

/**
 * Whether a session can no longer open a screen: it answers 401, 403, 404 or 410, asks for a
 * password where the screen was, or sends the browser somewhere else. Null when it still opens.
 */
export async function signedOut(page: Page, address: string, timeoutMs: number): Promise<string | null> {
  const response = await page.goto(address, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => null);
  await settlePage(page);
  const status = response?.status() ?? 0;
  if (status === 401 || status === 403 || status === 404 || status === 410) return `it answers ${status}`;
  if (await page.locator('input[type=password]').first().isVisible().catch(() => false)) return 'it asks for a password';
  if (new URL(page.url()).pathname !== new URL(address).pathname) return `it is sent to ${new URL(page.url()).pathname}`;
  return null;
}

export async function assertAccountCloses(
  page: Page, value: string | undefined, timeoutMs: number, allowDestructive: boolean,
  pageAs?: (account: string) => Promise<Page | string>, signInFresh?: SignIn
): Promise<void> {
  let config: AccountCloseDescriptor;
  try { config = JSON.parse(value ?? '') as AccountCloseDescriptor; } catch { throw new InconclusiveError('The step does not say which account to close or where.'); }
  if (!allowDestructive) {
    throw new InconclusiveError('Not evaluated: this test closes an account, and the run does not allow changes that cannot be undone. Allow destructive actions for a test environment to run it.');
  }
  if (!pageAs || !signInFresh) throw new InconclusiveError(`Not evaluated: this test acts as ${config.account}, and it carries no other account to sign in as.`);

  const before = await signInFresh(config.account);
  if (typeof before === 'string') throw new InconclusiveError(`Not evaluated: ${before}.`);
  if (!before.succeeded) throw new InconclusiveError(`Not evaluated: signing in as ${config.account} did not work before anything was closed (${before.message}), so a refused sign-in afterwards would prove nothing.`);

  const own = await pageAs(config.account);
  if (typeof own === 'string') throw new InconclusiveError(`Not evaluated: could not act as ${config.account} — ${own}.`);
  await own.goto(config.screen, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  await settlePage(own);
  own.on('dialog', dialog => { dialog.accept().catch(() => undefined); });
  const control = own.getByRole('button', { name: config.press }).or(own.getByRole('link', { name: config.press })).first();
  if (await control.count() === 0) throw new InconclusiveError(`Not evaluated: nothing on ${new URL(config.screen).pathname} is called "${config.press}".`);
  const statuses: number[] = [];
  const listener = (r: Response) => { if (r.request().method() !== 'GET') statuses.push(r.status()); };
  own.on('response', listener);
  try {
    await control.click({ timeout: timeoutMs });
    await settlePage(own);
    const confirm = own.getByRole('button', { name: /^(yes|confirm|close|ok)\b/i }).first();
    if (await confirm.isVisible().catch(() => false)) { await confirm.click({ timeout: timeoutMs }).catch(() => undefined); await settlePage(own); }
  } finally { own.off('response', listener); }
  const crash = statuses.find(s => s >= 500);
  if (crash !== undefined) throw new OracleError(`Pressing "${config.press}" as ${config.account} answered HTTP ${crash}.`);

  const after = await signInFresh(config.account);
  if (typeof after === 'string') throw new InconclusiveError(`Not evaluated: ${after}.`);
  if (after.succeeded) {
    throw new OracleError(`${config.account} closed their account with "${config.press}", and a new sign-in as ${config.account} still succeeds. A closed account must not sign in.`);
  }
  const why = await signedOut(own, config.screen, timeoutMs);
  if (why === null) {
    throw new OracleError(`${config.account} closed their account, and new sign-ins are refused, but the session it was closed from still opens ${new URL(config.screen).pathname}. A closed account's open sessions must end with it.`);
  }
}
