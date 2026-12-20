import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPasswordChangeWithoutCurrent, passwordChangesWithoutCurrent } from '../src/checks-passive.mjs';

const actor = { label: 'ana', headers: { cookie: 'sid=a' } };
const app = ({ mine, stranger }) => {
  const sent = [];
  return { sent, async request(o) { sent.push(o); return { allowed: true, responseHeaders: {}, ...(o.headers?.cookie ? mine : stranger) }; } };
};
const page = (html, status = 200) => ({ status, responseText: html });
const REFUSED = page('', 302);
const NO_CURRENT = '<form method="post" action="/account/password"><input type="password" name="newPassword"><input type="password" name="confirmPassword"></form>';
const WITH_CURRENT = '<form method="post"><input type="password" name="currentPassword"><input type="password" name="newPassword"></form>';
const ask = (s, over = {}) => checkPasswordChangeWithoutCurrent(s, 'http://app.test/account/password', { actor, ...over });

test('a change form shown only to the account, with no current-password field, is reported', async () => {
  const result = await ask(app({ mine: page(NO_CURRENT), stranger: REFUSED }));
  assert.equal(result.findings.length, 1);
  const [f] = result.findings;
  assert.equal(f.cwe, 'CWE-620');
  assert.equal(f.cweConfidence, 'likely');
  assert.equal(f.parameter, 'newPassword, confirmPassword');
  assert.match(f.description, /not shown it \(302\)/);
});

test('asking for the current password is correct', async () => {
  const result = await ask(app({ mine: page(WITH_CURRENT), stranger: REFUSED }));
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
});

test('a form shown to a visitor with no session is registration or reset, and not this', async () => {
  const s = app({ mine: page(NO_CURRENT), stranger: page(NO_CURRENT) });
  const result = await ask(s);
  assert.deepEqual(result.findings, []);
  assert.match(result.detail, /registration or reset/);
});

test('the autocomplete token says what a field is for, whatever it is named', () => {
  assert.equal(passwordChangesWithoutCurrent('<form><input type="password" name="p1" autocomplete="new-password"></form>').length, 1);
  assert.equal(passwordChangesWithoutCurrent('<form><input type="password" name="p0" autocomplete="current-password"><input type="password" name="p1" autocomplete="new-password"></form>').length, 0);
});

test('a sign-in form is not a change form', () => {
  assert.deepEqual(passwordChangesWithoutCurrent('<form><input name="user"><input type="password" name="password"></form>'), []);
});

test('a text field named for a new password is not a password field', () => {
  assert.deepEqual(passwordChangesWithoutCurrent('<form><input type="text" name="newPasswordHint"></form>'), []);
});

test('without an account nothing is sent', async () => {
  const s = app({ mine: page(NO_CURRENT), stranger: REFUSED });
  const result = await ask(s, { actor: null });
  assert.equal(result.inconclusive, true);
  assert.equal(s.sent.length, 0);
});

test('a page the account is refused is not judged, and the anonymous control is not spent', async () => {
  const s = app({ mine: page(NO_CURRENT, 403), stranger: REFUSED });
  const result = await ask(s);
  assert.deepEqual(result.findings, []);
  assert.equal(s.sent.length, 1);
});
