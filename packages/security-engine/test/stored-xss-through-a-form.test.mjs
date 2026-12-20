import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkStoredXss } from '../src/checks-xss.mjs';

/**
 * Stored and reflected XSS through a server-rendered form.
 *
 * The check wrote `{ [field]: marker }` as JSON with no token, so on a form that posts
 * urlencoded, requires its token and requires its other fields, the write was refused and the
 * check reported that the value "could not be stored" — on the demo bank's `POST /payees`, which
 * reflects the nickname unescaped in its own answer (NB_D26).
 */
const html = (status, body) => ({ allowed: true, status, responseText: body,
  responseHeaders: { 'content-type': 'text/html' }, headers: { get: () => 'text/html' } });

function stub(answer) {
  const sent = [];
  return {
    sent,
    async request(options) {
      sent.push(options);
      return answer(options, sent.length);
    }
  };
}

const okafor = { label: 'customer okafor', cookie: 'session=a', headers: { cookie: 'session=a' }, csrf: 'tok-1' };
const payees = {
  baseUrl: 'http://bank.test', writePath: '/payees', readPath: '/payees',
  field: 'nickname', actor: okafor,
  body: { nickname: 'Halvorsen', sortCode: '04-29-11', accountNumber: '41028837' },
  contentType: 'application/x-www-form-urlencoded', tokenField: '_csrf'
};

test('the write is the form\'s own request: every field, urlencoded, with the token', async () => {
  const scanner = stub(() => html(200, '<p>Saved</p>'));
  await checkStoredXss(scanner, payees);

  const write = scanner.sent[0];
  assert.equal(write.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.equal(write.headers['x-csrf-token'], 'tok-1');
  // Encoded as the form encodes it: a string body, never an object a server reads as JSON.
  assert.equal(typeof write.body, 'string');
  const sent = new URLSearchParams(write.body);
  assert.equal(sent.get('sortCode'), '04-29-11');
  assert.equal(sent.get('_csrf'), 'tok-1');
  assert.match(sent.get('nickname'), /stored by an QA NXT security test/);
});

test('a marker echoed raw in the answer to its own submission is reflected XSS', async () => {
  const scanner = stub(options => html(200,
    `<p data-testid="payee-added">Payee ${new URLSearchParams(options.body).get('nickname')} added</p>`));
  const result = await checkStoredXss(scanner, payees);

  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].category, 'ReflectedXSS');
  assert.equal(result.findings[0].cwe, 'CWE-79');
  assert.equal(result.findings[0].parameter, 'nickname');
  // Replaced: this used to assert that no read followed, because a reflection ended the check.
  // That is what hid NB_D27 — the transfer's answer reflects its reference and the statement,
  // where the same reference is stored raw, was never read. A reflection is now recorded and
  // the screen is still read for a stored copy; here there is none, so one finding.
  assert.equal(scanner.sent.length, 2);
  assert.equal(scanner.sent[1].method ?? 'GET', 'GET');
});

test('a reflection does not stop the stored copy being found on another screen', async () => {
  // NB_D27's shape: the payment answer echoes the reference, and the statement stores it raw.
  let reference = '';
  const scanner = stub((options, n) => {
    if (n === 1) {
      reference = new URLSearchParams(options.body).get('reference');
      return html(200, `<p>Paid with the reference ${reference}</p>`);
    }
    if (options.url.endsWith('/accounts/acc-1/statement')) return html(200, `<td>${reference}</td>`);
    return html(200, '<p>Nothing here</p>');
  });
  const result = await checkStoredXss(scanner, {
    baseUrl: 'http://bank.test', writePath: '/payments/transfer', readPath: '/payments/transfer',
    field: 'reference', body: { amount: '1', reference: '' },
    contentType: 'application/x-www-form-urlencoded',
    alsoRead: ['/accounts', '/accounts/acc-1/statement', '/payments/transfer']
  });

  assert.deepEqual(result.findings.map(f => f.category), ['ReflectedXSS', 'StoredXSS']);
  assert.equal(result.findings[1].endpoint, '/accounts/acc-1/statement');
  assert.equal(result.findings[1].parameter, 'reference');
});

test('a marker left by another field is not credited to this one', async () => {
  // The statement already shows a raw marker written through 'nickname'. Writing through
  // 'reference' must not be reported as 'reference' being stored raw.
  const scanner = stub((options, n) => {
    if (n === 1) return html(200, '<p>Saved</p>');
    if (options.url.endsWith('/statement')) {
      return html(200, '<td><qanxt-qanxt7x2> stored by an QA NXT security test in nickname</td>');
    }
    return html(200, '<p>Nothing</p>');
  });
  const result = await checkStoredXss(scanner, {
    baseUrl: 'http://bank.test', writePath: '/payments/transfer', readPath: '/payments/transfer',
    field: 'reference', contentType: 'application/x-www-form-urlencoded',
    alsoRead: ['/statement']
  });
  assert.equal(result.findings.length, 0);
});

test('an answer that encodes what it echoes is not a finding, and the screen is still read', async () => {
  const scanner = stub((options, n) => n === 1
    ? html(200, `<p>Payee ${new URLSearchParams(options.body).get('nickname').replace(/</g, '&lt;').replace(/>/g, '&gt;')} added</p>`)
    : html(200, '<ul><li>Halvorsen</li></ul>'));
  const result = await checkStoredXss(scanner, payees);

  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
  assert.equal(scanner.sent.length, 2);
});

test('a field the application refuses is passed over for the next one', async () => {
  // A sort code that will not take a marker is validation working; the reference beside it
  // may still be rendered raw on the statement.
  let stored = '';
  const scanner = stub((options, n) => {
    if (n === 1) return html(422, '<p>Sort code must be six digits</p>');
    if (n === 2) { stored = new URLSearchParams(options.body).get('nickname'); return html(200, '<p>Saved</p>'); }
    return html(200, `<td>${stored}</td>`);
  });
  const result = await checkStoredXss(scanner, { ...payees, field: 'sortCode', alsoTry: ['nickname'] });

  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].category, 'StoredXSS');
  assert.equal(result.findings[0].parameter, 'nickname');
});

test('every field refused is inconclusive, never a pass', async () => {
  const result = await checkStoredXss(stub(() => html(422, '<p>No</p>')), { ...payees, alsoTry: ['sortCode'] });

  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /'nickname' could not be stored \(422\); 'sortCode' could not be stored \(422\)/);
});

test('a JSON write keeps working as it did', async () => {
  const scanner = stub((options, n) => n === 1
    ? { allowed: true, status: 200, responseText: '{"saved":true}', responseHeaders: { 'content-type': 'application/json' } }
    : html(200, '<div>ok</div>'));
  await checkStoredXss(scanner, { baseUrl: 'http://lab.test', writePath: '/profile', readPath: '/profile', field: 'bio' });

  assert.equal(scanner.sent[0].headers['content-type'], 'application/json');
  assert.equal(typeof scanner.sent[0].body, 'object');
});
