import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkSecondFactor, totp } from '../src/checks-logic.mjs';

const SEED = 'JBSWY3DPEHPK3PXP';

/**
 * A sign-in with a password step and a code step. Flaws switch on one at a time: a protected page
 * that only checks the password, a code that works twice, a code window wide enough to accept one
 * from five minutes ago.
 */
function app({ skippable = false, reusable = false, lenient = false, noMfa = false, wrongIs200 = false, formInPlace = false } = {}) {
  const sessions = new Map(); let n = 0; const spent = new Set();
  return (req, res) => {
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const sid = /sid=(\w+)/.exec(req.headers.cookie ?? '')?.[1];
      const s = sessions.get(sid);
      const html = (b, status = 200, headers = {}) => { res.writeHead(status, { 'content-type': 'text/html', ...headers }); res.end(b); };
      const login = '<form method=post action=/login><input name=username><input type=password name=password><button>Sign in</button></form>';
      if (u.pathname === '/login' && req.method === 'GET') return html(login);
      if (u.pathname === '/about') return html('<h1>About us</h1>');
      if (u.pathname === '/login' && req.method === 'POST') {
        const f = new URLSearchParams(body);
        if (f.get('username') !== 'ana' || f.get('password') !== 'lab-password') return html(login, 401);
        const id = `s${++n}`; sessions.set(id, { mfa: noMfa });
        return html('', 302, { location: noMfa ? '/home' : '/verify', 'set-cookie': `sid=${id}; HttpOnly; Path=/` });
      }
      if (!s) return html('', 302, { location: '/login' });
      if (u.pathname === '/verify' && req.method === 'GET') return html('<h1>Enter the code from your app</h1><form method=post action=/verify><input name=otp inputmode=numeric><button>Verify</button></form>');
      if (u.pathname === '/verify' && req.method === 'POST') {
        const code = new URLSearchParams(body).get('otp');
        const window = lenient ? [-12, -11, -10, -9, -1, 0, 1] : [-1, 0, 1];
        const refuse = () => html('<p>That code is not right.</p><form method=post action=/verify><input name=otp></form>', wrongIs200 ? 200 : 400);
        if (!window.some(o => totp(SEED, { offset: o }) === code)) return refuse();
        if (!reusable && spent.has(code)) return refuse();
        spent.add(code); s.mfa = true;
        return html('', 302, { location: '/home' });
      }
      if (!s.mfa && !skippable) return formInPlace ? html('<h1>Enter your code</h1><form method=post action=/verify><input name=otp></form>') : html('', 302, { location: '/verify' });
      if (u.pathname === '/home' || u.pathname === '/statements') return html('<h1>Your statements</h1>');
      html('no', 404);
    });
  };
}
function serve(handler) {
  return new Promise(resolve => { const server = http.createServer(handler); server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })); });
}
const scanner = () => new SecurityScanner({ profile: 'deep', scope: { enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'], allowActiveTesting: true, authorizationNote: 'A local server started by this test.' } });
async function run(options, extra = {}) {
  const lab = await serve(app(options));
  try { return await checkSecondFactor(scanner(), { baseUrl: lab.base, username: 'ana', password: 'lab-password', witnesses: ['/statements'], ...extra }); } finally { lab.server.close(); }
}

test('a page served to the password-only session is a skippable second factor', async () => {
  const r = await run({ skippable: true });
  assert.deepEqual(r.findings.map(f => f.category), ['SecondFactorSkippable']);
  assert.match(r.findings[0].description, /sent to \/verify for a code\. Without entering one, the same session asked for \/statements and was served it \(200\)\. A visitor with no session is refused it \(302\)/);
});

test('the sound twin refuses the page before the code, and says reuse and expiry need the seed', async () => {
  const r = await run({});
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /\/statements is refused before the code \(302 to \/verify\)/);
  assert.match(r.detail, /need the test account's TOTP seed/);
});

test('with the seed: a reusable code and a five-minute-old code are each reported', async () => {
  const reuse = await run({ reusable: true }, { totpSecret: SEED });
  assert.deepEqual(reuse.findings.map(f => f.category), ['OneTimeCodeReusable']);
  const old = await run({ lenient: true }, { totpSecret: SEED });
  assert.deepEqual(old.findings.map(f => f.category), ['OneTimeCodeNotExpired']);
});

test('with the seed, the sound twin refuses both, after accepting the current code', async () => {
  const r = await run({}, { totpSecret: SEED });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /the same code again, in a second sign-in was refused \(400\); a code from five minutes ago was refused \(400\)/);
});

test('a wrong seed is named as the reason nothing was asked, not read as a sound application', async () => {
  const r = await run({ reusable: true, lenient: true }, { totpSecret: 'GEZDGNBVGY3TQOJQ' });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /current code from the configured seed was refused/);
});

test('an account with no code step, and a page shown to visitors, settle nothing', async () => {
  assert.equal((await run({ noMfa: true })).inconclusive, true);
  const lab = await serve(app({ skippable: true }));
  try {
    const r = await checkSecondFactor(scanner(), { baseUrl: lab.base, username: 'ana', password: 'lab-password', witnesses: ['/about'] });
    assert.deepEqual(r.findings, []);
    assert.match(r.detail, /\/about is served to a visitor/);
  } finally { lab.server.close(); }
});

test('TOTP matches the RFC 6238 test vector', () => {
  // The RFC's SHA-1 seed is the ASCII "12345678901234567890", which is this in base32.
  assert.equal(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', { at: 59000, digits: 8 }), '94287082');
  assert.equal(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', { at: 1111111109000, digits: 8 }), '07081804');
});

test('a sign-in form served in place of the page is a refusal, and is described as one', async () => {
  const lab = await serve(app({}));
  try {
    const r = await checkSecondFactor(scanner(), { baseUrl: lab.base, username: 'ana', password: 'lab-password', witnesses: ['/login'] });
    assert.deepEqual(r.findings, []);
    assert.match(r.detail, /\/login is refused before the code \(it answered with a sign-in or code form\)/);
  } finally { lab.server.close(); }
});

test('a wrong code answered with a 200 re-render is a refusal, so the sound twin is still sound', async () => {
  const r = await run({ wrongIs200: true }, { totpSecret: SEED });
  assert.deepEqual(r.findings, [], JSON.stringify(r).slice(0, 300));
});

test('the code form served in place of the page, at 200, is the page refused', async () => {
  const r = await run({ formInPlace: true });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /\/statements is refused before the code \(it answered with a sign-in or code form\)/);
});

test('public pages before the protected one do not use up the pages tried', async () => {
  const lab = await serve(app({ skippable: true }));
  try {
    const r = await checkSecondFactor(scanner(), { baseUrl: lab.base, username: 'ana', password: 'lab-password', witnesses: ['/about', '/about?a', '/about?b', '/statements'] });
    assert.deepEqual(r.findings.map(f => f.category), ['SecondFactorSkippable']);
  } finally { lab.server.close(); }
});
