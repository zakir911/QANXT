import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkStoredXss } from '../src/checks-xss.mjs';

/**
 * SEC-003: a stored value is most dangerous where the writer never looks: the screen an
 * administrator reviews it on, and the email the application sends about it.
 */
const html = (status, body) => ({ allowed: true, status, responseText: body, responseHeaders: { 'content-type': 'text/html' } });
const escape = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** An application that stores each write and renders it on /admin/review only to the admin. */
function app({ adminEncodes = false, adminJson = false } = {}) {
  let stored = '';
  const sent = [];
  return {
    sent, get stored() { return stored; },
    async request(options) {
      sent.push(options);
      if (options.method === 'POST') { stored = new URLSearchParams(options.body).get('comment') ?? new URLSearchParams(options.body).get('title') ?? ''; return html(200, '<p>Thanks</p>'); }
      if (options.url.endsWith('/admin/review')) {
        if (options.headers?.cookie !== 'sid=admin') return html(403, '<p>Forbidden</p>');
        if (adminJson) return { allowed: true, status: 200, responseText: JSON.stringify({ comment: stored }), responseHeaders: { 'content-type': 'application/json' } };
        return html(200, `<td>${adminEncodes ? escape(stored) : stored}</td>`);
      }
      return html(200, `<p>${escape(stored)}</p>`);   // the writer's own screens encode
    }
  };
}
const writer = { label: 'applicant osei', cookie: 'sid=w', headers: { cookie: 'sid=w' } };
const admin = { label: 'reviewer hale', cookie: 'sid=admin', headers: { cookie: 'sid=admin' } };
const base = { baseUrl: 'http://app.test', writePath: '/feedback', readPath: '/feedback', field: 'comment',
  actor: writer, contentType: 'application/x-www-form-urlencoded' };

test('a value rendered raw on a screen only the reviewer reaches is stored XSS, observed as the reviewer', async () => {
  const scanner = app();
  const r = await checkStoredXss(scanner, { ...base, readers: [{ actor: admin, paths: ['/admin/review'] }] });
  assert.deepEqual(r.findings.map(f => f.category), ['StoredXSS']);
  assert.equal(r.findings[0].endpoint, '/admin/review');
  assert.equal(r.findings[0].observedAsRole, 'reviewer hale');
  assert.match(r.findings[0].description, /written as applicant osei and rendered to reviewer hale/);
  const read = scanner.sent.find(o => o.url.endsWith('/admin/review'));
  assert.equal(read.headers.cookie, 'sid=admin', 'read with the reviewer\'s session, not the writer\'s');
});

test('the twin whose review screen encodes is clean, and without the reviewer the screen is never read', async () => {
  const clean = await checkStoredXss(app({ adminEncodes: true }), { ...base, readers: [{ actor: admin, paths: ['/admin/review'] }] });
  assert.deepEqual(clean.findings, []);
  // A JSON answer is not rendered as markup, whatever it carries.
  const json = await checkStoredXss(app({ adminJson: true }), { ...base, readers: [{ actor: admin, paths: ['/admin/review'] }] });
  assert.deepEqual(json.findings, []);
  const scanner = app();
  const none = await checkStoredXss(scanner, base);
  assert.deepEqual(none.findings, []);
});

/** A test mailbox holding whatever the application sent after a write. */
function mailbox(render) {
  const asked = [];
  return { asked, async messages(options) { asked.push(options); return render(); } };
}

test('a value pasted raw into the application\'s email is reported, naming the message', async () => {
  const scanner = app();
  const inbox = mailbox(() => [{ id: '1', to: ['ops@app.test'], subject: 'New feedback', at: new Date(), body: `<p>${scanner.stored}</p>` }]);
  const started = Date.now();
  const r = await checkStoredXss(scanner, { ...base, inbox });
  assert.deepEqual(r.findings.map(f => f.category), ['StoredXSS']);
  assert.match(r.findings[0].title, /pasted into an email/);
  assert.match(r.findings[0].description, /arrived in an email to ops@app\.test \("New feedback"\)/);
  assert.ok(inbox.asked[0].since <= started && inbox.asked[0].since > started - 5000, 'only mail sent around this write is read');
});

test('an email that encodes the value, or another write\'s mail, is not a finding', async () => {
  const scanner = app();
  const encoded = mailbox(() => [{ id: '1', to: ['ops@app.test'], subject: 'New feedback', at: new Date(), body: `<p>${escape(scanner.stored)}</p>` }]);
  assert.deepEqual((await checkStoredXss(scanner, { ...base, inbox: encoded })).findings, []);
  const other = mailbox(() => [{ id: '2', to: ['ops@app.test'], subject: 'Other', at: new Date(), body: '<p><qanxt-qanxt7x2> stored by an QA NXT security test in title</p>' }]);
  assert.deepEqual((await checkStoredXss(app(), { ...base, inbox: other })).findings, []);
});

test('a mailbox that cannot be read is named, not taken as clean mail', async () => {
  const broken = { async messages() { throw new Error('connection refused'); } };
  const r = await checkStoredXss(app(), { ...base, inbox: broken });
  assert.deepEqual(r.findings, []);
  assert.match(JSON.stringify(r), /the test mailbox could not be read \(connection refused\)/);
});
