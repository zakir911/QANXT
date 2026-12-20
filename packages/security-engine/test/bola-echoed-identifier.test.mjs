import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBola, holdsMoreThan } from '../src/checks-authz.mjs';

/**
 * An identifier echoed beside an empty list is not a record.
 *
 * The bank's `/api/customers/{id}/payees` answers `{ customerId: <whatever was asked>, payees: [...] }`.
 * Asked with an account id where it takes a customer id, it answers every caller with that
 * id and an empty list — so "the intruder's body contains the owner's identifier" holds for a
 * correctly restricted endpoint too. The owner's own answer has to hold something of theirs.
 */
const json = body => ({ allowed: true, status: 200, responseHeaders: { 'content-type': 'application/json' }, responseBody: body });

const okafor = { label: 'customer okafor', cookie: 'session=a', headers: { cookie: 'session=a' }, resourceId: 'cus-1' };
const brandt = { label: 'customer brandt', cookie: 'session=b', headers: { cookie: 'session=b' } };

const stub = (...responses) => {
  let n = 0;
  return { async request() { return responses[n++]; } };
};

const ask = (scanner, owner = okafor) => checkBola(scanner, {
  baseUrl: 'http://bank.test', path: '/api/customers/{id}/payees', owner, intruder: brandt, resourceOwnership: 'declared'
});

test('an echoed identifier with an empty list is not a finding, and says why', async () => {
  const echo = json({ customerId: 'cus-1', payees: [] });
  const result = await ask(stub(echo, echo));
  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /held nothing but that identifier/);
});

test('the same endpoint handing another customer the owner\'s payees is a finding', async () => {
  const payees = json({ customerId: 'cus-1', payees: [{ id: 'pay-1', nickname: 'Landlord', sortCode: '20-00-00', number: '55779911' }] });
  const result = await ask(stub(payees, payees));
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].cwe, 'CWE-639');
  assert.equal(result.findings[0].endpoint, '/api/customers/{id}/payees');
});

test('what counts as holding more than the identifier', () => {
  assert.equal(holdsMoreThan({ customerId: 'cus-1', payees: [] }, 'cus-1'), false);
  assert.equal(holdsMoreThan({ id: 'CUS-1', ok: true, next: null }, 'cus-1'), false);
  assert.equal(holdsMoreThan({ id: 'cus-1', items: [{ name: 'Landlord' }] }, 'cus-1'), true);
  assert.equal(holdsMoreThan({ id: 'cus-1', balance: 0 }, 'cus-1'), true);
  assert.equal(holdsMoreThan([{ n: ' ' }], 'x'), false);
});
