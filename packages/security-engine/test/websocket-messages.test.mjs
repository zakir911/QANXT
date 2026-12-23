import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { SecurityScanner } from '../src/engine.mjs';
import { checkSocketMessageRights, readFrames, textFrame, socketRefused } from '../src/checks-websocket.mjs';

/** A server frame: unmasked text, or a close with a code. */
const serverFrame = (text, opcode = 0x1) => {
  const payload = Buffer.from(text);
  const head = payload.length < 126 ? Buffer.from([0x80 | opcode, payload.length]) : Buffer.from([0x80 | opcode, 126, payload.length >> 8, payload.length & 0xff]);
  return Buffer.concat([head, payload]);
};
const closeFrame = code => { const b = Buffer.alloc(2); b.writeUInt16BE(code); return Buffer.concat([Buffer.from([0x88, 2]), b]); };

/**
 * A rota socket. Sessions: `sid=mgr` is a manager, `sid=staff` is staff. `approve` is the stated
 * manager-only message. Behaviours: 'trusts' approves for anyone (the defect), 'refuses' answers
 * staff with an error, 'closes' closes the socket on staff, 'silent' says nothing to staff,
 * 'refusesAll' refuses even the manager.
 */
function rota(behaviour) {
  const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  server.on('upgrade', (req, socket) => {
    socket.on('error', () => {});
    const who = /sid=(\w+)/.exec(req.headers.cookie ?? '')?.[1];
    if (!who) { socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); return; }
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on('data', chunk => {
      for (const frame of readFrames(chunk)) {
        if (frame.type !== 'text') continue;
        const message = JSON.parse(frame.text);
        const manager = who === 'mgr';
        if (behaviour === 'refusesAll' || (!manager && behaviour === 'refuses')) socket.write(serverFrame(JSON.stringify({ error: 'forbidden' })));
        else if (!manager && behaviour === 'closes') { socket.write(closeFrame(1008)); socket.end(); }
        else if (!manager && behaviour === 'silent') { /* nothing */ }
        else socket.write(serverFrame(JSON.stringify({ type: 'approved', shift: message.shift, by: who, padding: 'x'.repeat(130) })));
      }
    });
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}
const scanner = () => new SecurityScanner({ profile: 'deep', scope: { enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'], allowActiveTesting: true, authorizationNote: 'A local server started by this test.' } });
const rule = { path: '/live/t-1', message: '{"type":"approve","shift":"s-1"}', role: 'admin' };
const identities = [
  { label: 'staff lindqvist', role: 'owner', cookie: 'sid=staff', headers: { cookie: 'sid=staff' } },
  { label: 'manager adebayo', role: 'admin', cookie: 'sid=mgr', headers: { cookie: 'sid=mgr' } }
];
async function run(behaviour, options = {}) {
  const server = await rota(behaviour);
  try { return await checkSocketMessageRights(scanner(), { baseUrl: `http://127.0.0.1:${server.address().port}`, rules: [rule], identities, ...options }); }
  finally { server.close(); }
}

test('a manager-only message accepted from staff is reported, with both answers', async () => {
  const r = await run('trusts');
  assert.deepEqual(r.findings.map(f => f.category), ['SocketMessageWithoutRight']);
  assert.match(r.findings[0].description, /Sent as manager adebayo, it was answered \{"type":"approved".*Sent as staff lindqvist, who does not hold admin/);
  assert.equal(r.findings[0].observedAsRole, 'staff lindqvist');
});

test('the twin that answers staff with an error is sound', async () => {
  const r = await run('refuses');
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /staff lindqvist was refused \(it answered \{"error":"forbidden"\}\) and manager adebayo was answered/);
});

test('the other account is one without the role, not merely a second account', async () => {
  // Two managers and a member of staff: the second manager is answered as the first was, which
  // proves nothing about the rule. The staff member is the one to ask.
  const two = [identities[1], { label: 'manager okoro', role: 'admin', cookie: 'sid=mgr', headers: { cookie: 'sid=mgr' } }, identities[0]];
  const r = await run('refuses', { identities: two });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /staff lindqvist was refused/);
});

test('closing the socket, or saying nothing, is a refusal and not a finding', async () => {
  assert.match((await run('closes')).detail, /socket was closed \(1008\)/);
  assert.match((await run('silent')).detail, /nothing came back/);
});

test('a refused control proves nothing: the message or address may simply be wrong', async () => {
  const r = await run('refusesAll');
  assert.equal(r.inconclusive, true);
  assert.match(r.reason, /sent as manager adebayo \(admin\), it answered \{"error":"forbidden"\}, so a refusal for anyone else proves nothing/);
});

test('nothing stated, or no account on one side of the role, is named and not asked', async () => {
  assert.match((await run('trusts', { rules: [] })).reason, /No socket message is stated/);
  const r = await run('trusts', { identities: [identities[1]] });
  assert.match(r.reason, /needs one account with the role admin and one without/);
});

test('frames: masked client frames round-trip, long server frames and close codes are read', () => {
  assert.deepEqual(readFrames(textFrame('héllo')), [{ type: 'text', text: 'héllo' }]);
  const long = 'y'.repeat(300);
  assert.deepEqual(readFrames(Buffer.concat([serverFrame(long), closeFrame(1000)])),
    [{ type: 'text', text: long }, { type: 'close', code: 1000, text: '' }]);
  assert.equal(socketRefused({ status: 101, replies: ['{"type":"approved"}'], closed: 1000 }), null);
  assert.match(socketRefused({ status: 101, replies: ['{"ok":false}'], closed: null }), /ok":false/);
  assert.match(socketRefused({ status: 401, replies: [], closed: null }), /would not open/);
  assert.equal(socketRefused({ status: 101, replies: ['Permissions updated for rota'], closed: null }) !== null, true, 'a word list errs towards refusal');
});
