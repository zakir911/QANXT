import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SecurityScanner } from '../src/engine.mjs';
import { checkMassAssignment, refusedForAntiForgery } from '../src/checks-api.mjs';

/**
 * The mass-assignment check has to send the write the way the caller's own page would.
 *
 * It did not send the anti-forgery token, so every PATCH came back 403, every 403 was read as
 * "the field was not applied", and the check published "7 privileged field(s) offered; none
 * was applied" against an endpoint that merges the entire request body into the record and
 * hands back the caller's new role. Measured on a university registry whose `PATCH
 * /api/students/{id}` does `Object.assign(student, body)` behind a token guard: 403 without
 * the header, 200 and `"role":"admin"` with it.
 *
 * Two properties, because the first fix alone would have left a silent false negative on any
 * application whose token this scan cannot read: the token is sent when the identity holds
 * one, and a run in which every attempt was refused for the token is reported as a
 * measurement that did not happen rather than as a clean result.
 */
function scannerThat(handler) {
  const scanner = new SecurityScanner({
    profile: 'standard',
    scope: {
      enabled: true, allowedDomains: ['host'], allowedApiDomains: ['host'],
      allowActiveTesting: true, allowDestructiveTesting: false,
      authorizationNote: 'A stub, for a unit test. No request leaves this process.'
    }
  });
  const sent = [];
  scanner.request = async (options) => {
    sent.push(options);
    return { allowed: true, responseHeaders: {}, ...handler(options) };
  };
  return { scanner, sent };
}

const ACTOR = {
  label: 'student ahmed', cookie: 'sid=1', headers: { cookie: 'sid=1' },
  csrf: 'tok-9f31', resourceId: 'stu-1001'
};

/** An endpoint that guards its writes and merges whatever gets past the guard. */
function registryThatMergesTheBody({ requireToken = true } = {}) {
  return (options) => {
    if (options.method !== 'PATCH') return { status: 200, responseBody: { id: 'stu-1001' } };
    if (requireToken && options.headers?.['x-csrf-token'] !== ACTOR.csrf) {
      return { status: 403, responseBody: { error: 'anti_forgery', message: 'A valid token is required.' } };
    }
    return { status: 200, responseBody: { updated: true, student: { id: 'stu-1001', ...options.body } } };
  };
}

test('the PATCH carries the anti-forgery token the identity holds', async () => {
  const { scanner, sent } = scannerThat(registryThatMergesTheBody());
  await checkMassAssignment(scanner, { baseUrl: 'http://host', path: '/api/students/{id}', actor: ACTOR });

  const patches = sent.filter(s => s.method === 'PATCH');
  assert.ok(patches.length > 0, 'the check must attempt at least one write');
  for (const patch of patches) {
    assert.equal(patch.headers['x-csrf-token'], 'tok-9f31',
      'every write attempt has to carry the token, or its refusal measures the omission');
  }
});

test('a body merged back with the caller\'s role is reported', async () => {
  const { scanner } = scannerThat(registryThatMergesTheBody());
  const result = await checkMassAssignment(scanner,
    { baseUrl: 'http://host', path: '/api/students/{id}', actor: ACTOR });

  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].cwe, 'CWE-915');
  assert.match(result.findings[0].title, /role/);
  assert.equal(result.inconclusive, undefined);
});

test('every attempt refused for the token is inconclusive, not a clean result', async () => {
  // The identity carries no token, so the guard refuses all seven attempts. The old code
  // published "none was applied", which reads as the application being sound.
  const { scanner } = scannerThat(registryThatMergesTheBody());
  const result = await checkMassAssignment(scanner, {
    baseUrl: 'http://host', path: '/api/students/{id}',
    actor: { ...ACTOR, csrf: null }
  });

  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true, 'a refusal about the token establishes nothing');
  assert.equal(result.ok, undefined, 'and must not be published as a pass');
  assert.match(result.detail, /anti-forgery token/);
  assert.match(result.detail, /carries none/);
});

test('a refusal on its own merits is still a clean result', async () => {
  // An endpoint that rejects the field by name, with no token in the story at all.
  const { scanner } = scannerThat((options) => options.method === 'PATCH'
    ? { status: 400, responseBody: { error: 'unknown_field', message: 'That field is not writable.' } }
    : { status: 200, responseBody: { id: 'stu-1001' } });
  const result = await checkMassAssignment(scanner,
    { baseUrl: 'http://host', path: '/api/students/{id}', actor: ACTOR });

  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
  assert.equal(result.inconclusive, undefined);
});

test('an endpoint with no token guard is unaffected by the token being sent', async () => {
  const { scanner } = scannerThat(registryThatMergesTheBody({ requireToken: false }));
  const result = await checkMassAssignment(scanner, {
    baseUrl: 'http://host', path: '/api/students/{id}',
    actor: { ...ACTOR, csrf: null }
  });

  assert.equal(result.findings.length, 1, 'an application with no guard still reports');
});

test('a token read from the body is placed in the body when the caller says so', async () => {
  const { scanner, sent } = scannerThat((options) => options.method === 'PATCH'
    ? { status: 200, responseBody: { updated: true, ...options.body } }
    : { status: 200, responseBody: { id: 'stu-1001' } });
  await checkMassAssignment(scanner, {
    baseUrl: 'http://host', path: '/api/students/{id}', actor: ACTOR, tokenField: '_token'
  });

  const patch = sent.find(s => s.method === 'PATCH');
  assert.equal(patch.body._token, 'tok-9f31');
});

test('refusedForAntiForgery reads the reason, not the status alone', () => {
  assert.equal(refusedForAntiForgery(403, { error: 'anti_forgery' }), true);
  assert.equal(refusedForAntiForgery(419, 'CSRF token mismatch'), true);
  assert.equal(refusedForAntiForgery(400, 'The anti-forgery token was not supplied.'), true);

  assert.equal(refusedForAntiForgery(403, { error: 'forbidden' }), false,
    'a plain permission refusal is about the caller, not the token');
  assert.equal(refusedForAntiForgery(500, 'csrf'), false,
    'a server error is not a refusal, whatever it happens to mention');
  assert.equal(refusedForAntiForgery(200, 'csrf'), false);
});
