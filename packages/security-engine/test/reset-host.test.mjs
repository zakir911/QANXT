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
function app({ trustsForwardedHost, sendsMail = true, sendsOnce = false, copies = 1, linkStatus = 200, lateCopyMs = 0, externalFirst = false, homeLinkAfter = false, store,
  accounts = null, keepsOld = false, ignoresReset = false, storesWrong = false, noResetForm = false, restoreFails = false, confirmsOnPage = false, restoreIgnored = false, mailDelayMs = 0 }) {
  let n = 0;
  let resets = 0;
  const also = {};
  const spent = new Set();
  return (req, res) => {
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
      // FUN-056: an application with accounts, a sign-in form and a reset page that sets a password.
      if (accounts) {
        const html = (s, status = 200, headers = {}) => { res.writeHead(status, { 'content-type': 'text/html', ...headers }); res.end(s); };
        const u = new URL(req.url, 'http://x');
        if (u.pathname === '/login' && req.method === 'GET') return html('<form method=post action=/login><input name=username><input type=password name=password><button>Sign in</button></form>');
        if (u.pathname === '/login' && req.method === 'POST') {
          const f = new URLSearchParams(body);
          if (accounts[f.get('username')] !== f.get('password') && also[f.get('username')] !== f.get('password')) return html('<p>Wrong</p><form method=post action=/login><input name=username><input type=password name=password></form>', 401);
          return html('', 302, { location: '/home', 'set-cookie': 'sid=s1; HttpOnly; Path=/' });
        }
        if (u.pathname === '/reset' && req.method === 'GET' && linkStatus === 200) return html(noResetForm ? '<p>Check your email.</p>'
          : `<form method=post action=/reset><input type=hidden name=token value="${u.searchParams.get('token')}"><input type=password name=password><input type=password name=confirm><button>Set password</button></form>`);
        if (u.pathname === '/reset' && req.method === 'POST') {
          const f = new URLSearchParams(body);
          const who = Object.keys(accounts)[0];
          resets++;
          if (f.get('password') !== f.get('confirm') || !/^t0k\d+secret$/.test(f.get('token') ?? '')) return html('<p>Invalid</p>', 400);
          // A token works once, as it should.
          if (spent.has(f.get('token'))) return html('<p>That link has already been used.</p>', 400);
          spent.add(f.get('token'));
          if (restoreFails && resets > 1) return html('<p>That link has expired.</p>', 400);
          if (restoreIgnored && resets > 1) return html('', 303, { location: '/login' });
          if (!ignoresReset) {
            if (keepsOld && also[who] === undefined) also[who] = accounts[who];
            accounts[who] = storesWrong ? `${f.get('password')}x` : f.get('password');
          }
          return confirmsOnPage ? html('<h1>Your password has been changed</h1>') : html('', 303, { location: '/login' });
        }
      }
      if (req.method === 'GET' && req.url.startsWith('/reset?')) { res.writeHead(linkStatus, { 'content-type': 'text/html' }); return res.end(linkStatus === 200 ? '<form method=post><input type=password name=p></form>' : 'Not found'); }
      if (req.method === 'GET' && req.url !== '/forgot-password') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<form method=post action=/search><input name=q></form>'); }
      if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<form method=post action=/forgot-password><input type=email name=email required><button>Send link</button></form>'); }
      // Only the reset form sends mail: a sign-in's fallback probes post elsewhere and are not resets.
      if (accounts && new URL(req.url, 'http://x').pathname !== '/forgot-password') { res.writeHead(404); return res.end(); }
      const to = new URLSearchParams(body).get('email');
      const host = trustsForwardedHost && req.headers['x-forwarded-host'] ? req.headers['x-forwarded-host'] : req.headers.host;
      const mail = () => ({ id: `m${++n}`, to, subject: 'Reset your password', at: new Date().toISOString(),
        html: (externalFirst ? '<a href="https://help.example.org/reset-help">Trouble resetting?</a>' : '')
          + `<p>Click <a href="http://${host}/reset?token=t0k${n}secret">here</a> to reset. <a href="https://help.example.org/">Help</a></p>`
          + (homeLinkAfter ? `<a href="http://${host}/">Home</a>` : '') });
      if (sendsMail && !(sendsOnce && n > 0)) {
        const first = n === 0;
        for (let c = 0; c < copies; c++) { const m = mail(); if (mailDelayMs > 0) setTimeout(() => store.push(m), mailDelayMs); else store.push(m); }
        // A second copy a moment later, as a retrying mailer sends it.
        if (lateCopyMs > 0 && first) setTimeout(() => store.push(mail()), lateCopyMs);
      }
      res.writeHead(303, { location: '/forgot-password/sent' }); res.end();
    });
  };
}
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
const scanner = (destructive = false) => new SecurityScanner({ profile: 'deep', ...(destructive ? { context: { callerMayRunDestructiveScans: true } } : {}),
  scope: { enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'], allowActiveTesting: true, allowDestructiveTesting: destructive, authorizationNote: 'A local server started by this test.' } });

async function run(appOptions, { email = 'ana@example.test', inbox = true, earlier = false, password = null, destructive = Boolean(password) } = {}) {
  const mail = mailpit(); const mailUrl = await listen(mail.server);
  // A shared test mailbox already holding yesterday's reset for the same person.
  if (earlier) mail.store.push({ id: 'old', to: email, subject: 'Reset your password', at: new Date(Date.now() - 86_400_000).toISOString(), html: '<p>old</p>' });
  const site = http.createServer(app({ ...appOptions, store: mail.store })); const base = await listen(site);
  try {
    return await checkResetHostPoisoning(scanner(destructive), { baseUrl: base, pages: appOptions.pages ?? ['/', '/help', '/forgot-password'], email, inbox: inbox ? mailCatcher(mailUrl) : null, timeoutMs: 1500, settleMs: 300, password });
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

/** FUN-056: the reset finished end to end through its email link, and the original put back. */
const withAccount = extra => { const accounts = { 'ana@example.test': 'lab-password' }; return { opts: { trustsForwardedHost: false, accounts, ...extra }, accounts }; };

test('a reset that replaces the password is said, and the original is put back through a second reset', async () => {
  // A second link on the application's own host, after the reset link: the reset link is the one followed.
  const { opts, accounts } = withAccount({ homeLinkAfter: true });
  const r = await run(opts, { password: 'lab-password' });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail ?? JSON.stringify(r), /the reset set a new password, which signs in, and the old one no longer does; the original password was put back through a second reset and signs in/);
  assert.equal(accounts['ana@example.test'], 'lab-password', 'the account ends as it began');
});

test('an old password that still signs in after a reset is reported, and the original is put back', async () => {
  const { opts, accounts } = withAccount({ keepsOld: true });
  const r = await run(opts, { password: 'lab-password' });
  assert.deepEqual(r.findings.map(f => f.category), ['OldPasswordStillAccepted']);
  assert.match(r.findings[0].description, /set through the link in the reset email \(.+\)\. Signing in with the previous password then succeeded, and so did the new one\./);
  assert.equal(r.findings[0].severityFactors.severity, 'High');
  assert.match(r.findings[0].coverageNote, /put back through a second reset/);
  assert.equal(accounts['ana@example.test'], 'lab-password');
});

test('a reset the page confirms and never makes is reported as the old password still working, without the new', async () => {
  const r = await run(withAccount({ ignoresReset: true, confirmsOnPage: true }).opts, { password: 'lab-password' });
  assert.deepEqual(r.findings.map(f => f.category), ['OldPasswordStillAccepted']);
  assert.match(r.findings[0].description, /and the new one did not, so the reset was reported but never made/);
  assert.match(r.detail, /the original password still signs in; the reset never took/);
});

test('a reset that only redirects to sign-in and changes nothing is not called a defect: it may have been refused', async () => {
  const r = await run(withAccount({ ignoresReset: true }).opts, { password: 'lab-password' });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /the reset link's form redirected to \/login.+and the password did not change, so whether the reset was refused or reported and not made cannot be told/);
});

test('a redirect to sign-in after a reset that did change the password is judged by the sign-ins, as success', async () => {
  const r = await run(withAccount({ confirmsOnPage: true }).opts, { password: 'lab-password' });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /the reset set a new password, which signs in, and the old one no longer does/);
});

test('a reset that locks the account out is reported, and says the original could not be put back', async () => {
  const r = await run(withAccount({ storesWrong: true }).opts, { password: 'lab-password' });
  assert.deepEqual(r.findings.map(f => f.category), ['PasswordChangeNotApplied']);
  assert.match(r.detail, /THE ORIGINAL PASSWORD COULD NOT BE PUT BACK/);
});

test('a restore the application refuses is said in capitals, beside a clean verdict', async () => {
  const r = await run(withAccount({ restoreFails: true }).opts, { password: 'lab-password' });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /the old one no longer does; THE ORIGINAL PASSWORD COULD NOT BE PUT BACK/);
});

test('no password form behind the link, or no password configured: the reset is not finished and nothing is claimed', async () => {
  const noForm = await run(withAccount({ noResetForm: true }).opts, { password: 'lab-password' });
  assert.deepEqual(noForm.findings, []);
  assert.match(noForm.detail, /the reset was not finished: the reset link's page \(200\) carries no form with a password field/);
  const { opts, accounts } = withAccount({ keepsOld: true });
  const without = await run(opts);
  assert.deepEqual(without.findings, []);
  assert.doesNotMatch(without.detail, /reset was not finished|old one/);
  assert.equal(accounts['ana@example.test'], 'lab-password', 'nothing was changed without a password to put back');
});

test('without destructive authorisation the reset is not finished and the password is never changed', async () => {
  const { opts, accounts } = withAccount({});
  const r = await run(opts, { password: 'lab-password', destructive: false });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /the reset was not finished: setting a password is outside the scope \(destructive\)$/);
  assert.equal(accounts['ana@example.test'], 'lab-password');
});

test('a message with no recipient in the mailbox does not make the mailbox unreadable', async () => {
  const mail = mailpit(); const url = await listen(mail.server);
  try {
    mail.store.push({ id: 'bcc', to: null, subject: 'Newsletter', at: new Date().toISOString(), html: '' });
    mail.store.push({ id: 'mine', to: 'ana@example.test', subject: 'Reset', at: new Date().toISOString(), html: '<p>x</p>' });
    const found = await mailCatcher(url).messages({ to: 'ana@example.test', since: 0 });
    assert.deepEqual(found.map(m => m.id), ['mine']);
  } finally { mail.server.close(); }
});

test('a restore the application acknowledges and does not make is caught by signing in, not taken on its word', async () => {
  const r = await run(withAccount({ restoreIgnored: true }).opts, { password: 'lab-password' });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /THE ORIGINAL PASSWORD COULD NOT BE PUT BACK/);
});

test('a reset email that arrives late is waited for, and the previous one, whose token is spent, is not followed', async () => {
  const { opts, accounts } = withAccount({ mailDelayMs: 500 });
  const r = await run(opts, { password: 'lab-password' });
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /the original password was put back through a second reset and signs in/);
  assert.equal(accounts['ana@example.test'], 'lab-password');
});
