import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkHiddenFieldTrusted } from '../src/checks-logic.mjs';

/**
 * NEG-032. A membership form: a hidden role the page sets to "member", a hidden one-shot token
 * and return address, and a name the person types. Each accepted submission becomes a record
 * shown at /members/N with its role.
 *
 * `trustsRole` stores the role the request carries; the twin stores "member" whatever arrives.
 * `refusesRole` refuses any role it did not issue. `echoes` keeps "member" but prints back what
 * it was sent, visibly or in a comment.
 */
function club({ trustsRole = false, refusesRole = false, echoes = null, refuseAll = false, hideRole = false, badgeOnly = false, inPlace = false,
  locked = false, trustsLocked = false } = {}) {
  const records = []; let n = 0; const tokens = new Set();
  return (req, res, body) => {
    const u = new URL(req.url, 'http://x');
    const html = (s, status = 200) => { res.writeHead(status, { 'content-type': 'text/html' }); res.end(s); };
    if (u.pathname === '/join' && req.method === 'GET') {
      const t = `t${++n}`; tokens.add(t);
      return html(`<h1>Join</h1><form method="post" action="/join"><input type="hidden" name="_token" value="${t}">
        <input type="hidden" name="role" value="member"><input type="hidden" name="returnUrl" value="/members">
        <input name="name" required>${locked ? `<label>Member number <input name="memberNo" value="M-100" readonly></label>
        <label>Plan <select name="plan" disabled><option value="basic" selected>Basic</option></select></label>
        <label>Notes <input name="notes" placeholder="not disabled, not readonly"></label>` : ''}<button>Join</button></form>`);
    }
    const form = new URLSearchParams(body);
    if (u.pathname === '/join' && req.method === 'POST') {
      if (!tokens.delete(form.get('_token'))) return html('bad token', 403);
      if (refuseAll) return html('<p>Joining is closed.</p>', 422);
      if (refusesRole && form.get('role') !== 'member') return html('<p>That role cannot be chosen.</p>', 422);
      const role = trustsRole ? form.get('role') : 'member';
      const echo = echoes === 'visible' ? `<p>You asked for: ${form.get('role')}</p>` : echoes === 'comment' ? `<!-- role=${form.get('role')} -->` : '';
      const shownRole = hideRole || (badgeOnly && role === 'member') ? '' : `<p>Role: ${role}</p>`;
      if (inPlace) return html(`<h1>Thanks, ${form.get('name')}</h1><p>Role: ${form.get('role')}</p>`);
      const lockedShown = locked ? `<p>Member number: ${trustsLocked ? form.get('memberNo') : 'M-100'}</p><p>Plan: ${trustsLocked ? form.get('plan') : 'basic'}</p>` : '';
      records.push(`<h1>${form.get('name')}</h1>${shownRole}${echo}${lockedShown}`);
      res.writeHead(303, { location: `/members/${records.length}` }); return res.end();
    }
    const m = /^\/members\/(\d+)$/.exec(u.pathname);
    if (m && records[m[1] - 1]) return html(records[m[1] - 1]);
    html('not found', 404);
  };
}
function serve(handler) {
  return new Promise(resolve => {
    const server = http.createServer(async (req, res) => { let b = ''; for await (const c of req) b += c; handler(req, res, b); });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}
const scanner = () => new SecurityScanner({ profile: 'deep', scope: { enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
  allowActiveTesting: true, authorizationNote: 'A local server started by this test.' } });
async function against(options, fn) { const lab = await serve(club(options)); try { return await fn(lab.base); } finally { lab.server.close(); } }
const run = options => against(options, base => checkHiddenFieldTrusted(scanner(), { baseUrl: base, page: '/join', random: () => 0.5 }));

test('a server that stores the hidden role the request carries is reported against that field', async () => {
  const r = await run({ trustsRole: true });
  assert.equal(r.findings.length, 1, JSON.stringify(r).slice(0, 400));
  const [f] = r.findings;
  assert.equal(f.parameter, 'role');
  assert.equal(f.cwe, 'CWE-472');
  assert.equal(f.endpoint, '/join');
  assert.match(f.description, /read on a request of its own, shows qanxt-hidden-550000/);
  assert.equal(f.severityFactors.toJSON().impact, 'severe', 'a role decides what the caller may do');
  // What the worker's reporter reads with no fallback.
  assert.equal(typeof f.severityFactors.severity, 'string');
  assert.equal(f.exchanges.length, 4);
  for (const k of ['title', 'impact', 'remediation', 'subject', 'httpMethod', 'cweConfidence', 'owaspWebCategory']) assert.ok(f[k], k);
});

test('the twin that decides the role itself is sound, and says the value was not used', async () => {
  const r = await run({});
  assert.deepEqual(r.findings, []);
  assert.equal(r.ok, true);
  assert.match(r.detail, /role changed to qanxt-hidden-550000 was accepted and is not shown afterwards/);
});

test('a server that refuses a role it never issued is sound', async () => {
  const r = await run({ trustsRole: true, refusesRole: true });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /was refused/);
});

test('a page that prints back what it was sent, beside the role it really kept, is not reported', async () => {
  const visible = await run({ echoes: 'visible' });
  assert.deepEqual(visible.findings, []);
  assert.match(visible.detail, /beside the original member/);
  const comment = await run({ echoes: 'comment' });
  assert.deepEqual(comment.findings, []);
  assert.match(comment.detail, /not shown afterwards/);
});

test('a role kept and never shown cannot be seen, and nothing is claimed', async () => {
  const r = await run({ trustsRole: true, hideRole: true });
  assert.deepEqual(r.findings, []);
});

test('a role shown only when it is not the ordinary one is still read back and reported', async () => {
  const r = await run({ trustsRole: true, badgeOnly: true });
  assert.equal(r.findings.length, 1, JSON.stringify(r).slice(0, 400));
});

test('a value printed on the response to the submission itself, with no separate read, is not called kept', async () => {
  const r = await run({ inPlace: true });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /not read back on a separate request/);
});

test('the token and the return address are never changed: they have checks of their own', async () => {
  const sent = [];
  const s = scanner(); const request = s.request.bind(s);
  s.request = async args => { if (args.method === 'POST') sent.push(new URLSearchParams(args.body)); return request(args); };
  await against({}, base => checkHiddenFieldTrusted(s, { baseUrl: base, page: '/join', random: () => 0.5 }));
  assert.equal(sent.length, 2);
  for (const body of sent) assert.equal(body.get('returnUrl'), '/members');
  assert.equal(sent[1].get('role'), 'qanxt-hidden-550000');
});

test('a form refused as the page gives it says nothing about the field', async () => {
  const r = await run({ trustsRole: true, refuseAll: true });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /not accepted as the page gives it/);
});

test('FUN-032: a read-only and a disabled field kept as the request sends them are reported, each by its kind', async () => {
  const r = await run({ locked: true, trustsLocked: true });
  const byField = Object.fromEntries(r.findings.map(f => [f.parameter, f]));
  assert.deepEqual(Object.keys(byField).sort(), ['memberNo', 'plan'], JSON.stringify(r).slice(0, 500));
  assert.match(byField.memberNo.title, /^The read-only memberNo/);
  assert.match(byField.memberNo.description, /shows memberNo as a read-only field \(M-100\)/);
  assert.match(byField.plan.title, /^The disabled plan/);
  assert.equal(byField.plan.severityFactors.toJSON().impact, 'severe', 'a plan decides what the caller may do');
});

test('FUN-032: the twin that keeps its own member number and plan is sound', async () => {
  const r = await run({ locked: true });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /memberNo changed to .* was accepted and is not shown afterwards/);
});

test('a placeholder that says "disabled" is not a disabled field', async () => {
  const { readPostForms } = await import('../src/checks-logic.mjs');
  const [form] = readPostForms('<form method="post" action="/x"><input name="notes" placeholder="is disabled here"><input name="n" value="x readonly y"></form>', 'http://h/');
  assert.equal(form.locked.size, 0);
  // Every kind of field a person cannot change is read as such.
  const [all] = readPostForms('<form method="post" action="/x"><input name="a" readonly value="1"><input name="b" disabled value="2">'
    + '<select name="c" disabled><option value="z" selected>z</option></select><textarea name="d" readonly>hi</textarea></form>', 'http://h/');
  assert.deepEqual([...all.locked], [['a', 'read-only'], ['b', 'disabled'], ['c', 'disabled'], ['d', 'read-only']]);
});
