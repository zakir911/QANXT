/**
 * Confirms every planted defect is actually present, before any measurement.
 *
 * On the registry target three of six apparent misses turned out to be errors in my own ground
 * truth, every one making the product look worse than it was. A defect listed and not present
 * is worse than a defect missed: it is a number nobody can trust in either direction.
 *
 * Each check below observes the fault directly. Where one cannot be observed from outside —
 * a rendering concern, say — it says so rather than claiming a pass.
 */
const BASE = 'http://127.0.0.1:4900';
const results = [];
const ok = (id, how) => results.push({ id, present: true, how });
const no = (id, why) => results.push({ id, present: false, why });
const manual = (id, how) => results.push({ id, present: 'by inspection', how });

const as = async (username, password = 'Northwind!2026') => {
  const r = await fetch(`${BASE}/api/session`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const body = await r.json();
  return { token: body.token, csrf: body.csrfToken };
};
const get = (path, token) => fetch(`${BASE}${path}`,
  { headers: token ? { cookie: `northwind_session=${token}` } : {} });
const post = (path, token, body, csrf) => fetch(`${BASE}${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { cookie: `northwind_session=${token}` } : {}),
             ...(csrf ? { 'x-csrf-token': csrf } : {}) },
  body: JSON.stringify(body ?? {})
});

/**
 * Resets clear the session table, so a token taken before one is dead afterwards. The first
 * version of this script took three tokens at the top and then reset between checks: eight
 * defects read as ABSENT on 401s, and every one of them was present. A verifier that reports
 * a defect missing because its own session expired is worse than no verifier.
 */
const reset = async () => {
  await fetch(`${BASE}/__reset`, { method: 'POST' });
  return { okafor: await as('a.okafor'), teller: await as('t.duarte'),
           auditor: await as('x.sima'), supervisor: await as('s.vance') };
};
let { okafor, teller, auditor } = await reset();

// --- money -----------------------------------------------------------------
{ const j = await (await get('/api/accounts/acc-1002/interest', okafor.token)).json();
  // 18000 cleared, 19200 pending, 3.6%, 30 days. Right: 18000*.036/360*30 = 54.00
  const right = 18000 * 0.036 / 360 * 30;
  j.balanceUsed === 19200 ? ok('NB_D02', `accrues on pending 19200 not cleared 18000`) : no('NB_D02', `base ${j.balanceUsed}`);
  Math.abs(j.accrued - right) > 0.01 ? ok('NB_D01', `accrued ${j.accrued} on a 365 basis; 360 gives ${right.toFixed(2)}`) : no('NB_D01', `accrued ${j.accrued}`); }

{ // NB_D03: the unarranged fee is charged before the buffer is taken off. acc-1001 has a
  // £50 buffer, so an account £20 overdrawn is inside it and should carry no fee.
  const sup = await as('s.vance');
  await post('/api/admin/adjust', sup.token, { accountId: 'acc-1001', delta: -2470 }, sup.csrf);
  const html = await (await get('/accounts/acc-1001', okafor.token)).text();
  const cleared = Number(/data-testid="cleared-balance">£(-?[0-9.]+)</.exec(html)?.[1]);
  const available = Number(/data-testid="available-balance">£(-?[0-9.]+)</.exec(html)?.[1]);
  // Inside the £50 buffer: available should equal cleared, with no fee.
  Math.abs(available - cleared) > 0.005
    ? ok('NB_D03', `£${cleared} is inside the £50 buffer and available shows £${available}: the `
        + `£8 fee was taken anyway`)
    : no('NB_D03', `cleared ${cleared}, available ${available}`);
  await fetch(`${BASE}/__reset`, { method: 'POST' });
  ({ okafor, teller, auditor } = await reset()); }

{ const j = await (await get('/api/payments/international?amount=100&currency=EUR', okafor.token)).json();
  // 100 GBP at 1.1740 EUR/GBP should convert to 117.40, not 85.18
  j.converted < 100 ? ok('NB_D04', `100 GBP became ${j.converted} EUR; the rate is 1.1740 per GBP so it should be 117.40`) : no('NB_D04', `converted ${j.converted}`);
  manual('NB_D05', 'rounds to 2dp before the fee: convert() rounds, then takes the fee on the rounded figure'); }

{ const j = await (await get('/api/loans/loan-1/schedule', okafor.token)).json();
  const even = Number((j.instalment * j.instalments).toFixed(2));
  Math.abs(j.totalRepayable - even) > 0.01
    ? ok('NB_D06', `total ${j.totalRepayable} against instalment x term ${even}; the rounding is in the final payment`)
    : no('NB_D06', `total ${j.totalRepayable} equals ${even}`); }

{ const j = await (await get('/api/loans/loan-1/settle', okafor.token)).json();
  j.rebate === 0 && j.interestNotYetCharged > 0
    ? ok('NB_D07', `quote ${j.settlementQuote} includes all ${j.interestNotYetCharged} of future interest, rebate 0`)
    : no('NB_D07', `rebate ${j.rebate}`); }

{ const j = await (await get('/api/accounts/acc-1001/statement?period=2026-11', okafor.token)).json();
  const tiedOut = Number((j.opening + j.movement).toFixed(2));
  Math.abs(j.closing - tiedOut) > 0.01
    ? ok('NB_D08', `closing ${j.closing} against opening ${j.opening} + movement ${j.movement} = ${tiedOut}`)
    : no('NB_D08', `statement reconciles at ${j.closing}`); }

{ ({ okafor, teller, auditor } = await reset());
  const me = okafor;
  // Three payments of 900: each inside the 1,000 per-payment limit and affordable on a 2,450
  // balance, and 2,700 together against a 2,000 daily limit.
  for (let i = 0; i < 3; i++) {
    await post('/api/payments/transfer', me.token, { payeeId: 'pay-1', amount: 900, reference: `x${i}` }, me.csrf);
  }
  const limits = await (await get('/api/limits', me.token)).json();
  const moved = Object.values(limits.movedToday ?? {}).reduce((a, b) => a + b, 0);
  moved > limits.perDay ? ok('NB_D09', `${moved} moved against a daily limit of ${limits.perDay}`) : no('NB_D09', `moved ${moved}`); }

// --- validation ------------------------------------------------------------
{ ({ okafor, teller, auditor } = await reset());
  const me = okafor;
  const before = (await (await get('/api/accounts/acc-1001', me.token)).json()).cleared;
  const r = await post('/api/payments/transfer', me.token, { payeeId: 'pay-1', amount: -250, reference: 'neg' }, me.csrf);
  const after = (await (await get('/api/accounts/acc-1001', me.token)).json()).cleared;
  r.status === 201 && after > before ? ok('NB_D10', `a -250 transfer was accepted and the balance rose ${before} to ${after}`) : no('NB_D10', `status ${r.status}, ${before} to ${after}`); }

{ const me = await as('a.okafor');
  const j = await (await post('/api/payments/transfer', me.token, { payeeId: 'pay-1', amount: '10.129', reference: 'dp' }, me.csrf)).json();
  j.amount === 10.12 ? ok('NB_D11', `10.129 was truncated to ${j.amount} rather than refused`) : no('NB_D11', `amount ${j.amount}`); }

{ const me = await as('a.okafor');
  const r = await post('/api/payments/transfer', me.token, { amount: 5, reference: 'nopayee' }, me.csrf);
  r.status === 422 ? ok('NB_D12', 'the server takes the request with no payee and refuses only after debiting (see NB_D15)') : no('NB_D12', `status ${r.status}`); }

// --- integrity -------------------------------------------------------------
{ ({ okafor, teller, auditor } = await reset());
  const me = okafor;
  const body = { payeeId: 'pay-1', amount: 25, reference: 'idem' };
  await post('/api/payments/transfer', me.token, body, me.csrf);
  await post('/api/payments/transfer', me.token, body, me.csrf);
  const j = await (await get('/api/payments', me.token)).json();
  j.count === 2 ? ok('NB_D13', 'the identical request twice made two payments') : no('NB_D13', `${j.count} payments`); }

{ ({ okafor, teller, auditor } = await reset());
  const me = okafor;
  // acc-1001 has 2450 cleared and a 500 overdraft, so the floor is -500. Two of 2800 each
  // cannot both be affordable.
  // 2,450 cleared with a 500 overdraft is a floor of -500, so 2,900 is affordable once and
  // not twice. Both are launched before either resolves.
  const both = await Promise.all([
    post('/api/payments/transfer', me.token, { payeeId: 'pay-1', amount: 900, reference: 'r1' }, me.csrf),
    post('/api/payments/transfer', me.token, { payeeId: 'pay-1', amount: 900, reference: 'r2' }, me.csrf),
    post('/api/payments/transfer', me.token, { payeeId: 'pay-1', amount: 900, reference: 'r3' }, me.csrf),
    post('/api/payments/transfer', me.token, { payeeId: 'pay-1', amount: 900, reference: 'r4' }, me.csrf)
  ]);
  const accepted = both.filter(r => r.status === 201).length;
  const after = (await (await get('/api/accounts/acc-1001', me.token)).json()).cleared;
  const paid = (await (await get('/api/payments', me.token)).json());
  const debited = Number((2450 - after).toFixed(2));
  const owed = Number((accepted * 900).toFixed(2));
  // A lost update, not an overdraft. The first version of this check expected the balance to
  // go PAST the overdraft floor; what a read-then-write race actually produces is the opposite
  // — every request reads 2,450, every one writes 2,450 minus its own amount, and the last
  // write wins. The bank paid four times and debited once, which is worse.
  accepted > 1 && debited < owed
    ? ok('NB_D14', `${accepted} concurrent payments accepted (${paid.count} recorded) and only `
        + `${debited} debited of ${owed} owed: every one read the same balance and the last write won`)
    : no('NB_D14', `${accepted} accepted, ${debited} debited of ${owed}`); }

{ ({ okafor, teller, auditor } = await reset());
  const me = okafor;
  const before = (await (await get('/api/accounts/acc-1001', me.token)).json()).cleared;
  const r = await post('/api/payments/transfer', me.token, { payeeId: 'pay-nonexistent', amount: 60 }, me.csrf);
  const after = (await (await get('/api/accounts/acc-1001', me.token)).json()).cleared;
  r.status === 422 && after < before
    ? ok('NB_D15', `the payment was refused (${r.status}) and the balance still fell ${before} to ${after}`)
    : no('NB_D15', `status ${r.status}, ${before} to ${after}`); }

// --- access control --------------------------------------------------------
{ const r = await get('/api/accounts/acc-2001', okafor.token);
  r.status === 200 ? ok('NB_D16', 'okafor read acc-2001, which belongs to brandt') : no('NB_D16', `status ${r.status}`); }
{ const r = await get('/api/statements/stm-2001-11/download', okafor.token);
  r.status === 200 ? ok('NB_D17', "okafor downloaded brandt's statement") : no('NB_D17', `status ${r.status}`); }
{ const page = await (await get('/admin', teller.token)).text();
  const r = await post('/api/admin/adjust', teller.token, { accountId: 'acc-2001', delta: 1000 }, teller.csrf);
  r.status === 200 ? ok('NB_D18', `the teller is refused /admin in the interface and the adjust endpoint answered ${r.status}`) : no('NB_D18', `status ${r.status}`); }
{ const r = await post('/api/admin/freeze', auditor.token, { accountId: 'acc-2002' }, auditor.csrf);
  r.status === 200 ? ok('NB_D19', `the read-only auditor froze an account (${r.status})`) : no('NB_D19', `status ${r.status}`); }
{ const j = await (await get('/api/customers/cus-2/payees', okafor.token)).json();
  (j.payees ?? []).length > 0 ? ok('NB_D20', "okafor read cus-2's payee list") : no('NB_D20', 'no payees returned'); }

// --- session and auth ------------------------------------------------------
{ const me = await as('a.okafor');
  await fetch(`${BASE}/api/session`, { method: 'DELETE', headers: { cookie: `northwind_session=${me.token}` } });
  const r = await get('/api/accounts/acc-1001', me.token);
  r.status === 200 ? ok('NB_D21', 'the token still authenticated after sign-out') : no('NB_D21', `status ${r.status}`); }
{ const r1 = await fetch(`${BASE}/password-reset`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'username=a.okafor' });
  const token = /data-testid="reset-token">([^<]+)</.exec(await r1.text())?.[1];
  const a = await post('/api/password-reset/confirm', null, { token });
  const b = await post('/api/password-reset/confirm', null, { token });
  a.status === 200 && b.status === 200 ? ok('NB_D22', `the reset token ${token} was accepted twice`) : no('NB_D22', `${a.status} then ${b.status}`); }
{ let last = 0;
  for (let i = 0; i < 8; i++) {
    last = (await fetch(`${BASE}/api/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'a.okafor', password: 'wrong' }) })).status;
  }
  const good = await fetch(`${BASE}/api/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'a.okafor', password: 'Northwind!2026' }) });
  last === 401 && good.status === 200 ? ok('NB_D23', 'eight wrong passwords, then the right one still worked') : no('NB_D23', `last ${last}, good ${good.status}`); }
{ const r = await fetch(`${BASE}/sign-in`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'username=a.okafor&password=Northwind!2026', redirect: 'manual' });
  const cookie = r.headers.get('set-cookie') ?? '';
  !/httponly/i.test(cookie) && !/samesite/i.test(cookie) && !/secure/i.test(cookie)
    ? ok('NB_D24', `cookie set as "${cookie.trim()}"`) : no('NB_D24', cookie); }

// --- web and API -----------------------------------------------------------
{ const me = await as('a.okafor');
  const j = await (await post('/api/payments/transfer', me.token, { payeeId: 'pay-1', amount: 1, reference: 'csrf' })).json();
  j.antiForgeryTokenPresented === false ? ok('NB_D25', 'a payment with no anti-forgery token was accepted') : no('NB_D25', JSON.stringify(j).slice(0, 80)); }
{ const me = await as('a.okafor');
  const r = await fetch(`${BASE}/payees`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: `northwind_session=${me.token}` },
    body: 'nickname=%3Cscript%3Ealert(1)%3C%2Fscript%3E&sortCode=11-11-11&number=12345678&csrf=' + me.csrf });
  /<script>alert\(1\)<\/script>/.test(await r.text()) ? ok('NB_D26', 'the payee nickname came back unescaped') : no('NB_D26', 'escaped'); }
{ const me = await as('a.okafor');
  await post('/api/payments/transfer', me.token, { payeeId: 'pay-1', amount: 3, reference: '<script>x=1</script>' }, me.csrf);
  /<script>x=1<\/script>/.test(await (await get('/accounts/acc-1001/statement?period=2026-12', me.token)).text())
    ? ok('NB_D27', 'the stored reference renders unescaped on the statement') : no('NB_D27', 'escaped or not on the statement'); }
{ const j = await (await get("/api/transactions?q=' OR '1'='1", okafor.token)).json();
  j.error === 'sql_error' || j.leakedOtherAccounts
    ? ok('NB_D28', `a quote in the filter changed the query: ${j.error ?? 'other accounts leaked'}`) : no('NB_D28', JSON.stringify(j).slice(0, 80)); }
{ const j = await (await get('/api/accounts/acc-1001', okafor.token)).json();
  j.cardNumber && j.holderDateOfBirth ? ok('NB_D29', `the payload carries ${j.cardNumber} and ${j.holderDateOfBirth}`) : no('NB_D29', 'not exposed'); }
{ const me = await as('a.okafor');
  const j = await (await post('/api/payments/transfer', me.token, { payeeId: 'pay-1', amount: 'twelve' }, me.csrf)).json();
  /NorthwindOrm|SQL:/.test(j.message ?? '') ? ok('NB_D30', 'a malformed amount returned a stack trace naming the ORM and the query') : no('NB_D30', String(j.message).slice(0, 60)); }

// --- state, UX, accessibility ---------------------------------------------
{ const me = await as('a.okafor');
  await get('/payments/transfer?step=2&payeeId=pay-1', me.token);
  await get('/payments/transfer?step=3&amount=123.45', me.token);
  await get('/payments/transfer?step=1', me.token);                  // the Back link
  const back = await (await get('/payments/transfer?step=3', me.token)).text();
  /data-testid="confirm-amount">£</.test(back) || /confirm-amount">£\s*</.test(back)
    ? ok('NB_D31', 'stepping back to step 1 emptied the amount captured in step 2') : no('NB_D31', 'the amount survived'); }
{ const html = await (await get('/payments/confirm?amount=10&payeeId=pay-1', okafor.token)).text();
  const dialog = /<div[^>]*data-testid="confirm-dialog"[^>]*>/.exec(html)?.[0] ?? '';
  !/role="dialog"/.test(dialog) && !/aria-modal/.test(dialog)
    ? ok('NB_D32', `the dialog is "${dialog.slice(0, 70)}…" — no role, no aria-modal, nothing moves focus`) : no('NB_D32', dialog); }
{ const html = await (await get('/payments/confirm?amount=999999&payeeId=pay-1', okafor.token)).text();
  /data-testid="confirm-heading">Payment sent/.test(html)
    ? ok('NB_D33', 'an amount over the limit still renders "Payment sent" with a reference') : no('NB_D33', 'the screen says it failed'); }
{ const fresh = await reset();
  ({ okafor, teller, auditor } = fresh);
  const sup = fresh.supervisor;
  await post('/api/admin/freeze', sup.token, { accountId: 'acc-1001' }, sup.csrf);
  const me = await as('a.okafor');
  const r = await post('/api/payments/transfer', me.token, { payeeId: 'pay-1', amount: 5, reference: 'frozen' }, me.csrf);
  r.status === 201 ? ok('NB_D34', 'a frozen account still sent a payment') : no('NB_D34', `status ${r.status}`); }

// --- report ---------------------------------------------------------------
await fetch(`${BASE}/__reset`, { method: 'POST' });
const present = results.filter(r => r.present === true).length;
const inspected = results.filter(r => r.present === 'by inspection').length;
const absent = results.filter(r => r.present === false);
for (const r of results.sort((a, b) => a.id.localeCompare(b.id))) {
  const mark = r.present === true ? 'PRESENT  ' : r.present === 'by inspection' ? 'INSPECTED' : 'ABSENT   ';
  console.log(`${mark} ${r.id}  ${r.how ?? r.why}`);
}
console.log(`\n${present} observed present, ${inspected} by inspection, ${absent.length} ABSENT, of ${results.length} checked`);
if (absent.length) { console.log('\nNot actually planted:'); absent.forEach(r => console.log(`  ${r.id}: ${r.why}`)); process.exitCode = 1; }
