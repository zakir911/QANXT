import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkSsrfForm } from '../src/checks-logic.mjs';

/**
 * A timetable import form, as registry-records draws it (UR_D09): a session, a one-shot token,
 * and a field holding a feed address that the server fetches. Twins differ only in what the
 * server does with the address:
 *  - fetches: tries to connect, and shows why it could not (the flaw);
 *  - allowlist: refuses anything that is not an approved feed, in words;
 *  - blocks-internal: refuses loopback and private ranges, in words;
 *  - generic: tries to connect, but shows only "Something went wrong" whatever happened;
 *  - token: refuses every submission, its own token included;
 *  - queues: answers every value with the same acknowledgement, fetching nothing now;
 *  - rejects-400: refuses internal addresses with a 400 whose page names its own status.
 */
function importer(mode) {
  let n = 0; const tokens = new Set();
  return async (req, res, body) => {
    const u = new URL(req.url, 'http://x');
    const html = (s, status = 200) => { res.writeHead(status, { 'content-type': 'text/html' }); res.end(s); };
    if (req.headers.cookie !== 'sid=ok') { res.writeHead(302, { location: '/login' }); return res.end(); }
    if (u.pathname === '/timetable' && req.method === 'GET') {
      const t = `t${++n}`; tokens.add(t);
      return html(`<h1>Timetable</h1><form method="post" action="/timetable/import"><input type="hidden" name="csrf" value="${t}">
        <label for="feed">Feed address</label><input id="feed" name="url" value="http://feeds.example.test/a.ics"><button>Import</button></form>`);
    }
    if (u.pathname === '/timetable/import' && req.method === 'POST') {
      const form = new URLSearchParams(body);
      if (mode === 'token' || !tokens.delete(form.get('csrf'))) return html('A valid token is required.', 403);
      if (mode === 'queues') return html('<p>Thanks: the feed is queued and will be imported overnight.</p>');
      let target;
      try { target = new URL(form.get('url')); } catch { return html('<p>Could not read that feed: not a URL</p>'); }
      if (mode === 'rejects-400' && /^(127\.|10\.)/.test(target.hostname)) return html('<h1>Bad Request</h1><p>status code 400</p>', 400);
      if (mode === 'allowlist' && target.hostname !== 'feeds.example.test') return html('<p>That feed is not on the approved list.</p>');
      if (mode === 'blocks-internal' && /^(127\.|10\.|192\.168\.)/.test(target.hostname)) return html('<p>Internal addresses are not allowed.</p>');
      // The generic twin hides the outcome either way: a fetch that succeeded is as silent as one
      // that failed. (In some networks 10.255.255.1 is answered, so the outcome varies.)
      if (mode === 'generic') { await fetch(target, { signal: AbortSignal.timeout(400) }).catch(() => null); return html('<p>Something went wrong.</p>'); }
      try {
        const r = await fetch(target, { signal: AbortSignal.timeout(400) });
        return html(`<p>The feed answered ${r.status}.</p>`);
      } catch (e) {
        return html(mode === 'generic' ? '<p>Something went wrong.</p>' : `<p>Could not read that feed: ${String(e.message)}</p>`);
      }
    }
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
const actor = { label: 'lecturer', cookie: 'sid=ok' };
async function against(mode, page = '/timetable') {
  const lab = await serve(importer(mode));
  try { return await checkSsrfForm(scanner(), { baseUrl: lab.base, page, actor }); } finally { lab.server.close(); }
}

test('a form whose server tries to fetch an internal address is reported against that field', async () => {
  const r = await against('fetches');
  assert.equal(r.findings.length, 1, JSON.stringify(r).slice(0, 400));
  assert.equal(r.findings[0].cwe, 'CWE-918');
  assert.equal(r.findings[0].parameter, 'url');
  assert.equal(r.findings[0].endpoint, '/timetable/import');
  assert.equal(r.findings[0].httpMethod, 'POST');
  assert.match(r.findings[0].description, /fetch failed/);
});

test('an allowlist that refuses in words is sound, not reported', async () => {
  const r = await against('allowlist');
  assert.deepEqual(r.findings, [], JSON.stringify(r).slice(0, 300));
  assert.equal(r.ok, true);
});

test('a server that refuses internal addresses in words is sound, though it answers them differently from a word', async () => {
  const r = await against('blocks-internal');
  assert.deepEqual(r.findings, []);
  assert.equal(r.ok, true);
});

test('a bare error is neither a finding nor clean: whether it fetched cannot be read', async () => {
  const r = await against('generic');
  assert.deepEqual(r.findings, []);
  assert.equal(r.inconclusive, true);
  assert.match(r.reason, /neither a refusal nor words a connection attempt produces/);
});

test('a form that refuses its own token says nothing about addresses', async () => {
  const r = await against('token');
  assert.equal(r.inconclusive, true);
  assert.match(r.reason, /refused even a submission carrying its own token \(403\)/);
});

test('a page with no address field is not tested, rather than sound', async () => {
  const r = await against('fetches', '/nowhere');
  assert.equal(r.inconclusive, true);
});

test('a form that answers every value the same way is not using the field as a destination now', async () => {
  const r = await against('queues');
  assert.deepEqual(r.findings, []);
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
});

test('a 400 refusal is a refusal, even when its page names its own status code', async () => {
  const r = await against('rejects-400');
  assert.deepEqual(r.findings, []);
  assert.equal(r.ok, true);
});
