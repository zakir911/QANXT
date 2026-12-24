import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { compareEnvironments, cookieSettings, versionsIn, differences } from '../src/environment-diff.mjs';

/** DEP-006: settings that differ between two environments, read over HTTP. */
function serve(handler) {
  return new Promise(resolve => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/` }));
  });
}

const production = (req, res) => {
  res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Set-Cookie', ['sid=abc123; Path=/; Secure; HttpOnly; SameSite=Lax']);
  res.end('<html><footer>Version 4.2.0</footer></html>');
};
const staging = (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Powered-By', 'Express');
  res.setHeader('Set-Cookie', ['sid=zzz999; Path=/; HttpOnly', 'debug=1; Path=/']);
  res.end('<html><footer>Version 4.1.3</footer></html>');
};

test('two environments that drifted apart: each difference is named with both values, and no cookie value is read', async () => {
  const a = await serve(production);
  const b = await serve(staging);
  try {
    const result = await compareEnvironments({ environments: [{ name: 'production', url: a.url }, { name: 'staging', url: b.url }] });
    assert.equal(result.compared, 2);
    const by = Object.fromEntries(result.differences.map(d => [d.setting, [d.production, d.staging]]));
    assert.deepEqual(by['header strict-transport-security'], ['max-age=31536000', '(absent)']);
    assert.deepEqual(by['header x-powered-by'], ['(absent)', 'Express']);
    assert.deepEqual(by['cookie sid secure'], ['true', 'false']);
    assert.deepEqual(by['cookie sid sameSite'], ['lax', '(not set)']);
    assert.deepEqual(by['cookie debug secure'], ['(not set)', 'false'], 'a cookie only one side sets is a difference');
    assert.deepEqual(by['stated versions'], ['version 4.2.0', 'version 4.1.3']);
    assert.equal(by['header x-content-type-options'], undefined, 'a setting both share is not a difference');
    assert.equal(by['cookie sid httpOnly'], undefined);
    assert.ok(!JSON.stringify(result).includes('abc123') && !JSON.stringify(result).includes('zzz999'), 'cookie values are never read into the result');
  } finally { a.server.close(); b.server.close(); }
});

test('two environments configured alike have no differences', async () => {
  const a = await serve(production);
  const b = await serve(production);
  try {
    const result = await compareEnvironments({ environments: [{ name: 'one', url: a.url }, { name: 'two', url: b.url }] });
    assert.deepEqual(result.differences, []);
    assert.equal(result.compared, 2);
  } finally { a.server.close(); b.server.close(); }
});

test('an environment that does not answer is reported as that, never as matching', async () => {
  const a = await serve(production);
  const dead = await serve(production);
  const deadUrl = dead.url;
  await new Promise(r => dead.server.close(r));
  try {
    const result = await compareEnvironments({ environments: [{ name: 'production', url: a.url }, { name: 'staging', url: deadUrl }] });
    assert.equal(result.compared, 1);
    assert.deepEqual(result.differences, []);
    assert.match(result.environments[1].error, /did not answer/);
    assert.equal(result.environments[0].status, 200);
  } finally { a.server.close(); }
});

test('fewer than two environments is a mistake in the request, not an empty comparison', async () => {
  await assert.rejects(compareEnvironments({ environments: [{ name: 'x', url: 'http://127.0.0.1:9/' }] }), /at least two/);
});

test('reading a cookie\'s settings, and the versions a page states', () => {
  assert.deepEqual(cookieSettings('sid=v; Domain=.Example.com; Secure; SameSite=None'),
    { name: 'sid', secure: true, httpOnly: false, sameSite: 'none', domain: '.example.com' });
  assert.deepEqual(versionsIn('<meta name="generator" content="WordPress 6.4"><p>build 2.3.1-rc1</p><p>v10.0</p>'),
    ['generator WordPress 6.4', 'version 10.0', 'version 2.3.1-rc1']);
  assert.deepEqual(versionsIn('<p>We have 3.5 stars</p>'), [], 'a number is not a version without a word saying so');
});

test('every other environment is compared against the first', () => {
  const diffs = differences([
    { name: 'prod', settings: { a: '1', b: '2' } },
    { name: 'qa', settings: { a: '1', b: '3' } },
    { name: 'dev', settings: { a: '9', b: '2' } }
  ]);
  assert.deepEqual(diffs.map(d => [d.setting, d.between]), [['b', ['prod', 'qa']], ['a', ['prod', 'dev']]]);
});
