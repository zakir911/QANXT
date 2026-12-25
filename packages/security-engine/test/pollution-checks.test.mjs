import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkContentTypeConfusion, checkMethodHandling, checkParameterPollution, withPairs } from '../src/checks-pollution.mjs';

/** Each against a server with the flaw and its corrected twin. */
function serve(handler) {
  return new Promise(resolve => {
    const server = http.createServer(async (req, res) => {
      let body = ''; for await (const c of req) body += c;
      handler(req, res, body);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}
const scannerFor = () => new SecurityScanner({ profile: 'deep', context: { callerMayRunDestructiveScans: true }, scope: {
  enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
  allowActiveTesting: true, allowDestructiveTesting: true, authorizationNote: 'A local server started by this test.' } });
async function withServer(handler, fn) { const lab = await serve(handler); try { return await fn(lab); } finally { lab.server.close(); } }
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const page = (res, status, text) => { res.writeHead(status, { 'content-type': 'text/html' }); res.end(`<p>${text}</p>`); };

/** A search whose validator reads `check` and whose handler shows `use`; `decode` decodes the value once more. */
const search = ({ check = 'first', use = 'first', refuse = v => /[<>'"]/.test(v), decode = false, show = true, refusal = 400 } = {}) => (req, res) => {
  const all = new URL(req.url, 'http://x').searchParams.getAll('q');
  const pick = which => (which === 'first' ? all.slice(0, 1) : which === 'last' ? all.slice(-1) : all);
  if (pick(check).some(refuse)) return page(res, refusal, 'Invalid search');
  let v = pick(use).join(',');
  if (decode) v = decodeURIComponent(v);
  page(res, 200, show ? `Results for ${decode === 'raw' ? v : esc(v)}` : 'Results');
};

test('the address keeps other parameters and carries each copy as given', () => {
  assert.equal(withPairs('http://h', '/s?page=2&q={v}', 'q', ['a', 'b%253C']), 'http://h/s?page=2&q=a&q=b%253C');
  assert.equal(withPairs('http://h', '/s?q=old', 'q', ['x']), 'http://h/s?q=x');
});

test("a validator that reads one copy while the handler shows another is reported, naming which way round leaked", async () => {
  await withServer(search({ check: 'first', use: 'last' }), async ({ base }) => {
    const r = await checkParameterPollution(scannerFor(), { baseUrl: base, path: '/search', parameter: 'q' });
    const f = r.findings.find(x => x.category === 'ParameterPollution');
    assert.match(f.description, /^Sent alone, the value was refused \(400\)\. Sent after an accepted copy, it was accepted \(200\) and appears in the answer/);
    assert.equal(f.cwe, 'CWE-235');
  });
  // Copies joined, as some frameworks hand them over, with the last one validated: the refused value leaks when it comes first.
  await withServer(search({ check: 'last', use: 'all' }), async ({ base }) => {
    const [f] = (await checkParameterPollution(scannerFor(), { baseUrl: base, path: '/search', parameter: 'q' })).findings;
    assert.match(f.description, /Sent before an accepted copy, it was accepted \(200\)/);
  });
});

test('a validator that reads every copy, or reads the copy the handler uses, is not reported', async () => {
  for (const shape of [{ check: 'all', use: 'last' }, { check: 'first', use: 'first' }, { check: 'last', use: 'last' },
    // Accepted beside a good copy, but the good copy is the one used: the refused number never arrives.
    { check: 'first', use: 'first', refuse: v => v.startsWith('-') }]) {
    await withServer(search(shape), async ({ base }) => {
      const r = await checkParameterPollution(scannerFor(), { baseUrl: base, path: '/search', parameter: 'q' });
      assert.deepEqual(r.findings, [], JSON.stringify(shape));
      assert.equal(r.ok, true);
      assert.match(r.detail, /a value refused alone \(400\) was still refused or not used beside an accepted copy/);
    });
  }
});

test('the second and third refused values are tried when the first is accepted', async () => {
  await withServer(search({ check: 'first', use: 'last', refuse: v => v.startsWith('-') }), async ({ base }) => {
    const [f] = (await checkParameterPollution(scannerFor(), { baseUrl: base, path: '/search', parameter: 'q' })).findings;
    assert.equal(f.category, 'ParameterPollution');
  });
  // A refusal may be a 422, as validation frameworks answer.
  await withServer(search({ check: 'first', use: 'last', refuse: v => v.length > 500, refusal: 422 }), async ({ base }) => {
    const [f] = (await checkParameterPollution(scannerFor(), { baseUrl: base, path: '/search', parameter: 'q' })).findings;
    assert.equal(f.category, 'ParameterPollution');
  });
});

test('a value decoded a second time is reported, raw or escaped, and one decoded once is not', async () => {
  await withServer(search({ refuse: () => false, decode: 'raw' }), async ({ base }) => {
    const [f] = (await checkParameterPollution(scannerFor(), { baseUrl: base, path: '/search', parameter: 'q' })).findings;
    assert.equal(f.category, 'DoubleDecoding');
    assert.match(f.description, /<b> unescaped/);
    assert.equal(f.severityFactors.severity, 'Medium');
  });
  await withServer(search({ refuse: () => false, decode: true }), async ({ base }) => {
    const [f] = (await checkParameterPollution(scannerFor(), { baseUrl: base, path: '/search', parameter: 'q' })).findings;
    assert.match(f.description, /&lt;b&gt;, decoded a second time and then escaped/);
    assert.equal(f.severityFactors.severity, 'Low');
  });
  await withServer(search({ refuse: () => false }), async ({ base }) => {
    const r = await checkParameterPollution(scannerFor(), { baseUrl: base, path: '/search', parameter: 'q' });
    assert.deepEqual(r.findings, []);
    assert.equal(r.ok, true);
    assert.match(r.detail, /no value tried was refused when sent alone, so a duplicate had nothing to slip past; the double-encoded marker came back decoded once\./);
  });
});

test('nothing refused and nothing shown, or a plain value refused, is not evaluated', async () => {
  await withServer(search({ refuse: () => false, show: false }), async ({ base }) => {
    const r = await checkParameterPollution(scannerFor(), { baseUrl: base, path: '/search', parameter: 'q' });
    assert.equal(r.inconclusive, true);
    assert.match(r.reason, /^Not evaluated: no value tried was refused.*did not come back/);
  });
  await withServer((req, res) => page(res, 401, 'Sign in'), async ({ base }) => {
    const r = await checkParameterPollution(scannerFor(), { baseUrl: base, path: '/search', parameter: 'q' });
    assert.equal(r.inconclusive, true);
    assert.match(r.reason, /answered 401 to a plain value/);
  });
});

/** A notes endpoint: `strict` refuses anything not labelled JSON; `forms` also parses a form. */
const notes = ({ strict = false, forms = false, ignore = false, refuseAll = false } = {}) => (req, res, body) => {
  const done = (status, text) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ text })); };
  if (refuseAll) return done(401, 'sign in');
  if (ignore) return done(201, 'saved');
  const type = String(req.headers['content-type'] ?? '');
  if (strict && !type.startsWith('application/json')) return done(415, 'JSON only');
  if (type.startsWith('application/x-www-form-urlencoded')) return forms ? done(201, 'saved') : done(400, 'not JSON');
  try { JSON.parse(body); return done(201, 'saved'); } catch { return done(400, 'not JSON'); }
};
const BODY = { title: 'QA NXT note', pinned: false };

test('a JSON endpoint that parses its body whatever the label is reported, with which labels it took', async () => {
  await withServer(notes(), async ({ base }) => {
    const [f] = (await checkContentTypeConfusion(scannerFor(), { baseUrl: base, path: '/api/notes', body: BODY })).findings;
    assert.match(f.description, /it also accepted the same JSON labelled text\/plain \(201\)\. A form on another site/);
    assert.doesNotMatch(f.description, /sent as a form/);
    assert.equal(f.cwe, 'CWE-352');
  });
  await withServer(notes({ forms: true }), async ({ base }) => {
    const [f] = (await checkContentTypeConfusion(scannerFor(), { baseUrl: base, path: '/api/notes', body: BODY })).findings;
    assert.match(f.description, /labelled text\/plain \(201\) and the same fields sent as a form \(201\)/);
  });
});

test('a header-authenticated account lowers it, and a strict endpoint is not reported', async () => {
  await withServer(notes(), async ({ base }) => {
    const bearer = { label: 'api client', headers: { authorization: 'Bearer synthetic' } };
    const cookie = { label: 'customer', cookie: 'sid=1' };
    const [b] = (await checkContentTypeConfusion(scannerFor(), { baseUrl: base, path: '/api/notes', body: BODY, actor: bearer })).findings;
    const [c] = (await checkContentTypeConfusion(scannerFor(), { baseUrl: base, path: '/api/notes', body: BODY, actor: cookie })).findings;
    assert.match(b.description, /a header a form cannot set/);
    assert.match(c.description, /the browser attaches the session cookie/);
    assert.equal(b.severityFactors.severity, 'Low');
    // Scored as the anti-forgery check scores a missing token: the same path.
    assert.equal(c.severityFactors.severity, 'High');
  });
  await withServer(notes({ strict: true }), async ({ base }) => {
    const r = await checkContentTypeConfusion(scannerFor(), { baseUrl: base, path: '/api/notes', body: BODY });
    assert.deepEqual(r.findings, []);
    assert.equal(r.ok, true);
    assert.match(r.detail, /text\/plain answered 415 and a form 415/);
  });
});

test('an endpoint that ignores its body, refuses the JSON, or has no known body is not evaluated', async () => {
  await withServer(notes({ ignore: true }), async ({ base }) => {
    const r = await checkContentTypeConfusion(scannerFor(), { baseUrl: base, path: '/api/notes', body: BODY });
    assert.match(r.reason, /accepted a body that is not JSON \(201\)/);
  });
  await withServer(notes({ refuseAll: true }), async ({ base }) => {
    const r = await checkContentTypeConfusion(scannerFor(), { baseUrl: base, path: '/api/notes', body: BODY });
    assert.match(r.reason, /answered 401 to its own JSON body/);
  });
  await withServer(notes(), async ({ base }) => {
    const r = await checkContentTypeConfusion(scannerFor(), { baseUrl: base, path: '/api/notes' });
    assert.match(r.reason, /^No JSON body is known for this endpoint/);
  });
});

/** TRACE and a method the address does not handle, against servers that echo, ignore the method, and refuse both. */
const methods = ({ echo = false, loose = false, refuseGet = false } = {}) => (req, res) => {
  if (req.method === 'TRACE') {
    if (!echo) { res.writeHead(405); return res.end(); }
    res.writeHead(200, { 'content-type': 'message/http' });
    return res.end(`TRACE ${req.url} HTTP/1.1\r\n${Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}`);
  }
  if (req.method === 'GET' || (loose && req.method === 'SEARCH')) {
    if (refuseGet) { res.writeHead(401); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html' }); return res.end(`<p>page ${req.url}</p>`);
  }
  res.writeHead(405); res.end();
};

test('a server that echoes TRACE, or answers SEARCH like GET, is reported; one that refuses both is not', async () => {
  await withServer(methods({ echo: true }), async ({ base }) => {
    const r = await checkMethodHandling(scannerFor(), { baseUrl: base, paths: ['/', '/api/orders'], actor: { label: 'customer', cookie: 'sid=1' } });
    assert.deepEqual(r.findings.map(f => f.category), ['TraceEnabled']);
    assert.match(r.findings[0].description, /including the marker header sent with it and the session cookie\.$/);
  });
  await withServer(methods({ loose: true }), async ({ base }) => {
    const [f] = (await checkMethodHandling(scannerFor(), { baseUrl: base, paths: ['/', '/api/orders'] })).findings;
    assert.equal(f.category, 'MethodNotChecked');
    assert.match(f.description, /^\/, \/api\/orders answered the method SEARCH, which it does not handle, with 200 and the same body as GET/);
  });
  await withServer(methods(), async ({ base }) => {
    const r = await checkMethodHandling(scannerFor(), { baseUrl: base, paths: ['/', '/api/orders'] });
    assert.deepEqual(r.findings, []);
    assert.equal(r.ok, true);
    assert.equal(r.detail, 'TRACE answered 405 without echoing the request; / answered SEARCH 405; /api/orders answered SEARCH 405.');
  });
});

test('SEARCH answered with a different body is not the method being ignored, and nothing to compare is not a pass', async () => {
  await withServer((req, res) => {
    if (req.method === 'TRACE') { res.writeHead(405); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(req.method === 'GET' ? '<p>page</p>' : '<p>Unsupported request</p>');
  }, async ({ base }) => {
    const r = await checkMethodHandling(scannerFor(), { baseUrl: base, paths: ['/'] });
    assert.deepEqual(r.findings, []);
    assert.match(r.detail, /\/ answered SEARCH 200/);
  });
  // A TRACE answered with an ordinary page echoes nothing.
  await withServer((req, res) => { res.writeHead(req.method === 'SEARCH' ? 405 : 200, { 'content-type': 'text/html' }); res.end('<p>Welcome</p>'); }, async ({ base }) => {
    const r = await checkMethodHandling(scannerFor(), { baseUrl: base, paths: ['/'], actor: { label: 'customer', cookie: 'sid=1' } });
    assert.deepEqual(r.findings, []);
    assert.match(r.detail, /^TRACE answered 200 without echoing the request;/);
  });
  await withServer(methods({ refuseGet: true }), async ({ base }) => {
    const r = await checkMethodHandling(scannerFor(), { baseUrl: base, paths: ['/'] });
    assert.equal(r.inconclusive, true);
    assert.match(r.reason, /no address answered GET with a 2xx/);
  });
});
