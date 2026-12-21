import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkXmlEntityExpansion, xmlDocument, XML_MARKER } from '../src/checks-injection.mjs';

/** An order endpoint parsing XML: expanding declared entities, or refusing a DOCTYPE. */
function expanding(body) {
  const entities = Object.fromEntries([...body.matchAll(/<!ENTITY\s+(\w+)\s+"([^"]*)">/g)].map(m => [m[1], m[2]]));
  const doc = body.replace(/<!DOCTYPE[\s\S]*?\]>/, '');
  const name = /<name>([\s\S]*?)<\/name>/.exec(doc)?.[1] ?? '';
  return [201, `<order><name>${name.replace(/&(\w+);/g, (m, e) => entities[e] ?? m)}</name></order>`];
}
function hardened(body) {
  if (/<!DOCTYPE/.test(body)) return [400, '<error>DOCTYPE is disallowed</error>'];
  return [201, `<order><name>${/<name>([\s\S]*?)<\/name>/.exec(body)?.[1] ?? ''}</name></order>`];
}
async function run(handler, { allowWrites = true } = {}) {
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', c => { body += c; });
    req.on('end', () => {
      const [status, text] = handler(body, req);
      res.writeHead(status, { 'content-type': 'application/xml' }); res.end(text);
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
    allowActiveTesting: allowWrites, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } });
  try {
    return await checkXmlEntityExpansion(scanner, { baseUrl: `http://127.0.0.1:${server.address().port}`, path: '/orders', fields: ['name'] });
  } finally { server.close(); }
}

test('a parser that expands a declared entity is reported', async () => {
  const result = await run(expanding);
  assert.deepEqual(result.findings.map(f => [f.cwe, f.cweConfidence]), [['CWE-611', 'likely']]);
});

test('a parser refusing a DOCTYPE is clean', async () => {
  const result = await run(hardened);
  assert.equal(result.ok, true);
});

test('a parser echoing the entity reference unexpanded is clean', async () => {
  const result = await run(body => [201, `<order><name>${/<name>([\s\S]*?)<\/name>/.exec(body)?.[1]}</name></order>`]);
  assert.equal(result.ok, true);
});

test('an endpoint that does not take XML is not testable, never clean', async () => {
  const result = await run(() => [415, '{"error":"unsupported media type"}']);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /answered a plain XML document with 415/);
});

test('an endpoint that says back nothing it is sent is not testable', async () => {
  const result = await run(() => [201, '<ok/>']);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /said back nothing/);
});

test('without writes authorised nothing is sent', async () => {
  let asked = 0;
  const result = await run(body => { asked += 1; return expanding(body); }, { allowWrites: false });
  assert.equal(result.skipped, true);
  assert.equal(asked, 0);
});

test('the marker is never in the request in one piece, and names nothing outside the document', () => {
  const doc = xmlDocument(['name', 'bad name', 'qty'], '&qanxtx;_XXE_5', true);
  assert.ok(!doc.includes(XML_MARKER));
  assert.ok(!/SYSTEM|PUBLIC|file:|http:/i.test(doc));
  assert.match(doc, /<name>&qanxtx;_XXE_5<\/name><value>&qanxtx;_XXE_5<\/value><qty>/);
});

test('a server echoing the whole document, declaration and all, has not expanded anything', async () => {
  const result = await run(body => [200, `<received>${body.replace(/</g, '&lt;')}</received>`]);
  assert.equal(result.ok, true);
});

test('a field named twice is written once', () => {
  assert.equal((xmlDocument(['name', 'name'], 'v', false).match(/<name>/g) ?? []).length, 1);
});
