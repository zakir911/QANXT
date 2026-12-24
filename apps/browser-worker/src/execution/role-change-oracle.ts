import type { Page, Response } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { signedOut } from './account-close-oracle.js';

/**
 * FUN-061: a right taken away while the account is signed in stops working at once.
 *
 * `role-change tester two on /admin/users/u-2 press "Remove ordering" then /orders/new refused`.
 * The account's own session must open the screen before anything changes, or a refusal afterwards
 * proves nothing. The primary account (the administrator) presses the control; the account's
 * session, unchanged and never signed in again, must then be refused the screen.
 */
export interface RoleChangeDescriptor { account: string; admin: string; press: string; refused: string }

export async function assertRoleChangeApplies(
  page: Page, value: string | undefined, timeoutMs: number, allowDestructive: boolean,
  pageAs?: (account: string) => Promise<Page | string>
): Promise<void> {
  let config: RoleChangeDescriptor;
  try { config = JSON.parse(value ?? '') as RoleChangeDescriptor; } catch { throw new InconclusiveError('The step does not say whose role to change, where, or which screen it takes away.'); }
  if (!allowDestructive) {
    throw new InconclusiveError('Not evaluated: this test changes an account\'s role, and the run does not allow changes that cannot be undone. Allow destructive actions for a test environment to run it.');
  }
  if (!pageAs) throw new InconclusiveError(`Not evaluated: this test needs ${config.account} signed in, and it carries no other account to sign in as.`);
  const screen = new URL(config.refused).pathname;

  const theirs = await pageAs(config.account);
  if (typeof theirs === 'string') throw new InconclusiveError(`Not evaluated: could not act as ${config.account} — ${theirs}.`);
  const before = await signedOut(theirs, config.refused, timeoutMs);
  if (before !== null) throw new InconclusiveError(`Not evaluated: ${config.account} cannot open ${screen} before the role is changed (${before}), so a refusal afterwards would prove nothing.`);

  await page.goto(config.admin, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  await settlePage(page);
  page.on('dialog', dialog => { dialog.accept().catch(() => undefined); });
  const control = page.getByRole('button', { name: config.press }).or(page.getByRole('link', { name: config.press })).first();
  if (await control.count() === 0) throw new InconclusiveError(`Not evaluated: nothing on ${new URL(config.admin).pathname} is called "${config.press}".`);
  const statuses: number[] = [];
  const listener = (r: Response) => { if (r.request().method() !== 'GET') statuses.push(r.status()); };
  page.on('response', listener);
  try {
    await control.click({ timeout: timeoutMs });
    await settlePage(page);
    const confirm = page.getByRole('button', { name: /^(yes|confirm|ok|save)\b/i }).first();
    if (await confirm.isVisible().catch(() => false)) { await confirm.click({ timeout: timeoutMs }).catch(() => undefined); await settlePage(page); }
  } finally { page.off('response', listener); }
  const crash = statuses.find(s => s >= 500);
  if (crash !== undefined) throw new OracleError(`Pressing "${config.press}" answered HTTP ${crash}.`);
  const refused = statuses.find(s => s >= 400);
  if (refused !== undefined) throw new InconclusiveError(`Not evaluated: pressing "${config.press}" was refused (${refused}), so the role did not change.`);

  const after = await signedOut(theirs, config.refused, timeoutMs);
  if (after === null) {
    throw new OracleError(`After "${config.press}", ${config.account}'s open session still opens ${screen}. A right taken away must stop working in the sessions already signed in, not only at the next sign-in.`);
  }
}
