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
