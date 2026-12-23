import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkHostVariants, checkOldApiVersions, checkPathVariants, checkUndeclaredSignIn, pathVariants, versionOf }
  from '../src/checks-variants.mjs';

/**
 * Other names for the same thing, each against a server with the flaw and its corrected twin,
 * so a check that reports everything and one that reports nothing both fail here.
 */
function serve(handler) {
  return new Promise(resolve => {
    const server = http.createServer(async (req, res) => {
      let body = ''; for await (const c of req) body += c;
      handler(req, res, body);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}
const scanner = () => new SecurityScanner({ profile: 'deep', context: { callerMayRunDestructiveScans: true }, scope: {
  enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
  allowActiveTesting: true, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } });
async function withServers(handlers, fn) {
  const labs = await Promise.all(handlers.map(serve));
  try { return await fn(...labs); } finally { labs.forEach(l => l.server.close()); }
}
const html = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'text/html', ...headers }); res.end(body); };
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

// ---- www and the bare host -----------------------------------------------------------------

test('both host forms serving content is reported; one redirecting to the other passes', () => withServers([
  (q, r) => html(r, 200, '<h1>Shop</h1>'),
  (q, r) => html(r, 200, '<h1>Shop</h1>'),
  (q, r) => { r.writeHead(301, { location: 'http://127.0.0.1:1/' }); r.end(); }
], async (main, alsoServes, redirects) => {
  const flawed = await checkHostVariants(scanner(), main.base, { variantUrl: alsoServes.base });
  assert.equal(flawed.findings.length, 1);
  assert.match(flawed.findings[0].title, /served at both/);
  const mainHost = new URL(main.base).host;
  const twin = await checkHostVariants(scanner(), main.base, {
    variantUrl: redirects.base.replace(/:\d+$/, `:${new URL(redirects.base).port}`) });
  // The twin redirects to 127.0.0.1:1, which is not the main host, so it must not pass as "one address".
  assert.equal(twin.findings.length, 0);
  assert.equal(twin.inconclusive, true);
  const good = await withServers([(q, r) => { r.writeHead(301, { location: `http://${mainHost}/` }); r.end(); }],
    lab => checkHostVariants(scanner(), main.base, { variantUrl: lab.base }));
  assert.equal(good.ok, true, good.reason);
  assert.deepEqual(good.findings, []);
}));

test('an IP address has no www form and is not asked', async () => {
  const r = await checkHostVariants(scanner(), 'http://127.0.0.1:9/');
  assert.equal(r.inconclusive, true);
  assert.match(r.reason, /no www form/);
});

// ---- older API versions --------------------------------------------------------------------

test('the version parser', () => {
  assert.deepEqual(versionOf('/api/v3/orders/1'), { prefix: '/api/', version: 3, rest: 'orders/1', letter: 'v' });
  assert.equal(versionOf('/api/orders'), null);
});

const versioned = ({ oldServed, oldProtected }) => (q, r) => {
  const signedIn = Boolean(q.headers.authorization);
  if (q.url.startsWith('/api/v2/orders')) return signedIn ? json(r, 200, [{ id: 1 }]) : json(r, 401, { error: 'sign in' });
  if (oldServed && q.url.startsWith('/api/v1/orders')) return (oldProtected && !signedIn) ? json(r, 401, { error: 'sign in' }) : json(r, 200, [{ id: 1, card: '4111' }]);
  json(r, 404, { error: 'not found' });
};

test('an older version serving signed out what the current one refuses is reported as missing authorisation', () => withServers([versioned({ oldServed: true, oldProtected: false })], async lab => {
  const r = await checkOldApiVersions(scanner(), lab.base, { endpoints: ['/api/v2/orders'] });
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].cwe, 'CWE-862');
  assert.equal(r.findings[0].endpoint, '/api/v1/orders');
}));

test('the twin that retired version 1 passes; one that protects it too reports nothing either', () => withServers([
  versioned({ oldServed: false }), versioned({ oldServed: true, oldProtected: true })
], async (retired, protectedOld) => {
  const a = await checkOldApiVersions(scanner(), retired.base, { endpoints: ['/api/v2/orders'] });
  assert.equal(a.ok, true, a.reason);
  const b = await checkOldApiVersions(scanner(), protectedOld.base, { endpoints: ['/api/v2/orders'] });
  assert.deepEqual(b.findings, [], 'an old version that refuses signed out does not answer with JSON 2xx');
}));

test('an application answering every version is unanswerable, not clean', () => withServers([(q, r) => json(r, 200, { ok: true })], async lab => {
  const r = await checkOldApiVersions(scanner(), lab.base, { endpoints: ['/api/v2/orders'] });
  assert.deepEqual(r.findings, []);
  assert.equal(r.inconclusive, true);
  assert.match(r.reason, /version 97/);
}));

// ---- the same protected path, spelt differently --------------------------------------------

test('the spellings tried', () => {
  assert.deepEqual(pathVariants('/admin').sort(), ['//admin', '/%61dmin', '/Admin', '/ADMIN', '/admin/', '/admin;.css'].sort());
  assert.deepEqual(pathVariants('/'), []);
});

const guarded = ({ caseInsensitiveRouter }) => (q, r) => {
  const signedIn = q.headers.cookie === 'sid=ok';
  const path = new URL(q.url, 'http://x').pathname;
  const routed = caseInsensitiveRouter ? path.toLowerCase() : path;
  if (routed === '/admin') {
    // The guard only knows the exact spelling, as a rule written in front of a router does.
    if (path === '/admin' && !signedIn) { r.writeHead(302, { location: '/login' }); return r.end(); }
    return html(r, 200, '<title>Back office</title><h1>Back office</h1>');
  }
  if (path === '/login') return html(r, 200, '<form><input type=password></form>');
  html(r, 404, 'not found');
};

test('a guard written for /admin and a router that also serves /ADMIN is reported', () => withServers([guarded({ caseInsensitiveRouter: true })], async lab => {
  const r = await checkPathVariants(scanner(), lab.base, { path: '/admin', actor: { label: 'admin', cookie: 'sid=ok' } });
  assert.equal(r.findings.length, 1, r.reason);
  assert.equal(r.findings[0].parameter, '/ADMIN');
  assert.equal(r.findings[0].cwe, 'CWE-863');
}));

test('the twin whose router serves only the exact path passes', () => withServers([guarded({ caseInsensitiveRouter: false })], async lab => {
  const r = await checkPathVariants(scanner(), lab.base, { path: '/admin', actor: { label: 'admin', cookie: 'sid=ok' } });
  assert.deepEqual(r.findings, []);
  assert.equal(r.ok, true, r.reason);
}));

test('a page open to everyone has no refusal to get round', () => withServers([(q, r) => html(r, 200, '<title>Home</title>')], async lab => {
  const r = await checkPathVariants(scanner(), lab.base, { path: '/home', actor: { label: 'a', cookie: 'sid=ok' } });
  assert.equal(r.inconclusive, true);
  assert.match(r.reason, /no refusal/);
}));

test('a catch-all that answers the protected title everywhere proves nothing', () => withServers([(q, r) => {
  if (q.url === '/admin' && q.headers.cookie !== 'sid=ok') return html(r, 403, 'no');
  html(r, 200, '<title>Back office</title>');
}], async lab => {
  const r = await checkPathVariants(scanner(), lab.base, { path: '/admin', actor: { label: 'a', cookie: 'sid=ok' } });
  assert.deepEqual(r.findings, []);
  assert.equal(r.inconclusive, true);
}));

// ---- sign-in endpoints nobody linked to ----------------------------------------------------

const legacyLogin = ({ throttled }) => {
  let tries = 0;
  return (q, r) => {
    if (q.url === '/api/mobile/login' && q.method === 'POST') {
      tries++;
      if (throttled && tries > 3) return json(r, 429, { error: 'too many attempts' });
      return json(r, 401, { error: 'invalid username or password' });
    }
    json(r, 404, { error: 'not found' });
  };
};

test('an old mobile sign-in that never slows down is reported', () => withServers([legacyLogin({ throttled: false })], async lab => {
  const r = await checkUndeclaredSignIn(scanner(), lab.base, { declared: ['/login'] });
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].endpoint, '/api/mobile/login');
  assert.equal(r.findings[0].cwe, 'CWE-307');
}));

test('the twin that throttles it is found and passes', () => withServers([legacyLogin({ throttled: true })], async lab => {
  const r = await checkUndeclaredSignIn(scanner(), lab.base, { declared: ['/login'] });
  assert.deepEqual(r.findings, []);
  assert.equal(r.ok, true);
  assert.match(r.detail, /\/api\/mobile\/login/);
}));

test('an application with no other sign-in reports none, and a catch-all 401 is unanswerable', () => withServers([
  (q, r) => json(r, 404, { error: 'not found' }), (q, r) => json(r, 401, { error: 'invalid credentials' })
], async (none, everywhere) => {
  const a = await checkUndeclaredSignIn(scanner(), none.base);
  assert.equal(a.ok, true);
  const b = await checkUndeclaredSignIn(scanner(), everywhere.base);
  assert.equal(b.inconclusive, true);
}));

test('a declared sign-in is not re-reported as undeclared', () => withServers([legacyLogin({ throttled: false })], async lab => {
  const r = await checkUndeclaredSignIn(scanner(), lab.base, { declared: ['/api/mobile/login'] });
  assert.deepEqual(r.findings, []);
}));

test('an old version open beside an open current one is reported only as still served, at Low', () => withServers([(q, r) => {
  if (q.url.startsWith('/api/v2/') || q.url.startsWith('/api/v1/')) return json(r, 200, [{ id: 1 }]);
  json(r, 404, {});
}], async lab => {
  const r = await checkOldApiVersions(scanner(), lab.base, { endpoints: ['/api/v2/orders'] });
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].cwe, 'CWE-1059');
  assert.equal(r.findings[0].category, 'RetiredApiVersion');
}));

test('an old version answering an HTML page is not an API answering', () => withServers([(q, r) => {
  if (q.url.startsWith('/api/v2/')) return json(r, 401, {});
  if (q.url.startsWith('/api/v1/')) return html(r, 200, '<html><body>Our API moved to v2</body></html>');
  json(r, 404, {});
}], async lab => {
  const r = await checkOldApiVersions(scanner(), lab.base, { endpoints: ['/api/v2/orders'] });
  assert.deepEqual(r.findings, []);
}));

test('a doubled slash reaches the server as a doubled slash, not as another host', () => withServers([(q, r) => {
  if (q.url === '/admin') return q.headers.cookie === 'sid=ok' ? html(r, 200, '<title>Back office</title>') : html(r, 403, 'no');
  if (q.url === '//admin') return html(r, 200, '<title>Back office</title>');
  html(r, 404, 'not found');
}], async lab => {
  const r = await checkPathVariants(scanner(), lab.base, { path: '/admin', actor: { label: 'a', cookie: 'sid=ok' } });
  assert.equal(r.findings.length, 1, r.reason);
  assert.equal(r.findings[0].parameter, '//admin');
}));

test('a variant answering a sign-in page, or other content, is not the protected page', () => withServers([(q, r) => {
  const path = q.url;   // raw: new URL('//admin', base) would read it as a host
  if (path === '/admin') return q.headers.cookie === 'sid=ok' ? html(r, 200, '<title>Back office</title>') : html(r, 403, 'no');
  if (path === '/ADMIN') return html(r, 200, '<title>Back office</title><form><input type=password></form>');
  if (path === '//admin') return html(r, 200, '<title>Welcome</title><p>Public home</p>');
  html(r, 404, 'not found');
}], async lab => {
  const r = await checkPathVariants(scanner(), lab.base, { path: '/admin', actor: { label: 'a', cookie: 'sid=ok' } });
  assert.deepEqual(r.findings, [], r.findings.map(f => f.parameter).join());
  assert.equal(r.ok, true);
}));
