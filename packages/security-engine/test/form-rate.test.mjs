import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkFormSubmissionRate, submissionPurposeOf, readPostForms } from '../src/checks-logic.mjs';

/**
 * Three forms that cost something, each carrying a fresh anti-forgery token, and a limit that
 * can be switched on in three different shapes: 429, a sentence in a 200, or a 423 status.
 */
function app({ limit = null, after = 5 } = {}) {
  const counts = {}; let token = 0; const tokens = new Set();
  const page = (body) => { const t = `t${++token}`; tokens.add(t); return `<form method="post"><input type="hidden" name="csrf" value="${t}">${body}<button>Go</button></form>`; };
  return {
    counts,
    handler: (req, res) => {
      const u = new URL(req.url, 'http://x');
      const html = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'text/html', ...headers }); res.end(body); };
      if (req.method === 'GET') {
        if (u.pathname === '/register') return html(200, page('<input type="email" name="email" required><input type="password" name="password" required>'));
        if (u.pathname === '/forgot-password') return html(200, page('<input type="email" name="email" required>'));
        if (u.pathname === '/verify') return html(200, page('<input type="text" name="otp" inputmode="numeric" required>'));
        if (u.pathname === '/login') return html(200, page('<input type="email" name="email"><input type="password" name="password">'));
        return html(404, 'no');
      }
      let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
        const f = new URLSearchParams(body);
        if (!tokens.delete(f.get('csrf'))) return html(403, 'bad token');
        counts[u.pathname] = (counts[u.pathname] ?? 0) + 1;
        if (limit && counts[u.pathname] > after) {
          if (limit === '429') return html(429, 'slow', { 'retry-after': '60' });
          if (limit === 'words') return html(200, '<p>Too many attempts. Try again in 10 minutes.</p>');
          if (limit === 'status') return html(423, '<p>Locked</p>');
        }
        if (u.pathname === '/verify') return html(400, '<p>That code is not right.</p>');
        return html(200, '<p>Thanks, check your email.</p>');
      });
    }
  };
}
function serve(handler) {
  return new Promise(resolve => { const server = http.createServer(handler); server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })); });
}
const scanner = () => new SecurityScanner({ profile: 'deep', context: { callerMayRunDestructiveScans: true }, scope: { enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
  allowActiveTesting: true, allowDestructiveTesting: true, authorizationNote: 'A local server started by this test.' } });
async function run(page, options) {
  const a = app(options); const lab = await serve(a.handler);
  try { return { r: await checkFormSubmissionRate(scanner(), { baseUrl: lab.base, page }), counts: a.counts }; } finally { lab.server.close(); }
}

for (const [page, category] of [['/register', 'NoSubmissionRateLimit'], ['/forgot-password', 'NoSubmissionRateLimit'], ['/verify', 'OneTimeCodeGuessable']]) {
  test(`${page} with no limit is reported, after twelve submissions that each reached the form`, async () => {
    const { r, counts } = await run(page);
    assert.deepEqual(r.findings.map(f => f.category), [category], JSON.stringify(r).slice(0, 300));
    assert.equal(counts[page], 12, 'every submission carried a valid token and reached the handler');
  });
}

for (const limit of ['429', 'words', 'status']) {
  test(`a limit shaped as ${limit} is a limit`, async () => {
    const { r } = await run('/verify', { limit });
    assert.deepEqual(r.findings, [], JSON.stringify(r).slice(0, 300));
    assert.equal(r.ok, true);
  });
}

test('a sign-in form is not a sign-up, and a page with no such form is not asked', async () => {
  const { r } = await run('/login');
  assert.equal(r.inconclusive, true);
  const forms = readPostForms('<form method=post action="/login"><input type=email name=email><input type=password name=password></form>', 'http://a.test/login');
  assert.equal(submissionPurposeOf(forms[0], 'http://a.test/login'), null);
  const reg = readPostForms('<form method=post action="/account/create"><input type=email name=email><input type=password name=pw></form>', 'http://a.test/register');
  assert.equal(submissionPurposeOf(reg[0], 'http://a.test/register'), 'sign-up');
  const pin = readPostForms('<form method=post><input name=pin><input type=password name=password></form>', 'http://a.test/x');
  assert.equal(submissionPurposeOf(pin[0], 'http://a.test/x'), null, 'a PIN beside a password is a sign-in');
});

test('codes and addresses differ on every submission', async () => {
  const seen = [];
  const lab = await serve((req, res) => {
    if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<form method=post><input name=otp></form>'); }
    let b = ''; req.on('data', c => { b += c; }); req.on('end', () => { seen.push(new URLSearchParams(b).get('otp')); res.writeHead(400); res.end('wrong'); });
  });
  try { await checkFormSubmissionRate(scanner(), { baseUrl: lab.base, page: '/verify' }); } finally { lab.server.close(); }
  assert.equal(new Set(seen).size, 12);
});

test('a throttling sentence in an ordinary 200 is a limit, on a form whose status never changes', async () => {
  const { r } = await run('/register', { limit: 'words' });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
  assert.match(r.detail, /submission 6 of 12 was slowed \(200, "Too many"\)/);
});

test('a 429 from the very first submission is a limit, with no change of answer to give it away', async () => {
  const { r } = await run('/register', { limit: '429', after: 0 });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
  assert.match(r.detail, /submission 1 of 12 was slowed \(429/);
});

test('a form that refuses every submission was never reached, and says so', async () => {
  const lab = await serve((req, res) => {
    if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<form method=post><input name=otp></form>'); }
    req.resume(); req.on('end', () => { res.writeHead(403); res.end('no'); });
  });
  try {
    const r = await checkFormSubmissionRate(scanner(), { baseUrl: lab.base, page: '/verify' });
    assert.equal(r.inconclusive, true);
    assert.deepEqual(r.findings, []);
  } finally { lab.server.close(); }
});
