import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { deflateRawSync } from 'node:zlib';
import { SecurityScanner } from '../src/engine.mjs';
import { checkDocumentMetadata, checkScriptReview, debugLeftovers, exifMetadata, messageListenersWithoutOrigin, minificationOf, officeMetadata, ownObfuscation, pdfMetadata, privilegedRoutes, stringsIn, takenOver } from '../src/checks-review.mjs';

/** Each part of the script review and the metadata check against a page that has it and one that does not. */
function serve(handler) {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => handler(req, res));
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}
// localhost is in scope too, so a second host the guard allows tests the checks' own same-site rule.
const scannerFor = () => new SecurityScanner({ profile: 'deep', context: { callerMayRunDestructiveScans: true }, scope: {
  enabled: true, allowedDomains: ['127.0.0.1', 'localhost'], allowedApiDomains: ['127.0.0.1', 'localhost'],
  allowActiveTesting: true, allowDestructiveTesting: true, authorizationNote: 'A local server started by this test.' } });
async function withSite(files, fn) {
  const lab = await serve((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    const f = files[path] ?? files['*'];
    if (!f) { res.writeHead(404); return res.end(); }
    const answer = typeof f.body === 'function' ? f.body(req) : f.body;
    // A body function may answer with its own status.
    const { status = f.status ?? 200, body } = answer && typeof answer === 'object' && !Buffer.isBuffer(answer) ? answer : { body: answer };
    res.writeHead(status, { 'content-type': f.type ?? 'text/html' }); res.end(body);
  });
  try { return await fn(lab); } finally { lab.server.close(); }
}
const page = (scripts) => `<!doctype html><html><body><h1>Shop</h1>${scripts}</body></html>`;
const html = (scripts) => ({ body: typeof scripts === 'function' ? req => page(scripts(`http://${req.headers.host.replace('127.0.0.1', 'localhost')}`)) : page(scripts) });
const js = body => ({ body, type: 'application/javascript' });
const byCategory = r => Object.fromEntries(r.findings.map(f => [f.category, f]));

const READABLE = Array.from({ length: 60 }, (_, i) => `function step${i}(order) {\n  // Work out step ${i} of the order\n  return order.total + ${i};\n}`).join('\n');
const MINIFIED = `!function(){${Array.from({ length: 300 }, (_, i) => `var a${i}=${i};`).join('')}}();`;
const OBFUSCATED = `var ${Array.from({ length: 25 }, (_, i) => `_0x${(0x1a2b + i).toString(16)}=${i}`).join(',')};`;

test('the pieces each recognise what they are for and nothing else', () => {
  assert.match(minificationOf(READABLE), /^\d+ lines averaging \d+ characters, \d+% of them indented$/);
  assert.equal(minificationOf(MINIFIED), null);
  assert.equal(minificationOf('short\n'.repeat(10)), null);
  // Long lines, however indented, are not hand-written source; nor are short lines that are never indented.
  assert.equal(minificationOf(Array.from({ length: 60 }, () => `  ${'x'.repeat(200)}`).join('\n')), null);
  assert.equal(minificationOf(Array.from({ length: 60 }, (_, i) => (i % 10 === 0 ? '  ' : '') + 'y'.repeat(70)).join('\n')), null);
  assert.deepEqual(debugLeftovers('debugger;\n' + 'console.log(1);'.repeat(5) + ' lorem ipsum'), ['a debugger statement', '5 console.log calls', 'placeholder text (lorem ipsum)']);
  assert.deepEqual(debugLeftovers('console.log(1);console.log(2); var debuggerEnabled = false;'), []);
  assert.deepEqual(privilegedRoutes('fetch("/admin/users"); go(\'/internal/\'); link(`/administrator`); x="/staff"'), ['/admin/users', '/internal', '/staff']);
  assert.equal(messageListenersWithoutOrigin('window.addEventListener("message", e => { if (e.origin !== "https://pay.test") return; run(e.data); });').length, 0);
  assert.equal(messageListenersWithoutOrigin('window.addEventListener("message", e => { document.body.innerHTML = e.data; });').length, 1);
  // A worker's or a socket's messages have no origin to check.
  assert.equal(messageListenersWithoutOrigin('worker.onmessage = e => draw(e.data); socket.addEventListener("message", e => draw(e.data));').length, 0);
  assert.match(ownObfuscation(OBFUSCATED), /^25 distinct _0x… identifiers$/);
  assert.equal(ownObfuscation(MINIFIED), null);
  assert.equal(ownObfuscation('var _0x1a2b=1,_0x1a2c=2,_0x1a2d=3,_0x1a2e=4,_0x1a2f=5;'), null);
  // A skimmer's signature is reported by the inventory as suspicious code, not here as advice.
  assert.equal(ownObfuscation(`eval(atob("x"));${OBFUSCATED}`), null);
  assert.equal(takenOver('cdn.polyfill.io'), 'polyfill.io');
  assert.equal(takenOver('polyfill-fastly.io'), null);
  assert.deepEqual(stringsIn(Buffer.from([0, 1, ...Buffer.from('AKIAQ7XGHJ2KLMNP4R5T'), 0, 65, 66])), ['AKIAQ7XGHJ2KLMNP4R5T']);
});

test("a page's own scripts: unminified, debug code, a listener with no origin check, obfuscation and WebAuthn are each reported, at their own weight", () => withSite({
  '/': html('<script src="/app.js"></script><script src="/vendor.min.js"></script><script>window.addEventListener("message", e => { document.body.innerHTML = e.data; });</script>'),
  '/app.js': js(`${READABLE}\ndebugger;\n${'console.log("state");\n'.repeat(5)}navigator.credentials.get({ publicKey: {} });\n${OBFUSCATED}`),
  '/vendor.min.js': js(MINIFIED)
}, async ({ base }) => {
  const r = await checkScriptReview(scannerFor(), `${base}/`);
  const f = byCategory(r);
  assert.deepEqual(Object.keys(f).sort(), ['DebugCodeShipped', 'ManualCheckNeeded', 'MessageListenerWithoutOriginCheck', 'ObfuscatedOwnCode', 'UnminifiedScript']);
  assert.match(f.UnminifiedScript.description, /^\/app\.js \(\d+ lines/);
  assert.doesNotMatch(f.UnminifiedScript.description, /vendor/);
  assert.match(f.DebugCodeShipped.description, /\/app\.js: a debugger statement, 5 console\.log calls/);
  assert.match(f.MessageListenerWithoutOriginCheck.description, /^an inline script: "addEventListener\("message"/);
  for (const advice of ['UnminifiedScript', 'ObfuscatedOwnCode', 'ManualCheckNeeded']) assert.equal(f[advice].severityFactors.severity, 'Informational', advice);
  assert.equal(f.DebugCodeShipped.severityFactors.severity, 'Low');
  assert.equal(f.MessageListenerWithoutOriginCheck.severityFactors.severity, 'Low');
}));

test('a clean page reports nothing, and lists its third-party hosts', () => withSite({
  '/': html(other => '<script src="/vendor.min.js"></script><script src="https://cdn.jsdelivr.net/npm/x.js"></script><script>window.addEventListener("message", e => { if (e.origin !== location.origin) return; go(e.data); });</script>'
    // Readable inline code is how inline scripts are written; only shipped files are asked about minification.
    + `<script>${READABLE}</script>`
    // Another site's script, even one this scan may fetch, is not the application's own code.
    + `<script src="${other}/other.js"></script>`),
  '/vendor.min.js': js(MINIFIED), '/other.js': js(`debugger;\n${READABLE}`)
}, async ({ base }) => {
  const r = await checkScriptReview(scannerFor(), `${base}/`);
  assert.deepEqual(r.findings, []);
  assert.equal(r.ok, true);
  assert.match(r.detail, /Third-party script hosts: cdn\.jsdelivr\.net, localhost:\d+\./);
}));

test('a script from a domain that was taken over is reported as such', () => withSite({
  '/': html('<script src="https://cdn.polyfill.io/v3/polyfill.min.js"></script>')
}, async ({ base }) => {
  const f = byCategory(await checkScriptReview(scannerFor(), `${base}/`));
  assert.match(f.CompromisedScriptSource.description, /polyfill\.io changed hands/);
  assert.equal(f.CompromisedScriptSource.severityFactors.severity, 'Critical');
}));

test('privileged routes named in the code are asked once each, beside an address that cannot exist', async () => {
  const shell = '<!doctype html><div id=app></div>';
  // An application that answers its own admin page, refuses an internal one.
  await withSite({
    '/': html('<script src="/app.min.js"></script>'), '/app.min.js': js('route("/admin/users");route("/internal/metrics");'),
    '/admin/users': { body: '<h1>All users</h1>' }, '/internal/metrics': { status: 403, body: 'no' }
  }, async ({ base }) => {
    const f = byCategory(await checkScriptReview(scannerFor(), `${base}/`));
    assert.match(f.PrivilegedRouteInBundle.description, /\/admin\/users \(200, with its own content\), \/internal\/metrics \(403\)/);
    assert.equal(f.PrivilegedRouteInBundle.severityFactors.severity, 'Low');
  });
  // A single-page application answers every address with its shell: disclosed, not reachable.
  await withSite({ '/': html('<script src="/app.min.js"></script>'), '/app.min.js': js('route("/admin/users");'), '*': { body: shell } }, async ({ base }) => {
    const f = byCategory(await checkScriptReview(scannerFor(), `${base}/`));
    assert.match(f.PrivilegedRouteInBundle.description, /\/admin\/users \(200\)\./);
    assert.equal(f.PrivilegedRouteInBundle.severityFactors.severity, 'Informational');
  });
});

test('a WebAssembly module holding a key is reported, and one without is not', async () => {
  const wasm = (inside) => ({ body: Buffer.concat([Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]), Buffer.from(inside), Buffer.from([0, 0, 1])]), type: 'application/wasm' });
  await withSite({ '/': html('<script>WebAssembly.instantiateStreaming(fetch("/core.wasm"))</script>'), '/core.wasm': wasm('key=AKIAQ7XGHJ2KLMNP4R5T;') }, async ({ base }) => {
    const f = byCategory(await checkScriptReview(scannerFor(), `${base}/`));
    assert.match(f.SecretInWebAssembly.description, /^\/core\.wasm, loaded by \/, contains a string in the format of a AWS access key/);
    assert.doesNotMatch(JSON.stringify(f.SecretInWebAssembly.description), /AKIAQ7XGHJ2KLMNP4R5T/);
  });
  await withSite({ '/': html('<script>WebAssembly.instantiateStreaming(fetch("/core.wasm"))</script>'), '/core.wasm': wasm('nothing secret in here at all') }, async ({ base }) => {
    assert.deepEqual((await checkScriptReview(scannerFor(), `${base}/`)).findings, []);
  });
  // A module that is not served is not read, whatever the error page says.
  await withSite({ '/': html('<script>WebAssembly.instantiateStreaming(fetch("/core.wasm"))</script>'), '/core.wasm': { status: 404, body: 'missing AKIAQ7XGHJ2KLMNP4R5T' } }, async ({ base }) => {
    assert.deepEqual((await checkScriptReview(scannerFor(), `${base}/`)).findings, []);
  });
});

/** A zip holding the given files, deflated: the shape of an Office document. */
function zip(files) {
  return Buffer.concat(Object.entries(files).map(([name, text]) => {
    const data = deflateRawSync(Buffer.from(text)); const n = Buffer.from(name);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(data.length, 18); h.writeUInt32LE(text.length, 22); h.writeUInt16LE(n.length, 26);
    return Buffer.concat([h, n, data]);
  }));
}
/** A JPEG whose EXIF names the camera and records a GPS position. */
function jpeg(withExif) {
  if (!withExif) return Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const tiff = Buffer.alloc(8 + 2 + 24 + 4 + 8);
  tiff.write('MM', 0, 'latin1'); tiff.writeUInt16BE(42, 2); tiff.writeUInt32BE(8, 4); tiff.writeUInt16BE(2, 8);
  tiff.writeUInt16BE(0x010f, 10); tiff.writeUInt16BE(2, 12); tiff.writeUInt32BE(6, 14); tiff.writeUInt32BE(38, 18);
  tiff.writeUInt16BE(0x8825, 22); tiff.writeUInt16BE(4, 24); tiff.writeUInt32BE(1, 26); tiff.writeUInt32BE(0, 30);
  tiff.write('Canon\0', 38, 'latin1');
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const len = Buffer.alloc(2); len.writeUInt16BE(payload.length + 2);
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), len, payload, Buffer.from([0xff, 0xd9])]);
}

test('metadata is read from a PDF, an Office document and a photo', () => {
  assert.deepEqual(pdfMetadata(Buffer.from('%PDF-1.4\n1 0 obj << /Author (Dana Ruiz) /Producer (Microsoft Word 2016) >>')), { author: 'Dana Ruiz', producer: 'Microsoft Word 2016' });
  assert.deepEqual(pdfMetadata(Buffer.from('%PDF-1.4\n1 0 obj << /Title (Price list) >>')), {});
  assert.deepEqual(pdfMetadata(Buffer.from('%PDF-1.7 <x:xmpmeta><dc:creator><rdf:Seq><rdf:li>Dana Ruiz</rdf:li></rdf:Seq></dc:creator></x:xmpmeta>')), { author: 'Dana Ruiz' });
  assert.deepEqual(officeMetadata(zip({ 'docProps/core.xml': '<cp:coreProperties><dc:creator>Dana Ruiz</dc:creator><cp:lastModifiedBy>Ben Ode</cp:lastModifiedBy></cp:coreProperties>', 'docProps/app.xml': '<Properties><Company>Acme Ltd</Company></Properties>' })),
    { author: 'Dana Ruiz', 'last modified by': 'Ben Ode', company: 'Acme Ltd' });
  assert.deepEqual(exifMetadata(jpeg(true)), { 'camera make': 'Canon', location: 'a GPS position is recorded' });
  assert.deepEqual(exifMetadata(jpeg(false)), {});
});

test('documents and photos a page links to are reported for what their metadata says', async () => {
  await withSite({
    '/': html('<a href="/files/prices.pdf">Prices</a><img src="/img/site.jpg"><a href="/files/plan.docx">Plan</a><a href="https://other.test/x.pdf">x</a>'),
    '/files/prices.pdf': { body: Buffer.from('%PDF-1.4 << /Author (Dana Ruiz) >>'), type: 'application/pdf' },
    '/img/site.jpg': { body: jpeg(true), type: 'image/jpeg' },
    '/files/plan.docx': { body: zip({ 'docProps/core.xml': '<dc:creator>Ben Ode</dc:creator>' }), type: 'application/octet-stream' }
  }, async ({ base }) => {
    const [f] = (await checkDocumentMetadata(scannerFor(), `${base}/`)).findings;
    assert.equal(f.title, 'A photo the site publishes records where it was taken');
    assert.match(f.description, /\/files\/prices\.pdf: author "Dana Ruiz"; \/img\/site\.jpg: camera make "Canon", location "a GPS position is recorded"; \/files\/plan\.docx: author "Ben Ode"\./);
    assert.equal(f.severityFactors.severity, 'Medium');
  });
  await withSite({ '/': html('<a href="/files/prices.pdf">Prices</a>'), '/files/prices.pdf': { body: Buffer.from('%PDF-1.4 << /Author (Dana Ruiz) >>'), type: 'application/pdf' } }, async ({ base }) => {
    const [f] = (await checkDocumentMetadata(scannerFor(), `${base}/`)).findings;
    assert.equal(f.severityFactors.severity, 'Low');
  });
  await withSite({ '/': html(other => `<a href="/files/prices.pdf">Prices</a><img src="/img/site.jpg"><a href="${other}/elsewhere.pdf">x</a>`), '/files/prices.pdf': { body: Buffer.from('%PDF-1.4 << /Title (Prices) >>') }, '/img/site.jpg': { body: jpeg(false) },
    // The same server under another name is another site, and its documents are not this one's.
    '/elsewhere.pdf': { body: Buffer.from('%PDF-1.4 << /Author (Dana Ruiz) >>') } }, async ({ base }) => {
    const r = await checkDocumentMetadata(scannerFor(), `${base}/`);
    assert.deepEqual(r.findings, []);
    assert.match(r.detail, /2 documents or photos read; none carries metadata worth reporting/);
  });
});

test('a page behind a sign-in is read as the account the scan holds, and its routes asked as it', () => withSite({
  '*': { body: req => (req.headers.cookie === 'sid=owner'
    ? (req.url === '/admin/users' ? '<h1>All users</h1>' : req.url === '/files/a.pdf' ? '%PDF-1.4 << /Author (Dana Ruiz) >>' : page('<script>route("/admin/users")</script><a href="/files/a.pdf">a</a>'))
    : req.url === '/admin/users' ? { status: 403, body: 'Forbidden' } : page('<form><input type=password></form>')) }
}, async ({ base }) => {
  const headers = { cookie: 'sid=owner' };
  const f = byCategory(await checkScriptReview(scannerFor(), `${base}/home`, { headers, label: 'customer okafor' }));
  assert.match(f.PrivilegedRouteInBundle.description, /\/admin\/users \(200, with its own content\)\. Asked as customer okafor/);
  assert.equal((await checkDocumentMetadata(scannerFor(), `${base}/home`, { headers })).findings.length, 1);
  // Anonymously the same address is a sign-in page with nothing to read.
  assert.deepEqual((await checkScriptReview(scannerFor(), `${base}/home`)).findings, []);
  assert.deepEqual((await checkDocumentMetadata(scannerFor(), `${base}/home`)).findings, []);
}));

test('a key inside a published PDF or Office document is reported, and a clean one is not (SEC-120)', async () => {
  await withSite({
    '/': html('<a href="/files/setup.pdf">Setup</a><a href="/files/notes.docx">Notes</a>'),
    '/files/setup.pdf': { body: Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from([0, 1, 2]), Buffer.from('aws AKIAQ7XGHJ2KLMNP4R5T\n')]) },
    '/files/notes.docx': { body: zip({ 'word/document.xml': '<w:t>token ghp_abcdefghijklmnopqrstuvwxyz0123456789AB</w:t>' }) }
  }, async ({ base }) => {
    const f = (await checkDocumentMetadata(scannerFor(), `${base}/`)).findings;
    assert.deepEqual(f.map(x => x.category), ['SecretInDownload', 'SecretInDownload']);
    assert.match(f[0].description, /^\/files\/setup\.pdf, linked from \/, contains a string in the format of a AWS access key\.$/);
    assert.match(f[1].title, /GitHub token/);
    assert.doesNotMatch(JSON.stringify(f.map(x => x.description)), /AKIAQ7XGHJ2KLMNP4R5T|ghp_/);
  });
  // Beside metadata, both are reported.
  await withSite({ '/': html('<a href="/files/setup.pdf">Setup</a>'), '/files/setup.pdf': { body: Buffer.from('%PDF-1.4 << /Author (Dana Ruiz) >> AKIAQ7XGHJ2KLMNP4R5T') } }, async ({ base }) => {
    assert.deepEqual((await checkDocumentMetadata(scannerFor(), `${base}/`)).findings.map(x => x.category), ['DocumentMetadata', 'SecretInDownload']);
  });
  await withSite({ '/': html('<a href="/files/notes.docx">Notes</a>'), '/files/notes.docx': { body: zip({ 'word/document.xml': '<w:t>nothing here</w:t>' }) } }, async ({ base }) => {
    assert.deepEqual((await checkDocumentMetadata(scannerFor(), `${base}/`)).findings, []);
  });
});
