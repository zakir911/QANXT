import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkMisconfiguration, disallowedPaths } from '../src/checks-passive.mjs';

/**
 * Four probes for files that should not be served, and what makes a 200 mean anything.
 *
 * The whole test was `status === 200`, and the check's own comment admitted the cost: "an
 * application answering 200 with its index page for every unknown path would satisfy it". That
 * application is every single-page application. Driven against the `clinic-spa` lab target in a
 * real process, which answers 200 with the same 244-byte shell to every address:
 *
 *   CWE-489 /debug       A debug endpoint is reachable
 *   CWE-548 /files       A directory listing is served
 *   CWE-540 /app.js.map  A JavaScript source map is served
 *   CWE-538 /.env        An environment file is reachable   <- impact: credentials
 *
 * Four findings, four false, and the last tells a team their credentials are on the internet.
 *
 * Two things decide it now: a control request to a path that cannot exist, and whether the body
 * is the format the probe's own name describes.
 */
const SHELL = '<!doctype html><html lang="en"><head><meta charset="utf-8">'
  + '<title>Clinic Scheduler</title></head><body><div id="root"></div>'
  + '<script src="/app.js"></script></body></html>';
const ENV_FILE = '# generated\nDATABASE_URL=postgres://user:pw@db/app\nSTRIPE_KEY=sk_live_9f3a\n';
const SOURCE_MAP = JSON.stringify({ version: 3, file: 'app.js', sources: ['src/index.ts'], mappings: 'AAAA' });
const LISTING = '<html><head><title>Index of /files</title></head><body><h1>Index of /files</h1>'
  + '<a href="../">[To Parent Directory]</a></body></html>';

/** Answers each path from a map; anything unlisted gets `fallback`. */
function serve(map, fallback = { status: 404, body: '{"error":"not_found"}' }) {
  const asked = [];
  return {
    asked,
    async request({ url }) {
      const path = new URL(url).pathname;
      asked.push(path);
      const answer = map[path] ?? fallback;
      return { allowed: true, status: answer.status, responseBody: answer.body,
               headers: { get: () => null } };
    }
  };
}

test('an application that answers 200 to every address reports nothing reachable', async () => {
  // clinic-spa's exact shape, including the control.
  const scanner = serve({}, { status: 200, body: SHELL });

  const result = await checkMisconfiguration(scanner, 'http://clinic.test');

  assert.equal(result.findings.length, 0,
    `reported: ${result.findings.map(f => `${f.cwe} ${f.endpoint}`).join(', ')}`);
  assert.equal(result.inconclusive, true, 'and not a pass either');
  assert.match(result.reason, /an address that cannot exist/);
  assert.ok(result.observations.some(o => o.control === true && o.status === 200),
    'the control is recorded, so a reader can see why');
});

test('a real directory listing and a real source map are still found, and corroborated', async () => {
  // The paired acceptance case, taken from the security lab's own bodies. Without it, a fix
  // that reported nothing at all would satisfy the test above.
  const scanner = serve({ '/files': { status: 200, body: LISTING },
                          '/app.js.map': { status: 200, body: SOURCE_MAP } });

  const result = await checkMisconfiguration(scanner, 'http://lab.test');

  assert.deepEqual(result.findings.map(f => f.cwe).sort(), ['CWE-540', 'CWE-548']);
  for (const finding of result.findings) {
    assert.match(finding.description, /the body is in the format that name describes/);
    assert.equal(finding.confidence, 'Medium',
      'the body being the format its name describes is a second signal, so it is not Low');
  }
});

test('a .env that is really the application shell is not a .env', async () => {
  // The one that matters most: CWE-538 carries "credentials" as its impact, so a false one is
  // the most expensive row this check can print.
  const scanner = serve({ '/.env': { status: 200, body: SHELL } });

  const result = await checkMisconfiguration(scanner, 'http://app.test');

  assert.equal(result.findings.length, 0);
  assert.equal(result.observations.find(o => o.path === '/.env').looksLikeTheArtefact, false);
});

test('a real .env is found even where the application serves one by mistake', async () => {
  const scanner = serve({ '/.env': { status: 200, body: ENV_FILE } });

  const result = await checkMisconfiguration(scanner, 'http://app.test');

  const finding = result.findings.find(f => f.cwe === 'CWE-538');
  assert.ok(finding, `expected the .env finding, got ${JSON.stringify(result.findings.map(f => f.cwe))}`);
  assert.equal(finding.confidence, 'Medium');
  assert.equal(result.observations.find(o => o.path === '/.env').looksLikeTheArtefact, true);
});

test('a 200 whose body is the wrong format is not the artefact, control or no control', async () => {
  // The content tests on their own, with the control answering 404 so nothing else can reject
  // these. Written because the first fixtures used the application shell for every wrong body:
  // `JSON.parse` throws on HTML, so the source-map test passed with its two required fields
  // deleted, and the listing test passed with its pattern replaced by `true`.
  //
  // These three are what a real application serves at those addresses: a JSON API error, a
  // bundle, and a rendered page that merely mentions files.
  const scanner = serve({
    '/app.js.map': { status: 200, body: '{"error":"not_found","path":"/app.js.map"}' },
    '/.env': { status: 200, body: 'export const config = { key: "x" };\n' },
    '/files': { status: 200, body: '<h1>Your files</h1><p>Nothing uploaded yet.</p>' }
  });

  const result = await checkMisconfiguration(scanner, 'http://app.test');

  assert.equal(result.findings.length, 0,
    `reported: ${result.findings.map(f => `${f.cwe} ${f.endpoint}`).join(', ')}`);
  for (const path of ['/app.js.map', '/.env', '/files']) {
    assert.equal(result.observations.find(o => o.path === path).looksLikeTheArtefact, false, path);
  }
});

test('a debug endpoint has no format, so the control is its whole evidence', async () => {
  // `/debug` can answer anything at all, so there is nothing to recognise. On an application
  // that answers 404 to an address that cannot exist, a 200 here is a real statement; on one
  // that answers 200 to everything it is not, and the branch above already withheld it.
  const found = await checkMisconfiguration(
    serve({ '/debug': { status: 200, body: '{"uptime":421,"queues":{"discovery":0}}' } }),
    'http://app.test');

  assert.deepEqual(found.findings.map(f => f.cwe), ['CWE-489']);
  assert.match(found.findings[0].description, /a path that cannot exist answered 404/);
  assert.equal(found.findings[0].confidence, 'Low',
    'status and a control are one signal, not two');
});

test('the control is one request, asked once, before the probes', async () => {
  const scanner = serve({});
  await checkMisconfiguration(scanner, 'http://app.test');

  assert.equal(scanner.asked[0], '/qanxt-this-address-has-never-existed-9f3a2b');
  assert.equal(scanner.asked.filter(p => p.startsWith('/qanxt-')).length, 1,
    'four probes must not cost four controls');
  // The list is frozen on purpose: adding a probe is a decision, and this is where it shows.
  assert.deepEqual(scanner.asked.slice(1), ['/debug', '/files', '/app.js.map', '/.env',
    '/uploads/', '/backup/', '/.git/HEAD', '/backup.sql', '/dump.sql', '/phpinfo.php',
    '/server-status', '/actuator/env', '/.DS_Store', '/crossdomain.xml', '/clientaccesspolicy.xml',
    '/phpmyadmin/', '/adminer.php', '/console', '/jmx-console/', '/manager/html', '/_profiler/',
    '/elmah.axd', '/trace.axd', '/actuator', '/examples/', '/wp-admin/install.php', '/solr/',
    '/graphiql', '/web.config',
    '/robots.txt']);
});

// The artefacts a person testing by hand tries first. Each is decided on its content: the shell
// a single-page application answers with must report none of them, and the real thing must.
const ARTEFACTS = {
  '/.git/HEAD': ['ref: refs/heads/main\n', 'CWE-527'],
  '/backup.sql': ['CREATE TABLE users (id int);\nINSERT INTO users VALUES (1);', 'CWE-530'],
  '/dump.sql': ['-- dump\nCREATE TABLE a (b int);\nINSERT INTO a VALUES (2);', 'CWE-530'],
  '/phpinfo.php': ['<html><head><title>phpinfo()</title></head></html>', 'CWE-200'],
  '/server-status': ['<html><head><title>Apache Status</title></head></html>', 'CWE-200'],
  '/actuator/env': ['{"activeProfiles":[],"propertySources":[{"name":"systemEnvironment"}]}', 'CWE-215'],
  '/.DS_Store': ['\x00\x00\x00\x01Bud1\x00\x00', 'CWE-538'],
  '/uploads/': [LISTING, 'CWE-548'],
  '/backup/': [LISTING, 'CWE-548']
};

for (const [path, [body, cwe]] of Object.entries(ARTEFACTS)) {
  test(`${path} served as itself is reported as ${cwe}`, async () => {
    const found = await checkMisconfiguration(serve({ [path]: { status: 200, body } }), 'http://app.test');
    assert.deepEqual(found.findings.map(f => [f.endpoint, f.cwe]), [[path, cwe]]);
  });
}

test('a single-page application answering its shell to every new probe reports none of them', async () => {
  const found = await checkMisconfiguration(serve({}, { status: 200, body: SHELL }), 'http://app.test');
  assert.deepEqual(found.findings, []);
  assert.equal(found.inconclusive, true);
  assert.match(found.reason, /these 29 probes/);
});

// WSTG-CONF-08. A cross-domain policy is what the file is for; trusting every domain is the finding.
const OPEN_FLASH = '<?xml version="1.0"?><cross-domain-policy><allow-access-from domain="*" /></cross-domain-policy>';
const NAMED_FLASH = '<?xml version="1.0"?><cross-domain-policy><allow-access-from domain="partner.example.com" /></cross-domain-policy>';
const OPEN_SILVERLIGHT = '<?xml version="1.0"?><access-policy><cross-domain-access><policy><allow-from><domain uri="*"/></allow-from></policy></cross-domain-access></access-policy>';
const NAMED_SILVERLIGHT = OPEN_SILVERLIGHT.replace('uri="*"', 'uri="https://partner.example.com"');

test('a Flash cross-domain policy trusting every domain is reported', async () => {
  const found = await checkMisconfiguration(serve({ '/crossdomain.xml': { status: 200, body: OPEN_FLASH } }), 'http://app.test');
  assert.deepEqual(found.findings.map(f => [f.endpoint, f.cwe, f.category]),
    [['/crossdomain.xml', 'CWE-942', 'PermissiveCrossDomainPolicy']]);
});

test('a Flash cross-domain policy naming its partners is not', async () => {
  const found = await checkMisconfiguration(serve({ '/crossdomain.xml': { status: 200, body: NAMED_FLASH } }), 'http://app.test');
  assert.deepEqual(found.findings, []);
});

test('a Silverlight client access policy trusting every domain is reported, and one naming a partner is not', async () => {
  const open = await checkMisconfiguration(serve({ '/clientaccesspolicy.xml': { status: 200, body: OPEN_SILVERLIGHT } }), 'http://app.test');
  assert.deepEqual(open.findings.map(f => f.endpoint), ['/clientaccesspolicy.xml']);
  const named = await checkMisconfiguration(serve({ '/clientaccesspolicy.xml': { status: 200, body: NAMED_SILVERLIGHT } }), 'http://app.test');
  assert.deepEqual(named.findings, []);
});

test('a page that only quotes a wildcard policy is not one', async () => {
  const found = await checkMisconfiguration(serve({
    '/crossdomain.xml': { status: 200, body: '<p>Never write allow-access-from domain="*" in production.</p>' }
  }), 'http://app.test');
  assert.deepEqual(found.findings, []);
});

// WSTG-INFO-03. robots.txt is public by design; a listed path is a finding only for what it serves.
test('a path robots.txt lists is fetched and reported only when it serves an artefact', async () => {
  const scanner = serve({
    '/robots.txt': { status: 200, body: 'User-agent: *\nDisallow: /admin\nDisallow: /old-exports/\nDisallow: /search*\n' },
    '/admin': { status: 200, body: '<html><h1>Sign in</h1></html>' },
    '/old-exports/': { status: 200, body: LISTING }
  });
  const found = await checkMisconfiguration(scanner, 'http://app.test');
  assert.deepEqual(found.findings.map(f => [f.endpoint, f.cwe]), [['/old-exports/', 'CWE-548']]);
  assert.match(found.findings[0].description, /named in robots\.txt/);
  assert.ok(!scanner.asked.includes('/search*'), 'a wildcard rule names no address');
  assert.ok(scanner.asked.includes('/admin'));
});

test('robots.txt is read for at most ten paths, and a listed path that is not served is not a finding', async () => {
  const rules = Array.from({ length: 14 }, (_, i) => `Disallow: /p${i}`).join('\n');
  const scanner = serve({ '/robots.txt': { status: 200, body: rules } });
  const found = await checkMisconfiguration(scanner, 'http://app.test');
  assert.deepEqual(found.findings, []);
  assert.equal(scanner.asked.filter(p => /^\/p\d+$/.test(p)).length, 10);
});

test('a robots.txt address answering a web page is not read for rules', async () => {
  const found = await checkMisconfiguration(serve({
    '/robots.txt': { status: 200, body: '<html>\nDisallow: /old/\n</html>' },
    '/old/': { status: 200, body: LISTING }
  }), 'http://app.test');
  assert.deepEqual(found.findings, []);
});

test('a page that carries a wildcard rule outside a cross-domain policy is not one', async () => {
  const found = await checkMisconfiguration(serve({
    '/crossdomain.xml': { status: 200, body: '<html><pre><allow-access-from domain="*" /></pre></html>' }
  }), 'http://app.test');
  assert.deepEqual(found.findings, []);
});

test('robots.txt answered with the application shell names no paths', () => {
  assert.deepEqual(disallowedPaths(''), []);
  assert.deepEqual(disallowedPaths('Disallow: /\nDisallow:\nDisallow: /a#note\nDisallow: /a\nAllow: /b'), ['/a']);
});

test('a page that only mentions SQL is not a dump', async () => {
  const found = await checkMisconfiguration(serve({
    '/backup.sql': { status: 200, body: '<p>Run CREATE TABLE before you start.</p>' }
  }), 'http://app.test');
  assert.deepEqual(found.findings, []);
});

test('a HEAD-shaped line inside a page is not a repository', async () => {
  const found = await checkMisconfiguration(serve({
    '/.git/HEAD': { status: 200, body: '<pre>ref: refs/heads/main</pre>' }
  }), 'http://app.test');
  assert.deepEqual(found.findings, []);
});

test('JSON that is not an environment listing is not the actuator', async () => {
  const found = await checkMisconfiguration(serve({
    '/actuator/env': { status: 200, body: '{"status":"UP"}' }
  }), 'http://app.test');
  assert.deepEqual(found.findings, []);
});

test('an ordinary page at a probe address is not the artefact, even where the control answers 404', async () => {
  const page = { status: 200, body: '<html><title>Our server</title><p>Status: all good</p></html>' };
  const found = await checkMisconfiguration(serve({ '/phpinfo.php': page, '/server-status': page }), 'http://app.test');
  assert.deepEqual(found.findings, []);
});


// ---- Administration consoles and sample applications (SEC-074) ----------------------------

const CONSOLES = {
  '/phpmyadmin/': '<html><head><title>localhost / phpMyAdmin</title></head><body>Server: localhost</body></html>',
  '/console': '<html><head><title>H2 Console</title></head><body>JDBC URL <input value="jdbc:h2:mem:app"></body></html>',
  '/manager/html': '<html><head><title>/manager</title></head><body><h1>Tomcat Web Application Manager</h1></body></html>',
  '/actuator': JSON.stringify({ _links: { self: { href: '/actuator' }, env: { href: '/actuator/env' }, heapdump: { href: '/actuator/heapdump' } } }),
  '/examples/': '<html><head><title>Apache Tomcat Examples</title></head><body>Servlets examples</body></html>',
  '/web.config': '<?xml version="1.0"?><configuration><connectionStrings><add name="db" connectionString="Server=db;Password=x"/></connectionStrings></configuration>'
};

test('an administration console or sample served openly is found by its own page', async () => {
  const map = Object.fromEntries(Object.entries(CONSOLES).map(([path, body]) => [path, { status: 200, body }]));
  const result = await checkMisconfiguration(serve(map), 'http://app.test');
  assert.deepEqual(result.findings.map(f => f.endpoint).sort(), Object.keys(CONSOLES).sort());
  assert.equal(result.findings.find(f => f.endpoint === '/manager/html').cwe, 'CWE-306');
});

test('the same addresses answering a sign-in page, a shell or a harmless actuator list are not consoles', async () => {
  const signIn = '<html><head><title>Sign in</title></head><body><form><input type=password></form></body></html>';
  const map = {
    '/phpmyadmin/': { status: 200, body: signIn },
    '/console': { status: 200, body: '<html><head><title>H2 Console</title></head><body>Sorry, remote connections are disabled</body></html>' },
    '/manager/html': { status: 200, body: SHELL },
    '/actuator': { status: 200, body: JSON.stringify({ _links: { self: { href: '/actuator' }, health: { href: '/actuator/health' } } }) },
    '/web.config': { status: 200, body: '<html><body>configuration</body></html>' }
  };
  const result = await checkMisconfiguration(serve(map), 'http://app.test');
  assert.deepEqual(result.findings, [], result.findings.map(f => f.endpoint).join(', '));
});
