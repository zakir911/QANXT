import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import {
  assertMatchesProduction, assertReadingLevel, assertScriptsMinified, assertUnits, looksMinified, readingGrade, syllables
} from '../src/execution/owner-content-audits.js';

const html = (body: string) => `<!doctype html><html lang="en"><head><title>T</title></head><body>${body}</body></html>`;
const PLAIN = 'Pick a payee. Type the amount you want to send. Check the date. Then press Send. We will email you when the money arrives. You can stop a payment until it leaves. Call us if you need help.';
const HARD = 'Notwithstanding the aforementioned contractual obligations, beneficiaries must substantiate the authenticity of supplementary documentation preceding disbursement. Remuneration irregularities necessitate comprehensive investigation by appropriately authorised organisational representatives.';
const READABLE = Array.from({ length: 120 }, (_, i) => `function step${i}(value) {\n  if (value > ${i}) {\n    return value - ${i};\n  }\n  return value;\n}\n`).join('');
const MINIFIED = Array.from({ length: 120 }, (_, i) => `function s${i}(v){if(v>${i})return v-${i};return v}`).join(';') + ';';
const PAGES: Record<string, string> = {
  '/plain': html(`<main><p>${PLAIN}</p><p>Payments made after 5pm arrive the next working day. Ask us about larger amounts.</p></main>`),
  '/hard': html(`<main><p>${HARD}</p><p>Accordingly, unauthorised modifications invalidate prospective entitlements retrospectively and irrevocably.</p></main>`),
  '/footer-hard': html(`<main><p>${PLAIN}</p><p>Payments made after 5pm arrive the next working day. Ask us about larger amounts.</p></main><footer><p>${HARD}</p></footer>`),
  '/maphtml': html('<script src="/maphtml.js"></script><p>h</p>'),
  '/short': html('<main><p>Hello there friend.</p></main>'),
  '/metric': html('<p>Parcel weight: 2.5 kg, up to 120 cm long. Delivery within 30 km.</p>'),
  '/imperial': html('<p>Parcel weight: 5 lbs, up to 4 ft long.</p><label>Distance <input value="12 miles"></label>'),
  '/min': html('<script src="/min.js"></script><p>m</p>'),
  '/readable': html('<script src="/readable.js"></script><p>r</p>'),
  '/mapped': html('<script src="/mapped.js"></script><p>p</p>'),
  '/tiny': html('<script src="/tiny.js"></script><p>t</p>')
};

function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ server: Server; url: string }> {
  const server = createServer(handler);
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })));
}

let app: { server: Server; url: string }; let prod: { server: Server; url: string }; let same: { server: Server; url: string };
let pool: BrowserPool; let context: BrowserContext; let p: Page;
const settings = (res: ServerResponse, production: boolean) => {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('set-cookie', production ? 'session=1; Path=/; Secure; HttpOnly; SameSite=Lax' : 'session=1; Path=/; HttpOnly');
  if (production) res.setHeader('strict-transport-security', 'max-age=31536000');
};
beforeAll(async () => {
  app = await serve((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const js = (body: string) => { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(body); };
    if (path === '/min.js') return js(MINIFIED);
    if (path === '/readable.js') return js(READABLE);
    if (path === '/mapped.js') return js(MINIFIED + '\n//# sourceMappingURL=mapped.js.map');
    if (path === '/mapped.js.map') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"version":3,"sources":["src/app.ts"],"mappings":"AAAA"}'); }
    if (path === '/maphtml.js') return js(MINIFIED + '\n//# sourceMappingURL=maphtml.js.map');
    if (path === '/maphtml.js.map') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(html('<p>app shell</p>')); }
    if (path === '/tiny.js') return js('var a = 1;\n');
    settings(res, false);
    const body = PAGES[path] ?? (path === '/' ? html('<p>home</p>') : undefined);
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }); res.end(body ?? html('<p>missing</p>'));
  });
  prod = await serve((_req, res) => { settings(res, true); res.writeHead(200, { 'content-type': 'text/html' }); res.end(html('<p>home</p>')); });
  same = await serve((_req, res) => { settings(res, false); res.writeHead(200, { 'content-type': 'text/html' }); res.end(html('<p>home</p>')); });
  pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15000 });
  p = await context.newPage();
}, 60000);
afterAll(async () => { await context?.close(); await pool?.close(); for (const s of [app, prod, same]) s?.server.close(); });

const at = (path: string) => `${app.url}${path}`;
const fails = async (promise: Promise<string>) => { const e = await promise.then(() => null, (x: Error) => x); expect(e).toBeInstanceOf(OracleError); return e!.message; };
const abstains = async (promise: Promise<string>) => { const e = await promise.then(() => null, (x: Error) => x); expect(e).toBeInstanceOf(InconclusiveError); return e!.message; };

describe('USA-007: reading level', () => {
  test('syllables and grade follow the Flesch-Kincaid estimate', () => {
    expect([syllables('the'), syllables('payment'), syllables('arrives'), syllables('authenticity'), syllables('make'), syllables('ago')]).toEqual([1, 2, 2, 5, 1, 2]);
    expect(readingGrade(PLAIN).grade).toBeLessThan(6);
    expect(readingGrade(HARD).grade).toBeGreaterThan(16);
    expect(readingGrade('').words).toBe(0);
  });
  test('plain instructions pass, hard ones fail naming the hardest sentence, and too little text abstains', async () => {
    await expect(assertReadingLevel(p, JSON.stringify({ pages: [at('/plain')], maxGrade: 8 }))).resolves.toMatch(/^Every page measured reads at grade 8 or below \(\/plain \d/);
    expect(await fails(assertReadingLevel(p, JSON.stringify({ pages: [at('/plain'), at('/hard')], maxGrade: 8 }))))
      .toMatch(/^Above the agreed reading grade of 8: \/hard reads at grade \d+(\.\d)?; its hardest sentence is "(Notwithstanding|Remuneration)/);
    await abstains(assertReadingLevel(p, JSON.stringify({ pages: [at('/short')], maxGrade: 8 })));
    // The legal text in a footer is not the screen's instructions.
    await expect(assertReadingLevel(p, JSON.stringify({ pages: [at('/footer-hard')], maxGrade: 8 }))).resolves.toMatch(/^Every page measured/);
  });
});

describe('LOC-012: units', () => {
  test('the other system is named wherever it appears, values in fields included', async () => {
    await expect(assertUnits(p, JSON.stringify({ pages: [at('/metric')], system: 'metric' }))).resolves.toBe('1 page shows only metric quantities.');
    expect(await fails(assertUnits(p, JSON.stringify({ pages: [at('/metric'), at('/imperial')], system: 'metric' }))))
      .toBe('The application is stated to use metric units, but shows "5 lbs" on /imperial; "4 ft" on /imperial; "12 miles" on /imperial.');
    expect(await fails(assertUnits(p, JSON.stringify({ pages: [at('/metric')], system: 'imperial' })))).toMatch(/"2\.5 kg" on \/metric; "120 cm" on \/metric; "30 km" on \/metric/);
    await abstains(assertUnits(p, JSON.stringify({ pages: [at('/nowhere')], system: 'metric' })));
  });
});

describe('SEC-109: own scripts minified', () => {
  test('the shape of minified code', () => {
    expect(looksMinified(MINIFIED)).toBe(true);
    expect(looksMinified(READABLE)).toBe(false);
    expect(looksMinified('var a = 1; '.repeat(200))).toBe(true);
    expect(looksMinified(Array.from({ length: 200 }, (_, i) => `a${i}=b${i}+c${i};d${i}=e${i}(f${i},g${i});h${i}=i${i}?j:k;`).join('\n'))).toBe(true);
  });
  test('minified passes; readable and a served source map fail; only small scripts abstain', async () => {
    await expect(assertScriptsMinified(p, JSON.stringify({ pages: [at('/min')] }))).resolves.toBe('1 script is minified and no source map is served.');
    expect(await fails(assertScriptsMinified(p, JSON.stringify({ pages: [at('/readable')] })))).toBe("The application's own scripts are shipped readable, not minified: /readable.js.");
    expect(await fails(assertScriptsMinified(p, JSON.stringify({ pages: [at('/mapped')] }))))
      .toBe("The application's own scripts are source maps served to anyone, which give the original code back: /mapped.js.map.");
    await abstains(assertScriptsMinified(p, JSON.stringify({ pages: [at('/tiny')] })));
    // A map address answered by the application's own catch-all page gives nothing back.
    await expect(assertScriptsMinified(p, JSON.stringify({ pages: [at('/maphtml')] }))).resolves.toBe('1 script is minified and no source map is served.');
  });
});

describe('E2E-010: the environment against production', () => {
  test('each differing setting is listed; identical settings pass; production not answering abstains', async () => {
    expect(await fails(assertMatchesProduction(p, JSON.stringify({ base: app.url, production: prod.url, paths: ['/'] }))))
      .toBe('This environment differs from production in 2 settings: / strict-transport-security: not sent here, "max-age=31536000" in production; / cookie session: httponly here, httponly samesite=lax secure in production.');
    await expect(assertMatchesProduction(p, JSON.stringify({ base: app.url, production: same.url, paths: ['/'] }))).resolves.toBe('The response settings match production on 1 address.');
    await abstains(assertMatchesProduction(p, JSON.stringify({ base: app.url, production: 'http://127.0.0.1:1', paths: ['/'] })));
    expect(await fails(assertMatchesProduction(p, JSON.stringify({ base: app.url, production: same.url, paths: ['/nowhere'] }))))
      .toBe('This environment differs from production in 1 setting: /nowhere answers 404 here and 200 in production.');
  });
});
