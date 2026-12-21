import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSensitiveData, htmlCommentLeaks } from '../src/checks-passive.mjs';

function page(body) {
  return { async request() { return { allowed: true, status: 200, responseText: body }; } };
}
const comments = async body => (await checkSensitiveData(page(body), 'http://app.test/home'))
  .findings.filter(f => f.category === 'InformationInComment');

test('a password left in a comment is reported, without its value', async () => {
  const found = await comments('<html><!-- admin password: Summer2024 --><p>Hi</p></html>');
  assert.deepEqual(found.map(f => [f.cwe, f.title]), [['CWE-615', 'A password is written in an HTML comment']]);
  assert.ok(!JSON.stringify(found[0].description).includes('Summer2024'));
  assert.ok(!found[0].subject.includes('Summer2024'));
});

test('the same words in the page itself are not a comment', async () => {
  assert.deepEqual(await comments('<p>admin password: Summer2024</p>'), []);
});

test('a placeholder in a comment is not a credential', async () => {
  for (const value of ['{{password}}', '********', 'your-password', 'xxxx', 'required', '${PASSWORD}']) {
    assert.deepEqual(await comments(`<!-- password: ${value} -->`), [], value);
  }
});

test('a comment that only mentions passwords is not a leak', async () => {
  assert.deepEqual(await comments('<!-- password field and reset link below -->'), []);
  assert.deepEqual(await comments('<!-- forgot password? -->'), []);
});

test('an api key and a token in comments are reported, each once', async () => {
  const found = await comments('<!-- api_key=9f8e7d6c5b4a --><!-- api_key=9f8e7d6c5b4a --><!-- access token is abcd1234efgh -->');
  assert.deepEqual(found.map(f => f.title).sort(),
    ['A access token is written in an HTML comment', 'A api_key is written in an HTML comment']);
});

test('a private address in a comment is reported, a public one is not', async () => {
  const found = await comments('<!-- db at 10.0.4.12:5432 -->');
  assert.deepEqual(found.map(f => f.title), ['An internal network address is written in an HTML comment']);
  assert.equal(found[0].confidence, 'Low');
  assert.deepEqual(await comments('<!-- served by 8.8.8.8 -->'), []);
  assert.deepEqual(await comments('<!-- 172.32.0.1 and 192.169.1.1 -->'), []);
  assert.equal((await comments('<!-- 172.20.1.1 -->')).length, 1);
  assert.equal((await comments('<!-- 192.168.1.20 -->')).length, 1);
});

test('a conditional comment is markup, not a note', () => {
  assert.deepEqual(htmlCommentLeaks('<!--[if IE]><p>password: Summer2024</p><![endif]-->'), []);
});

test('the same credential on two pages is one fact', () => {
  const a = htmlCommentLeaks('<!-- password: Summer2024 -->');
  const b = htmlCommentLeaks('<html><!-- password = Summer2024 --></html>');
  assert.equal(a[0].fingerprint, b[0].fingerprint);
  assert.notEqual(a[0].fingerprint, htmlCommentLeaks('<!-- password: Winter2025 -->')[0].fingerprint);
});
