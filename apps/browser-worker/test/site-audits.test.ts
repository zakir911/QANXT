import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import {
  assertBreakpointsHold, assertHealthAddressHealthy, assertHoldsAtPixelRatios, assertMissingAddressHandled, assertNoMemoryGrowth, assertNotIndexable,
  assertSafeAreaRespected, assertScrollsSmoothly, assertStaticFilesCached, assertTextCompressed, assertUnsupportedLanguageHandled, assertWorksOffline,
  assertWorksWithContentBlocker, assertWorksWithoutScript, blockerRefuses, breakpointWidths, cachePolicy, unhealthyParts
} from '../src/execution/site-audits.js';

const BIG = 'x'.repeat(4000);
const busy = (ms: number) => `const t=Date.now();while(Date.now()-t<${ms}){}`;

/** Each site is a separate origin so robots.txt, health and the missing-address page can differ. */
type Site = Record<string, (res: ServerResponse, url: URL, req: import('node:http').IncomingMessage) => void>;
const html = (res: ServerResponse, body: string, headers: Record<string, string> = {}, status = 200) => {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>T</title>${headers['x-head'] ?? ''}</head><body>${body}</body></html>`);
};
const send = (res: ServerResponse, type: string, body: string | Buffer, headers: Record<string, string> = {}) => { res.writeHead(200, { 'content-type': type, ...headers }); res.end(body); };

const GOOD: Site = {
  '/': (res) => html(res, '<h1>Orders</h1><p>Your orders</p><a href="/x">x</a>'),
  '/server-rendered': (res) => html(res, '<h1>Orders</h1><p>Rendered on the server, with no script needed.</p>'),
  '/noscript': (res) => html(res, '<noscript>This application needs JavaScript turned on.</noscript><div id="app"></div><script>app.textContent="Orders and invoices"</script>'),
  '/cached': (res) => html(res, '<link rel="stylesheet" href="/kept.css"><script src="/etag.js"></script><img src="/logo.svg" alt="l">'),
  '/kept.css': (res) => send(res, 'text/css', 'body{color:#111}', { 'cache-control': 'public, max-age=31536000, immutable' }),
  '/etag.js': (res) => send(res, 'application/javascript', 'window.a=1', { etag: '"abc"' }),
  '/logo.svg': (res) => send(res, 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>', { 'cache-control': 'max-age=600' }),
  '/compressed': (res) => { res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }); res.end(gzipSync(`<!doctype html><title>c</title><p>${BIG}</p><script src="/gz.js"></script>`)); },
  '/gz.js': (res) => { res.writeHead(200, { 'content-type': 'application/javascript', 'content-encoding': 'gzip' }); res.end(gzipSync(`/*${BIG}*/`)); },
  '/breakpoints': (res) => html(res, '<style>@media (min-width: 700px){ .n{display:flex} }</style><nav class="n"><a href="/a">A</a> <a href="/b">B</a></nav><p>ok</p>'),
  '/safe': (res) => html(res, '<header style="position:fixed;top:0;left:0;right:0;padding-top:env(safe-area-inset-top)">Bar</header><p style="margin-top:60px">x</p>', { 'x-head': '<meta name="viewport" content="width=device-width, viewport-fit=cover">' }),
  '/no-cover': (res) => html(res, '<header style="position:fixed;top:0;left:0;right:0">Bar</header>'),
  '/ratios': (res) => html(res, '<p style="max-width:100%">A paragraph that wraps</p>'),
  '/blocked': (res) => html(res, '<h1>Orders</h1><p>Your orders are listed here.</p><script src="/analytics.js"></script><script>window.track && track("view")</script>'),
  '/analytics.js': (res) => send(res, 'application/javascript', 'window.track=function(){}'),
  '/plain': (res) => html(res, '<h1>Orders</h1><p>Nothing else</p>'),
  '/lang': (res) => html(res, '<h1>Orders</h1><p>Default language for anything unknown</p>'),
  '/dialog': (res) => html(res, `<button aria-haspopup="dialog" onclick="d.showModal()">Edit</button><dialog id="d"><p>Edit the order</p><button onclick="d.close()">Close</button></dialog>`),
  '/tall': (res) => html(res, `<div style="height:6000px">Long list</div>`),
  '/lazy-dialog': (res) => html(res, `<button aria-haspopup="dialog" onclick="window.cache=window.cache||new Array(600000).fill(0).map((_, i) => i * 1.5);d.showModal()">Edit</button><dialog id="d"><p>Edit the order</p><button onclick="d.close()">Close</button></dialog>`),
  '/health': (res) => send(res, 'application/json', JSON.stringify({ status: 'UP', components: { db: { status: 'UP' } } })),
  '/robots.txt': (res) => send(res, 'text/plain', 'User-agent: *\nDisallow: /\n'),
  '/manifest.json': (res) => send(res, 'application/manifest+json', JSON.stringify({ name: 'Orders', start_url: '/pwa', icons: [{ src: '/logo.svg', sizes: 'any' }] })),
  '/pwa': (res) => html(res, '<link rel="manifest" href="/manifest.json"><h1>Orders offline-ready</h1><script>navigator.serviceWorker.register("/sw.js")</script>'),
  '/sw.js': (res) => send(res, 'application/javascript', `self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open('v1').then(c=>c.addAll(['/pwa'])))});self.addEventListener('activate',e=>e.waitUntil(clients.claim()));self.addEventListener('fetch',e=>e.respondWith(fetch(e.request).catch(()=>caches.match(e.request))));`),
  '*': (res, url) => html(res, `<h1>Page not found</h1><p>${url.pathname} does not exist.</p><a href="/">Back to the dashboard</a>`, {}, 404)
};

const BAD: Site = {
  '/': (res) => html(res, '<h1>Orders</h1>'),
  '/blank': (res) => html(res, '<div id="app"></div><script>app.textContent="Orders and invoices, drawn by script"</script>'),
  '/uncached': (res) => html(res, '<script src="/fresh.js"></script><link rel="stylesheet" href="/nostore.css">'),
  '/fresh.js': (res) => send(res, 'application/javascript', 'window.a=1'),
  '/nostore.css': (res) => send(res, 'text/css', 'p{}', { 'cache-control': 'no-store' }),
  '/uncompressed': (res) => html(res, `<p>${BIG}</p><script src="/plain.js"></script>`),
  '/plain.js': (res) => send(res, 'application/javascript', `/*${BIG}*/`),
  '/breakpoints': (res) => html(res, '<style>@media (max-width: 699px){ .n{width:1200px} } @media (min-width: 700px){ .n{width:auto} }</style><nav class="n"><a href="/a">A</a></nav>'),
  '/unsafe': (res) => html(res, '<header style="position:fixed;top:0;left:0;right:0">Bar</header><footer style="position:fixed;bottom:0;left:0;right:0">Tabs</footer>', { 'x-head': '<meta name="viewport" content="width=device-width, viewport-fit=cover">' }),
  '/ratios': (res) => html(res, '<p>Text</p><script>if(devicePixelRatio>=1.5){const d=document.createElement("div");d.style.width="3000px";d.textContent="wide";document.body.append(d)}</script>'),
  '/blocked': (res) => html(res, '<div id="app"></div><script src="/analytics.js"></script><script>track("view");app.innerHTML="<h1>Orders</h1><p>Your orders are listed here.</p>"</script>'),
  '/analytics.js': (res) => send(res, 'application/javascript', 'window.track=function(){}'),
  // The pool's own context sends no Accept-Language, so the fixtures branch on the unsupported one.
  '/lang': (res, _u, req) => !/tlh/.test(String(req.headers['accept-language'])) ? html(res, '<h1>Orders</h1><p>All your orders listed here</p>') : html(res, '<h1>orders.page.title</h1><p>orders.page.intro</p>'),
  '/lang500': (res, _u, req) => !/tlh/.test(String(req.headers['accept-language'])) ? html(res, '<h1>Orders</h1>') : html(res, 'Unsupported culture', {}, 500),
  '/dialog': (res) => html(res, `<button aria-haspopup="dialog" onclick="window.keep=(window.keep||[]);window.keep.push(new Array(200000).fill(Math.random()));d.showModal()">Edit</button><dialog id="d"><p>Edit the order</p><button onclick="d.close()">Close</button></dialog>`),
  '/tall': (res) => html(res, `<div style="height:6000px">Long list</div><script>addEventListener('scroll',()=>{${busy(90)}},{passive:true})</script>`),
  '/health': (res) => send(res, 'application/json', JSON.stringify({ status: 'UP', components: { db: { status: 'DOWN' }, cache: { status: 'UP' } } })),
  '/robots.txt': (res) => send(res, 'text/plain', 'User-agent: *\nDisallow: /admin\n'),
  '/pwa': (res) => html(res, '<link rel="manifest" href="/manifest.json"><h1>Orders</h1>'),
  '/pwa-nocache': (res) => html(res, '<link rel="manifest" href="/good-manifest.json"><h1>Orders and invoices for this week</h1><script>navigator.serviceWorker.register("/pass.js")</script>'),
  '/good-manifest.json': (res) => send(res, 'application/manifest+json', JSON.stringify({ name: 'Orders', start_url: '/pwa-nocache', icons: [{ src: '/i.png', sizes: '192x192' }] })),
  '/pass.js': (res) => send(res, 'application/javascript', `self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(clients.claim()));self.addEventListener('fetch',e=>e.respondWith(fetch(e.request)));`),
  '/manifest.json': (res) => send(res, 'application/manifest+json', JSON.stringify({ name: 'Orders', start_url: '/pwa', icons: [{ src: '/i.png' }] })),
  // A server that renders its own not-found page and still answers 200.
  '*': (res) => html(res, '<h1>Sorry, page not found</h1>')
};

/** A server that answers 404 correctly and links back, and never says the address does not exist. */
const MUTE: Site = {
  '*': (res) => html(res, '<h1>Orders</h1><a href="/">Home</a>', {}, 404)
};

/** A single-page application: every unknown address answers the same shell, as does the health path. */
const SHELL: Site = {
  '*': (res) => html(res, '<div id="app"></div><script>app.innerHTML="<h1>"+(location.pathname==="/"?"Home":"Page not found")+"</h1><a href=\\"/\\">Home</a>"</script>')
};

function serve(site: Site): Promise<{ server: Server; base: string }> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    (site[url.pathname] ?? site['*'])!(res, url, req);
  });
  return new Promise(done => server.listen(0, '127.0.0.1', () => done({ server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })));
}

describe('site checks for the audit\'s P2 and P3 items', () => {
  const servers: Server[] = [];
  let good: string, bad: string, shell: string, mute: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  const open = async (url: string) => { await pg.goto(url, { waitUntil: 'load' }); return pg; };
  const outcome = (p: Promise<unknown>) => p.then(v => (typeof v === 'string' ? v : 'passed'), (e: Error) => e);
  const fails = async (p: Promise<unknown>, message: RegExp) => { const e = await outcome(p); expect(e).toBeInstanceOf(OracleError); expect((e as Error).message).toMatch(message); };

  beforeAll(async () => {
    for (const [site, set] of [[GOOD, (b: string) => { good = b; }], [BAD, (b: string) => { bad = b; }], [SHELL, (b: string) => { shell = b; }], [MUTE, (b: string) => { mute = b; }]] as const) {
      const { server, base } = await serve(site); servers.push(server); set(base);
    }
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  }, 60_000);
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    for (const s of servers) await new Promise(done => s.close(done));
  });

  test('with JavaScript off, a blank page fails and a message or server-rendered content passes (NEG-034)', async () => {
    expect(await outcome(assertWorksWithoutScript(await open(`${good}/server-rendered`), 5000))).toMatch(/still shows \d+ characters/);
    expect(await outcome(assertWorksWithoutScript(await open(`${good}/noscript`), 5000))).toMatch(/says so: "This application needs JavaScript/);
    await fails(assertWorksWithoutScript(await open(`${bad}/blank`), 5000), /^With JavaScript turned off, \/blank is blank: it shows no text at all/);
  }, 30_000);

  test('static files must be cacheable or revalidatable (PER-005)', async () => {
    expect(cachePolicy({ 'cache-control': 'max-age=0' })).toBe('never');
    expect(cachePolicy({ 'cache-control': 'max-age=0', etag: '"a"' })).toBe('revalidated');
    expect(cachePolicy({ 'cache-control': 'no-store', etag: '"a"' })).toBe('never');
    expect(cachePolicy({ 'last-modified': 'Mon, 01 Jan 2024 00:00:00 GMT' })).toBe('revalidated');
    expect(cachePolicy({ 'cache-control': 'public, immutable' })).toBe('kept');
    expect(await outcome(assertStaticFilesCached(await open(`${good}/cached`), 5000))).toBe('2 of 3 static files are kept by the browser; the other 1 are revalidated.');
    await fails(assertStaticFilesCached(await open(`${bad}/uncached`), 5000), /^2 of 2 static files on \/uncached can be neither kept nor revalidated.*\/fresh\.js \(script, 0 KB, no Cache-Control, ETag or Last-Modified\); \/nostore\.css \(stylesheet, 0 KB, Cache-Control "no-store"\)\.$/);
    expect(await outcome(assertStaticFilesCached(await open(`${good}/plain`), 5000))).toBeInstanceOf(InconclusiveError);
  }, 30_000);

  test('text of 1.5 KB or more must be compressed (DEP-011)', async () => {
    expect(await outcome(assertTextCompressed(await open(`${good}/compressed`), 5000))).toBe('All 2 text responses of 1.5 KB or more are compressed.');
    await fails(assertTextCompressed(await open(`${bad}/uncompressed`), 5000), /^2 of 2 text responses .* sent uncompressed.*\/uncompressed \(4 KB text\/html\); \/plain\.js \(4 KB application\/javascript\)\.$/);
    expect(await outcome(assertTextCompressed(await open(`${good}/plain`), 5000))).toBeInstanceOf(InconclusiveError);
  }, 30_000);

  test('the layout is read one pixel either side of each declared breakpoint (MOB-002)', async () => {
    expect(breakpointWidths(['(min-width: 700px)', '(max-width: 40em)', '(min-width: 100px)'])).toEqual([640, 641, 699, 700]);
    const width = pg.viewportSize()?.width;
    expect(await outcome(assertBreakpointsHold(await open(`${good}/breakpoints`)))).toBe('passed');
    await fails(assertBreakpointsHold(await open(`${bad}/breakpoints`)), /^The layout breaks next to the breakpoints .*: at 699px: .*scrolls sideways/);
    expect(await outcome(assertBreakpointsHold(await open(`${good}/plain`)))).toBeInstanceOf(InconclusiveError);
    expect(pg.viewportSize()?.width).toBe(width);
  }, 60_000);

  test('a page drawing edge to edge keeps fixed bars inside the safe area (MOB-004)', async () => {
    expect(await outcome(assertSafeAreaRespected(await open(`${good}/safe`)))).toBe('passed');
    await fails(assertSafeAreaRespected(await open(`${bad}/unsafe`)), /2 element\(s\) fixed to the edge .*: header "Bar" at the top; footer "Tabs" at the bottom\.$/);
    expect(await outcome(assertSafeAreaRespected(await open(`${good}/no-cover`)))).toBeInstanceOf(InconclusiveError);
  }, 30_000);

  test('the layout holds at pixel ratios 1.25, 1.5 and 2 and at 125% zoom (CBR-011)', async () => {
    expect(await outcome(assertHoldsAtPixelRatios(await open(`${good}/ratios`), 5000))).toBe('passed');
    await fails(assertHoldsAtPixelRatios(await open(`${bad}/ratios`), 5000), /^The layout breaks .*: at a pixel ratio of 1\.5: .*scrolls sideways \| at a pixel ratio of 2: /);
  }, 60_000);

  test('a content blocker refusing analytics does not take the page with it (CBR-012)', async () => {
    expect(blockerRefuses('https://www.googletagmanager.com/gtm.js')).toBe(true);
    expect(blockerRefuses('http://app.test/assets/analytics.js')).toBe(true);
    expect(blockerRefuses('http://app.test/api/track?e=1')).toBe(true);
    expect(blockerRefuses('http://app.test/address/book')).toBe(false);
    expect(blockerRefuses('http://app.test/tracks/42')).toBe(false);
    expect(await outcome(assertWorksWithContentBlocker(await open(`${good}/blocked`), 5000))).toMatch(/^With 1 request\(s\) refused/);
    await fails(assertWorksWithContentBlocker(await open(`${bad}/blocked`), 5000), /refusing 1 request\(s\) \(\/analytics\.js\), \/blocked breaks: a script error was raised: .*track.*its text fell .*every heading disappeared/);
    expect(await outcome(assertWorksWithContentBlocker(await open(`${good}/plain`), 5000))).toBeInstanceOf(InconclusiveError);
  }, 60_000);

  test('a language the application does not offer falls back (LOC-015)', async () => {
    expect(await outcome(assertUnsupportedLanguageHandled(await open(`${good}/lang`), 5000))).toBe('passed');
    await fails(assertUnsupportedLanguageHandled(await open(`${bad}/lang`), 5000), /shows translation keys instead of words: "orders\.page\.title", "orders\.page\.intro"/);
    await fails(assertUnsupportedLanguageHandled(await open(`${bad}/lang500`), 5000), /\/lang500 it answered HTTP 500/);
  }, 30_000);

  test('opening and closing a dialog many times does not grow the heap (PER-020)', async () => {
    expect(await outcome(assertNoMemoryGrowth(await open(`${good}/dialog`)))).toMatch(/^Opening and closing "Edit" 30 times left the heap/);
    await fails(assertNoMemoryGrowth(await open(`${bad}/dialog`)), /^After opening and closing the dialog "Edit" 30 more times, the page's memory grew/);
    expect(await outcome(assertNoMemoryGrowth(await open(`${good}/plain`)))).toBeInstanceOf(InconclusiveError);
    // A cache built once on the first open is not a leak: the warm-up cycles absorb it.
    expect(await outcome(assertNoMemoryGrowth(await open(`${good}/lazy-dialog`)))).toMatch(/^Opening and closing "Edit" 30 times left the heap/);
  }, 90_000);

  test('scrolling that blocks the main thread on both passes fails (PER-021)', async () => {
    expect(await outcome(assertScrollsSmoothly(await open(`${good}/tall`)))).toMatch(/^Scrolling the page stalled 0 time/);
    await fails(assertScrollsSmoothly(await open(`${bad}/tall`)), /^Scrolling through the page stalls it: on each of two passes/);
    expect(await outcome(assertScrollsSmoothly(await open(`${good}/plain`)))).toBeInstanceOf(InconclusiveError);
  }, 90_000);

  test('a missing address says so, answers 404 when the server knows, and links back (FUN-006)', async () => {
    expect(await outcome(assertMissingAddressHandled(pg, JSON.stringify({ base: good }), 5000))).toBe('passed');
    // An app shell answering 200 everywhere and drawing "not found" in the browser is the ordinary single-page design.
    expect(await outcome(assertMissingAddressHandled(pg, JSON.stringify({ base: shell }), 5000))).toBe('passed');
    await fails(assertMissingAddressHandled(pg, JSON.stringify({ base: bad }), 5000), /the server wrote a not-found page but answered HTTP 200.*; it offers no link back into the application\.$/);
    await fails(assertMissingAddressHandled(pg, JSON.stringify({ base: mute }), 5000), /the page does not tell the person the address does not exist \(it shows "Orders Home"\)/);
  }, 30_000);

  test('a health address is found, and one reporting a part down fails (SMK-005)', async () => {
    expect(unhealthyParts({ status: 'UP', components: { db: { status: 'DOWN' } } })).toEqual(['components.db']);
    expect(unhealthyParts({ status: 'ok' })).toEqual([]);
    expect(await outcome(assertHealthAddressHealthy(pg, JSON.stringify({ base: good })))).toMatch(/^The health address \/health answered 200 with every part it lists up; an address that cannot exist answered 404\.$/);
    await fails(assertHealthAddressHealthy(pg, JSON.stringify({ base: bad })), /^The health address \/health answered 200 but reports a part down: components\.db\.$/);
    // The shell answers every address alike, so nothing is mistaken for a health address.
    expect(await outcome(assertHealthAddressHealthy(pg, JSON.stringify({ base: shell })))).toBeInstanceOf(InconclusiveError);
    expect(await outcome(assertHealthAddressHealthy(pg, JSON.stringify({ base: shell, path: '/health' })))).toBeInstanceOf(InconclusiveError);
  }, 30_000);

  test('a non-production environment must not be indexable (DEP-012)', async () => {
    expect(await outcome(assertNotIndexable(pg, JSON.stringify({ base: good, environment: 'Staging' })))).toBe('passed');
    await fails(assertNotIndexable(pg, JSON.stringify({ base: bad, environment: 'Staging' })), /^This Staging environment can be indexed .*robots\.txt does not disallow everything/);
    expect(await outcome(assertNotIndexable(pg, JSON.stringify({ base: bad, environment: 'Production' })))).toBeInstanceOf(InconclusiveError);
    expect(await outcome(assertNotIndexable(pg, JSON.stringify({ base: bad })))).toBeInstanceOf(InconclusiveError);
  }, 30_000);

  test('an installable application opens offline (MOB-015)', async () => {
    expect(await outcome(assertWorksOffline(await open(`${good}/pwa`), JSON.stringify({ base: good }), 8000))).toMatch(/^Offline, the start address \/pwa opens and shows "Orders offline-ready"/);
    await fails(assertWorksOffline(await open(`${bad}/pwa`), JSON.stringify({ base: bad }), 8000), /has a web app manifest but registers no service worker/);
    await fails(assertWorksOffline(await open(`${bad}/pwa-nocache`), JSON.stringify({ base: bad }), 8000), /^Offline, the start address \/pwa-nocache does not open: .*The service worker serves nothing for it\.$/);
    expect(await outcome(assertWorksOffline(await open(`${good}/plain`), JSON.stringify({ base: good }), 8000))).toBeInstanceOf(InconclusiveError);
  }, 60_000);
});
