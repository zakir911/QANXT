import type { Dialog, Page } from 'playwright';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * ACC-018 (WCAG 2.2.1): a time limit warns before it ends and lets the user extend it.
 *
 * The page's own clock is installed and moved forward a minute at a time, so a limit of twenty
 * minutes is checked in seconds. Each minute the page is asked whether it now warns (a dialog, an
 * alert or a message about the session ending, or a native confirm) and whether it has signed the
 * user out (a password field, or an address naming sign-in or expiry). A warning has to come with
 * a control that extends the time, and pressing it has to keep the user signed in.
 *
 * A limit enforced only by the server, with nothing on the page counting down, does not move with
 * the page's clock. Where nothing happens within the limit, the check says so and gives no verdict.
 */

const WARNING = /(session|time|you).{0,40}(expir|run(ning)? out|time(d)? ?out|end soon|about to end|log(ged)? (you )?out|sign(ed)? (you )?out)|still (there|here)|are you there|inactiv|idle/i;
const EXTEND = /stay|extend|continue|keep|more time|still here|i'?m here|remain|renew|refresh session/i;
const SIGNED_OUT_ADDRESS = /log-?in|sign-?in|signin|logged-?out|signed-?out|session-?(expired|timeout)|timed-?out/i;

interface State { signedOut: boolean; warning: string | null; extend: string | null }

/** After the clock moved, a redirect it fired starts on its own; wait for it to land. */
async function settle(page: Page): Promise<void> {
  // A real-time pause, not page.waitForTimeout: the page's own clock is the one being controlled.
  await new Promise(resolve => setTimeout(resolve, 250));
  await page.waitForLoadState('load', { timeout: 5000 }).catch(() => undefined);
}

async function read(page: Page): Promise<State> {
  for (let attempt = 0; ; attempt++) {
    try { return await readOnce(page); }
    catch (e) {
      if (attempt >= 3 || !/Execution context was destroyed|navigat/i.test(String(e))) throw e;
      await settle(page);
    }
  }
}

async function readOnce(page: Page): Promise<State> {
  const onPage = await page.evaluate(({ warning, extend }) => {
    const visible = (e: Element) => { const r = (e as HTMLElement).getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const password = Array.from(document.querySelectorAll('input[type=password]')).some(visible);
    const containers = Array.from(document.querySelectorAll('[role=dialog],[role=alertdialog],[role=alert],[aria-live],dialog[open],.modal,.toast')).filter(visible);
    const words = (c: Element) => { const copy = c.cloneNode(true) as Element; copy.querySelectorAll('button,a,[role=button],input').forEach(x => x.remove()); return (copy.textContent ?? '').replace(/\s+/g, ' ').trim(); };
    const said = containers.map(words).find(t => new RegExp(warning, 'i').test(t))
      ?? (new RegExp(warning, 'i').test(document.body.innerText) ? (document.body.innerText.match(new RegExp(`[^.\\n]*(${warning})[^.\\n]*`, 'i'))?.[0] ?? '').trim() : null);
    const controls = Array.from(document.querySelectorAll('button,a,[role=button],input[type=button],input[type=submit]')).filter(visible);
    const offer = said ? controls.map(c => ((c as HTMLInputElement).value || c.textContent || c.getAttribute('aria-label') || '').trim()).find(t => new RegExp(extend, 'i').test(t)) ?? null : null;
    return { password, said: said || null, offer };
  }, { warning: WARNING.source, extend: EXTEND.source });
  return { signedOut: onPage.password || SIGNED_OUT_ADDRESS.test(new URL(page.url()).pathname), warning: onPage.said, extend: onPage.offer };
}

export async function assertTimeLimitExtendable(page: Page, value: string | undefined): Promise<string> {
  const { page: first, pages = [], limitMinutes } = JSON.parse(value ?? '{}') as { page?: string; pages?: string[]; limitMinutes?: number };
  // The given page first, then the other mapped pages: a page this account is refused says nothing
  // about the session, and another one may open.
  const candidates = [...new Set([first, ...pages].filter((p): p is string => Boolean(p)))].slice(0, 8);
  if (candidates.length === 0) throw new InconclusiveError('No page was given to watch for a time limit.');
  const limit = Math.min(Math.max(Math.round(limitMinutes ?? 30), 1), 120);

  let confirmText: string | null = null;
  const onDialog = (dialog: Dialog) => {
    if (dialog.type() === 'confirm' || dialog.type() === 'alert') confirmText = dialog.message();
    void dialog.accept().catch(() => undefined);
  };
  page.on('dialog', onDialog);
  try {
    await page.clock.install();
    let address: string | null = null; const refused: string[] = [];
    for (const candidate of candidates) {
      const answer = await page.goto(candidate, { waitUntil: 'load', timeout: 20000 }).catch(() => null);
      if (answer && answer.status() < 400) { address = candidate; break; }
      refused.push(`${candidate} (${answer?.status() ?? 'no answer'})`);
    }
    if (!address) throw new InconclusiveError(`No page opened (${refused.join(', ')}), so no time limit could be watched.`);
    const start = await read(page);
    if (start.signedOut) throw new InconclusiveError(`${address} opens on a sign-in screen, so there is no session whose time limit could be watched.`);

    for (let minute = 1; minute <= limit; minute++) {
      await page.clock.runFor(60_000);
      await settle(page);
      if (confirmText !== null) {
        const said = confirmText as string;
        await page.clock.runFor(60_000);
        await settle(page);
        if ((await read(page)).signedOut)
          throw new OracleError(`After ${minute} minute(s) the page asked "${said}", and accepting it still signed the user out a minute later.`);
        return `After ${minute} minute(s) the page asked "${said}"; accepting it kept the user signed in.`;
      }
      const state = await read(page);
      if (state.signedOut)
        throw new OracleError(`The user was signed out after ${minute} minute(s) with no warning before it and no way to extend the time (now at ${new URL(page.url()).pathname}).`);
      // Words already on the page when it opened (a menu's "Sign out") are not a warning.
      if (state.warning && state.warning !== start.warning) {
        if (!state.extend)
          throw new OracleError(`After ${minute} minute(s) the page warned "${state.warning.slice(0, 160)}" but offered no control to extend the time.`);
        const extend = state.extend;
        await page.getByText(extend, { exact: true }).first().click({ timeout: 5000 })
          .catch(() => page.getByRole('button', { name: extend }).first().click({ timeout: 5000 }));
        for (let after = 1; after <= 2; after++) {
          await page.clock.runFor(60_000);
          await settle(page);
          if ((await read(page)).signedOut)
            throw new OracleError(`After ${minute} minute(s) the page warned "${state.warning.slice(0, 160)}"; pressing "${extend}" did not extend it, and the user was signed out ${after} minute(s) later.`);
        }
        return `After ${minute} minute(s) the page warned "${state.warning.slice(0, 160)}" and offered "${extend}"; pressing it kept the user signed in for the next 2 minutes.`;
      }
    }
    throw new InconclusiveError(`Nothing ended the session or warned about it within ${limit} minute(s) of the page's own clock. A limit enforced only by the server is not seen by this check.`);
  } finally {
    page.off('dialog', onDialog);
  }
}
