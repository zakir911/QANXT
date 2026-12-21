import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkLdapXpathInjection } from '../src/checks-injection.mjs';

/** A directory search that builds its filter from `q`, flawed or escaped. */
function server(handler) {
  const s = http.createServer((req, res) => {
    const q = new URL(req.url, 'http://x').searchParams.get('q') ?? '';
    const [status, body] = handler(q);
    res.writeHead(status, { 'content-type': 'text/html' }); res.end(body);
  });
  return new Promise(r => s.listen(0, '127.0.0.1', () => r(s)));
}
const balanced = f => [...f].reduce((d, c) => (d < 0 ? d : d + (c === '(' ? 1 : c === ')' ? -1 : 0)), 0) === 0;
const ldapFlawed = q => {
  const filter = `(&(objectClass=person)(cn=${q}))`;
  return balanced(filter) ? [200, '<ul><li>No people</li></ul>']
    : [500, `javax.naming.directory.InvalidSearchFilterException: Unbalanced parenthesis; remaining name 'ou=people'`];
};
const ldapEscaped = q => [200, `<ul><li>No people matching ${q.replace(/[()*\\]/g, c => `\\${c.charCodeAt(0).toString(16)}`)}</li></ul>`];
const xpathFlawed = q => ((q.split("'").length - 1) % 2
  ? [500, `<pre>Warning: SimpleXMLElement::xpath(): Invalid predicate in /srv/find.php</pre>`]
  : [200, '<p>0 results</p>']);
const xpathEscaped = q => [200, `<p>0 results for ${q.replace(/'/g, '&#39;')}</p>`];

async function run(handler, path = '/people') {
  const s = await server(handler);
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
    allowActiveTesting: true, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } });
  try { return await checkLdapXpathInjection(scanner, { baseUrl: `http://127.0.0.1:${s.address().port}`, path, parameter: 'q' }); }
  finally { s.close(); }
}

test('a directory search building its filter from input is reported as LDAP injection', async () => {
  const result = await run(ldapFlawed);
  assert.deepEqual(result.findings.map(f => [f.category, f.cwe]), [['LdapInjection', 'CWE-90']]);
});

test('the same search escaping its filter is clean', async () => {
  const result = await run(ldapEscaped);
  assert.equal(result.ok, true);
});

test('an XML lookup concatenating a quote is reported as XPath injection, and its escaped twin is not', async () => {
  const flawed = await run(xpathFlawed);
  assert.deepEqual(flawed.findings.map(f => [f.category, f.cwe]), [['XpathInjection', 'CWE-643']]);
  const escaped = await run(xpathEscaped);
  assert.equal(escaped.ok, true);
});

test('a page documenting LDAP errors for every value reaches no verdict', async () => {
  const result = await run(() => [200, '<h1>Troubleshooting</h1><p>If you see Bad search filter, contact IT.</p>']);
  assert.equal(result.inconclusive, true);
  assert.deepEqual(result.findings, []);
});

test('an SQL error is not an LDAP or XPath finding', async () => {
  const result = await run(q => (q.includes("'") ? [500, 'You have an error in your SQL syntax near \'\'\''] : [200, 'ok']));
  assert.deepEqual(result.findings, []);
});

test('a query-carrying address is extended rather than broken', async () => {
  const seen = [];
  const s = await server(q => { seen.push(q); return [200, 'ok']; });
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
    allowActiveTesting: true, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } });
  try { await checkLdapXpathInjection(scanner, { baseUrl: `http://127.0.0.1:${s.address().port}`, path: '/people?page=1', parameter: 'q' }); }
  finally { s.close(); }
  // The fourth request is defect 229's control, an address that cannot exist and carries no q:
  // this server answers every address alike, so the clean answer is withheld.
  assert.deepEqual(seen, ['qanxt', 'qanxt)', "qanxt'", '']);
});

test('an XPath error to the parenthesis is still XPath, not LDAP', async () => {
  // An expression built unquoted, `//user[id=${q}]`, fails on a stray ')' as well as on a quote.
  const result = await run(q => (/[)']/.test(q)
    ? [500, 'javax.xml.xpath.XPathExpressionException: Expected ]'] : [200, 'ok']));
  assert.deepEqual(result.findings.map(f => f.category), ['XpathInjection']);
});
