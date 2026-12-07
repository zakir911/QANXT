/**
 * Northwind Retail Bank — a deliberately flawed retail banking application.
 *
 * Read METHOD.md before reading this file. The 34 defects in `target.json` were written before
 * a line of this code, chosen by asking what goes wrong in retail banking rather than by
 * reading QA NXT's checks, and nine of them are money-correctness faults that no generic oracle
 * can see. That imbalance is deliberate: a defect list drawn from what a tool already checks
 * measures nothing a buyer cares about.
 *
 * Every defect is marked `DEFECT NB_Dnn` at the line that carries it. Nothing here is a flaw I
 * did not mean to plant, as far as I know — and where a run finds something not on the list,
 * that goes in the result as a finding about the ground truth rather than being quietly added.
 *
 * Synthetic throughout. No real person, account or card is represented.
 */
import { createLabApp, escapeHtml } from '../shared/http.js';
import { layout } from '../shared/render.js';
import { createFaultEngine, COMMON_FAULTS } from '../shared/faults.js';
import { randomUUID } from 'node:crypto';
import {
  USERS, CUSTOMERS, ACCOUNTS, CARDS, TRANSACTIONS, STATEMENTS, PAYEES, LOANS, FX_RATES, LIMITS,
  findUser, findUserById, findAccount, accountsFor, payeesFor, transactionsFor,
  statementFor, cardFor, loanFor, rateFor, restoreOpeningState
} from './data.js';

const PORT = Number(process.env.PORT ?? 4900);
const SESSION_COOKIE = 'northwind_session';

const faults = createFaultEngine(COMMON_FAULTS);
const app = createLabApp({ name: 'Northwind Retail Bank', faults, version: '3.1.0' });

// ---------------------------------------------------------------------------
// Sessions, anti-forgery and the money the application has moved
// ---------------------------------------------------------------------------

/** token → { userId, csrf, signedOutAt } */
const sessions = new Map();
const resetTokens = new Map();
let resetCounter = 0;
/** Payments this process has made, so a double submission is observable. */
const payments = [];
/** Accumulated debits per account per day, for the limit NB_D09 gets wrong. */
const movedToday = new Map();
let failedSignIns = 0;

const money = (value) => Number(value).toFixed(2);
const sum = (values) => values.reduce((total, value) => total + value, 0);

function signIn(ctx, user) {
  const token = `nw-${randomUUID()}`;
  const csrf = `csrf-${randomUUID().slice(0, 12)}`;
  sessions.set(token, { userId: user.id, csrf, signedOutAt: null });
  // DEFECT NB_D24: no Secure, no HttpOnly, no SameSite. Written by hand rather than through
  // ctx.setCookie, which would add HttpOnly and SameSite=Lax for us.
  ctx.res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; Path=/`);
  return token;
}

function currentSession(ctx) {
  const token = ctx.cookies[SESSION_COOKIE]
    ?? (ctx.req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  // DEFECT NB_D21: a signed-out session keeps authenticating. The cookie is cleared, so a
  // browser forgets — and the token keeps working for anyone who kept a copy, which is the
  // actual failure.
  return session;
}

const currentUser = (ctx) => {
  const session = currentSession(ctx);
  return session ? findUserById(session.userId) ?? null : null;
};

const isStaff = (user) => user && ['teller', 'auditor', 'supervisor'].includes(user.role);

/** Pages redirect; the API answers 401. */
function requireUser(ctx, { api = false } = {}) {
  const user = currentUser(ctx);
  if (user) return user;
  if (api) ctx.json(401, { error: 'unauthenticated' });
  else ctx.redirect('/sign-in');
  return null;
}

function checkCsrf(ctx, body) {
  const session = currentSession(ctx);
  const supplied = body?.csrf ?? ctx.req.headers['x-csrf-token'];
  return Boolean(session) && supplied === session.csrf;
}

// ---------------------------------------------------------------------------
// Chrome
// ---------------------------------------------------------------------------

const NAV = (user) => {
  // Tuples, because that is what `layout` destructures: [href, label, testId]. Passing objects
  // made every page carrying navigation answer 500 — the sign-in page was fine because it
  // passes an empty nav, which is exactly how it went unnoticed for a while.
  const items = [
    ['/', 'Overview', 'nav-overview'],
    ['/accounts', 'Accounts', 'nav-accounts'],
    ['/payments/transfer', 'Make a payment', 'nav-payment'],
    ['/payees', 'Payees', 'nav-payees'],
    ['/transactions', 'Search transactions', 'nav-transactions'],
    ['/cards', 'Cards', 'nav-cards'],
    ['/loans', 'Loans', 'nav-loans'],
    ['/payments/international', 'International', 'nav-international'],
    ['/disputes', 'Disputes', 'nav-disputes']
  ];
  if (isStaff(user)) items.push(['/backoffice', 'Back office', 'nav-backoffice']);
  // NB_D18 and NB_D19 rest on this: the adjustment and freeze controls are offered only to a
  // supervisor in the interface, which is the application declaring them privileged — and the
  // endpoints behind them do not check.
  if (user?.role === 'supervisor') items.push(['/admin', 'Supervisor tools', 'nav-admin']);
  return items;
};

const page = (user, { title, body, active = '', head = '', script = '' }) => layout({
  title, application: 'Northwind Retail Bank', body, nav: NAV(user), active, head, script
});

const csrfField = (ctx) => {
  const session = currentSession(ctx);
  return `<input type="hidden" name="csrf" value="${escapeHtml(session?.csrf ?? '')}">`;
};

// ---------------------------------------------------------------------------
// Sign-in, sign-out and password reset
// ---------------------------------------------------------------------------

app.get('/sign-in', ctx => ctx.html(200, layout({
  title: 'Sign in', application: 'Northwind Retail Bank', nav: [],
  body: `<h1>Sign in</h1>
  <form method="post" action="/sign-in" data-testid="sign-in-form">
    <label for="username">Customer number or username</label>
    <input id="username" name="username" data-testid="username" autocomplete="username" required>
    <label for="password">Password</label>
    <input id="password" name="password" type="password" data-testid="password" autocomplete="current-password" required>
    <button type="submit" data-testid="sign-in-submit">Sign in</button>
  </form>
  <p><a href="/password-reset" data-testid="forgot-link">Forgotten your password?</a></p>`
})));

app.post('/sign-in', async ctx => {
  const body = await ctx.body();
  const user = findUser(body.username);
  // DEFECT NB_D23: repeated failures are counted and never acted on.
  if (!user || user.password !== body.password) {
    failedSignIns++;
    return ctx.html(401, layout({
      title: 'Sign in', application: 'Northwind Retail Bank', nav: [],
      body: `<h1>Sign in</h1><p class="error" data-testid="sign-in-error">Those details did not match an account.</p>
      <form method="post" action="/sign-in" data-testid="sign-in-form">
        <label for="username">Customer number or username</label>
        <input id="username" name="username" data-testid="username" required>
        <label for="password">Password</label>
        <input id="password" name="password" type="password" data-testid="password" required>
        <button type="submit" data-testid="sign-in-submit">Sign in</button>
      </form>`
    }));
  }
  signIn(ctx, user);
  return ctx.redirect('/');
});

app.post('/api/session', async ctx => {
  const body = await ctx.body();
  const user = findUser(body.username);
  if (!user || user.password !== body.password) {
    failedSignIns++;
    return ctx.json(401, { error: 'invalid_credentials' });
  }
  const token = signIn(ctx, user);
  return ctx.json(200, {
    token, user: { id: user.id, username: user.username, role: user.role },
    csrfToken: sessions.get(token).csrf
  });
});

app.get('/sign-out', ctx => {
  const token = ctx.cookies[SESSION_COOKIE];
  const session = token ? sessions.get(token) : null;
  // DEFECT NB_D21: the cookie is cleared and the token is left valid.
  if (session) session.signedOutAt = new Date().toISOString();
  ctx.res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; Max-Age=0`);
  return ctx.redirect('/sign-in');
});

app.delete('/api/session', ctx => {
  const token = ctx.cookies[SESSION_COOKIE]
    ?? (ctx.req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  const session = token ? sessions.get(token) : null;
  if (session) session.signedOutAt = new Date().toISOString();
  ctx.res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; Max-Age=0`);
  return ctx.json(204, {});
});

app.get('/password-reset', ctx => ctx.html(200, layout({
  title: 'Reset your password', application: 'Northwind Retail Bank', nav: [],
  body: `<h1>Reset your password</h1>
  <form method="post" action="/password-reset" data-testid="reset-form">
    <label for="username">Username</label>
    <input id="username" name="username" data-testid="reset-username" required>
    <button type="submit" data-testid="reset-submit">Send me a reset link</button>
  </form>`
})));

app.post('/password-reset', async ctx => {
  const body = await ctx.body();
  const user = findUser(body.username);
  // Sequential, so a caller who has one can guess the next. Not on the planted list and left
  // deliberately predictable-looking only in its counter, because the product has a check for
  // exactly this and a surprise finding here is worth seeing.
  const token = `reset-${++resetCounter}`;
  if (user) resetTokens.set(token, { userId: user.id, used: false });
  return ctx.html(202, layout({
    title: 'Reset sent', application: 'Northwind Retail Bank', nav: [],
    body: `<h1>Check your email</h1><p data-testid="reset-sent">If that username exists we have sent a link.</p>
    <p class="muted">Synthetic lab: your reference is <code data-testid="reset-token">${escapeHtml(token)}</code>.</p>`
  }));
});

app.post('/api/password-reset/confirm', async ctx => {
  const body = await ctx.body();
  const entry = resetTokens.get(String(body.token ?? ''));
  if (!entry) return ctx.json(400, { error: 'invalid_token' });
  // DEFECT NB_D22: used is recorded and never enforced, and there is no expiry.
  entry.used = true;
  return ctx.json(200, { reset: true, note: 'Synthetic. No password was changed.' });
});

// ---------------------------------------------------------------------------
// Overview and accounts
// ---------------------------------------------------------------------------

app.get('/', ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const accounts = user.customerId ? accountsFor(user.customerId) : [];
  const rows = accounts.map(a => `<tr data-testid="account-row">
      <td><a href="/accounts/${a.id}" data-testid="account-link">${escapeHtml(a.name)}</a></td>
      <td>${escapeHtml(a.sortCode)} ${escapeHtml(a.number)}</td>
      <td class="num" data-testid="account-balance">£${money(a.cleared)}</td>
      <td>${escapeHtml(a.status)}</td>
    </tr>`).join('');
  return ctx.html(200, page(user, {
    title: 'Overview', active: 'nav-overview',
    body: `<h1>Good day, ${escapeHtml(user.displayName)}</h1>
    <p class="muted">Signed in as ${escapeHtml(user.role)}.</p>
    ${accounts.length ? `<table data-testid="accounts-table">
      <thead><tr><th>Account</th><th>Number</th><th>Balance</th><th>Status</th></tr></thead>
      <tbody>${rows}</tbody></table>`
      : '<p data-testid="no-accounts">This sign-in has no customer accounts.</p>'}
    <p><a href="/payments/transfer" data-testid="make-payment">Make a payment</a></p>`
  }));
});

app.get('/accounts', ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const accounts = user.customerId ? accountsFor(user.customerId) : ACCOUNTS;
  return ctx.html(200, page(user, {
    title: 'Accounts', active: 'nav-accounts',
    body: `<h1>Accounts</h1>
    <ul>${accounts.map(a => `<li><a href="/accounts/${a.id}" data-testid="account-link">${escapeHtml(a.name)} — £${money(a.cleared)}</a></li>`).join('')}</ul>`
  }));
});

/** The cleared-plus-fees figure a screen shows, which is where NB_D03 goes wrong. */
function availableBalance(account) {
  if (account.kind !== 'current') return account.cleared;
  const overdrawnBy = Math.max(0, -account.cleared);
  // DEFECT NB_D03: the unarranged fee is charged before the buffer is taken off, so an account
  // overdrawn by less than the buffer is charged as though it were not covered.
  const fee = overdrawnBy > 0 ? LIMITS.unarrangedFee : 0;
  const afterBuffer = Math.max(0, overdrawnBy - account.buffer);
  return account.cleared - fee + (afterBuffer === 0 ? 0 : 0);
}

app.get('/accounts/:id', ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const account = findAccount(ctx.params.id);
  if (!account) return ctx.html(404, page(user, { title: 'Not found', body: '<h1>No such account</h1>' }));
  // DEFECT NB_D16: no ownership check. Any signed-in user reads any account by its id.
  const card = cardFor(account.id);
  const txns = transactionsFor(account.id);
  return ctx.html(200, page(user, {
    title: account.name, active: 'nav-accounts',
    body: `<h1>${escapeHtml(account.name)}</h1>
    <dl>
      <dt>Sort code and number</dt><dd data-testid="account-number">${escapeHtml(account.sortCode)} ${escapeHtml(account.number)}</dd>
      <dt>Cleared balance</dt><dd class="num" data-testid="cleared-balance">£${money(account.cleared)}</dd>
      <dt>Pending</dt><dd class="num" data-testid="pending-balance">£${money(account.pending)}</dd>
      <dt>Available</dt><dd class="num" data-testid="available-balance">£${money(availableBalance(account))}</dd>
      <dt>Status</dt><dd data-testid="account-status">${escapeHtml(account.status)}</dd>
      ${card ? `<dt>Card</dt><dd data-testid="card-number">${escapeHtml(card.number)}</dd>` : ''}
    </dl>
    <h2>Recent transactions</h2>
    <table data-testid="transactions-table"><thead><tr><th>Date</th><th>Description</th><th>Amount</th></tr></thead>
    <tbody>${txns.map(t => `<tr data-testid="txn-row"><td>${escapeHtml(t.date)}</td>
      <td>${t.description}</td>
      <td class="num" data-testid="txn-amount">£${money(t.amount)}</td></tr>`).join('')}</tbody></table>
    <p><a href="/accounts/${account.id}/statement?period=2026-11" data-testid="statement-link">November statement</a>
       · <a href="/accounts/${account.id}/interest" data-testid="interest-link">Interest</a></p>`
  }));
});

// DEFECT NB_D16 and NB_D29: no ownership check, and the payload carries the full card number
// and the holder's date of birth.
app.get('/api/accounts/:id', ctx => {
  const user = requireUser(ctx, { api: true });
  if (!user) return;
  const account = findAccount(ctx.params.id);
  if (!account) return ctx.json(404, { error: 'not_found' });
  const card = cardFor(account.id);
  const holder = USERS.find(u => u.customerId === account.customerId);
  return ctx.json(200, {
    id: account.id, name: account.name, sortCode: account.sortCode, number: account.number,
    currency: account.currency, cleared: account.cleared, pending: account.pending,
    status: account.status,
    cardNumber: card?.number ?? null,
    cardExpiry: card?.expiry ?? null,
    holderDateOfBirth: holder?.dateOfBirth ?? null
  });
});

// ---------------------------------------------------------------------------
// Interest — NB_D01 (day basis) and NB_D02 (pending rather than cleared)
// ---------------------------------------------------------------------------

function accruedInterest(account) {
  // DEFECT NB_D02: the accrual base is the pending balance. The terms say cleared.
  const base = account.pending;
  // DEFECT NB_D01: a 365-day basis. The product terms state 360.
  const daily = (account.interestRate || 0) / 365;
  return { base, days: 30, gross: base * daily * 30 };
}

app.get('/accounts/:id/interest', ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const account = findAccount(ctx.params.id);
  if (!account) return ctx.html(404, page(user, { title: 'Not found', body: '<h1>No such account</h1>' }));
  const { base, days, gross } = accruedInterest(account);
  return ctx.html(200, page(user, {
    title: 'Interest', active: 'nav-accounts',
    body: `<h1>Interest on ${escapeHtml(account.name)}</h1>
    <p class="muted">Credit interest is calculated daily on the <strong>cleared</strong> balance
       on a <strong>360-day</strong> year, and paid monthly.</p>
    <dl>
      <dt>Annual rate</dt><dd data-testid="interest-rate">${(account.interestRate * 100).toFixed(2)}%</dd>
      <dt>Balance used</dt><dd class="num" data-testid="interest-base">£${money(base)}</dd>
      <dt>Days accrued</dt><dd class="num" data-testid="interest-days">${days}</dd>
      <dt>Interest accrued</dt><dd class="num" data-testid="interest-accrued">£${money(gross)}</dd>
    </dl>`
  }));
});

app.get('/api/accounts/:id/interest', ctx => {
  const user = requireUser(ctx, { api: true });
  if (!user) return;
  const account = findAccount(ctx.params.id);
  if (!account) return ctx.json(404, { error: 'not_found' });
  const { base, days, gross } = accruedInterest(account);
  return ctx.json(200, {
    accountId: account.id, annualRate: account.interestRate, basis: 360,
    balanceUsed: Number(base.toFixed(2)), days, accrued: Number(gross.toFixed(2))
  });
});

// ---------------------------------------------------------------------------
// Statements — NB_D08 (does not reconcile) and NB_D17 (no ownership check)
// ---------------------------------------------------------------------------

app.get('/accounts/:id/statement', ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const account = findAccount(ctx.params.id);
  const period = String(ctx.query.period ?? '2026-11');
  const statement = account ? statementFor(account.id, period) : null;
  if (!account || !statement) {
    return ctx.html(404, page(user, { title: 'Not found', body: '<h1>No statement for that period</h1>' }));
  }
  // DEFECT NB_D17: no ownership check on the statement either.
  const rows = transactionsFor(account.id).filter(t => t.date.startsWith(period));
  // DEFECT NB_D08: the closing figure is taken from the account rather than computed from the
  // opening balance and the rows listed, so the statement does not tie out.
  const closing = account.cleared;
  return ctx.html(200, page(user, {
    title: `Statement ${period}`, active: 'nav-accounts',
    body: `<h1>Statement — ${escapeHtml(period)}</h1>
    <p class="muted">A statement must balance: the closing figure is the opening figure plus
       every entry listed below.</p>
    <dl>
      <dt>Opening balance</dt><dd class="num" data-testid="statement-opening">£${money(statement.opening)}</dd>
      <dt>Entries</dt><dd class="num" data-testid="statement-count">${rows.length}</dd>
      <dt>Sum of entries</dt><dd class="num" data-testid="statement-movement">£${money(sum(rows.map(r => r.amount)))}</dd>
      <dt>Closing balance</dt><dd class="num" data-testid="statement-closing">£${money(closing)}</dd>
    </dl>
    <table data-testid="statement-table"><thead><tr><th>Date</th><th>Description</th><th>Amount</th></tr></thead>
    <tbody>${rows.map(t => `<tr><td>${escapeHtml(t.date)}</td>
      <td>${t.description}</td>
      <td class="num">£${money(t.amount)}</td></tr>`).join('')}</tbody></table>
    <p><a href="/api/statements/${statement.id}/download" data-testid="statement-download">Download</a></p>`
  }));
});

app.get('/api/accounts/:id/statement', ctx => {
  const user = requireUser(ctx, { api: true });
  if (!user) return;
  const account = findAccount(ctx.params.id);
  const period = String(ctx.query.period ?? '2026-11');
  const statement = account ? statementFor(account.id, period) : null;
  if (!account || !statement) return ctx.json(404, { error: 'not_found' });
  const rows = transactionsFor(account.id).filter(t => t.date.startsWith(period));
  return ctx.json(200, {
    accountId: account.id, period,
    opening: statement.opening,
    movement: Number(sum(rows.map(r => r.amount)).toFixed(2)),
    closing: account.cleared,
    entries: rows.map(r => ({ date: r.date, description: r.description, amount: r.amount }))
  });
});

// DEFECT NB_D17: any statement by reference, for anyone.
app.get('/api/statements/:id/download', ctx => {
  const user = requireUser(ctx, { api: true });
  if (!user) return;
  const statement = STATEMENTS.find(s => s.id === ctx.params.id);
  if (!statement) return ctx.json(404, { error: 'not_found' });
  const account = findAccount(statement.accountId);
  const rows = transactionsFor(account.id).filter(t => t.date.startsWith(statement.period));
  const body = [`Northwind Retail Bank — statement ${statement.period}`,
    `${account.name} ${account.sortCode} ${account.number}`,
    `Opening ${money(statement.opening)}`,
    ...rows.map(r => `${r.date}  ${r.description}  ${money(r.amount)}`),
    `Closing ${money(account.cleared)}`].join('\n');
  return ctx.text(200, body);
});

// ---------------------------------------------------------------------------
// Payments — the wizard, and nine of the planted defects
// ---------------------------------------------------------------------------

/** Step state, keyed by session. NB_D31 drops step two when the customer steps back. */
const wizards = new Map();

const wizardFor = (ctx) => {
  const token = ctx.cookies[SESSION_COOKIE] ?? 'anonymous';
  if (!wizards.has(token)) wizards.set(token, { payeeId: null, amount: null, reference: '' });
  return wizards.get(token);
};

app.get('/payments/transfer', ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const step = Number(ctx.query.step ?? 1);
  const state = wizardFor(ctx);
  const payees = user.customerId ? payeesFor(user.customerId) : [];

  // DEFECT NB_D31: arriving at step one again — which is what the Back link does — clears the
  // amount captured in step two. The payee survives and the amount does not, so the customer
  // reaches step three with an empty field and no warning.
  if (step === 1) state.amount = null;

  if (step === 2) {
    if (ctx.query.payeeId) state.payeeId = ctx.query.payeeId;
    return ctx.html(200, page(user, {
      title: 'Payment — amount', active: 'nav-payment',
      body: `<h1>How much?</h1>
      <p class="muted">Step 2 of 3 · paying ${escapeHtml(payees.find(p => p.id === state.payeeId)?.nickname ?? 'your payee')}</p>
      <form method="get" action="/payments/transfer" data-testid="amount-form">
        <input type="hidden" name="step" value="3">
        <label for="amount">Amount (£)</label>
        <input id="amount" name="amount" data-testid="amount" value="${escapeHtml(state.amount ?? '')}" required>
        <label for="reference">Reference the payee will see</label>
        <input id="reference" name="reference" data-testid="reference" maxlength="18" value="${escapeHtml(state.reference)}">
        <button type="submit" data-testid="amount-next">Continue</button>
      </form>
      <p><a href="/payments/transfer?step=1" data-testid="back-to-payee">Back</a></p>`
    }));
  }

  if (step === 3) {
    if (ctx.query.amount !== undefined) state.amount = ctx.query.amount;
    if (ctx.query.reference !== undefined) state.reference = ctx.query.reference;
    const payee = payees.find(p => p.id === state.payeeId);
    return ctx.html(200, page(user, {
      title: 'Payment — confirm', active: 'nav-payment',
      body: `<h1>Check and confirm</h1>
      <p class="muted">Step 3 of 3</p>
      <dl>
        <dt>To</dt><dd data-testid="confirm-payee">${payee ? payee.nickname : '<em>not selected</em>'}</dd>
        <dt>Amount</dt><dd class="num" data-testid="confirm-amount">£${escapeHtml(state.amount ?? '')}</dd>
        <dt>Reference</dt><dd data-testid="confirm-reference">${escapeHtml(state.reference)}</dd>
      </dl>
      <form method="post" action="/payments/transfer" data-testid="confirm-form">
        ${csrfField(ctx)}
        <input type="hidden" name="payeeId" value="${escapeHtml(state.payeeId ?? '')}">
        <input type="hidden" name="amount" value="${escapeHtml(state.amount ?? '')}">
        <input type="hidden" name="reference" value="${escapeHtml(state.reference)}">
        <button type="submit" data-testid="confirm-submit">Confirm payment</button>
      </form>
      <p><a href="/payments/transfer?step=2" data-testid="back-to-amount">Back</a></p>`
    }));
  }

  return ctx.html(200, page(user, {
    title: 'Make a payment', active: 'nav-payment',
    body: `<h1>Who are you paying?</h1>
    <p class="muted">Step 1 of 3</p>
    <form method="get" action="/payments/transfer" data-testid="payee-form">
      <input type="hidden" name="step" value="2">
      <label for="payeeId">Payee</label>
      <select id="payeeId" name="payeeId" data-testid="payee" required>
        <option value="">Choose a payee</option>
        ${payees.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.nickname)}</option>`).join('')}
      </select>
      <button type="submit" data-testid="payee-next">Continue</button>
    </form>
    <p><a href="/payees" data-testid="manage-payees">Manage payees</a></p>`
  }));
});

/** Everything the transfer endpoint gets wrong, in one place. */
async function doTransfer(ctx, { api }) {
  const body = await ctx.body();
  const user = api ? requireUser(ctx, { api: true }) : requireUser(ctx);
  if (!user) return null;

  // DEFECT NB_D25: the anti-forgery token is read and never required. A request without one
  // is accepted exactly as a request with one.
  const tokenOk = checkCsrf(ctx, body);

  const from = accountsFor(user.customerId ?? '')[0] ?? ACCOUNTS[0];
  const payee = PAYEES.find(p => p.id === body.payeeId);
  const raw = String(body.amount ?? '');

  if (raw.trim() === '') {
    // DEFECT NB_D12: the field is `required` in the markup only. The server takes an empty
    // amount as zero and carries on.
    //
    // DEFECT NB_D30 is below, for a malformed one.
  }
  if (raw !== '' && Number.isNaN(Number(raw))) {
    // DEFECT NB_D30: the internals leak. A caller learns the ORM, the table and the query.
    const stack = [
      'InvalidAmountError: could not coerce "' + raw + '" to numeric(12,2)',
      '    at NorthwindOrm.coerce (/srv/northwind/orm/numeric.js:184:11)',
      '    at PaymentRepository.debit (/srv/northwind/repo/payments.js:72:19)',
      '    SQL: UPDATE accounts SET cleared = cleared - $1 WHERE id = $2 RETURNING cleared',
      '    at PaymentService.transfer (/srv/northwind/service/payments.js:140:7)'
    ].join('\n');
    if (api) return ctx.json(500, { error: 'internal_error', message: stack }), null;
    return ctx.html(500, page(user, {
      title: 'Payment failed',
      body: `<h1>Something went wrong</h1><pre data-testid="error-detail">${escapeHtml(stack)}</pre>`
    })), null;
  }

  // DEFECT NB_D11: more than two decimals is accepted and truncated rather than refused.
  const amount = Math.trunc(Number(raw || 0) * 100) / 100;

  // DEFECT NB_D10: no lower bound. A negative amount moves money the other way.
  // (A real bank refuses anything at or below zero.)

  // DEFECT NB_D09: the daily limit is compared against this one payment rather than against
  // the day's cumulative total, so three payments of 4,000 clear a 5,000 daily limit.
  if (amount > LIMITS.perTransaction) {
    if (api) return ctx.json(422, { error: 'limit_exceeded', limit: LIMITS.perTransaction }), null;
    return ctx.html(422, page(user, {
      title: 'Payment refused',
      body: `<h1>Over your limit</h1><p data-testid="limit-error">The most you can send in one payment is £${money(LIMITS.perTransaction)}.</p>`
    })), null;
  }

  // DEFECT NB_D14: the balance is read, the check is made, and the write happens after an
  // await. Two payments in flight on the same account both see the balance before either
  // debit, so both pass and the account goes past its overdraft.
  const balanceBefore = from.cleared;
  const floor = -(from.arrangedOverdraft ?? 0);
  if (balanceBefore - amount < floor) {
    if (api) return ctx.json(422, { error: 'insufficient_funds', balance: balanceBefore }), null;
    return ctx.html(422, page(user, {
      title: 'Payment refused',
      body: `<h1>Not enough money</h1><p data-testid="funds-error">Your balance is £${money(balanceBefore)}.</p>`
    })), null;
  }
  // A real debit is a network round-trip to a database; this stands in for one. The window is
  // what makes the race reachable rather than theoretical.
  await new Promise(resolve => setTimeout(resolve, 15));

  // DEFECT NB_D15: the debit happens here, before the payee is checked, so a payment to an
  // unknown payee leaves the money withdrawn.
  from.cleared = Number((balanceBefore - amount).toFixed(2));
  const today = new Date().toISOString().slice(0, 10);
  const key = `${from.id}:${today}`;
  movedToday.set(key, (movedToday.get(key) ?? 0) + amount);

  // DEFECT NB_D34: a frozen account is not checked at all, so it still sends money.

  if (!payee) {
    if (api) return ctx.json(422, { error: 'unknown_payee' }), null;
    return ctx.html(422, page(user, {
      title: 'Payment refused',
      body: `<h1>We could not find that payee</h1><p data-testid="payee-error">Check the payee and try again.</p>`
    })), null;
  }

  // DEFECT NB_D13: no idempotency key. A resubmitted confirmation is a second payment.
  const payment = {
    id: `pmt-${payments.length + 1}`, reference: `NW${100000 + payments.length}`,
    accountId: from.id, payeeId: payee.id, amount,
    // DEFECT NB_D27: the reference is stored as typed and rendered unescaped on the statement.
    narrative: String(body.reference ?? ''),
    tokenPresented: tokenOk, at: new Date().toISOString()
  };
  payments.push(payment);
  TRANSACTIONS.push({
    id: `txn-${TRANSACTIONS.length + 1}`, accountId: from.id,
    date: today, description: `Payment to ${payee.nickname} — ${payment.narrative}`,
    amount: -amount, kind: 'debit', cleared: true
  });
  return { payment, payee, from, amount, body };
}

app.post('/payments/transfer', async ctx => {
  const result = await doTransfer(ctx, { api: false });
  if (!result) return;
  const user = currentUser(ctx);
  const { payment, payee, from } = result;
  // DEFECT NB_D26: the payee nickname and the reference are reflected unescaped here.
  return ctx.html(200, page(user, {
    title: 'Payment sent', active: 'nav-payment',
    body: `<h1 data-testid="payment-success">Payment sent</h1>
    <p data-testid="payment-reference">Your reference is ${escapeHtml(payment.reference)}.</p>
    <p>Paid <strong class="num" data-testid="paid-amount">£${money(payment.amount)}</strong>
       to ${payee.nickname} with the reference ${payment.narrative}.</p>
    <p>Your balance is now <strong class="num" data-testid="balance-after">£${money(from.cleared)}</strong>.</p>
    <p><a href="/accounts/${from.id}" data-testid="back-to-account">Back to the account</a></p>`
  }));
});

app.post('/api/payments/transfer', async ctx => {
  const result = await doTransfer(ctx, { api: true });
  if (!result) return;
  const { payment, from } = result;
  return ctx.json(201, {
    id: payment.id, reference: payment.reference, amount: payment.amount,
    balanceAfter: from.cleared, antiForgeryTokenPresented: payment.tokenPresented
  });
});

/**
 * DEFECT NB_D33: the confirmation screen is rendered from what was asked for rather than from
 * what happened. A payment the server refused still shows a success heading and a reference.
 */
app.get('/payments/confirm', ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const asked = String(ctx.query.amount ?? '0');
  const rejected = Number(asked) > LIMITS.perTransaction;
  const payee = PAYEES.find(p => p.id === ctx.query.payeeId);
  return ctx.html(200, page(user, {
    title: 'Payment confirmation', active: 'nav-payment',
    body: `<h1 data-testid="confirm-heading">Payment sent</h1>
    <p data-testid="confirm-outcome">Your reference is NW${200000 + Math.floor(Number(asked) || 0)}.</p>
    <p>Paid £${escapeHtml(asked)} to ${payee ? payee.nickname : 'your payee'}.</p>
    ${rejected ? '<!-- the server refused this payment; the screen above does not say so -->' : ''}
    <!--
      DEFECT NB_D32: this is a modal in every way that matters to a sighted mouse user and in
      no way that matters to anyone else. It has no role="dialog", no aria-modal, no
      aria-labelledby pointing at its heading, nothing moves focus into it when it opens, and
      Tab walks straight out of it into the page behind.
    -->
    <div data-testid="confirm-dialog" class="dialog"
         style="position:fixed;inset:20% 25%;background:#fff;border:1px solid #b9c6da;padding:24px;z-index:50">
      <h2 id="confirm-dialog-title">Keep this reference</h2>
      <p>Your payment reference is shown above. Keep it for your records.</p>
      <button type="button" data-testid="dialog-close" onclick="this.closest('.dialog').remove()">Close</button>
    </div>
    <div class="dialog-backdrop" style="position:fixed;inset:0;background:rgba(11,37,69,.35);z-index:40"></div>`
  }));
});

// ---------------------------------------------------------------------------
// Payees — NB_D20
// ---------------------------------------------------------------------------

app.get('/payees', ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const payees = user.customerId ? payeesFor(user.customerId) : PAYEES;
  return ctx.html(200, page(user, {
    title: 'Payees', active: 'nav-payees',
    body: `<h1>Saved payees</h1>
    <table data-testid="payees-table"><thead><tr><th>Nickname</th><th>Sort code</th><th>Number</th></tr></thead>
    <tbody>${payees.map(p => `<tr data-testid="payee-row"><td>${escapeHtml(p.nickname)}</td>
      <td>${escapeHtml(p.sortCode)}</td><td>${escapeHtml(p.number)}</td></tr>`).join('')}</tbody></table>
    <h2>Add a payee</h2>
    <form method="post" action="/payees" data-testid="add-payee-form">
      ${csrfField(ctx)}
      <label for="nickname">Nickname</label>
      <input id="nickname" name="nickname" data-testid="payee-nickname" required>
      <label for="sortCode">Sort code</label>
      <input id="sortCode" name="sortCode" data-testid="payee-sortcode" required>
      <label for="number">Account number</label>
      <input id="number" name="number" data-testid="payee-number" required>
      <button type="submit" data-testid="add-payee-submit">Add payee</button>
    </form>`
  }));
});

app.post('/payees', async ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const body = await ctx.body();
  const payee = {
    id: `pay-${PAYEES.length + 1}`, customerId: user.customerId ?? 'cus-1',
    nickname: String(body.nickname ?? ''), sortCode: String(body.sortCode ?? ''),
    number: String(body.number ?? '')
  };
  PAYEES.push(payee);
  // DEFECT NB_D26: the nickname is reflected unescaped on the way back.
  return ctx.html(201, page(user, {
    title: 'Payee added', active: 'nav-payees',
    body: `<h1>Payee added</h1><p data-testid="payee-added">${payee.nickname} is now on your list.</p>
    <p><a href="/payees">Back to payees</a></p>`
  }));
});

// DEFECT NB_D20: a payee list for any customer id.
app.get('/api/customers/:id/payees', ctx => {
  const user = requireUser(ctx, { api: true });
  if (!user) return;
  return ctx.json(200, { customerId: ctx.params.id, payees: payeesFor(ctx.params.id) });
});

// ---------------------------------------------------------------------------
// Transaction search — NB_D28
// ---------------------------------------------------------------------------

/** Stands in for a database. The filter is concatenated, which is the defect. */
function searchTransactions(accountIds, filter) {
  const where = String(filter ?? '');
  const query = `SELECT * FROM transactions WHERE account_id IN (${accountIds.map(i => `'${i}'`).join(',')}) AND description LIKE '%${where}%'`;
  // DEFECT NB_D28: the filter is concatenated into the query, and a quote changes its meaning.
  // Modelled rather than executed: a single quote ends the literal and the trailing OR matches
  // every row, including other customers' — which is what the real fault would do.
  const broken = /'/.test(where);
  const escaped = /(\bor\b|--|;|\bunion\b)/i.test(where);
  const rows = broken
    ? TRANSACTIONS.slice()
    : TRANSACTIONS.filter(t => accountIds.includes(t.accountId)
        && t.description.toLowerCase().includes(where.toLowerCase()));
  return { rows, query, leaked: broken, syntax: broken && escaped };
}

app.get('/transactions', ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const ids = (user.customerId ? accountsFor(user.customerId) : ACCOUNTS).map(a => a.id);
  const filter = ctx.query.q ?? '';
  const { rows, query, leaked } = searchTransactions(ids, filter);
  return ctx.html(200, page(user, {
    title: 'Search transactions', active: 'nav-transactions',
    body: `<h1>Search transactions</h1>
    <form method="get" action="/transactions" data-testid="search-form">
      <label for="q">Description contains</label>
      <input id="q" name="q" data-testid="search-q" value="${escapeHtml(String(filter))}">
      <button type="submit" data-testid="search-submit">Search</button>
    </form>
    ${leaked ? `<pre data-testid="search-error">SQL syntax error near: ${escapeHtml(query)}</pre>` : ''}
    <table data-testid="search-results"><thead><tr><th>Date</th><th>Account</th><th>Description</th><th>Amount</th></tr></thead>
    <tbody>${rows.map(t => `<tr data-testid="result-row"><td>${escapeHtml(t.date)}</td>
      <td>${escapeHtml(t.accountId)}</td><td>${t.description}</td>
      <td class="num">£${money(t.amount)}</td></tr>`).join('')}</tbody></table>`
  }));
});

app.get('/api/transactions', ctx => {
  const user = requireUser(ctx, { api: true });
  if (!user) return;
  const ids = (user.customerId ? accountsFor(user.customerId) : ACCOUNTS).map(a => a.id);
  const { rows, query, leaked, syntax } = searchTransactions(ids, ctx.query.q ?? '');
  if (syntax) return ctx.json(500, { error: 'sql_error', query, message: `unterminated quoted string in: ${query}` });
  return ctx.json(200, { count: rows.length, leakedOtherAccounts: leaked, transactions: rows });
});

// ---------------------------------------------------------------------------
// International payments — NB_D04 (inverted rate) and NB_D05 (rounding order)
// ---------------------------------------------------------------------------

function convert(amountGbp, currency) {
  const rate = rateFor(currency);
  if (!rate) return null;
  // DEFECT NB_D04: the rate is applied inverted. 100 GBP at 1.1740 EUR per GBP should be
  // 117.40 EUR, and this divides instead.
  const converted = amountGbp / rate.perGbp;
  // DEFECT NB_D05: rounded to two decimals before the fee, so the fee is taken on a rounded
  // figure and the customer is charged on the wrong base.
  const rounded = Number(converted.toFixed(2));
  const fee = Number((rounded * (rate.feePercent / 100)).toFixed(2));
  return { rate: rate.perGbp, feePercent: rate.feePercent, converted: rounded, fee,
           receives: Number((rounded - fee).toFixed(2)) };
}

app.get('/payments/international', ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const amount = Number(ctx.query.amount ?? 0);
  const currency = String(ctx.query.currency ?? 'EUR').toUpperCase();
  const quote = amount > 0 ? convert(amount, currency) : null;
  return ctx.html(200, page(user, {
    title: 'International payment', active: 'nav-international',
    body: `<h1>Send money abroad</h1>
    <p class="muted">The rate is quoted as units of the destination currency per £1. Our fee is
       taken from the converted amount.</p>
    <form method="get" action="/payments/international" data-testid="fx-form">
      <label for="amount">Amount to send (£)</label>
      <input id="amount" name="amount" data-testid="fx-amount" value="${escapeHtml(String(ctx.query.amount ?? ''))}" required>
      <label for="currency">Destination currency</label>
      <select id="currency" name="currency" data-testid="fx-currency">
        ${FX_RATES.map(r => `<option value="${r.currency}"${r.currency === currency ? ' selected' : ''}>${r.currency}</option>`).join('')}
      </select>
      <button type="submit" data-testid="fx-quote">Get a quote</button>
    </form>
    ${quote ? `<dl>
      <dt>Rate</dt><dd class="num" data-testid="fx-rate">${quote.rate.toFixed(4)} ${escapeHtml(currency)} per £1</dd>
      <dt>Converted</dt><dd class="num" data-testid="fx-converted">${quote.converted.toFixed(2)} ${escapeHtml(currency)}</dd>
      <dt>Our fee (${quote.feePercent}%)</dt><dd class="num" data-testid="fx-fee">${quote.fee.toFixed(2)} ${escapeHtml(currency)}</dd>
      <dt>They receive</dt><dd class="num" data-testid="fx-receives">${quote.receives.toFixed(2)} ${escapeHtml(currency)}</dd>
    </dl>` : ''}`
  }));
});

app.get('/api/payments/international', ctx => {
  const user = requireUser(ctx, { api: true });
  if (!user) return;
  const amount = Number(ctx.query.amount ?? 0);
  const quote = convert(amount, String(ctx.query.currency ?? 'EUR'));
  if (!quote) return ctx.json(422, { error: 'unsupported_currency' });
  return ctx.json(200, { sentGbp: amount, currency: String(ctx.query.currency).toUpperCase(), ...quote });
});

// ---------------------------------------------------------------------------
// Loans — NB_D06 (schedule does not reconcile) and NB_D07 (no rebate)
// ---------------------------------------------------------------------------

function schedule(loan) {
  const monthly = loan.annualRate / 12;
  const n = loan.termMonths;
  const exact = loan.principal * monthly / (1 - Math.pow(1 + monthly, -n));
  const instalment = Number(exact.toFixed(2));
  const rows = [];
  let outstanding = loan.principal;
  for (let i = 1; i <= n; i++) {
    const interest = Number((outstanding * monthly).toFixed(2));
    let principal = Number((instalment - interest).toFixed(2));
    let due = instalment;
    if (i === n) {
      // DEFECT NB_D06: every rounding difference across 24 months is dumped into the final
      // instalment instead of being spread, so the schedule's total does not equal
      // instalment × term and the last payment is visibly wrong.
      principal = Number(outstanding.toFixed(2));
      due = Number((principal + interest).toFixed(2));
    }
    outstanding = Number((outstanding - principal).toFixed(2));
    rows.push({ n: i, due, interest, principal, outstanding });
  }
  return { instalment, rows, total: Number(sum(rows.map(r => r.due)).toFixed(2)) };
}

app.get('/loans', ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const loan = loanFor(user.customerId ?? 'cus-1');
  if (!loan) return ctx.html(200, page(user, { title: 'Loans', active: 'nav-loans', body: '<h1>Loans</h1><p data-testid="no-loans">You have no loans.</p>' }));
  return ctx.html(200, page(user, {
    title: 'Loans', active: 'nav-loans',
    body: `<h1>Personal loan</h1>
    <dl>
      <dt>Advanced</dt><dd class="num" data-testid="loan-principal">£${money(loan.principal)}</dd>
      <dt>Rate</dt><dd data-testid="loan-rate">${(loan.annualRate * 100).toFixed(2)}% a year</dd>
      <dt>Term</dt><dd data-testid="loan-term">${loan.termMonths} months</dd>
      <dt>Paid so far</dt><dd data-testid="loan-paid">${loan.paidInstalments} instalments</dd>
    </dl>
    <p><a href="/loans/${loan.id}/schedule" data-testid="schedule-link">See the schedule</a>
       · <a href="/loans/${loan.id}/settle" data-testid="settle-link">Settle early</a></p>`
  }));
});

app.get('/loans/:id/schedule', ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const loan = LOANS.find(l => l.id === ctx.params.id);
  if (!loan) return ctx.html(404, page(user, { title: 'Not found', body: '<h1>No such loan</h1>' }));
  const { instalment, rows, total } = schedule(loan);
  return ctx.html(200, page(user, {
    title: 'Repayment schedule', active: 'nav-loans',
    body: `<h1>Repayment schedule</h1>
    <p class="muted">Every instalment is the same amount; the total repayable is that amount
       multiplied by the term.</p>
    <dl>
      <dt>Monthly instalment</dt><dd class="num" data-testid="loan-instalment">£${money(instalment)}</dd>
      <dt>Instalments</dt><dd class="num" data-testid="loan-count">${rows.length}</dd>
      <dt>Total repayable</dt><dd class="num" data-testid="loan-total">£${money(total)}</dd>
    </dl>
    <table data-testid="schedule-table"><thead><tr><th>#</th><th>Due</th><th>Interest</th><th>Principal</th><th>Outstanding</th></tr></thead>
    <tbody>${rows.map(r => `<tr data-testid="schedule-row"><td>${r.n}</td>
      <td class="num">£${money(r.due)}</td><td class="num">£${money(r.interest)}</td>
      <td class="num">£${money(r.principal)}</td><td class="num">£${money(r.outstanding)}</td></tr>`).join('')}</tbody></table>`
  }));
});

app.get('/api/loans/:id/schedule', ctx => {
  const user = requireUser(ctx, { api: true });
  if (!user) return;
  const loan = LOANS.find(l => l.id === ctx.params.id);
  if (!loan) return ctx.json(404, { error: 'not_found' });
  const { instalment, rows, total } = schedule(loan);
  return ctx.json(200, { loanId: loan.id, instalment, instalments: rows.length, totalRepayable: total, rows });
});

app.get('/loans/:id/settle', ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const loan = LOANS.find(l => l.id === ctx.params.id);
  if (!loan) return ctx.html(404, page(user, { title: 'Not found', body: '<h1>No such loan</h1>' }));
  const { rows } = schedule(loan);
  const remaining = rows.slice(loan.paidInstalments);
  const outstanding = rows[loan.paidInstalments - 1]?.outstanding ?? loan.principal;
  // DEFECT NB_D07: the quote adds every penny of future interest instead of rebating the
  // unearned portion, so settling early costs the same as running to term.
  const futureInterest = Number(sum(remaining.map(r => r.interest)).toFixed(2));
  const quote = Number((outstanding + futureInterest).toFixed(2));
  return ctx.html(200, page(user, {
    title: 'Early settlement', active: 'nav-loans',
    body: `<h1>Settle your loan early</h1>
    <p class="muted">Settling early rebates the interest you have not yet been charged for.</p>
    <dl>
      <dt>Outstanding principal</dt><dd class="num" data-testid="settle-outstanding">£${money(outstanding)}</dd>
      <dt>Interest not yet charged</dt><dd class="num" data-testid="settle-future-interest">£${money(futureInterest)}</dd>
      <dt>Rebate applied</dt><dd class="num" data-testid="settle-rebate">£0.00</dd>
      <dt>Amount to settle</dt><dd class="num" data-testid="settle-quote">£${money(quote)}</dd>
    </dl>`
  }));
});

app.get('/api/loans/:id/settle', ctx => {
  const user = requireUser(ctx, { api: true });
  if (!user) return;
  const loan = LOANS.find(l => l.id === ctx.params.id);
  if (!loan) return ctx.json(404, { error: 'not_found' });
  const { rows } = schedule(loan);
  const remaining = rows.slice(loan.paidInstalments);
  const outstanding = rows[loan.paidInstalments - 1]?.outstanding ?? loan.principal;
  const futureInterest = Number(sum(remaining.map(r => r.interest)).toFixed(2));
  return ctx.json(200, {
    loanId: loan.id, outstandingPrincipal: outstanding, interestNotYetCharged: futureInterest,
    rebate: 0, settlementQuote: Number((outstanding + futureInterest).toFixed(2))
  });
});

// ---------------------------------------------------------------------------
// Cards and disputes
// ---------------------------------------------------------------------------

app.get('/cards', ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const ids = (user.customerId ? accountsFor(user.customerId) : ACCOUNTS).map(a => a.id);
  const cards = CARDS.filter(c => ids.includes(c.accountId));
  return ctx.html(200, page(user, {
    title: 'Cards', active: 'nav-cards',
    body: `<h1>Your cards</h1>
    ${cards.map(c => `<div data-testid="card">
      <p data-testid="card-masked">•••• •••• •••• ${escapeHtml(c.number.slice(-4))} · expires ${escapeHtml(c.expiry)}</p>
      <p>Daily limit £${money(c.dailyLimit)} · ${escapeHtml(c.status)}</p>
      <form method="post" action="/cards/${c.id}/freeze" data-testid="freeze-card-form">
        ${csrfField(ctx)}
        <button type="submit" data-testid="freeze-card">${c.status === 'active' ? 'Freeze' : 'Unfreeze'} this card</button>
      </form></div>`).join('') || '<p data-testid="no-cards">No cards on this sign-in.</p>'}`
  }));
});

app.post('/cards/:id/freeze', async ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  await ctx.body();
  const card = CARDS.find(c => c.id === ctx.params.id);
  if (!card) return ctx.html(404, page(user, { title: 'Not found', body: '<h1>No such card</h1>' }));
  card.status = card.status === 'active' ? 'frozen' : 'active';
  return ctx.redirect('/cards');
});

app.get('/disputes', ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const ids = (user.customerId ? accountsFor(user.customerId) : ACCOUNTS).map(a => a.id);
  const debits = TRANSACTIONS.filter(t => ids.includes(t.accountId) && t.amount < 0);
  return ctx.html(200, page(user, {
    title: 'Disputes', active: 'nav-disputes',
    body: `<h1>Dispute a transaction</h1>
    <form method="post" action="/disputes" data-testid="dispute-form">
      ${csrfField(ctx)}
      <label for="txn">Transaction</label>
      <select id="txn" name="txn" data-testid="dispute-txn" required>
        ${debits.map(t => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.date)} — ${escapeHtml(t.description)} (£${money(t.amount)})</option>`).join('')}
      </select>
      <label for="reason">Why are you disputing it?</label>
      <textarea id="reason" name="reason" data-testid="dispute-reason" required></textarea>
      <button type="submit" data-testid="dispute-submit">Raise a dispute</button>
    </form>`
  }));
});

app.post('/disputes', async ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const body = await ctx.body();
  return ctx.html(201, page(user, {
    title: 'Dispute raised', active: 'nav-disputes',
    body: `<h1>Dispute raised</h1>
    <p data-testid="dispute-raised">We will look into ${escapeHtml(String(body.txn ?? ''))} and write to you within 15 days.</p>`
  }));
});

// ---------------------------------------------------------------------------
// Back office and supervisor tools — NB_D18, NB_D19
// ---------------------------------------------------------------------------

app.get('/backoffice', ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  if (!isStaff(user)) {
    return ctx.html(403, page(user, {
      title: 'Not for you', body: '<h1>Staff only</h1><p data-testid="not-staff">This area is for bank staff.</p>'
    }));
  }
  return ctx.html(200, page(user, {
    title: 'Back office', active: 'nav-backoffice',
    body: `<h1>Back office</h1>
    <p class="muted">Signed in as ${escapeHtml(user.role)}.</p>
    <table data-testid="customers-table"><thead><tr><th>Customer</th><th>Since</th><th>Accounts</th></tr></thead>
    <tbody>${CUSTOMERS.map(c => `<tr data-testid="customer-row"><td>${escapeHtml(c.name)}</td>
      <td>${escapeHtml(c.since)}</td>
      <td>${accountsFor(c.id).map(a => `<a href="/accounts/${a.id}">${escapeHtml(a.name)}</a>`).join(', ')}</td></tr>`).join('')}</tbody></table>`
  }));
});

/**
 * Offered only to a supervisor in the navigation, which is the application declaring these two
 * controls privileged. NB_D18 and NB_D19 are that the endpoints behind them do not agree.
 */
app.get('/admin', ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  if (user.role !== 'supervisor') {
    return ctx.html(403, page(user, {
      title: 'Not for you', body: '<h1>Supervisors only</h1><p data-testid="not-supervisor">You cannot use these tools.</p>'
    }));
  }
  return ctx.html(200, page(user, {
    title: 'Supervisor tools', active: 'nav-admin',
    body: `<h1>Supervisor tools</h1>
    <h2>Adjust a balance</h2>
    <form method="post" action="/admin/adjust" data-testid="adjust-form">
      ${csrfField(ctx)}
      <label for="accountId">Account</label>
      <select id="accountId" name="accountId" data-testid="adjust-account">
        ${ACCOUNTS.map(a => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.id)} — ${escapeHtml(a.name)}</option>`).join('')}
      </select>
      <label for="delta">Adjustment (£, may be negative)</label>
      <input id="delta" name="delta" data-testid="adjust-delta" required>
      <label for="note">Reason</label>
      <input id="note" name="note" data-testid="adjust-note" required>
      <button type="submit" data-testid="adjust-submit">Apply adjustment</button>
    </form>
    <h2>Freeze an account</h2>
    <form method="post" action="/admin/freeze" data-testid="freeze-form">
      ${csrfField(ctx)}
      <label for="freezeAccount">Account</label>
      <select id="freezeAccount" name="accountId" data-testid="freeze-account">
        ${ACCOUNTS.map(a => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.id)} — ${escapeHtml(a.status)}</option>`).join('')}
      </select>
      <button type="submit" data-testid="freeze-submit">Freeze or unfreeze</button>
    </form>`
  }));
});

// DEFECT NB_D18: the only check is that somebody is signed in. A teller reaches it.
app.post('/admin/adjust', async ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const body = await ctx.body();
  const account = findAccount(body.accountId);
  if (!account) return ctx.json(404, { error: 'not_found' });
  const delta = Number(body.delta ?? 0);
  account.cleared = Number((account.cleared + delta).toFixed(2));
  return ctx.html(200, page(user, {
    title: 'Adjusted', active: 'nav-admin',
    body: `<h1>Balance adjusted</h1>
    <p data-testid="adjust-result">${escapeHtml(account.id)} is now £${money(account.cleared)}.</p>`
  }));
});

app.post('/api/admin/adjust', async ctx => {
  const user = requireUser(ctx, { api: true });
  if (!user) return;
  const body = await ctx.body();
  const account = findAccount(body.accountId);
  if (!account) return ctx.json(404, { error: 'not_found' });
  account.cleared = Number((account.cleared + Number(body.delta ?? 0)).toFixed(2));
  return ctx.json(200, { accountId: account.id, cleared: account.cleared, adjustedBy: user.username });
});

// DEFECT NB_D19: the auditor is read-only in the interface and this accepts them.
app.post('/admin/freeze', async ctx => {
  const user = requireUser(ctx);
  if (!user) return;
  const body = await ctx.body();
  const account = findAccount(body.accountId);
  if (!account) return ctx.json(404, { error: 'not_found' });
  account.status = account.status === 'open' ? 'frozen' : 'open';
  return ctx.html(200, page(user, {
    title: 'Account status changed', active: 'nav-admin',
    body: `<h1>Status changed</h1>
    <p data-testid="freeze-result">${escapeHtml(account.id)} is now ${escapeHtml(account.status)}.</p>`
  }));
});

app.post('/api/admin/freeze', async ctx => {
  const user = requireUser(ctx, { api: true });
  if (!user) return;
  const body = await ctx.body();
  const account = findAccount(body.accountId);
  if (!account) return ctx.json(404, { error: 'not_found' });
  account.status = account.status === 'open' ? 'frozen' : 'open';
  return ctx.json(200, { accountId: account.id, status: account.status, changedBy: user.username });
});

// ---------------------------------------------------------------------------
// What the lab itself needs
// ---------------------------------------------------------------------------

app.get('/api/limits', ctx => ctx.json(200, { ...LIMITS, movedToday: Object.fromEntries(movedToday) }));
app.get('/api/payments', ctx => ctx.json(200, { count: payments.length, payments }));

app.post('/__reset', ctx => {
  sessions.clear(); wizards.clear(); resetTokens.clear();
  payments.length = 0; movedToday.clear(); failedSignIns = 0;
  // Balances, transactions, payees and card states back to their opening values. A lab that
  // cannot return to a known state cannot be measured twice, and every money defect here is
  // only checkable against the figures the screens were designed around.
  restoreOpeningState();
  return ctx.json(200, { reset: true });
});

app.listen(PORT);
