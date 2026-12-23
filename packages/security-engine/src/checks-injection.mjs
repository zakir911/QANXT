/**
 * Injection: SQL, NoSQL, command and template.
 *
 * Every check here is detection only. Nothing extracts data, nothing executes a command,
 * nothing reads a file, nothing writes anything. The probes are the smallest ones that
 * produce a distinguishable answer:
 *
 *   SQL       an unbalanced quote, and a tautology compared against a baseline count
 *   NoSQL     an operator object where a string belongs
 *   command   one metacharacter, looking for a shell-shaped error
 *   template  {{7*7}}, looking for 49
 *
 * Two of those — the tautology and the arithmetic marker — are comparisons, not payloads.
 * A tautology is only evidence if the same query without it returned fewer rows, and 49 is
 * only evidence if 49 was not already in the response. Both baselines are taken first, and
 * a check that cannot take its baseline reports inconclusive rather than guessing.
 *
 * `' OR '1'='1` is the one probe here that could, against a real application, return rows
 * the caller is not entitled to. It is sent against a single named parameter, once, and
 * the finding records only the row *count*, never the rows.
 */
import { SECURITY_RISK } from './scope-guard.mjs';
import { SeverityFactors, confidenceFrom } from './severity.mjs';
import { at, withQuery } from './target-url.mjs';
import { authHeaders } from './credentials.mjs';
import { plural } from './plural.mjs';

/**
 * A row count, or "? rows" when the response gave no countable rows.
 *
 * Passing the "?" straight to plural() sent it through Number() and printed "NaN rows" —
 * a finding that reads as broken rather than as a measurement nobody could take.
 */
function rows(count) {
  return typeof count === 'number' && Number.isFinite(count) ? plural(count, 'row') : '? rows';
}


/** Error signatures that indicate a query reached a database engine and broke. */
const SQL_ERRORS = [
  /SQLSTATE\[/i, /syntax error/i, /unclosed quotation mark/i, /unterminated quoted string/i,
  /ORA-\d{5}/, /PG::SyntaxError/i, /SQLiteException/i, /You have an error in your SQL syntax/i,
  /mysql_fetch/i, /Npgsql\./i,
  // What an ORM says when the query it built from a value will not parse: the same flaw one
  // layer up, where the application concatenated into HQL, JPQL or a raw-query helper.
  /org\.hibernate\.(?:hql|QueryException|query\.SyntaxException)/i, /QuerySyntaxException/, /SequelizeDatabaseError/,
  /Doctrine\\ORM\\Query\\QueryException/, /ActiveRecord::StatementInvalid/, /django\.db\.utils\.\w*Error/,
  /System\.Data\.Entity\.\w*Exception|Microsoft\.EntityFrameworkCore\.\w*Exception/
];

/** Error signatures that indicate the value reached a shell. */
const SHELL_ERRORS = [
  /\/bin\/(sh|bash):/i, /command not found/i, /not recognized as an internal or external command/i,
  /sh: \d+:/i, /Syntax error: .* unexpected/i
];

const matches = (text, patterns) => patterns.find(p => p.test(text ?? ''));

/** What a shell reads as the end of one command or the start of another, with the probe id of each. */
export const COMMAND_SEPARATORS = [[';', 'metacharacter'], ['|', 'separator-pipe'], ['&&', 'separator-and'],
  ['`', 'separator-backtick'], ['$(', 'separator-subshell'], ['\n', 'separator-newline']];

/**
 * How many rows an answer holds — from JSON, or from the markup of a rendered page.
 *
 * It read JSON only, and `responseBody` is the parsed object *or the text*, so on any
 * server-rendered application this returned null, `widened` could never be true, and the
 * behavioural half of this check did not exist. Only the error signature was left, and an
 * application whose injection does not surface a database error then produced nothing at all.
 *
 * Measured on a retail banking target whose transaction search concatenates its filter:
 *
 *   GET /transactions?q=coffee  ->  1 <tr>   (the header alone)
 *   GET /transactions?q='       ->  11 <tr>  (every customer's rows, not just the caller's)
 *
 * The whole defect is in that difference, the check ran, and it reported nothing.
 *
 * Counted rather than parsed, and **compared rather than read**: the page's own chrome
 * contributes the same count to both answers, so the difference is the result set changing and
 * the absolute number does not have to mean anything. `<tr>` first because that is what a
 * result table is; `<li>` after it, for a list. A page that renders rows as divs is not
 * counted here and says so rather than passing.
 */
export const countRows = body => {
  if (body === null || body === undefined) return null;

  if (typeof body === 'object') {
    if (typeof body.matched === 'number') return body.matched;
    for (const value of Object.values(body)) if (Array.isArray(value)) return value.length;
    return null;
  }

  if (typeof body !== 'string') return null;
  const tableRows = (body.match(/<tr[\s>]/gi) ?? []).length;
  if (tableRows > 0) return tableRows;
  const listItems = (body.match(/<li[\s>]/gi) ?? []).length;
  return listItems > 0 ? listItems : null;
};

/**
 * Who a probe is sent as: the identity supplied, or nobody.
 *
 * These three checks declared `as: 'unauthenticated'` and sent no credentials, so a parameter
 * behind a sign-in could never be reached. On a retail banking target whose transaction search
 * concatenates its filter, all three probes were answered **302** to the sign-in page — the same
 * answer three times, no difference to measure, and the check reported nothing about a defect
 * that is plainly there.
 *
 * Most business software puts its search behind a login, so on most applications this family
 * was asking an empty question. `checkReflectedXss` beside it already carries an identity when
 * one is available, and `checkErrorDisclosure` is explicit about why: with a session where one
 * is available and without one where it is not. Same rule here.
 *
 * Injection is not an authorization question, so a probe sent with a session is not weaker
 * evidence: it establishes that *a user of this application* controls part of a query, which is
 * the claim. The sign-in bypass probe in `checkNoSqlInjection` is deliberately left anonymous,
 * because being anonymous is the whole point of it.
 */
const asWhoever = (actor) => actor
  ? { headers: authHeaders(actor), as: actor.label }
  : { as: 'unauthenticated' };

/**
 * Why a clean answer from an injection probe says nothing, when it does not.
 *
 * Defect 229, the shape of defect 109: `/search` answered 404 on every lab, and command, LDAP,
 * XPath and template injection each reported the parameter clean. Nothing was there to inject
 * into, so the absence of a signature was the absence of an application. Asked only on the
 * clean branch: a signature that does appear is still a finding, whatever the baseline said.
 * Path traversal is deliberately not asked this, because a file reader answering 404 for a
 * file that does not exist is the ordinary baseline it is built around.
 */
export function unansweredBaseline(baseline) {
  const status = baseline?.status ?? 0;
  if (!status) return 'The plain value got no response, so a probe answer without a signature says nothing.';
  if (status === 404 || status === 405 || status === 410) {
    return `The plain value was answered ${status}: there is nothing at that address to inject into, so no `
      + 'signature in the probe answers is not evidence the parameter is handled safely.';
  }
  if (status === 401 || status === 403) {
    return `The plain value was refused (${status}) to this caller, so the probes never reached whatever reads `
      + 'the parameter.';
  }
  return null;
}

/**
 * The second half of defect 229: a client-rendered application answers every address with the
 * same 200 shell, so `/search` "answers" and no server code ever reads the parameter. One
 * request to an address that cannot exist is the control. If it comes back with the same body
 * as the plain value, the address is a catch-all and the clean answer is about the shell.
 */
async function catchAll(scanner, baseUrl, baseline, testId, actor) {
  const body = baseline?.responseText ?? '';
  const control = await scanner.request({
    url: at(baseUrl, '/qanxt-no-such-address-4d1f'), risk: SECURITY_RISK.ACTIVE,
    testId: `${testId}:control`, ...asWhoever(actor), note: 'an address that cannot exist, as a control'
  });
  if (!control.allowed || control.status !== baseline.status) return null;
  return (control.responseText ?? '') === body
    ? `The plain value and an address that cannot exist got the same ${baseline.status} answer, so this address `
      + 'is a catch-all (a client-rendered shell, typically) and no server code was shown to read the parameter.'
    : null;
}

async function cleanOr(scanner, baseUrl, baseline, testId, actor, clean) {
  const reason = unansweredBaseline(baseline) ?? await catchAll(scanner, baseUrl, baseline, testId, actor);
  return reason ? { skipped: false, findings: [], inconclusive: true, reason } : clean;
}

/**
 * SQL injection, by two independent indicators.
 *
 * An error signature alone is Medium confidence — plenty of applications return a database
 * error for input they simply did not expect. A tautology that widens the result set is the
 * behavioural indicator, and the two together are what makes the finding High.
 */
export async function checkSqlInjection(scanner, { baseUrl, path, parameter, actor, benign = 'Synthetic Widget', testId = 'SECA-SQLI' }) {
  const probe = async (value, id, note) => scanner.request({
    url: withQuery(baseUrl, path, parameter, value),
    risk: SECURITY_RISK.ACTIVE, testId: `${testId}:${id}`,
    ...asWhoever(actor), note
  });

  const baseline = await probe(benign, 'baseline', 'a benign value, to establish what a normal answer looks like');
  if (!baseline.allowed) return { skipped: true, decision: baseline.decision, findings: [] };

  const quote = await probe(`${benign}'`, 'unbalanced-quote', 'one unbalanced quote');
  if (!quote.allowed) return { skipped: true, decision: quote.decision, findings: [] };

  const tautology = await probe(`' OR '1'='1`, 'tautology', 'a tautology, to see whether the result set widens');
  if (!tautology.allowed) return { skipped: true, decision: tautology.decision, findings: [] };

  const errorSignature = matches(quote.responseText, SQL_ERRORS);
  const baseRows = countRows(baseline.responseBody);
  const tautRows = countRows(tautology.responseBody);
  const widened = baseRows !== null && tautRows !== null && tautRows > baseRows;

  // Could the widening question be asked at all? A pass here used to be returned when it
  // could not, and the detail printed it: "tautology returned ? rows against a baseline of ?".
  // Half the check silently absent, reported as the application being sound. This project's own
  // rule is that a pass means the expected behaviour was observed, and nothing was.
  if (!errorSignature && (baseRows === null || tautRows === null)) {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: 'Not evaluated: the unbalanced quote answered '
        + `${quote.status} with no database error signature, and the number of rows in these `
        + 'answers could not be counted, so whether a tautology widens the result set could not '
        + 'be asked. Rows are counted from a JSON array, a table or a list; an application that '
        + 'renders its results some other way is not measured here. This is reported as not '
        + 'tested rather than as a pass.'
    };
  }

  if (!errorSignature && !widened) {
    return { skipped: false, findings: [], ok: true,
             detail: `unbalanced quote answered ${quote.status} with no database error signature; `
               + `tautology returned ${rows(tautRows)} against a baseline of ${rows(baseRows)}` };
  }

  const indicators = [
    errorSignature ? `a database error matching ${errorSignature}` : null,
    widened ? `the result set widening from ${baseRows} to ${plural(tautRows, 'row')}` : null
  ].filter(Boolean);

  return {
    skipped: false,
    findings: [{
      category: 'SqlInjection',
      title: `'${parameter}' is concatenated into a SQL query`,
      endpoint: path, httpMethod: 'GET', parameter, observedAsRole: 'unauthenticated',
      description: `Two probes against '${parameter}': ${indicators.join(', and ')}. No data was extracted `
        + 'and no second statement was attempted — only the row count is recorded, never the rows.',
      impact: 'An attacker controls part of a database query, which in the general case means reading, '
        + 'changing or destroying anything the application\'s database account can reach.',
      remediation: 'Use parameterised queries. Escaping the input is not a substitute.',
      cwe: 'CWE-89', cweConfidence: 'confirmed',
      owaspApiCategory: 'API8:2023', owaspWebCategory: 'A03:2021',
      severityFactors: new SeverityFactors('trivial', 'severe', 'none', 'credentials', 'public'),
      confidence: confidenceFrom({
        reproduced: true, corroborated: indicators.length > 1, unambiguous: indicators.length > 1
      }),
      exchanges: [baseline, quote, tautology],
      coverageNote: 'Detection only. No extraction, no stacked statement, no time-based probe, no attempt '
        + 'to determine the schema.'
    }]
  };
}

/** NoSQL injection: an operator object accepted where a string belongs. */
export async function checkNoSqlInjection(scanner, { baseUrl, path, field = 'password', companion = { username: 'alice' }, testId = 'SECA-NOSQLI' }) {
  const post = async (value, id, note) => scanner.request({
    url: at(baseUrl, `${path}`), method: 'POST', risk: SECURITY_RISK.STATE_CHANGING,
    headers: { 'content-type': 'application/json' }, body: { ...companion, [field]: value },
    // Deliberately anonymous, unlike the other three: this probe asks whether an operator
    // object gets past the sign-in, and being signed in already would answer nothing.
    as: 'unauthenticated', testId: `${testId}:${id}`, note
  });

  const baseline = await post('qanxt-deliberately-wrong-value', 'baseline', 'an ordinary string value');
  if (!baseline.allowed) return { skipped: true, decision: baseline.decision, findings: [] };

  const operator = await post({ $ne: null }, 'operator', 'a query operator where a string belongs');
  if (!operator.allowed) return { skipped: true, decision: operator.decision, findings: [] };

  // The finding is that the operator changed the outcome in the caller's favour. An
  // application that answers 400 to a non-string is doing exactly the right thing.
  const baselineFailed = baseline.status >= 400;
  const operatorSucceeded = operator.status >= 200 && operator.status < 300;

  if (!(baselineFailed && operatorSucceeded)) {
    return { skipped: false, findings: [], ok: true,
             detail: `string value ${baseline.status}, operator object ${operator.status}` };
  }

  return {
    skipped: false,
    findings: [{
      category: 'NoSqlInjection',
      title: `'${field}' accepts a query operator in place of a value`,
      endpoint: path, httpMethod: 'POST', parameter: field, observedAsRole: 'unauthenticated',
      description: `A string value was refused (${baseline.status}) while an operator object was accepted `
        + `(${operator.status}). The request body reaches the query unchecked, so a caller can supply a `
        + 'condition rather than a value.',
      impact: 'Authentication and filtering can be bypassed by sending a condition that is always true.',
      remediation: 'Validate the type of every field before it reaches the query, and reject objects where '
        + 'a scalar is expected.',
      cwe: 'CWE-943', cweConfidence: 'confirmed',
      owaspApiCategory: 'API8:2023', owaspWebCategory: 'A03:2021',
      // 'straightforward' rather than 'trivial': the attacker has to work out that the field
      // reaches a query untyped and craft an operator for the engine behind it. That is a
      // short step, not a free one, and the difference is what keeps this High rather than
      // Critical.
      severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'credentials', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [baseline, operator]
    }]
  };
}

/**
 * Command injection, by error signature only.
 *
 * The probe is a single metacharacter appended to an otherwise valid value. It does not
 * name a command, does not chain one, and does not attempt a callback or a sleep. What it
 * looks for is the application reporting a shell error, which means the value reached a
 * shell — the finding, without anything having been run.
 */
export async function checkCommandInjection(scanner, { baseUrl, path, parameter, actor, benign = 'localhost', testId = 'SECA-CMDI' }) {
  const probe = async (value, id, note) => scanner.request({
    url: withQuery(baseUrl, path, parameter, value),
    risk: SECURITY_RISK.ACTIVE, testId: `${testId}:${id}`, ...asWhoever(actor), note
  });

  const baseline = await probe(benign, 'baseline', 'a valid value');
  if (!baseline.allowed) return { skipped: true, decision: baseline.decision, findings: [] };

  // ';' first, then the other ways a shell is told a command has ended or begun. An input
  // filter written against ';' alone is the common half-fix, and a pipe or a newline walks
  // past it. None of them names a command: each only leaves the shell a syntax error to report.
  let metacharacter = null;
  let signature = null;
  let used = ';';
  const tried = [];
  for (const [separator, id] of COMMAND_SEPARATORS) {
    const answer = await probe(`${benign}${separator}`, id, `the shell separator ${JSON.stringify(separator)}, naming no command`);
    if (!answer.allowed) return { skipped: true, decision: answer.decision, findings: [] };
    tried.push(`${JSON.stringify(separator)} ${answer.status}`);
    metacharacter ??= answer;
    signature = matches(answer.responseText, SHELL_ERRORS);
    if (signature) { metacharacter = answer; used = separator; break; }
  }
  if (!signature) {
    return cleanOr(scanner, baseUrl, baseline, testId, actor, { skipped: false, findings: [], ok: true,
             detail: `${COMMAND_SEPARATORS.length} shell separators answered with no shell error signature (${tried.join(', ')})` });
  }

  return {
    skipped: false,
    findings: [{
      category: 'CommandInjection',
      title: `'${parameter}' reaches a shell`,
      endpoint: path, httpMethod: 'GET', parameter, observedAsRole: 'unauthenticated',
      description: `Appending a single ${JSON.stringify(used)} to a valid value produced a response matching ${signature}, `
        + 'which is a shell reporting that it could not run what it was given. The probe named no command '
        + 'and nothing was executed: the finding is that the value reached a shell at all.',
      impact: 'An attacker who controls part of a shell command controls the process that runs it.',
      remediation: 'Do not build shell commands from input. Use an API that takes an argument list, and '
        + 'validate against an allowlist.',
      cwe: 'CWE-78', cweConfidence: 'confirmed',
      owaspApiCategory: 'API8:2023', owaspWebCategory: 'A03:2021',
      severityFactors: new SeverityFactors('trivial', 'severe', 'none', 'credentials', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [baseline, metacharacter],
      coverageNote: 'Detection only. No command was named, chained, timed or called back.'
    }]
  };
}

/** What a directory server's client library says when a filter will not parse. */
export const LDAP_ERRORS = [
  /javax\.naming\.(?:directory\.)?InvalidSearchFilterException/i, /\bBad search filter\b/i,
  /\bLDAPException\b/, /ldap_search(?:_ext)?\(\)/i, /com\.sun\.jndi\.ldap/i,
  /System\.DirectoryServices(?:\.Protocols)?\.\w*Exception/i, /\bLdapErr:/i,
  /unbalanced parenthes(?:is|es) in (?:search )?filter/i, /ldap3\.core\.exceptions\.LDAP\w*Error/i
];
/** What an XML path engine says when an expression will not parse. */
export const XPATH_ERRORS = [
  /\bXPathException\b/, /\bXPathEvalError\b/, /System\.Xml\.XPath\.\w*Exception/i,
  /SimpleXMLElement::xpath\(\)/i, /\bxmlXPathEval\w*/i, /DOMXPath::(?:query|evaluate)\(\)/i,
  /javax\.xml\.xpath\.XPathExpressionException/i, /lxml\.etree\.XPath\w*Error/i,
  /Expression must evaluate to a node-set/i
];

/**
 * LDAP and XPath injection, by the engine's own parse error (WSTG-INPV-06, WSTG-INPV-09).
 *
 * The probes are a closing parenthesis with no opening one, which only an LDAP filter cares about, and an
 * unbalanced quote, which an XPath expression does. Neither reads or widens anything: the
 * finding is the directory or XML library reporting that the value reached its parser. A
 * baseline with a plain value must not already carry the signature, so a page that documents
 * LDAP errors is never mistaken for one that throws them.
 */
export async function checkLdapXpathInjection(scanner, { baseUrl, path, parameter, actor, benign = 'qanxt', testId = 'SECA-LDAP-XPATH' }) {
  const probe = async (value, id, note) => scanner.request({
    url: withQuery(baseUrl, path, parameter, value),
    risk: SECURITY_RISK.ACTIVE, testId: `${testId}:${id}`, ...asWhoever(actor), note
  });

  const baseline = await probe(benign, 'baseline', 'a plain value, to establish what an ordinary answer carries');
  if (!baseline.allowed) return { skipped: true, decision: baseline.decision, findings: [] };
  const already = matches(baseline.responseText, [...LDAP_ERRORS, ...XPATH_ERRORS]);
  if (already) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `The answer to a plain value already matches ${already}, so a parse error after a probe would prove nothing.` };
  }

  const kinds = [
    { id: 'ldap', value: `${benign})`, patterns: LDAP_ERRORS, category: 'LdapInjection', cwe: 'CWE-90',
      engine: 'an LDAP filter', note: 'an unbalanced parenthesis, which only an LDAP filter parses',
      remediation: 'Escape filter metacharacters (RFC 4515) before building the filter, or use the library\'s parameterised search.' },
    { id: 'xpath', value: `${benign}'`, patterns: XPATH_ERRORS, category: 'XpathInjection', cwe: 'CWE-643',
      engine: 'an XPath expression', note: 'an unbalanced quote, which an XPath expression parses',
      remediation: 'Pass the value as an XPath variable rather than concatenating it into the expression.' }
  ];
  const exchanges = [baseline];
  const findings = [];
  for (const kind of kinds) {
    const answer = await probe(kind.value, kind.id, kind.note);
    if (!answer.allowed) return { skipped: true, decision: answer.decision, findings: [] };
    exchanges.push(answer);
    const signature = matches(answer.responseText, kind.patterns);
    if (!signature) continue;
    findings.push({
      category: kind.category,
      title: `'${parameter}' reaches ${kind.engine}`,
      endpoint: path, httpMethod: 'GET', parameter, observedAsRole: actor ? 'authenticated' : 'unauthenticated',
      description: `Appending ${JSON.stringify(kind.value.slice(benign.length))} to a plain value produced an answer matching `
        + `${signature}, which is ${kind.engine} failing to parse. A plain value did not. Nothing was read or widened: `
        + 'the finding is that the value reached the parser at all.',
      impact: 'Whoever controls part of the expression can change what it selects: other users\' records, or a '
        + 'sign-in that matches any account.',
      remediation: kind.remediation,
      cwe: kind.cwe, cweConfidence: 'confirmed',
      owaspApiCategory: 'API8:2023', owaspWebCategory: 'A03:2021',
      severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'personalData', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [baseline, answer],
      coverageNote: 'Detection by parse error only. No filter or expression was widened.'
    });
  }
  if (findings.length > 0) return { skipped: false, findings };
  return cleanOr(scanner, baseUrl, baseline, testId, actor, { skipped: false, findings: [], ok: true,
           detail: 'an unbalanced closing parenthesis and an unbalanced quote produced no LDAP or XPath parse error' });
}

/**
 * Server-side template injection, by arithmetic that could not have been there already.
 *
 * `{{7*7}}` → `49`. The baseline exists to rule out an application that happens to contain
 * 49 for its own reasons, which would otherwise be a false positive on an application that
 * does nothing wrong.
 *
 * Server-side includes are asked in the same pass (WSTG-INPV-08). SSI has no arithmetic, so the
 * marker is assembled by the server: two variables are set and the second built from the first,
 * and only an engine that processed the directives can print `QANXT_SSI_7` — the input never
 * contains it in one piece, so no reflection, escaped or not, can produce it.
 */
export const SSI_PROBE = '<!--#set var="qanxta" value="QANXT" --><!--#set var="qanxtb" value="${qanxta}_SSI_7" --><!--#echo var="qanxtb" -->';
export const SSI_MARKER = 'QANXT_SSI_7';

export async function checkTemplateInjection(scanner, { baseUrl, path, parameter, actor, testId = 'SECA-SSTI' }) {
  const probe = async (value, id, note) => scanner.request({
    url: withQuery(baseUrl, path, parameter, value),
    risk: SECURITY_RISK.ACTIVE, testId: `${testId}:${id}`, ...asWhoever(actor), note
  });

  const baseline = await probe('qanxt-template-baseline', 'baseline',
    'a plain value, to establish that 49 is not already in the response');
  if (!baseline.allowed) return { skipped: true, decision: baseline.decision, findings: [] };

  const arithmeticUsable = !(baseline.responseText ?? '').includes('49');
  const ssiUsable = !(baseline.responseText ?? '').includes(SSI_MARKER);

  const attempts = [
    ...(arithmeticUsable ? [
      { id: 'handlebars', value: '{{7*7}}', kind: 'template' },
      { id: 'erb-jinja', value: '${7*7}', kind: 'template' },
      { id: 'razor-angular', value: '{{ 7 * 7 }}', kind: 'template' }
    ] : []),
    ...(ssiUsable ? [{ id: 'ssi', value: SSI_PROBE, kind: 'ssi' }] : [])
  ];
  if (attempts.length === 0) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'The response already contains 49 and the include marker for reasons unrelated to the probe, '
               + 'so neither marker can distinguish evaluation from coincidence here.' };
  }

  const exchanges = [baseline];
  const evaluated = [];
  for (const attempt of attempts) {
    const result = await probe(attempt.value, attempt.id,
      attempt.kind === 'ssi' ? 'server-side include directives assembling a marker' : `arithmetic marker ${attempt.value}`);
    if (!result.allowed) return { skipped: true, decision: result.decision, findings: [] };
    exchanges.push(result);
    const text = result.responseText ?? '';
    if (attempt.kind === 'ssi' ? text.includes(SSI_MARKER) : text.includes('49')) evaluated.push(attempt);
  }

  const templates = evaluated.filter(a => a.kind === 'template');
  const ssi = evaluated.some(a => a.kind === 'ssi');
  const findings = [];
  if (templates.length > 0) {
    findings.push({
      category: 'TemplateInjection',
      title: `'${parameter}' is evaluated as a template`,
      endpoint: path, httpMethod: 'GET', parameter, observedAsRole: 'unauthenticated',
      description: `${templates.map(a => a.value).join(' and ')} came back as 49, and a plain value in the `
        + 'same parameter did not produce 49. The input is being evaluated rather than rendered.',
      impact: 'Template evaluation of input commonly leads to reading server-side state and, depending on '
        + 'the engine, to running code.',
      remediation: 'Never compile input as a template. Pass it as data to a fixed template instead.',
      cwe: 'CWE-1336', cweConfidence: 'confirmed',
      owaspApiCategory: 'API8:2023', owaspWebCategory: 'A03:2021',
      // 'straightforward': what follows the arithmetic marker depends entirely on which
      // engine is behind it, and reaching anything worth having takes engine-specific work.
      severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'credentials', 'public'),
      confidence: confidenceFrom({ reproduced: true, corroborated: true, unambiguous: true }),
      exchanges,
      coverageNote: 'Arithmetic only. No engine-specific object traversal or code execution was attempted.'
    });
  }
  if (ssi) {
    findings.push({
      category: 'SsiInjection',
      title: `'${parameter}' is processed as server-side includes`,
      endpoint: path, httpMethod: 'GET', parameter, observedAsRole: 'unauthenticated',
      description: `Include directives sent in '${parameter}' set two variables and printed the second, and the `
        + `answer carried ${SSI_MARKER}, which only an engine that ran the directives could have assembled: `
        + 'the input never contains it in one piece. A plain value did not produce it.',
      impact: 'Server-side includes can read files and, where exec is enabled, run commands as the web server.',
      remediation: 'Turn off include processing for responses that carry input, or encode input before it is '
        + 'written into a page the server parses for includes.',
      cwe: 'CWE-97', cweConfidence: 'confirmed',
      owaspApiCategory: 'API8:2023', owaspWebCategory: 'A03:2021',
      severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'credentials', 'public'),
      confidence: confidenceFrom({ reproduced: true, corroborated: true, unambiguous: true }),
      exchanges,
      coverageNote: 'Variables were set and echoed. No file was included and nothing was executed.'
    });
  }
  if (findings.length > 0) return { skipped: false, findings };

  // A question that could not be asked is not answered by the other one coming back clean.
  if (!arithmeticUsable || !ssiUsable) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: !arithmeticUsable
               ? 'The response already contains 49 for reasons unrelated to the probe, so the arithmetic markers '
                 + 'cannot distinguish evaluation from coincidence here and were not sent. The include marker was '
                 + 'sent and came back unprocessed.'
               : 'The response already contains the include marker, so it was not sent. The arithmetic markers came '
                 + 'back unevaluated.' };
  }
  return cleanOr(scanner, baseUrl, baseline, testId, actor, { skipped: false, findings: [], ok: true,
           detail: `${plural(attempts.length, 'marker')} returned unevaluated, include directives among them` });
}

/** What a file outside the application looks like when it is read back: Unix's account list
 *  and Windows' oldest configuration file. Neither appears on a web page for its own reasons. */
const FILE_SIGNATURES = [
  { name: '/etc/passwd', pattern: /\broot:[x*!]?:0:0:/ },
  { name: 'win.ini', pattern: /\[fonts\][\s\S]{0,400}\[extensions\]|for 16-bit app support/i }
];

/** The parameter names that usually carry a file or a path. Only these are probed: a traversal
 *  sequence in a search box is a waste of requests and of the reader's attention. */
export const FILE_PARAMETER = /^(file|filename|file_name|path|filepath|doc|document|template|tpl|page|include|inc|download|attachment|report|folder|dir|directory|img|image|src|load|read|view|layout|lang|locale)$/i;

/**
 * Path traversal, proved by content rather than by status.
 *
 * A 200 to `../../etc/passwd` proves nothing: plenty of applications answer every unknown value
 * with their own page. A finding needs the file itself in the answer — the first line of the
 * system's account list, or Windows' win.ini — and a baseline with an ordinary value that does
 * not already contain it. Read only, and only files present on every machine of that kind.
 */
export async function checkPathTraversal(scanner, { baseUrl, path, parameter, actor, testId = 'SECA-PATH' }) {
  const probe = async (value, id, note, raw = false) => scanner.request({
    // Through withQuery, as defect 240 moved nine other checks: built by appending, a target
    // discovered as `/download?file={v}` was sent `file={v}&file=<probe>`, the application read
    // the first, and no traversal value ever reached it. The one probe meant to arrive
    // unencoded is put back raw in place of a marker.
    url: raw ? withQuery(baseUrl, path, parameter, 'QANXTRAWVALUE').replace('QANXTRAWVALUE', value) : withQuery(baseUrl, path, parameter, value),
    risk: SECURITY_RISK.ACTIVE, testId: `${testId}:${id}`, ...asWhoever(actor), note
  });

  const baseline = await probe('qanxt-baseline.txt', 'baseline', 'an ordinary file name, to establish what the answer is without traversal');
  if (!baseline.allowed) return { skipped: true, decision: baseline.decision, findings: [] };
  const already = FILE_SIGNATURES.find(s => s.pattern.test(baseline.responseText ?? ''));
  if (already) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `The answer to an ordinary value already contains what ${already.name} looks like, so reading it `
               + 'back after a traversal would prove nothing.' };
  }

  const attempts = [
    { id: 'unix', value: '../../../../../../../../etc/passwd' },
    { id: 'unix-encoded', value: '..%2f..%2f..%2f..%2f..%2f..%2f..%2f..%2fetc%2fpasswd', raw: true },
    { id: 'unix-stripped', value: '....//....//....//....//....//....//etc/passwd' },
    { id: 'windows', value: '..\\..\\..\\..\\..\\..\\windows\\win.ini' }
  ];
  const exchanges = [baseline];
  for (const attempt of attempts) {
    const answer = await probe(attempt.value, attempt.id, 'a relative path climbing out of the application', attempt.raw);
    if (!answer.allowed) return { skipped: true, decision: answer.decision, findings: [] };
    exchanges.push(answer);
    const read = FILE_SIGNATURES.find(s => s.pattern.test(answer.responseText ?? ''));
    if (!read) continue;
    return {
      skipped: false,
      findings: [{
        category: 'PathTraversal',
        title: `'${parameter}' reads files outside the application`,
        endpoint: path, httpMethod: 'GET', parameter, observedAsRole: actor?.label ?? 'unauthenticated',
        description: `Setting '${parameter}' to ${attempt.value} returned the contents of ${read.name}, which an ordinary `
          + 'value did not. The application joins the value to a directory and reads whatever the result names, '
          + 'so any file the process can read can be requested the same way.',
        impact: 'An attacker can read configuration, credentials and source code from the server.',
        remediation: 'Never build a file path from input. Map the value to a known file through an allowlist, or '
          + 'resolve the path and refuse anything outside the intended directory.',
        cwe: 'CWE-22', cweConfidence: 'confirmed',
        owaspApiCategory: 'API8:2023', owaspWebCategory: 'A01:2021',
        severityFactors: new SeverityFactors('trivial', 'severe', actor ? 'authenticatedUser' : 'none', 'credentials', actor ? 'authenticatedUsers' : 'public'),
        confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
        exchanges,
        coverageNote: 'Read only: a file present on every machine of its kind was requested and nothing was written.'
      }]
    };
  }
  // A clean answer needs a reader that answered. A 404 for a file that does not exist is the
  // baseline this check is built around, so defect 229's 404 rule is not applied here; but no
  // answer, a refusal or the sign-in page means no probe reached anything that reads files.
  // Measured on the document-vault lab: with the application down, every probe got status 0 and
  // the check reported "4 traversal sequences returned no file from outside the application".
  const unreached = traversalUnreached(baseline, exchanges.slice(1));
  if (unreached) return { skipped: false, findings: [], inconclusive: true, reason: unreached };
  return { skipped: false, findings: [], ok: true,
           detail: `${attempts.length} traversal sequences returned no file from outside the application` };
}

/** Why the probes reached nothing that reads files, or null when they did. */
export function traversalUnreached(baseline, answers) {
  const signIn = r => /type\s*=\s*["']?password/i.test(r?.responseText ?? '');
  if (!baseline?.status) return 'The ordinary file name got no response, so a probe answer without a file in it says nothing.';
  if (baseline.status === 401 || baseline.status === 403) return `The ordinary file name was refused (${baseline.status}) to this caller, so the probes never reached whatever reads the parameter.`;
  if (signIn(baseline)) return 'The ordinary file name was answered with a sign-in form, so the probes never reached whatever reads the parameter.';
  if (answers.length > 0 && answers.every(a => !a?.status)) return 'None of the traversal probes got a response, so no file could have come back in one.';
  return null;
}

/**
 * Whether an endpoint's XML parser expands entities a request declares (WSTG-INPV-07).
 *
 * External entities — the parser fetching a file or an address named in the request — are what
 * an attacker wants, and asking for one would read a file or call out. This asks the precondition
 * instead: an **internal** entity, declared and used in the same document. The marker is assembled
 * by the parser: the entity holds `QANXT` and the document writes `&qanxtx;_XXE_5`, so
 * `QANXT_XXE_5` cannot come back unless the entity was expanded. A parser that expands declared
 * entities has DTD processing on, which is the switch the XXE defence turns off.
 *
 * A plain XML document goes first as the control. If the endpoint does not accept XML, or does
 * not say back anything it was sent, expansion cannot be seen and it is not testable — never clean.
 */
export const XML_MARKER = 'QANXT_XXE_5';
export const XML_PLAIN = 'qanxt-xml-plain';
const xmlName = name => (/^[A-Za-z_][\w.-]*$/.test(name) ? name : 'value');

export function xmlDocument(fields, value, withEntity) {
  const names = [...new Set((fields.length ? fields : ['value']).map(xmlName))].slice(0, 8);
  const body = names.map(n => `<${n}>${value}</${n}>`).join('');
  return '<?xml version="1.0" encoding="UTF-8"?>'
    + (withEntity ? '<!DOCTYPE qanxt [<!ENTITY qanxtx "QANXT">]>' : '')
    + `<qanxt>${body}</qanxt>`;
}

export async function checkXmlEntityExpansion(scanner, {
  baseUrl, path, method = 'POST', fields = [], actor, testId = 'SECA-XML'
}) {
  const send = (document, id, note) => scanner.request({
    url: at(baseUrl, path), method, risk: SECURITY_RISK.STATE_CHANGING,
    headers: { 'content-type': 'application/xml', ...(actor ? authHeaders(actor) : {}) },
    body: document, testId: `${testId}:${id}`, as: actor?.label ?? 'unauthenticated', note
  });
  const text = r => (typeof r.responseText === 'string' ? r.responseText
    : (typeof r.responseBody === 'string' ? r.responseBody : JSON.stringify(r.responseBody ?? '')));

  const plain = await send(xmlDocument(fields, XML_PLAIN, false), 'plain', 'a plain XML document, the control');
  if (!plain.allowed) return { skipped: true, decision: plain.decision, findings: [] };
  if (plain.status === 0 || plain.status >= 400) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: plain.status === 0
               ? `${method} ${path} did not answer, so whether it parses XML is unknown.`
               : `${method} ${path} answered a plain XML document with ${plain.status}, so it does not take XML `
                 + 'from this caller and entity expansion cannot be asked.' };
  }
  if (!text(plain).includes(XML_PLAIN)) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${method} ${path} accepted a plain XML document (${plain.status}) but said back nothing it was `
               + 'sent, so whether it expands entities cannot be seen in its answer.' };
  }

  const entity = await send(xmlDocument(fields, '&qanxtx;_XXE_5', true), 'entity',
    'the same document declaring an internal entity and using it; nothing outside the document is named');
  if (!entity.allowed) return { skipped: true, decision: entity.decision, findings: [] };
  if (!text(entity).includes(XML_MARKER)) {
    return { skipped: false, findings: [], ok: true,
             detail: `${method} ${path} echoes what it is sent, and an entity declared in the document was not `
               + `expanded (${entity.status})` };
  }
  return {
    skipped: false,
    findings: [{
      category: 'XmlEntityExpansion',
      title: `${method} ${path} expands entities its request declares`,
      endpoint: path, httpMethod: method, parameter: 'body',
      observedAsRole: actor ? 'authenticated' : 'unauthenticated',
      description: `A document declaring an internal entity came back with ${XML_MARKER}, which only a parser `
        + 'that expanded the entity could have written. A plain document is echoed without it. DTD processing is '
        + 'therefore on; whether external entities are also resolved was not asked, because asking would read a '
        + 'file or call an address.',
      impact: 'With DTD processing on, an external entity reads files from the server or makes it call addresses '
        + 'of the attacker\'s choosing; a nested internal entity can exhaust its memory.',
      remediation: 'Turn off DTD processing in the XML parser (disallow-doctype-decl), or accept JSON only.',
      cwe: 'CWE-611', cweConfidence: 'likely',
      owaspApiCategory: 'API8:2023', owaspWebCategory: 'A05:2021',
      severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'credentials', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [plain, entity],
      coverageNote: 'Internal entity only. No external entity, file or address was named.'
    }]
  };
}


/** The request headers an application most often writes into a query: logged, geolocated, audited. */
export const INJECTABLE_HEADERS = ['User-Agent', 'Referer', 'X-Forwarded-For', 'Accept-Language'];

/**
 * SQL injection through the request's headers and the session's own cookies (WSTG-INPV-05).
 *
 * The parameter probes reach query strings and form fields. Headers and cookie values are input
 * too: an audit log writing the User-Agent into an INSERT, a tenant read from a cookie into a
 * WHERE clause. Each is sent once with a single quote appended to an ordinary value, and is a
 * finding only where that answer carries a database error the unaltered request did not.
 */
export async function checkSqlInjectionInHeaders(scanner, { baseUrl, path = '/', actor = null, testId = 'SECA-SQLI-HEADERS' }) {
  const base = asWhoever(actor);
  const url = new URL(path, baseUrl).toString();
  const send = (headers, id, note) => scanner.request({ url, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:${id}`,
    headers: { ...(base.headers ?? {}), ...headers }, as: base.as, note });
  const baseline = await send({ 'User-Agent': 'Mozilla/5.0 (QA NXT)' }, 'baseline', 'the page as sent normally');
  if (!baseline.allowed) return { skipped: true, decision: baseline.decision, findings: [] };
  if (matches(baseline.responseText, SQL_ERRORS)) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${path} carries a database error in its ordinary answer, so one more cannot be attributed to a header.` };
  }
  const ordinary = { 'User-Agent': 'Mozilla/5.0 (QA NXT)', Referer: new URL('/', baseUrl).toString(), 'X-Forwarded-For': '203.0.113.7', 'Accept-Language': 'en-GB' };
  const cookieHeader = String(base.headers?.cookie ?? '');
  const cookies = cookieHeader.split(';').map(c => c.trim()).filter(c => c.includes('='));
  const tried = [];
  const exchanges = [baseline];
  const attempt = async (name, headers) => {
    const answer = await send(headers, `quote-${name.toLowerCase()}`, `a single quote at the end of ${name}`);
    if (!answer.allowed) return null;
    exchanges.push(answer);
    tried.push(name);
    const signature = matches(answer.responseText, SQL_ERRORS);
    return signature ? { name, answer, signature } : null;
  };
  let hit = null;
  for (const header of INJECTABLE_HEADERS) {
    hit = await attempt(header, { [header]: `${ordinary[header]}'` });
    if (hit) break;
  }
  if (!hit) {
    for (const cookie of cookies.slice(0, 6)) {
      const name = cookie.slice(0, cookie.indexOf('='));
      const altered = cookies.map(c => (c === cookie ? `${c}'` : c)).join('; ');
      hit = await attempt(`cookie ${name}`, { cookie: altered });
      if (hit) break;
    }
  }
  if (!hit) {
    return cleanOr(scanner, baseUrl, baseline, testId, actor, { skipped: false, findings: [], ok: true,
      detail: `a single quote in ${tried.join(', ')} produced no database error` });
  }
  const isCookie = hit.name.startsWith('cookie ');
  return { skipped: false, findings: [{
    category: 'SqlInjection', subject: `sqli-header:${hit.name}`,
    title: `The ${isCookie ? hit.name.replace('cookie ', '') + ' cookie' : hit.name + ' header'} reaches a database query`,
    endpoint: path, httpMethod: 'GET', parameter: hit.name, observedAsRole: base.as,
    description: `The page answered normally, and the same request with a single quote appended to ${hit.name} answered `
      + `${hit.answer.status} with a response matching ${hit.signature}: a database rejecting the query it was given.`,
    impact: 'Whoever sends the request controls part of a database query, which usually means reading or changing any record.',
    remediation: `Pass ${isCookie ? 'cookie' : 'header'} values to the database as parameters, never by building query text from them.`,
    cwe: 'CWE-89', cweConfidence: 'confirmed', owaspWebCategory: 'A03:2021', owaspApiCategory: 'API8:2023',
    severityFactors: new SeverityFactors('straightforward', 'severe', 'none', 'personalData', 'public'),
    confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
    exchanges
  }] };
}
