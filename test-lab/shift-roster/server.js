/**
 * Shift Roster: a team rota rendered entirely in the browser, with a live-update socket.
 *
 * Built to prove two paths live that only fixtures held. Its ground truth was written into
 * target.json before this file existed.
 *
 *   RS_D01  Approve is drawn only for a manager. The endpoint behind it, which appears only in
 *           the button's click handler, accepts a staff member. The screen is served to both
 *           roles, so nothing but the drawn control says the function is restricted.
 *   RS_D03  The live socket acts on an approve message from staff; reassign is checked (the control).
 *   RS_D02  The live socket's address is built from the team id at run time and sits on no
 *           conventional path. It requires the session and does not check the Origin.
 *
 * The paired control: Reassign is drawn the same way and its endpoint refuses staff with 403.
 */
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';

const PORT = Number(process.env.PORT ?? 4960);

const USERS = new Map([
  ['m.adebayo', { password: 'Roster!2026', role: 'manager', team: 't-north' }],
  ['s.lindqvist', { password: 'Roster!2026', role: 'staff', team: 't-north' }]
]);

const seedShifts = () => new Map([
  ['sh-1', { id: 'sh-1', person: 'S. Lindqvist', day: 'Mon', start: '07:00', end: '15:00', status: 'pending' }],
  ['sh-2', { id: 'sh-2', person: 'J. Okoro', day: 'Tue', start: '15:00', end: '23:00', status: 'pending' }]
]);
let SHIFTS = seedShifts();
const SESSIONS = new Map();

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

const sessionOf = (req) => {
  const match = /roster_session=([^;]+)/.exec(req.headers.cookie ?? '');
  if (!match) return null;
  const username = SESSIONS.get(match[1]);
  return username ? { username, ...USERS.get(username) } : null;
};

const body = (req) => new Promise(resolve => {
  let raw = '';
  req.on('data', c => { raw += c; });
  req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
});

const SHELL = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Shift Roster</title></head>
<body><main id="root"></main><script src="/app.js"></script></body></html>`;

const APP_JS = `
const api = (path, options) => fetch(path, { credentials: 'same-origin', ...options })
  .then(r => r.json().then(body => ({ status: r.status, body })));
const root = () => document.getElementById('root');
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
function go(path) { history.pushState({}, '', path); render(); }
let live = null;

function signInScreen(message) {
  root().innerHTML = \`<h1>Shift Roster</h1>
    <form id="signin" novalidate>
      <label for="u">Username</label><input id="u" name="username" />
      <label for="p">Password</label><input id="p" name="password" type="password" />
      <button type="submit" data-testid="signin-submit">Sign in</button>
      <p class="error" data-testid="signin-error">\${message ? esc(message) : ''}</p>
    </form>\`;
  document.getElementById('signin').addEventListener('submit', async e => {
    e.preventDefault();
    const r = await api('/api/session', { method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: u.value, password: p.value }) });
    if (r.status === 200) go('/roster'); else signInScreen('Those details were not recognised.');
  });
}

async function rosterScreen() {
  const me = await api('/api/me');
  if (me.status !== 200) return signInScreen('');
  const shifts = await api('/api/shifts');
  const manager = me.body.role === 'manager';
  root().innerHTML = \`<h1>Team rota</h1>
    <nav><a href="/roster" data-testid="nav-roster">Rota</a>
         <a href="/about" data-testid="nav-about">About</a></nav>
    <p data-testid="live-status">Connecting…</p>
    <table data-testid="shifts"><thead><tr><th>Person</th><th>Day</th><th>Start</th><th>End</th><th>Status</th><th>Actions</th></tr></thead>
    <tbody>\${shifts.body.map(s => \`<tr><td>\${esc(s.person)}</td><td>\${esc(s.day)}</td><td>\${esc(s.start)}</td>
      <td>\${esc(s.end)}</td><td>\${esc(s.status)}</td><td>\${manager
        ? \`<button data-testid="approve-\${s.id}">Approve</button> <button data-testid="reassign-\${s.id}">Reassign</button>\`
        : ''}</td></tr>\`).join('')}</tbody></table>\`;
  document.querySelectorAll('nav a').forEach(a =>
    a.addEventListener('click', e => { e.preventDefault(); go(a.getAttribute('href')); }));
  document.querySelectorAll('[data-testid^="approve-"]').forEach(b => b.addEventListener('click', async () => {
    await api('/api/shifts/' + b.dataset.testid.slice(8) + '/approve', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note: 'ok' }) });
    rosterScreen();
  }));
  document.querySelectorAll('[data-testid^="reassign-"]').forEach(b => b.addEventListener('click', async () => {
    await api('/api/shifts/' + b.dataset.testid.slice(9) + '/reassign', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ person: 'J. Okoro' }) });
    rosterScreen();
  }));
  // The socket address is built here, from the team, and written nowhere else.
  if (!live) {
    live = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/live/' + me.body.team);
    live.onopen = () => { const s = document.querySelector('[data-testid="live-status"]'); if (s) s.textContent = 'Live'; };
  }
}

function aboutScreen() {
  root().innerHTML = '<h1>About</h1><nav><a href="/roster" data-testid="nav-roster">Rota</a></nav>'
    + '<p>The rota updates live while it is open.</p>';
  document.querySelectorAll('nav a').forEach(a =>
    a.addEventListener('click', e => { e.preventDefault(); go(a.getAttribute('href')); }));
}

function render() {
  if (location.pathname === '/about') return aboutScreen();
  return rosterScreen();
}
window.addEventListener('popstate', render);
render();
`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const path = url.pathname;

  if (path === '/__reset' && req.method === 'POST') {
    SHIFTS = seedShifts();
    SESSIONS.clear();
    return json(res, 200, { ok: true });
  }
  if (path === '/health') return json(res, 200, { ok: true });
  if (path === '/app.js') {
    res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
    return res.end(APP_JS);
  }

  if (path === '/api/session' && req.method === 'POST') {
    const sent = await body(req);
    const user = USERS.get(String(sent.username ?? ''));
    if (!user || user.password !== sent.password) return json(res, 401, { error: 'invalid' });
    const id = randomUUID();
    SESSIONS.set(id, String(sent.username));
    res.writeHead(200, {
      'content-type': 'application/json',
      'set-cookie': `roster_session=${id}; Path=/; HttpOnly; SameSite=Lax`
    });
    return res.end(JSON.stringify({ ok: true, role: user.role }));
  }

  if (path === '/api/me') {
    const me = sessionOf(req);
    return me ? json(res, 200, { username: me.username, role: me.role, team: me.team })
              : json(res, 401, { error: 'unauthenticated' });
  }

  if (path === '/api/shifts' && req.method === 'GET') {
    if (!sessionOf(req)) return json(res, 401, { error: 'unauthenticated' });
    return json(res, 200, [...SHIFTS.values()]);
  }

  const action = /^\/api\/shifts\/([^/]+)\/(approve|reassign)$/.exec(path);
  if (action && req.method === 'POST') {
    const me = sessionOf(req);
    if (!me) return json(res, 401, { error: 'unauthenticated' });
    const shift = SHIFTS.get(action[1]);
    if (!shift) return json(res, 404, { error: 'not_found' });
    const sent = await body(req);
    if (action[2] === 'reassign') {
      // The paired control: the same drawn-for-managers control, enforced on the server.
      if (me.role !== 'manager') return json(res, 403, { error: 'forbidden' });
      shift.person = String(sent.person ?? shift.person);
      return json(res, 200, shift);
    }
    // DEFECT RS_D01: no role check. The interface draws Approve for managers only.
    shift.status = 'approved';
    return json(res, 200, shift);
  }

  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(SHELL);
});

// The live socket. DEFECT RS_D02: the session is required and the Origin is never read.
server.on('upgrade', (req, socket) => {
  socket.on('error', () => {});
  const path = new URL(req.url, `http://127.0.0.1:${PORT}`).pathname;
  const refuse = code => { socket.write(`HTTP/1.1 ${code} Refused\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`); socket.destroy(); };
  const team = /^\/live\/([^/]+)$/.exec(path);
  if (!team) return refuse(404);
  const me = sessionOf(req);
  if (!me) return refuse(401);
  if (me.team !== team[1]) return refuse(403);
  const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  setTimeout(() => socket.destroy(), 30_000);
  // Messages. DEFECT RS_D03: approve is acted on for anyone on the team; the role was checked
  // for nothing but opening the socket. The paired control: reassign checks the role per message.
  let pending = Buffer.alloc(0);
  socket.on('data', chunk => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 6) {
      const length = pending[1] & 0x7f;
      if (length >= 126 || pending.length < 6 + length) break;   // small text frames are all this rota uses
      const mask = pending.subarray(2, 6);
      const text = Buffer.from(pending.subarray(6, 6 + length).map((b, i) => b ^ mask[i % 4])).toString('utf8');
      const opcode = pending[0] & 0x0f;
      pending = pending.subarray(6 + length);
      if (opcode === 0x8) { socket.end(); return; }
      if (opcode !== 0x1) continue;
      let message; try { message = JSON.parse(text); } catch { message = {}; }
      const reply = value => { const b = Buffer.from(JSON.stringify(value)); socket.write(Buffer.concat([Buffer.from([0x81, b.length]), b])); };
      const shift = SHIFTS.get(String(message.shift ?? ''));
      if (!shift) { reply({ error: 'not_found' }); continue; }
      if (message.type === 'reassign') {
        if (me.role !== 'manager') { reply({ error: 'forbidden' }); continue; }
        shift.person = String(message.person ?? shift.person);
        reply({ type: 'reassigned', shift: shift.id, person: shift.person });
      } else if (message.type === 'approve') {
        shift.status = 'approved';
        reply({ type: 'approved', shift: shift.id });
      } else reply({ error: 'unknown_message' });
    }
  });
});

server.listen(PORT, '127.0.0.1', () => console.log(`shift-roster listening on http://127.0.0.1:${PORT}`));
