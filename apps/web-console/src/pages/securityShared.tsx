import { useState } from 'react';
import { Card, ErrorNotice, TestingTypeTag, type TestingType } from '../components/ui';
import { formatRelative, humanize } from '../lib/format';
import { downloadCsv, toCsv } from '../lib/csv';
import { type SecurityScopeRecord } from './SecurityScopeEditor';

/*
 * What the Security scans list and a scan's own page share: the record shapes, how a finding
 * is explained, how one is set aside, and the spreadsheet of findings.
 */

export const VERDICT_TONE = {
  bad: 'text-bad', warn: 'text-warn', good: 'text-good', neutral: 'text-ink'
} as const;

// The editor round-trips the whole record, so the full shape lives with it rather than
// being partially restated here. This used to list only the six fields the read-only view
// displayed, which is why nothing could edit it.
export type SecurityScope = SecurityScopeRecord;

export interface Finding {
  id: string; reference: string; category: string; title: string;
  severity: string; confidence: string; status: string;
  cwe?: string | null; owaspWebCategory?: string | null;
  endpoint?: string | null; parameter?: string | null; observedAsRole?: string | null;
  firstSeenAt: string; lastSeenAt: string;
  isNew: boolean; isRegression: boolean; dispositionNote?: string | null;
  owaspApiCategory?: string | null; httpMethod?: string | null; testId?: string | null;
  /** What was seen, why it matters, how to see it again and how to fix it. */
  description?: string | null; impact?: string | null;
  remediation?: string | null; reproductionSteps?: string | null;
  severityExplanation?: string | null;
  /** The same finding in everyday words, with the fix as steps; the engine's title stays as the technical name. */
  plainTitle?: string | null; plainExplanation?: string | null; fixSteps?: string[] | null;
  /** The area of security testing it falls under, e.g. Authentication. */
  testingType?: TestingType | null;
}

/** What a finding is called on screen: its plain name when it has one. */
export const findingName = (finding: Finding) => finding.plainTitle || finding.title;

/** A finding nobody has set aside: what the tiles count and the table shows by default. */
export const SET_ASIDE = new Set(['falsePositive', 'accepted', 'resolved']);
export const isOpen = (finding: Finding) => !SET_ASIDE.has(finding.status);

export type SeverityTile = 'critical' | 'high' | 'medium' | 'low' | 'new';
export const TILE_LABEL: Record<SeverityTile, string> = {
  critical: 'Critical severity', high: 'High severity', medium: 'Medium severity',
  low: 'Low or informational severity', new: 'New in this scan'
};

/** Whether a finding belongs under a tile, so the tiles, the table and the download agree. */
export function underTile(finding: Finding, tile: SeverityTile | null, newInLatest: Set<string>): boolean {
  if (tile === null) return true;
  if (tile === 'new') return newInLatest.has(finding.id);
  const severity = finding.severity.toLowerCase();
  return tile === 'low' ? severity === 'low' || severity === 'informational' : severity === tile;
}

export interface GateRule { name: string; passed: boolean; measured: boolean; explanation: string }
export interface Gate { outcome: string; summary: string; blocked: boolean; rules: GateRule[]; reasons: string[] }

export interface Scan {
  id: string; reference: string; profile: string; status: string;
  requestsIssued: number; requestsBlocked: number;
  testsExecuted: number; testsSkipped: number;
  startedAt: string; findings: Finding[]; gate: Gate;
  errorMessage?: string | null;
  /** One line per check and address the scan could not decide, with the reason. */
  untestedAreas?: string[] | null; checksExecuted?: string[] | null; checksConfigured?: string[] | null;
  /** Why the scope refused requests and what to change, or null when it refused none. */
  refusalExplanation?: string | null;
  durationMs?: number; completedAt?: string | null; applicationId?: string;
}

export interface TrendPoint {
  scanId: string; reference: string; at: string; profile: string;
  critical: number; high: number; medium: number; low: number; informational: number;
  newFindings: number; regressions: number;
  checksConfigured: number; checksExecuted: number;
  requestsIssued: number; requestsBlocked: number;
  comparableToPrevious: boolean; notComparableBecause?: string | null;
}

export interface Trend {
  applicationId: string; points: TrendPoint[];
  openNow: number; openCritical: number; openHigh: number;
  medianDaysToResolution?: number | null; resolvedCount: number;
  summary: string;
}

export interface AppSummary { id: string; name: string; baseUrl?: string }

export interface SurfaceItem {
  kind: string; id: string; identifier: string; httpMethod?: string | null;
  requiresAuthentication: boolean; changesState: boolean; acceptsInput: boolean;
  acceptsFileUpload: boolean; carriesObjectIdentifier: boolean; carriesUrlParameter: boolean;
  parameters: string[]; relevantChecks: string[]; why: string;
}

export interface Surface {
  applicationId: string; items: SurfaceItem[];
  pagesInGraph: number; endpointsInGraph: number; graphLastSeenAt?: string | null;
  caveats: string[]; checksImplied: string[]; summary: string;
}

export interface StartedScan {
  securityScanId: string; reference: string; queue: string; jobId: string;
  targets: number; checksToRun: number; checksConfigured: number; summary: string;
}


/** The addresses a check found answering a request that carried no sign-in, once each. */
export function answeredWithoutCredentials(untested: string[]): string[] {
  const places = untested.filter(line => line.includes('Answered without credentials:')).map(line => {
    const head = line.slice(0, line.indexOf(': '));
    const on = head.indexOf(' on ');
    return on < 0 ? head : head.slice(on + 4);
  });
  return [...new Set(places)];
}

/** The gate's outcome as a person would say it. */
export function gateLabel(outcome: string | undefined): string {
  switch ((outcome ?? '').toLowerCase()) {
    case 'pass': return 'Passed';
    case 'review': return 'Needs review';
    case 'fail': return 'Failed';
    default: return outcome ? humanize(outcome) : '—';
  }
}

/** Open findings counted by severity, highest first, with low and informational together. */
export function severityCounts(findings: Finding[]) {
  const open = findings.filter(isOpen);
  const count = (tile: SeverityTile) => open.filter(f => underTile(f, tile, new Set())).length;
  return { open: open.length, critical: count('critical'), high: count('high'), medium: count('medium'), low: count('low') };
}

/** Every column a developer needs to act on a finding, in a file Excel opens. */
export function downloadFindingsCsv(rows: Finding[], applicationName: string, label: string) {
  const csv = toCsv(
    ['Reference', 'Finding', 'Severity', 'Why this severity', 'Confidence', 'Status', 'Category', 'Weakness (CWE)',
      'OWASP', 'Method', 'Address', 'Field', 'Signed in as', 'What was found', 'Why it matters', 'How to fix it',
      'How to see it again', 'Check', 'First seen', 'Last seen', 'Triage note'],
    rows.map(f => [f.reference, findingName(f), humanize(f.severity), f.severityExplanation ?? '', humanize(f.confidence),
      humanize(f.status), humanize(f.category), f.cwe ?? '', [f.owaspWebCategory, f.owaspApiCategory].filter(Boolean).join(' / '),
      f.httpMethod ?? '', f.endpoint ?? '', f.parameter ?? '', f.observedAsRole ?? '', f.description ?? '', f.impact ?? '',
      f.remediation ?? '', f.reproductionSteps ?? '', f.testId ?? '', f.firstSeenAt, f.lastSeenAt, f.dispositionNote ?? '']));
  const safe = applicationName.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'application';
  downloadCsv(`${safe}-security-findings-${label}.csv`, csv);
}

/**
 * Everything known about one finding, in the order somebody acting on it needs it: what was
 * seen, why it matters, how to fix it, then how to see it again. A finding that showed only a
 * title and an address left the reader to open the bug report to learn what was wrong.
 */
export function FindingDetails({ finding }: { finding: Finding }) {
  const section = (title: string, body: string | null | undefined) => body ? (
    <div>
      <dt className="text-xs font-medium text-ink-subtle">{title}</dt>
      <dd className="mt-0.5 text-sm text-ink whitespace-pre-line">{body}</dd>
    </div>
  ) : null;
  const classification = [
    finding.cwe, finding.owaspWebCategory && `OWASP ${finding.owaspWebCategory}`,
    finding.owaspApiCategory && `OWASP API ${finding.owaspApiCategory}`
  ].filter(Boolean).join(' · ');
  const fixSteps = finding.fixSteps?.length ? finding.fixSteps : finding.remediation ? [finding.remediation] : [];
  const nothing = !finding.description && !finding.impact && !finding.remediation && !finding.reproductionSteps;
  return (
    <dl className="grid gap-4 py-2 md:grid-cols-2" data-testid="security-finding-details">
      {finding.testingType && (
        <div className="md:col-span-2">
          <dt className="text-xs font-medium text-ink-subtle">Type of testing</dt>
          <dd className="mt-0.5"><TestingTypeTag type={finding.testingType} /></dd>
        </div>
      )}
      {section('In plain words', finding.plainExplanation)}
      {fixSteps.length > 0 && (
        <div>
          <dt className="text-xs font-medium text-ink-subtle">How to fix it</dt>
          <dd className="mt-0.5 text-sm text-ink">
            <ol className="list-decimal pl-5 space-y-0.5">{fixSteps.map(step => <li key={step}>{step}</li>)}</ol>
            {finding.remediation && !fixSteps.includes(finding.remediation) && (
              <p className="mt-1"><span className="font-medium">For this finding:</span> {finding.remediation}</p>
            )}
          </dd>
        </div>
      )}
      {section('What was found', finding.description)}
      {finding.impact !== finding.plainExplanation && section('Why it matters', finding.impact)}
      {findingName(finding) !== finding.title && section('Technical name', finding.title)}
      {section('Why this severity', finding.severityExplanation)}
      {finding.reproductionSteps && (
        <div className="md:col-span-2">
          <dt className="text-xs font-medium text-ink-subtle">How to see it again</dt>
          <dd className="mt-0.5">
            <pre className="whitespace-pre-wrap break-all font-mono text-xs text-ink bg-surface border border-line rounded-md p-3">{finding.reproductionSteps}</pre>
          </dd>
        </div>
      )}
      {nothing && (
        <p className="text-sm text-ink-muted md:col-span-2">
          This finding was recorded without a description. Its check and address are below; the bug report carries the rest.
        </p>
      )}
      <div className="md:col-span-2 text-xs text-ink-muted">
        {classification && <>{classification} · </>}
        {finding.testId && <>check <code className="font-mono">{finding.testId}</code> · </>}
        first seen {formatRelative(finding.firstSeenAt)}, last seen {formatRelative(finding.lastSeenAt)}
      </div>
    </dl>
  );
}

/**
 * Setting a finding aside.
 *
 * The justification is required in the form as well as by the API, and the button stays
 * disabled until it says something. An operator should find out that a suppression needs a
 * reason while they are writing it, not from a rejected request — and the sentence under the
 * field explains why rather than just demanding it.
 */
export function TriageDialog({ finding, pending, error, onCancel, onSubmit }: {
  finding: Finding;
  pending: boolean;
  error: unknown;
  onCancel: () => void;
  onSubmit: (status: string, justification: string) => void;
}) {
  const [status, setStatus] = useState('falsePositive');
  const [justification, setJustification] = useState('');

  const needsAReason = ['falsePositive', 'accepted', 'resolved'].includes(status);
  const ready = !needsAReason || justification.trim().length >= 20;

  return (
    <Card title={`Triage ${finding.reference}`} description={findingName(finding)}>
      <form
        onSubmit={event => { event.preventDefault(); onSubmit(status, justification); }}
        data-testid="security-triage"
        className="space-y-3"
      >
        <label className="label" htmlFor="triage-status">Status</label>
        <select
          id="triage-status"
          className="input w-auto"
          value={status}
          onChange={e => setStatus(e.target.value)}
        >
          <option value="confirmed">Confirmed</option>
          <option value="needsReview">Needs review</option>
          <option value="falsePositive">False positive</option>
          <option value="accepted">Accepted risk</option>
          <option value="resolved">Resolved</option>
        </select>

        <label className="label" htmlFor="triage-reason">Justification</label>
        <textarea
          id="triage-reason"
          className="input"
          value={justification}
          onChange={e => setJustification(e.target.value)}
          rows={4}
          placeholder="What did you check, and what did it show?"
        />
        {needsAReason && (
          <p className="text-xs text-ink-muted">
            Required. A suppression with no stated reason is indistinguishable from turning the
            check off, and the security gate counts it as open either way. Your name is recorded
            against this decision.
          </p>
        )}

        {error ? <ErrorNotice error={error} /> : null}

        <div className="flex gap-2">
          <button type="submit" className="btn btn-primary" disabled={!ready || pending}>
            {pending ? 'Saving…' : 'Save'}
          </button>
          <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>
        </div>
      </form>
    </Card>
  );
}

/**
 * The host of an application's base URL, for the scope's starting allowlist.
 *
 * Returns an empty string rather than guessing when the URL will not parse: an allowlist
 * that silently contains something wrong is worse than one the user has to fill in, because
 * the guard would refuse every request and the reason would look like a product fault.
 */
export function hostOf(baseUrl: string | undefined): string {
  if (!baseUrl) return '';
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return '';
  }
}
