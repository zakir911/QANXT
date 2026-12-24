import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkResetHostPoisoning, FORGED_RESET_HOST } from '../src/checks-logic.mjs';
import { mailCatcher, linksIn } from '../src/inbox.mjs';

/** A Mailpit-shaped mail catcher, and an app that "sends" its reset email into it. */
function mailpit() {
  const store = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = o => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/api/v1/messages') return send({ messages: store.map(m => ({ ID: m.id, To: [{ Address: m.to }], Subject: m.subject, Created: m.at })) });
    const m = /^\/api\/v1\/message\/(.+)$/.exec(u.pathname);
    if (m) { const x = store.find(s => s.id === decodeURIComponent(m[1])); return send({ HTML: x.html, Text: '' }); }
    res.writeHead(404); res.end();
  });
  return { store, server };
}
function app({ trustsForwardedHost, sendsMail = true, sendsOnce = false, copies = 1, linkStatus = 200, lateCopyMs = 0, externalFirst = false, homeLinkAfter = false, store }) {
  let n = 0;
  return (req, res) => {
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
      if (req.method === 'GET' && req.url.startsWith('/reset?')) { res.writeHead(linkStatus, { 'content-type': 'text/html' }); return res.end(linkStatus === 200 ? '<form method=post><input type=password name=p></form>' : 'Not found'); }
      if (req.method === 'GET' && req.url !== '/forgot-password') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<form method=post action=/search><input name=q></form>'); }
      if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<form method=post action=/forgot-password><input type=email name=email required><button>Send link</button></form>'); }
      const to = new URLSearchParams(body).get('email');
      const host = trustsForwardedHost && req.headers['x-forwarded-host'] ? req.headers['x-forwarded-host'] : req.headers.host;
      const mail = () => ({ id: `m${++n}`, to, subject: 'Reset your password', at: new Date().toISOString(),
        html: (externalFirst ? '<a href="https://help.example.org/reset-help">Trouble resetting?</a>' : '')
          + `<p>Click <a href="http://${host}/reset?token=t0k${n}secret">here</a> to reset. <a href="https://help.example.org/">Help</a></p>`
          + (homeLinkAfter ? `<a href="http://${host}/">Home</a>` : '') });
      if (sendsMail && !(sendsOnce && n > 0)) {
        const first = n === 0;
        for (let c = 0; c < copies; c++) store.push(mail());
        // A second copy a moment later, as a retrying mailer sends it.
        if (lateCopyMs > 0 && first) setTimeout(() => store.push(mail()), lateCopyMs);
      }
      res.writeHead(303, { location: '/forgot-password/sent' }); res.end();
    });
  };
}
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
const scanner = () => new SecurityScanner({ profile: 'deep', scope: { enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'], allowActiveTesting: true, authorizationNote: 'A local server started by this test.' } });

async function run(appOptions, { email = 'ana@example.test', inbox = true, earlier = false } = {}) {
  const mail = mailpit(); const mailUrl = await listen(mail.server);
  // A shared test mailbox already holding yesterday's reset for the same person.
  if (earlier) mail.store.push({ id: 'old', to: email, subject: 'Reset your password', at: new Date(Date.now() - 86_400_000).toISOString(), html: '<p>old</p>' });
  const site = http.createServer(app({ ...appOptions, store: mail.store })); const base = await listen(site);
  try {
    return await checkResetHostPoisoning(scanner(), { baseUrl: base, pages: appOptions.pages ?? ['/', '/help', '/forgot-password'], email, inbox: inbox ? mailCatcher(mailUrl) : null, timeoutMs: 1500, settleMs: 300 });
  } finally { site.close(); mail.server.close(); }
}

test('a reset email built from X-Forwarded-Host is reported, with the token elided', async () => {
  const r = await run({ trustsForwardedHost: true });
  assert.deepEqual(r.findings.map(f => f.category), ['ResetLinkHostPoisoning']);
  assert.match(r.findings[0].description, new RegExp(`points at ${FORGED_RESET_HOST.replace(/\./g, '\\.')} \\(http://${FORGED_RESET_HOST.replace(/\./g, '\\.')}/reset\\?token=…\\)`));
  assert.ok(!r.findings[0].description.includes('secret'), 'the reset token itself is not repeated in the finding');
});

test('a reset page is found by its address among many mapped pages, not only within the first twelve', async () => {
  const pages = [...Array.from({ length: 14 }, (_, i) => `/page-${i}`), '/forgot-password'];
  const r = await run({ trustsForwardedHost: true, pages });
  assert.deepEqual(r.findings.map(f => f.category), ['ResetLinkHostPoisoning']);
});

test('the twin that ignores the forwarded host links to itself both times', async () => {
  const r = await run({ trustsForwardedHost: false });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /links to 127\.0\.0\.1:\d+, help\.example\.org whether or not/);
});

test('no mailbox, no email address, or no email arriving: each is named, nothing is claimed', async () => {
  assert.match((await run({ trustsForwardedHost: true }, { inbox: false })).reason, /No test mailbox is configured/);
  assert.match((await run({ trustsForwardedHost: true }, { email: 'ana' })).reason, /no email address/);
  assert.match((await run({ trustsForwardedHost: true, pages: ['/', '/help'] })).reason, /No mapped page carries a password-reset form \(2 looked at\)/);
  const silent = await run({ trustsForwardedHost: true, sendsMail: false });
  assert.match(silent.reason, /No email reached the test mailbox for ana@example\.test within 1\.5s of the reset \(303\)/);
  // The second reset sends nothing: the first email is not read twice as though it answered both.
  const once = await run({ trustsForwardedHost: true, sendsOnce: true });
  assert.equal(once.inconclusive, true);
  assert.match(once.reason, /the forged one produced none/);
});

test('the inbox reads Mailpit and MailHog alike, and links are read from HTML and text', async () => {
  const hog = http.createServer((req, res) => {
    if (req.url.startsWith('/api/v1/')) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ items: [{ ID: 'h1', To: [{ Mailbox: 'ana', Domain: 'example.test' }], Created: new Date().toISOString(),
      Content: { Headers: { Subject: ['Verify'] }, Body: 'Open https://app.test/verify?c=1 now' } }] }));
  });
  const url = await listen(hog);
  try {
    const m = await mailCatcher(url).waitFor({ to: 'ANA@example.test', since: 0, timeoutMs: 500 });
    assert.equal(m.subject, 'Verify');
    assert.deepEqual(linksIn(m.body), ['https://app.test/verify?c=1']);
    assert.equal(await mailCatcher(url).waitFor({ to: 'bob@example.test', since: 0, timeoutMs: 300, pollMs: 100 }), null);
    assert.deepEqual(await mailCatcher(url).messages({ to: 'ana@example.test', since: Date.now() + 60_000 }), [], 'older mail is not read as new');
  } finally { hog.close(); }
  assert.deepEqual(linksIn('<a href="https://a.test/x?a=1&amp;b=2">x</a> <a href="/relative">r</a> mailto:x@y.z'), ['https://a.test/x?a=1&b=2']);
});

/** INT-017: the plain reset is also a delivery test. */
test('one email for one request, and its link answers: both are said, nothing is reported', async () => {
  const r = await run({ trustsForwardedHost: false });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /one email arrived for one request; its link answered 200$/);
});

test('two emails for one reset request are reported, counted before the forged request is sent', async () => {
  const r = await run({ trustsForwardedHost: false, copies: 2 });
  assert.deepEqual(r.findings.map(f => f.category), ['DuplicateNotification']);
  assert.match(r.findings[0].description, /put 2 emails in the test mailbox/);
  assert.equal(r.findings[0].severityFactors.severity, 'Low');
});

test('a reset link that answers 404 is reported, with the token elided, and other hosts\' links are not opened', async () => {
  const r = await run({ trustsForwardedHost: false, linkStatus: 404 });
  assert.deepEqual(r.findings.map(f => f.category), ['BrokenEmailLink']);
  assert.match(r.findings[0].description, /links to http:\/\/127\.0\.0\.1:\d+\/reset\?token=…, which answered 404/);
  assert.ok(!r.findings[0].description.includes('secret'));
  assert.equal(r.findings[0].severityFactors.severity, 'Medium');
  assert.equal(r.findings[0].exchanges.length, 2);
});

test('the delivery findings stand even when the forged reset cannot be compared', async () => {
  const r = await run({ trustsForwardedHost: false, linkStatus: 500, sendsOnce: true });
  assert.deepEqual(r.findings.map(f => f.category), ['BrokenEmailLink']);
  assert.match(r.detail, /the forged one produced none/);
  const clean = await run({ trustsForwardedHost: false, sendsOnce: true });
  assert.equal(clean.inconclusive, true);
  assert.match(clean.reason, /one email arrived for one request; its link answered 200\.$/);
});

test('poisoning and a broken link are both reported from one run', async () => {
  const r = await run({ trustsForwardedHost: true, linkStatus: 404 });
  assert.deepEqual(r.findings.map(f => f.category).sort(), ['BrokenEmailLink', 'ResetLinkHostPoisoning']);
});

test('a copy that arrives a moment after the first is still counted', async () => {
  const r = await run({ trustsForwardedHost: false, lateCopyMs: 100 });
  assert.deepEqual(r.findings.map(f => f.category), ['DuplicateNotification']);
});

test('an earlier email to the same person in a shared mailbox is not a copy of this one', async () => {
  const r = await run({ trustsForwardedHost: false }, { earlier: true });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /one email arrived for one request/);
});

test('the link opened is the application\'s own reset link, not another host\'s or a plain one', async () => {
  const outside = await run({ trustsForwardedHost: false, linkStatus: 404, externalFirst: true });
  assert.deepEqual(outside.findings.map(f => f.category), ['BrokenEmailLink'], 'a help link on another host listed first is not the one opened');
  const home = await run({ trustsForwardedHost: false, linkStatus: 404, homeLinkAfter: true });
  assert.deepEqual(home.findings.map(f => f.category), ['BrokenEmailLink'], 'the reset link is opened rather than a home link beside it');
});
