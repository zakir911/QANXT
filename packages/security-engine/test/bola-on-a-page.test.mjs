import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBola } from '../src/checks-authz.mjs';

/**
 * The object-level authorization question, asked of a page.
 *
 * `checkBola` required `{id}` in the path, which only an observed API endpoint ever carries:
 * a page's route is recorded literally, `/accounts/acc-1001`. So no page could ever be asked
 * the question the surface builder itself calls "the highest-priority capability in the brief",
 * and an application that serves its records as HTML got no object-level authorization testing
 * at all.
 *
 * `checkErrorDisclosure` was fixed for exactly this and `templateFromLiteral` is its fix. The
 * fixtures below are the banking target's own addresses: acc-1001 belongs to the first
 * customer, and the planted defect serves any account to any signed-in customer.
 */
const headers = (map = {}) => ({ get: (name) => map[name.toLowerCase()] ?? null });
const answered = (status, body) => ({
  allowed: true, status, headers: headers({ 'content-type': 'text/html' }), responseBody: body
});

const okafor = {
  label: 'customer okafor', cookie: 'session=a', headers: { cookie: 'session=a' },
  resourceId: 'acc-1001'
};
const brandt = {
  label: 'customer brandt', cookie: 'session=b', headers: { cookie: 'session=b' },
  resourceId: 'acc-2001'
};

function stub(...responses) {
  const asked = [];
  return {
    asked,
    async request({ url, method = 'GET', testId }) {
      asked.push(`${method} ${url}`);
      return responses[asked.length - 1] ?? answered(404, '');
    }
  };
}

// The record's own identifier is in the body, as it is on the real page, which links to
// /accounts/acc-1001/statement. The check requires it: a 200 carrying an empty list is not a
// leak, and calling it one is how a scanner loses its reader.
const OKAFOR_ACCOUNT = '<h1>Everyday Current</h1><dd data-testid="sort-code">04-29-11</dd>'
  + '<dd data-testid="account-number">41028837</dd><dd>Amara Okafor</dd>'
  + '<a href="/accounts/acc-1001/statement">November statement</a>';

test('a literal page route is templated, so the record can be asked for by its owner', async () => {
  const scanner = stub(answered(200, OKAFOR_ACCOUNT), answered(200, OKAFOR_ACCOUNT));

  const result = await checkBola(scanner, {
    baseUrl: 'http://bank.test', path: '/accounts/acc-1001',
    owner: okafor, intruder: brandt
  });

  // The owner's declared resource is interpolated into the derived template, so both arms ask
  // for the same record rather than each asking for whatever the route literally said.
  assert.equal(scanner.asked[0], 'GET http://bank.test/accounts/acc-1001');
  assert.equal(scanner.asked[1], 'GET http://bank.test/accounts/acc-1001');
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].category, 'BOLA');
  assert.match(result.findings[0].description, /customer brandt, who does not own it/);
});

test('a nested page route templates the deeper identifier', async () => {
  const scanner = stub(answered(200, 'statement for acc-1001'), answered(403, 'Forbidden'));

  await checkBola(scanner, {
    baseUrl: 'http://bank.test', path: '/accounts/acc-9999/statement',
    owner: okafor, intruder: brandt
  });

  assert.equal(scanner.asked[0], 'GET http://bank.test/accounts/acc-1001/statement');
});

test('an address naming no record is left as it is', async () => {
  // /payees is a collection scoped to whoever is asking. There is no identifier to template,
  // and inventing one would probe an address the application never had.
  const scanner = stub(answered(200, 'okafor payees'), answered(200, 'brandt payees'),
    answered(404, ''));

  await checkBola(scanner, {
    baseUrl: 'http://bank.test', path: '/payees', owner: okafor, intruder: brandt
  });

  assert.equal(scanner.asked[0], 'GET http://bank.test/payees');
});

test('the owner being refused their own record withdraws the comparison', async () => {
  const scanner = stub(answered(404, ''), answered(200, OKAFOR_ACCOUNT));

  const result = await checkBola(scanner, {
    baseUrl: 'http://bank.test', path: '/accounts/acc-1001',
    owner: okafor, intruder: brandt
  });

  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
});

test('the finding names the route it probed, not the address the target carried', async () => {
  // The target the surface hands this check is whatever address the crawl reached — on the
  // demo bank, `/accounts/acc-2002`. The owner's declared resource is `acc-1001`, so every
  // exchange goes to `/accounts/acc-1001` and the finding used to be filed against
  // `/accounts/acc-2002`, an address that was never requested. A reader triaging it opens the
  // wrong record and finds the application behaving correctly.
  //
  // The defect is in the lookup and belongs to every identifier the route takes, which is also
  // what the bank's ground truth names: `/accounts/{id}`.
  const scanner = stub(answered(200, OKAFOR_ACCOUNT), answered(200, OKAFOR_ACCOUNT));

  const result = await checkBola(scanner, {
    baseUrl: 'http://bank.test', path: '/accounts/acc-2002',
    owner: okafor, intruder: brandt
  });

  assert.equal(result.findings.length, 1, result.reason ?? 'expected the finding');
  assert.equal(result.findings[0].endpoint, '/accounts/{id}');
  assert.match(result.findings[0].description,
    /Both requests went to http:\/\/bank\.test\/accounts\/acc-1001/,
    'the concrete address stays in the evidence, where a reader can repeat it');
  assert.ok(!scanner.asked.some(request => request.includes('acc-2002')),
    'nothing was ever asked of the address the finding used to name');
});

test('a route that is already a template is reported as it stands', async () => {
  // The paired acceptance case: an API endpoint carries `{id}` already, and templating it
  // again must not change it.
  const scanner = stub(answered(200, OKAFOR_ACCOUNT), answered(200, OKAFOR_ACCOUNT));

  const result = await checkBola(scanner, {
    baseUrl: 'http://bank.test', path: '/api/accounts/{id}',
    owner: okafor, intruder: brandt
  });

  assert.equal(result.findings.length, 1, result.reason ?? 'expected the finding');
  assert.equal(result.findings[0].endpoint, '/api/accounts/{id}');
  assert.equal(scanner.asked[0], 'GET http://bank.test/api/accounts/acc-1001');
});
