import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkSessionLimits } from '../src/checks-logic.mjs';

/**
 * Sessions with a server-side clock the test moves, so a fifteen-minute limit is tested without
 * waiting fifteen minutes: the check's sleep advances the clock instead.
 */
function app({ idle = null, absolute = null }) {
  const clock = { now: 0 };
  const sessions = new Map(); let n = 0;
  const handler = (req, res) => {
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const html = (b, status = 200, headers = {}) => { res.writeHead(status, { 'content-type': 'text/html', ...headers }); res.end(b); };
      if (u.pathname === '/login' && req.method === 'GET') return html('<form method=post action=/login><input name=username><input type=password name=password></form>');
      if (u.pathname === '/login') {
        const f = new URLSearchParams(body);
        if (f.get('password') !== 'lab-password') return html('no', 401);
        const id = `s${++n}`; sessions.set(id, { born: clock.now, seen: clock.now });
        return html('', 302, { location: '/home', 'set-cookie': `sid=${id}; Path=/; HttpOnly` });
      }
      if (u.pathname === '/about') return html('<h1>About</h1>');
      const s = sessions.get(/sid=(\w+)/.exec(req.headers.cookie ?? '')?.[1]);
      const alive = s && (idle === null || clock.now - s.seen <= idle) && (absolute === null || clock.now - s.born <= absolute);
      if (!alive) return html('', 302, { location: '/login' });
      s.seen = clock.now;
      html('<h1>Your account</h1>');
    });
  };
  return { clock, handler };
}
function serve(handler) {
  return new Promise(resolve => { const server = http.createServer(handler); server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })); });
}
const scanner = () => new SecurityScanner({ profile: 'deep', scope: { enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'], allowActiveTesting: true, authorizationNote: 'A local server started by this test.' } });
async function run(appOptions, stated, witness = '/home') {
  const a = app(appOptions); const lab = await serve(a.handler);
  const slept = [];
  try {
    const r = await checkSessionLimits(scanner(), { baseUrl: lab.base, username: 'ana', password: 'lab-password', witness, ...stated,
      sleep: async ms => { slept.push(ms); a.clock.now += ms / 1000; } });
    return { r, slept };
  } finally { lab.server.close(); }
}

test('a session that never expires outlives a stated 15-minute idle limit', async () => {
  const { r, slept } = await run({}, { idleSeconds: 900 });
  assert.deepEqual(r.findings.map(f => f.category), ['SessionOutlivesStatedLimit']);
  assert.match(r.findings[0].description, /ends after 15m idle\. .* left alone for 16m, and was served it again \(200\)/);
  assert.deepEqual(slept, [960_000]);
});

test('the twin with a 15-minute idle expiry is refused after 16 minutes', async () => {
  const { r } = await run({ idle: 900 }, { idleSeconds: 900 });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /after 16m idle the session was refused \(302\)/);
});

test('an idle limit longer than the stated one is a finding, a shorter one is not', async () => {
  assert.equal((await run({ idle: 1200 }, { idleSeconds: 900 })).r.findings.length, 1);
  assert.equal((await run({ idle: 600 }, { idleSeconds: 900 })).r.findings.length, 0);
});

test('a session kept active past its stated lifetime is a finding, and activity is what kept it', async () => {
  const { r, slept } = await run({ idle: 300 }, { idleSeconds: 300, absoluteSeconds: 1200 });
  assert.deepEqual(r.findings.map(f => f.title), ['A session in use outlives its stated lifetime']);
  assert.ok(slept.slice(1).every(ms => ms <= 150_000), 'reads come more often than the idle limit');
});

test('the twin that ends a session at its lifetime, however active, is sound', async () => {
  const { r } = await run({ idle: 300, absolute: 1200 }, { idleSeconds: 300, absoluteSeconds: 1200 });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /the active session ended after 21m, within the stated 20m and margin/);
});

test('nothing stated is not asked; a limit longer than a scan waits is named; a public page proves nothing', async () => {
  assert.match((await run({}, {})).r.reason, /No session limit is stated/);
  const long = await run({}, { absoluteSeconds: 8 * 3600 });
  assert.equal(long.r.inconclusive, true);
  assert.match(long.r.reason, /lifetime of 8h is longer than a scan waits/);
  assert.deepEqual(long.slept, []);
  const pub = await run({}, { idleSeconds: 900 }, '/about');
  assert.match(pub.r.reason, /served to a visitor too/);
});

test('an idle limit longer than a scan waits is named and not slept through', async () => {
  const { r, slept } = await run({}, { idleSeconds: 3600 });
  assert.equal(r.inconclusive, true);
  assert.match(r.reason, /idle limit of 1h is longer than a scan waits/);
  assert.deepEqual(slept, []);
});
