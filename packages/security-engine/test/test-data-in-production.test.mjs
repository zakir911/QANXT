import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSensitiveData, testDataMarkers } from '../src/checks-passive.mjs';

/**
 * DEP-008: QA NXT's own test values on a production page. They are the tool's own markers, so a
 * match is not a coincidence of shape, and they are looked for only where the scan says the
 * environment is production: on a test environment they are what testing leaves, by design.
 */
const scanner = (body, production) => ({
  context: { isProductionEnvironment: production },
  async request() { return { allowed: true, status: 200, responseText: body }; }
});
const leftovers = async (body, production = true) =>
  (await checkSensitiveData(scanner(body, production), 'https://shop.example/orders')).findings
    .filter(f => f.category === 'TestDataInProduction');

const PAGE = '<table><tr><td>QANXT-3fa9c01b</td><td>£12.00</td></tr><tr><td>QANXT-77aa0e12</td></tr></table><p>Name: QA NXT test value</p>';

test('the markers on a production page are reported, one fact per kind, with what they are', async () => {
  const found = await leftovers(PAGE);
  assert.deepEqual(found.map(f => f.subject), ['test-data:marker', 'test-data:synthesised']);
  assert.match(found[0].description, /2 values that only QA NXT's own tests enter \(a QANXT- marker, e\.g\. "QANXT-3fa9c01b"\)/);
  assert.match(found[1].description, /a value that only QA NXT's own tests enter/);
  assert.equal(found[0].endpoint, '/orders');
  assert.equal(found[0].cwe, 'CWE-1188');
  // The reporter needs a severity it can name; an impact the scale does not know would have none.
  assert.equal(found[0].severityFactors.severity, 'Medium');
  assert.equal(typeof found[0].severityFactors.toJSON, 'function');
  assert.ok(found[0].exchanges.length === 1 && typeof found[0].exchanges[0] === 'object');
});

test('the same page on a test environment reports nothing: that is where test data belongs', async () => {
  assert.deepEqual(await leftovers(PAGE, false), []);
  const noContext = { async request() { return { allowed: true, status: 200, responseText: PAGE }; } };
  const all = (await checkSensitiveData(noContext, 'https://shop.example/orders')).findings;
  assert.deepEqual(all.filter(f => f.category === 'TestDataInProduction'), [], 'a scanner that says nothing about its environment is not production');
});

test('only the tool\'s own shapes count, not words that look like them', () => {
  assert.deepEqual(testDataMarkers('QANXT-3FA9C01B'), [{ kind: 'marker', label: 'a QANXT- marker', count: 1, sample: 'QANXT-3FA9C01B' }]);
  assert.deepEqual(testDataMarkers('QANXT-3fa9c01'), [], 'seven characters is not the marker');
  assert.deepEqual(testDataMarkers('QANXT-3fa9c01bz'), [], 'nor is a longer word that starts like one');
  assert.deepEqual(testDataMarkers('QANXT-zzzzzzzz'), [], 'the hash is hexadecimal');
  assert.deepEqual(testDataMarkers('Our QA NXTs tested it'), []);
  assert.deepEqual(testDataMarkers('qa nxt test'), [], 'the synthesised value is written in one case');
  assert.deepEqual(testDataMarkers(null), []);
  assert.equal(testDataMarkers('QA NXT test and QA NXT test value')[0].count, 2);
});

test('a page the scope refused is not read', async () => {
  const refused = { context: { isProductionEnvironment: true }, async request() { return { allowed: false, decision: { reason: 'out of scope' } }; } };
  const result = await checkSensitiveData(refused, 'https://shop.example/orders');
  assert.equal(result.skipped, true);
  assert.deepEqual(result.findings, []);
});
