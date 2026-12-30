import { readFile, writeFile } from 'node:fs/promises';
import { SIDEWAYS_PHOTO } from './photo-fixture.js';
import { basename, join } from 'node:path';
import type { Locator, Page } from 'playwright';
import type { ResourceLoad } from './resources-oracle.js';
import type { ConsoleEventReport, LocatorDescriptor, NetworkEventReport } from '@qa-nxt/shared-types';
import { buildLocator } from '../browser/locator-resolver.js';
import { plural, word } from '../util/plural.js';

/**
 * The form oracles: how a test decides what an application did with a submission, without
 * knowing the application's wording.
 *
 * Each one answers a behavioural question from evidence the browser can see — the form is
 * still there and a field is marked invalid, a confirmation appeared, a request came back
 * 500, two POSTs left where one should have — and each failure message says what was
 * observed, because "assertion failed" is not something a person can act on.
 *
 * None of them passes on an absence of evidence. A form that refuses a value without
 * saying why fails "refused" with that reason, rather than being given the benefit of the
 * doubt: a test that passes because nothing happened is how a broken form looks healthy.
 */

/** What the oracles need from the execution that the page alone cannot tell them. */
export interface Observations {
  /** Network events recorded so far, including those still being recorded once settled. */
  network(): NetworkEventReport[];
  console(): ConsoleEventReport[];
  /** Waits for in-flight response recordings to land. */
  settle(): Promise<void>;
  /** Index into network() at the test's most recent navigate step. */
  networkMarkAtLastNavigation(): number;
  /**
   * Index into network() before the most recent step that was not an assertion — in
   * practice, before the click or key press that submitted the form.
   *
   * "What this submission sent" was measured from the last navigation, which includes
   * everything the page fetched while loading. On an application rendered in the browser
   * that is most of its traffic: a check on a submission that could name neither a verb nor
   * an address judged the page's own `GET /api/me`, found it answered 401, and reported the
   * submission as having failed.
   */
  networkMarkBeforeLastAction(): number;
  /** The URL the most recent navigate step landed on. */
  urlAtLastNavigation(): string | undefined;
  /**
   * The URL as it stood before the most recent step that was not an assertion — in
   * practice, before the click or key press that submitted the form.
   *
   * An application that renders in the browser answers a submission by changing its route
   * and redrawing, with no document navigation and no confirmation banner. Without this,
   * the only acceptance signals were a confirmation text and the form going away, and a
   * search form that renders its results in place matched neither: 23 of 43 failures in
   * the first run against a client-rendered target were submissions the application had
   * accepted and acted on.
   */
  urlBeforeLastAction(): string | undefined;
  /**
   * A digest of the page's visible text as it stood before the most recent step that was
   * not an assertion.
   *
   * The last acceptance signal, and the weakest, for the application that answers a
   * submission by redrawing the screen it is already on: a booking form whose new row
   * appears in the table above it, with no navigation, no route change and nothing
   * congratulating the user. There is no stronger evidence available — a confirmation
   * banner is not shown, the form comes back, and the URL is the same — and twenty of
   * thirty-five failures against a client-rendered target were that.
   *
   * It is only ever used together with a successful request, because "the page changed"
   * alone would accept a clock ticking. A submission the application silently discards
   * changes nothing and still fails.
   */
  textDigestBeforeLastAction(): string | undefined;
  /** Where generated upload files may be written. */
  workDir: string;
  /**
   * Sends the most recent submission matching `matches` again, exactly as the browser sent
   * it, with the browser's session. Absent where nothing can replay (a unit test's stub).
   */
  /** Scripts, stylesheets, fonts, images and media the page asked for and did not get. Kept
   *  apart from network(); see {@link ResourceLoad}. */
  resources?(): ResourceLoad[];
  /** Index into resources() at the test's most recent navigate step. */
  resourceMarkAtLastNavigation?(): number;
  replaySubmission?(matches: (method: string, url: string) => boolean):
    Promise<{ status: number; url: string; body: string } | null>;
}

export class OracleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OracleError';
  }
}

/**
 * The third verdict: the oracle ran and could not reach a conclusion.
 *
 * Some questions are only answerable when the application answers them. Whether a saved
 * record reads back is one: if the application leaves the user on the form after saving,
 * nothing on the page says where the record went, and neither "passed" nor "failed" is
 * true. Reporting it as a pass is the worse lie of the two, because a pass is supposed to
 * mean the expected behaviour was observed.
 *
 * A step that throws this is reported skipped, with the reason, and the execution is
 * skipped unless something else in it failed. Coverage counts a skipped test as not run,
 * which is what it is.
 */
export class InconclusiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InconclusiveError';
  }
}

interface FormSignals {
  formPresent: boolean;
  formVisible: boolean;
  invalidFields: string[];
  errorTexts: string[];
  successTexts: string[];
  nativeValidation: boolean;
}

// Matched on conventions for error messages, not on the word "error" anywhere: a test id
// like "error-handling-confirmation" is a confirmation on a form called error-handling.
const ERROR_SELECTOR = [
  '[role="alert"]', '[aria-live="assertive"]', '.error', '.errors', '.error-message', '.field-error',
  '.invalid-feedback', '.form-error', '.alert-danger', '.alert-error', '[data-error]',
  '[id$="-error"]', '[id$="-errors"]', '[data-testid$="-error"]', '[data-testid$="-errors"]', '[data-testid="error"]',
  '.has-error .help-block'
].join(',');

const SUCCESS_SELECTOR = [
  '[role="status"]', '.success', '.alert-success', '.confirmation', '.notice-success',
  '[data-testid*="success"]', '[data-testid*="confirmation"]', '[data-testid*="thank"]'
].join(',');

/** Reads, inside the page, what the form and the page are saying right now. */
async function signals(page: Page, form: Locator | null): Promise<FormSignals> {
  const handle = form ? await form.first().elementHandle({ timeout: 500 }).catch(() => null) : null;
  return page.evaluate(([root, errorSelector, successSelector]) => {
    const visible = (el: Element) => {
      if ((el as HTMLElement).closest('[hidden]')) return false;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const text = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    const formEl = root as HTMLFormElement | null;
    const connected = Boolean(formEl && formEl.isConnected);
    const nativeValidation = Boolean(formEl && formEl.tagName === 'FORM' && !formEl.noValidate);
    const controls = connected ? Array.from(formEl!.querySelectorAll('input, select, textarea')) as HTMLInputElement[] : [];
    const invalidFields = controls
      .filter(c => {
        // The application saying so. Always counted, however the field got that way.
        if (c.getAttribute('aria-invalid') === 'true') return true;
        if (!nativeValidation || typeof c.checkValidity !== 'function') return false;
        if (c.validity.valid || !visible(c)) return false;
        // An empty required field is not the application reporting anything. It is the
        // browser's static view of an empty box, and a form that re-renders empty after a
        // successful save has a page full of them. Measured: an export form showing
        // "Export of shipments queued. You will be emailed when it is ready." and a
        // document upload showing "Document uploaded." were both reported as refusals,
        // because their own cleared fields read as invalid beside the confirmation.
        //
        // :user-invalid is the distinction the platform draws: it matches only once the
        // user has interacted with the field or tried to submit the form, so a blocked
        // submission still counts and a freshly rendered empty form does not. Where the
        // browser does not know the selector, the old reading stands.
        if (c.validity.valueMissing) {
          try { return c.matches(':user-invalid'); } catch { return true; }
        }
        return true;
      })
      .map(c => c.name || c.id || c.type);
    const errorTexts = Array.from(document.querySelectorAll(errorSelector))
      .filter(el => visible(el) && text(el).length > 0)
      .map(el => text(el).slice(0, 160));
    const successTexts = Array.from(document.querySelectorAll(successSelector))
      .filter(el => visible(el) && text(el).length > 0)
      .map(el => text(el).slice(0, 160));
    return {
      formPresent: connected,
      formVisible: connected && visible(formEl!),
      invalidFields: [...new Set(invalidFields)],
      errorTexts: [...new Set(errorTexts)].slice(0, 5),
      successTexts: [...new Set(successTexts)].slice(0, 5),
      nativeValidation
    };
  }, [handle, ERROR_SELECTOR, SUCCESS_SELECTOR] as const);
}

export async function settlePage(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => undefined);
  await page.waitForLoadState('networkidle', { timeout: 2_500 }).catch(() => undefined);
}

async function poll<T>(timeoutMs: number, read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 150));
    try { value = await read(); } catch { /* the page is between documents; ask again */ }
  }
  return value;
}

/** Field names whose value is never printed, however the failure is phrased. */
const NEVER_PRINTED = /pass|secret|token|otp|cvv|card|ssn|pin\b/i;

/**
 * What the submission actually carried, for a failure that would otherwise not say.
 *
 * "Expected the submission to be refused, but it was accepted: the form is gone; no field is
 * marked invalid; no error message is shown" is true, complete about the *signals*, and silent
 * on the one thing a reader needs: which value the application should have refused and did not.
 * A whitespace-only amount, a negative amount and an amount with three decimal places all
 * produce that sentence, word for word.
 *
 * Measured on a retail banking target: one such failure on the payment wizard's amount field
 * was claimed by three different planted defects at once — a negative amount, a third decimal
 * place, and a success screen shown for a rejected transfer — and the measurement could not say
 * which it was about, correctly, because the evidence does not distinguish them.
 *
 * Read from the request rather than from the test's intent: what the form was *given* and what
 * it *sent* are different claims, and only the second is evidence. A GET form carries its values
 * in the query, a POST form in the body, and both are observed.
 *
 * Values that name a password, a token, a card or a similar secret are reported by name with
 * their value withheld. A failure message is written into a report and a bug tracker.
 */
export function submittedValues(events: NetworkEventReport[]): string | null {
  const submission = [...events].reverse().find(event =>
    ['document', 'xhr', 'fetch'].includes(event.resourceType ?? 'document')
    && (event.method !== 'GET' || event.url.includes('?')));
  if (!submission) return null;

  const pairs: [string, string][] = [];
  const take = (raw: string) => {
    for (const [name, value] of new URLSearchParams(raw)) {
      if (pairs.length >= 8 || pairs.some(([n]) => n === name)) continue;
      pairs.push([name, value]);
    }
  };

  const query = submission.url.split('?')[1];
  if (query) take(query);

  const body = submission.requestBodyExcerpt;
  if (body && pairs.length === 0) {
    if (body.trimStart().startsWith('{')) {
      try {
        const parsed = JSON.parse(body) as Record<string, unknown>;
        for (const [name, value] of Object.entries(parsed)) {
          if (pairs.length >= 8) break;
          pairs.push([name, typeof value === 'string' ? value : JSON.stringify(value)]);
        }
      } catch { /* not the JSON it looked like; the body is quoted below instead */ }
    } else {
      take(body);
    }
  }

  if (pairs.length === 0) {
    return body ? `it sent ${submission.method} ${submission.url} with ${body.slice(0, 120)}` : null;
  }

  const shown = pairs.map(([name, value]) => NEVER_PRINTED.test(name)
    ? `${name}=(withheld)`
    : `${name}=${JSON.stringify(value.slice(0, 60))}`);
  return `it sent ${submission.method} with ${shown.join(', ')}`;
}

/**
 * The state-changing request the server accepted, if it did: 201 or 204 always, a 200 or 202
 * only when its body does not read as an objection, since some APIs refuse with 200 and an
 * error envelope.
 */
export function acceptedBy(events: NetworkEventReport[]): NetworkEventReport | undefined {
  // The first state-changing request after the press is the submission. Later ones are the page
  // keeping itself alive — clinic-spa renews its session with a POST straight after — and a
  // session, token or tracking call is never the form's own.
  const submission = events.find(event => event.method !== 'GET'
    && ['xhr', 'fetch', 'document'].includes(event.resourceType ?? 'document')
    && !/\/(session|sessions|token|refresh|heartbeat|keepalive|ping|log|logs|analytics|track|telemetry|events)(\/|\?|$)/i.test(new URL(event.url, 'http://x').pathname + '/'));
  return [submission].filter((event): event is NetworkEventReport => event !== undefined).find(event => {
    const status = event.statusCode ?? 0;
    if (status === 201 || status === 204) return true;
    return (status === 200 || status === 202) && !firstComplaint(event.responseBodyExcerpt ?? '');
  });
}

const serverErrorsSince = (events: NetworkEventReport[]) =>
  events.filter(e => (e.statusCode ?? 0) >= 500 && ['document', 'xhr', 'fetch'].includes(e.resourceType ?? 'document'));

/**
 * Whether a message is the application saying this identity may not do this.
 *
 * Deliberately the same vocabulary the diagnosis layer uses, and deliberately without
 * "not allowed": an application says "that is not allowed" about a value as readily as
 * about a person, and reading a validation message as a permission wall would turn a real
 * validation defect into a step that reports nothing.
 */
export function readsAsPermissionRefusal(text: string): boolean {
  return /\b(permission|not authoris|not authoriz|unauthoris|unauthoriz|forbidden|access denied)/i
    .test(text);
}

function describe(s: FormSignals): string {
  const parts = [
    s.formPresent ? (s.formVisible ? 'the form is still shown' : 'the form is present but hidden') : 'the form is gone',
    s.invalidFields.length ? `fields marked invalid: ${s.invalidFields.join(', ')}` : 'no field is marked invalid',
    s.errorTexts.length ? `messages: "${s.errorTexts.join('" | "')}"` : 'no error message is shown',
    s.successTexts.length ? `confirmation: "${s.successTexts.join('" | "')}"` : 'no confirmation is shown'
  ];
  return parts.join('; ');
}

/** The submission was refused: the form is still there, it says why, and nothing confirmed it. */
export async function assertFormRejected(page: Page, form: Locator, obs: Observations, timeoutMs: number): Promise<void> {
  await settlePage(page);
  await obs.settle();
  const rejected = (s: FormSignals) => s.formPresent && s.successTexts.length === 0
    && (s.invalidFields.length > 0 || s.errorTexts.length > 0);
  // A confirmation on a settled page is an answer too: waiting out the timeout for a
  // refusal that will not come only makes the failure slow.
  const confirmed = (s: FormSignals) => s.successTexts.length > 0 && s.errorTexts.length === 0;
  const result = await poll(timeoutMs, () => signals(page, form), s => rejected(s) || confirmed(s));
  if (rejected(result)) return;

  await obs.settle();
  const crashed = serverErrorsSince(obs.network().slice(obs.networkMarkAtLastNavigation()));
  if (crashed.length > 0) {
    // Same reasoning as the acceptance oracle's crash branch: a malformed value that crashes
    // the handler is one finding, and an error page that hands back a stack trace is another.
    // Whichever oracle gets there first says both.
    const disclosed = await disclosedOnThePage(page);
    throw new OracleError(`Expected the submission to be refused with a validation message, but the server failed: `
      + `${crashed[0]!.method} ${crashed[0]!.url} returned HTTP ${crashed[0]!.statusCode}`
      + `${disclosed ? ` ${disclosed}` : ''}.`);
  }
  // What was sent, so the failure names the value the application should have refused.
  const sent = submittedValues(obs.network().slice(obs.networkMarkBeforeLastAction()));
  const carrying = sent === null ? '' : ` The submission: ${sent}.`;

  if (!result.formPresent || result.successTexts.length > 0) {
    throw new OracleError(`Expected the submission to be refused, but it was accepted: `
      + `${describe(result)} (now at ${page.url()}).${carrying}`);
  }
  // The screen said nothing either way, but the server did. clinic-spa's booking with its end
  // before its start was answered 201 Created, and this was reported as "refuses a wrong value
  // without telling the user what is wrong" — telling a developer the server refused what it
  // had in fact stored. A server's own acceptance is an acceptance.
  const stored = acceptedBy(obs.network().slice(obs.networkMarkBeforeLastAction()));
  if (stored) {
    throw new OracleError(`Expected the submission to be refused, but it was accepted: ${stored.method} `
      + `${stored.url} answered ${stored.statusCode}, and nothing on the page says so: ${describe(result)}.${carrying}`);
  }
  throw new OracleError(`Expected the submission to be refused with a reason, but nothing told `
    + `the user what was wrong: ${describe(result)}.${carrying}`);
}

/** The submission was accepted: a confirmation appeared or the form gave way, with no error. */
export async function assertFormAccepted(page: Page, form: Locator, obs: Observations, timeoutMs: number): Promise<void> {
  await settlePage(page);
  await obs.settle();
  // Accepted when a confirmation is shown, or the form is no longer in front of the user.
  //
  // This tested !formPresent — the form removed from the DOM. A modal form that closes on
  // success stays in the DOM and is hidden, which is the commonest acceptance pattern in a
  // back-office application, and it was reported as a silent refusal: "the form is present
  // but hidden; no field is marked invalid; no error message is shown". 30 of 275 failures
  // in a measured run were that, on an application that had accepted every one of them.
  //
  // formVisible was already computed alongside formPresent and simply not used here. The
  // guards that matter are unchanged: no invalid field and no error text, so a form hidden
  // while an error is shown elsewhere is still not an acceptance.
  //
  // assertFormRejected keeps formPresent deliberately. It establishes a refusal from the
  // error signals themselves, and a hidden form showing a visible error is still a refusal,
  // so presence is the weaker condition there and visibility would not improve it.
  //
  // A third acceptance signal, for an application that renders in the browser: the route
  // changed. A search form that pushes `?q=...` and redraws its results in place has
  // accepted the submission and acted on it, but the form it redraws is a new, identical,
  // visible form and there is no confirmation banner, so neither signal above sees it.
  //
  // A route change is the same evidence as a document navigation, which `!formVisible`
  // already accepts — the difference is only whether the browser fetched a new document.
  // It is not "the server answered 200", which would be weaker: an application that
  // answers a submission, discards it and redraws the same screen still fails here,
  // because nothing about where the user is has changed.
  //
  // The guards are unchanged: an invalid field or a visible error message is a refusal
  // whatever the route did.
  const before = obs.urlBeforeLastAction();
  const movedOn = () => before !== undefined && !sameScreen(before, page.url());

  // The submission's own request, and whether the application answered it without failing.
  // This is never acceptance on its own: an application that answers 200, throws the
  // submission away and redraws the same screen would pass on it, which is precisely the
  // defect class a "silently discards" test exists to catch.
  const since = obs.network().slice(obs.networkMarkAtLastNavigation());
  const answered = since.filter(e =>
    ['document', 'xhr', 'fetch'].includes(e.resourceType ?? 'document')
    && e.statusCode !== undefined && e.statusCode >= 200 && e.statusCode < 400);
  const textBefore = obs.textDigestBeforeLastAction();
  const redrew = async () => {
    if (answered.length === 0 || textBefore === undefined) return false;
    const now = await textDigest(page);
    return now !== undefined && now !== textBefore;
  };

  // Polled on the three signals the page itself carries; the redraw is asked about once,
  // afterwards, because it costs a page evaluation and only matters when the others are silent.
  const settled = (s: FormSignals) =>
    s.invalidFields.length === 0 && s.errorTexts.length === 0
    && (s.successTexts.length > 0 || !s.formVisible || movedOn());
  const result = await poll(timeoutMs, () => signals(page, form), settled);
  const drewSomethingNew = settled(result) ? false : await redrew();
  const accepted = (s: FormSignals) =>
    s.invalidFields.length === 0 && s.errorTexts.length === 0
    && (s.successTexts.length > 0 || !s.formVisible || movedOn() || drewSomethingNew);

  await obs.settle();
  const crashed = serverErrorsSince(obs.network().slice(obs.networkMarkAtLastNavigation()));
  if (crashed.length > 0) {
    const disclosed = await disclosedOnThePage(page);
    throw new OracleError(`Expected the submission to be accepted, but the server failed: `
      + `${crashed[0]!.method} ${crashed[0]!.url} returned HTTP ${crashed[0]!.statusCode}`
      + `${disclosed ? ` ${disclosed}` : ''}.`);
  }
  if (accepted(result)) return;

  // The application refused because this identity may not do this at all.
  //
  // A test that asks "is a valid submission accepted?" has a premise: that the signed-in
  // identity is allowed to make it. When the page answers that they are not, the premise
  // fails and the question is unanswerable — the application is enforcing a permission,
  // which is the opposite of misbehaving. Measured on this project's own freight lab: 258
  // of 971 reported failures were this, a quarter of everything the run said was wrong,
  // each one reading as the application failing to accept a valid submission.
  //
  // The diagnosis layer already knew these were not application defects and titled them
  // accordingly; the verdict did not follow, so they were counted as failures anyway. The
  // reason names what to do about it, because the fix is a more capable identity and not
  // a change to the application.
  const refusal = result.errorTexts.find(text => readsAsPermissionRefusal(text));
  if (refusal !== undefined) {
    throw new InconclusiveError(
      'Not evaluated: this test asks whether a valid submission is accepted, and the '
      + `application answered "${collapse(refusal.slice(0, 200))}" — the signed-in identity `
      + 'is not permitted to make this submission, so whether a permitted one would be '
      + 'accepted is not something this run observed. Sign in as an identity that holds the '
      + 'permission, or scope generation to what this one can do.');
  }

  // The application refused and said why, and what it said is a rule this suite did not
  // know about.
  //
  // The submission was built to satisfy every rule the form declares: required, type,
  // length, range, step, pattern, the options a select offers. A refusal naming something
  // else — a balance, a uniqueness, a workflow precondition, an ordering between two
  // fields — is the application enforcing a rule that is nowhere in its markup, and the
  // suite's own data not satisfying it. The application is behaving correctly.
  //
  // Measured on this project's own freight lab: 249 of 971 reported failures, a quarter of
  // the run, every one of them the application being right. "The claim cannot exceed the
  // declared value of £7,609.52." "Only 757 outstanding on PO-2026-801." "The code AB is
  // already in use." "4 mandatory check(s) are not complete."
  //
  // So the step reaches no conclusion and quotes what the application said, because that
  // sentence is the useful output: it is this form's unmodelled rule in the application's
  // own words, which is a coverage gap worth reading and not a defect worth filing.
  //
  // A refusal with nothing said stays a failure, and that is the line. An application that
  // discards a submission in silence, or redraws a dead end with no complaint, has a
  // defect and nothing here softens it — in the measured run not one of the 249 was that
  // shape, and the oracle's "silently discards" tests depend on it.
  const stated = result.errorTexts.find(text => text.trim().length > 0);
  if (stated !== undefined) {
    throw new InconclusiveError(
      'Not evaluated: this submission satisfied every rule the form declares, and the '
      + `application refused it saying "${collapse(stated.slice(0, 200))}". That is a rule `
      + 'this suite does not model — it is not in the markup — so the application enforcing '
      + 'it is correct behaviour and nothing here establishes whether a submission that did '
      + 'satisfy it would be accepted. Treat the quoted sentence as a rule worth covering.');
  }

  throw new OracleError(`Expected the submission to be accepted, but ${describe(result)}`
    + `${before === undefined ? '' : `; the route did not change from ${routeOf(before)}`}`
    + `; ${answered.length === 0
      ? 'no request the application answered left the page'
      : 'the page did not redraw in answer to it'}.`);
}

/**
 * A cheap stand-in for "what the page is showing".
 *
 * The visible text, not the markup: a re-render that produces identical text has shown the
 * user nothing new, and an attribute changing under the hood is not feedback. Length and a
 * rolling hash are enough to tell "changed" from "did not", which is the only question
 * asked of it.
 */
export async function textDigest(page: Page): Promise<string | undefined> {
  return page.evaluate(() => {
    const text = document.body?.innerText ?? '';
    let hash = 0;
    for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
    return `${text.length}:${hash}`;
  }).catch(() => undefined);
}

/**
 * Is this the same screen, ignoring the parts of a URL that do not name one?
 *
 * The fragment is excluded because a hash is how one kind of client-side router names a
 * screen and how another names a position on the current one; comparing the path and the
 * query catches the first, and the second is not a submission being accepted. The query
 * IS compared, because `?q=cardiology` is a different screen from `?q=` to every user who
 * has ever used a search form.
 */
export function sameScreen(a: string, b: string): boolean {
  try {
    const left = new URL(a);
    const right = new URL(b);
    return left.origin === right.origin && left.pathname === right.pathname
      && left.search === right.search;
  } catch {
    return a === b;
  }
}

export function routeOf(url: string): string {
  try { const parsed = new URL(url); return `${parsed.pathname}${parsed.search}`; } catch { return url; }
}

interface FieldState { found: boolean; indicated: boolean; associated: boolean; detail: string }

async function fieldState(field: Locator): Promise<FieldState> {
  return field.first().evaluate((el: Element) => {
    const control = el as HTMLInputElement;
    const visible = (node: Element) => {
      if ((node as HTMLElement).closest('[hidden]')) return false;
      const style = getComputedStyle(node);
      return style.display !== 'none' && style.visibility !== 'hidden' && node.getBoundingClientRect().height > 0;
    };
    const form = control.form;
    const nativeActive = Boolean(form && !form.noValidate);
    const nativeInvalid = nativeActive && typeof control.checkValidity === 'function' && !control.validity.valid;
    const group = control.type === 'radio' ? control.closest('fieldset') : null;
    const ariaInvalid = control.getAttribute('aria-invalid') === 'true' || group?.getAttribute('aria-invalid') === 'true';
    const referenced = [control.getAttribute('aria-describedby'), control.getAttribute('aria-errormessage'),
      group?.getAttribute('aria-describedby')]
      .filter(Boolean).join(' ').split(/\s+/).filter(Boolean)
      .map(id => document.getElementById(id))
      .filter((node): node is HTMLElement => node !== null && visible(node) && (node.textContent ?? '').trim().length > 0);
    // The nearest container holding only this control, for an error printed next to it.
    let container: Element | null = control.parentElement;
    while (container && container.querySelectorAll('input:not([type=radio]), select, textarea').length <= 1 && container.parentElement
      && container.parentElement.querySelectorAll('input:not([type=radio]), select, textarea').length <= 1) {
      container = container.parentElement;
    }
    const nearby = container
      ? Array.from(container.querySelectorAll('[class*="error"], [id$="-error"], [role="alert"]'))
          .filter(node => visible(node) && (node.textContent ?? '').trim().length > 0)
      : [];
    const indicated = ariaInvalid || nativeInvalid || nearby.length > 0;
    const associated = (ariaInvalid && referenced.length > 0) || nativeInvalid;
    const detail = [
      ariaInvalid ? 'aria-invalid="true"' : 'no aria-invalid',
      referenced.length ? `described by "${(referenced[0]!.textContent ?? '').trim().slice(0, 80)}"` : 'no error referenced by aria-describedby',
      nativeInvalid ? `browser validation: "${control.validationMessage}"` : '',
      nearby.length ? `message beside it: "${(nearby[0]!.textContent ?? '').trim().slice(0, 80)}"` : ''
    ].filter(Boolean).join(', ');
    return { found: true, indicated, associated, detail };
  });
}

export async function assertFieldInvalid(page: Page, field: Locator, timeoutMs: number): Promise<void> {
  await settlePage(page);
  const state = await poll(timeoutMs, () => fieldState(field), s => s.indicated);
  if (!state.indicated) throw new OracleError(`Expected this field to be reported invalid, but nothing marks it: ${state.detail}.`);
}

export async function assertFieldValid(page: Page, field: Locator, timeoutMs: number): Promise<void> {
  await settlePage(page);
  const state = await poll(timeoutMs, () => fieldState(field), s => !s.indicated);
  if (state.indicated) throw new OracleError(`Expected this field to no longer be reported invalid, but it still is: ${state.detail}.`);
}

/** The error is tied to the field programmatically, so assistive technology announces it. */
export async function assertErrorAssociated(page: Page, field: Locator, timeoutMs: number): Promise<void> {
  await settlePage(page);
  const state = await poll(timeoutMs, () => fieldState(field), s => s.associated);
  if (!state.associated) {
    throw new OracleError(state.indicated
      ? `The field shows an error, but assistive technology would not announce it with the field: ${state.detail}.`
      : `Expected an error programmatically associated with this field, but there is none: ${state.detail}.`);
  }
}

export async function assertFocused(field: Locator, timeoutMs: number): Promise<void> {
  const focused = await poll(timeoutMs, () => field.first().evaluate((el: Element) => document.activeElement === el), v => v);
  if (!focused) {
    const active = await field.page().evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return 'nothing';
      return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${(el as HTMLInputElement).name ? `[name=${(el as HTMLInputElement).name}]` : ''}`;
    });
    throw new OracleError(`Expected this field to have keyboard focus, but focus is on ${active}.`);
  }
}

/**
 * Tab reaches this field next among the form's fields, passing over any buttons, links or
 * switches that sit between them.
 *
 * IdentitySense's settings screen has a "Face Match Auto-Pass" switch and a "More info" button
 * between its threshold fields. The check demanded that one Tab move from one field straight to
 * the next, found focus on the button, and reported a keyboard defect for focus behaving exactly
 * as it should. A control between two fields is part of the page; another *field* reached first,
 * or the field never reached, is the defect.
 */
export const TAB_PASSES = 8;
export async function assertFocusReaches(field: Locator, timeoutMs: number): Promise<void> {
  const page = field.page();
  const isTarget = () => field.first().evaluate((el: Element) => document.activeElement === el).catch(() => false);
  const describeActive = () => page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return { kind: 'nothing', field: false, name: 'nothing' };
    const tag = el.tagName.toLowerCase();
    const type = ((el as HTMLInputElement).type ?? '').toLowerCase();
    const role = (el.getAttribute('role') ?? '').toLowerCase();
    // What may sit between two fields: something pressed or toggled rather than typed into.
    const between = tag === 'button' || tag === 'a' || tag === 'summary'
      || ['button', 'submit', 'reset', 'checkbox', 'radio', 'image'].includes(type)
      || ['button', 'switch', 'link', 'tab', 'checkbox', 'radio', 'menuitem'].includes(role);
    const typed = !between && (tag === 'input' || tag === 'select' || tag === 'textarea'
      || el.isContentEditable || ['textbox', 'combobox', 'slider', 'spinbutton', 'searchbox'].includes(role));
    const label = el.getAttribute('aria-label') ?? (el as HTMLInputElement).labels?.[0]?.textContent?.trim()
      ?? (el as HTMLInputElement).name ?? el.textContent?.trim().slice(0, 40) ?? '';
    return { kind: tag, field: typed, name: `${tag}${el.id ? `#${el.id}` : ''}${label ? ` "${label}"` : ''}` };
  });

  if (await poll(Math.min(timeoutMs, 1_000), isTarget, v => v)) return;
  const passed: string[] = [];
  for (let press = 0; press < TAB_PASSES; press++) {
    const active = await describeActive();
    if (active.field) {
      throw new OracleError(`Expected Tab to reach this field next, but it reached another field first: ${active.name}.`);
    }
    passed.push(active.name);
    await page.keyboard.press('Tab');
    if (await poll(300, isTarget, v => v)) return;
  }
  throw new OracleError(`Expected Tab to reach this field, but ${TAB_PASSES} more presses did not get there `
    + `(it passed ${passed.slice(0, 4).join(', ')}${passed.length > 4 ? ', …' : ''}).`);
}

const STACK_TRACE = [
  /\bat [\w$.<>]+ \([^)]*:\d+:\d+\)/, /Traceback \(most recent call last\)/, /SQLSTATE\[/i, /You have an error in your SQL syntax/i,
  /\bORA-\d{5}\b/, /System\.\w+Exception/, /NullReferenceException/, /Stack ?trace:/i, /Fatal error: Uncaught/
];

/**
 * What the error page gave away, named in the failure that reports the error.
 *
 * `assertNoServerError` already looks for a stack trace or a SQL error on the page, and it is
 * in every suite that submits. The trouble is ordering: when a submission crashes the server,
 * the acceptance oracle fails first and the test stops there, so the step that would have
 * read the disclosure never runs. On the banking lab that meant the report said "returned
 * HTTP 500" and never that the page carried `at NorthwindOrm.coerce … at
 * PaymentRepository.debit` — a reader was told the endpoint is broken and not what it leaked,
 * which is a separate and more serious finding.
 *
 * The page is already in hand, so this costs one evaluation and adds the evidence to the
 * failure that is being raised anyway.
 */
async function disclosedOnThePage(page: Page): Promise<string | null> {
  const body = await page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
  const leaked = STACK_TRACE.find(pattern => pattern.test(body));
  if (!leaked) return null;
  const line = body.split('\n').map(l => l.trim()).find(l => leaked.test(l));
  return line ? `and the error page shows internal detail: "${line.slice(0, 160)}"` : 'and the error page shows internal detail';
}

/** No server error, no uncaught script error, no stack trace or SQL error shown to the user. */
export async function assertNoServerError(page: Page, obs: Observations): Promise<void> {
  await settlePage(page);
  await obs.settle();
  const problems: string[] = [];
  const crashed = serverErrorsSince(obs.network());
  if (crashed.length > 0) problems.push(`${plural(crashed.length, 'request')} failed on the server, first ${crashed[0]!.method} ${crashed[0]!.url} → HTTP ${crashed[0]!.statusCode}`);
  const uncaught = obs.console().filter(e => e.level === 'pageerror');
  if (uncaught.length > 0) problems.push(`uncaught script error: ${uncaught[0]!.message.slice(0, 160)}`);
  const body = await page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
  const leaked = STACK_TRACE.find(pattern => pattern.test(body));
  if (leaked) problems.push(`the page shows internal error detail matching ${leaked}`);
  if (problems.length > 0) throw new OracleError(`Expected the application to handle this without an error, but ${problems.join('; ')}.`);
}

interface RequestExpectation {
  method?: string;
  urlContains?: string;
  minCount?: number;
  maxCount?: number;
  /** Status classes or codes, e.g. ["2xx", "3xx"] or [201]. */
  statusIn?: (string | number)[];
  maxDurationMs?: number;
  bodyContains?: string;
  /**
   * FUN-024: a value typed into a field that was then hidden again. No matching request
   * should carry it, in its body or its address (a GET form sends its fields there).
   *
   * A request that does carry it is not yet a defect: a form that only hides a field still
   * sends it, and a server that discards answers to questions that no longer apply is
   * correct. So the record the application moved to is read back. It showing the value is the
   * defect; it showing `keptValues` (the form's other values) without this one is the server
   * discarding it, a pass; anything else is reported as not evaluated, saying what was sent.
   */
  bodyLacks?: string;
  keptValues?: { label: string; value: string }[];
  /**
   * How many requests the test was *trying* to cause, as opposed to how many it will allow.
   *
   * The two are different questions and conflating them is how the duplicate-submission test
   * came to pass on an application that books twice. It presses submit twice and asserts at
   * most one submission reaches the server. When the page's own script disables the button
   * after the first press, one request goes out, `maxCount: 1` is satisfied, and the test
   * passes — having established that the *browser* prevented the second submission, which is
   * not what it claims. The server's handler was never asked the question.
   *
   * With this set, fewer requests than the test tried to cause means its premise did not
   * hold, and it reports inconclusive with the reason rather than a pass. Counted before the
   * `countUnrefusedOnly` filter, because a second submission the server refused is still a
   * second submission that reached it — that is the application working, and the point.
   */
  premiseMinCount?: number;
  /**
   * Which requests to count. "navigation" (default): since the test's last navigate step.
   * "test": the whole test. "submission": since the last step that acted, which is the only
   * one of the three that means "what this submission sent".
   */
  scope?: 'navigation' | 'test' | 'submission';
  /** Count only requests the server did not refuse: no 4xx or 5xx answer. A request that
   *  never got an answer (aborted by a second submission) is counted, because the server may
   *  still have acted on it. Used for duplicate submission, where a second request the
   *  server refused is not a second transaction. */
  countUnrefusedOnly?: boolean;
  /** Count only requests the server answered without refusing. A request that never got an
   *  answer is left out: used after a submission made with the network down, which never
   *  reached the server, so that "exactly one" counts the records the server could have made. */
  countAnsweredOnly?: boolean;
}

/**
 * Whether a request went to the expected address. The expectation comes from the API
 * inventory, which stores addresses normalised — lower case, with ids as `{id}` — so a
 * literal, case-sensitive "contains" missed a login posted to /IDSenseAPI/… when the
 * inventory said /idsenseapi/…, and reported a working form as broken.
 */
export function urlMatches(url: string, expected: string): boolean {
  const actual = url.toLowerCase();
  const wanted = expected.toLowerCase();
  if (!wanted.includes('{')) return actual.includes(wanted);
  const pattern = wanted.split(/\{[^}]+\}/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/?#]+');
  return new RegExp(pattern).test(actual);
}

const statusMatches = (code: number | undefined, accepted: (string | number)[]) =>
  code !== undefined && accepted.some(a => typeof a === 'number' ? a === code : new RegExp(`^${String(a).replace(/x/g, '\\d')}$`).test(String(code)));

/** Counts the requests the page sent, and checks their status, timing and payload. */
export async function assertRequests(page: Page, value: string | undefined, obs: Observations): Promise<void> {
  let expectation: RequestExpectation;
  try { expectation = JSON.parse(value ?? '{}') as RequestExpectation; } catch { throw new OracleError('assertRequests needs a JSON description of the requests it expects.'); }
  await settlePage(page);
  await obs.settle();
  const events = expectation.scope === 'test'
    ? obs.network()
    : obs.network().slice(expectation.scope === 'submission'
        ? obs.networkMarkBeforeLastAction()
        : obs.networkMarkAtLastNavigation());
  const matching = events.filter(e =>
    (!expectation.method || e.method.toUpperCase() === expectation.method.toUpperCase())
    && (!expectation.urlContains || urlMatches(e.url, expectation.urlContains))
    && ['document', 'xhr', 'fetch', undefined].includes(e.resourceType)
    && (!expectation.countUnrefusedOnly || e.statusCode === undefined || e.statusCode < 400)
    && (!expectation.countAnsweredOnly || (e.statusCode !== undefined && e.statusCode < 400)));
  /**
   * The phrase naming what was counted, agreeing with the number in front of it.
   *
   * This is the one that reached the dashboard as "expected at least 1 GET request(s)".
   * Each message puts its own number in front of the phrase, so the agreement is worked out
   * per message rather than fixed once here.
   */
  const whatFor = (count: number) =>
    `${expectation.method ?? 'any'} `
    + `${word(count, expectation.countUnrefusedOnly || expectation.countAnsweredOnly ? 'submission' : 'request')}`
    + `${expectation.urlContains ? ` to "${expectation.urlContains}"` : ''}`
    + `${expectation.countUnrefusedOnly ? ' the server did not refuse' : ''}`
    + `${expectation.countAnsweredOnly ? ' the server answered and accepted' : ''}`;

  // Did the test manage to do the thing it is judging? Asked before anything is judged,
  // because a verdict on an attempt that did not happen is not a verdict.
  if (expectation.premiseMinCount !== undefined) {
    const attempted = events.filter(e =>
      (!expectation.method || e.method.toUpperCase() === expectation.method.toUpperCase())
      && (!expectation.urlContains || urlMatches(e.url, expectation.urlContains))
      && ['document', 'xhr', 'fetch', undefined].includes(e.resourceType));

    if (attempted.length < expectation.premiseMinCount) {
      // One reached and the page stopped the rest. Ask the server directly, which is what
      // this used to tell the reader to go and do.
      if (attempted.length >= 1 && obs.replaySubmission) {
        const verdict = await judgeResubmission(page, obs, expectation);
        if (verdict === 'refused') return;
      }
      throw new InconclusiveError(
        `Not evaluated: this test needed ${plural(expectation.premiseMinCount, 'request')} to reach the `
        + `server to judge what the server does with them, and ${attempted.length} did. The page `
        + 'prevented the rest in the browser, which is worth having and is not the same thing: '
        + 'anything that is not this browser can still send them. Ask the endpoint directly to '
        + 'find out what the handler does.');
    }
  }

  const problems: string[] = [];
  if (expectation.minCount !== undefined && matching.length < expectation.minCount) {
    // Name what was sent instead, so a reader can tell "nothing was sent" from "it went
    // somewhere else" without opening the trace.
    const sent = events.filter(e => ['document', 'xhr', 'fetch'].includes(e.resourceType ?? '') && e.method !== 'GET').slice(0, 3)
      .map(e => `${e.method} ${e.url}${e.statusCode === undefined ? '' : ` → ${e.statusCode}`}`);
    problems.push(`expected at least ${expectation.minCount} ${whatFor(expectation.minCount)} but saw ${matching.length}${sent.length ? ` (sent instead: ${sent.join('; ')})` : ' (no submission was sent at all)'}`);
  }
  if (expectation.maxCount !== undefined && matching.length > expectation.maxCount) problems.push(`expected at most ${expectation.maxCount} ${whatFor(expectation.maxCount)} but saw ${matching.length}`);
  const answered = matching.filter(e => e.statusCode !== undefined);
  if (expectation.statusIn && answered.some(e => !statusMatches(e.statusCode, expectation.statusIn!))) {
    const wrong = answered.find(e => !statusMatches(e.statusCode, expectation.statusIn!))!;
    problems.push(`expected status ${expectation.statusIn.join('/')} but ${wrong.method} ${wrong.url} returned ${wrong.statusCode}`);
  }
  if (expectation.maxDurationMs !== undefined) {
    const slow = answered.filter(e => e.durationMs > expectation.maxDurationMs!);
    if (slow.length > 0) problems.push(`expected a response within ${expectation.maxDurationMs} ms but ${slow[0]!.method} ${slow[0]!.url} took ${slow[0]!.durationMs} ms`);
  }
  if (expectation.bodyContains !== undefined && !matching.some(e => decodeBody(e.requestBodyExcerpt).includes(expectation.bodyContains!))) {
    problems.push(`expected a ${whatFor(1)} carrying "${expectation.bodyContains}" but none did`);
  }
  if (problems.length > 0) throw new OracleError(problems.join('; ') + '.');
  if (expectation.bodyLacks !== undefined) await judgeHiddenValue(page, obs, expectation.bodyLacks, expectation.keptValues ?? [], matching);
}

async function judgeHiddenValue(
  page: Page, obs: Observations, value: string, kept: { label: string; value: string }[],
  matching: ReturnType<Observations['network']>
): Promise<void> {
  const address = (url: string) => { try { return decodeURIComponent(url.replace(/\+/g, ' ')); } catch { return url; } };
  const carrying = matching.find(e => decodeBody(e.requestBodyExcerpt).includes(value) || address(e.url).includes(value));
  if (!carrying) {
    if (matching.some(e => (e.requestBodyExcerpt?.length ?? 0) >= REQUEST_BODY_EXCERPT_LIMIT)) {
      throw new InconclusiveError(
        `Not evaluated: the submission's body is longer than the ${REQUEST_BODY_EXCERPT_LIMIT} characters recorded of it, `
        + `so that "${value}" is not in it cannot be established from what was kept.`);
    }
    return;
  }
  const sent = `${carrying.method} ${routeOf(carrying.url)} carried "${value}", typed into the field before it was hidden again`;
  const from = obs.urlBeforeLastAction();
  const landed = page.url();
  if (from === undefined || sameScreen(from, landed)) {
    throw new InconclusiveError(`Not evaluated: ${sent}. A form that only hides a field still sends it, and the server may discard it; `
      + `the application stayed on ${routeOf(landed)}, so whether the record kept the value cannot be read. Check the saved record by hand.`);
  }
  await page.goto(landed, { waitUntil: 'domcontentloaded' });
  const flat = foldForComparison(await page.evaluate(() => document.body?.innerText ?? '').catch(() => ''));
  if (flat.includes(foldForComparison(value))) {
    throw new OracleError(`${sent}, and the record the application moved to, ${routeOf(landed)}, shows it: an answer to a question `
      + 'that no longer applied was stored with the record.');
  }
  const shown = kept.filter(v => v.value.trim() !== '' && flat.includes(foldForComparison(v.value)));
  if (shown.length > 0) return; // the record is on screen and the server dropped the hidden answer
  throw new InconclusiveError(`Not evaluated: ${sent}. ${routeOf(landed)} shows none of what was submitted, so it is a confirmation `
    + 'rather than the record, and whether the server kept the hidden value cannot be read from it. Check the saved record by hand.');
}

/** How much of a request body the evidence collector keeps (evidence-collector.ts). */
const REQUEST_BODY_EXCERPT_LIMIT = 8000;

/**
 * References an answer names: letters then digits, the shape a payment, order or booking
 * reference takes — NW100001, ORD-2291, pmt-14. Read from visible text only, so a token in a
 * hidden input or a script is never one. Amounts, dates and clock times carry no letters and
 * are not references.
 */
export function referencesIn(text: string): string[] {
  const visible = text
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  return [...new Set(visible.match(/\b[A-Za-z]{1,6}[-_]?\d{3,}\b/g) ?? [])];
}

/** The letters a reference starts with, so a new value is compared with its own kind. */
const referenceKind = (reference: string) => (/^[A-Za-z]+/.exec(reference)?.[0] ?? '').toUpperCase();

/**
 * What the server does with a submission it has already received, asked directly.
 *
 * The page stopped the second press — its own script disabled the button, or the first
 * submission navigated away — so the server was never asked. Sending the same request again
 * asks it, and the three answers are kept apart:
 *
 * - refused (4xx): the handler recognises a repeat. That is the property, observed.
 * - accepted, and the answer names a reference of the same kind the first answer carried with
 *   a new value: a second record was made. The defect, with both references as evidence.
 * - accepted with nothing new to read: no verdict. A sign-in accepted twice is the
 *   application working, and an answer that names nothing cannot say whether a second record
 *   exists.
 */
async function judgeResubmission(page: Page, obs: Observations, expectation: RequestExpectation): Promise<'refused' | 'unseen'> {
  const replayed = await obs.replaySubmission!((method, url) =>
    (!expectation.method || method.toUpperCase() === expectation.method.toUpperCase())
    && (!expectation.urlContains || urlMatches(url, expectation.urlContains)));
  if (!replayed) return 'unseen';
  if (replayed.status >= 400 && replayed.status < 500) return 'refused';
  if (replayed.status >= 400) return 'unseen';

  const firstText = await page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
  const first = referencesIn(firstText);
  const kinds = new Set(first.map(referenceKind).filter(kind => kind.length > 0));
  const fresh = referencesIn(replayed.body)
    .filter(reference => !first.includes(reference) && kinds.has(referenceKind(reference)));
  if (fresh.length === 0) return 'unseen';

  const earlier = first.filter(reference => referenceKind(reference) === referenceKind(fresh[0]!));
  throw new OracleError(
    `The page stopped the second press in the browser, but the server accepted the same `
    + `submission when it was resubmitted (HTTP ${replayed.status}) and answered with a new `
    + `reference, ${fresh[0]}, where the first answer carried ${earlier[0]}. A duplicate `
    + 'submission is made into a second record: nothing in the handler recognises a repeat, so '
    + 'a retry, a back-button resubmit or any client that is not this browser does it twice.');
}

function decodeBody(body: string | undefined): string {
  if (!body) return '';
  try { return `${body}\n${decodeURIComponent(body.replace(/\+/g, ' '))}`; } catch { return body; }
}

export async function assertLoadTimeUnder(page: Page, value: string | undefined, inAppNavigationMs?: number): Promise<void> {
  const budget = Number(value);
  if (!Number.isFinite(budget) || budget <= 0) throw new OracleError('assertLoadTimeUnder needs a budget in milliseconds.');
  // Reached from inside the application (its session does not survive a page load), so
  // the browser has no new navigation timing: the time from asking for the page to the
  // page settling is the load time a user sees.
  if (inAppNavigationMs !== undefined) {
    if (inAppNavigationMs > budget) throw new OracleError(`Expected the page to load within ${budget} ms but it took ${inAppNavigationMs} ms (opened from inside the application).`);
    return;
  }
  await page.waitForLoadState('load', { timeout: Math.max(budget * 3, 10_000) }).catch(() => undefined);
  const measured = await page.evaluate(() => {
    const entry = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (!entry) return null;
    return Math.round(entry.loadEventEnd > 0 ? entry.loadEventEnd : entry.domContentLoadedEventEnd);
  });
  if (measured === null) throw new OracleError('The browser recorded no navigation timing for this page, so its load time could not be measured.');
  if (measured > budget) throw new OracleError(`Expected the page to load within ${budget} ms but it took ${measured} ms.`);
}

/** A marker element typed into a field must never come back as a live element. */
export async function assertNoMarkupInjection(page: Page, marker: string | undefined): Promise<void> {
  const tag = (marker ?? '').trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]*-[a-z0-9-]+$/.test(tag)) throw new OracleError('assertNoMarkupInjection needs a custom-element tag name as its marker.');
  await settlePage(page);
  const count = await page.evaluate((name: string) => document.getElementsByTagName(name).length, tag);
  if (count > 0) throw new OracleError(`Input was written back into the page as live markup: `
    + `${count} <${tag}> ${word(count, 'element')} ${count === 1 ? 'exists' : 'exist'}. `
    + 'The application does not encode what it reflects.');
}

export async function assertValueLength(field: Locator, value: string | undefined): Promise<void> {
  const match = /^(<=|>=|==|<|>)?\s*(\d+)$/.exec((value ?? '').trim());
  if (!match) throw new OracleError('assertValueLength needs a comparison such as "<=20".');
  const [, op = '==', raw] = match;
  const limit = Number(raw);
  const length = (await field.first().inputValue()).length;
  const ok = op === '<=' ? length <= limit : op === '>=' ? length >= limit : op === '<' ? length < limit : op === '>' ? length > limit : length === limit;
  if (!ok) throw new OracleError(`Expected the value's length to be ${op} ${limit}, but it holds ${length} characters.`);
}

export async function assertNoHorizontalScroll(page: Page): Promise<void> {
  await settlePage(page);
  // Whether a person can actually scroll sideways, not how wide the content is: decoration
  // a site clips with overflow-x: hidden is wider than the viewport but cannot be reached,
  // and reporting it sent developers after a layout that was fine.
  const result = await page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    const viewport = document.documentElement.clientWidth || window.innerWidth;
    // The window scrolls sideways unless the page tells it not to: html's overflow-x, or
    // body's when html leaves it visible (CSS hands body's value to the window then).
    // Hidden and clip stop a person scrolling; a script still could, so measuring with
    // scrollTo would be wrong.
    const htmlOverflow = getComputedStyle(document.documentElement).overflowX;
    const windowOverflow = htmlOverflow !== 'visible' ? htmlOverflow : getComputedStyle(document.body).overflowX;
    const overflow = Math.max(0, root.scrollWidth - viewport);
    const reachable = windowOverflow === 'hidden' || windowOverflow === 'clip' ? 0 : overflow;
    if (reachable <= 1) return { reachable, viewport, culprit: null as string | null, right: 0 };

    // The element that sticks out furthest and is not itself inside something that clips.
    const clips = (el: Element | null): boolean => {
      for (let node = el?.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
        const overflow = getComputedStyle(node).overflowX;
        if (overflow === 'hidden' || overflow === 'clip' || overflow === 'auto' || overflow === 'scroll') return true;
      }
      return false;
    };
    let culprit: Element | null = null;
    let right = 0;
    for (const el of Array.from(document.body.querySelectorAll('*')).slice(0, 5000)) {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.right <= viewport + 1 || clips(el)) continue;
      // Document order visits an element before its children, so on a tie the outermost
      // element — the one with the fixed width — is kept, not the input inside it.
      if (box.right > right + 0.5) { culprit = el; right = box.right; }
    }
    const describe = (el: Element) => {
      const id = el.id ? `#${el.id}` : '';
      const classes = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3).map(c => `.${c}`).join('') : '';
      return `${el.tagName.toLowerCase()}${id}${classes}`;
    };
    return { reachable, viewport, culprit: culprit ? describe(culprit) : null, right: Math.round(right + window.scrollX) };
  });
  if (result.reachable > 1) {
    throw new OracleError(`The page can be scrolled sideways by ${Math.round(result.reachable)}px in a ${result.viewport}px-wide window`
      + (result.culprit ? `; the element reaching furthest is ${result.culprit}, whose right edge is at ${result.right}px.` : '.'));
  }
}

// ---- Generated upload files -------------------------------------------------

const PNG_HEADER = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex');

/** Writes the file a `fixture:<ext>:<bytes>` upload asks for, and returns its path. */
export async function materialiseFixture(spec: string, workDir: string): Promise<string> {
  // An optional name=<url-encoded file name> asks for the file to carry that name (FUN-065).
  const match = /^fixture:([a-z0-9]{1,8}):(\d{1,9})(:disguised|:sideways)?(?::name=([^:/\\]{1,600}))?$/.exec(spec);
  if (!match) throw new OracleError(`"${spec}" is not an upload fixture; expected fixture:<extension>:<bytes>.`);
  const extension = match[1]!;
  const size = Math.min(Number(match[2]), 20 * 1024 * 1024);
  const disguised = match[3] === ':disguised';
  const sideways = match[3] === ':sideways';
  // A disguised file starts as a Windows program does, whatever its name says.
  const header = disguised ? Buffer.from('MZ\x90\x00\x03\x00\x00\x00', 'latin1')
    : extension === 'png' ? PNG_HEADER : extension === 'pdf' ? Buffer.from('%PDF-1.4\n') : Buffer.alloc(0);
  const body = Buffer.alloc(Math.max(0, size - header.length), extension === 'txt' || extension === 'csv' ? 0x61 : 0x20);
  // The name stays inside the work directory: no separators, and never "." or "..".
  const decoded = match[4] !== undefined ? decodeURIComponent(match[4]).replace(/[/\\\0]/g, '_') : undefined;
  const named = decoded === undefined ? undefined : /^\.*$/.test(decoded) ? `qanxt-${decoded}` : decoded;
  const path = join(workDir, named ?? (sideways ? `qanxt-photo-sideways.${extension}` : `qanxt-fixture-${size}${disguised ? '-disguised' : ''}.${extension}`));
  await writeFile(path, sideways ? SIDEWAYS_PHOTO : size === 0 ? Buffer.alloc(0) : Buffer.concat([header, body]).subarray(0, Math.max(size, header.length)));
  return path;
}

/**
 * What to hand setInputFiles for a file on disk. A path whose file name is not plain ASCII is
 * accepted by Playwright and attaches nothing: the input stays empty, the form submits with no
 * file, and nothing says so. Such a file is sent as its bytes under its name instead.
 */
export async function inputFileFor(path: string): Promise<string | { name: string; mimeType: string; buffer: Buffer }> {
  const name = basename(path);
  if (/^[\x20-\x7e]*$/.test(name)) return path;
  return { name, mimeType: 'application/octet-stream', buffer: await readFile(path) };
}

/** What `assertServerEnforces` is asked to send, and what counts as the server refusing. */
export interface ServerEnforcementCheck {
  /** The form to serialise and send. Its own action, method and enctype are used. */
  form?: LocatorDescriptor;
  /** Values forced on top of whatever the live form carries. */
  overrides?: Record<string, string>;
  /** Fields left out of the submission altogether: a repeatable group's items, to send none. */
  omit?: string[];
  /** What the browser objected to, quoted back in the failure so a reader can see it. */
  rule?: string;
  /** Status codes that mean the server refused. Defaults to the 4xx range. */
  refusedStatuses?: number[];
  /** False where the browser was never asked: a stated rule or workflow sends its submission
   *  without first seeing the form refuse it, so the report must not say the browser did. */
  browserRefused?: boolean;
}

export interface SerialisedForm {
  action: string;
  method: string;
  enctype: string;
  fields: Array<[string, string]>;
  /** Named, enabled controls the form has, sent or not: an unticked box counts, a button does not. */
  namedControls: number;
}

/**
 * Asks whether the server enforces the rule the browser enforces.
 *
 * This is the check that separates a form from the thing behind it. A rule implemented in
 * the browser alone holds for exactly as long as everybody uses a browser, which is to say
 * not at all: the endpoint is reachable with a terminal. So the same submission is sent
 * straight to the form's action, carrying the session's own cookies and no DOM, and the
 * only question asked is whether it was refused.
 *
 * The step is meaningless alone and the designer never emits it alone. It follows a step
 * that has already shown the browser refusing these exact values, because a server that
 * accepts a value nothing objects to is not a defect — it is an unconstrained field. Read
 * the pair together and a failure here says precisely one thing: the rule is enforced in
 * the browser and nowhere else.
 *
 * The submission is read off the live form rather than rebuilt from the plan, and that is
 * not a detail. A form usually carries fields the planner never modelled — an anti-forgery
 * token above all — and a request that omits one is refused for the wrong reason. That
 * refusal would read here as the server enforcing the rule, turning a real defect into a
 * pass, which is the one failure mode this check cannot be allowed to have. Serialising
 * what the browser would actually send is what makes a refusal mean what it says.
 *
 * A 5xx is reported separately from acceptance. Crashing on a value is a different defect
 * from storing it, and calling a crash "refused" would turn one bug into a pass.
 *
 * This step submits for real. On a form that changes data, an application that does have
 * the defect will write the record — that is what finding it means, and it is the same
 * exposure the engine's double-submit test already carries.
 */
/**
 * What the application did with a submission that was sent to it directly.
 *
 * Extracted so that the two callers who need this judgement share it rather than each reaching
 * their own. Telling a refusal from an acceptance took six defects to get right — a 302 back to
 * the posted path is a refusal, a 200 carrying the form again is a refusal, a 500 is neither —
 * and a second implementation of it would be wrong in a different way.
 */
export interface SubmissionVerdict {
  /** 'refused', 'accepted', or 'failed' for a 5xx, which is neither. */
  verdict: 'refused' | 'accepted' | 'failed';
  /** A sentence naming what happened, for the report either way. */
  detail: string;
  status: number;
  method: string;
  target: string;
}

/**
 * Sends a form's submission straight to its endpoint and says what came back.
 *
 * The context's cookies travel with it, so the request is made as the signed-in user and not as
 * an anonymous one. Redirects are not followed: a 302 is part of the answer.
 */
export async function submitDirectly(
  page: Page,
  check: ServerEnforcementCheck
): Promise<SubmissionVerdict> {
  const serialised = await serialiseForm(page, check.form);
  if (serialised === null) {
    throw new OracleError(
      'Could not read the form off the page to send it to the server. The form has to still '
      + 'be present for this check, which is what the preceding rejection step establishes.'
    );
  }

  const fields = new Map(serialised.fields);
  for (const [name, forced] of Object.entries(check.overrides ?? {})) fields.set(name, forced);
  for (const name of check.omit ?? []) fields.delete(name);
  // A form whose one field is left out or unticked (a consent box alone on its page) sends an
  // empty submission, and that empty submission is exactly the question. Refusing to send it
  // reported the check as failing, on a consent page the server does not enforce. Only a form
  // with no named control at all has nothing to ask.
  if (serialised.namedControls === 0) {
    throw new OracleError('The form carries no named fields, so there is no submission to send.');
  }

  const method = serialised.method.toUpperCase();
  const target = new URL(serialised.action, page.url()).toString();
  const browserAsked = check.browserRefused !== false;
  const rule = check.rule && browserAsked ? ` The browser refused it because ${check.rule}.` : '';
  const payload = Object.fromEntries(fields);

  let response;
  try {
    response = method === 'GET'
      ? await page.request.fetch(withQuery(target, payload), { method, maxRedirects: 0 })
      : await page.request.fetch(target, {
        method,
        maxRedirects: 0,
        ...(serialised.enctype === 'multipart/form-data' ? { multipart: payload } : { form: payload })
      });
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new OracleError(
      `Could not reach ${method} ${target} to see whether the server enforces the rule: ${why}`
    );
  }

  const status = response.status();
  const refusedExplicitly = check.refusedStatuses
    ? check.refusedStatuses.includes(status)
    : status >= 400 && status < 500;

  if (refusedExplicitly) {
    return { verdict: 'refused', status, method, target,
             detail: `${method} ${target} refused the submission with ${status}.` };
  }

  if (status >= 500) {
    const body = (await response.text().catch(() => '')).slice(0, 400);
    return {
      verdict: 'failed', status, method, target,
      detail: `${method} ${target} answered ${status} rather than refusing the submission.${rule} `
        + 'The server did not accept the value, but it did not reject it either — it failed on '
        + `it, which is its own defect.${body ? ` It replied: ${collapse(body)}` : ''}`
    };
  }

  // 2xx and 3xx both need looking at: plenty of applications answer an invalid form with
  // 200 and the form again, and a 302 back to the form itself is a refusal too.
  const body = await response.text().catch(() => '');
  const location = response.headers()['location'];

  if (firstComplaint(body)) {
    return { verdict: 'refused', status, method, target,
             detail: `${method} ${target} answered ${status} with the form and a complaint on it, `
               + 'which is a refusal.' };
  }
  if (location && sameRoute(location, method === 'GET' ? withQuery(target, payload) : target)) {
    return { verdict: 'refused', status, method, target,
             detail: `${method} ${target} answered ${status} and redirected back to the form it `
               + 'was posted to, which is a refusal.' };
  }

  return {
    verdict: 'accepted', status, method, target,
    detail: `${method} ${target} accepted the submission: it answered ${status}`
      + `${location ? ` and redirected to ${location}` : ''} with nothing that reads as a `
      + `rejection.${rule}`
      + (browserAsked ? ' The rule is enforced in the browser and not on the server, so anything that is not a browser can ignore it.' : '')
  };
}

export async function assertServerEnforces(page: Page, value: string | undefined): Promise<void> {
  let check: ServerEnforcementCheck;
  try {
    check = JSON.parse(value ?? '{}') as ServerEnforcementCheck;
  } catch {
    throw new OracleError('assertServerEnforces needs a JSON description of the submission to send.');
  }

  const outcome = await submitDirectly(page, check);
  if (outcome.verdict === 'refused') return;
  throw new OracleError(outcome.detail);
}


/**
 * Reads a form off the page the way the browser would submit it.
 *
 * Follows the HTML form-submission rules that matter here: disabled controls and unnamed
 * controls are not sent, an unchecked box is not sent, a checked box with no value is sent
 * as "on", a multi-select sends one entry per selection, and a file input cannot be
 * serialised from the DOM at all so its name is sent empty. Hidden inputs are included,
 * which is the whole reason for reading the live form.
 */
export async function serialiseForm(
  page: Page,
  descriptor: LocatorDescriptor | undefined
): Promise<SerialisedForm | null> {
  // Resolved through the platform's own locator grammar, not a raw CSS query. The designer
  // emits whichever strategy discovery chose for the form, which is a test id far more
  // often than a selector, and honouring only CSS meant silently serialising the first
  // form on the page instead of the one named — so on any page with two forms the wrong
  // submission was sent, and a wrong submission gets refused, which this check would have
  // read as the server enforcing the rule.
  const scope = descriptor === undefined ? page.locator('form').first() : buildLocator(page, descriptor);

  return await scope.evaluate((node) => {
    const form = node as HTMLFormElement;
    if (!form || form.tagName.toLowerCase() !== 'form') return null;

    const fields: Array<[string, string]> = [];
    let namedControls = 0;
    for (const control of Array.from(form.elements)) {
      const element = control as HTMLInputElement & { type: string; name: string; disabled: boolean };
      if (!element.name || element.disabled) continue;

      const type = (element.type ?? '').toLowerCase();
      if (type === 'submit' || type === 'button' || type === 'reset' || type === 'image') continue;
      namedControls++;

      if (type === 'checkbox' || type === 'radio') {
        if (element.checked) fields.push([element.name, element.value || 'on']);
        continue;
      }
      if (type === 'file') {
        // The bytes are not reachable from the DOM; the name is still sent.
        fields.push([element.name, '']);
        continue;
      }
      if (element.tagName.toLowerCase() === 'select') {
        const select = control as unknown as HTMLSelectElement;
        for (const option of Array.from(select.selectedOptions)) {
          fields.push([select.name, option.value]);
        }
        continue;
      }
      fields.push([element.name, element.value ?? '']);
    }

    return {
      action: form.getAttribute('action') || window.location.href,
      method: form.getAttribute('method') || 'post',
      enctype: form.getAttribute('enctype') || 'application/x-www-form-urlencoded',
      fields,
      namedControls
    };
  }).catch(() => null);
}

/** Appends the fields as a query string, for a form whose method is GET. */
function withQuery(target: string, fields: Record<string, string>): string {
  const url = new URL(target);
  for (const [name, value] of Object.entries(fields)) url.searchParams.set(name, value);
  return url.toString();
}

/**
 * The first thing in a response body that reads as the server objecting.
 *
 * Deliberately narrow. A body is only read as a refusal on wording a server uses to say
 * no, not on the mere presence of the word "error" somewhere in a page of markup — a page
 * with an empty error container would otherwise excuse every acceptance.
 */
export function firstComplaint(body: string): string | undefined {
  if (!body) return undefined;

  // A JSON error envelope: the shape most APIs answer a bad request with.
  const trimmed = body.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      for (const key of ['errors', 'error', 'message', 'detail', 'title', 'validationErrors']) {
        const found = parsed[key];
        if (typeof found === 'string' && found.trim()) return found.trim().slice(0, 200);
        if (found && typeof found === 'object' && Object.keys(found).length > 0) {
          return JSON.stringify(found).slice(0, 200);
        }
      }
    } catch {
      // Not JSON after all; fall through to the markup rules.
    }
  }

  // Markup: an element that carries a complaint, with text in it. The text requirement is
  // the whole point — an empty <div class="error"> is what a healthy page also contains.
  const patterns = [
    /<[^>]*(?:class|id)="[^"]*(?:error|invalid|danger|alert)[^"]*"[^>]*>\s*([^<\s][^<]{2,200}?)\s*</i,
    /<[^>]*role="alert"[^>]*>\s*([^<\s][^<]{2,200}?)\s*</i,
    /\baria-invalid="true"/i
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(body);
    if (match) return collapse(match[1] ?? 'a field marked invalid');
  }
  return undefined;
}

/** True when a redirect goes back where the submission came from, which is a refusal. */
export function sameRoute(location: string, target: string): boolean {
  try {
    const there = new URL(location, target);
    const here = new URL(target);
    // A journey's steps share one path and differ by the step they name: /loan?step=8
    // answering with /loan?step=9 has moved on, and reading that as "redirected back to the
    // form" called every accepted step a refusal.
    return there.pathname === here.pathname && stepsNamed(there) === stepsNamed(here);
  } catch {
    return false;
  }
}

/** The step-naming query values of an address, as `WizardChain.NamesAStep` reads them. */
function stepsNamed(url: URL): string {
  return [...url.searchParams]
    .filter(([name]) => /^(step|stage|phase|wizardstep|currentstep)$/.test(name.replace(/[^A-Za-z0-9]/g, '').toLowerCase()))
    .map(([name, value]) => `${name.toLowerCase()}=${value}`).sort().join('&');
}

export function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Looks for information carried by colour alone.
 *
 * axe-core does not report this. It checks that colours have enough contrast, which is a
 * different question from whether a colour is the only thing saying what a row is. A table
 * whose status column is a green, amber or red square with no text passes every contrast
 * rule and is unreadable to anyone who cannot distinguish them — about one man in twelve.
 *
 * The test that makes this reliable is variation down a column. A cell with no text and one
 * coloured mark could be a spacer, a bullet or a rule, and flagging it would bury the real
 * findings. The same column carrying two or more different colours across its rows is not
 * decoration: something is being said, and only the colour is saying it. So a column is
 * only reported when its no-text cells disagree about colour.
 *
 * A mark that carries its meaning in text as well is not reported, whether that text is an
 * accessible name, a title, alternative text, an SVG title or visually-hidden content —
 * those are the correct ways to do this and the check must not argue with them.
 */
export async function assertNotColourOnly(page: Page): Promise<void> {
  const findings = await page.evaluate(() => {
    /** Anything that conveys the mark's meaning other than its colour. */
    const hasTextualMeaning = (element: Element): boolean => {
      if ((element.textContent ?? '').trim() !== '') return true;
      for (const node of [element, ...Array.from(element.querySelectorAll('*'))]) {
        const name = node.getAttribute('aria-label') ?? node.getAttribute('title')
          ?? node.getAttribute('alt') ?? node.getAttribute('aria-labelledby');
        if (name && name.trim() !== '') return true;
        if (node.tagName.toLowerCase() === 'svg' && node.querySelector('title')) return true;
      }
      return false;
    };

    /** The colour a mark is drawn in, ignoring anything fully transparent. */
    const markColour = (element: Element): string | null => {
      for (const node of [element, ...Array.from(element.querySelectorAll('*'))]) {
        const style = window.getComputedStyle(node);
        for (const value of [style.backgroundColor, style.borderTopColor, style.color]) {
          if (!value) continue;
          if (value === 'transparent' || /rgba\(\s*0,\s*0,\s*0,\s*0\s*\)/.test(value)) continue;
          // A background the page already uses everywhere is not a mark.
          if (value === 'rgba(0, 0, 0, 0)') continue;
          if (style.backgroundColor === value) return value;
        }
      }
      return null;
    };

    const reports: Array<{ table: string; column: number; colours: string[]; header: string }> = [];

    document.querySelectorAll('table').forEach((table, tableIndex) => {
      const rows = Array.from(table.querySelectorAll('tbody tr, tr'));
      /** Column index → the distinct colours its text-free cells are drawn in. */
      const byColumn = new Map<number, Set<string>>();

      for (const row of rows) {
        Array.from(row.children).forEach((cell, column) => {
          const tag = cell.tagName.toLowerCase();
          if (tag !== 'td' && cell.getAttribute('role') !== 'cell'
            && cell.getAttribute('role') !== 'gridcell') return;
          if (hasTextualMeaning(cell)) return;
          if (cell.children.length === 0) return;   // a genuinely empty cell says nothing

          const colour = markColour(cell);
          if (colour === null) return;
          if (!byColumn.has(column)) byColumn.set(column, new Set());
          byColumn.get(column)!.add(colour);
        });
      }

      const headers = Array.from(table.querySelectorAll('thead th, tr:first-child th'))
        .map(cell => (cell.textContent ?? '').trim());

      for (const [column, colours] of byColumn) {
        // One colour is decoration. Two or more is data.
        if (colours.size < 2) continue;
        reports.push({
          table: table.getAttribute('id') ?? table.getAttribute('data-testid') ?? `table ${tableIndex + 1}`,
          column: column + 1,
          colours: Array.from(colours),
          header: headers[column] ?? ''
        });
      }
    });

    return reports;
  });

  if (findings.length === 0) return;

  const described = findings.map(finding =>
    `${finding.table}, column ${finding.column}${finding.header ? ` ("${finding.header}")` : ''} `
    + `uses ${finding.colours.length} colours (${finding.colours.join(', ')}) with no text in any of those cells`
  );

  throw new OracleError(
    `Information is carried by colour alone: ${described.join('; ')}. The cells differ only `
    + 'in colour, so what they say is unavailable to anyone who cannot tell those colours '
    + 'apart. Add text, an aria-label, a title or visually-hidden content to each mark.'
  );
}


/** What the designer asks the read-back oracle to look for. */
interface SavedValues {
  /**
   * The values the submission carried, with the field each came from.
   *
   * `control` is set where the screen being asked about carries the field itself, as a
   * wizard's next step does. It separates a loss from an abstention: a control standing
   * empty is the record with part of it gone, where a page with no such control may simply
   * not summarise anything. The saved-record read-back leaves it unset, because it asks
   * about a page it has not modelled.
   */
  values: { label: string; value: string; control?: LocatorDescriptor }[];
}

/**
 * Does the saved record read back?
 *
 * The one thing a QA engineer always does after saving — go and look at the record — and
 * the one thing this engine declared it could not do: "QA NXT has no access to the
 * application's database, and a stored record is only observable where the application
 * shows it back." That gap is right about the database and wrong about the page. An
 * application that follows a save with a redirect is showing the record back, by its own
 * choice, and the values it was given should be in what it shows.
 *
 * So: when the submission moved the user somewhere else, that somewhere else is opened
 * again from its address — a fresh request, not the response that was already on screen,
 * so a value echoed into a confirmation the server rendered once cannot stand in for a
 * value that was stored. Every value the submission carried is then looked for in the
 * page's text.
 *
 * When the submission did not move the user, the oracle says so and concludes nothing.
 * Where the record can be read back is not something that page states, and guessing at a
 * list page one directory up would report a paginated application for losing records it
 * has.
 *
 * Values are compared with whitespace collapsed and letter case ignored, because an
 * application is entitled to render "QA-NXT-7731" inside a table cell with padding around
 * it. Nothing else is normalised: a value shown in a different unit, rounded, or
 * reformatted is a different value, and the designer only sends values that should come
 * back exactly as they went in.
 */
export async function assertSavedValuesReadBack(
  page: Page,
  value: string | undefined,
  obs: Observations
): Promise<void> {
  let asked: SavedValues;
  try { asked = JSON.parse(value ?? '{}') as SavedValues; }
  catch { throw new OracleError('assertSavedValuesReadBack needs a JSON description of the values it should find.'); }

  const wanted = (asked.values ?? []).filter(v => typeof v.value === 'string' && v.value.trim() !== '');
  if (wanted.length === 0) {
    throw new OracleError('assertSavedValuesReadBack was given no values to look for.');
  }

  const from = obs.urlBeforeLastAction();
  const landed = page.url();
  if (from === undefined) {
    throw new InconclusiveError(
      'Not evaluated: nothing recorded where the submission was made from, so whether the '
      + 'application moved to the saved record could not be established.');
  }
  if (sameScreen(from, landed)) {
    throw new InconclusiveError(
      `Not evaluated: the application stayed on ${routeOf(landed)} after accepting the `
      + 'submission, so where the saved record can be read back is not something the page '
      + 'says. Open the record and check it by hand, or point an API test at the '
      + "application's read endpoint.");
  }

  await page.goto(landed, { waitUntil: 'domcontentloaded' });
  const shown = await page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
  const flat = foldForComparison(shown);

  const missing = wanted.filter(v => !flat.includes(foldForComparison(v.value)));
  if (missing.length === 0) return;

  // NEG-001: a value that comes back only in part was cut, not lost. A long distinctive
  // value whose first characters are on the page proves the page is showing the record even
  // when it is the only value asked about, so this is decided before the confirmation-page
  // abstention below.
  const garbled = missing
    .map(v => ({ v, at: encodingBreak(flat, foldForComparison(v.value)) }))
    .filter(g => g.at !== null);
  if (garbled.length > 0) {
    const named = garbled.map(g => `${g.v.label} (sent "${g.v.value}"; the page shows it intact up to "${g.at}" and different from there)`).join(', ');
    throw new OracleError(
      `The submission was accepted and the application moved to ${routeOf(landed)}, which shows ${named}. `
      + 'The value survived until its first character outside plain ASCII, so it was stored or shown in the wrong character encoding: '
      + 'names with accents, other scripts and emoji come back changed.');
  }

  const cut = missing
    .map(v => ({ v, kept: keptPrefix(flat, foldForComparison(v.value)) }))
    .filter(c => c.kept >= MIN_PREFIX_FOR_A_CUT);
  if (cut.length > 0) {
    const named = cut.map(c => `${c.v.label} (${c.v.value.length} characters sent, the first ${c.kept} shown)`).join(', ');
    throw new OracleError(
      `The submission was accepted and the application moved to ${routeOf(landed)}, which shows ${named}. `
      + 'The page is showing the saved record and the rest of the value is not on it: the value was cut short when it was stored or shown, '
      + 'although the form accepted all of it.');
  }

  // Nothing submitted is on the page. That is what a confirmation page looks like —
  // "Thank you, your reference is ABC-0001" — and a confirmation page is a correct way to
  // answer a save. It is also what a page that lost the whole record looks like, and the
  // two cannot be told apart from here, so nothing is claimed.
  //
  // This is the distinction the oracle turns on. Without it, every application that
  // answers a save with a thank-you page would be reported for losing data, which is the
  // single largest class of false finding this check could produce.
  if (missing.length === wanted.length) {
    throw new InconclusiveError(
      `Not evaluated: the submission was accepted and the application moved to `
      + `${routeOf(landed)}, which shows none of what was submitted — a confirmation page `
      + `rather than the record. Whether the record holds what was sent cannot be `
      + `established from it. Point an API test at the application's read endpoint, or `
      + 'check the record by hand.');
  }

  // Part of the submission is on the page and part is not, so the page is showing the
  // record back and the record is incomplete.
  const named = missing.map(v => `${v.label} (${v.value})`).join(', ');
  const found = wanted.filter(v => !missing.includes(v)).map(v => v.label).join(', ');
  throw new OracleError(
    `The submission was accepted and the application moved to ${routeOf(landed)}, which `
    + `shows ${found} back but not ${named}. The page is showing the saved record, so a `
    + `value missing from it was not saved.`);
}

/** How long a run of a value has to be on the page before a missing remainder reads as a cut.
 *  The designer's markers are "QANXT-", an eight-character hash and a separator, so sixteen is
 *  the marker and at least one character of what follows it. */
export const MIN_PREFIX_FOR_A_CUT = 16;

/** The length of the longest start of `value` that appears in `text`. */
export function keptPrefix(text: string, value: string): number {
  let lo = 0; let hi = value.length;
  // Present prefixes are closed downwards, so the longest one is found by halving.
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (text.includes(value.slice(0, mid))) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** Letter case ignored and runs of whitespace flattened, so a value in a padded table cell
 *  still matches the value that was typed. Nothing else is normalised. */
/**
 * Does this step of a wizard still hold what the earlier steps were told?
 *
 * The question no suite built from one screen can ask, and the one a wizard spread across
 * addresses gets wrong most often. A three-step payment flow keeps its part-finished state
 * on the server, and dropping one field of it breaks nothing visible: the step renders, the
 * form is valid, the submit works, and the customer confirms a payment with an amount they
 * never typed. Both labs have exactly this planted — the banking wizard empties the amount
 * captured in step two when the customer steps back, and the freight booking wizard empties
 * step two's dimensions.
 *
 * The three outcomes are the same as the saved-record read-back's, and for the same reason.
 * All the values present: the flow carried them. Some present and some missing: this screen
 * is showing what was entered and part of it is gone, which names the field. **None**
 * present: a step that summarises nothing is an ordinary and correct design — a bare
 * "Confirm payment" button is not a screen that lost the record — and the two cannot be
 * told apart from here, so nothing is claimed and the step reports no verdict.
 *
 * Unlike the read-back, this asks nothing about a submission and reloads nothing. The page
 * in front of it was reached by driving the wizard, and that is the state being questioned;
 * re-requesting the address would be a different question with a different answer.
 */
export async function assertStepCarriesAnswers(
  page: Page,
  value: string | undefined
): Promise<void> {
  let asked: SavedValues;
  try { asked = JSON.parse(value ?? '{}') as SavedValues; }
  catch { throw new OracleError('assertStepCarriesAnswers needs a JSON description of the values it should find.'); }

  const wanted = (asked.values ?? []).filter(v => typeof v.value === 'string' && v.value.trim() !== '');
  if (wanted.length === 0) {
    throw new OracleError('assertStepCarriesAnswers was given no values to look for.');
  }

  // The rendered text and every control's current value: a wizard shows what it carries
  // either as prose on a summary or as a filled-in field on the next step, and both count.
  const shown = await page.evaluate(() => {
    const text = document.body?.innerText ?? '';
    const values = Array.from(document.querySelectorAll('input, textarea, select'))
      .map(control => {
        const element = control as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
        if (element instanceof HTMLSelectElement) {
          return `${element.value} ${element.selectedOptions[0]?.textContent ?? ''}`;
        }
        return element.value ?? '';
      })
      .join('\n');
    return `${text}\n${values}`;
  }).catch(() => '');

  const flat = foldForComparison(shown);
  const missing = wanted.filter(v => !flat.includes(foldForComparison(v.value)));
  if (missing.length === 0) return;

  // A control for the field, standing empty, is a loss and not an abstention.
  //
  // The three-outcome rule exists for a *summary* screen: a page that shows none of what
  // was entered may simply not summarise anything, and that is a correct design. It is the
  // wrong reading for a step that carries the field itself. With one value asked about,
  // "lost it" and "shows nothing" are the same observation, so the banking wizard's
  // emptied amount — the defect this oracle was written for — came back as no verdict on a
  // screen whose own input was sitting there blank.
  //
  // So where the asked-about value names its control and that control resolves, the control
  // decides: holding the value is present, standing empty is gone. Only a value whose
  // control is not on this screen at all falls through to the ambiguity below.
  const emptied: typeof missing = [];
  const unmodelled: typeof missing = [];
  for (const value of missing) {
    if (!value.control) { unmodelled.push(value); continue; }
    const held = await buildLocator(page, value.control).first()
      .inputValue({ timeout: 2000 })
      .catch(() => null);
    if (held === null) unmodelled.push(value);
    else emptied.push(value);
  }

  if (emptied.length > 0) {
    const named = emptied.map(v => `${v.label} (${v.value})`).join(', ');
    throw new OracleError(
      `${routeOf(page.url())} was reached by completing the earlier steps and its own `
      + `${emptied.length === 1 ? 'field' : `${emptied.length} fields`} for ${named} `
      + `${emptied.length === 1 ? 'is' : 'are'} empty. The screen carries the control, so a `
      + 'value missing from it was dropped between the steps — and nothing on the page says so.');
  }

  if (missing.length === wanted.length) {
    throw new InconclusiveError(
      `Not evaluated: ${routeOf(page.url())} shows none of what the earlier steps were given `
      + `and carries no control for ${unmodelled.length === 1 ? 'it' : 'them'}, which is what a `
      + 'step that summarises nothing looks like as well as what a step that lost everything '
      + 'looks like. The two cannot be told apart from here. Check by hand whether this screen '
      + 'is meant to show the answers back.');
  }

  const named = missing.map(v => `${v.label} (${v.value})`).join(', ');
  const found = wanted.filter(v => !missing.includes(v)).map(v => v.label).join(', ');
  throw new OracleError(
    `${routeOf(page.url())} was reached by completing the earlier steps and shows ${found} `
    + `back but not ${named}. The screen is carrying the answers, so one missing from it was `
    + 'dropped between the steps — and nothing on the page says so.');
}

function foldForComparison(text: string): string {
  // NFC as well (DAT-002): "e" followed by a combining accent and "é" are the same text, and an
  // application that stores one and shows the other has kept the value, not changed it.
  return collapse(text).normalize('NFC').toLowerCase();
}

/**
 * DAT-002: a value that comes back intact up to its first character outside ASCII and different
 * from there on was stored or shown in the wrong encoding ("Zoë" as "ZoÃ«" or "Zo?"). Returns
 * that character when the page shows the ASCII start followed by something other than the rest.
 */
export function encodingBreak(page: string, value: string): string | null {
  const first = [...value].findIndex(ch => ch.codePointAt(0)! > 0x7f);
  if (first < 0) return null;
  const head = [...value].slice(0, first).join('');
  if (head.length < 8 || !page.includes(head)) return null;
  return [...value][first]!;
}

/**
 * NEG-031: what the application shows when its own back end fails a submission.
 *
 * The form's request is answered by the test instead of the server: a 500 with an error body,
 * or a dropped connection. Only requests the page makes itself (fetch or XHR, not GET) are
 * intercepted. A form that submits by a page load gets the browser's own error page, which
 * says nothing about the application, so that case returns `notAsked` rather than a verdict.
 *
 * The one outcome that is a defect: the page reports success, or leaves the form and shows no
 * error, when the save failed. Staying on the form, or showing an error, is a pass.
 */
export async function backendFailureHandled(
  page: Page, form: Locator, submit: Locator, mode: 'server-error' | 'network', timeoutMs: number
): Promise<{ notAsked?: string; failure?: string }> {
  let intercepted = 0;
  const handler = async (route: import('playwright').Route) => {
    const request = route.request();
    if (request.method() === 'GET' || !['fetch', 'xhr'].includes(request.resourceType())) return route.continue();
    intercepted++;
    if (mode === 'network') return route.abort('failed');
    return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Internal Server Error' }) });
  };
  await page.route('**/*', handler);
  try {
    await submit.first().click({ timeout: timeoutMs });
    await settlePage(page);
    const result = await poll(Math.min(timeoutMs, 4000), () => signals(page, form),
      s => s.successTexts.length > 0 || s.errorTexts.length > 0 || !s.formVisible);
    if (intercepted === 0) {
      return { notAsked: 'The form did not send its own request from the page (it submits by a page load, or sent nothing), '
        + 'so a failed answer is shown by the browser and says nothing about the application.' };
    }
    const what = mode === 'network' ? 'the connection dropped' : 'the server answered 500';
    if (result.successTexts.length > 0) {
      return { failure: `When ${what}, the page still said "${result.successTexts[0]}", so a save that failed was reported to the user as done.` };
    }
    if (!result.formVisible && result.errorTexts.length === 0) {
      return { failure: `When ${what}, the form went away and no error was shown, so the user is left believing the save worked.` };
    }
    return {};
  } finally {
    await page.unroute('**/*', handler).catch(() => {});
  }
}
