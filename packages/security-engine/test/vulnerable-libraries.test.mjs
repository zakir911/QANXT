import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { advisoriesFor, checkVulnerableLibraries, compareVersions, endOfLifeFor, libraryFromAddress, libraryFromBanner } from '../src/checks-passive.mjs';

/** A page loading old libraries, and its twin loading the fixed releases. */
function serve(routes) {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const body = routes[req.url];
      if (body === undefined) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': req.url.endsWith('.js') ? 'application/javascript' : 'text/html' });
      res.end(body);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}
const scanner = () => new SecurityScanner({ profile: 'standard', scope: {
  enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'], authorizationNote: 'A local server started by this test.' } });
async function withPage(routes, fn) { const lab = await serve(routes); try { return await fn(lab); } finally { lab.server.close(); } }

const page = scripts => `<html><body>${scripts.map(s => `<script src="${s}"></script>`).join('')}</body></html>`;

test('a page loading old jQuery from a CDN and an old lodash renamed app.js is reported for both', () => withPage({
  '/': page(['https://cdnjs.cloudflare.com/ajax/libs/jquery/1.12.4/jquery.min.js', '/static/app.js']),
  '/static/app.js': '/**\n * @license\n * Lodash 4.17.11 <https://lodash.com/>\n */\n;(function(){})();'
}, async ({ base }) => {
  const result = await checkVulnerableLibraries(scanner(), `${base}/`);
  const subjects = result.findings.filter(f => f.category === 'VulnerableComponent').map(f => f.subject).sort();
  assert.deepEqual(subjects, ['library:jquery@1.12.4', 'library:lodash@4.17.11']);
  const jq = result.findings.find(f => f.subject.startsWith('library:jquery'));
  assert.match(jq.description, /CVE-2020-11022.*CVE-2019-11358.*CVE-2015-9251/);
  assert.match(jq.remediation, /3\.5\.0/);
  assert.match(jq.description, /was not established/);
  assert.equal(jq.cwe, 'CWE-1395');
}));

test('the twin loading the fixed releases passes, and names what it found', () => withPage({
  '/': page(['https://cdnjs.cloudflare.com/ajax/libs/jquery/3.7.1/jquery.min.js', '/static/app.js']),
  '/static/app.js': '/**\n * @license\n * Lodash 4.17.21 <https://lodash.com/>\n */'
}, async ({ base }) => {
  const result = await checkVulnerableLibraries(scanner(), `${base}/`);
  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
  assert.match(result.detail, /jquery 3\.7\.1, lodash 4\.17\.21 found/);
}));

test('another site\'s script is judged by its address and never fetched', () => withPage({
  '/': page(['http://127.0.0.2:9/lib/bootstrap-3.3.7.min.js'])
}, async ({ base }) => {
  const result = await checkVulnerableLibraries(scanner(), `${base}/`);
  assert.deepEqual(result.findings.map(f => f.subject), ['library:bootstrap@3.3.7', 'unsupported:bootstrap@3.3.7']);
  assert.equal(result.findings[0].exchanges.length, 1, 'only the page was requested');
}));

test('a page whose scripts state no version is clean and says why', () => withPage({
  '/': page(['/static/app.js']), '/static/app.js': 'console.log("hi")'
}, async ({ base }) => {
  const result = await checkVulnerableLibraries(scanner(), `${base}/`);
  assert.equal(result.findings.length, 0);
  assert.match(result.detail, /none states a library version/);
}));

test('a page that does not answer 200 is inconclusive, not clean', () => withPage({}, async ({ base }) => {
  const result = await checkVulnerableLibraries(scanner(), `${base}/`);
  assert.equal(result.inconclusive, true);
}));

test('addresses: CDN paths, npm tags and file names; Angular 2+ is not AngularJS', () => {
  assert.deepEqual(libraryFromAddress('https://cdn.jsdelivr.net/npm/lodash@4.17.11/lodash.min.js'), { library: 'lodash', version: '4.17.11', from: 'address' });
  assert.deepEqual(libraryFromAddress('https://code.jquery.com/jquery-3.4.1.slim.min.js'), { library: 'jquery', version: '3.4.1', from: 'address' });
  assert.equal(libraryFromAddress('https://ajax.googleapis.com/ajax/libs/angularjs/1.5.8/angular.min.js').library, 'angularjs');
  assert.equal(libraryFromAddress('https://cdn.example/npm/angular@12.0.0/x.js'), null);
  assert.equal(libraryFromAddress('https://cdn.example/app.1.2.3.js'), null);
});

test('banners are read from the top of the file only', () => {
  assert.deepEqual(libraryFromBanner('/*! jQuery v1.12.4 | (c) jQuery Foundation */'), { library: 'jquery', version: '1.12.4', from: 'banner' });
  assert.equal(libraryFromBanner(`${' '.repeat(2000)}/*! jQuery v1.12.4 */`), null);
});

test('ranges: from is inclusive, fixed is exclusive, and versions compare numerically', () => {
  assert.ok(compareVersions('3.10.0', '3.5.0') > 0);
  assert.deepEqual(advisoriesFor({ library: 'jquery', version: '3.5.0' }), []);
  assert.deepEqual(advisoriesFor({ library: 'jquery', version: '3.4.1' }).map(a => a.id), ['CVE-2020-11022']);
  assert.deepEqual(advisoriesFor({ library: 'bootstrap', version: '4.3.1' }), []);
  assert.deepEqual(advisoriesFor({ library: 'bootstrap', version: '3.4.0' }).map(a => a.id), ['CVE-2019-8331']);
  assert.deepEqual(advisoriesFor({ library: 'underscore', version: '1.3.1' }), []);
});

test('another site\'s script whose address names no version is left alone, not fetched to read its banner', () => withPage({
  '/': page(['/static/own.js', 'http://localhost:9/vendor.js']), '/static/own.js': 'x()'
}, async ({ base }) => {
  const s = scanner();
  const asked = [];
  const original = s.request.bind(s);
  s.request = req => { asked.push(new URL(req.url).pathname); return original(req); };
  await checkVulnerableLibraries(s, `${base}/`);
  assert.deepEqual(asked, ['/', '/static/own.js']);
}));

test('SEC-085: a release its maintainers stopped supporting is reported, beside or without an advisory', () => withPage({
  '/': page(['https://cdn.example/angular.js/1.8.3/angular.min.js', 'https://cdn.example/jquery-1.12.4.min.js', 'https://cdn.example/bootstrap@4.6.2/dist/js/bootstrap.min.js'])
}, async ({ base }) => {
  const result = await checkVulnerableLibraries(scanner(), `${base}/`);
  const unsupported = result.findings.filter(f => f.category === 'UnsupportedComponent');
  assert.deepEqual(unsupported.map(f => f.subject).sort(), ['unsupported:angularjs@1.8.3', 'unsupported:bootstrap@4.6.2', 'unsupported:jquery@1.12.4']);
  const ng = unsupported.find(f => f.subject.includes('angularjs'));
  assert.equal(ng.cwe, 'CWE-1104');
  assert.match(ng.description, /Support for releases below 2\.0\.0 ended 31 December 2021, as announced by the AngularJS project/);
  // AngularJS 1.8.3 has no open advisory in the table, so it is reported only as unsupported.
  assert.equal(result.findings.filter(f => f.subject === 'library:angularjs@1.8.3').length, 0);
}));

test('SEC-085: supported lines are not reported, and the boundaries are exact', () => withPage({
  '/': page(['https://cdn.example/jquery/3.7.1/jquery.min.js', 'https://cdn.example/bootstrap@5.3.3/dist/js/bootstrap.min.js', 'https://cdn.example/moment.js/2.30.1/moment.min.js'])
}, async ({ base }) => {
  const result = await checkVulnerableLibraries(scanner(), `${base}/`);
  assert.equal(result.findings.length, 0);
  assert.equal(endOfLifeFor({ library: 'jquery', version: '3.0.0' }), null);
  assert.equal(endOfLifeFor({ library: 'jquery', version: '2.2.4' })?.below, '3.0.0');
  assert.equal(endOfLifeFor({ library: 'bootstrap', version: '5.0.0' }), null);
  assert.equal(endOfLifeFor({ library: 'bootstrap', version: '4.99.0' })?.below, '5.0.0');
  assert.equal(endOfLifeFor({ library: 'moment', version: '2.0.0' }), null);
}));
