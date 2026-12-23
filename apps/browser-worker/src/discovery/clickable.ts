/**
 * Deciding which controls a crawl may press.
 *
 * Discovery used to follow `a[href]` and nothing else. On an application whose navigation
 * is buttons calling a client-side router that finds the landing page and stops, because
 * there is no href anywhere to follow. Reaching the rest means clicking things.
 *
 * Clicking things on somebody else's running application is not a small step. The crawler
 * cannot know what a button does before it presses it, and "Delete", "Send", "Pay" and
 * "Save" are all one click away from the nav items it is actually looking for. So the rule
 * here is not "avoid obvious disasters", it is the opposite default: a control is clicked
 * only if it reads as navigation or as plainly inert, and anything that reads like it
 * changes data is left alone unless somebody explicitly turned that on for the application.
 *
 * Being wrong in the cautious direction costs a missed page. Being wrong in the other
 * direction costs somebody's data, and there is no undo.
 */

export type InteractionMode = 'links' | 'navigation' | 'interactive';

/** What the page reports about one candidate control, gathered in the browser. */
export interface ClickCandidate {
  /** Index into the page's candidate list, used to re-find it after a navigation. */
  index: number;
  tagName: string;
  role: string;
  accessibleName: string;
  /** `type` for a button or input. */
  type: string;
  href: string;
  /** True when the element is inside a <form>. */
  inForm: boolean;
  /** The enclosing form's method, 'get' or 'post'; '' when there is no form. */
  formMethod: string;
  /** The path the enclosing form posts to; '' or absent when there is no form. */
  formAction?: string;
  /**
   * Position of the enclosing form among the page's `<form>` elements, or -1 when the
   * control is not in one. The same number the form extractor records as `domIndex`, which
   * is what lets a click that navigated be attributed to the form it submitted.
   */
  formDomIndex: number;
  /** True when the element is inside a <nav> or role="navigation". */
  inNav: boolean;
  disabled: boolean;
  /** A selector that finds this element again on the same page. */
  selector: string;
}

export interface ClickDecision {
  click: boolean;
  /** Why, for the exploration log. A skipped control is worth explaining. */
  reason: string;
}

/**
 * Whether pressing this control submits a GET form: the one shape whose required fields the
 * crawl fills before pressing, because the browser refuses an empty required submission and
 * a wizard step is exactly that.
 *
 * A property of the control, not of the decision to press it. The crawler used to infer it
 * from the words of `decide`'s reason, and `decide` answers "state-changing clicks are
 * permitted" first when they are — so authorising more stopped every wizard being reached
 * (defect 231).
 */
export function submitsGetForm(candidate: Pick<ClickCandidate, 'type' | 'formMethod'>): boolean {
  return candidate.type === 'submit' && candidate.formMethod === 'get';
}

/**
 * Labels that mean the control changes something. Matched as whole words against the
 * accessible name, so "Save" is caught and "Saved searches" is not treated as a verb by
 * accident — the word boundary matters more than it looks, because nav items like
 * "Payments" would otherwise be skipped for containing "pay".
 */
const MUTATING_WORDS = [
  'delete', 'remove', 'destroy', 'drop', 'erase', 'purge', 'clear',
  'submit', 'save', 'apply', 'confirm', 'approve', 'reject', 'decline',
  'send', 'email', 'invite', 'publish', 'deploy', 'release',
  'pay', 'purchase', 'buy', 'checkout', 'refund', 'charge', 'transfer', 'withdraw',
  'create', 'add', 'new', 'update', 'edit', 'rename', 'move', 'archive',
  'cancel', 'revoke', 'disable', 'enable', 'reset', 'restore',
  'upload', 'import', 'export', 'download',
  'sign out', 'signout', 'log out', 'logout', 'unsubscribe'
];

const SIGN_OUT_NAME = /(^|[^a-z])(sign[ -]?out|log[ -]?out|log[ -]?off|sign[ -]?off)([^a-z]|$)/i;
const SIGN_OUT_PATH = /(^|\/)(log-?out|sign-?out|log-?off|sign-?off|signout|logout|end-?session)(\/|$|\.)/i;

/** Whether pressing this control ends the session: by its words, or by where its form posts. */
export function endsSession(candidate: Pick<ClickCandidate, 'accessibleName' | 'formAction'>): boolean {
  return SIGN_OUT_NAME.test(candidate.accessibleName ?? '') || SIGN_OUT_PATH.test(candidate.formAction ?? '');
}

/** Roles that exist to move you somewhere. */
const NAVIGATION_ROLES = new Set(['link', 'menuitem', 'menuitemradio', 'tab', 'treeitem']);

const normalise = (value: string): string => value.toLowerCase().replace(/\s+/g, ' ').trim();

/** True when the accessible name contains a mutating verb as a whole word. */
export function looksMutating(accessibleName: string): boolean {
  const name = normalise(accessibleName);
  if (name.length === 0) return false;

  return MUTATING_WORDS.some(word => {
    // Escaped because a couple of the entries contain a space, and none contain regex
    // metacharacters today — but a future entry might, and silently matching nothing is
    // the worst way for this list to fail.
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z])${escaped}([^a-z]|$)`, 'i').test(name);
  });
}

/**
 * Whether following this link would change the application.
 *
 * `decide` hands an anchor with a destination straight to link following —
 * "it is an ordinary link and is already followed" — and link following applied no
 * mutation test at all. On an application built the modern way that is harmless, because
 * anything that writes is a form or a button and `decide` catches it. On an application
 * built the old way it is not: a crawl of a permit register, mapping pages and following
 * links, approved all three permits in it by way of
 * `<a href="/approve.asp?id=1">Approve</a>`.
 *
 * So the same words are tested here, against the link's own text and against its path.
 * The path matters as much as the text: an icon-only link has no accessible name, and a
 * legacy application names its intent in the URL more reliably than in the markup.
 *
 * The query string is deliberately not searched. A real one carries values — a search
 * term, a filter, a redirect target — and `?view=deleted` or `?q=cancelled+orders` is a
 * page to read, not an action to take.
 *
 * @param accessibleName the link's text or accessible name, which may be empty
 * @param url the link's resolved absolute URL
 */
export function linkLooksMutating(accessibleName: string, url: string, inNav = false): boolean {
  let path: string;
  let search: string;
  try {
    const parsed = new URL(url);
    path = parsed.pathname;
    search = parsed.search;
  } catch {
    [path, search] = [url.split('?')[0] ?? url, url.includes('?') ? `?${url.split('?')[1]}` : ''];
  }
  // A path is one word to a reader and several to a matcher: /permits/approve-all, the
  // ASP /approve.asp and the REST /api/v1/permits/1/approve all have to read the same.
  const words = `${accessibleName} ${path.replace(/[^a-z0-9]+/gi, ' ')}`;
  if (!looksMutating(words)) return false;

  // Some words act the moment the link is opened and need nothing to act on: Delete all,
  // Clear basket, Reset, Sign out. Those are refused wherever they appear, navigation
  // included — signing out changes no record but ends the crawl's session, and everything
  // mapped afterwards is a signed-out shell.
  //
  // With one exception, which the list's own premise got wrong. It claims that none of these
  // words "is a common way to name a screen", and "reset" is: "Reset your password",
  // "Forgotten your password?" and "Password reset" name a screen on a very large share of
  // the applications there are, and that screen is a form, reached by a GET, that changes
  // nothing until it is submitted.
  //
  // Refusing it cost the whole password-reset flow. Measured on a target built to check the
  // detection rate against an application the product had not seen: `/account/reset` was
  // among nine unreached routes, and behind it was a reset flow issuing sequential tokens —
  // one of the more serious things an application can get wrong, on a screen discovery
  // would not open.
  //
  // So a password reset falls through to the structural test below rather than being refused
  // outright, which is what this file already argues is the real discriminator: `/account/reset`
  // addresses nothing and is a screen, while `/users/42/reset-password` carries a record and
  // is an act. Nothing else moves.
  if (matchesAny(words, ACTS_ON_ARRIVAL) && !namesAPasswordReset(words)) return true;

  // Everything else in the list is ambiguous on a link, because the list was written for
  // buttons. "Save", "Transfer", "Checkout", "New" and "Upload" name the screen as often
  // as the act, and three separate crawls lost real coverage to that: a permit register's
  // application form, a banking application's transfer page, and five routes of the form
  // lab, all refused on a word in a link that only ever opened a form.
  //
  // What separates the two is not vocabulary, it is whether the link addresses something.
  // A link that performs an act acts on a record and carries its identifier —
  // /approve.asp?id=1, /orders/99/cancel. A link that opens a screen carries none —
  // /checkout, /new.asp, /app/transfer. That is structural, and it is the discriminator.
  if (inNav) return false;
  return addressesARecord(path, search);
}

/**
 * Words that complete an action on arrival, with or without a record to act on.
 *
 * Narrow on purpose. Each one names an act that is irreversible or disruptive, and none of
 * them is a common way to name a screen. The broader half of MUTATING_WORDS stays in force
 * for buttons, where it belongs.
 */
/**
 * Whether these words name the password-reset screen rather than an act.
 *
 * Deliberately requires the credential word. "Reset" alone stays refused — it is "reset this
 * device", "reset the counter", "reset to defaults" as often as anything else — and only the
 * pairing with a password or passcode identifies the one screen that is reliably a form.
 */
function namesAPasswordReset(words: string): boolean {
  return /\b(password|passcode|passphrase|credential)/i.test(words)
    && /\b(reset|forgot|forgotten|recover|change)/i.test(words);
}

const ACTS_ON_ARRIVAL = [
  'delete', 'remove', 'destroy', 'drop', 'erase', 'purge', 'clear',
  'approve', 'reject', 'decline', 'revoke', 'cancel', 'reset', 'restore',
  'disable', 'enable', 'archive', 'publish', 'deploy', 'release',
  'refund', 'charge', 'withdraw', 'confirm',
  'sign out', 'signout', 'log out', 'logout', 'unsubscribe'
];

/** Query parameters that name which record, as opposed to which page or which filter. */
const IDENTIFIER_PARAMETERS = [
  'id', 'ids', 'key', 'ref', 'reference', 'no', 'num', 'number',
  'uuid', 'guid', 'sku', 'code', 'pk', 'oid', 'uid'
];

/**
 * Does this link address one particular record?
 *
 * An identifier in the path — a number, a GUID, an opaque token — or a query parameter
 * named after one. `?page=2` and `?q=cardiology` are not identifiers: they say which part
 * of a list or which filter, and a link carrying one is still a link to a screen.
 */
function addressesARecord(path: string, search: string): boolean {
  const segments = path.split('/').filter(Boolean);
  const identifiesInPath = segments.some(segment =>
    /^\d+$/.test(segment)
    || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment)
    || (segment.length >= 12 && /^[A-Za-z0-9_-]+$/.test(segment) && /\d/.test(segment) && /[A-Za-z]/.test(segment)));
  if (identifiesInPath) return true;

  if (search.length <= 1) return false;
  return search.replace(/^\?/, '').split('&').filter(Boolean).some(pair => {
    const [rawKey, rawValue = ''] = pair.split('=');
    const key = (rawKey ?? '').toLowerCase();
    return rawValue !== '' && IDENTIFIER_PARAMETERS.some(name => key === name || key.endsWith(`_${name}`)
      || key.endsWith(name) && key.length <= name.length + 8);
  });
}

/** True when any of `words` appears in `text` as a whole word. */
function matchesAny(text: string, words: readonly string[]): boolean {
  return looksMutating(stripExcept(text, words));
}

/** The words of `text` that appear in `allowed`, so looksMutating can be asked about those alone. */
function stripExcept(text: string, allowed: readonly string[]): string {
  const name = normalise(text);
  return allowed.filter(word => {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z])${escaped}([^a-z]|$)`, 'i').test(name);
  }).join(' ');
}

/**
 * Whether this control may be clicked under the given mode.
 *
 * `allowStateChanging` is the only thing that permits a control that looks like it writes,
 * and it is off unless somebody set it on the application. Nothing here infers it.
 */
export function decide(
  candidate: ClickCandidate,
  mode: InteractionMode,
  allowStateChanging: boolean
): ClickDecision {
  // Anything that is not one of the three known modes is treated as the safest one. A mode
  // this worker does not recognise is most likely an older control plane, a hand-edited
  // row, or a column default that was never backfilled — and in every one of those cases
  // the right reading of "I do not know what you meant" is "do not click anything".
  if (mode !== 'navigation' && mode !== 'interactive') {
    return { click: false, reason: 'the crawl is following links only' };
  }

  if (candidate.disabled) {
    return { click: false, reason: 'the control is disabled' };
  }

  // Signing out is refused whatever is authorised. Authorising state-changing clicks lets the
  // crawl change the application's data; it does not let it end its own session, after which
  // every address answers with the sign-in page. On a lab target whose Sign out was a form
  // button in every page's navigation, an authorised crawl pressed it two seconds after its
  // first page and mapped two pages of five, each later address redirecting to /login.
  if (endsSession(candidate)) {
    return { click: false, reason: 'it signs out, which would end the session the crawl is mapping with' };
  }

  // An anchor with a real destination is already handled by link following, and clicking
  // it would only duplicate the work.
  if (candidate.tagName === 'a' && candidate.href.length > 0) {
    return { click: false, reason: 'it is an ordinary link and is already followed' };
  }

  const role = normalise(candidate.role);
  const name = normalise(candidate.accessibleName);
  const navigationShaped = candidate.inNav || NAVIGATION_ROLES.has(role);

  // A submit button submits. There is no reading of that which is safe to guess at — unless
  // the form's own method says it is safe, which for a GET form it does.
  //
  // HTTP defines GET as safe, and a wizard spread across addresses advances by GET for that
  // reason: `<form method="get">` with a hidden `step`, a Continue button, and the next step
  // served at `?step=2`. Nothing else reaches those later steps. The Back links that would
  // lead to them only exist *on* them, so without pressing Continue the second and third
  // steps of a payment flow are unreachable and the application looks like one screen.
  //
  // Measured on a retail banking target: step one at /payments/transfer was mapped, steps two
  // and three were not, and seventeen of its thirty-four planted defects live behind them.
  //
  // Still refused where the label says otherwise, and that is not belt and braces: a legacy
  // target in this same lab changes state on a GET, and `linkLooksMutating` is what keeps
  // discovery from approving its permits while mapping them. A button reading "Pay",
  // "Approve" or "Delete" is not navigation whatever method its form declares, because the
  // application's own words outrank the verb.
  if (candidate.type === 'submit' || candidate.type === 'reset') {
    if (allowStateChanging) {
      return { click: true, reason: 'state-changing clicks are permitted for this application' };
    }
    if (candidate.type === 'submit' && candidate.formMethod === 'get' && !looksMutating(name)) {
      return { click: true, reason: 'it submits a GET form, which is navigation rather than a change' };
    }
    return { click: false, reason: `it is a form ${candidate.type} control` };
  }

  // Inside a form, a control with no name is as likely to be the submit as anything else.
  // Navigation genuinely does live inside forms sometimes, so a nav-shaped control is
  // still allowed through.
  if (candidate.inForm && !navigationShaped && !allowStateChanging) {
    return { click: false, reason: 'it is inside a form' };
  }

  if (looksMutating(name) && !allowStateChanging) {
    return { click: false, reason: `its label "${candidate.accessibleName}" reads like it changes data` };
  }

  if (mode === 'navigation' && !navigationShaped) {
    return { click: false, reason: 'it is not navigation and the crawl is in navigation mode' };
  }

  if (name.length === 0 && !navigationShaped) {
    // Nothing to judge it by. In interactive mode that is not enough to go on.
    return { click: false, reason: 'it has no accessible name to judge it by' };
  }

  return { click: true, reason: navigationShaped ? 'it is navigation' : 'it is an inert control' };
}
