import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkHttpsRedirect, checkSourceMaps, declaredSourceMap } from '../src/checks-passive.mjs';
import { checkPasswordEcho } from '../src/checks-auth.mjs';
import { checkPrototypePollution } from '../src/checks-api.mjs';
import { checkCsvInjection, csvExportLinks, formulaCellIn } from '../src/checks-request.mjs';

/**
 * Five checks, each against a server with the flaw and its corrected twin, so a check that
 * reports everything and a check that reports nothing both fail here.
 */
function serve(handler) {
  return new Promise(resolve => {
    const server = http.createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      handler(req, res, body);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}`, port: server.address().port }));
  });
}
const scannerFor = (extra = {}) => new SecurityScanner({ profile: 'deep', context: { callerMayRunDestructiveScans: true }, scope: {
  enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
  allowActiveTesting: true, allowDestructiveTesting: true, authorizationNote: 'A local server started by this test.', ...extra } });
async function withServer(handler, fn) {
  const lab = await serve(handler);
  try { return await fn(lab); } finally { lab.server.close(); }
}

// ---- HTTP to HTTPS ----------------------------------------------------------------------

test('an HTTPS site whose plain-HTTP door serves the content is reported', () => withServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' }); res.end('<h1>Welcome</h1>');
}, async ({ port }) => {
  const result = await checkHttpsRedirect(scannerFor(), 'https://127.0.0.1:1/', { httpPort: port });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].cwe, 'CWE-319');
}));

test('the twin that redirects plain HTTP to HTTPS passes', () => withServer((req, res) => {
  res.writeHead(301, { location: `https://127.0.0.1${req.url}` }); res.end();
}, async ({ port }) => {
  const result = await checkHttpsRedirect(scannerFor(), 'https://127.0.0.1:1/', { httpPort: port });
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
}));

test('a redirect to another plain-HTTP page that serves content is still the door left open', () => withServer((req, res) => {
  if (req.url === '/') { res.writeHead(302, { location: '/login' }); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end('<form>sign in</form>');
}, async ({ port }) => {
  const result = await checkHttpsRedirect(scannerFor(), 'https://127.0.0.1:1/', { httpPort: port });
  assert.equal(result.findings.length, 1);
}));

test('a site served over plain HTTP alone is not asked, and says why', async () => {
  const result = await checkHttpsRedirect(scannerFor(), 'http://127.0.0.1:9/');
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /plain HTTP/);
});

// ---- Source maps ------------------------------------------------------------------------

const MAP = { version: 3, sources: ['src/pay.ts'], sourcesContent: ['const key = "internal";'], mappings: 'AAAA' };
const inlineMap = `//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(MAP)).toString('base64')}`;

test('a script declaring a map that carries its source is reported, separate file or inline', async () => {
  for (const [script, extra] of [['app(); //# sourceMappingURL=app.js.map', { '/app.js.map': JSON.stringify(MAP) }], [`app();\n${inlineMap}`, {}]]) {
    await withServer((req, res) => {
      const routes = { '/': '<script src="/app.js"></script>', '/app.js': script, ...extra };
      if (!(req.url in routes)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': req.url.endsWith('.map') ? 'application/json' : 'text/html' }); res.end(routes[req.url]);
    }, async ({ base }) => {
      const result = await checkSourceMaps(scannerFor(), `${base}/`);
      assert.equal(result.findings.length, 1, script.slice(0, 40));
      assert.equal(result.findings[0].cwe, 'CWE-540');
    });
  }
});

test('a declared map with no original source, or one that answers 404, passes', async () => {
  for (const extra of [{ '/app.js.map': JSON.stringify({ ...MAP, sourcesContent: undefined }) }, {}]) {
    await withServer((req, res) => {
      const routes = { '/': '<script src="/app.js"></script>', '/app.js': 'app(); //# sourceMappingURL=app.js.map', ...extra };
      if (!(req.url in routes)) { res.writeHead(404); return res.end('nope'); }
      res.writeHead(200); res.end(routes[req.url]);
    }, async ({ base }) => {
      const result = await checkSourceMaps(scannerFor(), `${base}/`);
      assert.deepEqual(result.findings, []);
      assert.equal(result.ok, true);
    });
  }
});

test('the last sourceMappingURL in a script is the one that counts, and a malformed data address is no map', () => {
  assert.equal(declaredSourceMap('//# sourceMappingURL=a.map\n//# sourceMappingURL=b.map', 'http://x/s.js').url, 'http://x/b.map');
  assert.equal(declaredSourceMap('//# sourceMappingURL=data:application/json;base64,!!!', 'http://x/s.js'), null);
});

// ---- Password echoed ----------------------------------------------------------------------

function signInSite(echo) {
  return (req, res, body) => {
    const page = (value = '') => `<form method="post" action="/login"><input name="username"><input type="password" name="password" value="${value}"><button>Sign in</button></form>`;
    res.writeHead(200, { 'content-type': 'text/html' });
    if (req.method === 'POST') {
      const typed = new URLSearchParams(body).get('password') ?? '';
      return res.end(`<p>Wrong password</p>${page(echo ? typed : '')}`);
    }
    res.end(page());
  };
}

test('a failed sign-in that writes the password back into its box is reported', () => withServer(signInSite(true), async ({ base }) => {
  const result = await checkPasswordEcho(scannerFor(), { baseUrl: base, signInPath: '/login', knownUser: 'ada' });
  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].description, /the password box's value/);
}));

test('the twin that re-renders the box empty passes', () => withServer(signInSite(false), async ({ base }) => {
  const result = await checkPasswordEcho(scannerFor(), { baseUrl: base, signInPath: '/login', knownUser: 'ada' });
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
}));

// ---- Prototype pollution ------------------------------------------------------------------

function apiSite(vulnerable, { echoes = false } = {}) {
  const settings = {};
  let stored = {};
  const merge = (target, source) => {
    for (const key of Object.keys(source)) {
      if (!vulnerable && (key === '__proto__' || key === 'constructor' || key === 'prototype')) continue;
      if (typeof source[key] === 'object' && source[key] !== null) {
        if (typeof target[key] !== 'object' || target[key] === null) target[key] = {};
        merge(target[key], source[key]);
      } else target[key] = source[key];
    }
  };
  return (req, res, body) => {
    if (req.method === 'POST') {
      const parsed = JSON.parse(body);
      merge({}, parsed);
      if (echoes) stored = parsed;
    }
    const spaces = echoes ? (stored.qanxtControl ? 10 : 0) : settings['json spaces'];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ orders: [{ id: 1 }] }, null, spaces));
  };
}

test('a body merged into the prototype changes every later answer and is reported, then put back', () => withServer(apiSite(true), async ({ base }) => {
  const result = await checkPrototypePollution(scannerFor(), { baseUrl: base, path: '/api/orders' });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].cwe, 'CWE-1321');
  const after = await fetch(`${base}/api/orders`).then(r => r.text());
  assert.doesNotMatch(after, /\n {10}"/, 'the setting is put back to compact');
}));

test('the twin that refuses __proto__ passes', () => withServer(apiSite(false), async ({ base }) => {
  const result = await checkPrototypePollution(scannerFor(), { baseUrl: base, path: '/api/orders' });
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
}));

test('an endpoint that lays out whatever it was sent is the control failing, not pollution', () => withServer(apiSite(false, { echoes: true }), async ({ base }) => {
  const result = await checkPrototypePollution(scannerFor(), { baseUrl: base, path: '/api/orders' });
  assert.deepEqual(result.findings, []);
  assert.equal(result.inconclusive, true);
}));

test('without destructive testing authorised it is refused before anything is sent', () => withServer(apiSite(true), async ({ base }) => {
  const result = await checkPrototypePollution(scannerFor({ allowDestructiveTesting: false }), { baseUrl: base, path: '/api/orders' });
  assert.equal(result.skipped, true);
  assert.deepEqual(result.findings, []);
}));

// ---- CSV formula injection ----------------------------------------------------------------

function csvSite(neutralise) {
  const names = ['Halvorsen Ltd'];
  return (req, res, body) => {
    if (req.method === 'POST') { names.push(new URLSearchParams(body).get('nickname') ?? ''); res.writeHead(302, { location: '/payees' }); return res.end(); }
    if (req.url === '/payees') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<a href="/payees/export?format=csv">Download CSV</a>'); }
    if (req.url.startsWith('/payees/export')) {
      const cell = v => (neutralise && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
      res.writeHead(200, { 'content-type': 'text/csv' });
      return res.end(`nickname,sort\n${names.map(n => `${cell(n)},40-47-84`).join('\n')}`);
    }
    res.writeHead(404); res.end();
  };
}

test('a formula typed into a form and exported as is is reported', () => withServer(csvSite(false), async ({ base }) => {
  const result = await checkCsvInjection(scannerFor(), { baseUrl: base, writePath: '/payees', field: 'nickname', readPaths: ['/payees'] });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].cwe, 'CWE-1236');
}));

test('the twin that prefixes the cell with a quote passes', () => withServer(csvSite(true), async ({ base }) => {
  const result = await checkCsvInjection(scannerFor(), { baseUrl: base, writePath: '/payees', field: 'nickname', readPaths: ['/payees'] });
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
}));

test('no export anywhere is reported as not testable, never as safe', () => withServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<p>no links</p>'); }, async ({ base }) => {
  const result = await checkCsvInjection(scannerFor(), { baseUrl: base, writePath: '/payees', field: 'nickname', readPaths: ['/payees'] });
  assert.equal(result.inconclusive, true);
}));

test('which cells are live formulas, and which links are exports', () => {
  assert.equal(formulaCellIn('a,b\n=7*7+qanxt1,x', '=7*7+qanxt1'), true);
  assert.equal(formulaCellIn('a,b\n"=7*7+qanxt1",x', '=7*7+qanxt1'), true);
  assert.equal(formulaCellIn("a,b\n'=7*7+qanxt1,x", '=7*7+qanxt1'), false);
  assert.equal(formulaCellIn('a,b\n"\t=7*7+qanxt1",x', '=7*7+qanxt1'), false);
  assert.equal(formulaCellIn('a,b\nnote =7*7+qanxt1,x', '=7*7+qanxt1'), false);
  assert.deepEqual(csvExportLinks('<a href="/r.csv">r</a><a href="/home">Home</a><a href="https://other.test/x.csv">x</a><a href="/report">Export</a>', 'http://app.test/p'),
    ['http://app.test/r.csv', 'http://app.test/report']);
});

// ---- Cases added after mutation showed the tests above did not hold them ------------------

test('a plain-HTTP answer that is neither a redirect nor content is not called the door left open', () => withServer((req, res) => {
  res.writeHead(403, { 'content-type': 'text/plain' }); res.end('Forbidden');
}, async ({ port }) => {
  const result = await checkHttpsRedirect(scannerFor(), 'https://127.0.0.1:1/', { httpPort: port });
  assert.deepEqual(result.findings, []);
  assert.equal(result.inconclusive, true);
}));

test('a map inlined in a script written into the page itself is reported', () => withServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<script>boot();\n${inlineMap}</script>`);
}, async ({ base }) => {
  const result = await checkSourceMaps(scannerFor(), `${base}/`);
  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].description, /inlined/);
}));

test('a link called Export that answers a web page is not read as a CSV file', () => withServer((() => {
  const names = [];
  return (req, res, body) => {
    if (req.method === 'POST') { names.push(new URLSearchParams(body).get('nickname')); res.writeHead(302, { location: '/payees' }); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html' });
    if (req.url === '/payees') return res.end('<a href="/report">Export</a>');
    res.end(`<pre>\n${names.join('\n')}</pre>`);
  };
})(), async ({ base }) => {
  const result = await checkCsvInjection(scannerFor(), { baseUrl: base, writePath: '/payees', field: 'nickname', readPaths: ['/payees'] });
  assert.deepEqual(result.findings, []);
  assert.equal(result.inconclusive, true);
}));
