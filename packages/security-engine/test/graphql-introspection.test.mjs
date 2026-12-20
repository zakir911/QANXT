import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkGraphqlIntrospection, schemaFrom } from '../src/checks-passive.mjs';

/**
 * GraphQL introspection, against real servers. The shapes that must be told apart: a schema
 * handed to anyone (the finding), introspection disabled (an error object, clean), a single-page
 * application answering 200 with its shell everywhere (clean, never a schema), a server that
 * accepts only POST (asked only where writes are authorised), and a schema handed only to a
 * signed-in account.
 */
const SCHEMA = { data: { __schema: { queryType: { name: 'Query' }, mutationType: { name: 'Mutation' },
  types: [{ name: 'Query' }, { name: 'Mutation' }, { name: 'User' }, { name: 'Invoice' }, { name: '__Type' }, { name: 'String' }] } } };
const DISABLED = { errors: [{ message: 'GraphQL introspection is not allowed' }] };

function application({ introspection = true, postOnly = false, shell = false, needsSession = false, noVerbs = false, getMissing = false } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      seen.push(`${req.method} ${url.pathname}`);
      if (shell) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html><div id="root"></div>'); }
      if (url.pathname !== '/graphql') { res.writeHead(404); return res.end(); }
      if (noVerbs) { res.writeHead(405); return res.end(); }
      if (getMissing && req.method === 'GET') { res.writeHead(404); return res.end(); }
      if (postOnly && req.method !== 'POST') { res.writeHead(405); return res.end(); }
      if (needsSession && !/sid=ok/.test(req.headers.cookie ?? '')) {
        res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"errors":[{"message":"sign in"}]}');
      }
      const query = req.method === 'GET' ? url.searchParams.get('query') : JSON.parse(body || '{}').query;
      res.writeHead(200, { 'content-type': 'application/json' });
      if (!/__schema/.test(query ?? '')) return res.end('{"data":null}');
      res.end(JSON.stringify(introspection ? SCHEMA : DISABLED));
    });
  });
  return { server, seen };
}

async function run(app, { writes = true, actor = null } = {}) {
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
    allowActiveTesting: writes, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } });
  try {
    return await checkGraphqlIntrospection(scanner, `http://127.0.0.1:${app.server.address().port}`, { actor });
  } finally { app.server.close(); }
}

test('a schema handed to anyone is reported, by GET, without a write', async () => {
  const app = application();
  const result = await run(app);
  assert.equal(result.findings.length, 1);
  const [f] = result.findings;
  assert.equal(f.cwe, 'CWE-200');
  assert.equal(f.endpoint, '/graphql');
  assert.equal(f.httpMethod, 'GET');
  assert.match(f.description, /5 type\(s\), including the mutation root Mutation/);
  assert.doesNotMatch(f.description, /__Type/);
  assert.equal(f.severityFactors.exposure, 'public');
  assert.deepEqual(app.seen, ['GET /graphql']);
});

test('introspection disabled: clean, with the endpoint named as answering', async () => {
  const result = await run(application({ introspection: false }));
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
  assert.match(result.detail, /no answer was a schema/);
  assert.doesNotMatch(result.detail, /api\/graphql answered/);
});

test('a single-page application answering 200 with its shell everywhere reports nothing', async () => {
  const result = await run(application({ shell: true }));
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
});

test('no endpoint at either address: clean, said as 404', async () => {
  const app = application();
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
    allowActiveTesting: true, allowDestructiveTesting: false, authorizationNote: 'test' } });
  try {
    const result = await checkGraphqlIntrospection(scanner, `http://127.0.0.1:${app.server.address().port}`, { paths: ['/nothing'] });
    assert.deepEqual(result.findings, []);
    assert.match(result.detail, /answered 404/);
  } finally { app.server.close(); }
});

test('no endpoint, with writes not authorised: clean, because a 404 needs no POST to read', async () => {
  const app = application({ shell: false });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
    allowActiveTesting: false, allowDestructiveTesting: false, authorizationNote: 'test' } });
  try {
    const result = await checkGraphqlIntrospection(scanner, `http://127.0.0.1:${app.server.address().port}`, { paths: ['/nothing'] });
    assert.equal(result.ok, true);
    assert.equal(result.inconclusive, undefined);
  } finally { app.server.close(); }
});

test('a POST-only server is asked by POST where writes are authorised', async () => {
  const app = application({ postOnly: true });
  const result = await run(app);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].httpMethod, 'POST');
});

test('a POST-only server where writes are not authorised: not testable, never clean', async () => {
  const app = application({ postOnly: true });
  const result = await run(app, { writes: false });
  assert.deepEqual(result.findings, []);
  assert.equal(result.inconclusive, true);
  assert.equal(result.ok, undefined);
  assert.equal(app.seen.some(s => s.startsWith('POST')), false);
});

test('a schema handed only to a signed-in account is reported as exposed to accounts', async () => {
  const app = application({ needsSession: true });
  const actor = { label: 'customer ana', cookie: 'sid=ok' };
  const result = await run(app, { actor });
  assert.equal(result.findings.length, 1);
  const [f] = result.findings;
  assert.match(f.description, /as customer ana/);
  assert.match(f.description, /shown to accounts, not to anyone/);
  assert.equal(f.severityFactors.exposure, 'authenticatedUsers');
});

test('a schema behind a sign-in and no account to ask as: not testable, never clean', async () => {
  // Written first as "clean", which is a refusal read as the application's answer — the shape of
  // defect 109. permits-legacy answers 401 to every address and read as having no schema.
  const result = await run(application({ needsSession: true }));
  assert.deepEqual(result.findings, []);
  assert.equal(result.inconclusive, true);
  assert.equal(result.ok, undefined);
  assert.match(result.reason, /no signed-in account to ask as/);
});

test('an address that gives no response is not testable, never clean', async () => {
  const app = application();
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  await new Promise(resolve => app.server.close(resolve));
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
    allowActiveTesting: true, allowDestructiveTesting: false, authorizationNote: 'test' } });
  const result = await checkGraphqlIntrospection(scanner, `http://127.0.0.1:${port}`);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /gave no response/);
});

test('one address absent and the other a real endpoint with introspection off: clean', async () => {
  const result = await run(application({ introspection: false }));
  assert.equal(result.ok, true);
  assert.match(result.detail, /^\/graphql answered, and no answer/);
});

test('an address refusing both verbs with 405 is not GraphQL: clean, not untestable', async () => {
  const result = await run(application({ noVerbs: true }));
  assert.equal(result.ok, true);
});

test('an address missing by GET and answering by POST is named as an endpoint that answered', async () => {
  const result = await run(application({ getMissing: true, introspection: false }));
  assert.equal(result.ok, true);
  assert.match(result.detail, /^\/graphql answered, and no answer/);
});

test('schemaFrom reads only a real schema', () => {
  assert.equal(schemaFrom('<!doctype html>'), null);
  assert.equal(schemaFrom(JSON.stringify(DISABLED)), null);
  assert.equal(schemaFrom({ data: { __schema: { types: [] } } }), null);
  assert.equal(schemaFrom({ data: { __schema: { types: 'Query' } } }), null);
  assert.deepEqual(schemaFrom(SCHEMA).types, ['Query', 'Mutation', 'User', 'Invoice', 'String']);
});
