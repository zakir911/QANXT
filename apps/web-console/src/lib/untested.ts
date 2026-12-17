/**
 * Why a security scan did not test what it was configured to, grouped by what would fix it.
 *
 * A scan reports one line per check and address it could not decide: on a real application
 * that was 27 checks across 40 addresses, printed as one paragraph, and the reader learned
 * nothing from it except that it was long. Every line has one of a handful of causes, and each
 * cause has one remedy, so the page shows the causes with their remedy and keeps every line
 * one click away. Nothing is dropped: a line no rule recognises is grouped as "could not reach
 * a verdict" with its own words.
 */
export interface UntestedLine { check: string; target: string | null; note: string }

export interface UntestedGroup {
  key: string;
  title: string;
  fix: string;
  /** Distinct checks in this group, in the order first seen. */
  checks: string[];
  lines: UntestedLine[];
}

interface Rule { key: string; title: string; fix: string; matches: RegExp }

// Ordered by what a person can do about it: the first match wins, and the order on the page
// is this order, so the reasons with a setting to change come first.
const RULES: Rule[] = [
  {
    key: 'active', matches: /does not permit active testing|profile does not run this risk|may run passive scans but not active/i,
    title: 'The authorization does not permit active testing',
    fix: 'Edit the authorization and permit active testing. Active checks send crafted requests, so point the scan at a test environment rather than production.'
  },
  {
    key: 'destructive', matches: /destructive/i,
    title: 'Requests that change or delete data are not permitted',
    fix: 'Permit destructive testing in the authorization, and only for an environment whose data can be thrown away.'
  },
  {
    key: 'production', matches: /production|different environment from the one the scope authorizes/i,
    title: 'The scan is not authorized for this environment',
    fix: 'Scan a test environment, or authorize production both on the environment and in the security authorization.'
  },
  {
    key: 'scope', matches: /allowed domains|allowlist|allowed paths|is blocked \(pattern|Scheme '|scope exists but is not enabled|not absolute/i,
    title: 'Addresses outside what the authorization allows',
    fix: 'Add the host or path to the authorization if it belongs to this application.'
  },
  {
    key: 'accounts', matches: /identit|could not sign in|sign-?in|signed-in|authenticated session|known account|owning|owner|intrud|writer|read-only|privileged|lesser/i,
    title: 'Needs test accounts to sign in with',
    fix: 'Add sign-in accounts to the environment: at least two with different roles, for example an ordinary user and an administrator, so access-control checks can compare what each is allowed to do.'
  },
  {
    key: 'surface', matches: /nothing in the discovered surface implied it/i,
    title: 'Nothing discovered needed these checks',
    fix: 'Nothing to do if the application has no such feature (file upload, password reset, an API taking ids). If it does, run discovery again so it reaches those screens.'
  },
  {
    key: 'limits', matches: /At the limit of/i,
    title: "Stopped by the scan's rate or time limits",
    fix: 'Raise the limits in the authorization, or scan a smaller part of the application.'
  },
  {
    key: 'engine', matches: /\bthrew\b|has no runner/i,
    title: 'QA NXT could not run the check',
    fix: "A problem in QA NXT, not in the application. Report it with the scan's reference."
  }
];

const OTHER = {
  key: 'inconclusive',
  title: 'Ran, but could not reach a verdict',
  fix: 'Each line says what the check needed and did not have. Open them to see; most need an account, a form or a page the scan did not find.'
};

/** "passive.cors on /a: note" or "upload.unrestricted: note". */
export function parseUntested(line: string): UntestedLine {
  const match = /^([a-z][\w.-]*)(?: on (.+?))?: ([\s\S]*)$/i.exec(line.trim());
  return match
    ? { check: match[1] ?? '', target: match[2] ?? null, note: match[3] ?? '' }
    : { check: '', target: null, note: line.trim() };
}

export function groupUntested(lines: readonly string[]): UntestedGroup[] {
  const groups = new Map<string, UntestedGroup>();
  for (const raw of lines) {
    const line = parseUntested(raw);
    const rule = RULES.find(r => r.matches.test(line.note)) ?? OTHER;
    let group = groups.get(rule.key);
    if (!group) {
      group = { key: rule.key, title: rule.title, fix: rule.fix, checks: [], lines: [] };
      groups.set(rule.key, group);
    }
    if (line.check && !group.checks.includes(line.check)) group.checks.push(line.check);
    group.lines.push(line);
  }
  const order = [...RULES.map(r => r.key), OTHER.key];
  return [...groups.values()].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
}

export interface SecurityVerdict { tone: 'bad' | 'warn' | 'good' | 'neutral'; headline: string }

/**
 * The one sentence at the top of the security page.
 *
 * It never says "secure", and it never lets zero findings read as clean when most checks did
 * not run: "0 open, 0 critical, 0 high" beside 5 of 32 checks run was read as a pass.
 */
export function securityVerdict(input: {
  scanned: boolean; checksRun: number; checksConfigured: number; coverageEnough: boolean;
  open: number; critical: number; high: number;
}): SecurityVerdict {
  const { scanned, checksRun, checksConfigured, coverageEnough, open, critical, high } = input;
  if (!scanned) return { tone: 'warn', headline: 'Not scanned yet. Nothing is known about this application’s security from QA NXT.' };
  const ran = `${checksRun} of ${checksConfigured} check${checksConfigured === 1 ? '' : 's'} ran`;
  if (open > 0) {
    const worst = [critical > 0 ? `${critical} critical` : '', high > 0 ? `${high} high` : ''].filter(Boolean).join(', ');
    const findings = `${open} open finding${open === 1 ? '' : 's'}${worst ? ` (${worst})` : ''}`;
    return {
      tone: critical + high > 0 ? 'bad' : 'warn',
      headline: coverageEnough ? `${findings}. ${ran}.` : `${findings}, and only ${ran}, so there may be more.`
    };
  }
  return coverageEnough
    ? { tone: 'good', headline: `Nothing found in what was tested: ${ran}. That is not a statement that the application is secure.` }
    : { tone: 'warn', headline: `Not enough was tested to call this clean: only ${ran}.` };
}

/**
 * The gate's sentence without its "Untested: …" tail, which on a real scan was forty
 * check-and-address lines in one paragraph. The page shows those lines grouped by cause, so the
 * sentence keeps its verdict and loses only the list it would repeat.
 */
export function gateSummaryWithoutUntested(summary: string): string {
  const at = summary.indexOf(' Untested: ');
  return at < 0 ? summary : `${summary.slice(0, at)} What was not tested is listed by cause on this page.`;
}
