import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkBackupFiles, BACKUP_SUFFIXES } from '../src/checks-passive.mjs';

const PHP = '<?php $db = new PDO("mysql:host=db", "app", "s3cret"); ?>\n<html>login</html>';
const PAGE = '<html><body><form>login</form></body></html>';

function start(routes, fallback = { status: 404, body: 'Not Found' }) {
  return new Promise(resolve => {
    const asked = [];
    const server = http.createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      asked.push(path);
      const answer = routes[path] ?? fallback;
      res.writeHead(answer.status, { 'content-type': answer.type ?? 'text/html' });
      res.end(answer.body);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, asked, base: `http://127.0.0.1:${server.address().port}` }));
  });
}
async function run(routes, path = '/login.php', fallback) {
  const lab = await start(routes, fallback);
  try {
    const scanner = new SecurityScanner({ profile: 'standard', scope: {
      enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
      allowActiveTesting: false, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } });
    return { result: await checkBackupFiles(scanner, `${lab.base}${path}`), asked: lab.asked };
  } finally { lab.server.close(); }
}

test('a .bak copy served as PHP source is reported, and the page itself is not', async () => {
  const { result } = await run({ '/login.php': { status: 200, body: PAGE }, '/login.php.bak': { status: 200, body: PHP, type: 'application/octet-stream' } });
  assert.deepEqual(result.findings.map(f => [f.endpoint, f.cwe]), [['/login.php.bak', 'CWE-530']]);
});

test('every suffix is asked after the page and one control', async () => {
  const { asked } = await run({ '/login.php': { status: 200, body: PAGE } });
  assert.deepEqual(asked, ['/login.php', '/login.php.qanxt-7c1e9b', ...BACKUP_SUFFIXES.map(s => `/login.php${s}`)]);
});

test('an editor copy (~) of an ASP.NET page is reported', async () => {
  const { result } = await run({ '/Default.aspx': { status: 200, body: PAGE },
    '/Default.aspx~': { status: 200, body: '<%@ Page Language="C#" %>\n<html></html>' } }, '/Default.aspx');
  assert.deepEqual(result.findings.map(f => f.endpoint), ['/Default.aspx~']);
});

test('an application answering its own page to every address reports nothing', async () => {
  const { result } = await run({}, '/login.php', { status: 200, body: PAGE });
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
  assert.match(result.detail, /answers 200 to any address/);
});

test('a catch-all that answers source to every address is the control, not a backup', async () => {
  const { result } = await run({ '/login.php': { status: 200, body: PAGE } }, '/login.php', { status: 200, body: PHP });
  assert.deepEqual(result.findings, []);
});

test('a page that already shows source is a different defect, and its copy is not this one', async () => {
  const { result } = await run({ '/raw.php': { status: 200, body: PHP }, '/raw.php.old': { status: 200, body: PHP } }, '/raw.php');
  assert.deepEqual(result.findings, []);
});

test('a copy with no server source is not reported', async () => {
  const { result } = await run({ '/login.php': { status: 200, body: PAGE }, '/login.php.old': { status: 200, body: '<html>old login</html>' } });
  assert.deepEqual(result.findings, []);
});

test('a zip named after the page is reported; a zip suffix answering text is not', async () => {
  const zipped = await run({ '/report.php': { status: 200, body: PAGE }, '/report.php.zip': { status: 200, body: 'PK\x03\x04rest', type: 'application/zip' } }, '/report.php');
  assert.deepEqual(zipped.result.findings.map(f => f.title), ['An archive named after a page is served']);
  const text = await run({ '/report.php': { status: 200, body: PAGE }, '/report.php.bak': { status: 200, body: 'PK\x03\x04rest' } }, '/report.php');
  assert.deepEqual(text.result.findings, []);
});

test('a page with no file name is not asked, and says why', async () => {
  const { result, asked } = await run({ '/login': { status: 200, body: PAGE } }, '/login');
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /no file name/);
  assert.deepEqual(asked, []);
});

test('a page refused to this account is not evaluated', async () => {
  const { result, asked } = await run({ '/admin.php': { status: 403, body: 'no' } }, '/admin.php');
  assert.equal(result.inconclusive, true);
  assert.deepEqual(asked, ['/admin.php']);
});

test('a configuration backup carrying connection strings is reported', async () => {
  const { result } = await run({ '/web.config': { status: 200, body: '<html>refused</html>' },
    '/web.config.old': { status: 200, body: '<configuration><connectionStrings><add name="db"/></connectionStrings></configuration>' } }, '/web.config');
  assert.deepEqual(result.findings.map(f => f.endpoint), ['/web.config.old']);
});

test('an error page quoting source is not a served copy', async () => {
  const { result } = await run({ '/login.php': { status: 200, body: PAGE }, '/login.php.bak': { status: 404, body: PHP } });
  assert.deepEqual(result.findings, []);
});
