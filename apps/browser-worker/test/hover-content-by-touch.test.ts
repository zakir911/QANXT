import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { chromium, type Browser } from 'playwright';
import { assertHoverContentReachableByTouch } from '../src/execution/touch-oracle.js';

const STYLE = '<style>.menu{position:relative;display:inline-block}.sub{display:none}.menu:hover .sub,.menu.open .sub{display:block}</style>';
const menu = (trigger: string) => `<nav><div class="menu" id="m">${trigger}<ul class="sub"><li><a href="/alpha">Alpha</a></li><li><a href="/beta">Beta</a></li></ul></div></nav>`;
const MOUSE_ONLY = `<style>.menu:hover .sub{display:none}.menu.open .sub{display:block!important}</style><script>const m=document.getElementById('m');
  m.addEventListener('pointerenter',e=>{if(e.pointerType==='mouse')m.classList.add('open')});m.addEventListener('pointerleave',()=>m.classList.remove('open'));</script>`;

const PAGES: Record<string, string> = {
  '/link-menu': `${STYLE}${menu('<a href="/products">Products</a>')}<main><h1>Home</h1></main>`,
  '/link-menu-listed': `${STYLE}${menu('<a href="/catalogue">Products</a>')}<main><h1>Home</h1></main>`,
  '/css-button': `${STYLE}${menu('<button>Products</button>')}<main><h1>Home</h1></main>`,
  '/mouse-only': `${STYLE}${menu('<button>Products</button>')}<main><h1>Home</h1></main>${MOUSE_ONLY}`,
  '/plain': '<nav><a href="/alpha">Alpha</a> <a href="/beta">Beta</a></nav><main><h1>Home</h1></main>',
  '/products': '<main><h1>Products</h1><p>Our range.</p></main>',
  '/catalogue': '<main><h1>Products</h1><a href="/alpha">Alpha</a> <a href="/beta">Beta</a></main>'
};

describe('what hovering reveals, by touch (MOB-006)', () => {
  let browser: Browser; let server: http.Server; let base: string;
  beforeAll(async () => {
    browser = await chromium.launch();
    server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGES[req.url ?? ''] ?? '<h1>x</h1>'); });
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

  it('says so when nothing hides behind hover', async () => {
    expect(await judge('/plain')).toMatchObject({ ok: 'Nothing on the page is revealed only by hovering.' });
  });
});
