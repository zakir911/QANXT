import type { Page, Response } from 'playwright';
import { inbox as mailboxes, type Inbox } from '@qa-nxt/security-engine';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';

/**
 * FUN-071: an action sends the email the owner says it sends, once, to the right person.
 *
 * `notify /orders/o-1 press "Approve" sends to "buyer@shop.test" containing "o-1", "approved"`.
 * The test mailbox (Mailpit or MailHog, QANXT_INBOX_URL) is read before the press so only new
 * messages count: the clocks of the mailbox and the worker never have to agree. After the press,
 * one new message must reach the address within the window and carry every stated word in its
 * subject or body. A second message for the same action is a duplicate notification.
 */
export interface NotifyDescriptor { press: string; to: string; contains: string[]; withinSeconds?: number; settleMs?: number; nothing?: boolean }

/** The test mailbox named by QANXT_INBOX_URL, as the security checks read it; null when unset. */
export function configuredInbox(address = process.env.QANXT_INBOX_URL): Inbox | null {
  return address && /^https?:\/\//i.test(address) ? mailboxes.mailCatcher(address) : null;
}

const plain = (s: string) => s.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').toLowerCase();

export async function assertNotification(page: Page, value: string | undefined, timeoutMs: number, allowDestructive: boolean, inbox: Inbox | null | undefined): Promise<void> {
  let config: NotifyDescriptor;
  try { config = JSON.parse(value ?? '') as NotifyDescriptor; } catch { throw new InconclusiveError('The step does not say what to press or what email to expect.'); }
  if (!allowDestructive) {
    throw new InconclusiveError('Not evaluated: this test presses a control that sends a real message, and the run does not allow changes that cannot be undone. Allow destructive actions for a test environment to run it.');
  }
  if (!inbox) throw new InconclusiveError('Not evaluated: no test mailbox is configured, so what the application sends cannot be read. Point the application\'s email at Mailpit or MailHog and set QANXT_INBOX_URL on the worker.');
  let before: Set<string>;
  try { before = new Set((await inbox.messages({ to: config.to })).map(m => m.id)); } catch (error) {
    throw new InconclusiveError(`Not evaluated: the test mailbox could not be read (${(error as Error).message}).`);
  }

  page.on('dialog', dialog => { dialog.accept().catch(() => undefined); });
  const control = page.getByRole('button', { name: config.press }).or(page.getByRole('link', { name: config.press })).first();
  if (await control.count() === 0) throw new InconclusiveError(`Not evaluated: nothing on the screen is called "${config.press}".`);
  const statuses: number[] = [];
  const listener = (r: Response) => { if (r.request().method() !== 'GET') statuses.push(r.status()); };
  page.on('response', listener);
  try {
    await control.click({ timeout: timeoutMs });
    await settlePage(page);
    const confirm = page.getByRole('button', { name: /^(yes|confirm|ok|send)\b/i }).first();
    if (await confirm.isVisible().catch(() => false)) { await confirm.click({ timeout: timeoutMs }).catch(() => undefined); await settlePage(page); }
  } finally { page.off('response', listener); }
  const crash = statuses.find(s => s >= 500);
  if (crash !== undefined) throw new OracleError(`Pressing "${config.press}" answered HTTP ${crash}.`);
  const refused = statuses.find(s => s >= 400);
  if (refused !== undefined) throw new InconclusiveError(`Not evaluated: pressing "${config.press}" was refused (${refused}), so nothing was owed a message.`);

  const fresh = async () => (await inbox.messages({ to: config.to })).filter(m => !before.has(m.id));
  const within = (config.withinSeconds ?? 15) * 1000;
  const end = Date.now() + within;
  let arrived = await fresh();
  // FUN-072: an action stated to send nothing (a notification opted out of) is watched for the
  // whole window, because "nothing yet" is not "nothing".
  if (config.nothing) {
    while (arrived.length === 0 && Date.now() < end) { await new Promise(r => setTimeout(r, 300)); arrived = await fresh(); }
    if (arrived.length > 0)
      throw new OracleError(`Pressing "${config.press}" sent ${arrived.length} email${arrived.length === 1 ? '' : 's'} to ${config.to} (${arrived.map(m => `"${m.subject}"`).join(', ')}), which was stated to receive nothing for it.`);
    return;
  }
  while (arrived.length === 0 && Date.now() < end) { await new Promise(r => setTimeout(r, 300)); arrived = await fresh(); }
  if (arrived.length === 0) throw new OracleError(`No email reached ${config.to} within ${within / 1000} s of pressing "${config.press}".`);
  // A duplicate is often sent a moment after the first, so wait briefly before counting.
  await new Promise(r => setTimeout(r, config.settleMs ?? 1500));
  arrived = await fresh();
  if (arrived.length > 1) {
    throw new OracleError(`Pressing "${config.press}" once sent ${arrived.length} emails to ${config.to} (${arrived.map(m => `"${m.subject}"`).join(', ')}). One action must send one notification.`);
  }
  const message = arrived[0]!;
  const text = plain(`${message.subject} ${message.body}`);
  const missing = config.contains.filter(word => !text.includes(word.toLowerCase()));
  if (missing.length > 0) {
    throw new OracleError(`The email to ${config.to} ("${message.subject}") does not mention ${missing.map(w => `"${w}"`).join(', ')}.`);
  }
}
