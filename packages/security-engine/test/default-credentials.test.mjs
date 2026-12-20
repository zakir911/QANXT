import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { SecurityScanner } from '../src/engine.mjs';
import { checkDefaultCredentials } from '../src/checks-auth.mjs';

/**
 * Default credentials, against a real form-login server. The shapes the check must tell apart:
 * an account with a listed default password (the finding), none (clean), and an application
 * that answers every attempt the same way and hands everyone a cookie — where a status code or a
 * Set-Cookie alone would have reported a default password that does not exist.
 */
function application({ accounts = { ana: 'Str0ng!pass' }, cookieForEveryone = false, sameRedirect = false, sessionBeforeCheck = false, lockoutCookie = false } = {}) {
  const sessions = new Map();
  const attempts = [];
  const form = '<form method="post" action="/login"><input name="username"><input type="password" name="password"></form>';
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (url.pathname === '/login' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html' }); return res.end(form);
    }
    if (url.pathname === '/login' && req.method === 'POST') {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        const f = new URLSearchParams(body);
        attempts.push(f.get('username'));
        const ok = accounts[f.get('username')] === f.get('password');
        const fresh = randomBytes(6).toString('hex');
        if (ok || sessionBeforeCheck) sessions.set(fresh, f.get('username'));
        if (!ok && lockoutCookie && attempts.length > 1) {
          res.writeHead(302, { location: '/locked', 'set-cookie': 'locked=1; Path=/' });
          return res.end();
        }
        if (ok || cookieForEveryone) {
          res.writeHead(302, { location: '/dashboard', 'set-cookie': `sid=${fresh}; Path=/` });
        } else if (sameRedirect) {
          res.writeHead(302, { location: '/dashboard' });
        } else if (sessionBeforeCheck) {
          res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': `sid=${fresh}; Path=/` });
          return res.end(`<p>Wrong password</p>${form}`);
        } else {
          res.writeHead(200, { 'content-type': 'text/html' });
          return res.end(`<p>Wrong password</p>${form}`);
        }
        res.end();
      });
      return;
    }
    if (url.pathname === '/dashboard') {
      if (sid && sessions.has(sid)) {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end(`<h1>Welcome ${sessions.get(sid)}</h1>`.padEnd(500, ' '));
      }
      res.writeHead(302, { location: '/login' }); return res.end();
    }
    res.writeHead(404); res.end();
  });
  return { server, attempts };
}

async function run(app, options = {}) {
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
    allowActiveTesting: true, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } });
  try {
    return await checkDefaultCredentials(scanner, { baseUrl: `http://127.0.0.1:${app.server.address().port}`, ...options });
  } finally { app.server.close(); }
}

test('an administrator left on a default password is reported', async () => {
  const app = application({ accounts: { ana: 'Str0ng!pass', admin: 'password' } });
  const result = await run(app);
  assert.equal(result.findings.length, 1);
  const [f] = result.findings;
  assert.equal(f.cwe, 'CWE-1392');
  assert.equal(f.parameter, 'admin');
  assert.match(f.description, /\/dashboard/);
  // The control and two pairs; it stopped at the one that worked.
  assert.deepEqual(app.attempts, ['admin', 'admin', 'admin']);
});

test('no default pair works: clean, after at most four attempts', async () => {
  const app = application();
  const result = await run(app);
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
  assert.equal(app.attempts.length, 4);
});

test('an application that hands every attempt a cookie and the same redirect reports nothing', async () => {
  const app = application({ cookieForEveryone: true });
  const result = await run(app);
  assert.deepEqual(result.findings, []);
});

test('a name the owner configured is never tried', async () => {
  const app = application({ accounts: { admin: 'admin' } });
  const result = await run(app, { configuredUsernames: ['Admin'] });
  assert.equal(app.attempts.includes('admin'), false);
  assert.deepEqual(result.findings, []);
});

test('a production scope, which permits only the configured sign-in, refuses every attempt', async () => {
  const app = application({ accounts: { admin: 'admin' } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
    allowActiveTesting: false, allowDestructiveTesting: false, authorizationNote: 'passive only' } });
  try {
    const result = await checkDefaultCredentials(scanner, { baseUrl: `http://127.0.0.1:${app.server.address().port}` });
    assert.equal(result.skipped, true);
    assert.deepEqual(app.attempts, []);
  } finally { app.server.close(); }
});

test('a default that works is found even where every attempt redirects to the same place', async () => {
  // The wrong password gets the same 302 and no session; the right one gets a session. Comparing
  // answers would have called these the same and missed it.
  const result = await run(application({ accounts: { admin: 'admin' }, sameRedirect: true }));
  assert.equal(result.findings.length, 1);
});

test('an application that hands a working session to a wrong password is not reported as a default', async () => {
  const result = await run(application({ accounts: { admin: 'admin' }, sessionBeforeCheck: true }));
  assert.deepEqual(result.findings, []);
});

test('a cookie that is not a session — a lockout marker — is not read as signing in', async () => {
  // The first failure re-renders the form with nothing; later ones redirect to a lockout page
  // carrying a marker cookie. Only comparing the witness against an anonymous reading can tell.
  const result = await run(application({ lockoutCookie: true }));
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
});

test('a sign-in that cannot be found is not testable, never clean', async () => {
  const nothing = { server: http.createServer((req, res) => { res.writeHead(404); res.end(); }), attempts: [] };
  const result = await run(nothing);
  assert.equal(result.inconclusive, true);
  assert.notEqual(result.ok, true);
  assert.match(result.reason, /no sign-in was found/);
});
