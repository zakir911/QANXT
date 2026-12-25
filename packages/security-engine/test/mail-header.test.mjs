import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkMailHeaderInjection } from '../src/checks-logic.mjs';
import { mailCatcher } from '../src/inbox.mjs';

/** A Mailpit-shaped catcher that keeps To and Bcc apart, as Mailpit does. */
function mailpit() {
  const store = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = o => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/api/v1/messages') return send({ messages: store.map(m => ({ ID: m.id, To: m.to.map(Address => ({ Address })), Bcc: m.bcc.map(Address => ({ Address })), Subject: m.subject, Created: m.at })) });
    const m = /^\/api\/v1\/message\/(.+)$/.exec(u.pathname);
    if (m) { const x = store.find(s => s.id === decodeURIComponent(m[1])); return send({ HTML: '', Text: x.text }); }
    res.writeHead(404); res.end();
  });
  return { store, server };
}

/**
 * A contact form whose mailer builds headers by joining strings.
 *   joins    — the address goes into a Reply-To line as typed, so a line break starts a new header (the flaw)
 *   strips   — line breaks are removed before the header is written
 *   refuses  — an address with a line break is answered 400
 *   silent   — the form answers 200 and sends nothing
 */
function app(mode, store) {
  let n = 0;
  return (req, res) => {
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const html = (b, status = 200) => { res.writeHead(status, { 'content-type': 'text/html' }); res.end(b); };
      // A sign-in under a 'help' address: it has an email field and sends no mail, and must not be chosen.
      if (u.pathname === '/help') return html('<form method=post action=/help><input type=email name=email><input type=password name=password><button>Sign in</button></form>');
      if (u.pathname === '/contact' && req.method === 'GET') return html('<h1>Contact us</h1><form method=post action=/contact><input type=email name=email required><textarea name=message></textarea><button>Send</button></form>');
      if (u.pathname === '/contact') {
        const f = new URLSearchParams(body);
        let email = f.get('email') ?? '';
        if (/[\r\n]/.test(email) && mode === 'refuses') return html('That is not an email address', 400);
        if (mode === 'strips') email = email.replace(/[\r\n]+/g, ' ');
        if (mode !== 'silent') {
          const headers = `To: support@shop.test\r\nReply-To: ${email}\r\nSubject: New enquiry`;
          const bcc = headers.split('\r\n').filter(l => /^Bcc:/i.test(l)).map(l => l.slice(4).trim());
          store.push({ id: `m${++n}`, to: ['support@shop.test'], bcc, subject: 'New enquiry', at: new Date().toISOString(), text: `${headers}\n\n${f.get('message')}` });
        }
        return html('<p>Thanks, we will be in touch.</p>');
      }
      html('<h1>Shop</h1>');
    });
  };
}
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
const scanner = () => new SecurityScanner({ profile: 'deep', scope: { enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'], allowActiveTesting: true, authorizationNote: 'A local server started by this test.' } });
async function run(mode, overrides = {}) {
  const mail = mailpit(); const site = http.createServer(app(mode, mail.store));
  const [inboxUrl, base] = [await listen(mail.server), await listen(site)];
  try { return await checkMailHeaderInjection(scanner(), { baseUrl: base, pages: ['/', '/help', '/contact'], inbox: mailCatcher(inboxUrl), timeoutMs: 1500, ...overrides }); }
  finally { site.close(); mail.server.close(); }
}

test('a line break in the address that adds a Bcc recipient is reported', async () => {
  const r = await run('joins');
  assert.equal(r.findings.length, 1);
  const [f] = r.findings;
  assert.equal(f.category, 'MailHeaderInjection');
  assert.equal(f.endpoint, '/contact');
  assert.match(f.description, /^The form on \/contact was sent with its address followed by a line break and "Bcc: qanxt-bcc-\w+@example\.test"\. A message reached qanxt-bcc-\w+@example\.test \("New enquiry"\)/);
});

test('a mailer that strips line breaks, or a form that refuses them, passes', async () => {
  assert.match((await run('strips')).detail, /^A plain address on \/contact produced a message in the test mailbox; the same address followed by a line break and a Bcc header was sent \(answered 200\) and no message reached the injected address/);
  assert.match((await run('refuses')).detail, /a Bcc header was refused \(answered 400\) and no message reached/);
});

test('a form whose mail never reaches the mailbox, no form, or no mailbox is not evaluated', async () => {
  assert.match((await run('silent')).reason, /^The form on \/contact sent with qanxt-mail-\w+@example\.test \(answered 200\) put no message mentioning it in the test mailbox/);
  assert.match((await run('joins', { pages: ['/'] })).reason, /No mapped page carries a contact or password-reset form/);
  assert.match((await run('joins', { inbox: null })).reason, /No test mailbox is configured/);
});

test('the inbox lists copies among a message\'s recipients, for Mailpit and MailHog', async () => {
  const mail = mailpit();
  mail.store.push({ id: 'm1', to: ['a@example.test'], bcc: ['b@example.test'], subject: 's', at: new Date().toISOString(), text: '' });
  const url = await listen(mail.server);
  try {
    const [m] = await mailCatcher(url).messages();
    assert.deepEqual(m.to, ['a@example.test']);
    assert.deepEqual(m.recipients, ['a@example.test', 'b@example.test']);
  } finally { mail.server.close(); }
  const hog = http.createServer((req, res) => {
    if (req.url.startsWith('/api/v1/')) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ items: [{ ID: 'h1', To: [{ Mailbox: 'a', Domain: 'example.test' }], Raw: { To: ['a@example.test', 'b@example.test'] }, Created: new Date().toISOString(), Content: { Headers: { Subject: ['s'] }, Body: '' } }] }));
  });
  const hogUrl = await listen(hog);
  try { assert.deepEqual((await mailCatcher(hogUrl).messages())[0].recipients, ['a@example.test', 'b@example.test']); } finally { hog.close(); }
});
