import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkSignUpVerification } from '../src/checks-logic.mjs';
import { mailCatcher } from '../src/inbox.mjs';

/**
 * FUN-054: sign up, follow the verification email, sign in.
 *
 *   good       verification required, link works, account then signs in            passes
 *   open       signs in before verification as well (said, not reported)            passes
 *   broken     the link answers 404                                                 BrokenEmailLink
 *   stuck      the link answers 200 and the account stays inactive                  AccountNotActivated
 *   silent     no email is sent                                                     passes, says so
 *   refuses    the sign-up is refused                                               not evaluated
 */
function mailpit() {
  const store = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = o => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/api/v1/messages') return send({ messages: store.map(m => ({ ID: m.id, To: [{ Address: m.to }], Subject: m.subject, Created: m.at })) });
    const m = /^\/api\/v1\/message\/(.+)$/.exec(u.pathname);
    if (m) { const x = store.find(s => s.id === decodeURIComponent(m[1])); return send({ HTML: x.html, Text: '' }); }
    res.writeHead(404); res.end();
  });
  return { store, server };
}

function app(mode, store) {
  const users = new Map();
  let n = 0;
  return (req, res) => {
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const html = (s, status = 200, headers = {}) => { res.writeHead(status, { 'content-type': 'text/html', ...headers }); res.end(s); };
      if (u.pathname === '/register' && req.method === 'GET') {
        return html('<form method=post action=/register><input name=fullName required><input type=email name=email required><input type=password name=password required><input type=checkbox name=terms value=yes required><button>Create account</button></form>');
      }
      if (u.pathname === '/register') {
        const f = new URLSearchParams(body);
        if (mode === 'refuses' || !f.get('fullName') || f.get('terms') !== 'yes') return html('<p>Please complete every field.</p>', 400);
        const token = `v${++n}secret`;
        users.set(f.get('email'), { password: f.get('password'), active: mode === 'open', token });
        if (mode !== 'silent') {
          store.push({ id: `m${n}`, to: f.get('email'), subject: 'Confirm your address', at: new Date().toISOString(),
            html: `<p>Welcome. <a href="http://${req.headers.host}/${mode === 'broken' ? 'verfy' : 'verify'}?token=${token}">Confirm</a> <a href="https://help.example.org/">Help</a> <a href="http://${req.headers.host}/">Home</a></p>` });
        }
        return html('', 303, { location: '/register/sent' });
      }
      if (u.pathname === '/verify') {
        const user = [...users.values()].find(x => x.token === u.searchParams.get('token'));
        if (!user) return html('<p>Unknown link</p>', 404);
        if (mode !== 'stuck') user.active = true;
        return html('<h1>Your address is confirmed</h1>');
      }
      if (u.pathname === '/login' && req.method === 'GET') return html('<form method=post action=/login><input name=username><input type=password name=password><button>Sign in</button></form>');
      if (u.pathname === '/login') {
        const f = new URLSearchParams(body);
        const user = users.get(f.get('username'));
        if (!user || user.password !== f.get('password') || !user.active) return html('<p>Wrong, or not yet confirmed</p><form method=post action=/login><input name=username><input type=password name=password></form>', 401);
        return html('', 302, { location: '/home', 'set-cookie': 'sid=s1; HttpOnly; Path=/' });
      }
      if (u.pathname === '/home') return html('<h1>Your account</h1>');
      if (u.pathname === '/' || u.pathname === '/about') return html('<form method=post action=/search><input name=q></form>');
      html('Not found', 404);
    });
  };
}

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
const scanner = (destructive = true) => new SecurityScanner({ profile: 'deep', ...(destructive ? { context: { callerMayRunDestructiveScans: true } } : {}),
  scope: { enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'], allowActiveTesting: true, allowDestructiveTesting: destructive, authorizationNote: 'A local server started by this test.' } });

async function run(mode, { inbox = true, pages = ['/', '/about', '/register'], destructive = true } = {}) {
  const mail = mailpit(); const mailUrl = await listen(mail.server);
  const site = http.createServer(app(mode, mail.store)); const base = await listen(site);
  try {
    return await checkSignUpVerification(scanner(destructive), { baseUrl: base, pages, inbox: inbox ? mailCatcher(mailUrl) : null, timeoutMs: 1200 });
  } finally { site.close(); mail.server.close(); }
}

test('a sign-up verified through its email signs in, and that it could not before is said', async () => {
  const r = await run('good');
  assert.deepEqual(r.findings, []);
  assert.equal(r.ok, true);
  assert.match(r.detail, /signing up as qanxt-signup-\w+@example\.test sent a verification email whose link answered 200, and the account then signed in; the new account could not sign in before it was verified; an account qanxt-signup-\w+@example\.test was created and is not removed by this check$/);
});

test('an account that signs in before verification is said, not reported: that may be the policy', async () => {
  const r = await run('open');
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /the new account signed in before it was verified/);
});

test('a verification link that does not open is reported, with the token elided', async () => {
  const r = await run('broken');
  assert.deepEqual(r.findings.map(f => f.category), ['BrokenEmailLink'], JSON.stringify(r));
  assert.match(r.findings[0].description, /linking to http:\/\/127\.0\.0\.1:\d+\/verfy\?token=…, which answered 404/);
  assert.ok(!r.findings[0].description.includes('secret'));
  assert.match(r.findings[0].coverageNote, /was created and is not removed/);
});

test('a link that only reaches a page served at every address, and an account still locked out, is reported as the lock-out', async () => {
  // An application that answers 200 everywhere hides a broken link; what the person meets is the
  // account they cannot use, and that is what is reported.
  const r = await run('stuck');
  assert.equal(r.findings[0].severityFactors.severity, 'Medium');
});

test('an account that stays locked out after following its verification email is reported', async () => {
  const r = await run('stuck');
  assert.deepEqual(r.findings.map(f => f.category), ['AccountNotActivated'], JSON.stringify(r));
  assert.match(r.findings[0].description, /was accepted \(.+\), the verification email's link .+ answered 200, and signing in with the address and password just chosen then failed/);
  assert.equal(r.findings[0].endpoint, '/register');
});

test('no email, a refused sign-up, no sign-up form, no mailbox, or no destructive permission: each is said, nothing is claimed', async () => {
  const silent = await run('silent');
  assert.deepEqual(silent.findings, []);
  assert.match(silent.detail, /no email reached the test mailbox .+ so the application does not appear to verify addresses/);
  const refused = await run('refuses');
  assert.equal(refused.inconclusive, true);
  assert.match(refused.reason, /was not accepted \(.+\), so there is no account to verify/);
  assert.match((await run('good', { pages: ['/', '/about'] })).reason, /No mapped page carries a sign-up form \(2 looked at\)/);
  assert.match((await run('good', { inbox: false })).reason, /No test mailbox is configured/);
  const forbidden = await run('good', { destructive: false });
  assert.equal(forbidden.skipped, true);
  assert.deepEqual(forbidden.findings, []);
});
