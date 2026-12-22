import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkSelfApproval, createdReference } from '../src/checks-authz.mjs';

/**
 * Maker-checker against an approvals service with the flaw, its corrected twin, and the two
 * servers that would fool a check without the paired control: one where the maker may not
 * approve anything, and one whose create answer names no record.
 */
function lab({ selfApprovalAllowed, approvers = ['maya', 'carl'], namesRecord = true, redirect = false }) {
  const records = new Map();
  let next = 1;
  return new Promise(resolve => {
    const server = http.createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const who = String(req.headers.cookie ?? '').replace('sid=', '');
      const json = (status, value, extra = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...extra }); res.end(JSON.stringify(value)); };
      if (!who) return json(401, { error: 'sign in' });
      if (req.method === 'POST' && req.url === '/api/refunds') {
        const id = `rf-${next++}`;
        records.set(id, { id, raisedBy: who, status: 'pending' });
        if (redirect) { res.writeHead(303, { location: `/refunds/${id}` }); return res.end(); }
        return json(201, namesRecord ? { id, status: 'pending' } : { status: 'pending' });
      }
      const m = /^\/api\/refunds\/([^/]+)\/approve$/.exec(req.url ?? '');
      if (req.method === 'POST' && m) {
        const record = records.get(decodeURIComponent(m[1]));
        if (!record) return json(404, { error: 'not found' });
        if (!approvers.includes(who)) return json(403, { error: 'not an approver' });
        if (!selfApprovalAllowed && record.raisedBy === who) return json(403, { error: 'you raised this' });
        record.status = 'approved';
        return json(200, record);
      }
      json(404, { error: 'not found' });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, records, base: `http://127.0.0.1:${server.address().port}` }));
  });
}
const scanner = () => new SecurityScanner({ profile: 'deep', scope: {
  enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
  allowActiveTesting: true, authorizationNote: 'A local server started by this test.' } });
const maker = { label: 'maker maya', headers: { cookie: 'sid=maya' } };
const checker = { label: 'checker carl', headers: { cookie: 'sid=carl' } };
async function run(options, over = {}) {
  const { server, records, base } = await lab(options);
  try {
    const result = await checkSelfApproval(scanner(), { baseUrl: base, createPath: '/api/refunds',
      createBody: { amount: '10.00' }, approvePath: '/api/refunds/{id}/approve', maker, checker, ...over });
    return { result, records };
  } finally { server.close(); }
}

test('an approver approving their own refund is reported, with all four exchanges', async () => {
  const { result, records } = await run({ selfApprovalAllowed: true });
  assert.equal(result.findings.length, 1);
  const [f] = result.findings;
  assert.equal(f.cwe, 'CWE-863');
  assert.equal(f.category, 'SegregationOfDuties');
  assert.equal(f.exchanges.length, 4);
  assert.match(f.description, /maker maya raised record rf-2/);
  assert.equal(records.get('rf-2').status, 'approved');
});

test('the twin that refuses an approval by the raiser passes, after the maker approved someone else\'s', async () => {
  const { result } = await run({ selfApprovalAllowed: false });
  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
  assert.match(result.detail, /approved checker carl's record .* refused on their own \(answered 403\)/);
});

test('a maker who may not approve anything says nothing about segregation of duties', async () => {
  const { result } = await run({ selfApprovalAllowed: false, approvers: ['carl'] });
  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, undefined);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /could not approve a record checker carl raised either/);
});

test('a create answer naming no record stops the check rather than guessing an address', async () => {
  const { result } = await run({ selfApprovalAllowed: true, namesRecord: false });
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /named no reference/);
});

test('a create that redirects to the new record is read by its address', async () => {
  const { result } = await run({ selfApprovalAllowed: true, redirect: true });
  assert.equal(result.findings.length, 1);
});

test('one account cast as both maker and checker is refused', async () => {
  const { result } = await run({ selfApprovalAllowed: true }, { checker: { ...maker } });
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /same identity/);
});

test('createdReference reads a field, a nested field and a Location, and not a /new redirect', () => {
  assert.equal(createdReference({ responseBody: { id: 7 } }), '7');
  assert.equal(createdReference({ responseBody: { data: { ref: 'a' } } }, 'ref'), 'a');
  assert.equal(createdReference({ headers: { location: '/x/rf-9?ok=1' } }), 'rf-9');
  assert.equal(createdReference({ headers: { location: '/x/new' } }), null);
});

test('an approval address with nowhere to put the reference is refused before anything is sent', async () => {
  const { result, records } = await run({ selfApprovalAllowed: true }, { approvePath: '/api/refunds/approve' });
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /expected \{id\}/);
  assert.equal(records.size, 0);
});
