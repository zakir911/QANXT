import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkMisconfiguration } from '../src/checks-passive.mjs';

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
  assert.deepEqual(scanner.asked.slice(1), ['/debug', '/files', '/app.js.map', '/.env']);
});
