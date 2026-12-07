import type { PageKind } from '@qa-nxt/shared-types';
import type { RawPageCapture } from './page-extractor.js';

/**
 * Classifies a page from what was observed on it.
 *
 * This is deliberately rule-based rather than a model call: it runs on every page of
 * every crawl, the signals are unambiguous, and spending tokens to decide that a page
 * with a password field is a login page would be indefensible. The AI's job starts where
 * these rules stop.
 */
export function classifyPage(capture: RawPageCapture): PageKind {
  const url = capture.url.toLowerCase();
  const title = capture.title.toLowerCase();
  const text = capture.visibleTextExcerpt.toLowerCase();

  if (capture.hasPasswordField && capture.formCount > 0) return 'login';
  if (/\b(sign in|log in|login)\b/.test(title) && capture.formCount > 0) return 'login';

  if (/\/(error|404|500|not-found|oops)\b/.test(url)) return 'error';
  if (capture.errorMessages.length > 0 && capture.elements.length < 10) return 'error';

  if (/\/(settings|preferences|profile|account-settings)\b/.test(url)) return 'settings';
  if (/\/(dashboard|home|overview|summary)\b/.test(url)) return 'dashboard';
  if (/\b(dashboard|overview)\b/.test(title)) return 'dashboard';

  if (/\/(report|statement|analytics|insights)\b/.test(url)) return 'report';

  const tables = capture.elements.filter(e => e.kind === 'table').length;
  const inputs = capture.elements.filter(e =>
    ['textInput', 'passwordInput', 'numberInput', 'dateInput', 'select', 'textArea', 'checkbox', 'radio'].includes(e.kind)).length;

  // A page dominated by inputs is a form; one dominated by a table is a list; a page with
  // a detail-shaped URL and neither is a record view.
  if (inputs >= 4 && capture.formCount > 0 && tables === 0) return 'form';
  if (tables > 0 && inputs < 4) return 'list';
  if (/\/[^/]+\/(\d+|[0-9a-f-]{36})(\/|$)/.test(url)) return 'detail';
  if (tables > 0) return 'list';
  if (capture.formCount > 0) return 'form';

  if (text.length > 0 && capture.headings.length > 0) return 'detail';
  return 'unknown';
}

/**
 * The crawl's first reading: a page reached with a session is assumed to have needed it.
 *
 * It is only an assumption, and the comment that used to sit here said it was established.
 * `establishWhichPagesNeedASession` asks the application afterwards and clears the flag for
 * the pages that answer a caller with no session at all.
 */
export function inferRequiresAuthentication(capture: RawPageCapture, wasAuthenticated: boolean): boolean {
  if (!wasAuthenticated) return false;
  return !capture.hasPasswordField;
}

/** How many mapped pages are asked whether they answer without a session. */
export const PAGES_PROBED_FOR_PUBLIC_ACCESS = 200;

/**
 * Bounds on mapping the application as a second account.
 *
 * A second full crawl per account would multiply a run's cost by the size of the organisation
 * chart, and almost all of it would re-map pages every account can see. What is wanted is the
 * difference between two navigations, which is small: the pages a session lands on, re-read,
 * and whatever they offer that nothing else reached.
 */
export const IDENTITIES_MAPPED = 3;
export const PAGES_REREAD_PER_IDENTITY = 20;
export const PAGES_MAPPED_PER_IDENTITY = 12;

/**
 * Which of the configured accounts to map the application as.
 *
 * Taking the first few off the list is the obvious thing and it is wrong. A navigation differs
 * by *role*, so two accounts holding the same role see the same menu and the second teaches
 * nothing the first did not. Measured on a university registry configured with four accounts —
 * a lecturer (the primary), two students and a registrar: the first two of the remaining three
 * were both students, the pass reported "found no screen the primary account had not already
 * reached" twice, and the registrar, who is the only one with the grade-override entry in their
 * menu, was never reached at all.
 *
 * So: one account per distinct role, in the order given, up to the bound. Accounts with no
 * role stated are kept and treated as distinct from each other, because with nothing to go on
 * the honest assumption is that the owner listed them for a reason.
 */
export function chooseIdentitiesToMapAs<T extends { role?: string; label?: string }>(
  configured: readonly T[], limit = IDENTITIES_MAPPED
): T[] {
  const chosen: T[] = [];
  const rolesTaken = new Set<string>();

  for (const identity of configured) {
    if (chosen.length >= limit) break;
    const role = identity.role?.trim().toLowerCase();
    if (role) {
      if (rolesTaken.has(role)) continue;
      rolesTaken.add(role);
    }
    chosen.push(identity);
  }
  return chosen;
}

/** A password field in the answer, which is what a sign-in page returned instead looks like. */
const PASSWORD_FIELD = /<input[^>]+type\s*=\s*["']?password/i;

/**
 * Whether this answer shows the address is reachable with no session.
 *
 * Deliberately narrow, because the cost of the two mistakes is not symmetric. Calling a
 * protected page public turns a real finding into silence; calling a public page protected
 * costs one false finding that a reader can dismiss. So every uncertain answer reads as
 * protected: a non-2xx status, a redirect to a different address (which is how most
 * frameworks refuse an anonymous caller), and a body carrying a password field (which is how
 * the rest refuse one, by rendering the sign-in form at 200 under the original address).
 */
/**
 * An address no application would route, used to find out what its catch-all returns.
 *
 * Deliberately ugly and deliberately stable: it has to be something the application cannot
 * plausibly serve on purpose, and it has to be the same every run so two crawls of the same
 * application compare alike.
 */
export const ADDRESS_NO_APPLICATION_SERVES = '/__qanxt-probe-9f3c-not-a-real-page';

/**
 * Whether a credential-free response can say anything about whether its page needs a session.
 *
 * It cannot, when the application answers every address with the same bytes. A
 * client-rendered application serves one shell for every route and draws the screen — or the
 * sign-in — in the browser afterwards, so `GET /dashboard` with no cookie returns 200, the
 * address asked for, and no password field: all three of the things that otherwise mean "this
 * page is public".
 *
 * That is not a corner case. Measured on the lab bank, every one of its eight private routes
 * answered 200 with an identical 598-byte shell, and the probe cleared the flag on all eight —
 * so the product reported that a banking application needs no session for anything, and the
 * sign-out replay check lost every address it had to work with.
 *
 * So the shell is identified rather than guessed at: ask for an address the application cannot
 * be routing, and if a real page's answer is the same as that one, the answer is the shell and
 * proves nothing. Compared on the body alone, because the status and the address are exactly
 * what a catch-all makes identical.
 */
export function provesNothingAboutAccess(body: string, catchAllBody: string | null): boolean {
  if (catchAllBody === null) return false;
  return body.trim() === catchAllBody.trim();
}

export function answersWithoutASession(
  answered: { status: number; url: string; body: string }, requested: string
): boolean {
  if (answered.status < 200 || answered.status >= 300) return false;
  if (PASSWORD_FIELD.test(answered.body)) return false;

  // Compared on origin and path only. A query string or fragment the application tidied up
  // is not a refusal, and neither is a trailing slash.
  try {
    const asked = new URL(requested);
    const got = new URL(answered.url);
    const same = (u: URL) => `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
    if (same(asked) !== same(got)) return false;
  } catch {
    return false;
  }

  return true;
}
