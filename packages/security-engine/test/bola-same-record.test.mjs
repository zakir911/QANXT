import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBola } from '../src/checks-authz.mjs';
import { templateFromLiteral } from '../src/checks-api.mjs';

/**
 * A record served to the wrong person need not name its own reference.
 *
 * The bank's statement download is a plain-text file: "Northwind Retail Bank — statement
 * 2026-11", the rows, the closing balance. It never says "stm-2001-11". `checkBola` required the
 * reference in the intruder's body, so a statement served to another customer, byte for byte,
 * read as "the body did not contain stm-2001-11" and passed.
 *
 * Identical bodies carrying data are the same record. The paired cases are what keep it honest:
 * the intruder's own statement is a different body, and a shell or an empty body carries none.
 */
const text = body => ({
  allowed: true, status: 200, responseHeaders: { 'content-type': 'text/plain; charset=utf-8' },
  responseBody: body, responseText: body
});
const html = body => ({
  allowed: true, status: 200, responseHeaders: { 'content-type': 'text/html' },
  responseBody: body, responseText: body
});

const brandt = { label: 'customer brandt', cookie: 'session=b', headers: { cookie: 'session=b' },
  resourceId: 'stm-2001-11' };
const okafor = { label: 'customer okafor', cookie: 'session=a', headers: { cookie: 'session=a' } };

const BRANDT_STATEMENT = 'Northwind Retail Bank — statement 2026-11\nEveryday Current **********4410\n'
  + 'Opening 3120.00\n2026-11-02  Salary  2400.00\nClosing 5520.00';
const OKAFOR_STATEMENT = 'Northwind Retail Bank — statement 2026-11\nEveryday Current **********8837\n'
  + 'Opening 700.00\n2026-11-02  Salary — Halvorsen Ltd  2890.00\nClosing 2450.00';

function stub(...responses) {
  const asked = [];
  return {
    asked,
    async request({ url }) {
      asked.push(url);
      return responses[asked.length - 1];
    }
  };
}

const ask = (scanner) => checkBola(scanner, {
  baseUrl: 'http://bank.test', path: 'http://bank.test/api/statements/stm-2001-11/download',
  owner: brandt, intruder: okafor, resourceOwnership: 'declared',
  ownershipEvidence: 'stm-2001-11 is customer brandt\'s: found on /accounts/acc-2001/statement.'
});

test('a statement served to another customer byte for byte is a finding', async () => {
  const scanner = stub(text(BRANDT_STATEMENT), text(BRANDT_STATEMENT));
  const result = await ask(scanner);

  assert.equal(result.findings.length, 1);
  const [finding] = result.findings;
  assert.equal(finding.cwe, 'CWE-639');
  assert.equal(finding.endpoint, 'http://bank.test/api/statements/{id}/download');
  assert.match(finding.description, /a body identical to the one customer brandt received/);
  assert.match(finding.description, /found on \/accounts\/acc-2001\/statement/);
  // Both arms asked for the owner's record, by its own reference.
  assert.deepEqual(scanner.asked, [
    'http://bank.test/api/statements/stm-2001-11/download',
    'http://bank.test/api/statements/stm-2001-11/download'
  ]);
});

test('the intruder being given their own statement is not a finding', async () => {
  // An application that resolves "the statement" by session rather than by reference answers
  // 200 to both and leaks nothing: the bodies differ.
  const result = await ask(stub(text(BRANDT_STATEMENT), text(OKAFOR_STATEMENT)));
  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
});

test('an identical shell is not a record', async () => {
  const shell = '<!doctype html><html><head><script src="/app.js"></script></head><body><div id="root"></div></body></html>';
  const result = await ask(stub(html(shell), html(shell)));
  assert.equal(result.findings.length, 0);
});

test('an identical empty body is not a record', async () => {
  const result = await ask(stub(text(''), text('')));
  assert.equal(result.findings.length, 0);
});

test('a compound reference is a reference', () => {
  assert.equal(templateFromLiteral('/api/statements/stm-2001-11/download'), '/api/statements/{id}/download');
  // And a version marker still is not one.
  assert.equal(templateFromLiteral('/api/v1/settings'), null);
});
