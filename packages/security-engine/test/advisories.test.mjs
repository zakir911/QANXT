import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkVersionDisclosure, compareServerVersions, componentsIn, serverAdvisoriesFor } from '../src/checks-passive.mjs';

function serve(server) {
  return new Promise(resolve => { const s = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html', server }); res.end('<h1>ok</h1>'); });
    s.listen(0, '127.0.0.1', () => resolve({ s, base: `http://127.0.0.1:${s.address().port}` })); });
}
const scanner = () => new SecurityScanner({ profile: 'deep', scope: { enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'], allowActiveTesting: true, authorizationNote: 'A local server started by this test.' } });
async function run(server, options) { const lab = await serve(server); try { return await checkVersionDisclosure(scanner(), `${lab.base}/`, 'v', options); } finally { lab.s.close(); } }

test('Apache 2.4.49 with OpenSSL 1.0.1f is matched to both advisories', async () => {
  const r = await run('Apache/2.4.49 (Unix) OpenSSL/1.0.1f');
  assert.deepEqual(r.findings.filter(f => f.category === 'KnownVulnerableComponent').map(f => f.subject).sort(), ['advisory:CVE-2014-0160', 'advisory:CVE-2021-41773']);
});

test('the patched releases are not matched: Apache 2.4.51 and OpenSSL 1.0.1g', async () => {
  const r = await run('Apache/2.4.51 (Unix) OpenSSL/1.0.1g');
  assert.deepEqual(r.findings.filter(f => f.category === 'KnownVulnerableComponent'), []);
  assert.equal(r.findings.filter(f => f.category === 'VersionDisclosure').length, 1, 'the version is still disclosed');
});

test('an operator advisory is matched in the same way', async () => {
  const r = await run('Kestrel/7.0.3', { advisories: [{ component: 'kestrel', from: '7.0.0', to: '7.0.4', id: 'INTERNAL-42', summary: 'our own note' }] });
  assert.deepEqual(r.findings.filter(f => f.category === 'KnownVulnerableComponent').map(f => f.subject), ['advisory:INTERNAL-42']);
});

test('versions compare by number then letter, and ranges are inclusive', () => {
  assert.equal(compareServerVersions('1.0.1f', '1.0.1'), 1);
  assert.equal(compareServerVersions('1.0.1g', '1.0.1f'), 1);
  assert.equal(compareServerVersions('1.20.0', '1.9.9'), 1);
  assert.equal(compareServerVersions('2.4.49', '2.4.49'), 0);
  assert.deepEqual(componentsIn('nginx/1.18.0'), [{ component: 'nginx', version: '1.18.0' }]);
  assert.equal(serverAdvisoriesFor([{ component: 'nginx', version: '1.20.0' }]).length, 1);
  assert.equal(serverAdvisoriesFor([{ component: 'nginx', version: '1.20.1' }]).length, 0);
  assert.equal(serverAdvisoriesFor([{ component: 'nginx', version: '0.6.17' }]).length, 0);
});
