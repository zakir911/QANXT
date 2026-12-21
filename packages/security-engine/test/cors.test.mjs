import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkCors } from '../src/checks-passive.mjs';

/**
 * CORS, against real servers with the allowlists people actually write. Only a trusted origin
 * that is not the application's own, together with credentials, is a finding.
 */
const OWN = 'https://app.example';
const POLICIES = {
  reflectAll: () => true,
  exact: origin => origin === OWN,
  allowsNull: origin => origin === OWN || origin === 'null',
  startsWith: (origin, host) => origin.startsWith(`https://${host}`),
  endsWith: (origin, host) => origin.endsWith(host),
  none: () => false
};

function application(policy, { credentials = true } = {}) {
  const origins = [];
  const server = http.createServer((req, res) => {
    const origin = req.headers.origin;
    origins.push(origin);
    const headers = { 'content-type': 'application/json' };
    if (origin && policy !== 'none' && POLICIES[policy](origin, '127.0.0.1')) {
      headers['access-control-allow-origin'] = origin;
      if (credentials) headers['access-control-allow-credentials'] = 'true';
    } else if (policy !== 'none') {
      headers['access-control-allow-origin'] = OWN;
      if (credentials) headers['access-control-allow-credentials'] = 'true';
    }
    res.writeHead(200, headers); res.end('{"account":"mine"}');
  });
  return { server, origins };
}

async function run(app) {
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowActiveTesting: false, allowDestructiveTesting: false,
    authorizationNote: 'A local server started by this test.' } });
  try { return await checkCors(scanner, `http://127.0.0.1:${app.server.address().port}/api/me`, 'passive.cors'); }
  finally { app.server.close(); }
}
const kinds = result => result.findings.map(f => f.subject).sort();

test('any origin reflected with credentials is one finding, and nothing more is asked', async () => {
  const app = application('reflectAll');
  const result = await run(app);
  assert.deepEqual(kinds(result), ['cors:any']);
  assert.equal(app.origins.length, 1);
});

test('any origin reflected without credentials is how a public API works', async () => {
  const app = application('reflectAll', { credentials: false });
  const result = await run(app);
  assert.deepEqual(result.findings, []);
  assert.equal(app.origins.length, 1, 'a public API has no allowlist to probe');
});

test('an exact allowlist is asked about the loose origins and passes all three', async () => {
  const app = application('exact');
  const result = await run(app);
  assert.deepEqual(result.findings, []);
  assert.deepEqual(app.origins.slice(1), ['null', 'https://127.0.0.1.qanxt-probe.invalid', 'https://qanxtprobe127.0.0.1']);
});

test('trusting "null" is reported', async () => {
  const result = await run(application('allowsNull'));
  assert.deepEqual(kinds(result), ['cors:null']);
  assert.equal(result.findings[0].cwe, 'CWE-942');
  assert.match(result.findings[0].description, /sandboxed frame/);
});

test('a starts-with allowlist is reported as the suffix bypass', async () => {
  const result = await run(application('startsWith'));
  assert.deepEqual(kinds(result), ['cors:suffix']);
});

test('an ends-with allowlist is reported as the prefix bypass', async () => {
  const result = await run(application('endsWith'));
  assert.deepEqual(kinds(result), ['cors:prefix']);
});

test('a loose allowlist without credentials is not a finding', async () => {
  const result = await run(application('allowsNull', { credentials: false }));
  assert.deepEqual(result.findings, []);
});

test('an application with no CORS at all is asked nothing further', async () => {
  const app = application('none');
  const result = await run(app);
  assert.deepEqual(result.findings, []);
  assert.equal(app.origins.length, 1);
});
