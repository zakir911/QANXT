/**
 * The security engine's request path.
 *
 * Every security request in QA NXT goes through `SecurityScanner.request`. There is no other
 * way to issue one, and that is the entire design: the scope guard is not a thing a check
 * remembers to call, it is a thing a check cannot avoid.
 *
 * The guard's logic lives in C# (`SecurityScopeGuard`) and is unit tested there. This is the
 * JavaScript side that the golden suites drive, and it implements the same ladder in the
 * same order so the two agree — with the ordering pinned by tests on both sides rather than
 * by hope.
 *
 * Rate limiting, concurrency and duration are enforced here rather than advised, because a
 * limit a caller can decline to observe is documentation.
 */
import { authHeaders, credentialFrom } from './credentials.mjs';
import { SECURITY_RISK, SECURITY_PROFILE, evaluateScope } from './scope-guard.mjs';
import { at } from './target-url.mjs';
import http from 'node:http';
import https from 'node:https';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Where a sign-in form is served, and where a JSON sign-in is answered.
 *
 * Module constants because the form list was copied into three methods and the JSON list
 * into one, and then only some of them were maintained. `signIn` grew the JSON list when a
 * bearer-token application could not be authenticated at all. `signInExchanges`, written
 * afterwards so the cookie check could judge what an authentication response sets, kept only
 * the form list.
 *
 * The cost landed on every client-rendered application. clinic-spa builds its sign-in form
 * in the browser, so there is no form in the served HTML to read; `signIn` authenticates
 * against it anyway through `/api/session`, and the authorization checks ran as that
 * identity. `signInExchanges` tried the eight form paths, found no form on any of them, and
 * returned nothing — so the cookie check reported "no sign-in form could be found to
 * authenticate against" about an application the same scan had signed in to seconds earlier,
 * and declined to judge a `clinic_session` cookie carrying HttpOnly and SameSite=Lax.
 *
 * One list used by every path is the fix. Four lists was the defect.
 */
const SIGN_IN_FORM_PATHS = [
  '/auth/sign-in', '/auth/login', '/login', '/sign-in', '/signin',
  '/account/login', '/users/sign_in', '/session/new'
];

const SIGN_IN_JSON_ENDPOINTS = [
  '/api/session', '/api/auth/token', '/api/auth/login',
  '/api/login', '/api/token', '/auth/token', '/oauth/token'
];

/**
 * Addresses worth *asking* whether they tell a signed-in reader from an anonymous one.
 *
 * Not addresses that are assumed to. Every caller fetches each one twice, with the session
 * and without, and keeps only an address that answers differently — so a 404, a redirect to
 * the same place either way, or a page that renders for anyone is discarded instead of
 * believed. That is what makes a convention safe to try here: the convention picks what to
 * look at, the observation decides what it means.
 *
 * The distinction matters because the opposite of this list was a real defect. The sign-out
 * check used to *assume* `GET /api/session` returning 200 meant a working session; on an
 * application without that address it reported "The session did not authenticate even before
 * sign-out (404)", which reads as a broken application and meant a guessed address. The fix
 * was to establish the witness, not to stop looking — and with the witness established,
 * having nowhere to look is its own failure: a scan whose mapped pages are all public-looking
 * reported "not testable" where one request settles it.
 *
 * Read-only addresses only. A sign-out path here would end the session before the check that
 * needs it could measure anything.
 */
/**
 * Addresses and methods worth *asking* whether they are an application's sign-out.
 *
 * Only ever asked. The caller accepts one solely because the response cleared the cookie the
 * identity authenticates with, which is the application declaring the session over; a
 * candidate that answers anything else is discarded. That is what separates this from the
 * guess it replaced: `DELETE /api/session` used to be sent unconditionally, so on an
 * application whose sign-out is `GET /sign-out` nothing had tried to end the session and the
 * token still working was reported as the flaw.
 *
 * The method matters as much as the path. A sign-out is a state change, and an application
 * that offers one as a link offers it as a GET, which is itself poor practice and still has
 * to be followed to answer this question.
 */
export const SIGN_OUT_PATHS = [
  { path: '/api/session', method: 'DELETE' },
  { path: '/api/auth/logout', method: 'POST' },
  { path: '/api/logout', method: 'POST' },
  { path: '/logout', method: 'POST' },
  { path: '/sign-out', method: 'POST' },
  { path: '/logout', method: 'GET' },
  { path: '/sign-out', method: 'GET' },
  { path: '/auth/logout', method: 'GET' }
];

export const SESSION_WITNESS_PATHS = [
  '/api/session', '/api/me', '/api/profile', '/api/user', '/api/account',
  '/account', '/profile', '/dashboard', '/home'
];

export class SecurityScanner {
  /**
   * @param {object} options
   * @param {object} options.scope     the security scope, already parsed
   * @param {string} options.profile   passive | standard | deep | regression
   * @param {object} options.context   production flags and caller permissions
   */
  constructor({ scope, profile = SECURITY_PROFILE.STANDARD, context = {}, clock = () => Date.now() }) {
    this.scope = scope;
    this.profile = profile;
    this.context = {
      isProductionEnvironment: false,
      productionTestingAuthorized: false,
      callerMayRunActiveScans: true,
      callerMayRunDestructiveScans: false,
      ...context
    };
    this.clock = clock;
    this.startedAt = clock();

    this.requestsIssued = 0;
    this.requestsBlocked = 0;
    this.blocked = [];
    this.exchanges = [];

    this._inFlight = 0;
    this._recentRequestTimes = [];
  }

  get elapsedMinutes() { return Math.floor((this.clock() - this.startedAt) / 60_000); }

  /** Requests issued in the last second, which is what the guard's rate check reads. */
  _requestsInLastSecond() {
    const cutoff = this.clock() - 1000;
    this._recentRequestTimes = this._recentRequestTimes.filter(t => t > cutoff);
    return this._recentRequestTimes.length;
  }

  /**
   * Decides whether one piece of work is in scope, and paces the scan to its own rate.
   *
   * The single place the guard is consulted. `request` calls it, and so does anything the
   * engine cannot perform itself — a page driven in a real browser, above all. Splitting the
   * decision from the doing is what keeps that possible without a second scope check living
   * somewhere else: two implementations of one control that drift are worse than one control,
   * because everybody believes the wrong half.
   *
   * Returns `{ allowed: false, decision }` rather than throwing, because a refusal is an
   * ordinary and expected outcome that a check needs to be able to report. A scan that
   * crashes when the scope says no cannot tell you what it did not do. A refusal is counted
   * and recorded here, so a caller that simply stops on `allowed: false` still leaves the
   * right trail.
   */
  async authorize({ url, method = 'GET', risk = SECURITY_RISK.PASSIVE, testId, isAuthentication = false }) {
    // Pace to the configured rate BEFORE asking the guard.
    //
    // This used to happen after, which made it useless: the guard's rate rung saw the
    // burst, refused the request, and the pacing that would have prevented the burst never
    // ran. A fifteen-request check came back as fifteen refusals, which in a report is
    // indistinguishable from an endpoint that was never reached. The limit is meant to
    // shape the scan, not abort it — so the scan waits for its own budget first, and the
    // guard's rate rung stays as a backstop for anything that reaches it another way.
    //
    // The wait is bounded by construction: the window is one second wide and decays on its
    // own, so this cannot spin for longer than that regardless of what the caller does.
    const perSecond = this.scope?.maxRequestsPerSecond ?? 0;
    if (perSecond > 0) {
      while (this._requestsInLastSecond() >= perSecond) await sleep(25);
    }

    const decision = evaluateScope(this.scope, {
      url, method, risk, profile: this.profile,
      environmentId: this.context.environmentId,
      // Carried, not inferred. Whether a request is this application's own sign-in is
      // something only the caller knows, and the production rung needs it: an environment's
      // owner may authorize authentication without authorizing writes. Defaults to false, so
      // a caller that says nothing gets the stricter answer.
      isAuthentication,
      isApiRequest: /\/api\//.test(url)
    }, {
      ...this.context,
      requestsInLastSecond: this._requestsInLastSecond(),
      requestsInFlight: this._inFlight,
      scanElapsedMinutes: this.elapsedMinutes
    });

    if (!decision.allowed) {
      this.requestsBlocked++;
      this.blocked.push({
        url, method, risk, testId,
        reason: decision.reason, explanation: decision.explanation,
        occurredAt: new Date().toISOString()
      });
      return { allowed: false, decision };
    }

    // The slot is taken here, in the same synchronous step as the check above. It used to be
    // taken by `request` once this returned, which is an await later: fifteen requests asked
    // for at once all read an empty window, all passed, and arrived at the server within 70ms
    // under a limit of five a second (TSC-028). Taken here, the next caller sees it.
    this._recentRequestTimes.push(this.clock());
    return { allowed: true, decision };
  }

  /**
   * Records work the caller performed under a decision <c>authorize</c> already granted.
   *
   * For anything this engine cannot do itself — driving a page in a real browser, most of
   * all. The alternative would be a second scope check living wherever the browser lives,
   * and two implementations of one control that drift are worse than one control, because
   * everybody believes the wrong half.
   *
   * Counts towards the same totals as a request the engine issued, because from the
   * application's side it was one: a page was fetched and something was sent to it.
   */
  record(exchange) {
    // Its place in the rate window was taken when `authorize` granted it.
    this.requestsIssued++;
    this.exchanges.push(exchange);
    return exchange;
  }

  /**
   * Issues one security request over HTTP, or refuses it.
   *
   * Every request the engine itself makes goes through here, and here goes through
   * `authorize`, which is what makes the scope guard mandatory rather than advisory.
   */
  async request({ url, method = 'GET', risk = SECURITY_RISK.PASSIVE, headers = {}, body, testId, as, note,
                  isAuthentication = false, binary = false }) {
    const { allowed, decision } = await this.authorize({ url, method, risk, testId, isAuthentication });
    if (!allowed) return { allowed: false, decision };

    this._inFlight++;
    this.requestsIssued++;

    try {
      const started = Date.now();
      let response;
      try {
        // fetch refuses TRACE and TRACK by specification, so those two go out as plain requests.
        response = /^(TRACE|TRACK)$/i.test(method) ? await rawRequest(url, method, headers) : await fetch(url, {
          method,
          headers,
          body: body === undefined ? undefined
            : typeof body === 'string' ? body : JSON.stringify(body),
          redirect: 'manual'
        });
      } catch (error) {
        // A transport failure is an observation, not a crash.
        //
        // A scan that throws on the first unreachable endpoint tells you nothing about the
        // two hundred it had not reached yet, and "the scan died" is indistinguishable in a
        // report from "the scan found nothing". This records what happened and lets the
        // check decide: for most checks an unreachable endpoint is simply not evidence of
        // anything, and for a few — an endpoint that was reachable a moment ago — it is.
        const failure = {
          method, url, as, note, testId,
          requestHeaders: headers, requestBody: body ?? null,
          status: 0, transportError: String(error?.cause?.code ?? error?.message ?? error),
          responseHeaders: {}, responseBody: null, responseText: '',
          durationMs: Date.now() - started
        };
        this.exchanges.push(failure);
        return { allowed: true, decision, ...failure, headers: new Headers() };
      }
      // A document or image is read as its bytes: decoding it as text would destroy it. The
      // exchange records its size, not its content, so evidence stays readable.
      const bytes = binary ? Buffer.from(await response.arrayBuffer()) : null;
      const text = bytes ? `[${bytes.length} bytes]` : await response.text();
      let parsed = null;
      if (!bytes) { try { parsed = text ? JSON.parse(text) : null; } catch { /* not json */ } }

      const exchange = {
        method, url, as, note, testId,
        requestHeaders: headers,
        requestBody: body ?? null,
        status: response.status,
        responseHeaders: Object.fromEntries(response.headers.entries()),
        responseBody: parsed ?? text,
        responseText: text,
        durationMs: Date.now() - started
      };
      this.exchanges.push(exchange);
      return { allowed: true, decision, ...exchange, headers: response.headers, ...(bytes ? { responseBytes: bytes } : {}) };
    } finally {
      this._inFlight--;
    }
  }

  /** Signs in as one of the lab's synthetic identities and returns a cookie header. */
  /**
   * Signs in as one identity, the way the application's own sign-in form says to.
   *
   * This used to POST JSON to a hard-coded `/api/session`, which meant identities could
   * only be established against an application that happened to expose exactly that
   * endpoint. Meridian Freight is an ordinary form-login application: the endpoint 404s,
   * all three identities failed, and every authorization check reported "an owning
   * identity is needed" — 66 of the 204 things that scan could not establish, including
   * the two planted authorization defects. A scanner that can only sign in to one
   * convention cannot test authorization on most web applications.
   *
   * So the form is read and submitted as written: its own action, its own method, its own
   * field names, and its hidden fields carried through — an anti-forgery token above all,
   * because a sign-in that omits one is refused and the refusal looks like bad
   * credentials. The JSON endpoint is still tried, last, for applications that do offer
   * it.
   */
  /**
   * Finds the application's sign-in form once and remembers it.
   *
   * Every check that submits credentials needs the same thing, and each used to hand-roll
   * a JSON POST to a guessed endpoint. Against a form-login application those requests are
   * refused before the sign-in logic ever sees them — Meridian Freight answers 403 to all
   * of them, from its anti-forgery guard — so a lockout check counted six refusals as six
   * un-throttled sign-in attempts and reported no lockout. The conclusion happened to be
   * right and the evidence was of a conversation that never took place.
   */
  async findSignInForm(baseUrl, options = {}) {
    this._signInForms ??= new Map();
    const cached = this._signInForms.get(baseUrl);
    if (cached !== undefined) return cached;

    const paths = [
      ...(options.signInPath ? [options.signInPath] : []),
      ...SIGN_IN_FORM_PATHS
    ];

    for (const path of dedupe(paths)) {
      const page = await this.request({
        url: at(baseUrl, `${path}`), method: 'GET', risk: SECURITY_RISK.PASSIVE,
        as: 'unauthenticated', testId: 'sign-in-form'
      });
      if (!page.allowed || typeof page.responseText !== 'string') continue;

      const form = readSignInForm(page.responseText, 'probe', 'probe');
      if (form === null) continue;

      const found = { ...form, page: path };
      this._signInForms.set(baseUrl, found);
      return found;
    }

    this._signInForms.set(baseUrl, null);
    return null;
  }

  /**
   * The application's own password-reset request form.
   *
   * Found rather than guessed, for the same reason the sign-out is: `/api/password-reset` is
   * one convention and a registry's is `POST /account/reset`, reached from a "Forgotten your
   * password?" link on the sign-in page. Guessing meant the reset flow — one of the few places
   * an unauthenticated stranger can make an application do something — went unexamined.
   *
   * The sign-in page is where the link lives on almost every application, so that is where
   * this looks, then the conventional addresses as a fallback. A form qualifies when its words
   * say reset or forgot and it takes one identity-shaped field and no password: a form with a
   * password field is a sign-in or a change-password, not a request for a reference.
   */
  async findPasswordResetForm(baseUrl, username) {
    const pages = [];
    const signIn = await this.findSignInForm(baseUrl);
    if (signIn !== null) {
      const page = await this.request({
        url: at(baseUrl, `${signIn.page}`), method: 'GET', risk: SECURITY_RISK.PASSIVE,
        as: 'unauthenticated', testId: 'reset-form-discovery',
        note: 'looking for the link to the application\'s own password-reset flow'
      });
      if (page.allowed && typeof page.responseText === 'string') {
        for (const match of page.responseText.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
          const attributes = attributesOf(match[1] ?? '');
          const href = attributes.href ?? '';
          if (href === '' || href.startsWith('#')) continue;
          const words = `${href} ${(match[2] ?? '').replace(/<[^>]*>/g, ' ')}`;
          if (!/\b(reset|forgot|forgotten|recover)/i.test(words)) continue;
          try { pages.push(new URL(href, at(baseUrl, `${signIn.page}`)).toString()); } catch { /* not an address */ }
        }
      }
    }

    for (const conventional of ['/account/reset', '/password-reset', '/forgot-password', '/api/password-reset']) {
      pages.push(at(baseUrl, `${conventional}`));
    }

    for (const url of dedupe(pages)) {
      const page = await this.request({
        url, method: 'GET', risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated',
        testId: 'reset-form-discovery', note: 'reading a candidate password-reset page'
      });
      if (!page.allowed || page.status >= 400 || typeof page.responseText !== 'string') continue;

      const form = readPasswordResetForm(page.responseText, url, username);
      if (form !== null) return form;
    }
    return null;
  }

  /**
   * The application's own sign-out, found the way its sign-in form is found.
   *
   * `checkSessionInvalidation` used to assume `DELETE /api/session`, which is one convention
   * among many, and probe `GET /api/session` to see whether the token still worked. On an
   * application with neither the probe answered 404 and the check reported "The session did
   * not authenticate even before sign-out (404)" — a sentence that reads as a broken session
   * and actually means the address was a guess. Measured on a registry whose sign-out is
   * `GET /sign-out`: the whole check stood down and a session that survives sign-out went
   * unexamined.
   *
   * The crawler already knows the answer. It refuses to follow a sign-out link while mapping
   * and records the address, saying in the log that "the security scan probes it deliberately"
   * — but those links are not passed to the scan, so the promise is not kept. Until they are,
   * this reads the application's own markup, which is the same principle the sign-in form
   * discovery works on: ask the application rather than guess at it.
   *
   * Returns null when nothing on a signed-in page says sign out, which is the honest answer
   * for an application that has no such control; the check then says so rather than probing a
   * convention and reporting what it finds.
   */
  async findSignOut(baseUrl, credential) {
    const headers = { ...authHeaders(credential) };
    for (const path of ['/', '']) {
      const page = await this.request({
        url: at(baseUrl, `${path}`), method: 'GET', risk: SECURITY_RISK.PASSIVE, headers,
        as: 'the signed-in caller', testId: 'sign-out-discovery',
        note: 'looking for the application\'s own sign-out rather than assuming one'
      });
      if (!page.allowed || typeof page.responseText !== 'string') continue;

      const found = readSignOut(page.responseText, at(baseUrl, `${path}`));
      if (found !== null) return found;
    }
    return null;
  }

  /**
   * Submits credentials the way the application's own form does, so the request reaches
   * the sign-in logic rather than an anti-forgery guard. Falls back to the JSON endpoint
   * for applications that offer one.
   */
  async submitSignIn(baseUrl, username, password, { as, testId, note, extraHeaders = {} } = {}) {
    const form = await this.findSignInForm(baseUrl);

    if (form !== null) {
      // The token is re-read each time: a one-shot token spent by the previous attempt
      // would make every later one a refusal rather than a failed sign-in.
      const fresh = await this.request({
        url: at(baseUrl, `${form.page}`), method: 'GET', risk: SECURITY_RISK.PASSIVE,
        as: as ?? 'unauthenticated', testId: testId ?? 'sign-in-form'
      });
      const current = typeof fresh.responseText === 'string'
        ? readSignInForm(fresh.responseText, username, password) ?? form
        : form;
      const fields = { ...current.fields };
      for (const [name, value] of Object.entries(form.fields)) {
        if (name in fields) continue;
        fields[name] = value;
      }
      // The identity and password fields were filled by readSignInForm above.
      return await this.request({
        url: new URL(current.action || form.page, at(baseUrl, `${form.page}`)).toString(),
        method: current.method,
        risk: SECURITY_RISK.ACTIVE,
        headers: { 'content-type': 'application/x-www-form-urlencoded', ...extraHeaders },
        body: new URLSearchParams(fields).toString(),
        as: as ?? username, testId: testId ?? 'sign-in', note
      });
    }

    // No form. Use what the owner declared, and only guess when they declared nothing.
    //
    // `/api/session` with `{username, password}` was the whole of this path, and it is a
    // guess twice over: the address and the field names. Measured on this project's own
    // token-api target, whose sign-in is `POST /api/auth/token`: six "failed sign-ins"
    // were six 404s, the control probe correctly spotted that no sign-in had taken place,
    // and the lockout check reported that it could conclude nothing — while the planted
    // defect, a sign-in that is never throttled, sat there untested.
    const declared = this.context.signIn;
    const usernameField = declared?.usernameField || 'username';
    const passwordField = declared?.passwordField || 'password';
    const credentials = { [usernameField]: username, [passwordField]: password };
    const asForm = declared?.contentType === 'form';

    return await this.request({
      url: declared?.endpoint ?? at(baseUrl, `/api/session`),
      method: declared?.method ?? 'POST',
      risk: SECURITY_RISK.ACTIVE,
      headers: {
        'content-type': asForm ? 'application/x-www-form-urlencoded' : 'application/json',
        ...extraHeaders
      },
      body: asForm ? new URLSearchParams(credentials).toString() : credentials,
      as: as ?? username, testId: testId ?? 'sign-in', note
    });
  }

  /**
   * Every distinct way the sign-in form will authenticate this identity, each as its own
   * exchange, for a check that has to judge what the *response* to signing in sets.
   *
   * ## Why a check cannot do this for itself
   *
   * The cookie check used to read the Set-Cookie headers of a passive GET of some page. A
   * page GET is close to the only request that does not issue a session cookie: the cookie
   * worth judging is minted by the authentication response, which that check never made. It
   * reported a clean result from having looked at the wrong exchange.
   *
   * And one exchange is not enough. A sign-in form offering "keep me signed in" has two
   * authentication paths, and they are often written by different people at different times —
   * which is how one of them ends up assembling its Set-Cookie header by hand and dropping
   * HttpOnly. Signing in once, the default way, cannot see it.
   *
   * Each optional control is exercised on its own rather than in combination: the
   * combinations are exponential and the finding is per branch, not per pairing.
   *
   * @param {string} baseUrl
   * @param {string} username
   * @param {string} password
   * @param {{maxOptions?: number, signInPath?: string}} [options]
   * @returns {Promise<{exchanges: Array<{label: string, control: string|null, result: object}>,
   *                    form: {action: string, method: string, options: Array<object>}|null}>}
   */
  async signInExchanges(baseUrl, username, password, options = {}) {
    const maxOptions = options.maxOptions ?? 3;
    const paths = [
      ...(options.signInPath ? [options.signInPath] : []),
      ...SIGN_IN_FORM_PATHS
    ];

    for (const path of dedupe(paths)) {
      const page = await this.request({
        url: at(baseUrl, `${path}`), method: 'GET', risk: SECURITY_RISK.PASSIVE,
        as: username, testId: 'sign-in'
      });
      if (!page.allowed || typeof page.responseBody !== 'string') continue;

      const form = readSignInForm(page.responseBody, username, password);
      if (form === null) continue;

      const action = new URL(form.action, at(baseUrl, `${path}`)).toString();
      const submit = async (extra, label, control) => {
        const result = await this.request({
          url: action, method: form.method,
          risk: SECURITY_RISK.STATE_CHANGING,
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ ...form.fields, ...extra }).toString(),
          as: username, testId: 'sign-in', note: label
        });
        return { label, control, result };
      };

      const exchanges = [await submit({}, 'the form as it stands', null)];

      // A fresh sign-in per option. Capped, because the number of exchanges a check may
      // make should not be decided by how many boxes somebody put on a login page.
      for (const option of (form.options ?? []).slice(0, maxOptions)) {
        exchanges.push(await submit(
          { [option.name]: option.value },
          `with "${option.name}" enabled`, option.name));
      }

      return { exchanges, form: { action: form.action, method: form.method, options: form.options ?? [] } };
    }

    // No form in the served HTML. That is not the same as no sign-in: a client-rendered
    // application builds its form in the browser, and answers credentials as JSON. `signIn`
    // has tried these endpoints since a bearer-token application could not be authenticated
    // at all; this method did not, so the cookie check could not reach any application of
    // that shape and said so in words that read as the application's fault rather than its
    // own.
    //
    // One exchange, and no optional controls to vary: a JSON endpoint has no checkboxes. So
    // this cannot see a "remember me" that downgrades a cookie, which is what the per-option
    // exchanges above are for, and the label says which sign-in was examined so that a clean
    // result is not read as more than it is.
    for (const endpoint of SIGN_IN_JSON_ENDPOINTS) {
      const result = await this.request({
        url: at(baseUrl, `${endpoint}`), method: 'POST', risk: SECURITY_RISK.STATE_CHANGING,
        headers: { 'content-type': 'application/json' },
        body: { username, password, email: username }, as: username, testId: 'sign-in'
      });
      if (!result.allowed || result.status >= 400) continue;
      // A 2xx that sets no cookie is still the authentication response, and the check's own
      // "signing in set no session cookie" is the right answer for it. Returning it is how
      // that answer becomes reachable at all.
      return {
        exchanges: [{ label: `through ${endpoint}, which answers credentials as JSON`,
                      control: null, result }],
        form: null
      };
    }

    return { exchanges: [], form: null };
  }

  async signIn(baseUrl, username, password = 'lab-password', options = {}) {
    // HTTP Basic first, because it is the one case where the application states the
    // answer. A 401 carrying WWW-Authenticate: Basic is the server saying what it wants,
    // and the same request with the header either succeeds or does not — there is nothing
    // to infer and no form to parse.
    //
    // Without this the engine could not sign in to an application behind a Basic
    // challenge at all: it looked for a sign-in form, found none on any of eight paths,
    // posted JSON to seven endpoints that all answered 401, and returned null. A scan of
    // such an application then reported every authorization and authentication check
    // inconclusive for want of an identity, with the credentials sitting unused in its
    // own configuration.
    const basic = await this.signInWithBasic(baseUrl, username, password);
    if (basic) return basic;

    const paths = [
      ...(options.signInPath ? [options.signInPath] : []),
      ...SIGN_IN_FORM_PATHS
    ];

    for (const path of dedupe(paths)) {
      const page = await this.request({
        url: at(baseUrl, `${path}`), method: 'GET', risk: SECURITY_RISK.PASSIVE,
        as: username, testId: 'sign-in'
      });
      if (!page.allowed || typeof page.responseBody !== 'string') continue;

      const form = readSignInForm(page.responseBody, username, password);
      if (form === null) continue;

      const submitted = await this.request({
        url: new URL(form.action, at(baseUrl, `${path}`)).toString(),
        method: form.method,
        risk: SECURITY_RISK.STATE_CHANGING,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form.fields).toString(),
        as: username, testId: 'sign-in',
        // Authentication with the credentials the caller configured, which is the one state
        // change a production environment's owner may authorize. Marked here and in the JSON
        // path below, and deliberately nowhere else. `submitSignIn` and `signInExchanges`
        // carry whatever a check hands them, and the lockout probe hands them wrong passwords
        // on purpose: a scan must never risk locking a real person out of a real system.
        isAuthentication: true
      });
      if (!submitted.allowed) continue;

      // Whatever credential came back: a Set-Cookie, or a token in the body. A sign-in
      // that answers 2xx or a redirect and hands one back worked; a form re-rendered with
      // an error hands back nothing, and that is a failure to report rather than an
      // identity to pretend we have.
      const credential = credentialFrom(submitted);
      if (credential && submitted.status < 400) {
        return {
          ...credential,
          body: submitted.responseBody,
          // The raw Set-Cookie strings, because `credentialFrom` keeps only the name=value
          // pair and a declared session lifetime lives in the attributes after it.
          setCookie: setCookieStringsFrom(submitted),
          csrf: await this.antiForgeryTokenFor(
            baseUrl, credential, submitted, path, options.tokenPages ?? [])
        };
      }
    }

    // Applications that answer a JSON sign-in rather than serving a form. The path is not
    // one convention either: a token endpoint is spelled a dozen ways and guessing only
    // /api/session is how the whole family of them went untested.
    for (const endpoint of SIGN_IN_JSON_ENDPOINTS) {
      const result = await this.request({
        url: at(baseUrl, `${endpoint}`), method: 'POST', risk: SECURITY_RISK.STATE_CHANGING,
        headers: { 'content-type': 'application/json' },
        body: { username, password, email: username }, as: username, testId: 'sign-in',
        isAuthentication: true
      });
      if (!result.allowed || result.status >= 400) continue;

      const credential = credentialFrom(result);
      if (credential) {
        return { ...credential, body: result.responseBody,
                 setCookie: setCookieStringsFrom(result),
                 csrf: readCsrf(result.responseBody) };
      }
    }
    return null;
  }


  /**
   * The anti-forgery token this session holds, read after signing in rather than before.
   *
   * It has to be after. The token on the sign-in page belongs to the session the caller had
   * *before* it signed in, and every framework that ties the token to the session issues a
   * different one once the session changes. Reading it off the sign-in form gives a value that
   * is syntactically a token and wrong, which is worse than none: the check would believe it
   * was sending the application's own request.
   *
   * A sign-in POST usually answers 302 with an empty body, so there is normally nothing to
   * read in it. So: the response itself where it carries one, then the page the redirect led
   * to, then the application's root. One extra request per identity, at most two.
   *
   * Three places are tried, in order: the sign-in response itself, the page it redirected to
   * and `/`, then the authenticated pages discovery mapped. That last one is not padding.
   * A landing page is very often a dashboard with no form on it, and the token lives on the
   * pages that carry the forms, one click away. With only the first two candidates this
   * returned null on a registry whose every form carries a token, and the write checks then
   * reported either nothing or, worse, a missing token on endpoints that enforce theirs.
   *
   * The risk this carries, which the landing-page read carried identically: a token tied to
   * one form rather than to the session is valid on the page it came from and wrong anywhere
   * else, and a wrong token is worse than none because the check believes it has one. Nothing
   * here can tell the two apart from outside, so the write checks are built to survive it —
   * each sends the application's own request shape and reads a refusal naming the token as a
   * measurement that did not happen rather than as the application behaving correctly.
   *
   * Returns null when nothing carries a token, which is the honest answer for an application
   * that has none — and the checks say what they are holding rather than assuming.
   */
  async antiForgeryTokenFor(baseUrl, credential, submitted, signInPath, mappedPages = []) {
    const fromResponse = readCsrf(submitted.responseBody);
    if (fromResponse !== null) return fromResponse;

    const headers = { ...authHeaders(credential) };
    const landedOn = String(
      submitted?.headers?.get?.('location') ?? submitted?.responseHeaders?.location ?? ''
    ).trim();

    const candidates = [];
    if (landedOn !== '') {
      try { candidates.push(new URL(landedOn, at(baseUrl, `${signInPath}`)).toString()); } catch { /* not an address */ }
    }
    candidates.push(at(baseUrl, '/'));

    // Bounded: six pages is enough to find a form on any application whose forms carry a
    // token, and an application with no token at all should not cost a GET per mapped page.
    for (const page of mappedPages.slice(0, 6)) {
      try { candidates.push(at(baseUrl, `${page}`)); } catch { /* not an address */ }
    }

    for (const url of dedupe(candidates)) {
      const page = await this.request({
        url, method: 'GET', risk: SECURITY_RISK.PASSIVE, headers,
        as: 'the signed-in caller', testId: 'sign-in',
        note: 'reading the anti-forgery token this session holds, which a state-changing '
          + 'check has to send for its control request to be the application\'s own'
      });
      if (!page.allowed) continue;
      const token = readCsrf(page.responseBody);
      if (token !== null) return token;
    }
    return null;
  }

  /**
   * Signs in with HTTP Basic, when that is what the application asks for.
   *
   * The challenge is established first rather than assumed: a Basic header sent to an
   * application that does not use Basic is ignored, and a 200 would then be read as a
   * successful sign-in that authenticates nothing — an identity that is not an identity,
   * which is worse than none, because every authorization comparison downstream would be
   * comparing two anonymous requests and finding them identical.
   *
   * @returns {Promise<{cookie: null, headers: object, body: unknown, csrf: null}|null>}
   */
  async signInWithBasic(baseUrl, username, password) {
    const challenge = await this.request({
      url: at(baseUrl, '/'), method: 'GET', risk: SECURITY_RISK.PASSIVE,
      as: username, testId: 'sign-in:basic-challenge'
    });
    if (!challenge.allowed) return null;

    const asks = String(challenge.responseHeaders?.['www-authenticate'] ?? '');
    if (challenge.status !== 401 || !/^\s*basic\b/i.test(asks)) return null;

    const headers = {
      authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
    };
    const signedIn = await this.request({
      url: at(baseUrl, '/'), method: 'GET', risk: SECURITY_RISK.PASSIVE,
      headers, as: username, testId: 'sign-in:basic'
    });
    if (!signedIn.allowed || signedIn.status === 401 || signedIn.status >= 500) return null;

    // Basic carries no CSRF token and no session: the header is the whole identity, and it
    // is re-sent on every request rather than exchanged for one.
    return { cookie: null, headers, body: signedIn.responseBody, csrf: null };
  }

  summary() {
    return {
      profile: this.profile,
      requestsIssued: this.requestsIssued,
      requestsBlocked: this.requestsBlocked,
      elapsedMinutes: this.elapsedMinutes,
      blocked: this.blocked
    };
  }
}

// ---------------------------------------------------------------------------
// Reading an application's own sign-in form
// ---------------------------------------------------------------------------

export const dedupe = (values) => [...new Set(values)];

const firstCookie = (headers) =>
  (headers?.getSetCookie?.() ?? [])[0]?.split(';')[0] ?? null;

/** Every Set-Cookie line a response carried, whole, attributes included. */
export function setCookieStringsFrom(response) {
  const fromHeaders = response?.headers?.getSetCookie?.();
  if (Array.isArray(fromHeaders) && fromHeaders.length > 0) return fromHeaders;
  const raw = response?.responseHeaders?.['set-cookie'];
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw !== '') return [raw];
  return [];
}

/** The same names the form extractor uses to decide a hidden field is an anti-forgery token. */
const CSRF_FIELD_NAME = /csrf|xsrf|_token|authenticity|requestverification|anti.?forgery/i;

/**
 * The anti-forgery token the application just handed us.
 *
 * This read a JSON field called `csrfToken` and nothing else, which means every application
 * that serves its token as a hidden input — every server-rendered application there is —
 * produced a session with no token at all.
 *
 * What that cost: the anti-forgery check's control request is the application's own request,
 * token included. With no token it is refused, and on an application that answers a refusal by
 * redirecting to the record rather than re-showing the form, it is refused *invisibly*. Both
 * arms are then refused identically, the check sees two identical answers and two identical
 * landing pages, and reports a missing anti-forgery token on an endpoint whose token it simply
 * never held. Ten findings on freight in one run, every one of them against an endpoint that
 * validates its token properly.
 *
 * So: a JSON field where there is one, and otherwise the value of a hidden input whose name
 * says it is the token, read out of whatever page the sign-in led to.
 */
const readCsrf = (body) => {
  if (body && typeof body === 'object') return body.csrfToken ?? null;
  if (typeof body !== 'string') return null;
  // Attribute order is not fixed, so the name and the value are matched in either order.
  const patterns = [
    /<input[^>]*\bname=["']([^"']+)["'][^>]*\bvalue=["']([^"']*)["'][^>]*>/gi,
    /<input[^>]*\bvalue=["']([^"']*)["'][^>]*\bname=["']([^"']+)["'][^>]*>/gi
  ];
  for (const [index, pattern] of patterns.entries()) {
    let match;
    while ((match = pattern.exec(body)) !== null) {
      const name = index === 0 ? match[1] : match[2];
      const value = index === 0 ? match[2] : match[1];
      if (CSRF_FIELD_NAME.test(name) && value !== '') return value;
    }
  }
  // A token an application publishes for its own scripts to read.
  const meta = body.match(/<meta[^>]*name=["'][^"']*csrf[^"']*["'][^>]*content=["']([^"']+)["']/i);
  return meta?.[1] ?? null;
};

/**
 * Finds the sign-in form in a page and fills it.
 *
 * A page is only treated as a sign-in page when it has a password input: that is what
 * distinguishes one from the dozen other forms an application serves, and guessing from the
 * URL alone put credentials into search boxes.
 *
 * Hidden fields are carried through unchanged. That is not a nicety — an application that
 * verifies an anti-forgery token refuses a submission without one, and the refusal is
 * indistinguishable from a wrong password, so the scan would report "could not sign in"
 * for an application whose credentials were perfectly good.
 */
/**
 * The sign-out control on a signed-in page, as the application draws it.
 *
 * A form first, because a sign-out that is a POST says so by being one, and a link second.
 * The words are matched on the accessible text and on the address, since either may carry
 * them: "Sign out", "Log out", `/logout`, `/auth/sign-out`.
 *
 * Returns `{ url, method }` resolved against the page it was found on, or null. A deliberately
 * small vocabulary: this decides what a state-changing request is aimed at, and a wrong guess
 * means the check signs something else out, or worse, acts on an unrelated address.
 */
const SIGN_OUT_WORDS = /\b(sign\s*out|signout|log\s*out|logout|sign\s*off|signoff)\b/i;

/**
 * A password-reset request form on a page, filled for one account.
 *
 * Qualifies on three things together: the words say reset or forgot, there is one
 * identity-shaped field, and there is no password field. The last is what separates a request
 * for a reference from a sign-in and from a change-password form, both of which sit on pages
 * whose words say the same thing.
 */
export function readPasswordResetForm(html, pageUrl, username) {
  const resolve = href => {
    try { return new URL(href, pageUrl).toString(); } catch { return null; }
  };

  for (const match of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const attributes = attributesOf(match[1] ?? '');
    const inner = match[2] ?? '';

    const controls = [...inner.matchAll(/<input\b([^>]*)>/gi)]
      .map(input => attributesOf(input[1] ?? ''))
      .filter(control => control.name);

    if (controls.some(c => (c.type ?? '').toLowerCase() === 'password')) continue;

    const words = `${attributes.action ?? ''} ${inner.replace(/<[^>]*>/g, ' ')} ${pageUrl}`;
    if (!/\b(reset|forgot|forgotten|recover)/i.test(words)) continue;

    const identity = controls.find(c =>
      /^(username|user|email|login|identifier|userid|user_name|account)$/i.test(c.name))
      ?? controls.find(c => !['hidden', 'checkbox', 'radio', 'submit', 'button'].includes((c.type ?? 'text').toLowerCase()));
    if (identity === undefined) continue;

    const fields = {};
    for (const control of controls) {
      const type = (control.type ?? 'text').toLowerCase();
      if (['submit', 'button', 'image', 'reset'].includes(type)) continue;
      fields[control.name] = control.value ?? '';
    }
    fields[identity.name] = username;

    const url = resolve(attributes.action || pageUrl);
    if (url === null) continue;
    return { url, method: (attributes.method ?? 'POST').toUpperCase(), fields };
  }
  return null;
}

export function readSignOut(html, pageUrl) {
  const resolve = href => {
    try { return new URL(href, pageUrl).toString(); } catch { return null; }
  };

  for (const match of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const attributes = attributesOf(match[1] ?? '');
    const inner = match[2] ?? '';
    const action = attributes.action ?? '';
    // The form's own text as well as its address: a sign-out form is often a bare button.
    const text = `${action} ${inner.replace(/<[^>]*>/g, ' ')}`;
    if (!SIGN_OUT_WORDS.test(text)) continue;
    const url = resolve(action || pageUrl);
    if (url === null) continue;
    return { url, method: (attributes.method ?? 'POST').toUpperCase() };
  }

  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attributes = attributesOf(match[1] ?? '');
    const href = attributes.href ?? '';
    if (href === '' || href.startsWith('#') || href.startsWith('javascript:')) continue;
    const label = (match[2] ?? '').replace(/<[^>]*>/g, ' ');
    if (!SIGN_OUT_WORDS.test(`${href} ${label} ${attributes['aria-label'] ?? ''}`)) continue;
    const url = resolve(href);
    if (url === null) continue;
    return { url, method: 'GET' };
  }

  return null;
}

export function readSignInForm(html, username, password) {
  // A form written inside a script is a template, not a form (defect 236). A client-rendered
  // application can ship its sign-in screen as a string its code inserts later, in the same
  // document as the shell, and reading it as markup posts credentials to the shell's own
  // address: every attempt answers 200 with the shell, which the lockout check would call six
  // failed sign-ins never throttled. Found while proving the same symptom on shift-roster,
  // whose cause there was different (its shell loads its code from a file, and the posting
  // address came from the declared sign-in); this is the inline-template shape of it, proved
  // against a server of its own in the tests. The sign-in such an application actually uses is
  // a request its code makes, which is the no-form path below.
  const rendered = String(html).replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
  for (const match of rendered.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const attributes = match[1] ?? '';
    const inner = match[2] ?? '';

    const controls = [...inner.matchAll(/<input\b([^>]*)>/gi)]
      .map(input => attributesOf(input[1] ?? ''))
      .filter(control => control.name);

    const passwordField = controls.find(c => (c.type ?? '').toLowerCase() === 'password');
    if (passwordField === undefined) continue;

    // The identity field: whatever text-like input is not the password. Named candidates
    // first, because a form may carry others.
    const named = controls.find(c =>
      /^(username|user|email|login|identifier|userid|user_name)$/i.test(c.name));
    const textLike = controls.find(c =>
      c !== passwordField && !['hidden', 'checkbox', 'radio', 'submit', 'button'].includes((c.type ?? 'text').toLowerCase()));
    const identityField = named ?? textLike;
    if (identityField === undefined) continue;

    const fields = {};
    const options = [];
    for (const control of controls) {
      const type = (control.type ?? 'text').toLowerCase();
      if (type === 'submit' || type === 'button' || type === 'image' || type === 'reset') continue;
      if (type === 'checkbox' || type === 'radio') {
        // A box the form ticks for you is part of how the form submits, so it belongs in the
        // default submission. Every checkbox used to be dropped here, which quietly signed in
        // differently from the form for any application that pre-ticks one.
        if ('checked' in control) {
          fields[control.name] = control.value || 'on';
          continue;
        }

        // An unticked box is left unticked, which is the right thing for signing in: a scan
        // should authenticate the way the form does, not the way it could be made to.
        //
        // It is reported rather than discarded, because an unticked box can be a second
        // authentication path. "Keep me signed in" is the common one, and the common bug is a
        // branch that assembles its own Set-Cookie and loses HttpOnly doing it. A check that
        // never ticks the box cannot see that cookie, and a check never told the box is there
        // cannot say what it did not look at.
        options.push({ name: control.name, value: control.value || 'on', type });
        continue;
      }
      fields[control.name] = control.value ?? '';
    }
    fields[identityField.name] = username;
    fields[passwordField.name] = password;

    const form = attributesOf(attributes);
    return {
      action: form.action || '',
      method: (form.method || 'post').toUpperCase() === 'GET' ? 'GET' : 'POST',
      fields,
      options
    };
  }
  return null;
}

/**
 * The attributes of one tag, as a plain object.
 *
 * Valueless attributes are included, with an empty string. HTML boolean attributes are
 * ordinarily written bare — `checked`, `required`, `disabled`, `readonly` — and a reader that
 * demands `name="value"` cannot see any of them. A pre-ticked checkbox then looked identical
 * to an unticked one.
 */
function attributesOf(source) {
  const found = {};
  for (const pair of source.matchAll(
    /([a-zA-Z-]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s">]+)))?/g)) {
    if (!pair[1]) continue;
    found[pair[1].toLowerCase()] = pair[3] ?? pair[4] ?? pair[5] ?? '';
  }
  return found;
}

/** A request fetch will not send, answered in the shape fetch answers: status, headers, text, arrayBuffer. */
function rawRequest(url, method, headers) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = (target.protocol === 'https:' ? https : http).request(target, { method, headers, timeout: 15000 }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        const h = new Headers();
        for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) h.set(k, Array.isArray(v) ? v.join(', ') : String(v));
        resolve({ status: res.statusCode ?? 0, headers: h, text: async () => body.toString('utf8'), arrayBuffer: async () => body });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}
