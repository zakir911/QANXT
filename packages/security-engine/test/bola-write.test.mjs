import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBolaWrite, writableField } from '../src/checks-authz.mjs';

/**
 * A stranger changing a record is a finding only when the change is read back, and only after the
 * owner's own write to the same field was read back first. The cases that would fool a status
 * check are the ones worth having: an endpoint that answers 200 and ignores the body, and one that
 * refuses everybody.
 */
const owner = { label: 'ana', resourceId: 's-1', headers: { cookie: 'sid=ana' }, csrf: 'tok-ana' };
const intruder = { label: 'ben', resourceId: 's-2', headers: { cookie: 'sid=ben' }, csrf: 'tok-ben' };

/** A records endpoint. `rule(caller, recordId)` decides whether a write lands. */
function app({ rule = () => true, applies = true, silent = false, ownerOf = { 's-1': 'ana', 's-2': 'ben' } } = {}) {
  const records = { 's-1': { id: 's-1', email: 'ana@uni.test', programme: 'Physics' },
                    's-2': { id: 's-2', email: 'ben@uni.test', programme: 'History' } };
  const sent = [];
  const scanner = {
    sent, records,
    async request({ url, method = 'GET', headers = {}, body }) {
      sent.push({ url, method, headers, body });
      const id = decodeURIComponent(new URL(url).pathname.split('/').pop());
      const caller = String(headers.cookie ?? '').replace('sid=', '');
      if (!records[id]) return { allowed: true, status: 404, responseBody: { error: 'not_found' } };
      if (method === 'GET') return { allowed: true, status: 200, responseBody: records[id] };
      if (!rule(caller, id, ownerOf)) {
        return silent ? { allowed: true, status: 200, responseBody: { updated: true } }
                      : { allowed: true, status: 403, responseBody: { error: 'forbidden' } };
      }
      if (applies) Object.assign(records[id], typeof body === 'string' ? Object.fromEntries(new URLSearchParams(body)) : body);
      return { allowed: true, status: 200, responseBody: { updated: true } };
    }
  };
  return scanner;
}
const ask = (scanner, over = {}) => checkBolaWrite(scanner, {
  baseUrl: 'http://uni.test', path: '/api/students/{id}', method: 'PATCH', owner, intruder,
  sample: { email: 'ana@uni.test', programme: 'Physics' }, marker: 'm1', ...over
});

test('a write that checks the session and not the owner is reported, and the value is put back', async () => {
  const s = app();
  const result = await ask(s);
  assert.equal(result.findings.length, 1);
  const [f] = result.findings;
  assert.equal(f.cwe, 'CWE-639');
  assert.equal(f.httpMethod, 'PATCH');
  assert.equal(f.observedAsRole, 'ben');
  assert.match(f.description, /own write to the same field was accepted and read back first/);
  // Restored: the owner's record carries what it carried before the check.
  assert.equal(s.records['s-1'].programme, 'Physics');
  assert.equal(s.sent.at(-1).headers.cookie, 'sid=ana');
});

test('a write that checks the owner is not a finding', async () => {
  const result = await ask(app({ rule: (caller, id, ownerOf) => ownerOf[id] === caller }));
  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
  assert.match(result.detail, /answered 403/);
});

test('an endpoint that answers 200 and ignores the body is not a finding', async () => {
  const result = await ask(app({ applies: false }));
  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /read back without it/);
});

test('an endpoint that refuses its owner too is not evaluated', async () => {
  const result = await ask(app({ rule: () => false }));
  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /could not change 'programme' on their own record either/);
});

test('each write carries its own account\'s anti-forgery token', async () => {
  const s = app();
  await ask(s);
  const writes = s.sent.filter(r => r.method === 'PATCH');
  assert.equal(writes[0].headers['x-csrf-token'], 'tok-ana');
  assert.equal(writes[1].headers['x-csrf-token'], 'tok-ben');
});

test('PATCH sends the one field; PUT sends the whole record with it changed', async () => {
  const patched = app(); await ask(patched);
  assert.deepEqual(Object.keys(patched.sent.find(r => r.method === 'PATCH').body), ['programme']);
  const put = app(); await ask(put, { method: 'PUT' });
  const body = put.sent.find(r => r.method === 'PUT').body;
  assert.deepEqual(Object.keys(body).sort(), ['email', 'programme']);
  assert.equal(body.email, 'ana@uni.test');
});

test('a form endpoint is sent a urlencoded body with the token in its field', async () => {
  const s = app();
  const result = await ask(s, { contentType: 'application/x-www-form-urlencoded', tokenField: '_csrf',
                                sample: { programme: 'Physics', _csrf: 'stale' } });
  assert.equal(result.findings.length, 1);
  const attempt = new URLSearchParams(s.sent.filter(r => r.method === 'PATCH')[1].body);
  assert.equal(attempt.get('_csrf'), 'tok-ben');
});

test('the same account twice, or no record of the owner\'s, is not evaluated', async () => {
  const same = await ask(app(), { intruder: owner });
  assert.equal(same.inconclusive, true);
  const none = await ask(app(), { owner: { ...owner, resourceId: undefined } });
  assert.equal(none.inconclusive, true);
});

test('the field written is one a person edits, never the token or an identifier', () => {
  assert.equal(writableField({ id: 's-1', student_id: 'x', _csrf: 't', nickname: 'A' }, '_csrf'), 'nickname');
  assert.equal(writableField({ id: 's-1', amount: 5 }, null), null);
  assert.equal(writableField({ csrfToken: 't', code: 'X' }, null), 'code');
  // Not the name the account signs in with while anything else will do.
  assert.equal(writableField({ email: 'a@b.test', programme: 'Physics' }, null), 'programme');
  assert.equal(writableField({ username: 'ana', email: 'a@b.test' }, null), 'email');
  assert.equal(writableField({ username: 'ana' }, null), null);
});

test('a stranger\'s write answered 200 and quietly dropped is not a finding', async () => {
  // Some applications answer every write with success and apply only the owner's.
  const result = await ask(app({ silent: true, rule: (caller, id, ownerOf) => ownerOf[id] === caller }));
  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
  assert.match(result.detail, /did not change it/);
});
