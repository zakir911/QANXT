import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkGraphqlLimits, recursiveRelation, nestedQuery } from '../src/checks-passive.mjs';

/**
 * API-024 against real servers: one that limits depth, aliases and batching, and its twin that
 * limits nothing. The shapes that must be told apart: a limit hit (clean), no limit (the finding),
 * no endpoint at all (clean, no finding), introspection off (depth not asked, said so), and a scope
 * without writes (batching not asked, said so).
 */
const SCHEMA = { data: { __schema: { queryType: { name: 'Query' }, types: [
  { name: 'Query', kind: 'OBJECT', fields: [
    { name: 'order', args: [{ type: { kind: 'NON_NULL' } }], type: { kind: 'OBJECT', name: 'Order' } },
    { name: 'me', args: [], type: { kind: 'OBJECT', name: 'User' } }] },
  { name: 'User', kind: 'OBJECT', fields: [
    { name: 'name', args: [], type: { kind: 'SCALAR', name: 'String' } },
    { name: 'friends', args: [], type: { kind: 'LIST', name: null, ofType: { kind: 'NON_NULL', name: null, ofType: { kind: 'OBJECT', name: 'User' } } } }] },
  { name: 'Order', kind: 'OBJECT', fields: [{ name: 'id', args: [], type: { kind: 'SCALAR', name: 'ID' } }] },
  { name: 'String', kind: 'SCALAR', fields: null }, { name: '__Type', kind: 'OBJECT', fields: [] }] } } };

const depthOf = q => { let d = 0, max = 0; for (const c of q) { if (c === '{') max = Math.max(max, ++d); else if (c === '}') d--; } return max; };

function application({ limited = false, introspection = true, shell = false, wall = false } = {}) {
  const seen = [];
  const answer = query => {
    if (/__schema/.test(query)) return introspection ? SCHEMA : { errors: [{ message: 'introspection is disabled' }] };
    const aliases = (query.match(/\w+:__typename/g) ?? []).length;
    // Truncated to the limit, with the error saying so: the shape of a server that answers what it allows.
    if (limited && aliases > 100) return { data: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`a${i}`, 'Query'])), errors: [{ message: 'query cost exceeds 100' }] };
    if (limited && depthOf(query) > 10) return { errors: [{ message: 'query depth exceeds 10' }] };
    if (aliases > 0) return { data: Object.fromEntries((query.match(/(\w+):__typename/g) ?? []).map(a => [a.split(':')[0], 'Query'])) };
    if (query.trim() === '{__typename}') return { data: { __typename: 'Query' } };
    return { data: { me: { friends: [] } } };
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      seen.push(`${req.method} ${url.pathname}`);
      if (wall) { res.writeHead(401); return res.end(); }
      if (shell) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html><div id="root"></div>'); }
      if (url.pathname !== '/graphql') { res.writeHead(404); return res.end(); }
      const parsed = req.method === 'GET' ? { query: url.searchParams.get('query') } : JSON.parse(body || '{}');
      if (Array.isArray(parsed)) {
        // A batch capped at ten: an array of fifty answers comes back, the last forty refused.
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(parsed.map((p, i) => limited && i >= 10 ? { errors: [{ message: 'batch limit is 10' }] } : answer(p.query ?? ''))));
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(answer(parsed.query ?? '')));
    });
  });
  return { server, seen };
}

async function run(app, { writes = true } = {}) {
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
    allowActiveTesting: writes, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } });
  try { return await checkGraphqlLimits(scanner, `http://127.0.0.1:${app.server.address().port}`); }
  finally { app.server.close(); }
}

test('a server that limits nothing is reported three times, once per missing limit', async () => {
  const result = await run(application());
  const kinds = result.findings.map(f => f.subject.split(':').pop()).sort();
  assert.deepEqual(kinds, ['aliases', 'batch', 'depth']);
  for (const f of result.findings) { assert.equal(f.cwe, 'CWE-770'); assert.equal(f.owaspApiCategory, 'API4:2023'); assert.ok(f.severityFactors); }
  const depth = result.findings.find(f => f.subject.endsWith(':depth'));
  assert.match(depth.description, /friends back to its own type until it is 30 selections deep/);
});

test('a server that limits all three reports nothing', async () => {
  const result = await run(application({ limited: true }));
  assert.equal(result.findings.length, 0, JSON.stringify(result.findings.map(f => f.title)));
  assert.equal(result.ok, true);
  assert.doesNotMatch(result.detail, /not asked/);
});

test('no GraphQL endpoint, including an app shell answering everything, is not a finding', async () => {
  for (const app of [application({ shell: true })]) {
    const result = await run(app);
    assert.equal(result.findings.length, 0);
    assert.match(result.detail, /No GraphQL endpoint answered/);
  }
});

test('with introspection off depth is not asked, and the result says so', async () => {
  const result = await run(application({ introspection: false }));
  assert.deepEqual(result.findings.map(f => f.subject.split(':').pop()).sort(), ['aliases', 'batch']);
  assert.match(result.detail, /depth was not asked/);
});

test('without writes authorised a batch is not sent, and the result says so', async () => {
  const app = application();
  const result = await run(app, { writes: false });
  assert.ok(!result.findings.some(f => f.subject.endsWith(':batch')));
  assert.match(result.detail, /batching was not asked/);
  assert.ok(!app.seen.includes('POST /graphql'));
});

test('the relation is found through a field with no required argument, and the query walks it', () => {
  const relation = recursiveRelation(SCHEMA);
  assert.deepEqual(relation, { entry: ['me'], loop: ['friends'] });
  const q = nestedQuery(relation, 5);
  assert.equal(q, '{me{friends{friends{friends{friends{__typename}}}}}}');
  assert.equal(depthOf(q), 6);
  assert.equal(recursiveRelation({ data: { __schema: { queryType: { name: 'Query' }, types: [
    { name: 'Query', kind: 'OBJECT', fields: [{ name: 'order', args: [{ type: { kind: 'NON_NULL' } }], type: { kind: 'OBJECT', name: 'Order' } }] },
    { name: 'Order', kind: 'OBJECT', fields: [{ name: 'parent', args: [], type: { kind: 'OBJECT', name: 'Order' } }] }] } } }), null,
    'a relation reachable only through a required argument is not walked');
});

test('a sign-in wall in front of every address is not read as no endpoint, and claims no endpoint either', async () => {
  const result = await run(application({ wall: true }));
  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /no signed-in account to ask as/);
  assert.match(result.reason, /whether a GraphQL endpoint is there/);
});
