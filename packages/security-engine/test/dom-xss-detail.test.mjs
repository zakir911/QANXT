import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDomXss } from '../src/checks-xss.mjs';

/**
 * The DOM XSS check's `detail` had no test at all, which is how a bad edit survived: a
 * refactor wrapped the joined sink list in a pluraliser and the sentence became
 * "client-side sink(s) NaN and sources", with 504 tests still green.
 *
 * `detail` is not decoration. It is what a reader sees when a check abstains, and it is the
 * difference between "this page needs a browser-driven scan" and silence.
 */
const scannerReturning = (responseText) => ({
  request: async () => ({ allowed: true, status: 200, responseText })
});

test('the abstention names the sinks and sources it found, agreeing with how many', async () => {
  const page = '<script>document.write(location.hash); el.innerHTML = location.search;</script>';
  const r = await checkDomXss(scannerReturning(page), { baseUrl: 'http://x.test', path: '/p' });
  assert.ok(!/\(s\)/.test(r.detail), `"(s)" reached a reader: ${r.detail}`);
  assert.ok(!/NaN|undefined/.test(r.detail), `a non-number reached a reader: ${r.detail}`);
  assert.match(r.detail, /client-side sinks? /);
  // Whatever it found, every name it reports is actually in the page it read.
  for (const name of r.observed.sinks) assert.ok(page.includes(name), `${name} is not in the page`);
  for (const name of r.observed.sources) assert.ok(page.includes(name), `${name} is not in the page`);
});

test('a page with no sink and no source says so rather than reporting an empty list', async () => {
  const r = await checkDomXss(scannerReturning('<p>nothing here</p>'),
                              { baseUrl: 'http://x.test', path: '/p' });
  assert.ok(!/\(s\)/.test(r.detail));
  assert.match(r.detail, /No client-side sink and source pair was visible/);
});
