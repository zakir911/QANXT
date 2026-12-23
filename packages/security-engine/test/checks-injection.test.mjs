import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkCommandInjection, checkNoSqlInjection, checkSqlInjection, checkTemplateInjection, SSI_PROBE, SSI_MARKER
} from '../src/checks-injection.mjs';

/**
 * The four injection checks.
 *
 * 26.8% line coverage and no test file, on the family with the highest cost of being wrong in
 * either direction. A missed SQL injection is the worst finding to miss; a false one sends a
 * team hunting a flaw that is not there, and after two or three of those nobody reads the
 * report.
 *
 * Each of these checks is detection only — it looks for the signature of a flaw and never
 * extracts data, stacks a second statement or runs a command. The tests below assert that
 * restraint as well as the verdicts, because "it found the injection" and "it exploited the
 * injection" are not the same product.
 */

/** A scanner that answers from a script keyed by the part of the test id after the colon. */
function stub(answers) {
  const sent = [];
  return {
    sent,
    async request(options) {
      sent.push(options);
      const id = String(options.testId).split(':')[1] ?? '';
      // Defect 229's control, an address that cannot exist, answers 404 unless a test scripts it.
      // The other shell separators answer as ';' did unless a test scripts them, so a test of
      // the ';' answer is still a test of an application that treats every separator alike.
      const answer = answers[id] ?? (id === 'control' ? { status: 404, responseText: 'not found' }
        : id.startsWith('separator-') ? answers.metacharacter : undefined);
      if (answer === undefined) throw new Error(`no scripted answer for '${id}'`);
      return { allowed: true, ...answer };
    }
  };
}

const refuses = () => ({
  sent: [],
  async request() { return { allowed: false, decision: { reason: 'activeTestingNotAllowed' } }; }
});

const at = 'http://app.test';

// ---- SQL ------------------------------------------------------------------------------

test('a database error and a widened result set together are a finding', () => {
  // Two independent indicators: the application complained like a database, and the tautology
  // returned more rows than the benign value did.
  const scanner = stub({
    baseline: { status: 200, responseText: 'ok', responseBody: { matched: 2, rows: [1, 2] } },
    'unbalanced-quote': { status: 500, responseText: 'SQLSTATE[42000]: syntax error near' },
    tautology: { status: 200, responseText: 'ok', responseBody: { matched: 97, rows: [] } }
  });

  return checkSqlInjection(scanner, { baseUrl: at, path: '/search', parameter: 'q' })
    .then(result => {
      assert.equal(result.findings.length, 1);
      const [found] = result.findings;
      assert.equal(found.category, 'SqlInjection');
      assert.equal(found.cwe, 'CWE-89');
      assert.match(found.description, /SQLSTATE/);
      assert.match(found.description, /widening from 2 to 97/);
      // Detection only, and the finding says so rather than leaving it to be assumed.
      assert.match(found.description, /No data was extracted/);
      assert.match(found.coverageNote, /No extraction/);
    });
});

test('an error signature alone is still a finding, but on one indicator', async () => {
  const scanner = stub({
    baseline: { status: 200, responseText: 'ok', responseBody: { matched: 2 } },
    'unbalanced-quote': { status: 500, responseText: 'You have an error in your SQL syntax' },
    tautology: { status: 200, responseText: 'ok', responseBody: { matched: 2 } }
  });

  const result = await checkSqlInjection(scanner, { baseUrl: at, path: '/search', parameter: 'q' });

  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].description, /SQL syntax/);
  assert.ok(!result.findings[0].description.includes('widening'));
});

test('a widened result set alone is a finding, because it is the behavioural indicator', async () => {
  const scanner = stub({
    baseline: { status: 200, responseText: 'ok', responseBody: { rows: [1] } },
    'unbalanced-quote': { status: 200, responseText: 'nothing unusual' },
    tautology: { status: 200, responseText: 'ok', responseBody: { rows: [1, 2, 3, 4] } }
  });

  const result = await checkSqlInjection(scanner, { baseUrl: at, path: '/search', parameter: 'q' });

  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].description, /widening from 1 to 4/);
});

test('an application that handles the input cleanly reads as clean, with the numbers', async () => {
  const scanner = stub({
    baseline: { status: 200, responseText: 'ok', responseBody: { matched: 2 } },
    'unbalanced-quote': { status: 400, responseText: 'That is not a valid search term.' },
    tautology: { status: 200, responseText: 'ok', responseBody: { matched: 2 } }
  });

  const result = await checkSqlInjection(scanner, { baseUrl: at, path: '/search', parameter: 'q' });

  assert.equal(result.ok, true);
  assert.equal(result.findings.length, 0);
  assert.match(result.detail, /no database error signature/);
  assert.match(result.detail, /2 rows against a baseline of 2/);
});

test('a result set that shrinks is not a finding, because that is not the shape of the flaw', async () => {
  const scanner = stub({
    baseline: { status: 200, responseText: 'ok', responseBody: { matched: 9 } },
    'unbalanced-quote': { status: 200, responseText: 'ok' },
    tautology: { status: 200, responseText: 'ok', responseBody: { matched: 0 } }
  });

  assert.equal((await checkSqlInjection(scanner, { baseUrl: at, path: '/s', parameter: 'q' })).ok, true);
});

/**
 * The rows of a rendered page are countable, and this test used to assert the opposite.
 *
 * Its comment said "an HTML page has no row count. Guessing one would invent the indicator."
 * Half of that is right: guessing an *absolute* row count would invent it. Comparing the
 * count of a repeated element between two answers of the same page does not, because the
 * page's own chrome contributes the same number to both and cancels out.
 *
 * The cost of the old reading was the whole behavioural half of this check on every
 * server-rendered application, and `responseBody` is the text when the body is not JSON, so
 * that was all of them. Measured on a retail banking target whose transaction search
 * concatenates its filter:
 *
 *   GET /transactions?q=coffee  ->  1 <tr>   (the header alone)
 *   GET /transactions?q='       ->  11 <tr>  (every customer's rows)
 *
 * The defect is entirely in that difference, the check ran, and it reported nothing.
 */
test('a rendered table that widens is the finding, counted from its own markup', async () => {
  const page = (rows) => '<html><body><table><tr><th>Date</th></tr>'
    + '<tr><td>x</td></tr>'.repeat(rows)
    + '</table></body></html>';
  const scanner = stub({
    baseline: { status: 200, responseText: page(0), responseBody: page(0) },
    'unbalanced-quote': { status: 200, responseText: page(10) },
    tautology: { status: 200, responseText: page(10), responseBody: page(10) }
  });

  const result = await checkSqlInjection(scanner, { baseUrl: at, path: '/transactions', parameter: 'q' });

  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].description, /widening from 1 to 11 rows/);
});

test('a list that widens counts too, for a page that does not use a table', async () => {
  const page = (items) => '<html><ul>' + '<li>row</li>'.repeat(items) + '</ul></html>';
  const scanner = stub({
    baseline: { status: 200, responseText: page(1), responseBody: page(1) },
    'unbalanced-quote': { status: 200, responseText: page(9) },
    tautology: { status: 200, responseText: page(9), responseBody: page(9) }
  });

  assert.equal((await checkSqlInjection(scanner, { baseUrl: at, path: '/s', parameter: 'q' })).findings.length, 1);
});

test('a response whose rows genuinely cannot be counted is not tested, and not a pass', async () => {
  // Neither a table nor a list: nothing here says how many results there are. The old code
  // returned ok: true with a detail reading "? rows against a baseline of ?" — half the check
  // silently absent, published as the application being sound.
  const scanner = stub({
    baseline: { status: 200, responseText: '<html>results</html>', responseBody: '<html>results</html>' },
    'unbalanced-quote': { status: 200, responseText: '<html>none</html>' },
    tautology: { status: 200, responseText: '<html>lots</html>', responseBody: '<html>lots</html>' }
  });

  const result = await checkSqlInjection(scanner, { baseUrl: at, path: '/s', parameter: 'q' });

  assert.notEqual(result.ok, true);
  assert.equal(result.inconclusive, true);
  assert.equal(result.findings.length, 0);
  assert.match(result.reason, /could not be counted/);
  assert.match(result.reason, /not tested rather than as a pass/);
});

test('every probe it sends is declared active, and it sends exactly three', async () => {
  const scanner = stub({
    baseline: { status: 200, responseText: 'ok', responseBody: { matched: 1 } },
    'unbalanced-quote': { status: 200, responseText: 'ok' },
    tautology: { status: 200, responseText: 'ok', responseBody: { matched: 1 } }
  });

  await checkSqlInjection(scanner, { baseUrl: at, path: '/search', parameter: 'q' });

  assert.equal(scanner.sent.length, 3);
  assert.ok(scanner.sent.every(r => r.risk === 1), 'every probe declares active risk');
  // And it never sends a stacked statement or a sleep.
  const everything = scanner.sent.map(r => r.url).join(' ');
  assert.ok(!/;|sleep|benchmark|waitfor/i.test(decodeURIComponent(everything)));
});

test('a refusal from the scope guard stops the check and is reported, not swallowed', async () => {
  const result = await checkSqlInjection(refuses(), { baseUrl: at, path: '/s', parameter: 'q' });

  assert.equal(result.skipped, true);
  assert.equal(result.decision.reason, 'activeTestingNotAllowed');
  assert.deepEqual(result.findings, []);
});

test('the known database error signatures are all recognised', async () => {
  for (const text of ['SQLSTATE[42000]', 'unclosed quotation mark after', 'ORA-01756: quoted',
                      'PG::SyntaxError: ERROR', 'SQLiteException: near', 'mysql_fetch_array()',
                      'Npgsql.PostgresException', 'unterminated quoted string at or near']) {
    const scanner = stub({
      baseline: { status: 200, responseText: 'ok', responseBody: { matched: 1 } },
      'unbalanced-quote': { status: 500, responseText: text },
      tautology: { status: 200, responseText: 'ok', responseBody: { matched: 1 } }
    });
    const result = await checkSqlInjection(scanner, { baseUrl: at, path: '/s', parameter: 'q' });
    assert.equal(result.findings.length, 1, text);
  }
});

// ---- NoSQL ----------------------------------------------------------------------------

test('a query operator accepted where a string belongs is a finding', async () => {
  // The benign wrong password was refused; the operator object signed in.
  const scanner = stub({
    baseline: { status: 401, responseText: 'no' },
    operator: { status: 200, responseText: '{"token":"x"}' }
  });

  const result = await checkNoSqlInjection(scanner, { baseUrl: at, path: '/api/session' });

  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].category, 'NoSqlInjection');
});

test('an operator refused the same way as a wrong string is clean', async () => {
  const scanner = stub({
    baseline: { status: 401, responseText: 'no' },
    operator: { status: 401, responseText: 'no' }
  });

  const result = await checkNoSqlInjection(scanner, { baseUrl: at, path: '/api/session' });

  assert.equal(result.ok, true);
  assert.equal(result.findings.length, 0);
});

test('nothing is concluded when even the benign value was accepted', async () => {
  // If the wrong password signs in, the endpoint is not checking anything and the operator
  // probe says nothing about operators.
  const scanner = stub({
    baseline: { status: 200, responseText: 'welcome' },
    operator: { status: 200, responseText: 'welcome' }
  });

  assert.equal((await checkNoSqlInjection(scanner, { baseUrl: at, path: '/api/session' })).ok, true);
});

test('the operator probe sends an object, not a string that looks like one', async () => {
  const scanner = stub({
    baseline: { status: 401, responseText: 'no' },
    operator: { status: 401, responseText: 'no' }
  });

  await checkNoSqlInjection(scanner, { baseUrl: at, path: '/api/session' });

  const probe = scanner.sent.find(r => String(r.testId).endsWith(':operator'));
  assert.deepEqual(probe.body.password, { $ne: null });
});

test('a refusal stops it', async () => {
  const result = await checkNoSqlInjection(refuses(), { baseUrl: at, path: '/api/session' });
  assert.equal(result.skipped, true);
});

// ---- shell ----------------------------------------------------------------------------

test('a shell error signature is a finding', async () => {
  const scanner = stub({
    baseline: { status: 200, responseText: 'PING localhost ok' },
    metacharacter: { status: 500, responseText: '/bin/sh: 1: qanxt: not found' }
  });

  const result = await checkCommandInjection(scanner, { baseUrl: at, path: '/tools/ping', parameter: 'host' });

  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].category, 'CommandInjection');
});

test('no shell error is clean', async () => {
  const scanner = stub({
    baseline: { status: 200, responseText: 'PING localhost ok' },
    metacharacter: { status: 400, responseText: 'That is not a valid host.' }
  });

  const result = await checkCommandInjection(scanner, { baseUrl: at, path: '/tools/ping', parameter: 'host' });

  assert.equal(result.ok, true);
});

test('a filter that strips ";" but lets a pipe through is still found, and says which separator did it', async () => {
  const scanner = stub({
    baseline: { status: 200, responseText: 'PING localhost ok' },
    metacharacter: { status: 400, responseText: 'That is not a valid host.' },
    'separator-pipe': { status: 500, responseText: "sh: 1: Syntax error: \"|\" unexpected" }
  });
  const result = await checkCommandInjection(scanner, { baseUrl: at, path: '/tools/ping', parameter: 'host' });
  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].description, /single "\|"/);
  assert.equal(scanner.sent.filter(s => /separator-/.test(s.testId)).length, 1, 'it stops at the first separator that reaches a shell');
});

test('every separator refused cleanly is clean, and all six were asked', async () => {
  const scanner = stub({ baseline: { status: 200, responseText: 'ok' }, metacharacter: { status: 400, responseText: 'invalid host' } });
  const result = await checkCommandInjection(scanner, { baseUrl: at, path: '/tools/ping', parameter: 'host' });
  assert.equal(result.ok, true);
  assert.match(result.detail, /6 shell separators/);
  assert.deepEqual(scanner.sent.map(s => decodeURIComponent(new URL(s.url).searchParams.get('host') ?? '')).slice(1, 7),
    ['localhost;', 'localhost|', 'localhost&&', 'localhost`', 'localhost$(', 'localhost\n']);
});

test('the shell signatures a real server returns are recognised', async () => {
  for (const text of ['/bin/bash: line 1:', 'command not found',
                      "'qanxt' is not recognized as an internal or external command",
                      'sh: 1: Syntax error: word unexpected']) {
    const scanner = stub({
      baseline: { status: 200, responseText: 'ok' },
      metacharacter: { status: 500, responseText: text }
    });
    const result = await checkCommandInjection(scanner, { baseUrl: at, path: '/t', parameter: 'host' });
    assert.equal(result.findings.length, 1, text);
  }
});

test('it never asks the application to run a command that does anything', async () => {
  const scanner = stub({
    baseline: { status: 200, responseText: 'ok' },
    metacharacter: { status: 200, responseText: 'ok' }
  });

  await checkCommandInjection(scanner, { baseUrl: at, path: '/tools/ping', parameter: 'host' });

  const sent = decodeURIComponent(scanner.sent.map(r => r.url).join(' '));
  for (const dangerous of ['rm ', 'curl', 'wget', 'nc ', 'bash -i', '/etc/passwd', 'whoami']) {
    assert.ok(!sent.includes(dangerous), `${dangerous} must not be sent`);
  }
});

test('a refusal stops it', async () => {
  const result = await checkCommandInjection(refuses(), { baseUrl: at, path: '/t', parameter: 'host' });
  assert.equal(result.skipped, true);
});

// ---- template -------------------------------------------------------------------------

test('arithmetic the server evaluated is a finding', async () => {
  const scanner = stub({
    baseline: { status: 200, responseText: 'Hello qanxt-template-baseline' },
    handlebars: { status: 200, responseText: 'Hello 49' },
    'erb-jinja': { status: 200, responseText: 'Hello 49' },
    'razor-angular': { status: 200, responseText: 'Hello 49' },
    ssi: { status: 200, responseText: 'Hello' }
  });

  const result = await checkTemplateInjection(scanner, { baseUrl: at, path: '/greet', parameter: 'name' });

  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].category, 'TemplateInjection');
});

test('arithmetic returned unevaluated is clean', async () => {
  const scanner = stub({
    baseline: { status: 200, responseText: 'Hello qanxt-template-baseline' },
    handlebars: { status: 200, responseText: 'Hello {{7*7}}' },
    'erb-jinja': { status: 200, responseText: 'Hello ${7*7}' },
    'razor-angular': { status: 200, responseText: 'Hello {{ 7 * 7 }}' },
    ssi: { status: 200, responseText: `Hello ${SSI_PROBE}` }
  });

  const result = await checkTemplateInjection(scanner, { baseUrl: at, path: '/greet', parameter: 'name' });

  assert.equal(result.ok, true);
  assert.match(result.detail, /unevaluated/);
});

test('a page that already says 49 reaches no verdict rather than a false one', async () => {
  // The marker is 7*7, and a page that happens to contain 49 would make every probe look
  // evaluated. Saying so is the only honest answer.
  const scanner = stub({
    baseline: { status: 200, responseText: 'You have 49 unread messages' },
    ssi: { status: 200, responseText: 'You have 49 unread messages' }
  });

  const result = await checkTemplateInjection(scanner, { baseUrl: at, path: '/inbox', parameter: 'q' });

  assert.equal(result.inconclusive, true);
  assert.equal(result.findings.length, 0);
  // Defect 223: the include marker does not use 49 and is still asked; the arithmetic is not.
  assert.deepEqual(scanner.sent.map(r => r.testId.split(':')[1]), ['baseline', 'ssi'],
    'and it sends no arithmetic probe it cannot read');
});

test('include directives the server ran are a finding of their own', async () => {
  const scanner = stub({
    baseline: { status: 200, responseText: 'Hello qanxt-template-baseline' },
    handlebars: { status: 200, responseText: 'Hello {{7*7}}' },
    'erb-jinja': { status: 200, responseText: 'Hello ${7*7}' },
    'razor-angular': { status: 200, responseText: 'Hello {{ 7 * 7 }}' },
    ssi: { status: 200, responseText: `Hello ${SSI_MARKER}` }
  });
  const result = await checkTemplateInjection(scanner, { baseUrl: at, path: '/greet', parameter: 'name' });
  assert.deepEqual(result.findings.map(f => [f.category, f.cwe]), [['SsiInjection', 'CWE-97']]);
});

test('include directives reflected HTML-escaped are not a finding', async () => {
  const escaped = SSI_PROBE.replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const scanner = stub({
    baseline: { status: 200, responseText: 'Hello' },
    handlebars: { status: 200, responseText: 'Hello' }, 'erb-jinja': { status: 200, responseText: 'Hello' },
    'razor-angular': { status: 200, responseText: 'Hello' },
    ssi: { status: 200, responseText: `Hello ${escaped}` }
  });
  const result = await checkTemplateInjection(scanner, { baseUrl: at, path: '/greet', parameter: 'name' });
  assert.equal(result.ok, true);
});

test('the include marker cannot be produced by reflecting the probe', () => {
  assert.ok(!SSI_PROBE.includes(SSI_MARKER));
  assert.ok(!decodeURIComponent(encodeURIComponent(SSI_PROBE)).includes(SSI_MARKER));
});

test('a page already carrying the include marker is not asked it, and says so', async () => {
  const scanner = stub({
    baseline: { status: 200, responseText: `token ${SSI_MARKER}` },
    handlebars: { status: 200, responseText: 'x' }, 'erb-jinja': { status: 200, responseText: 'x' },
    'razor-angular': { status: 200, responseText: 'x' }
  });
  const result = await checkTemplateInjection(scanner, { baseUrl: at, path: '/greet', parameter: 'name' });
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /already contains the include marker/);
});

test('a refusal stops it', async () => {
  const result = await checkTemplateInjection(refuses(), { baseUrl: at, path: '/g', parameter: 'n' });
  assert.equal(result.skipped, true);
});

/**
 * Who the probes are sent as, which decides whether they reach the parameter at all.
 *
 * These three checks declared `as: 'unauthenticated'` and sent no credentials. Measured against
 * a retail banking target whose transaction search concatenates its filter straight into the
 * query — the planted defect, and plainly observable:
 *
 *   GET /transactions?q=coffee  signed in  ->  200, 1 <tr>
 *   GET /transactions?q='       signed in  ->  200, 11 <tr>   every customer's rows
 *   GET /transactions?q=...     anonymous  ->  302 to the sign-in page, every time
 *
 * Three identical redirects, no difference to measure, nothing reported. Most business software
 * puts its search behind a login, so on most applications this family was asking an empty
 * question. `checkReflectedXss` beside it already carried an identity.
 */
test('the probes carry the identity they were given', async () => {
  const scanner = stub({
    baseline: { status: 200, responseText: 'ok', responseBody: { matched: 1 } },
    'unbalanced-quote': { status: 200, responseText: 'ok' },
    tautology: { status: 200, responseText: 'ok', responseBody: { matched: 1 } }
  });
  const actor = {
    label: 'customer okafor', cookie: 'northwind_session=abc',
    headers: { cookie: 'northwind_session=abc' }
  };

  await checkSqlInjection(scanner, { baseUrl: at, path: '/transactions', parameter: 'q', actor });

  assert.equal(scanner.sent.length, 3);
  assert.ok(scanner.sent.every(r => r.as === 'customer okafor'),
    'every probe is sent as the identity, not as nobody');
  assert.ok(scanner.sent.every(r => r.headers?.cookie === 'northwind_session=abc'),
    'every probe carries the session');
});

test('and are anonymous when no identity was given, rather than failing', async () => {
  const scanner = stub({
    baseline: { status: 200, responseText: 'ok', responseBody: { matched: 1 } },
    'unbalanced-quote': { status: 200, responseText: 'ok' },
    tautology: { status: 200, responseText: 'ok', responseBody: { matched: 1 } }
  });

  await checkSqlInjection(scanner, { baseUrl: at, path: '/search', parameter: 'q' });

  assert.ok(scanner.sent.every(r => r.as === 'unauthenticated'));
  assert.ok(scanner.sent.every(r => r.headers?.cookie === undefined));
});

// ---- headers and cookies (SEC-001) --------------------------------------------------------

import { checkSqlInjectionInHeaders } from '../src/checks-injection.mjs';

const headerStub = (fault) => {
  const sent = [];
  return { sent, async request(o) {
    sent.push(o);
    const id = String(o.testId).split(':')[1] ?? '';
    if (id === 'control') return { allowed: true, status: 404, responseText: 'not found' };
    const h = o.headers ?? {};
    const broken = fault === 'referer' ? String(h.Referer ?? '').endsWith("'")
      : fault === 'tenant-cookie' ? /tenant=acme'/.test(String(h.cookie ?? '')) : false;
    return broken ? { allowed: true, status: 500, responseText: "PG::SyntaxError: unterminated quoted string at or near \"'\"" }
      : { allowed: true, status: 200, responseText: '<h1>Dashboard</h1>' };
  } };
};

test('a quote in the Referer that breaks a query is reported against that header', async () => {
  const result = await checkSqlInjectionInHeaders(headerStub('referer'), { baseUrl: at, path: '/dashboard' });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].parameter, 'Referer');
  assert.equal(result.findings[0].cwe, 'CWE-89');
});

test('a quote in a session cookie that breaks a query is reported against that cookie', async () => {
  const result = await checkSqlInjectionInHeaders(headerStub('tenant-cookie'),
    { baseUrl: at, path: '/dashboard', actor: { label: 'alice', cookie: 'sid=abc; tenant=acme' } });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].parameter, 'cookie tenant');
});

test('the twin that binds every header and cookie is clean, and every one was asked', async () => {
  const scanner = headerStub(null);
  const result = await checkSqlInjectionInHeaders(scanner, { baseUrl: at, path: '/dashboard', actor: { label: 'alice', cookie: 'sid=abc; tenant=acme' } });
  assert.equal(result.ok, true, result.reason);
  assert.match(result.detail, /User-Agent, Referer, X-Forwarded-For, Accept-Language, cookie sid, cookie tenant/);
});

test('an ORM rejecting the query it built is recognised as the same flaw', async () => {
  const scanner = stub({
    baseline: { status: 200, responseText: '<ul><li>Widget</li></ul>' },
    'unbalanced-quote': { status: 500, responseText: 'org.hibernate.hql.internal.ast.QuerySyntaxException: unexpected token' },
    tautology: { status: 200, responseText: '<ul><li>Widget</li></ul>' }
  });
  const result = await checkSqlInjection(scanner, { baseUrl: at, path: '/search', parameter: 'q' });
  assert.equal(result.findings.length, 1, JSON.stringify(result).slice(0, 300));
  assert.match(result.findings[0].description, /hibernate/);
});
