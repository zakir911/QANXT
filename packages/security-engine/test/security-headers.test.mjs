import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSecurityHeaders } from '../src/checks-passive.mjs';

/**
 * Security headers, and which weakness each absence actually is.
 *
 * This check had no tests. It reported every missing header as `CWE-1021`, *Improper
 * Restriction of Rendered UI Layers or Frames* — clickjacking — which is right for
 * `x-frame-options` and for nothing else in its list. On the demo bank that published four
 * findings under one weakness id covering four different weaknesses: a missing script-source
 * policy, unprevented MIME sniffing, referrer leakage and clickjacking.
 *
 * It matters because a CWE is not decoration. Teams group by it, route by it, and map it to a
 * compliance control, so one wrong id sends three findings to the wrong owner and makes the
 * report read as one problem repeated.
 */
const respond = (headers) => ({
  allowed: true, status: 200, responseHeaders: headers, responseBody: '<html></html>'
});
const scannerThat = (headers) => ({ async request() { return respond(headers); } });
const HTML = { 'content-type': 'text/html; charset=utf-8' };

const by = (findings) => Object.fromEntries(findings.map(f => [f.parameter, f]));

test('each missing header is reported as the weakness it is', async () => {
  const result = await checkSecurityHeaders(scannerThat(HTML), 'https://bank.test/accounts');
  const found = by(result.findings);

  assert.equal(found['x-frame-options'].cwe, 'CWE-1021',
    'a page that can be framed is the one clickjacking weakness in this list');
  assert.equal(found['referrer-policy'].cwe, 'CWE-200',
    'an unset referrer policy leaks the address to a third party; it is not clickjacking');
  assert.equal(found['strict-transport-security'].cwe, 'CWE-319',
    'an unpinned HTTPS session is a cleartext-transmission weakness');
  assert.equal(found['content-security-policy'].cwe, 'CWE-693');
  assert.equal(found['x-content-type-options'].cwe, 'CWE-693');

  const ids = new Set(result.findings.map(f => f.cwe));
  assert.ok(ids.size > 1, 'one weakness id for every header is what this test exists to stop');

  // Advisory, and reported as missing without being a finding. A browser's default for device
  // features is already deny, so an unset permissions-policy breaks nothing — and a report
  // that raises it alongside a missing CSP is a report that has stopped ranking anything.
  assert.ok(!found['permissions-policy'], 'permissions-policy is advisory, not a finding');
  assert.equal(
    result.observations.find(o => o.header === 'permissions-policy').state, 'missing',
    'advisory means reported and not raised, never unexamined');
});

test('a header that is present is an observation, not a finding', async () => {
  // The paired acceptance case. A check that reported regardless would satisfy every
  // assertion above.
  const result = await checkSecurityHeaders(scannerThat({
    ...HTML,
    'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'strict-transport-security': 'max-age=31536000',
    'permissions-policy': 'geolocation=()'
  }), 'https://bank.test/accounts');

  assert.equal(result.findings.length, 0, JSON.stringify(result.findings.map(f => f.parameter)));
  assert.ok(result.observations.every(o => o.state === 'present'),
    JSON.stringify(result.observations));
});

test('x-frame-options is satisfied by a frame-ancestors directive', async () => {
  const result = await checkSecurityHeaders(
    scannerThat({ ...HTML, 'content-security-policy': "frame-ancestors 'none'" }),
    'https://bank.test/accounts');

  assert.ok(!result.findings.some(f => f.parameter === 'x-frame-options'),
    'reporting both would be reporting one gap twice');
});

test('a header that cannot apply is recorded as not applicable, not as missing', async () => {
  // HSTS over plain HTTP, and the document headers on a JSON response. Reporting either as a
  // finding is how a report earns distrust — and on a lab served over HTTP that is every page.
  const overHttp = await checkSecurityHeaders(scannerThat(HTML), 'http://bank.test/accounts');
  const hsts = overHttp.observations.find(o => o.header === 'strict-transport-security');
  assert.equal(hsts.state, 'notApplicable');
  assert.ok(!overHttp.findings.some(f => f.parameter === 'strict-transport-security'));

  const json = await checkSecurityHeaders(
    scannerThat({ 'content-type': 'application/json' }), 'https://bank.test/api/accounts');
  assert.deepEqual(
    json.findings.map(f => f.parameter), ['x-content-type-options'],
    'sniffing is the one of these that still bites on a JSON response');
});

test('the finding is about the header, so one fix is one finding however many pages', async () => {
  // `subject` is what collapses a hundred addresses into one row. Without it the bank reported
  // 151 of its 173 rows as one missing header repeated once per page (defect 86).
  const result = await checkSecurityHeaders(scannerThat(HTML), 'https://bank.test/accounts');
  for (const finding of result.findings) {
    assert.equal(finding.subject, `header:${finding.parameter}`);
    assert.equal(finding.endpoint, '/accounts', 'the address stays as evidence');
  }
});

/** TSC-041: a refused connection is not a response without headers. */
test('an address that does not answer is reported as unreachable, never as a missing header', async () => {
  const scanner = { async request() { return { allowed: true, status: 0, transportError: 'ECONNREFUSED', responseHeaders: {} }; } };
  const result = await checkSecurityHeaders(scanner, 'http://127.0.0.1:9/');
  assert.deepEqual(result.findings, []);
  assert.equal(result.unreachable, true);
  assert.match(result.reason, /^http:\/\/127\.0\.0\.1:9\/ did not answer \(ECONNREFUSED\), so no header can be judged\.$/);
});
