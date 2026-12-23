import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SecurityScanner } from '../src/engine.mjs';
import { checkTls, judgeCertificate } from '../src/checks-tls.mjs';

let dir; let hasOpenssl = true;
const material = {};
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'qanxt-tls-'));
  // A year, so a certificate that is merely in date is not also one that expires within the month.
  const make = (name, subject, san, days = '365') => {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, `${name}.key`),
      '-out', join(dir, `${name}.crt`), '-days', days, '-subj', subject, '-addext', `subjectAltName=${san}`], { stdio: 'ignore' });
    material[name] = { key: readFileSync(join(dir, `${name}.key`)), cert: readFileSync(join(dir, `${name}.crt`)) };
  };
  try {
    make('local', '/CN=localhost', 'DNS:localhost,IP:127.0.0.1');
    make('other', '/CN=elsewhere.example', 'DNS:elsewhere.example');
    make('expiring', '/CN=localhost', 'DNS:localhost,IP:127.0.0.1', '20');
  } catch { hasOpenssl = false; }
});
after(() => rmSync(dir, { recursive: true, force: true }));

async function run(name, serverOptions = {}, { trust = true, host = '127.0.0.1', allow = true } = {}) {
  const server = https.createServer({ ...material[name], ...serverOptions }, (q, r) => r.end('ok'));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const previous = process.env.NODE_EXTRA_CA_CERTS;
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: allow ? [host] : ['nowhere.example'], allowedApiDomains: [host],
    allowActiveTesting: false, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } });
  try {
    // A self-signed test certificate is trusted by being the one the connection presents, which
    // tls does not do; trust is simulated by clearing the store's verdict when asked to.
    const result = await checkTls(scanner, `https://${host}:${server.address().port}`, trust ? {
      connect: async (o) => {
        const { handshake } = await import('../src/checks-tls.mjs');
        const r = await handshake(o);
        return r.ok && /SELF_SIGNED/.test(r.authorizationError ?? '') ? { ...r, authorizationError: null, authorized: true } : r;
      }
    } : {});
    return { result, scanner };
  } finally { server.close(); if (previous === undefined) delete process.env.NODE_EXTRA_CA_CERTS; }
}

test('a modern server with a good certificate is a pass', async t => {
  if (!hasOpenssl) return t.skip('openssl is not installed');
  const { result } = await run('local');
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true, result.reason);
  assert.match(result.detail, /TLS 1.0 and 1.1 are refused/);
});

test('a server that still agrees to TLS 1.0 and 1.1 is reported once for each', async t => {
  if (!hasOpenssl) return t.skip('openssl is not installed');
  const { result } = await run('local', { minVersion: 'TLSv1', ciphers: 'DEFAULT:@SECLEVEL=0' });
  assert.deepEqual(result.findings.map(f => [f.parameter, f.cwe]), [['TLSv1', 'CWE-327'], ['TLSv1.1', 'CWE-327']]);
});

test('a real certificate with twenty days left is reported as expiring, at Low', async t => {
  if (!hasOpenssl) return t.skip('openssl is not installed');
  const { result } = await run('expiring');
  assert.deepEqual(result.findings.map(f => f.subject.split(':')[1]), ['expires-soon']);
  assert.match(result.findings[0].title, /expires in 19|expires in 20/);
});

test('a certificate naming another host is reported', async t => {
  if (!hasOpenssl) return t.skip('openssl is not installed');
  const { result } = await run('other');
  assert.deepEqual(result.findings.map(f => f.cwe), ['CWE-297']);
});

test('a self-signed certificate is reported as untrusted, with how to clear it for an internal authority', async t => {
  if (!hasOpenssl) return t.skip('openssl is not installed');
  const { result } = await run('local', {}, { trust: false });
  assert.deepEqual(result.findings.map(f => f.cwe), ['CWE-295']);
  assert.match(result.findings[0].description, /NODE_EXTRA_CA_CERTS/);
  assert.equal(result.findings[0].confidence, 'Low');
});

test('every handshake is authorised by the scope and counted', async t => {
  if (!hasOpenssl) return t.skip('openssl is not installed');
  const refused = await run('local', {}, { allow: false });
  assert.equal(refused.result.skipped, true);
  const { scanner } = await run('local');
  assert.equal(scanner.requestsIssued, 3);
});

test('plain HTTP and a dead port are not testable, never clean', async () => {
  const scanner = new SecurityScanner({ profile: 'standard', scope: { enabled: true, allowedDomains: ['127.0.0.1'],
    allowedApiDomains: ['127.0.0.1'], allowActiveTesting: false, allowDestructiveTesting: false, authorizationNote: 'test' } });
  const http = await checkTls(scanner, 'http://127.0.0.1:4900');
  assert.equal(http.inconclusive, true);
  assert.match(http.reason, /plain HTTP/);
  const dead = await checkTls(scanner, 'https://127.0.0.1:1');
  assert.equal(dead.inconclusive, true);
  assert.match(dead.reason, /No TLS handshake/);
});

test('a machine that cannot offer an old protocol says so rather than calling the server clean', async () => {
  const scanner = new SecurityScanner({ profile: 'standard', scope: { enabled: true, allowedDomains: ['app.example'],
    allowedApiDomains: ['app.example'], allowActiveTesting: false, allowDestructiveTesting: false, authorizationNote: 'test' } });
  const good = { subject: { CN: 'app.example' }, subjectaltname: 'DNS:app.example',
    valid_from: 'Jan 1 00:00:00 2020 GMT', valid_to: 'Jan 1 00:00:00 2099 GMT' };
  const result = await checkTls(scanner, 'https://app.example', { connect: async o => (o.minVersion
    ? { ok: false, code: 'ERR_SSL_NO_PROTOCOLS_AVAILABLE', message: 'no protocols available', local: true }
    : { ok: true, protocol: 'TLSv1.3', authorized: true, authorizationError: null, certificate: good }) });
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /cannot offer TLSv1 or TLSv1.1/);
});

test('the certificate judgement', () => {
  const now = Date.parse('2026-12-21T00:00:00Z');
  const cert = (from, to, san = 'DNS:app.example') => ({ subject: { CN: 'app.example' }, subjectaltname: san, valid_from: from, valid_to: to });
  assert.deepEqual(judgeCertificate(cert('Jan 1 00:00:00 2026 GMT', 'Jun 1 00:00:00 2027 GMT'), 'app.example', now, null), []);
  assert.deepEqual(judgeCertificate(cert('Jan 1 00:00:00 2025 GMT', 'Dec 1 00:00:00 2026 GMT'), 'app.example', now, 'CERT_HAS_EXPIRED')
    .map(p => p.kind), ['expired'], 'an expired certificate is one finding, not two');
  assert.deepEqual(judgeCertificate(cert('Jan 1 00:00:00 2027 GMT', 'Jan 1 00:00:00 2028 GMT'), 'app.example', now, null)
    .map(p => p.kind), ['not-yet-valid']);
  assert.deepEqual(judgeCertificate(cert('Jan 1 00:00:00 2026 GMT', 'Jun 1 00:00:00 2027 GMT', 'DNS:*.corp.example'), 'app.corp.example', now, null), [],
    'a wildcard covers the host');
  assert.deepEqual(judgeCertificate(cert('Jan 1 00:00:00 2026 GMT', 'Jun 1 00:00:00 2027 GMT', 'DNS:other.example'), 'app.example', now,
    'ERR_TLS_CERT_ALTNAME_INVALID').map(p => p.kind), ['name-mismatch']);
});

test('a certificate expiring within a month, and one with a short key, are each reported; their twins are not', () => {
  const now = Date.parse('2026-12-21T00:00:00Z');
  const cert = (to, extra = {}) => ({ subject: { CN: 'app.example' }, subjectaltname: 'DNS:app.example',
    valid_from: 'Jan 1 00:00:00 2026 GMT', valid_to: to, ...extra });
  const soon = judgeCertificate(cert('Jan 10 00:00:00 2027 GMT'), 'app.example', now, null);
  assert.deepEqual(soon.map(p => p.kind), ['expires-soon']);
  assert.equal(soon[0].days, 20);
  assert.deepEqual(judgeCertificate(cert('Mar 1 00:00:00 2027 GMT'), 'app.example', now, null), [], 'seventy days left is not soon');
  assert.deepEqual(judgeCertificate(cert('Dec 1 00:00:00 2026 GMT'), 'app.example', now, null).map(p => p.kind), ['expired'],
    'an expired certificate is not also expiring soon');
  assert.deepEqual(judgeCertificate(cert('Mar 1 00:00:00 2027 GMT', { bits: 1024 }), 'app.example', now, null).map(p => `${p.kind}:${p.algorithm}:${p.bits}`),
    ['weak-key:RSA:1024']);
  assert.deepEqual(judgeCertificate(cert('Mar 1 00:00:00 2027 GMT', { bits: 2048 }), 'app.example', now, null), []);
  assert.deepEqual(judgeCertificate(cert('Mar 1 00:00:00 2027 GMT', { bits: 256, asn1Curve: 'prime256v1', nistCurve: 'P-256' }), 'app.example', now, null), [],
    'a 256-bit curve is not short, though 256 RSA bits would be');
  assert.deepEqual(judgeCertificate(cert('Mar 1 00:00:00 2027 GMT', { bits: 192, asn1Curve: 'prime192v1', nistCurve: 'P-192' }), 'app.example', now, null)
    .map(p => p.kind), ['weak-key']);
});

test('a handshake that settles on another protocol than the one offered is not counted as the old one', async () => {
  const scanner = new SecurityScanner({ profile: 'standard', scope: { enabled: true, allowedDomains: ['app.example'],
    allowedApiDomains: ['app.example'], allowActiveTesting: false, allowDestructiveTesting: false, authorizationNote: 'test' } });
  const good = { subject: { CN: 'app.example' }, subjectaltname: 'DNS:app.example',
    valid_from: 'Jan 1 00:00:00 2020 GMT', valid_to: 'Jan 1 00:00:00 2099 GMT' };
  // Something in the path that answers every offer with TLS 1.2 regardless.
  const result = await checkTls(scanner, 'https://app.example', { connect: async () =>
    ({ ok: true, protocol: 'TLSv1.2', authorized: true, authorizationError: null, certificate: good }) });
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
});
