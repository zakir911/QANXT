import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkOAuthAuthorize, authorizeRequestsIn, FOREIGN_CALLBACK } from '../src/checks-oauth.mjs';

/** An application whose sign-in page links to its own identity provider at /oauth/authorize. */
function app({ sendsState = true, validatesRedirect = true, link = true, refusesByRedirect = false, down = false } = {}) {
  return (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/login') {
      res.writeHead(200, { 'content-type': 'text/html' });
      const q = `response_type=code&amp;client_id=web&amp;redirect_uri=${encodeURIComponent('http://' + req.headers.host + '/callback')}${sendsState ? '&amp;state=k3j4h5' : ''}`;
      return res.end(link ? `<a href="/oauth/authorize?${q}">Sign in with Company ID</a>` : '<form method=post><input type=password name=p></form>');
    }
    if (u.pathname === '/oauth/authorize' && down) { res.writeHead(503); return res.end('maintenance'); }
    if (u.pathname === '/oauth/authorize') {
      const target = u.searchParams.get('redirect_uri');
      if (validatesRedirect && target !== `http://${req.headers.host}/callback`) {
        if (refusesByRedirect) { res.writeHead(302, { location: '/oauth/error?error=invalid_request' }); return res.end(); }
        res.writeHead(400, { 'content-type': 'text/plain' }); return res.end('invalid redirect_uri');
      }
      res.writeHead(302, { location: `${target}?code=abc123${u.searchParams.get('state') ? `&state=${u.searchParams.get('state')}` : ''}` });
      return res.end();
    }
    res.writeHead(404); res.end();
  };
}
function serve(handler) {
  return new Promise(resolve => { const server = http.createServer(handler); server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })); });
}
const scanner = () => new SecurityScanner({ profile: 'deep', scope: { enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
  allowActiveTesting: true, authorizationNote: 'A local server started by this test.' } });
async function run(options) { const lab = await serve(app(options)); try { return await checkOAuthAuthorize(scanner(), lab.base, { pages: ['/', '/login'] }); } finally { lab.server.close(); } }

test('a provider that redirects to any redirect_uri is reported, with the Location it gave', async () => {
  const r = await run({ validatesRedirect: false });
  assert.deepEqual(r.findings.map(f => f.category), ['OAuthRedirectUriNotValidated']);
  assert.match(r.findings[0].description, /qanxt-oauth-probe\.invalid\/callback\?code=abc123/);
});

test('an authorize link without state is reported', async () => {
  const r = await run({ sendsState: false });
  assert.deepEqual(r.findings.map(f => f.category), ['OAuthMissingState']);
  assert.match(r.findings[0].description, /no code_challenge either/);
});

test('the twin with state and an exact redirect_uri is sound', async () => {
  const r = await run({});
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /carries a state value; a changed redirect_uri answered 400/);
});

test('an application with no authorize link is not asked, rather than sound', async () => {
  const r = await run({ link: false });
  assert.equal(r.inconclusive, true);
});

test('authorize requests are read from links and GET forms, and a POST form is not one', () => {
  const found = authorizeRequestsIn(`<a href="https://id.test/authorize?response_type=code&amp;client_id=a&amp;redirect_uri=x">x</a>
    <form action="https://id.test/authorize"><input type=hidden name=response_type value=token><input type=hidden name=client_id value=b></form>
    <form method=post action="https://id.test/authorize"><input name=response_type value=code><input name=client_id value=c></form>`, 'http://app.test/');
  assert.equal(found.length, 2);
  assert.ok(found[1].includes('client_id=b'));
  assert.equal(FOREIGN_CALLBACK.endsWith('.invalid/callback'), true);
});

test('a provider that refuses by redirecting to its own error page is sound', async () => {
  const r = await run({ refusesByRedirect: true });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /answered 302 to \/oauth\/error/);
});

test('a provider refusing the application\'s own request says nothing about redirect_uri', async () => {
  const r = await run({ down: true });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /answered 503, so a refusal of a changed one would say nothing/);
});

test('a link carrying a client id alone is not an authorize request', () => {
  assert.deepEqual(authorizeRequestsIn('<a href="/admin/apps?client_id=web">Manage app</a>', 'http://app.test/'), []);
});
