import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SecurityScanner, readSignOut } from '../src/engine.mjs';
import { checkSessionInvalidation } from '../src/checks-auth.mjs';

/**
 * Whether a token still works after sign-out.
 *
 * The check had `/api/session` written into it twice: as the address to probe and, with a
 * DELETE, as the way to sign out. On an application with neither, the probe answered 404 and
 * the check reported "The session did not authenticate even before sign-out (404)" — a
 * sentence that reads as a broken session and actually means the address was a guess. Measured
 * on a registry whose sign-out is `GET /sign-out`: the whole check stood down, and a session
 * that genuinely survived sign-out went unexamined.
 *
 * Two things were wrong and both are tested here. The address is now the application's own,
 * found in its markup; and a witness has to be shown session-sensitive before anything is
 * concluded from it, because a 200 from a public page used to read as a working session.
 *
 * Driven through a stub request function, so these are about the decision rather than any
 * application.
 */
function scannerThat(handler) {
  const scanner = new SecurityScanner({
    profile: 'standard',
    scope: {
      enabled: true, allowedDomains: ['host'], allowedApiDomains: ['host'],
      allowActiveTesting: true, allowDestructiveTesting: true,
      authorizationNote: 'A stub, for a unit test. No request leaves this process.'
    }
  });
  const sent = [];
  scanner.request = async (options) => {
    sent.push(options);
    return { allowed: true, responseHeaders: {}, ...handler(options) };
  };
  scanner.signIn = async () => ({ cookie: 'sid=abc', headers: { cookie: 'sid=abc' } });
  return { scanner, sent };
}

const signedIn = options => String(options.headers?.cookie ?? '').includes('sid=abc');

/** A registry whose sign-out is a GET link and whose session outlives it. */
function registry({ invalidates }) {
  let ended = false;
  return options => {
    const path = new URL(options.url).pathname;

    if (path === '/sign-out') { ended = true; return { status: 302, responseHeaders: { location: '/sign-in' } }; }

    if (path === '/' || path === '/students') {
      const live = signedIn(options) && !(invalidates && ended);
      return live
        ? { status: 200, responseText: '<h1>Students</h1><a href="/sign-out">Sign out</a>' + 'x'.repeat(400) }
        : { status: 302, responseHeaders: { location: '/sign-in' }, responseText: '' };
    }

    return { status: 404, responseText: 'not found' };
  };
}

test('the application\'s own sign-out is used, not a convention', async () => {
  const { scanner, sent } = scannerThat(registry({ invalidates: false }));
  const result = await checkSessionInvalidation(scanner, {
    baseUrl: 'http://host', probeCandidates: ['/students'],
    credentials: { username: 'u', password: 'p' }
  });

  // The defect is reported, which is the headline.
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].category, 'SessionNotInvalidatedOnLogout');
  assert.equal(result.findings[0].cwe, 'CWE-613');
  // The subject is the control that failed, not the page the replay was witnessed on. A
  // reader asks which control did not do its job, and the witness is how that was shown.
  assert.match(result.findings[0].endpoint, /\/sign-out$/);
  assert.equal(result.findings[0].httpMethod, 'GET');

  // And it signed out through /sign-out with a GET, rather than DELETE /api/session.
  const signOut = sent.find(o => o.url.endsWith('/sign-out'));
  assert.ok(signOut, 'the sign-out the page declares was requested');
  assert.equal(signOut.method, 'GET');
  assert.equal(sent.some(o => o.url.includes('/api/session')), false,
    'no conventional address was guessed at');
});

test('the sign-out is found on the page that renders, not on a root that redirects', async () => {
  // What failed live. `/` answers 302 to `/students` for a signed-in user, so its body is
  // empty and carries no navigation; the "Sign out" link is on the page it redirects to. The
  // witness page is already fetched and already proven to render signed in, so that is where
  // the control is read from.
  const { scanner, sent } = scannerThat(options => {
    const path = new URL(options.url).pathname;
    // Sign-out answers, and does nothing: the token keeps working, which is the defect.
    if (path === '/sign-out') return { status: 302, responseHeaders: { location: '/sign-in' } };
    if (path === '/') {
      // A redirect either way, and an empty body: nothing to find here.
      return signedIn(options)
        ? { status: 302, responseHeaders: { location: '/students' }, responseText: '' }
        : { status: 302, responseHeaders: { location: '/sign-in' }, responseText: '' };
    }
    if (path === '/students') {
      return signedIn(options)
        ? { status: 200, responseText: '<nav><a href="/students">Students</a>'
            + '<a href="/sign-out">Sign out</a></nav>' + 'z'.repeat(400) }
        : { status: 302, responseHeaders: { location: '/sign-in' }, responseText: '' };
    }
    return { status: 404, responseText: '' };
  });

  const result = await checkSessionInvalidation(scanner, {
    baseUrl: 'http://host', probeCandidates: ['/students'],
    credentials: { username: 'u', password: 'p' }
  });

  assert.equal(result.findings.length, 1, 'the surviving session is reported');
  assert.equal(result.findings[0].cwe, 'CWE-613');
  assert.ok(sent.some(o => o.url.endsWith('/sign-out')), 'the control on the inner page was used');
});

test('an application that does invalidate its session passes', async () => {
  // The other direction. Without this the check could report the defect unconditionally and
  // the test above would still pass.
  const { scanner } = scannerThat(registry({ invalidates: true }));
  const result = await checkSessionInvalidation(scanner, {
    baseUrl: 'http://host', probeCandidates: ['/students'],
    credentials: { username: 'u', password: 'p' }
  });

  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
  assert.match(result.detail, /stopped working/);
});

test('a witness that answers the same signed in or out is refused, not read as a pass', async () => {
  // The old probe treated a 200 as a working session, so a public page read as one — and
  // after sign-out it would have read as a session that survived. A page that cannot tell the
  // difference is now reported as not testable.
  const { scanner } = scannerThat(options => {
    const path = new URL(options.url).pathname;
    if (path === '/sign-out') return { status: 302, responseHeaders: { location: '/' } };
    return { status: 200, responseText: '<h1>Public</h1><a href="/sign-out">Sign out</a>' };
  });

  const result = await checkSessionInvalidation(scanner, {
    baseUrl: 'http://host', probeCandidates: ['/public'],
    credentials: { username: 'u', password: 'p' }
  });

  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /answered differently with and without a session/);
});

test('an application with no sign-out control is reported as such', async () => {
  const { scanner } = scannerThat(options => {
    const path = new URL(options.url).pathname;
    if (path === '/' || path === '/students') {
      return signedIn(options)
        ? { status: 200, responseText: '<h1>Students</h1><a href="/help">Help</a>' + 'y'.repeat(400) }
        : { status: 302, responseHeaders: { location: '/sign-in' }, responseText: '' };
    }
    return { status: 404, responseText: '' };
  });

  const result = await checkSessionInvalidation(scanner, {
    baseUrl: 'http://host', probeCandidates: ['/students'],
    credentials: { username: 'u', password: 'p' }
  });

  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /No sign-out control was found/);
});

test('the sign-out control is read from the markup, in either shape', () => {
  const page = 'http://host/students';
  assert.deepEqual(readSignOut('<a href="/sign-out">Sign out</a>', page),
    { url: 'http://host/sign-out', method: 'GET' });
  // A POST form whose action says nothing: the button's words carry it.
  assert.deepEqual(readSignOut('<form method="post" action="/session/end"><button>Log out</button></form>', page),
    { url: 'http://host/session/end', method: 'POST' });
  // A form is preferred over a link, because a sign-out that is a POST says so by being one.
  assert.equal(readSignOut(
    '<a href="/logout">Log out</a><form method="post" action="/signout"><button>Sign out</button></form>', page).method,
    'POST');
  assert.equal(readSignOut('<a href="/account">Account</a><a href="/help">Help</a>', page), null);
  // Not a sign-out: the word has to be there.
  assert.equal(readSignOut('<a href="/sign-in">Sign in</a>', page), null);
});

/**
 * Four more, for the half of this check that had nowhere to look.
 *
 * Measured on the authentication lab, whose sign-out is `DELETE /api/session` and whose only
 * HTML page is the sign-in form. The witness walk was handed one address, `/`, which that lab
 * serves identically to anyone — 200 and 560 bytes signed in or out — so the check reported
 * "none of the 1 address tried answered differently" and stood down. Then, once a witness was
 * found, there was still no sign-out: nothing draws that application's own, and guessing one
 * was refused on the grounds that a request to the wrong address leaves the token working,
 * which would be reported as the flaw.
 *
 * Both halves are now answered by observation rather than by convention or by giving up. A
 * witness is kept only if it answers differently; a sign-out candidate is kept only if the
 * application answers it by clearing the cookie the identity authenticates with. The tests
 * below hold each of those, in both directions.
 */

/** An API: sign-out is DELETE on the session, and nothing draws it anywhere. */
function api({ clearsOnSignOut, invalidates }) {
  let ended = false;
  return options => {
    const path = new URL(options.url).pathname;

    if (path === '/api/session' && options.method === 'DELETE') {
      ended = true;
      return clearsOnSignOut
        ? { status: 204, responseHeaders: { 'set-cookie': 'sid=; Path=/; Max-Age=0' }, responseText: '' }
        : { status: 200, responseText: '{"ok":true}' };
    }
    if (path === '/api/session') {
      const live = signedIn(options) && !(invalidates && ended);
      return live
        ? { status: 200, responseText: '{"user":{"id":"u"}}' }
        : { status: 401, responseText: '{"error":"unauthenticated"}' };
    }
    if (path === '/') return { status: 200, responseText: '<h1>API</h1><form action="/api/session"></form>' };
    return { status: 404, responseText: '' };
  };
}

test('a sign-out nothing draws is established by the cookie it clears', async () => {
  const { scanner, sent } = scannerThat(api({ clearsOnSignOut: true, invalidates: false }));
  const result = await checkSessionInvalidation(scanner, {
    baseUrl: 'http://host', credentials: { username: 'u', password: 'p' }
  });

  assert.equal(result.findings.length, 1, 'the surviving token is reported');
  assert.equal(result.findings[0].cwe, 'CWE-613');
  assert.match(result.findings[0].endpoint, /\/api\/session$/);
  assert.equal(result.findings[0].httpMethod, 'DELETE');

  const probe = sent.find(o => o.method === 'DELETE' && o.url.endsWith('/api/session'));
  assert.ok(probe, 'the candidate was asked');
});

test('a candidate that does not clear the cookie is not accepted as the sign-out', async () => {
  // The danger the old comment named, and the reason a guess was refused outright: a request
  // to an address that is not the sign-out leaves the token working, and "the token still
  // works" then means "nothing tried to end it". Reported as the flaw, that is a false
  // positive against an application that invalidates correctly. So an answer that does not
  // clear the cookie is not a sign-out, and the check says it had none.
  const { scanner } = scannerThat(api({ clearsOnSignOut: false, invalidates: false }));
  const result = await checkSessionInvalidation(scanner, {
    baseUrl: 'http://host', credentials: { username: 'u', password: 'p' }
  });

  assert.equal(result.findings.length, 0, 'nothing is reported on an unestablished sign-out');
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /none of the conventional addresses answered by clearing the sid cookie/);
});

test('an API that does invalidate its session passes', async () => {
  const { scanner } = scannerThat(api({ clearsOnSignOut: true, invalidates: true }));
  const result = await checkSessionInvalidation(scanner, {
    baseUrl: 'http://host', credentials: { username: 'u', password: 'p' }
  });

  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
  assert.match(result.detail, /stopped working/);
});

test('a bearer identity is not probed, because nothing could establish a sign-out', async () => {
  // A token carries no cookie, so no response can declare the session over. There is nothing
  // to establish, so the candidates are not sent at all rather than sent and guessed at.
  const { scanner, sent } = scannerThat(options => {
    const path = new URL(options.url).pathname;
    if (path === '/api/session') {
      return String(options.headers?.authorization ?? '') !== ''
        ? { status: 200, responseText: '{"user":{"id":"u"}}' }
        : { status: 401, responseText: '{}' };
    }
    return { status: 404, responseText: '' };
  });
  scanner.signIn = async () => ({ cookie: null, headers: { authorization: 'Bearer abc' } });

  const result = await checkSessionInvalidation(scanner, {
    baseUrl: 'http://host', credentials: { username: 'u', password: 'p' }
  });

  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /authenticates with a token rather than a cookie/);
  assert.equal(sent.some(o => o.method === 'DELETE' || o.method === 'POST'), false,
    'no state-changing request was sent on a guess');
});

test('the sign-out control is read from HTML even when a JSON endpoint is the witness', async () => {
  // Two needs, two pages. The crispest witness is the endpoint answering 200 against 401; the
  // sign-out control is only ever drawn on HTML. Reading the control off the witness alone
  // loses it the moment the endpoint wins the comparison.
  const { scanner, sent } = scannerThat(options => {
    const path = new URL(options.url).pathname;
    if (path === '/sign-out') return { status: 302, responseHeaders: { location: '/' } };
    if (path === '/home') {
      return signedIn(options)
        ? { status: 200, responseText: '<nav><a href="/sign-out">Sign out</a></nav>' + 'q'.repeat(400) }
        : { status: 200, responseText: '<nav><a href="/sign-out">Sign out</a></nav>' + 'q'.repeat(400) };
    }
    if (path === '/api/session') {
      return signedIn(options)
        ? { status: 200, responseText: '{"user":{"id":"u"}}' }
        : { status: 401, responseText: '{}' };
    }
    return { status: 404, responseText: '' };
  });

  const result = await checkSessionInvalidation(scanner, {
    baseUrl: 'http://host', probeCandidates: ['/home'],
    credentials: { username: 'u', password: 'p' }
  });

  // /home is HTML and answers the same either way, so it is not the witness; /api/session is.
  // The control still comes from /home, and it is the one used.
  assert.equal(result.findings.length, 1, 'the surviving session is reported');
  assert.match(result.findings[0].endpoint, /\/sign-out$/);
  const signOut = sent.find(o => o.url.endsWith('/sign-out'));
  assert.ok(signOut, 'the control drawn on the HTML page was used');
  assert.equal(sent.some(o => o.method === 'DELETE'), false,
    'a drawn control is used in preference to asking the candidates');
});

test('clearing some other cookie is not clearing the session', async () => {
  // The evidence is specifically that *this* identity's cookie was ended. An endpoint that
  // drops a banner-dismissal cookie has declared nothing about the session.
  const { scanner } = scannerThat(options => {
    const path = new URL(options.url).pathname;
    if (path === '/api/session' && options.method === 'DELETE') {
      return { status: 200, responseHeaders: { 'set-cookie': 'banner=; Max-Age=0' }, responseText: '' };
    }
    if (path === '/api/session') {
      return signedIn(options)
        ? { status: 200, responseText: '{"user":{"id":"u"}}' }
        : { status: 401, responseText: '{}' };
    }
    return { status: 404, responseText: '' };
  });

  const result = await checkSessionInvalidation(scanner, {
    baseUrl: 'http://host', credentials: { username: 'u', password: 'p' }
  });

  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /clearing the sid cookie/);
});

test('a sign-out candidate the scope refuses is skipped, not the end of the search', async () => {
  // Found by a run against a banking target. The candidate list mixes DELETE, POST and GET;
  // the guard escalates any DELETE to DESTRUCTIVE whatever risk the caller declares, and an
  // ordinary scope does not permit destructive testing. `DELETE /api/session` is first on the
  // list, so it was refused — and the search stopped there, never trying `GET /sign-out`,
  // which that application serves and which clears the cookie. The check abstained and a
  // session that genuinely survived sign-out went unexamined.
  const scanner = new SecurityScanner({
    profile: 'standard',
    scope: {
      enabled: true, allowedDomains: ['host'], allowedApiDomains: ['host'],
      allowActiveTesting: true,
      // The point of the test: destructive is NOT permitted, as on an ordinary scope.
      allowDestructiveTesting: false,
      authorizationNote: 'A stub, for a unit test. No request leaves this process.'
    }
  });
  const sent = [];
  scanner.request = async (options) => {
    const { allowed, decision } = await scanner.authorize(options);
    // `method` defaults to GET inside the real `request`, which this stub replaces — so the
    // default has to be applied here. Without it every witness probe fell through to the 404
    // branch, both probes looked identical, and the check abstained for want of a witness
    // before it ever reached the candidate list this test is about.
    const method = options.method ?? 'GET';
    sent.push({ method, url: options.url, allowed });
    if (!allowed) return { allowed: false, decision };
    const path = new URL(options.url).pathname;
    // The application's sign-out is GET /sign-out, and it clears the cookie.
    if (path === '/sign-out' && method === 'GET') {
      return { allowed: true, status: 302,
               responseHeaders: { 'set-cookie': 'sid=; Path=/; Max-Age=0', location: '/sign-in' } };
    }
    if (path === '/api/session' && method === 'GET') {
      return { allowed: true, responseHeaders: {},
               status: signedIn(options) ? 200 : 401,
               responseText: signedIn(options) ? '{"user":{"id":"u"}}' : '{}' };
    }
    return { allowed: true, responseHeaders: {}, status: 404, responseText: '' };
  };
  scanner.signIn = async () => ({ cookie: 'sid=abc', headers: { cookie: 'sid=abc' } });

  const result = await checkSessionInvalidation(scanner, {
    baseUrl: 'http://host', credentials: { username: 'u', password: 'p' }
  });

  // The DELETE was refused and the GET was still tried.
  const del = sent.find(o => o.method === 'DELETE' && o.url.endsWith('/api/session'));
  assert.ok(del, 'the DELETE candidate was attempted');
  assert.equal(del.allowed, false, 'and refused, which is the precondition this test needs');
  const signOut = sent.find(o => o.method === 'GET' && o.url.endsWith('/sign-out'));
  assert.ok(signOut, 'the search continued past the refusal to GET /sign-out');

  // And it reached a verdict rather than abstaining. This application's token keeps working.
  assert.equal(result.inconclusive ?? false, false, result.reason ?? '');
  assert.equal(result.findings.length, 1, 'the surviving session is reported');
  assert.match(result.findings[0].endpoint, /\/sign-out$/);
});

test('every candidate refused is reported as the scan\'s own limit, not the application\'s', async () => {
  // The other half: where the scope refuses all of them, the reason must say so. Reporting
  // "this application has no sign-out" would blame the application for the scan's configuration.
  // Production is the configuration that genuinely allows reads and refuses every state
  // change, which is exactly the shape this needs. A passive profile would refuse the witness
  // probes too, and the check would stand down before it ever reached the candidate list —
  // which is how the first version of this test failed, for the wrong reason.
  const scanner = new SecurityScanner({
    profile: 'standard',
    scope: {
      enabled: true, allowedDomains: ['host'], allowedApiDomains: ['host'],
      allowActiveTesting: true, allowDestructiveTesting: false, allowProduction: true,
      authorizationNote: 'A stub, for a unit test. No request leaves this process.'
    },
    context: {
      isProductionEnvironment: true, productionTestingAuthorized: true,
      productionSignInAuthorized: false
    }
  });
  scanner.request = async (options) => {
    const { allowed, decision } = await scanner.authorize(options);
    if (!allowed) return { allowed: false, decision };
    const path = new URL(options.url).pathname;
    const method = options.method ?? 'GET';
    if (path === '/api/session' && method === 'GET') {
      return { allowed: true, responseHeaders: {},
               status: signedIn(options) ? 200 : 401,
               responseText: signedIn(options) ? '{"user":{"id":"u"}}' : '{}' };
    }
    return { allowed: true, responseHeaders: {}, status: 404, responseText: '' };
  };
  scanner.signIn = async () => ({ cookie: 'sid=abc', headers: { cookie: 'sid=abc' } });

  const result = await checkSessionInvalidation(scanner, {
    baseUrl: 'http://host', credentials: { username: 'u', password: 'p' }
  });

  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /refused by the scope rather than answered/);
  assert.match(result.reason, /limit of what this scan was authorized to do/);
  assert.equal(result.findings.length, 0);
});
