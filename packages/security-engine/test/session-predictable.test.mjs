import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { SecurityScanner } from '../src/engine.mjs';
import { checkSessionPredictable, sessionValueWeakness, SESSION_SAMPLES } from '../src/checks-auth.mjs';

const FORM = '<html><form method="post" action="/login"><input name="username"><input type="password" name="password"><button>Sign in</button></form></html>';

/** A sign-in page and form, each issuing a cookie from the function given (or none). */
function lab({ beforeSignIn = null, atSignIn = null, name = 'sid', extra = null } = {}) {
  let counter = 1000;
  const server = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    const cookies = [];
    if (path === '/login' && req.method === 'GET') {
      const before = beforeSignIn ? beforeSignIn(counter++) : null;
      if (before !== null) cookies.push(`${name}=${before}; Path=/; HttpOnly`);
      if (extra) cookies.push(`csrf_token=${extra(counter)}; Path=/`);
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': cookies });
      return res.end(FORM);
    }
    if (path === '/login' && req.method === 'POST') {
      if (atSignIn) cookies.push(`${name}=${atSignIn(counter++)}; Path=/; HttpOnly`);
      res.writeHead(302, { location: '/home', 'set-cookie': cookies });
      return res.end();
    }
    res.writeHead(404); res.end('not found');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
async function run(options, credentials = { username: 'alice', password: 'Synthetic-1' }) {
  const server = await lab(options);
  const base = `http://127.0.0.1:${server.address().port}`;
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
    allowActiveTesting: true, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } });
  try { return await checkSessionPredictable(scanner, { baseUrl: base, credentials, signInPath: '/login' }); }
  finally { server.close(); }
}
const random = () => randomBytes(16).toString('hex');

test('a counter handed out before sign-in is reported as a sequence, without the values', async () => {
  const result = await run({ beforeSignIn: n => `S${n}` });
  assert.deepEqual(result.findings.map(f => [f.cwe, f.title, f.parameter]),
    [['CWE-340', 'Session identifiers are issued in sequence', 'sid']]);
  assert.ok(!/S10\d\d/.test(JSON.stringify(result.findings[0].description)));
});

test('a random 128-bit identifier is a pass', async () => {
  const result = await run({ beforeSignIn: random });
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
});

test('a short random identifier is reported as too little randomness', async () => {
  const result = await run({ beforeSignIn: () => randomBytes(3).toString('hex') });
  assert.deepEqual(result.findings.map(f => f.cwe), ['CWE-330']);
  assert.match(result.findings[0].description, /about \d+ bits/);
});

test('where the sign-in page sets nothing, six sign-ins are compared', async () => {
  const weak = await run({ atSignIn: n => `user-${n}` });
  assert.deepEqual(weak.findings.map(f => [f.cwe, f.httpMethod]), [['CWE-340', 'POST']]);
  assert.match(weak.findings[0].description, /separate sign-ins/);
  const strong = await run({ atSignIn: random });
  assert.equal(strong.ok, true);
});

test('an anti-forgery cookie is not a session, however it is spelled', async () => {
  const result = await run({ extra: n => `t${n}`, atSignIn: random });
  assert.deepEqual(result.findings, []);
  assert.match(result.detail, /separate sign-ins/);
});

test('no sign-in cookie and no credentials is not testable, never clean', async () => {
  const result = await run({}, null);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /no synthetic credentials/);
});

test('one value handed to every visitor is not an identifier this check can judge', async () => {
  const result = await run({ beforeSignIn: () => 'guest' });
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /only 1 distinct/);
});

test('no session cookie anywhere is not testable', async () => {
  const result = await run({});
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /no identifiers to compare|set the same session-named cookie/);
});

test('the judgement itself', () => {
  assert.equal(sessionValueWeakness(['a1', 'a2', 'a3']), null, 'three samples answer nothing');
  assert.equal(sessionValueWeakness(['x10', 'x12', 'x15', 'x19']).kind, 'sequence');
  assert.equal(sessionValueWeakness(['x10', 'x09', 'x15', 'x19'])?.kind, 'low-entropy', 'not rising, but short');
  assert.equal(sessionValueWeakness(['1734567890123', '1734567890180', '1734567890244', '1734567890301']).kind, 'sequence',
    'a millisecond clock is a sequence');
  assert.equal(sessionValueWeakness(['p1', 'q2', 'r3', 's4']).kind, 'low-entropy', 'different prefixes are not one counter');
  const signed = Array.from({ length: SESSION_SAMPLES }, () => `s%3Afixedpart.${randomBytes(32).toString('base64url')}`);
  assert.equal(sessionValueWeakness(signed), null, 'a varying signature is enough');
  const lengths = ['abc', 'abcd', 'abcde', 'abcdef'];
  assert.equal(sessionValueWeakness(lengths), null, 'unequal lengths are not judged for entropy');
  const big = ['n1', 'n2000002', 'n4000003', 'n6000004'];
  assert.notEqual(sessionValueWeakness(big)?.kind, 'sequence', 'steps of millions are not a counter');
});

test('a cookie the sign-in page sets on only some visits is not the session; the sign-ins are compared', async () => {
  const result = await run({ beforeSignIn: n => (n < 1002 ? `S${n}` : null), atSignIn: random });
  assert.equal(result.ok, true);
  assert.match(result.detail, /separate sign-ins/);
});
