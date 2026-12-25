import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import type { Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertSocketReconnects } from '../src/execution/site-audits.js';

/** Each page opens a socket to /live and does something different when it closes. */
const script = (onClose: string, extra = '') => `<!doctype html><html lang="en"><title>Live</title><body><h1>Board</h1><p id="s">Live</p><script>
function open(){ const ws = new WebSocket('ws://' + location.host + '/live'); ws.onclose = () => { ${onClose} }; ${extra} }
open();</script></body></html>`;
const PAGES: Record<string, string> = {
  '/resilient': script('setTimeout(open, 500)'),
  '/banner': script("document.getElementById('s').textContent = 'Connection lost. Trying again soon.'"),
  '/polling': script("setInterval(() => fetch('/api/updates'), 300)"),
  '/silent': script(''),
  // Swaps an icon after the drop: a request, but not for data, so it is not a fallback.
  '/icon': script("const i = new Image(); i.src = '/dot.svg?' + Date.now(); document.body.append(i)"),
  '/oneshot': script('', 'setTimeout(() => ws.close(), 300);'),
  '/plain': '<!doctype html><title>P</title><h1>Nothing live</h1>'
};

let server: Server; let base = ''; let pool: BrowserPool; let context: BrowserContext; let page: Page;
const sockets = new Set<Socket>();
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url?.startsWith('/dot.svg')) { res.writeHead(200, { 'content-type': 'image/svg+xml' }); return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>'); }
    if (req.url === '/api/updates') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('[]'); }
    const body = PAGES[req.url ?? ''];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }); res.end(body ?? 'no');
  });
  server.on('upgrade', (req, socket: Socket) => {
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => undefined);
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  const browser = await pool.acquire('chromium');
  context = await browser.newContext(); page = await context.newPage();
}, 60000);
afterAll(async () => { await context?.close(); await pool?.close(); for (const s of sockets) s.destroy(); server?.close(); });

const value = (...paths: string[]) => JSON.stringify({ pages: paths.map(p => base + p), paths: ['/live'] });

describe('API-026: a live connection that drops', () => {
  test('a page that reconnects passes and says how soon', async () => {
    await expect(assertSocketReconnects(page, value('/resilient'), 4000)).resolves.toMatch(/^After the live connection to \/live on \/resilient was closed by the server, the page opened a new one \d+\.\d s later\.$/);
  });

  test('a page that tells the person, or falls back to fetching, passes', async () => {
    await expect(assertSocketReconnects(page, value('/banner'), 4000)).resolves.toBe('After the live connection to /live on /banner was closed by the server, the page told the person: "Connection lost".');
    await expect(assertSocketReconnects(page, value('/polling'), 4000)).resolves.toMatch(/the page did not reopen it but went on fetching from the server \(\d+ requests?\)\.$/);
  });

  test('a page that does none of these fails', async () => {
    const r = await assertSocketReconnects(page, value('/silent'), 3000).catch(e => e);
    expect(r).toBeInstanceOf(OracleError);
    await expect(assertSocketReconnects(page, value('/icon'), 3000)).rejects.toThrow(OracleError);
    expect(r.message).toBe('After the live connection to /live on /silent was closed by the server (1012, a restart), the page opened no new connection, made no request and said nothing for 3 s. It goes on showing what it last received as if it were current.');
  });

  test('a socket the page closes by itself, or no socket at all, is passed over', async () => {
    const r = await assertSocketReconnects(page, value('/plain', '/oneshot'), 3000).catch(e => e);
    expect(r).toBeInstanceOf(InconclusiveError);
    expect(r.message).toBe('Not evaluated: none of the 2 pages visited kept a connection open to /live for two seconds, so a live connection to drop was not found.');
    await expect(assertSocketReconnects(page, value('/plain', '/resilient'), 4000)).resolves.toMatch(/on \/resilient was closed/);
    await expect(assertSocketReconnects(page, JSON.stringify({ pages: [], paths: [] }))).rejects.toThrow(InconclusiveError);
  });
});
