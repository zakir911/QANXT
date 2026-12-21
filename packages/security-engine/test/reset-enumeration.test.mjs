import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { SecurityScanner } from '../src/engine.mjs';
import { checkResetEnumeration } from '../src/checks-auth.mjs';

/**
 * User enumeration through the password-reset form, against real servers. The answer shapes that
 * must be told apart: "no account" for a stranger (the finding), one message for everyone (clean),
 * one message carrying a fresh token on every page (clean: the token is not the account), a message
 * that varies on every request (not testable), and a JSON reset answering 404 for a stranger.
 */
const ACCOUNTS = new Set(['ana@bank.example']);

function application({ enumerates = false, tokenPerPage = false, noisy = false, noisyFor = null, visibleId = false, scriptCounter = false, json = false } = {}) {
  let submissions = 0;
  const token = () => randomBytes(12).toString('hex');
  const page = extra => `<html><body>${extra}<form method="post" action="/password-reset">`
    + (tokenPerPage ? `<input type="hidden" name="_csrf" value="${token()}">` : '')
    + '<input type="email" name="email"><button>Send reset link</button></form></body></html>';
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/password-reset' && req.method === 'GET' && !json) {
      res.writeHead(200, { 'content-type': 'text/html' }); return res.end(page('<h1>Forgot your password?</h1>'));
    }
    if (url.pathname === (json ? '/api/password-reset' : '/password-reset') && req.method === 'POST') {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        submissions++;
        const email = json ? JSON.parse(body || '{}').username : new URLSearchParams(body).get('email');
        const exists = ACCOUNTS.has(email);
        if (json) {
          res.writeHead(exists || !enumerates ? 202 : 404, { 'content-type': 'application/json' });
          return res.end(JSON.stringify(exists || !enumerates ? { message: 'If an account exists, a link has been sent.' } : { error: 'unknown_account' }));
        }
        const said = enumerates && !exists ? `<p>No account is registered to ${email}.</p>`
          : `<p>If ${email} has an account, a reset link is on its way.</p>`;
        res.writeHead(200, { 'content-type': 'text/html' });
        const noise = noisy || noisyFor === (exists ? 'known' : 'absent') ? `<p>${['Good morning', 'Good afternoon', 'Good evening', 'Hello again', 'Welcome back'][submissions % 5]}.</p>` : '';
        const id = visibleId ? `<p>Request reference ${token()}</p>` : '';
        const script = scriptCounter ? `<script>window.greeting = '${['morning', 'afternoon', 'evening'][submissions % 3]}';</script>` : '';
        res.end(page(said + noise + id + script));
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  return { server, count: () => submissions };
}

async function run(app, knownUser = 'ana@bank.example') {
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
    allowActiveTesting: true, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } });
  try { return await checkResetEnumeration(scanner, { baseUrl: `http://127.0.0.1:${app.server.address().port}`, knownUser }); }
  finally { app.server.close(); }
}

test('a reset form that says "no account" for a stranger is reported, after four submissions', async () => {
  const app = application({ enumerates: true });
  const result = await run(app);
  assert.equal(result.findings.length, 1);
  const [f] = result.findings;
  assert.equal(f.cwe, 'CWE-204');
  assert.equal(f.endpoint, '/password-reset');
  assert.match(f.description, /the same when asked twice/);
  assert.equal(app.count(), 4);
});

test('one message for everyone, with the address echoed back, is clean', async () => {
  const result = await run(application());
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
});

test('a fresh anti-forgery token on every page does not read as a difference', async () => {
  const result = await run(application({ tokenPerPage: true }));
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
});

test('an answer that changes on every request is not testable, never a finding', async () => {
  const result = await run(application({ enumerates: true, noisy: true }));
  assert.deepEqual(result.findings, []);
  assert.equal(result.inconclusive, true);
});

test('noise in only one account\'s answers is still not testable', async () => {
  for (const noisyFor of ['known', 'absent']) {
    const result = await run(application({ enumerates: true, noisyFor }));
    assert.deepEqual(result.findings, [], noisyFor);
    assert.equal(result.inconclusive, true, noisyFor);
  }
});

test('a request reference printed on the page, or counted in a script, does not read as a difference', async () => {
  for (const shape of [{ visibleId: true }, { scriptCounter: true }]) {
    const result = await run(application(shape));
    assert.equal(result.ok, true, JSON.stringify(shape));
  }
});

test('a JSON reset answering 404 for a stranger is reported with both statuses', async () => {
  const result = await run(application({ json: true, enumerates: true }));
  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].description, /\(202 and 404\)/);
});

test('a JSON reset with one answer for everyone is clean', async () => {
  const result = await run(application({ json: true }));
  assert.equal(result.ok, true);
});

test('no reset form and nothing at the conventional address: not testable, never "the same answer"', async () => {
  const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  const result = await run({ server });
  assert.equal(result.inconclusive, true);
  assert.equal(result.ok, undefined);
  assert.match(result.reason, /conventional \/api\/password-reset answered 404/);
});

test('a sequential reference printed with every answer does not read as a difference', async () => {
  let n = 0;
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<form method="post" action="/password-reset"><input name="username"><button>Reset password</button></form>');
    }
    req.resume(); req.on('end', () => {
      res.writeHead(202, { 'content-type': 'text/html' }); res.end(`<p>Reset sent. Reference reset-${++n}.</p>`);
    });
  });
  const result = await run({ server }, 'l.chen');
  assert.equal(result.ok, true);
});

test('a sign-in wall in front of everything, or an application shell at the guessed address, is not testable', async () => {
  const wall = http.createServer((req, res) => { req.resume(); res.writeHead(401, { 'content-type': 'text/html' }); res.end('<p>Sign in required.</p>'); });
  const walled = await run({ server: wall });
  assert.equal(walled.inconclusive, true);
  assert.match(walled.reason, /refused it \(401\)/);
  const shell = http.createServer((req, res) => { req.resume(); res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><div id="root"></div>'); });
  const shelled = await run({ server: shell });
  assert.equal(shelled.inconclusive, true);
  assert.match(shelled.reason, /a page rather than an API answer/);
});

test('a found reset form whose submission meets a sign-in wall is not testable', async () => {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<form method="post" action="/password-reset"><input name="username"><button>Reset password</button></form>');
    }
    req.resume(); res.writeHead(403, { 'content-type': 'text/html' }); res.end('<p>Forbidden</p>');
  });
  const result = await run({ server }, 'l.chen');
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /form's own address refused it \(403\)/);
});
