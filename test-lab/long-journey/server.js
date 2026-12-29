// Harbour Lending: two twelve-page journeys, for measuring whether the product reaches and
// tests every page of a long flow rather than only the first.
//
// The planted defects are in target.json, written before this file. Everything else here is
// meant to be correct, so a failure on steps 1 to 7 of either journey is a false positive.
//
// - Loan application: /loan?step=N. Each step is its own GET form; the server validates the
//   answers, keeps them in the session and redirects to the next step's clean address.
// - Onboarding: /onboard/<page>. Each page posts to itself; the server validates, keeps the
//   answers and answers 303 with the next page.
// - Any page past the first redirects to the first page of its journey unless the pages before
//   it were completed in this session, as a real application would.

import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT || 4980);
const USER = { username: 'broker', password: 'Harbour!2026' };
const sessions = new Map();

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---- the journeys -------------------------------------------------------------------------
// Each field: name, label, type, required, and the server's own checks. `label: null` is the
// planted unlabelled box (LJ_D02). `serverMax: false` and `serverFormat: false` and
// `serverRequired: false` are the planted gaps between what the page declares and what the
// server enforces (LJ_D01, LJ_D04, LJ_D05).
const LOAN = [
  { title: 'Business name', fields: [{ name: 'businessName', label: 'Registered business name', type: 'text', maxlength: 80 }] },
  { title: 'Company number', fields: [{ name: 'companyNumber', label: 'Company number (8 digits)', type: 'text', pattern: '[0-9]{8}' }] },
  { title: 'Contact email', fields: [{ name: 'contactEmail', label: 'Contact email', type: 'email' }] },
  { title: 'Phone', fields: [{ name: 'phone', label: 'Phone number', type: 'tel', pattern: '[0-9 +]{7,15}' }] },
  { title: 'Amount', fields: [{ name: 'amount', label: 'Amount to borrow (GBP)', type: 'number', min: 1000, max: 500000 }] },
  { title: 'Purpose', fields: [{ name: 'purpose', label: 'Purpose of the loan', type: 'select', options: ['Working capital', 'Equipment', 'Premises', 'Refinancing'] }] },
  { title: 'Start date', fields: [{ name: 'startDate', label: 'Preferred start date', type: 'date' }] },
  { title: 'Term', fields: [{ name: 'term', label: 'Repayment term (months)', type: 'number', min: 12, max: 360, serverMax: false }] },
  { title: 'Turnover', fields: [{ name: 'turnover', label: 'Annual turnover (GBP)', type: 'number', min: 0, max: 100000000 }] },
  { title: 'Collateral', fields: [{ name: 'collateral', label: null, placeholder: 'Describe the collateral offered', type: 'textarea', maxlength: 500 }] },
  { title: 'Guarantor', fields: [{ name: 'guarantor', label: 'Guarantor full name', type: 'text', maxlength: 80 }] },
  { title: 'Declaration', fields: [{ name: 'declaration', label: 'I confirm the answers are true', type: 'checkbox' }], final: true }
];

const ONBOARD = [
  { slug: 'business', title: 'Business', fields: [{ name: 'tradingName', label: 'Trading name', type: 'text', maxlength: 80 }] },
  { slug: 'contact', title: 'Contact', fields: [{ name: 'contactName', label: 'Main contact name', type: 'text', maxlength: 80 }] },
  { slug: 'address', title: 'Address', fields: [{ name: 'postcode', label: 'Postcode', type: 'text', pattern: '[A-Za-z0-9 ]{5,8}' }] },
  { slug: 'ownership', title: 'Ownership', fields: [{ name: 'owners', label: 'Number of owners', type: 'number', min: 1, max: 20 }] },
  { slug: 'trading', title: 'Trading history', fields: [{ name: 'yearsTrading', label: 'Years trading', type: 'number', min: 0, max: 200 }] },
  { slug: 'turnover', title: 'Turnover band', fields: [{ name: 'band', label: 'Turnover band', type: 'select', options: ['Under 100k', '100k to 1m', 'Over 1m'] }] },
  { slug: 'banking', title: 'Banking', fields: [{ name: 'sortCode', label: 'Sort code (6 digits)', type: 'text', pattern: '[0-9]{6}' }] },
  { slug: 'premises', title: 'Premises', fields: [{ name: 'premises', label: 'Premises', type: 'radio', options: ['Owned', 'Leased'] }] },
  { slug: 'references', title: 'References', fields: [{ name: 'refereeEmail', label: 'Referee email', type: 'email', serverFormat: false }] },
  { slug: 'insurance', title: 'Insurance', fields: [{ name: 'policy', label: 'Insurance policy number', type: 'text', maxlength: 30 }] },
  { slug: 'consents', title: 'Consents', fields: [{ name: 'creditCheck', label: 'I consent to a credit check', type: 'checkbox', serverRequired: false }] },
  { slug: 'review', title: 'Review', fields: [], final: true, wide: true }
];

// ---- validation -----------------------------------------------------------------------------
function check(field, raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  const name = field.label || field.placeholder;
  const required = field.serverRequired !== false;
  if (field.type === 'checkbox') return !required || raw === 'on' ? null : `${name}: tick this box to continue.`;
  if (!value) return required ? `${name} is required.` : null;
  if (field.maxlength && value.length > field.maxlength) return `${name} must be at most ${field.maxlength} characters.`;
  if (field.pattern && !new RegExp(`^(?:${field.pattern})$`).test(value)) return `${name} is not in the expected format.`;
  if (field.type === 'email' && field.serverFormat !== false && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return `${name} must be an email address.`;
  if (field.type === 'number') {
    if (!/^-?\d+(\.\d+)?$/.test(value)) return `${name} must be a number.`;
    const n = Number(value);
    if (field.min !== undefined && n < field.min) return `${name} must be at least ${field.min}.`;
    if (field.max !== undefined && field.serverMax !== false && n > field.max) return `${name} must be at most ${field.max}.`;
  }
  if (field.type === 'date' && Number.isNaN(Date.parse(value))) return `${name} must be a date.`;
  if (field.type === 'select' || field.type === 'radio') return field.options.includes(value) ? null : `Choose a ${name.toLowerCase()}.`;
  return null;
}

// ---- rendering ------------------------------------------------------------------------------
function page(title, body, { wide = false } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Harbour Lending</title>
<style>
body{font-family:system-ui,sans-serif;margin:0;color:#1a1a1a;background:#fff}
header{background:#0d3b66;color:#fff;padding:12px 16px}
header a{color:#fff}
main{max-width:640px;margin:0 auto;padding:16px}
label{display:block;font-weight:600;margin:12px 0 4px}
input,select,textarea{font:inherit;padding:6px;border:1px solid #555;border-radius:4px;max-width:100%;box-sizing:border-box;width:100%}
input[type=checkbox],input[type=radio]{width:auto}
.check label{display:inline;font-weight:600;margin-left:6px}
button{font:inherit;padding:8px 16px;margin-top:16px;background:#0d3b66;color:#fff;border:0;border-radius:4px}
.error{color:#a4000f;margin-top:8px}
.progress{color:#333}
${wide ? 'table.summary{min-width:900px;border-collapse:collapse}' : 'table.summary{width:100%;border-collapse:collapse}'}
table.summary td,table.summary th{border:1px solid #888;padding:4px;text-align:left}
</style></head><body>
<header><a href="/home">Harbour Lending</a> · <a href="/logout">Sign out</a></header>
<main>${body}</main></body></html>`;
}

function control(field, value, error) {
  const id = field.name;
  const described = error ? ` aria-invalid="true" aria-describedby="${id}-error"` : '';
  const common = `id="${id}" name="${id}" required${described}`;
  const labelled = field.label ? `<label for="${id}">${esc(field.label)}</label>` : '';
  let input;
  switch (field.type) {
    case 'select':
      input = `<select ${common}><option value="">Choose…</option>${field.options.map(o => `<option${o === value ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
      break;
    case 'radio':
      input = `<fieldset><legend>${esc(field.label)}</legend>${field.options.map((o, i) =>
        `<div class="check"><input type="radio" id="${id}-${i}" name="${id}" value="${esc(o)}" required${o === value ? ' checked' : ''}><label for="${id}-${i}">${esc(o)}</label></div>`).join('')}</fieldset>`;
      return input + (error ? `<p class="error" id="${id}-error" role="alert">${esc(error)}</p>` : '');
    case 'checkbox':
      input = `<div class="check"><input type="checkbox" ${common}${value === 'on' ? ' checked' : ''}><label for="${id}">${esc(field.label)}</label></div>`;
      return input + (error ? `<p class="error" id="${id}-error" role="alert">${esc(error)}</p>` : '');
    case 'textarea':
      input = `<textarea ${common}${field.maxlength ? ` maxlength="${field.maxlength}"` : ''}${field.placeholder ? ` placeholder="${esc(field.placeholder)}"` : ''}>${esc(value)}</textarea>`;
      break;
    default: {
      const extra = ['min', 'max', 'maxlength', 'pattern'].filter(k => field[k] !== undefined).map(k => ` ${k}="${esc(field[k])}"`).join('');
      input = `<input type="${field.type}" ${common}${extra} value="${esc(value)}"${field.placeholder ? ` placeholder="${esc(field.placeholder)}"` : ''}>`;
    }
  }
  return labelled + input + (error ? `<p class="error" id="${id}-error" role="alert">${esc(error)}</p>` : '');
}

function summaryTable(rows) {
  return `<table class="summary"><thead><tr><th scope="col">Question</th><th scope="col">Answer</th><th scope="col">Section</th><th scope="col">Checked</th></tr></thead><tbody>${
    rows.map(([q, a, s]) => `<tr><td>${esc(q)}</td><td>${esc(a)}</td><td>${esc(s)}</td><td>Yes</td></tr>`).join('')}</tbody></table>`;
}

// ---- loan: GET steps ------------------------------------------------------------------------
function loanPage(res, s, n, answers, errors = {}) {
  const step = LOAN[n - 1];
  const summary = step.final
    ? `<h2>Your answers</h2>${summaryTable(LOAN.slice(0, -1).flatMap(st => st.fields.map(f => [f.label || f.placeholder, s.loan[f.name], st.title])))}`
    : '';
  const fields = step.fields.map(f => control(f, answers[f.name] ?? s.loan[f.name], errors[f.name])).join('');
  const form = step.final
    ? `<form method="post" action="/loan/submit">${fields}<button type="submit">Submit application</button></form>`
    : `<form method="get" action="/loan"><input type="hidden" name="step" value="${n}"><input type="hidden" name="go" value="1">${fields}<button type="submit">Continue</button></form>`;
  const back = n > 1 ? `<p><a href="/loan?step=${n - 1}">Back</a></p>` : '';
  send(res, 200, page(`Loan application: ${step.title}`, `<h1>Loan application: ${esc(step.title)}</h1><p class="progress">Step ${n} of ${LOAN.length}</p>${summary}${form}${back}`));
}

function loan(req, res, s, url) {
  const n = Number(url.searchParams.get('step') || '1');
  if (!Number.isInteger(n) || n < 1 || n > LOAN.length) return redirect(res, '/loan?step=1');
  if (n > s.loanDone + 1) return redirect(res, '/loan?step=1');
  const step = LOAN[n - 1];
  if (url.searchParams.get('go') === '1' && !step.final) {
    const answers = Object.fromEntries(step.fields.map(f => [f.name, url.searchParams.get(f.name) ?? '']));
    const errors = Object.fromEntries(step.fields.map(f => [f.name, check(f, answers[f.name])]).filter(([, e]) => e));
    if (Object.keys(errors).length) return loanPage(res, s, n, answers, errors);
    for (const f of step.fields) s.loan[f.name] = answers[f.name].trim();
    s.loanDone = Math.max(s.loanDone, n);
    return redirect(res, `/loan?step=${n + 1}`);
  }
  // DEFECT LJ_D03: returning to step 10 forgets the guarantor already given on step 11.
  if (n === 10) s.loan.guarantor = '';
  return loanPage(res, s, n, {});
}

function loanSubmit(req, res, s, form) {
  if (s.loanDone < LOAN.length - 1) return redirect(res, '/loan?step=1');
  const f = LOAN[LOAN.length - 1].fields[0];
  const error = check(f, form.get(f.name));
  if (error) return loanPage(res, s, LOAN.length, { [f.name]: form.get(f.name) }, { [f.name]: error });
  s.loanDone = 0; s.loan = {};
  redirect(res, '/loan/done');
}

// ---- onboarding: POST, then 303 --------------------------------------------------------------
function onboardPage(res, s, index, answers, errors = {}, status = 200) {
  const step = ONBOARD[index];
  const fields = step.fields.map(f => control(f, answers[f.name] ?? s.onboard[f.name], errors[f.name])).join('');
  const summary = step.final
    ? `<h2>Your answers</h2>${summaryTable(ONBOARD.slice(0, -1).flatMap(st => st.fields.map(f => [f.label, s.onboard[f.name], st.title])))}`
    : '';
  const action = step.final ? '/onboard/submit' : `/onboard/${step.slug}`;
  const back = index > 0 ? `<p><a href="/onboard/${ONBOARD[index - 1].slug}">Back</a></p>` : '';
  send(res, status, page(`Onboarding: ${step.title}`,
    `<h1>Onboarding: ${esc(step.title)}</h1><p class="progress">Page ${index + 1} of ${ONBOARD.length}</p>${summary}<form method="post" action="${action}">${fields}<button type="submit">${step.final ? 'Submit onboarding' : 'Save and continue'}</button></form>${back}`,
    { wide: step.wide }));
}

function onboard(req, res, s, slug, form) {
  const index = ONBOARD.findIndex(st => st.slug === slug);
  if (index < 0) return notFound(res);
  if (index > s.onboardDone) return redirect(res, `/onboard/${ONBOARD[0].slug}`);
  const step = ONBOARD[index];
  if (req.method === 'POST' && !step.final) {
    const answers = Object.fromEntries(step.fields.map(f => [f.name, form.get(f.name) ?? '']));
    const errors = Object.fromEntries(step.fields.map(f => [f.name, check(f, answers[f.name])]).filter(([, e]) => e));
    if (Object.keys(errors).length) return onboardPage(res, s, index, answers, errors, 422);
    for (const f of step.fields) s.onboard[f.name] = answers[f.name].trim();
    s.onboardDone = Math.max(s.onboardDone, index + 1);
    return redirect(res, `/onboard/${ONBOARD[index + 1].slug}`, 303);
  }
  onboardPage(res, s, index, {});
}

// ---- plumbing -------------------------------------------------------------------------------
function send(res, status, html, headers = {}) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(html);
}
function redirect(res, to, status = 302, headers = {}) { res.writeHead(status, { location: to, ...headers }); res.end(); }
function notFound(res) { send(res, 404, page('Not found', '<h1>Not found</h1><p><a href="/home">Home</a></p>')); }

function session(req) {
  const sid = /(?:^|;\s*)sid=([a-f0-9]{32})/.exec(req.headers.cookie || '')?.[1];
  return sid && sessions.get(sid) ? { sid, s: sessions.get(sid) } : null;
}

function body(req) {
  return new Promise(resolve => {
    let data = '';
    req.on('data', chunk => { data += chunk; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => resolve(new URLSearchParams(data)));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const form = req.method === 'POST' ? await body(req) : new URLSearchParams();
  if (url.pathname === '/health') return send(res, 200, 'ok', { 'content-type': 'text/plain' });

  if (url.pathname === '/login') {
    if (req.method === 'POST') {
      if (form.get('username') === USER.username && form.get('password') === USER.password) {
        const sid = crypto.randomBytes(16).toString('hex');
        sessions.set(sid, { loan: {}, loanDone: 0, onboard: {}, onboardDone: 0 });
        return redirect(res, '/home', 303, { 'set-cookie': `sid=${sid}; HttpOnly; SameSite=Lax; Path=/` });
      }
      return send(res, 401, page('Sign in', `<h1>Sign in</h1><p class="error" role="alert">The username or password is wrong.</p>${loginForm()}`));
    }
    return send(res, 200, page('Sign in', `<h1>Sign in</h1>${loginForm()}`));
  }

  const current = session(req);
  if (!current) return redirect(res, '/login');
  const { s } = current;

  if (url.pathname === '/logout') {
    sessions.delete(current.sid);
    return redirect(res, '/login', 302, { 'set-cookie': 'sid=; Max-Age=0; Path=/' });
  }
  if (url.pathname === '/' || url.pathname === '/home') {
    return send(res, 200, page('Home', `<h1>Harbour Lending</h1><p>Signed in as ${esc(USER.username)}.</p>
<ul><li><a href="/loan?step=1">Start a loan application</a></li><li><a href="/onboard/business">Start business onboarding</a></li></ul>`));
  }
  if (url.pathname === '/loan' && req.method === 'GET') return loan(req, res, s, url);
  if (url.pathname === '/loan/submit' && req.method === 'POST') return loanSubmit(req, res, s, form);
  if (url.pathname === '/loan/done') return send(res, 200, page('Application received', '<h1>Application received</h1><p>Thank you. <a href="/home">Home</a></p>'));
  if (url.pathname === '/onboard/submit' && req.method === 'POST') {
    if (s.onboardDone < ONBOARD.length - 1) return redirect(res, '/onboard/business');
    s.onboardDone = 0; s.onboard = {};
    return redirect(res, '/onboard/done', 303);
  }
  if (url.pathname === '/onboard/done') return send(res, 200, page('Onboarding complete', '<h1>Onboarding complete</h1><p><a href="/home">Home</a></p>'));
  const named = /^\/onboard\/([a-z]+)$/.exec(url.pathname);
  if (named) return onboard(req, res, s, named[1], form);
  notFound(res);
});

function loginForm() {
  return `<form method="post" action="/login"><label for="username">Username</label><input id="username" name="username" autocomplete="username" required>
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required><button type="submit">Sign in</button></form>`;
}

server.listen(PORT, '127.0.0.1', () => console.log(`long-journey on http://127.0.0.1:${PORT}`));
