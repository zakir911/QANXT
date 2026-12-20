import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSubresourceIntegrity, unpinnedThirdPartyResources, siteOf } from '../src/checks-passive.mjs';

/**
 * Code from another site with nothing to say it is the code that was meant. Most of these tests
 * are about what must stay quiet: the owner's own CDN, a pinned file, a script with no address.
 */
const PAGE = 'https://app.example.co.uk/account';
const serve = (html, status = 200) => ({ async request() { return { allowed: true, status, responseText: html, responseHeaders: {} }; } });
const ask = (html, status) => checkSubresourceIntegrity(serve(html, status), PAGE);

test('a third-party script with no integrity is reported, one finding per resource', async () => {
  const result = await ask('<script src="https://cdn.vendor.com/lib.js"></script>'
    + '<script src="https://cdn.vendor.com/lib.js"></script><link rel="stylesheet" href="//fonts.other.net/a.css">');
  assert.equal(result.findings.length, 2);
  const [script, style] = result.findings;
  assert.equal(script.cwe, 'CWE-829');
  assert.equal(script.subject, 'script:https://cdn.vendor.com/lib.js');
  assert.equal(script.severityFactors.impact, 'serious');
  assert.equal(style.subject, 'stylesheet:https://fonts.other.net/a.css');
  assert.equal(style.severityFactors.impact, 'limited');
});

test('a pinned file is not reported', async () => {
  const result = await ask('<script src="https://cdn.vendor.com/lib.js" integrity="sha384-abc" crossorigin="anonymous"></script>');
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
});

test('the owner\'s own CDN under the same site is not a third party', async () => {
  assert.deepEqual(unpinnedThirdPartyResources(
    '<script src="https://static.example.co.uk/app.js"></script><script src="/local.js"></script>', PAGE), []);
});

test('a different site sharing only the public suffix is a third party', async () => {
  assert.equal(unpinnedThirdPartyResources('<script src="https://evil.co.uk/x.js"></script>', PAGE).length, 1);
});

test('an inline script, a data address and a non-stylesheet link are not read', async () => {
  assert.deepEqual(unpinnedThirdPartyResources(
    '<script>var a=1</script><script src="data:text/javascript,1"></script>'
    + '<link rel="preconnect" href="https://cdn.vendor.com"><link rel="icon" href="https://cdn.vendor.com/i.png">', PAGE), []);
});

test('an integrity attribute that is not a hash does not count', async () => {
  assert.equal(unpinnedThirdPartyResources('<script src="https://cdn.vendor.com/l.js" integrity=""></script>', PAGE).length, 1);
});

test('a page that did not render is not evaluated', async () => {
  const result = await ask('', 302);
  assert.equal(result.inconclusive, true);
});

test('a local address is its own site', () => {
  assert.equal(siteOf('127.0.0.1'), '127.0.0.1');
  assert.equal(siteOf('a.b.example.com'), 'example.com');
  assert.equal(siteOf('www.example.co.uk'), 'example.co.uk');
});

test('an error page carrying a third-party script is not this page and is not evaluated', async () => {
  const result = await ask('<h1>Not found</h1><script src="https://cdn.vendor.com/lib.js"></script>', 404);
  assert.equal(result.inconclusive, true);
  assert.deepEqual(result.findings, []);
});

test('a rendered page that loads no script or stylesheet has answered, and is clean', async () => {
  const result = await ask('<h1>Statement</h1><p>Plain HTML.</p>');
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
  assert.match(result.detail, /loads no script or stylesheet/);
});
