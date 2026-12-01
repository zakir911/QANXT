import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SecurityScanner } from '../src/engine.mjs';
import { checkErrorDisclosure, templateFromLiteral } from '../src/checks-api.mjs';

/**
 * A page that takes an identifier gets the same question an endpoint does.
 *
 * The check required `{id}` in the path, which only an API endpoint carries: a page's target
 * is its literal route, `/students/stu-1001`. So every page was refused with "this endpoint
 * takes no identifier in its path", and the reasoning the check opens with — that a client
 * with a bug will hand it an unparseable identifier long before anyone malicious does — was
 * never applied to the half of the surface a person actually looks at.
 *
 * Measured on a registry that answers a malformed student id with a stack trace naming its
 * source files: the page was mapped, the check existed, and the two never met.
 */
function scannerThat(handler) {
  const scanner = new SecurityScanner({
    profile: 'standard',
    scope: {
      enabled: true, allowedDomains: ['host'], allowedApiDomains: ['host'],
      allowActiveTesting: true, allowDestructiveTesting: false,
      authorizationNote: 'A stub, for a unit test. No request leaves this process.'
    }
  });
  const sent = [];
  scanner.request = async (options) => {
    sent.push(options);
    return { allowed: true, responseHeaders: {}, ...handler(options) };
  };
  return { scanner, sent };
}

const STACK = `Error: No student record for id "x" in /home/app/students.js
    at loadStudent (/home/app/students.js:142:11)
    at renderStudent (/home/app/students.js:201:18)`;

test('a page route with a literal identifier is probed and its stack trace reported', async () => {
  const { scanner, sent } = scannerThat(() => ({ status: 500, responseBody: STACK }));

  const result = await checkErrorDisclosure(scanner, {
    baseUrl: 'http://host', path: '/students/stu-1001'
  });

  assert.equal(result.inconclusive, undefined);
  const leak = result.findings.find(f => f.category === 'VerboseErrorDisclosure');
  assert.ok(leak, 'the stack trace is reported');
  assert.equal(leak.cwe, 'CWE-209');

  // The identifier segment was replaced, not appended to.
  assert.ok(sent.length >= 3, 'every probe was sent');
  for (const options of sent) {
    assert.match(options.url, /^http:\/\/host\/students\/[^/]+$/);
    assert.doesNotMatch(options.url, /stu-1001/, 'the real identifier was replaced');
  }
});

test('a page that refuses an unparseable identifier cleanly passes', async () => {
  // The other direction: without this the check could report a leak unconditionally.
  const { scanner } = scannerThat(() => ({ status: 404, responseBody: { error: 'not_found' } }));

  const result = await checkErrorDisclosure(scanner, {
    baseUrl: 'http://host', path: '/students/stu-1001'
  });

  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
  assert.match(result.detail, /refused cleanly/);
});

test('a route with no identifier in it is still reported as not applicable', async () => {
  // The guard that was doing the work before has to keep doing it, or the check starts
  // corrupting the last segment of every route it is handed.
  const { scanner, sent } = scannerThat(() => ({ status: 200, responseBody: 'fine' }));

  const result = await checkErrorDisclosure(scanner, { baseUrl: 'http://host', path: '/students' });

  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /takes no identifier in its path/);
  assert.equal(sent.length, 0, 'nothing was probed');
});

test('an endpoint template still works exactly as it did', async () => {
  const { scanner, sent } = scannerThat(() => ({ status: 500, responseBody: STACK }));

  const result = await checkErrorDisclosure(scanner, {
    baseUrl: 'http://host', path: '/api/students/{id}'
  });

  assert.ok(result.findings.some(f => f.category === 'VerboseErrorDisclosure'));
  for (const options of sent) assert.match(options.url, /^http:\/\/host\/api\/students\/[^/]+$/);
});

test('what counts as an identifier, and what does not', () => {
  assert.equal(templateFromLiteral('/students/stu-1001'), '/students/{id}');
  assert.equal(templateFromLiteral('/orders/4821/lines'), '/orders/{id}/lines');
  assert.equal(templateFromLiteral('/fleet/MF770013'), '/fleet/{id}');
  assert.equal(
    templateFromLiteral('/accounts/9f2e8a1b-1111-2222-3333-444455556666'), '/accounts/{id}');

  // The deeper identifier wins: the page is about the item, not the order.
  assert.equal(templateFromLiteral('/orders/99/items/4'), '/orders/99/items/{id}');

  // Words somebody chose for a route are not identifiers.
  assert.equal(templateFromLiteral('/students'), null);
  assert.equal(templateFromLiteral('/about/team'), null);
  assert.equal(templateFromLiteral('/settings'), null);

  // A version marker is not an identifier, which is why the mixed case needs two digits.
  assert.equal(templateFromLiteral('/v1/users'), null);
  assert.equal(templateFromLiteral('/api/v2/orders'), null);

  // Nothing below a collection: an identifier at the root of the application is not one this
  // derives, because templating it means probing the root path with junk, where a catch-all
  // route will answer something and the answer will be about the catch-all.
  assert.equal(templateFromLiteral('/4821'), null);
  assert.equal(templateFromLiteral('/stu-1001'), null);
});
