import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError, inputFileFor, materialiseFixture, type Observations } from '../src/execution/form-oracles.js';
import { assertHistoryRecorded, assertNameShownElsewhere, assertPhotoShownUpright, assertSavedFieldState, assertToastBehaves, assertUploadReadBack, assertUploadRetryWorks } from '../src/execution/record-audits.js';
import { SIDEWAYS_PHOTO } from '../src/execution/photo-fixture.js';

/** The same photo with its orientation instruction removed: what an application that re-encodes without turning it serves. */
const app1End = 4 + SIDEWAYS_PHOTO.readUInt16BE(4);
const STRIPPED = Buffer.concat([SIDEWAYS_PHOTO.subarray(0, 2), SIDEWAYS_PHOTO.subarray(app1End)]);

const TOAST = (ms: number, extra = '') => `<button id="b" style="position:fixed;top:10px;right:10px">Undo</button><form><button type="button" id="save">Save</button></form>
  <script>save.onclick=()=>setTimeout(()=>{const t=document.createElement('div');t.setAttribute('role','status');t.textContent='Saved';t.style.cssText='position:fixed;${extra}padding:12px;background:#222;color:#fff';document.body.append(t);setTimeout(()=>t.remove(),${ms})},100)</script>`;

/** A form that uploads by script: on failure it shows an error, and the variants get stuck, clear the file or post where the server refuses. */
const RETRY = (mode: string) => `<form id="up"><input type="file" name="f" aria-label="File"><button>Upload</button><p role="${mode === 'lies' ? 'status' : 'alert'}" id="msg"></p></form><script>
  let busy=false;const f=document.getElementById('up');
  f.onsubmit=async e=>{e.preventDefault();if(busy)return;busy=true;
    try{const r=await fetch('/store?mode=${mode}',{method:'POST',body:new FormData(f)});msg.textContent=r.ok?'Uploaded':'Upload failed';}
    catch{msg.textContent=${mode === 'lies' ? `'Uploaded'` : `'Upload failed, try again'`};${mode === 'clears' || mode === 'refuses' ? 'f.reset();' : ''}${mode === 'refuses' ? `f.f.onchange=()=>{f.f.value='';};` : ''}}
    ${mode === 'stuck' ? '' : 'busy=false;'}}</script>`;

const PAGES: Record<string, string> = {
  '/retry-good': RETRY('good'),
  '/retry-stuck': RETRY('stuck'),
  '/retry-lies': RETRY('lies'),
  '/retry-refuses': RETRY('refuses'),
  '/retry-blocked': RETRY('blocked'),
  '/retry-clears': RETRY('clears'),
  '/retry-classic': '<form method="post" enctype="multipart/form-data" action="/store"><input type="file" name="f" aria-label="File"><button>Upload</button></form>',
  '/rec-ticked': '<form><input type="checkbox" name="agree" checked aria-label="Agree"></form>',
  '/rec-unticked': '<form><input type="checkbox" name="agree" aria-label="Agree"></form>',
  '/rec-email-spaced': '<form><input name="email" value="  ada@example.test " aria-label="Email"></form>',
  '/rec-email-trimmed': '<form><input name="email" value="ada@example.test" aria-label="Email"></form>',
  '/rec-email-other': '<form><input name="email" value="someone@else.test" aria-label="Email"></form>',
  '/rec-text': '<p>Agree: yes</p>',
  '/toast-good': TOAST(4000, 'bottom:10px;left:10px;'),
  '/toast-quick': TOAST(700, 'bottom:10px;left:10px;'),
  '/toast-over': TOAST(4000, 'top:0;right:0;width:200px;height:60px;'),
  '/toast-none': '<form><button type="button" id="save">Save</button></form>',
  '/hist-good': '<h1>Order 7</h1><a href="/hist-good/log">History</a>',
  '/hist-good/log': '<table><tr><td>2026-12-25 10:42</td><td>ops.lead</td><td>Title changed from Old title to QANXT-7a1</td></tr></table>',
  '/hist-bare': '<h1>Order 7</h1><a href="/hist-bare/log">History</a>',
  '/hist-bare/log': '<p>Record updated.</p>',
  '/hist-none': '<h1>Order 7</h1>',
  '/photo-good': '<img src="/img/keep" alt="Photo">',
  '/photo-bad': '<img src="/img/strip" alt="Photo">',
  '/photo-none': '<p>Saved.</p>',
};

describe('what a saved record looks like afterwards (P2/P3)', () => {
  let server: Server; let base = ''; let pool: BrowserPool; let context: BrowserContext; let pg: Page;
  let name = 'Ada Lovelace'; let stored: { name: string; body: Buffer } | undefined;
  const from = (path: string): Observations => ({ urlBeforeLastAction: () => `${base}${path}` } as unknown as Observations);
  const open = async (path: string) => { await pg.goto(`${base}${path}`, { waitUntil: 'load' }); return pg; };
  const outcome = (p: Promise<unknown>) => p.then(v => (typeof v === 'string' ? v : 'passed'), (e: Error) => e);
  const fails = async (p: Promise<unknown>, message: RegExp) => { const e = await outcome(p); expect(e).toBeInstanceOf(OracleError); expect((e as Error).message).toMatch(message); };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      const page = (body: string) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>T</title></head><body>${body}</body></html>`); };
      if (url.pathname === '/img/keep' || url.pathname === '/img/strip') { res.writeHead(200, { 'content-type': 'image/jpeg' }); return res.end(url.pathname === '/img/keep' ? SIDEWAYS_PHOTO : STRIPPED); }
      // A profile whose name is shown in the header of every page; "stale" shows the name it started with.
      if (req.method === 'POST' && url.pathname === '/profile') {
        let body = ''; req.on('data', c => { body += c; }); req.on('end', () => { name = new URLSearchParams(body).get('name') ?? name; res.writeHead(303, { location: `/profile?${url.searchParams}` }); res.end(); });
        return;
      }
      if (url.pathname === '/profile') return page(`<form method="post" action="/profile?${url.searchParams}"><input name="name" aria-label="Name" value="${name}"><button>Save</button></form>`);
      if (url.pathname === '/home') return page(url.searchParams.get('mode') === 'blank' ? '<p>Welcome</p>' : `<header>Signed in as ${url.searchParams.get('mode') === 'stale' ? 'Ada Lovelace' : name}</header>`);
      // Uploads: keep the name and bytes, store under a changed name, or change the bytes.
      if (req.method === 'POST' && url.pathname === '/upload') {
        const chunks: Buffer[] = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
          const raw = Buffer.concat(chunks); const boundary = Buffer.from('--' + /boundary=(.+)$/.exec(req.headers['content-type'] ?? '')![1]);
          const head = raw.indexOf('\r\n\r\n'); const meta = raw.subarray(0, head).toString('utf8');
          const sent = /filename="([^"]+)"/.exec(meta)![1]!;
          const body = raw.subarray(head + 4, raw.indexOf(Buffer.concat([Buffer.from('\r\n'), boundary]), head));
          const mode = url.searchParams.get('mode');
          stored = { name: mode === 'rename' ? sent.replace(/ /g, '_') : sent, body: mode === 'alter' ? Buffer.concat([body, Buffer.from('\n')]) : body };
          res.writeHead(303, { location: '/files' }); res.end();
        });
        return;
      }
      if (url.pathname === '/store') { req.resume(); req.on('end', () => { res.writeHead(url.searchParams.get('mode') === 'blocked' ? 409 : 200); res.end(); }); return; }
      if (url.pathname === '/upload-form') return page(`<form method="post" enctype="multipart/form-data" action="/upload?${url.searchParams}"><input type="file" name="f" aria-label="File"><button>Upload</button></form>`);
      if (url.pathname === '/files') return page(stored ? `<a href="/files/${encodeURIComponent(stored.name)}">${stored.name}</a>` : '');
      if (url.pathname.startsWith('/files/')) { res.writeHead(200, { 'content-type': 'application/octet-stream' }); return res.end(stored?.body); }
      const body = PAGES[url.pathname];
      if (!body) { res.writeHead(404); return res.end(); }
      page(body);
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  }, 60_000);
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a ticked box and a spaced value read back from the record (FUN-079, NEG-003)', async () => {
    const tick = JSON.stringify({ field: 'agree', label: 'Agree', checked: true });
    expect(await outcome(assertSavedFieldState(await open('/rec-ticked'), tick, from('/new')))).toBe('Agree was saved ticked and reads back the same at /rec-ticked.');
    await fails(assertSavedFieldState(await open('/rec-unticked'), tick, from('/new')), /^Agree was saved ticked, and the record at \/rec-unticked shows it unticked\./);
    expect(await outcome(assertSavedFieldState(await open('/rec-text'), tick, from('/new')))).toBeInstanceOf(InconclusiveError);
    // The submission stayed where it was made: nowhere says where the record is.
    expect(await outcome(assertSavedFieldState(await open('/rec-ticked'), tick, from('/rec-ticked')))).toBeInstanceOf(InconclusiveError);
    const email = JSON.stringify({ field: 'email', label: 'Email', sent: '  ada@example.test ', email: true });
    await fails(assertSavedFieldState(await open('/rec-email-spaced'), email, from('/new')), /^Email was sent as "  ada@example.test " and stored with its spaces/);
    expect(await outcome(assertSavedFieldState(await open('/rec-email-trimmed'), email, from('/new')))).toMatch(/stored it trimmed \("ada@example.test"\)/);
    expect(await outcome(assertSavedFieldState(await open('/rec-email-other'), email, from('/new')))).toBeInstanceOf(InconclusiveError);
    // Spaces kept around a value that is not an address are reported for review, not failed.
    expect(await outcome(assertSavedFieldState(await open('/rec-email-spaced'), JSON.stringify({ field: 'email', sent: '  ada@example.test ' }), from('/new')))).toMatch(/kept them/);
  }, 30_000);

  test('a message after saving stays long enough and covers nothing (UIV-023)', async () => {
    expect(await outcome(assertToastBehaves(await open('/toast-good'), pg.locator('#save'), 5000))).toMatch(/^The message "Saved" stayed [34]\.\d s and covered no control\.$/);
    await fails(assertToastBehaves(await open('/toast-quick'), pg.locator('#save'), 5000), /disappeared after 0\.\d s, too quickly to read/);
    await fails(assertToastBehaves(await open('/toast-over'), pg.locator('#save'), 5000), /it is drawn over "Undo", which cannot be pressed while it shows/);
    expect(await outcome(assertToastBehaves(await open('/toast-none'), pg.locator('#save'), 5000))).toBeInstanceOf(InconclusiveError);
  }, 60_000);

  test("the record's history names the change, its time and its author (FUN-077, DAT-017)", async () => {
    const change = JSON.stringify({ marker: 'QANXT-7a1', previous: 'Old title', user: 'ops.lead' });
    expect(await outcome(assertHistoryRecorded(await open('/hist-good'), change, from('/new'), 5000))).toBe("The record's history shows the change: the new value, the old value, a time and the user.");
    await fails(assertHistoryRecorded(await open('/hist-bare'), change, from('/new'), 5000), /does not show the new value "QANXT-7a1", the old value "Old title", when it was made, who made it \(ops\.lead\)/);
    await fails(assertHistoryRecorded(await open('/hist-good'), JSON.stringify({ marker: 'QANXT-7a1', user: 'admin' }), from('/new'), 5000), /does not show who made it \(admin\)/);
    expect(await outcome(assertHistoryRecorded(await open('/hist-none'), change, from('/new'), 5000))).toBeInstanceOf(InconclusiveError);
  }, 30_000);

  test('a changed name is the one shown elsewhere (FUN-058)', async () => {
    const save = async (mode: string, to: string) => {
      name = 'Ada Lovelace';
      await open(`/profile?mode=${mode}`); await pg.getByLabel('Name').fill(to);
      return assertNameShownElsewhere(pg, pg.getByRole('button', { name: 'Save' }), JSON.stringify({ old: 'Ada Lovelace', marker: to, path: `/home?mode=${mode}` }), 5000);
    };
    expect(await outcome(save('good', 'QANXT-n1'))).toBe('After saving, /home?mode=good shows "QANXT-n1" where it showed "Ada Lovelace".');
    await fails(save('stale', 'QANXT-n2'), /^The name was changed from "Ada Lovelace" to "QANXT-n2", and \/home\?mode=stale still shows "Ada Lovelace"/);
    expect(await outcome(save('blank', 'QANXT-n3'))).toBeInstanceOf(InconclusiveError);
  }, 30_000);

  test('an uploaded file comes back under its name with its bytes (FUN-065)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'qanxt-up-'));
    const spec = `fixture:txt:300:name=${encodeURIComponent('Ünïcode report 2026.txt')}`;
    const path = await materialiseFixture(spec, dir);
    expect(path).toBe(join(dir, 'Ünïcode report 2026.txt'));
    // A plain name is handed over as a path; any other is sent as bytes, because a path to it attaches nothing.
    expect(await inputFileFor(join(dir, 'plain.txt'))).toBe(join(dir, 'plain.txt'));
    expect(await inputFileFor(path)).toMatchObject({ name: 'Ünïcode report 2026.txt' });
    // A name that tries to leave the work directory stays in it.
    expect(await materialiseFixture(`fixture:txt:1:name=${encodeURIComponent('..')}`, dir)).toBe(join(dir, 'qanxt-..'));
    expect(await materialiseFixture(`fixture:txt:1:name=${encodeURIComponent('a\\b')}`, dir)).toBe(join(dir, 'a_b'));
    const send = async (mode: string) => {
      await open(`/upload-form?mode=${mode}`);
      await pg.getByLabel('File').setInputFiles(await inputFileFor(path));
      await Promise.all([pg.waitForURL(/\/files$/), pg.getByRole('button', { name: 'Upload' }).click()]);
      return assertUploadReadBack(pg, JSON.stringify({ name: 'Ünïcode report 2026.txt' }), from('/upload-form'), path);
    };
    expect(await outcome(send('keep'))).toBe('"Ünïcode report 2026.txt" is listed under its name and downloads byte for byte as uploaded.');
    await fails(send('rename'), /lists it as "Ünïcode_report_2026\.txt": the name was changed when it was stored/);
    await fails(send('alter'), /downloads as 301 bytes where 300 were uploaded: the content was changed/);
  }, 30_000);

  test('a photo taken on its side is shown upright (MOB-014)', async () => {
    expect(await outcome(assertPhotoShownUpright(await open('/photo-good'), from('/new')))).toBe('The photo is shown upright (20×40).');
    await fails(assertPhotoShownUpright(await open('/photo-bad'), from('/new')), /is shown 40×20 at \/photo-bad: on its side/);
    expect(await outcome(assertPhotoShownUpright(await open('/photo-none'), from('/new')))).toBeInstanceOf(InconclusiveError);
  }, 30_000);

  test('an upload cut off midway is reported and pressing again sends it (FUN-066)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'qanxt-retry-'));
    const path = await materialiseFixture('fixture:txt:2000', dir);
    const run = async (route: string, sent: string | null = path) => {
      await open(route); await pg.getByLabel('File').setInputFiles(path);
      return assertUploadRetryWorks(pg, pg.locator('form'), pg.getByRole('button', { name: 'Upload' }), pg.getByLabel('File'), sent ?? undefined, 5000);
    };
    expect(await outcome(run('/retry-good'))).toBe('The cut-off upload was reported, and sending it again was accepted (HTTP 200).');
    expect(await outcome(run('/retry-clears'))).toBe('The cut-off upload was reported, and sending it again was accepted (HTTP 200) once the file was chosen again.');
    await fails(run('/retry-lies'), /the page still said "Uploaded"/);
    await fails(run('/retry-stuck'), /pressing the button again sent nothing: the form is stuck/);
    await fails(run('/retry-blocked'), /sending it again was refused \(HTTP 409\)/);
    expect(await outcome(run('/retry-clears', null))).toBeInstanceOf(InconclusiveError);
    // A field that empties itself when a file is chosen again leaves a retry with nothing to carry.
    expect(await outcome(run('/retry-refuses'))).toBeInstanceOf(InconclusiveError);
    // A form that uploads by a page load is shown failing by the browser, not by the application.
    expect(await outcome(run('/retry-classic'))).toBeInstanceOf(InconclusiveError);
  }, 60_000);
});
