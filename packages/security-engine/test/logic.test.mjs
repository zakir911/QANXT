import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkClientDecidedPrice, checkDecimalsKept, readPostForms } from '../src/checks-logic.mjs';

/**
 * A small shop. /checkout carries a form with the unit price as a hidden field and a one-shot
 * token; /pay carries a form with an amount the person types. Each accepted submission becomes
 * an order shown at /orders/N.
 *
 * Flaws, each switched on separately: `trustsPrice` takes the hidden price from the request
 * (the twin prices the item itself); `wholePounds` parses the typed amount as an integer (the
 * twin keeps the pence).
 */
function shop({ trustsPrice = false, wholePounds = false, refuseAll = false, validatesPrice = false, echoes = false, price = '25.00', visiblePrice = false } = {}) {
  const orders = []; let token = 0;
  const tokens = new Set();
  return (req, res, body) => {
    const u = new URL(req.url, 'http://x');
    const html = (s, status = 200) => { res.writeHead(status, { 'content-type': 'text/html' }); res.end(s); };
    if (req.headers.cookie !== 'sid=ok') { res.writeHead(302, { location: '/login' }); return res.end(); }
    const issue = () => { const t = `t${++token}`; tokens.add(t); return t; };
    if (u.pathname === '/checkout' && req.method === 'GET') {
      return html(`<h1>Checkout</h1><p>Widget, £25.00 each. Delivered 12 Dec.</p><form method="post" action="/checkout">
        <input type="hidden" name="_token" value="${issue()}"><input type="hidden" name="sku" value="W-1">
        <input type="${visiblePrice ? 'text' : 'hidden'}" name="unitPrice" value="${price}"><input type="number" name="quantity" value="2" required>
        <button>Place order</button></form>`);
    }
    if (u.pathname === '/pay' && req.method === 'GET') {
      return html(`<h1>Pay</h1><form method="post" action="/pay"><input type="hidden" name="_token" value="${issue()}">
        <input type="text" name="amount" required><select name="payee"><option value="p1" selected>Gas</option></select><button>Pay</button></form>`);
    }
    const form = new URLSearchParams(body);
    if (req.method === 'POST' && !tokens.delete(form.get('_token'))) return html('bad token', 403);
    if (refuseAll && req.method === 'POST') return html('<p>Orders are closed.</p>', 422);
    if (u.pathname === '/checkout' && req.method === 'POST') {
      if (validatesPrice && form.get('unitPrice') !== '25.00') return html('<p>The price has changed. Please review your basket.</p>', 409);
      const unit = trustsPrice ? Number(form.get('unitPrice')) : 25;
      const total = (unit * Number(form.get('quantity'))).toFixed(2);
      orders.push(`<h1>Order ${orders.length + 1}</h1><p>Total: £${total}</p>${echoes === 'sum' ? `<p class="debug">${form.get('quantity')} x ${form.get('unitPrice')} = ${(Number(form.get('quantity')) * Number(form.get('unitPrice'))).toFixed(2)}</p>`
        : echoes ? `<!-- you sent unitPrice ${form.get('unitPrice')} -->` : ''}`);
      res.writeHead(303, { location: `/orders/${orders.length}` }); return res.end();
    }
    if (u.pathname === '/pay' && req.method === 'POST') {
      const amount = wholePounds ? String(parseInt(form.get('amount'), 10)) : Number(form.get('amount')).toFixed(2);
      orders.push(`<h1>Payment ${orders.length + 1}</h1><table><tr><td>Amount</td><td>£${amount}</td></tr></table>`);
      res.writeHead(303, { location: `/orders/${orders.length}` }); return res.end();
    }
    const m = /^\/orders\/(\d+)$/.exec(u.pathname);
    if (m && orders[m[1] - 1]) return html(orders[m[1] - 1]);
    html('not found', 404);
  };
}
function serve(handler) {
  return new Promise(resolve => {
    const server = http.createServer(async (req, res) => { let b = ''; for await (const c of req) b += c; handler(req, res, b); });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}
const scanner = () => new SecurityScanner({ profile: 'deep', scope: { enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
  allowActiveTesting: true, authorizationNote: 'A local server started by this test.' } });
const actor = { label: 'shopper', cookie: 'sid=ok' };
async function against(options, fn) { const lab = await serve(shop(options)); try { return await fn(lab.base); } finally { lab.server.close(); } }

test('a shop that takes the hidden unit price from the request is reported against that field', async () => {
  const r = await against({ trustsPrice: true }, base => checkClientDecidedPrice(scanner(), { baseUrl: base, page: '/checkout', actor }));
  assert.equal(r.findings.length, 1, JSON.stringify(r).slice(0, 300));
  assert.equal(r.findings[0].parameter, 'unitPrice');
  assert.equal(r.findings[0].cwe, 'CWE-472');
});

test('the twin that prices the item itself is sound, and says the server set its own figure', async () => {
  const r = await against({}, base => checkClientDecidedPrice(scanner(), { baseUrl: base, page: '/checkout', actor }));
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /server set its own figure/);
});

test('a form refused as the page gives it says nothing about the price', async () => {
  const r = await against({ trustsPrice: true, refuseAll: true }, base => checkClientDecidedPrice(scanner(), { baseUrl: base, page: '/checkout', actor }));
  assert.equal(r.inconclusive, true);
});

test('a page with no hidden money field is not tested, rather than sound', async () => {
  const r = await against({}, base => checkClientDecidedPrice(scanner(), { baseUrl: base, page: '/pay', actor }));
  assert.equal(r.inconclusive, true);
});

test('an amount whose pence are thrown away is reported', async () => {
  const r = await against({ wholePounds: true }, base => checkDecimalsKept(scanner(), { baseUrl: base, page: '/pay', actor }));
  assert.equal(r.findings.length, 1, JSON.stringify(r).slice(0, 300));
  assert.match(r.findings[0].description, /shows 12 and nowhere shows 12\.34/);
});

test('the twin that keeps the pence is sound', async () => {
  const r = await against({}, base => checkDecimalsKept(scanner(), { baseUrl: base, page: '/pay', actor }));
  assert.deepEqual(r.findings, []);
  assert.equal(r.ok, true);
});

test('a bare 12 elsewhere on the page, a date, is not read as the amount kept', async () => {
  // The checkout page says "12 Dec"; an order screen that showed only that would not be evidence.
  const lab = await serve((req, res, body) => {
    if (req.method === 'GET' && req.url === '/pay') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<form method="post" action="/pay"><input name="amount"></form>'); }
    if (req.method === 'POST') { res.writeHead(303, { location: '/done' }); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end('<p>Thanks. Your statement arrives on 12 Dec.</p>');
  });
  try {
    const r = await checkDecimalsKept(scanner(), { baseUrl: lab.base, page: '/pay', actor });
    assert.deepEqual(r.findings, []);
    assert.equal(r.inconclusive, true);
  } finally { lab.server.close(); }
});

test('the form reader takes hidden, required, selected and checked fields, and skips buttons', () => {
  const [f] = readPostForms(`<form method=post action="/x"><input type=hidden name=a value=1><input name=b required>
    <input type=checkbox name=c value=y><input type=checkbox name=d value=z checked><input type=submit name=go value=Go>
    <select name=e><option value=1>one</option><option value=2 selected>two</option></select></form><form><input name=q></form>`, 'http://app.test/p');
  assert.deepEqual(f.fields, { a: '1', b: 'QA NXT', d: 'z', e: '2' });
  assert.deepEqual([...f.hidden], ['a']);
  assert.equal(f.action, 'http://app.test/x');
});

test('a twin that refuses a changed price is sound, and says it refused', async () => {
  const r = await against({ validatesPrice: true }, base => checkClientDecidedPrice(scanner(), { baseUrl: base, page: '/checkout', actor }));
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /was refused \(answered 409\)/);
});

test('a twin that echoes the sent price beside its own total is not reported', async () => {
  const r = await against({ echoes: true }, base => checkClientDecidedPrice(scanner(), { baseUrl: base, page: '/checkout', actor }));
  assert.deepEqual(r.findings, []);
  assert.equal(r.ok, true);
});

test('a price a person types is theirs to choose, and a hidden penny cannot be changed to one', async () => {
  for (const options of [{ visiblePrice: true, trustsPrice: true }, { price: '0.01', trustsPrice: true }]) {
    const r = await against(options, base => checkClientDecidedPrice(scanner(), { baseUrl: base, page: '/checkout', actor }));
    assert.equal(r.inconclusive, true, JSON.stringify(options));
  }
});

test('an amount refused outright says nothing about its pence', async () => {
  const r = await against({ wholePounds: true, refuseAll: true }, base => checkDecimalsKept(scanner(), { baseUrl: base, page: '/pay', actor }));
  assert.equal(r.inconclusive, true);
});

test('a twin that repeats the request\'s arithmetic beside its own total is not reported', async () => {
  const r = await against({ echoes: 'sum' }, base => checkClientDecidedPrice(scanner(), { baseUrl: base, page: '/checkout', actor }));
  assert.deepEqual(r.findings, []);
});

// ---- re-authentication for sensitive changes (SEC-028) -------------------------------------

import { checkSensitiveChangeWithoutPassword } from '../src/checks-logic.mjs';

const profile = ({ asksPassword = false, registrationForVisitors = true } = {}) => (req, res) => {
  const signedIn = req.headers.cookie === 'sid=ok';
  res.writeHead(200, { 'content-type': 'text/html' });
  if (!signedIn) {
    return res.end(registrationForVisitors
      ? '<h1>Join</h1><form method=post action=/register><input type=email name=email required><input type=password name=password></form>'
      : '<h1>Sign in</h1>');
  }
  res.end(`<h1>Your details</h1><form method=post action=/account/details>
    <input type=email name=email value="ana@example.test"><input name=iban value="GB33BUKB20201555555555">
    ${asksPassword ? '<input type=password name=currentPassword required>' : ''}<button>Save</button></form>`);
};

test('a details form holding the email and IBAN on file with no password is reported', async () => {
  const lab = await serve(profile());
  try {
    const r = await checkSensitiveChangeWithoutPassword(scanner(), { baseUrl: lab.base, page: '/account', actor });
    assert.equal(r.findings.length, 1);
    assert.equal(r.findings[0].parameter, 'email, iban');
  } finally { lab.server.close(); }
});

test('the twin that asks for the current password is sound', async () => {
  const lab = await serve(profile({ asksPassword: true }));
  try {
    const r = await checkSensitiveChangeWithoutPassword(scanner(), { baseUrl: lab.base, page: '/account', actor });
    assert.deepEqual(r.findings, []);
  } finally { lab.server.close(); }
});

test('a registration form shown to visitors, with an empty email, is not an edit', async () => {
  const lab = await serve((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<form method=post action=/newsletter><input type=email name=email></form>'); });
  try {
    const r = await checkSensitiveChangeWithoutPassword(scanner(), { baseUrl: lab.base, page: '/', actor });
    assert.deepEqual(r.findings, []);
  } finally { lab.server.close(); }
});

test('the same pre-filled form shown to a visitor is not editing an account', async () => {
  const lab = await serve((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<form method=post action=/contact><input type=email name=email value="help@shop.test"></form>'); });
  try {
    const r = await checkSensitiveChangeWithoutPassword(scanner(), { baseUrl: lab.base, page: '/contact', actor });
    assert.deepEqual(r.findings, []);
    assert.match(r.detail, /visitor with no session too/);
  } finally { lab.server.close(); }
});

test('an empty invite box and a hidden email on a resend button are not edits of the account', async () => {
  const lab = await serve((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    if (req.headers.cookie !== 'sid=ok') return res.end('<h1>Sign in</h1>');
    res.end(`<form method=post action=/team/invite><input type=email name=inviteEmail></form>
      <form method=post action=/verify/resend><input type=hidden name=email value="ana@example.test"><button>Resend</button></form>`);
  });
  try {
    const r = await checkSensitiveChangeWithoutPassword(scanner(), { baseUrl: lab.base, page: '/team', actor });
    assert.deepEqual(r.findings, []);
    assert.equal(r.ok, true);
  } finally { lab.server.close(); }
});

// ---- sessions after a password change (SEC-033) --------------------------------------------

import { checkSessionsAfterPasswordChange } from '../src/checks-logic.mjs';

function accountApp({ endsOtherSessions = true, remembersOld = false, refusesChanges = false, policy = false, keepsOld = false, ignoresChange = false, storesWrong = false }) {
  const used = new Set(['lab-password']);
  const passwords = { ana: 'lab-password' };
  const alsoAccepts = {};
  const sessions = new Map(); let n = 0;
  const state = { passwords };
  const handler = (req, res, body) => {
    const u = new URL(req.url, 'http://x');
    const sid = /sid=(\w+)/.exec(req.headers.cookie ?? '')?.[1];
    const who = sessions.get(sid);
    const html = (s, status = 200, headers = {}) => { res.writeHead(status, { 'content-type': 'text/html', ...headers }); res.end(s); };
    if (u.pathname === '/login' && req.method === 'GET') return html('<form method=post action=/login><input name=username><input type=password name=password><button>Sign in</button></form>');
    if (u.pathname === '/login' && req.method === 'POST') {
      const f = new URLSearchParams(body);
      if (passwords[f.get('username')] !== f.get('password') && alsoAccepts[f.get('username')] !== f.get('password')) return html('<p>Wrong</p><form method=post action=/login><input name=username><input type=password name=password></form>', 401);
      const id = `s${++n}`; sessions.set(id, f.get('username'));
      return html('', 302, { location: '/home', 'set-cookie': `sid=${id}; HttpOnly; Path=/` });
    }
    if (!who) return html('', 302, { location: '/login' });
    if (u.pathname === '/home') return html('<h1>Your account</h1>');
    if (u.pathname === '/admin') return html('<h1>Forbidden</h1>', 403);
    if (u.pathname === '/account/password' && req.method === 'GET') return html('<form method=post action=/account/password><input type=password name=currentPassword><input type=password name=newPassword><button>Change</button></form>');
    if (u.pathname === '/account/password' && req.method === 'POST') {
      const f = new URLSearchParams(body);
      if (passwords[who] !== f.get('currentPassword')) return html('<p>Current password is wrong</p>', 400);
      if (refusesChanges) return html('<p>Passwords are managed by your administrator.</p>', 403);
      if (policy && (['password1', '123456', 'qwerty'].includes(f.get('newPassword')) || f.get('newPassword').length < 10)) return html('<p>Choose a less common password.</p>', 400);
      if (remembersOld && used.has(f.get('newPassword'))) return html('<p>You have used that password before.</p>', 400);
      used.add(f.get('newPassword'));
      if (ignoresChange) return html('', 303, { location: '/home' });
      if (keepsOld && !alsoAccepts[who]) alsoAccepts[who] = passwords[who];
      passwords[who] = storesWrong ? `${f.get('newPassword')} ` : f.get('newPassword');
      if (endsOtherSessions) for (const [k, v] of [...sessions]) if (v === who && k !== sid) sessions.delete(k);
      return html('', 303, { location: '/home' });
    }
    html('not found', 404);
  };
  return { handler, state };
}
const destructive = () => new SecurityScanner({ profile: 'deep', context: { callerMayRunDestructiveScans: true }, scope: { enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
  allowActiveTesting: true, allowDestructiveTesting: true, authorizationNote: 'A local server started by this test.' } });

test('a password change that leaves the other session signed in is reported, and the password is put back', async () => {
  const app = accountApp({ endsOtherSessions: false });
  const lab = await serve(app.handler);
  try {
    const r = await checkSessionsAfterPasswordChange(destructive(), { baseUrl: lab.base, page: '/account/password', witness: '/home', username: 'ana', password: 'lab-password' });
    assert.equal(r.findings.length, 1, JSON.stringify(r).slice(0, 400));
    assert.equal(r.findings[0].cwe, 'CWE-613');
    assert.equal(r.restored, true);
    assert.equal(app.state.passwords.ana, 'lab-password');
  } finally { lab.server.close(); }
});

test('the twin that ends the other sessions is sound, and the password is put back', async () => {
  const app = accountApp({ endsOtherSessions: true });
  const lab = await serve(app.handler);
  try {
    const r = await checkSessionsAfterPasswordChange(destructive(), { baseUrl: lab.base, page: '/account/password', witness: '/home', username: 'ana', password: 'lab-password' });
    assert.deepEqual(r.findings, []);
    assert.equal(r.ok, true);
    assert.match(r.detail, /session 2 was refused \/home \(302\)/);
    assert.equal(app.state.passwords.ana, 'lab-password');
  } finally { lab.server.close(); }
});

test('without destructive authorisation the password is never changed', async () => {
  const app = accountApp({ endsOtherSessions: false });
  const lab = await serve(app.handler);
  try {
    const r = await checkSessionsAfterPasswordChange(scanner(), { baseUrl: lab.base, page: '/account/password', witness: '/home', username: 'ana', password: 'lab-password' });
    assert.equal(r.skipped, true);
    assert.equal(app.state.passwords.ana, 'lab-password');
  } finally { lab.server.close(); }
});

test('an application that refuses an old password back says loudly that the password was not restored', async () => {
  const app = accountApp({ endsOtherSessions: true, remembersOld: true });
  const lab = await serve(app.handler);
  try {
    const r = await checkSessionsAfterPasswordChange(destructive(), { baseUrl: lab.base, page: '/account/password', witness: '/home', username: 'ana', password: 'lab-password' });
    assert.equal(r.restored, false);
    assert.match(r.detail, /THE ORIGINAL PASSWORD COULD NOT BE PUT BACK/);
  } finally { lab.server.close(); }
});

test('a protected page a fresh session cannot read, or a change the application refuses, settles nothing', async () => {
  for (const [options, witness] of [[{ endsOtherSessions: false }, '/admin'], [{ endsOtherSessions: false, refusesChanges: true }, '/home']]) {
    const app = accountApp(options);
    const lab = await serve(app.handler);
    try {
      const r = await checkSessionsAfterPasswordChange(destructive(), { baseUrl: lab.base, page: '/account/password', witness, username: 'ana', password: 'lab-password' });
      assert.equal(r.inconclusive, true, witness);
      assert.equal(app.state.passwords.ana, 'lab-password');
    } finally { lab.server.close(); }
  }
});

// ---- common passwords (SEC-021) -----------------------------------------------------------

import { checkCommonPasswordAccepted } from '../src/checks-logic.mjs';

test('an application that lets an account choose password1 is reported, and the password is put back', async () => {
  const app = accountApp({});
  const lab = await serve(app.handler);
  try {
    const r = await checkCommonPasswordAccepted(destructive(), { baseUrl: lab.base, page: '/account/password', username: 'ana', password: 'lab-password' });
    assert.equal(r.findings.length, 1);
    assert.equal(r.findings[0].cwe, 'CWE-521');
    assert.equal(r.restored, true);
    assert.equal(app.state.passwords.ana, 'lab-password');
  } finally { lab.server.close(); }
});

test('the twin with a breach-list policy is sound: password1 refused, a strong one accepted, original put back', async () => {
  const app = accountApp({ policy: true });
  const lab = await serve(app.handler);
  try {
    const r = await checkCommonPasswordAccepted(destructive(), { baseUrl: lab.base, page: '/account/password', username: 'ana', password: 'lab-password' });
    assert.deepEqual(r.findings, []);
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    assert.equal(app.state.passwords.ana, 'lab-password');
  } finally { lab.server.close(); }
});

test('a form that refuses every change says nothing about the policy', async () => {
  const app = accountApp({ refusesChanges: true });
  const lab = await serve(app.handler);
  try {
    const r = await checkCommonPasswordAccepted(destructive(), { baseUrl: lab.base, page: '/account/password', username: 'ana', password: 'lab-password' });
    assert.equal(r.inconclusive, true);
  } finally { lab.server.close(); }
});

/** FUN-057: a password change the application accepted, and what it actually did. */
test('a change that leaves the old password working is reported; the sound twin says both halves held', async () => {
  const keeps = accountApp({ keepsOld: true });
  const lab = await serve(keeps.handler);
  try {
    const r = await checkSessionsAfterPasswordChange(destructive(), { baseUrl: lab.base, page: '/account/password', witness: '/home', username: 'ana', password: 'lab-password' });
    assert.deepEqual(r.findings.map(f => f.category), ['OldPasswordStillAccepted']);
    assert.match(r.findings[0].description, /previous password then succeeded, and so did the new one/);
    assert.equal(r.restored, true);
  } finally { lab.server.close(); }
  const sound = accountApp({});
  const twin = await serve(sound.handler);
  try {
    const r = await checkSessionsAfterPasswordChange(destructive(), { baseUrl: twin.base, page: '/account/password', witness: '/home', username: 'ana', password: 'lab-password' });
    assert.deepEqual(r.findings, []);
    assert.match(r.detail, /The new password signs in and the old one no longer does\. The original password was put back and signs in\./);
  } finally { twin.server.close(); }
});

test('a change reported as done and never made is said so, and there is nothing to put back', async () => {
  const app = accountApp({ ignoresChange: true });
  const lab = await serve(app.handler);
  try {
    const r = await checkSessionsAfterPasswordChange(destructive(), { baseUrl: lab.base, page: '/account/password', witness: '/home', username: 'ana', password: 'lab-password' });
    assert.deepEqual(r.findings.map(f => f.category), ['OldPasswordStillAccepted']);
    assert.match(r.findings[0].description, /the new one did not, so the change was reported but never made/);
    assert.equal(r.restored, true);
    assert.match(r.detail, /The original password still signs in; the change never took/);
    assert.ok(!r.findings.some(f => f.category === 'SessionKeptAfterPasswordChange'), 'no session claim about a change that never happened');
    assert.equal(app.state.passwords.ana, 'lab-password');
  } finally { lab.server.close(); }
});

test('a change that locks the account out is reported, and says loudly it could not be put back', async () => {
  const app = accountApp({ storesWrong: true, endsOtherSessions: false });
  const lab = await serve(app.handler);
  try {
    const r = await checkSessionsAfterPasswordChange(destructive(), { baseUrl: lab.base, page: '/account/password', witness: '/home', username: 'ana', password: 'lab-password' });
    assert.deepEqual(r.findings.map(f => f.category), ['PasswordChangeNotApplied'],
      'session 2 surviving a change that did not happen is not a session kept after a change');
    assert.equal(r.restored, false);
    assert.match(r.detail, /whether other sessions end on a change was not asked\. THE ORIGINAL PASSWORD COULD NOT BE PUT BACK/);
  } finally { lab.server.close(); }
});

test('a change that keeps the old password and the other session reports both', async () => {
  const app = accountApp({ keepsOld: true, endsOtherSessions: false });
  const lab = await serve(app.handler);
  try {
    const r = await checkSessionsAfterPasswordChange(destructive(), { baseUrl: lab.base, page: '/account/password', witness: '/home', username: 'ana', password: 'lab-password' });
    assert.deepEqual(r.findings.map(f => f.category).sort(), ['OldPasswordStillAccepted', 'SessionKeptAfterPasswordChange']);
  } finally { lab.server.close(); }
});
