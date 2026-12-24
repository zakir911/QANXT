import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { scanSelf, SELF_CHECKS } from '../src/self-scan.mjs';
import { SECURITY_RISK, DENIAL } from '../src/scope-guard.mjs';

/**
 * TSC-041: the tool's own passive checks, against a real server shaped like the console and the
 * API, once with the faults this scan exists for and once with them fixed. Beside them, an
 * address nothing listens on: it is reported as not answering and nothing is asked of it.
 */
/** The real console's index.html is a script shell: the sign-in form is drawn by the script. */
const SHELL = '<!doctype html><html><head><title>QA NXT</title><script type="module" src="/assets/app.js"></script></head><body><div id="root"></div></body></html>';
const PAGE = '<!doctype html><html><head><title>QA NXT</title><script src="/assets/app.js"></script></head><body><form method="post" action="/login"><input type="password" name="p"></form></body></html>';

function serve(flawed, { onlyDebug = false } = {}) {
  const server = createServer((req, res) => {
    const secure = flawed && !onlyDebug ? {} : { 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'self'" };
    if (flawed && req.url === '/debug') { res.writeHead(200, { 'content-type': 'text/plain', ...secure }); res.end('heap=42MB uptime=3d connections=7'); return; }
    if (onlyDebug && req.url !== '/' && req.url !== '/index.html') { res.writeHead(404, { 'content-type': 'text/plain', ...secure }); res.end('not found'); return; }
    if (flawed && req.url === '/index.html.bak') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('<%@ page language="java" %>\n<% String dsn = "jdbc:x"; %>'); return; }
    if (flawed && req.url === '/.env') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('DATABASE_URL=postgres://u:p@db/x\nJWT_SECRET=abc\n'); return; }
    if (req.url.startsWith('/api') || req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json', ...secure }); res.end('{"status":"ok"}'); return; }
    if (req.url === '/' || req.url === '/login' || req.url === '/index.html') { res.writeHead(200, { 'content-type': 'text/html', ...secure }); res.end(flawed ? PAGE : SHELL); return; }
    res.writeHead(404, { 'content-type': 'text/plain', ...secure }); res.end('not found');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
const at = server => `http://127.0.0.1:${server.address().port}`;

test('the flawed installation is reported and the fixed one is not', async () => {
  const flawed = await serve(true);
  const fixed = await serve(false);
  try {
    const bad = await scanSelf({ apiUrl: at(flawed), consoleUrl: `${at(flawed)}/` });
    assert.ok(bad.findings.some(f => f.target === 'console' && f.title === 'x-content-type-options is not set'), JSON.stringify(bad.findings));
    assert.ok(bad.findings.some(f => f.check === 'misconfiguration' && /environment file/i.test(f.title) && ['High', 'Critical'].includes(f.severity)), JSON.stringify(bad.findings));
    assert.ok(bad.findings.some(f => f.check === 'backup-files' && f.title === 'A backup copy of a page is served as source'), JSON.stringify(bad.findings));
    assert.ok(bad.blocking >= 1);

    const good = await scanSelf({ apiUrl: at(fixed), consoleUrl: `${at(fixed)}/` });
    assert.deepEqual(good.findings.filter(f => f.check === 'headers' || f.check === 'misconfiguration'), []);
    assert.equal(good.blocking, 0);
    assert.equal(good.ran.filter(r => r.error).length, 0, JSON.stringify(good.ran));
    assert.match(good.ran.find(r => r.check === 'cleartext-credentials').note, /no password field/, 'a check with nothing to judge says so, and that is not a failure to run');
    assert.equal(good.ran.length, SELF_CHECKS.reduce((n, c) => n + c.on.length, 0));
    assert.deepEqual([...new Set(good.ran.map(r => r.check))].sort(),
      ['backup-files', 'cleartext-credentials', 'cors', 'graphql-introspection', 'headers', 'misconfiguration', 'source-maps', 'subresource-integrity', 'version-disclosure']);
  } finally {
    flawed.close(); fixed.close();
  }
});

test('an address that does not answer is named, and no check reads its silence as a finding', async () => {
  const fixed = await serve(false);
  const closed = await serve(false);
  const deadUrl = at(closed);
  closed.close();
  try {
    const r = await scanSelf({ apiUrl: at(fixed), consoleUrl: deadUrl });
    assert.deepEqual(r.findings.filter(f => f.target === 'console'), []);
    const reach = r.ran.filter(run => run.check === 'reachable');
    assert.equal(reach.length, 1);
    assert.equal(reach[0].target, 'console');
    assert.match(reach[0].error, /did not answer/);
    assert.equal(r.ran.filter(run => run.target === 'console' && run.check !== 'reachable').length, 0);
  } finally { fixed.close(); }
});

test('a High finding alone fails the release, not only a Critical one', async () => {
  const debug = await serve(true, { onlyDebug: true });
  try {
    const r = await scanSelf({ apiUrl: at(debug), consoleUrl: `${at(debug)}/` });
    const severities = [...new Set(r.findings.map(f => f.severity))];
    assert.ok(r.findings.some(f => f.title === 'A debug endpoint is reachable' && f.severity === 'High'), JSON.stringify(r.findings));
    assert.ok(!severities.includes('Critical'), JSON.stringify(severities));
    assert.ok(r.blocking >= 1);
  } finally { debug.close(); }
});

test('the self-scan sends nothing that changes the installation: an active request is refused by its scope', async () => {
  const fixed = await serve(false);
  let seen = null;
  try {
    const r = await scanSelf({ apiUrl: at(fixed), consoleUrl: `${at(fixed)}/`, checks: [{
      id: 'try-a-write', on: ['api'],
      run: async (scanner, url) => { seen = await scanner.request({ url, method: 'POST', risk: SECURITY_RISK.ACTIVE, testId: 'SELF-WRITE' }); return { skipped: !seen.allowed, findings: [] }; }
    }] });
    assert.equal(seen.allowed, false);
    assert.equal(seen.decision.reason, DENIAL.ACTIVE_NOT_ALLOWED, JSON.stringify(seen.decision));
    assert.deepEqual(r.ran.map(run => [run.check, run.skipped]), [['try-a-write', true]]);
  } finally { fixed.close(); }
});
