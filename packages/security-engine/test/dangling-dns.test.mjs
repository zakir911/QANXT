import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SecurityScanner } from '../src/engine.mjs';
import { checkDanglingDns, registrableDomain, relatedHosts } from '../src/checks-dns.mjs';

const START = `<html><script src="https://cdn.shop.example.com/app.js"></script><a href="//docs.shop.example.com/help">Help</a>
<a href="https://other.example.org/">elsewhere</a><img src="https://static.shop.example.com/logo.png"></html>`;

/** A DNS of its own: which names are CNAMEs, and which names exist. */
function fakeDns({ cnames = {}, exists = [], failing = [], down = false } = {}) {
  return {
    resolveCname: async (n) => down ? { ok: false, code: 'ECONNREFUSED' } : cnames[n] ? { ok: true, value: [cnames[n]] } : { ok: false, code: 'ENODATA' },
    resolveAddress: async (n) => exists.includes(n) ? { ok: true, value: '203.0.113.9' } : failing.includes(n) ? { ok: false, code: 'ESERVFAIL' } : { ok: false, code: 'ENOTFOUND' }
  };
}

async function run({ pages = {}, dns, allowed = ['shop.example.com', 'cdn.shop.example.com', 'docs.shop.example.com', 'static.shop.example.com'] }) {
  const scanner = new SecurityScanner({ profile: 'standard', scope: { enabled: true, allowedDomains: allowed, allowedApiDomains: [],
    allowActiveTesting: false, allowDestructiveTesting: false, authorizationNote: 'Fixtures only; no request leaves this test.' } });
  const seen = [];
  const request = async ({ url, testId }) => {
    const verdict = await scanner.authorize({ url, method: 'GET', testId });
    if (!verdict.allowed) return { allowed: false, decision: verdict.decision };
    seen.push(url);
    const page = pages[url];
    return { allowed: true, status: 200, responseText: Array.isArray(page) ? page.shift() ?? '' : page ?? '' };
  };
  const result = await checkDanglingDns(scanner, 'https://shop.example.com/account', { ...dns, request });
  return { result, seen };
}

test('the registrable domain is found without a suffix list, and only its hosts are taken from the page', () => {
  assert.equal(registrableDomain('a.b.shop.example.com'), 'example.com');
  assert.equal(registrableDomain('www.shop.co.uk'), 'shop.co.uk');
  assert.deepEqual(relatedHosts(START, 'shop.example.com'),
    ['shop.example.com', 'cdn.shop.example.com', 'docs.shop.example.com', 'static.shop.example.com']);
});

test('a CNAME to a GitHub Pages name that no longer exists is reported, naming both names', async () => {
  const { result } = await run({ pages: { 'https://shop.example.com/': START },
    dns: fakeDns({ cnames: { 'docs.shop.example.com': 'shop-docs.github.io' } }) });
  assert.equal(result.findings.length, 1);
  const f = result.findings[0];
  assert.equal(f.category, 'SubdomainTakeover');
  assert.equal(f.title, 'docs.shop.example.com points at an unclaimed GitHub Pages name');
  assert.match(f.description, /^docs\.shop\.example\.com is a CNAME for shop-docs\.github\.io, and shop-docs\.github\.io no longer exists \(ENOTFOUND\)/);
});

test('a CNAME to a live name whose service says nothing is published there, twice, is reported', async () => {
  const { result, seen } = await run({
    pages: { 'https://shop.example.com/': START, 'https://cdn.shop.example.com/': '<h1>NoSuchBucket</h1><p>The specified bucket does not exist</p>' },
    dns: fakeDns({ cnames: { 'cdn.shop.example.com': 'shop-assets.s3.amazonaws.com' }, exists: ['shop-assets.s3.amazonaws.com'] }) });
  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].description, /Amazon S3 answers there, twice, that nothing is published under that name/);
  assert.equal(seen.filter(u => u === 'https://cdn.shop.example.com/').length, 2);
});

test('a CNAME to a service that serves a live site, or to an unlisted service, is the ordinary case', async () => {
  const { result, seen } = await run({
    pages: { 'https://shop.example.com/': START, 'https://cdn.shop.example.com/': '<h1>Shop assets</h1>' },
    dns: fakeDns({ cnames: { 'cdn.shop.example.com': 'shop-assets.s3.amazonaws.com', 'static.shop.example.com': 'edge.example-cdn.net' },
      exists: ['shop-assets.s3.amazonaws.com'] }) });
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
  assert.equal(seen.filter(u => u === 'https://cdn.shop.example.com/').length, 1, 'a live page is read once; only an unclaimed answer is read again');
  assert.match(result.detail, /^4 host\(s\) checked \(shop\.example\.com, cdn\.shop\.example\.com, docs\.shop\.example\.com, static\.shop\.example\.com\): none points through DNS to an unclaimed hosting name$/);
});

test('an unclaimed answer that does not repeat, and a lookup that failed for another reason, are not findings', async () => {
  const { result } = await run({
    pages: { 'https://shop.example.com/': START, 'https://cdn.shop.example.com/': ['NoSuchBucket', '<h1>Shop assets</h1>'],
      'https://docs.shop.example.com/': '<h1>Docs</h1>' },
    dns: fakeDns({ cnames: { 'cdn.shop.example.com': 'shop-assets.s3.amazonaws.com', 'docs.shop.example.com': 'shop-docs.github.io' },
      exists: ['shop-assets.s3.amazonaws.com'], failing: ['shop-docs.github.io'] }) });
  assert.deepEqual(result.findings, []);
});

test('a host outside the scan scope is not fetched and the result says so', async () => {
  const { result, seen } = await run({ allowed: ['shop.example.com'],
    pages: { 'https://shop.example.com/': START },
    dns: fakeDns({ cnames: { 'cdn.shop.example.com': 'shop-assets.s3.amazonaws.com' }, exists: ['shop-assets.s3.amazonaws.com'] }) });
  assert.deepEqual(result.findings, []);
  assert.match(result.detail, /cdn\.shop\.example\.com not fetched, being outside the scan's scope$/);
  assert.ok(!seen.includes('https://cdn.shop.example.com/'));
});

test('DNS that cannot be asked, and a loopback application, give no verdict', async () => {
  const { result } = await run({ pages: { 'https://shop.example.com/': START }, dns: fakeDns({ down: true }) });
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /^DNS could not be asked about shop\.example\.com, cdn\.shop\.example\.com/);
  const scanner = new SecurityScanner({ profile: 'standard', scope: { enabled: true, allowedDomains: ['localhost'], allowedApiDomains: [], allowActiveTesting: false, allowDestructiveTesting: false, authorizationNote: 'x' } });
  const local = await checkDanglingDns(scanner, 'http://localhost:4300/');
  assert.equal(local.inconclusive, true);
  assert.match(local.reason, /loopback address/);
});

test('a page with no other host on the domain says that only the application itself was checked', async () => {
  const { result } = await run({ pages: { 'https://shop.example.com/': '<p>plain</p>' }, dns: fakeDns() });
  assert.match(result.detail, /The start page uses no other host on example\.com; the organisation's other DNS records are not visible from here/);
});
