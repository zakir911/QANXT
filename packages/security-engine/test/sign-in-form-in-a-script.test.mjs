import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { SecurityScanner, readSignInForm } from '../src/engine.mjs';
import { checkAccountLockout, checkDefaultCredentials } from '../src/checks-auth.mjs';

/**
 * A sign-in form written inside a script is a template, not a form (defect 236).
 *
 * A client-rendered application can carry its sign-in screen as a string its code inserts, in
 * the same document as the shell. Read as markup, credentials go to the shell's own address,
 * which answers everything with the shell, and six identical 200s become a confirmed CWE-307.
 * Shift-roster showed that symptom for a different reason (its declared sign-in was the shell's
 * page; see ObservedSignInTests in the control plane), and this is the inline shape of it. The
 * application's real sign-in is `POST /api/session` with JSON, which its code calls.
 *
 * The paired control is the same application with its sign-in form as real markup, which must
 * still be read and used.
 */
function application({ formInMarkup = false, throttleAfter = 0, accounts = { 'm.adebayo': 'Roster!2026' } } = {}) {
  const sessions = new Map();
  const sent = [];
  let failures = 0;
  const template = '<form id="signin" novalidate><input name="username"><input type="password" name="password"><button>Sign in</button></form>';
  const shell = formInMarkup
    ? `<!doctype html><html><body>${template.replace('<form id="signin" novalidate>', '<form id="signin" method="post" action="/login">')}</body></html>`
    : `<!doctype html><html><body><div id="app"></div><script>const view = \`${template}\`;\ndocument.getElementById('app').innerHTML = view;</script></body></html>`;

  const signIn = (username, password, res, asJson) => {
    if (throttleAfter > 0 && failures >= throttleAfter) {
      res.writeHead(429, { 'content-type': 'application/json' }); return res.end('{"error":"slow down"}');
    }
    if (accounts[username] !== password) {
      failures += 1;
      res.writeHead(401, { 'content-type': asJson ? 'application/json' : 'text/html' });
      return res.end(asJson ? '{"error":"invalid"}' : '<p>Wrong password</p>');
    }
    const sid = randomBytes(6).toString('hex');
    sessions.set(sid, username);
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': `roster_session=${sid}; Path=/; HttpOnly` });
    return res.end(JSON.stringify({ ok: true }));
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      sent.push(`${req.method} ${url.pathname}`);
      const sid = /(?:^|;\s*)roster_session=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
      if (url.pathname === '/api/session' && req.method === 'POST') {
        let parsed = {};
        try { parsed = JSON.parse(body); } catch { /* not JSON */ }
        return signIn(parsed.username, parsed.password, res, true);
      }
      if (formInMarkup && url.pathname === '/login' && req.method === 'POST') {
        const f = new URLSearchParams(body);
        return signIn(f.get('username'), f.get('password'), res, false);
      }
      if (url.pathname === '/api/me') {
        if (sid && sessions.has(sid)) {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ user: sessions.get(sid), team: 't-north', shifts: ['sh-1', 'sh-2'] }));
        }
        res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"error":"signed out"}');
      }
      // Everything else, whatever the method: the shell, as a client-rendered application does.
      res.writeHead(200, { 'content-type': 'text/html' }); return res.end(shell);
    });
  });
  return { server, sent, shell };
}

async function withScanner(app, fn) {
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
    allowActiveTesting: true, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } });
  try {
    return await fn(scanner, `http://127.0.0.1:${app.server.address().port}`);
  } finally { app.server.close(); }
}

test('a form inside a script is not read as a sign-in form', () => {
  const { shell } = application();
  assert.equal(readSignInForm(shell, 'u', 'p'), null);
});

test('the same form as markup still is', () => {
  const { shell } = application({ formInMarkup: true });
  const form = readSignInForm(shell, 'u', 'p');
  assert.ok(form, 'a real sign-in form was not read');
  assert.equal(form.fields.username, 'u');
  assert.equal(form.fields.password, 'p');
});

test('lockout on a client-rendered sign-in is measured where the application signs in', async () => {
  const app = application();
  const result = await withScanner(app, (scanner, baseUrl) =>
    checkAccountLockout(scanner, { baseUrl, knownUser: 'm.adebayo', knownPassword: 'Roster!2026' }));

  assert.equal(result.findings.length, 1);
  const [finding] = result.findings;
  assert.match(finding.endpoint, /\/api\/session$/);
  assert.match(finding.description, /answered 401/);
  // Nothing was posted to the shell.
  assert.equal(app.sent.some(line => line === 'POST /'), false);
});

test('and a client-rendered sign-in that throttles is not reported', async () => {
  const app = application({ throttleAfter: 3 });
  const result = await withScanner(app, (scanner, baseUrl) =>
    checkAccountLockout(scanner, { baseUrl, knownUser: 'm.adebayo', knownPassword: 'Roster!2026' }));

  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
});

test('a real form-login is still used, and still reported when it never throttles', async () => {
  const app = application({ formInMarkup: true });
  const result = await withScanner(app, (scanner, baseUrl) =>
    checkAccountLockout(scanner, { baseUrl, knownUser: 'm.adebayo', knownPassword: 'Roster!2026' }));

  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].endpoint, /\/login$/);
});

test('a correct password answered exactly like the wrong ones settles nothing', async () => {
  // Whatever reached it, an address answering the right password and six wrong ones with the
  // same document and no session is not a sign-in, and six 200s are not six failed sign-ins.
  const answer = { allowed: true, status: 200, responseHeaders: {}, responseText: '<div id="app"></div>' };
  const scanner = { async submitSignIn() { return { ...answer, url: 'http://app.test/' }; } };
  const result = await checkAccountLockout(scanner, {
    baseUrl: 'http://app.test', knownUser: 'm.adebayo', knownPassword: 'Roster!2026'
  });

  assert.deepEqual(result.findings, []);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /does not sign anyone in/);
});

test('a default password on a client-rendered sign-in is found', async () => {
  const app = application({ accounts: { 'm.adebayo': 'Roster!2026', admin: 'admin' } });
  const result = await withScanner(app, (scanner, baseUrl) => checkDefaultCredentials(scanner, { baseUrl }));

  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].parameter, 'admin');
});

test('and none working on it is reported clean from the sign-in, not the shell', async () => {
  const app = application();
  const result = await withScanner(app, (scanner, baseUrl) => checkDefaultCredentials(scanner, { baseUrl }));

  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
  assert.match(result.detail, /a wrong password answers 401/);
});
