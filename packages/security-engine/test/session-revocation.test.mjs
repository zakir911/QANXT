import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkSessionRevocation, revokeForms } from '../src/checks-logic.mjs';

/**
 * An account with an active-sessions page. Each session has its own anti-forgery token, as a real
 * one would, so the form a session reads is only valid for that session.
 *   honest      — ending a session invalidates it
 *   listOnly    — the row disappears and the session keeps working (the flaw)
 *   ownRow      — the reader's own row has a form too, marked "This device"
 *   sticky      — the end is accepted and the row stays listed
 *   all         — ending one session ends every session
 *   bare        — no per-row forms at all, only "Sign out of all other sessions"
 *   opaque      — every row has a form, none is marked, and each names its session by a handle
 *                 that differs per reader, so which row is B cannot be known
 *   refused     — ending a session answers 403
 *   single      — a second sign-in is handed a session that does not work
 */
function app(mode) {
  const sessions = new Map(); let n = 0; const ended = new Set();
  const handler = (req, res) => {
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const html = (b, status = 200, headers = {}) => { res.writeHead(status, { 'content-type': 'text/html', ...headers }); res.end(b); };
      if (u.pathname === '/login' && req.method === 'GET') return html('<form method=post action=/login><input name=username><input type=password name=password></form>');
      if (u.pathname === '/login') {
        if (new URLSearchParams(body).get('password') !== 'lab-password') return html('no', 401);
        const id = `s${++n}`;
        if (!(mode === 'single' && sessions.size > 0)) sessions.set(id, { csrf: `t${id}x` });
        return html('', 302, { location: '/home', 'set-cookie': `sid=${id}; Path=/; HttpOnly` });
      }
      const id = /sid=(\w+)/.exec(req.headers.cookie ?? '')?.[1];
      const s = sessions.get(id);
      if (!s) return html('<form><input type=password name=password></form>', 200);
      if (u.pathname === '/account/sessions' && req.method === 'GET') {
        const rows = [...sessions.keys()].filter(k => !ended.has(k)).map(k => {
          const mine = k === id;
          if (mode === 'bare') return `<li>Chrome on Linux${mine ? ' (this device)' : ''}</li>`;
          if (mine && mode !== 'ownRow' && mode !== 'opaque') return '<li>Chrome on Linux <b>This device</b></li>';
          return `<li>Chrome on Linux${mine && mode !== 'opaque' ? ' <b>This device</b>' : ''} <form method=post action="/account/sessions/end"><input type=hidden name=_csrf value="${s.csrf}"><input type=hidden name=session value="${mode === 'opaque' ? `${k}-for-${id}` : k}"><button>Sign out</button></form></li>`;
        });
        const all = `<form method=post action="/account/sessions/end-all"><input type=hidden name=_csrf value="${s.csrf}"><button>Sign out of all other sessions</button></form>`;
        return html(`<h1>Where you're signed in</h1><ul>${rows.join('')}</ul>${all}`);
      }
      if (u.pathname === '/account/sessions/end') {
        const f = new URLSearchParams(body);
        if (f.get('_csrf') !== s.csrf || mode === 'refused') return html('forbidden', 403);
        const victim = f.get('session').replace(/-for-\w+$/, '');
        if (mode !== 'sticky') ended.add(victim);
        if (mode === 'honest' || mode === 'ownRow') sessions.delete(victim);
        if (mode === 'all') { for (const k of [...sessions.keys()]) { sessions.delete(k); ended.add(k); } }
        return html('', 303, { location: '/account/sessions' });
      }
      html('<h1>Your account</h1><p>Balance £120</p>');
    });
  };
  return handler;
}
function serve(handler) {
  return new Promise(resolve => { const server = http.createServer(handler); server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })); });
}
const scanner = () => new SecurityScanner({ profile: 'deep', scope: { enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'], allowActiveTesting: true, authorizationNote: 'A local server started by this test.' } });
async function run(mode, overrides = {}) {
  const lab = await serve(app(mode));
  try { return await checkSessionRevocation(scanner(), { baseUrl: lab.base, username: 'ana', password: 'lab-password', witness: '/home', sessionsPage: '/account/sessions', ...overrides }); }
  finally { lab.server.close(); }
}

test('a session ended from the sessions page that keeps working is reported; one that stops is not', async () => {
  const flawed = await run('listOnly');
  assert.equal(flawed.findings.length, 1);
  assert.equal(flawed.findings[0].category, 'RevokedSessionStillWorks');
  assert.match(flawed.findings[0].description, /^ana was signed in twice\. Session A ended session B from \/account\/sessions \(answered 303.*\), and the page stopped listing it, yet session B was still served \/home \(200\)\.$/);
  const honest = await run('honest');
  assert.deepEqual(honest.findings, []);
  assert.equal(honest.detail, "Session B, found as the row missing from session B's own view, was ended from /account/sessions and then refused /home (200); session A was still served it (200).");
});

test('B is found by the row its own view marks as current when every row has a form', async () => {
  const r = await run('ownRow');
  assert.match(r.detail, /^Session B, found as the row session B's view marks as current, was ended/);
});

test('ending every session is noted and not reported; an end the page does not honour is not evaluated', async () => {
  assert.match((await run('all')).detail, /session A was refused it too \(200\), so ending one session ended both, which is not a security fault\.$/);
  assert.match((await run('sticky')).reason, /was accepted \(answered 303.*\) but \/account\/sessions still lists it/);
});

test('no single-session form, no sessions page, or no account is not evaluated, and nothing is ended', async () => {
  assert.match((await run('bare')).reason, /offers no form that ends a single session/);
  assert.match((await run('opaque')).reason, /^Which of the 2 rows on \/account\/sessions is session B could not be told apart, and a session the scan did not open is not ended on a guess\.$/);
  assert.match((await run('refused')).reason, /^Ending session B from \/account\/sessions answered 403, so whether a revoked session stops working was not reached\.$/);
  assert.match((await run('single')).reason, /^\/home was not served to ana \(session B\) \(200\)/);
  assert.match((await run('honest', { sessionsPage: null })).reason, /No page listing active sessions was mapped/);
  assert.match((await run('honest', { password: null })).reason, /An account with its password/);
  assert.match((await run('honest', { password: 'wrong' })).reason, /could not be signed in twice/);
});

test('rows are read with their own words, and a form ending every session is never a candidate', () => {
  const forms = revokeForms('<li>Firefox <form action=/end method=post><input type=hidden name=id value=7><button>Revoke</button></form></li>'
    + '<li>Safari <b>Current session</b><form action=/end method=post><input type=hidden name=id value=8><input type=submit value="Log out"></form></li>'
    + '<form action=/search><button>Search</button></form><form action=/end-all method=post><button>Sign out everywhere</button></form>');
  assert.deepEqual(forms.map(f => [f.action, f.method, f.fields.id, f.current]), [['/end', 'POST', '7', false], ['/end', 'POST', '8', true]]);
});
