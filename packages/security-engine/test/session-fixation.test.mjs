import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { SecurityScanner } from '../src/engine.mjs';
import { checkSessionFixation } from '../src/checks-auth.mjs';

/**
 * Session fixation, decided by what the identifier handed out before sign-in does afterwards.
 *
 * Driven against a real HTTP server, one per shape, because the whole question is about cookies
 * travelling through real Set-Cookie and Cookie headers. The shapes are the ones the check has
 * to tell apart: an application that keeps the anonymous identifier (the defect), one that
 * issues a new one and retires the old (correct), one that issues a new one and leaves the old
 * working (the same defect, with a Set-Cookie line that makes it look fixed), one whose
 * pre-sign-in cookie was never a session (correct), and one whose page varies with merely
 * holding a cookie (nothing can be claimed).
 */
function application(shape) {
  const sessions = new Map(); // sid -> username | null
  const fresh = () => randomBytes(8).toString('hex');
  const cookieOf = (req, name) => {
    const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.cookie ?? '');
    return m ? m[1] : null;
  };
  const form = '<form method="post" action="/login"><input name="username"><input type="password" name="password"><button>Sign in</button></form>';

  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/login' && req.method === 'GET') {
      if (shape === 'no-form') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<div id="root"></div>'); }
      const headers = { 'content-type': 'text/html' };
      if (shape === 'no-cookie') { res.writeHead(200, headers); return res.end(form); }
      const sid = fresh();
      sessions.set(sid, null);
      headers['set-cookie'] = shape === 'csrf-only' ? `csrf=${sid}; Path=/` : `sid=${sid}; Path=/; HttpOnly`;
      res.writeHead(200, headers);
      return res.end(form);
    }
    if (url.pathname === '/login' && req.method === 'POST') {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        const fields = new URLSearchParams(body);
        if (fields.get('username') !== 'ana' || fields.get('password') !== 'pw') {
          res.writeHead(200, { 'content-type': 'text/html' });
          return res.end(`<p>Wrong password</p>${form}`);
        }
        const headers = { location: shape === 'public-landing' ? '/welcome' : '/dashboard' };
        const old = cookieOf(req, 'sid');
        if (shape === 'fixates' || shape === 'cookie-varies' || shape === 'public-landing') {
          sessions.set(old, 'ana');
        } else {
          const sid = fresh();
          sessions.set(sid, 'ana');
          if (shape === 'rotates') sessions.delete(old);
          if (shape === 'rotates-old-valid') sessions.set(old, 'ana');
          headers['set-cookie'] = `sid=${sid}; Path=/; HttpOnly`;
        }
        res.writeHead(302, headers);
        res.end();
      });
      return;
    }
    if (url.pathname === '/welcome') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<h1>Welcome to the portal</h1>');
    }
    if (url.pathname === '/dashboard') {
      const sid = cookieOf(req, 'sid');
      if (shape === 'cookie-varies' && sid !== null) {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end('<h1>Welcome back</h1>'.padEnd(400, ' '));
      }
      if (sid !== null && sessions.get(sid)) {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end(`<h1>Welcome ${sessions.get(sid)}</h1>`.padEnd(400, ' '));
      }
      res.writeHead(302, { location: '/login' });
      return res.end();
    }
    res.writeHead(404);
    res.end();
  });
}

async function run(shape, credentials = { username: 'ana', password: 'pw' }) {
  const server = application(shape);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const scanner = new SecurityScanner({
    profile: 'standard',
    scope: {
      enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
      allowActiveTesting: true, allowDestructiveTesting: false,
      authorizationNote: 'A local server started by this test.'
    }
  });
  try {
    return await checkSessionFixation(scanner, { baseUrl, credentials });
  } finally {
    server.close();
  }
}

test('an identifier kept through sign-in is reported', async () => {
  const result = await run('fixates');
  assert.equal(result.findings.length, 1);
  const [f] = result.findings;
  assert.equal(f.cwe, 'CWE-384');
  assert.equal(f.httpMethod, 'POST');
  assert.match(f.endpoint, /\/login$/);
  assert.match(f.description, /sid was not renewed/);
  assert.match(f.description, /\/dashboard/);
  assert.equal(f.exchanges.length, 5);
});

test('a landing page that renders for anyone is passed over for one that can tell', async () => {
  const result = await run('public-landing');
  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].description, /read http:\/\/127\.0\.0\.1:\d+\/dashboard as the signed-in/);
});

test('a new identifier with the old one retired is correct', async () => {
  const result = await run('rotates');
  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
  assert.match(result.detail, /renewed at sign-in: sid/);
});

test('a new identifier with the old one still working is the same defect', async () => {
  const result = await run('rotates-old-valid');
  assert.equal(result.findings.length, 1);
  assert.doesNotMatch(result.findings[0].description, /not renewed/);
});

test('a pre-sign-in cookie that was never a session is not this defect', async () => {
  const result = await run('csrf-only');
  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
});

test('no cookie before sign-in leaves nothing to plant', async () => {
  const result = await run('no-cookie');
  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
  assert.match(result.detail, /sets no cookie before sign-in/);
});

test('a page that varies with holding any cookie cannot answer, and says so', async () => {
  const result = await run('cookie-varies');
  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /never signed in/);
});

test('a sign-in that did not take is not evidence either way', async () => {
  const result = await run('fixates', { username: 'ana', password: 'wrong' });
  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
});

test('no served sign-in form is not testable, not safe', async () => {
  const result = await run('no-form');
  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /not testable rather than as safe/);
});
