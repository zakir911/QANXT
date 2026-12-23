import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { chromium, type Browser } from 'playwright';
import { assertHoverContentReachableByTouch } from '../src/execution/touch-oracle.js';

const STYLE = '<style>.menu{position:relative;display:inline-block}.sub{display:none}.menu:hover .sub,.menu.open .sub{display:block}</style>';
const menu = (trigger: string) => `<nav><div class="menu" id="m">${trigger}<ul class="sub"><li><a href="/alpha">Alpha</a></li><li><a href="/beta">Beta</a></li></ul></div></nav>`;
const MOUSE_ONLY = `<style>.menu:hover .sub{display:none}.menu.open .sub{display:block!important}</style><script>const m=document.getElementById('m');
  m.addEventListener('pointerenter',e=>{if(e.pointerType==='mouse')m.classList.add('open')});m.addEventListener('pointerleave',()=>m.classList.remove('open'));</script>`;

const ROW_STYLE = '<style>td{padding:8px 12px}.acts{opacity:0}tr:hover .acts{opacity:1}</style>';
const row = (extra = '') => `<tr id="r" ${extra}><td>Order 7 for Acme</td><td class="acts"><button>Edit</button><button aria-label="Delete">🗑</button></td></tr>`;

const PAGES: Record<string, string> = {
  '/link-menu': `${STYLE}${menu('<a href="/products">Products</a>')}<main><h1>Home</h1></main>`,
  '/link-menu-listed': `${STYLE}${menu('<a href="/catalogue">Products</a>')}<main><h1>Home</h1></main>`,
  '/css-button': `${STYLE}${menu('<button>Products</button>')}<main><h1>Home</h1></main>`,
  '/mouse-only': `${STYLE}${menu('<button>Products</button>')}<main><h1>Home</h1></main>${MOUSE_ONLY}`,
  '/plain': '<nav><a href="/alpha">Alpha</a> <a href="/beta">Beta</a></nav><main><h1>Home</h1></main>',
  '/row-css': `${ROW_STYLE}<main><table>${row()}</table></main>`,
  '/row-mouse-only': `${ROW_STYLE}<style>tr:hover .acts{opacity:0}tr.on .acts{opacity:1!important}</style><main><table>${row()}</table></main>
    <script>const r=document.getElementById('r');r.addEventListener('pointerenter',e=>{if(e.pointerType==='mouse')r.classList.add('on')});r.addEventListener('pointerleave',()=>r.classList.remove('on'));</script>`,
  '/row-navigates': `${ROW_STYLE}<main><table>${row(`onclick="location.href='/order'"`)}</table></main>`,
  '/row-navigates-listed': `${ROW_STYLE}<main><table>${row(`onclick="location.href='/order-actions'"`)}</table></main>`,
  '/row-always': `<main><table><tr><td>Order 7</td><td><button>Edit</button></td></tr></table></main>`,
  '/row-never-shown': `<main><table><tr><td>Order 7</td><td><button style="display:none">Undo</button><button>Edit</button></td></tr></table></main>`,
  '/mouse-only-in-main': `${STYLE}<main><nav><ul><li class="menu" id="m"><button>Products</button><ul class="sub"><li><a href="/alpha">Alpha</a></li><li><a href="/beta">Beta</a></li></ul></li></ul></nav><h1>Home</h1></main>${MOUSE_ONLY}`,
  '/order': '<main><h1>Order 7</h1></main>',
  '/order-actions': '<main><h1>Order 7</h1><button>Edit</button><button>Delete</button></main>',
  '/products': '<main><h1>Products</h1><p>Our range.</p></main>',
  '/catalogue': '<main><h1>Products</h1><a href="/alpha">Alpha</a> <a href="/beta">Beta</a></main>'
};

describe('what hovering reveals, by touch (MOB-006)', () => {
  let browser: Browser; let server: http.Server; let base: string;
  beforeAll(async () => {
    browser = await chromium.launch();
    server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(PAGES[req.url ?? ''] ?? '<h1>x</h1>'); });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => { await browser.close(); server.close(); });

  async function judge(path: string) {
    const page = await browser.newPage({ viewport: { width: 1024, height: 700 } });
    try { await page.goto(base + path); return await assertHoverContentReachableByTouch(page, 5000).then(v => ({ ok: v }), (e: Error) => ({ error: e })); }
    finally { await page.close(); }
  }

  it('fails a menu whose trigger link leads to a page that does not offer its links', async () => {
    const r = await judge('/link-menu');
    expect('error' in r && r.error.message).toMatch(/tapping "Products" follows its link to \/products, which does not offer "Alpha", "Beta" either/);
  });

  it('passes the same menu when the page its trigger opens lists the same links', async () => {
    expect(await judge('/link-menu-listed')).toMatchObject({ ok: expect.stringMatching(/1 menu/) });
  });

  it('passes a CSS hover menu, which a tap opens', async () => {
    expect(await judge('/css-button')).toMatchObject({ ok: expect.stringMatching(/1 menu/) });
  });

  it('fails a menu that opens for a mouse pointer only', async () => {
    const r = await judge('/mouse-only');
    expect('error' in r && r.error.name).toBe('OracleError');
    expect('error' in r && r.error.message).toMatch(/does not open what hovering it shows \("Alpha", "Beta"\); the menu responds to a mouse pointer only/);
  });

  it('passes row actions that a CSS hover shows, which a tap also applies (MOB-007)', async () => {
    expect(await judge('/row-css')).toMatchObject({ ok: expect.stringMatching(/1 row\(s\) whose actions appear on hover also show them on a tap/) });
  });

  it('fails row actions shown for a mouse pointer only', async () => {
    const r = await judge('/row-mouse-only');
    expect('error' in r && r.error.name).toBe('OracleError');
    expect('error' in r && r.error.message).toMatch(/tapping the row "Order 7 for Acme" does not show "Edit", "Delete", which appear only while a mouse is over it/);
  });

  it('fails a row whose tap opens a page without the actions, and passes one whose page offers them', async () => {
    const r = await judge('/row-navigates');
    expect('error' in r && r.error.message).toMatch(/tapping the row "Order 7 for Acme" opens \/order, which does not offer "Edit", "Delete"/);
    expect(await judge('/row-navigates-listed')).toMatchObject({ ok: expect.stringMatching(/1 row/) });
  });

  it('does not count a control hover never shows either', async () => {
    expect(await judge('/row-never-shown')).toMatchObject({ ok: 'Nothing on the page is revealed only by hovering.' });
  });

  it('reports a menu inside the main content once, as a menu, not again as a row', async () => {
    const r = await judge('/mouse-only-in-main');
    expect('error' in r && r.error.message).toMatch(/^Something reached by hovering cannot be reached by touch: tapping "Products" does not open/);
  });

  it('does not count actions that are always shown', async () => {
    expect(await judge('/row-always')).toMatchObject({ ok: 'Nothing on the page is revealed only by hovering.' });
  });

  it('says so when nothing hides behind hover', async () => {
    expect(await judge('/plain')).toMatchObject({ ok: 'Nothing on the page is revealed only by hovering.' });
  });
});
