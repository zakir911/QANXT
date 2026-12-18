import { Fragment, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiRequest } from '../api/client';
import { Permissions, useAuth } from '../lib/auth';
import { useProject } from '../lib/project';
import { Card, EmptyState, ErrorNotice, FilterNote, Metric, PageHeader, Pagination, Spinner, StatusBadge, TableSearch, useMetricFilter, useTableView } from '../components/ui';
import { formatRelative, humanize, plural } from '../lib/format';
import { Icon } from '../components/Icon';
import { downloadCsv, toCsv } from '../lib/csv';
import SecurityScopeEditor, { type SecurityScopeRecord } from './SecurityScopeEditor';
import { gateSummaryWithoutUntested, groupUntested, securityVerdict, type SecurityVerdict } from '../lib/untested';

const VERDICT_TONE: Record<SecurityVerdict['tone'], string> = {
  bad: 'text-bad', warn: 'text-warn', good: 'text-good', neutral: 'text-ink'
};


// The editor round-trips the whole record, so the full shape lives with it rather than
// being partially restated here. This used to list only the six fields the read-only view
// displayed, which is why nothing could edit it.
type SecurityScope = SecurityScopeRecord;

interface Finding {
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
}

/** A finding nobody has set aside: what the tiles count and the table shows by default. */
const SET_ASIDE = new Set(['falsePositive', 'accepted', 'resolved']);
const isOpen = (finding: Finding) => !SET_ASIDE.has(finding.status);

type SeverityTile = 'critical' | 'high' | 'medium' | 'low' | 'new';
const TILE_LABEL: Record<SeverityTile, string> = {
  critical: 'Critical severity', high: 'High severity', medium: 'Medium severity',
  low: 'Low or informational severity', new: 'New in the latest scan'
};

/** Whether a finding belongs under a tile, so the tiles, the table and the download agree. */
function underTile(finding: Finding, tile: SeverityTile | null, newInLatest: Set<string>): boolean {
  if (tile === null) return true;
  if (tile === 'new') return newInLatest.has(finding.id);
  const severity = finding.severity.toLowerCase();
  return tile === 'low' ? severity === 'low' || severity === 'informational' : severity === tile;
}

interface GateRule { name: string; passed: boolean; measured: boolean; explanation: string }
interface Gate { outcome: string; summary: string; blocked: boolean; rules: GateRule[]; reasons: string[] }

interface Scan {
  id: string; reference: string; profile: string; status: string;
  requestsIssued: number; requestsBlocked: number;
  testsExecuted: number; testsSkipped: number;
  startedAt: string; findings: Finding[]; gate: Gate;
  errorMessage?: string | null;
  /** One line per check and address the scan could not decide, with the reason. */
  untestedAreas?: string[] | null; checksExecuted?: string[] | null; checksConfigured?: string[] | null;
  /** Why the scope refused requests and what to change, or null when it refused none. */
  refusalExplanation?: string | null;
}

interface TrendPoint {
  scanId: string; reference: string; at: string; profile: string;
  critical: number; high: number; medium: number; low: number; informational: number;
  newFindings: number; regressions: number;
  checksConfigured: number; checksExecuted: number;
  requestsIssued: number; requestsBlocked: number;
  comparableToPrevious: boolean; notComparableBecause?: string | null;
}

interface Trend {
  applicationId: string; points: TrendPoint[];
  openNow: number; openCritical: number; openHigh: number;
  medianDaysToResolution?: number | null; resolvedCount: number;
  summary: string;
}

interface AppSummary { id: string; name: string; baseUrl?: string }

interface SurfaceItem {
  kind: string; id: string; identifier: string; httpMethod?: string | null;
  requiresAuthentication: boolean; changesState: boolean; acceptsInput: boolean;
  acceptsFileUpload: boolean; carriesObjectIdentifier: boolean; carriesUrlParameter: boolean;
  parameters: string[]; relevantChecks: string[]; why: string;
}

interface Surface {
  applicationId: string; items: SurfaceItem[];
  pagesInGraph: number; endpointsInGraph: number; graphLastSeenAt?: string | null;
  caveats: string[]; checksImplied: string[]; summary: string;
}

interface StartedScan {
  securityScanId: string; reference: string; queue: string; jobId: string;
  targets: number; checksToRun: number; checksConfigured: number; summary: string;
}

/**
 * Security findings, and the coverage that decides what they mean.
 *
 * Two decisions shape this page, and both are about what it refuses to show.
 *
 * It never renders an empty findings list as a clean result. An application nobody has
 * scanned and an application scanned thoroughly with nothing found produce the same empty
 * table, and a screen that draws them the same way is the single most misleading thing a
 * security tool can put in front of somebody. The empty state says which of the two it is.
 *
 * The trend breaks its line where the scans are not comparable, rather than sloping down.
 * Narrowing a scope makes findings fall, and a chart that rewards that is worse than no
 * chart. Each point carries the coverage it was measured at, and the ones the API flagged as
 * incomparable are drawn hollow with the reason beside them.
 */
export default function SecurityPage() {
  const severity = useMetricFilter<SeverityTile>();
  const { can } = useAuth();
  const { projectId } = useProject();
  const queryClient = useQueryClient();
  const [applicationId, setApplicationId] = useState('');
  // Open findings by default: the ones a person has set aside are a decision already taken,
  // and are one choice away rather than mixed into the list somebody is working through.
  const [statusFilter, setStatusFilter] = useState('open');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [triaging, setTriaging] = useState<Finding | null>(null);

  const [started, setStarted] = useState<StartedScan | null>(null);
  const [editingScope, setEditingScope] = useState(false);

  const mayRead = can(Permissions.securityRead);
  const mayTriage = can(Permissions.securityTriage);
  const mayScan = can(Permissions.securityScan);
  const mayAuthorize = can(Permissions.securityAuthorize);

  const { data: applications = [] } = useQuery({
    queryKey: ['applications', projectId],
    queryFn: () => apiRequest<AppSummary[]>(
      `/api/v1/applications?projectId=${projectId}`),
    enabled: mayRead && Boolean(projectId)
  });

  const selected = applicationId || applications[0]?.id || '';

  const scopeQuery = useQuery({
    queryKey: ['security-scope', selected],
    queryFn: () => apiRequest<SecurityScope>(`/api/v1/security/applications/${selected}/scope`),
    enabled: mayRead && Boolean(selected),
    retry: false
  });

  const trendQuery = useQuery({
    queryKey: ['security-trend', selected],
    queryFn: () => apiRequest<Trend>(`/api/v1/security/applications/${selected}/trend`),
    enabled: mayRead && Boolean(selected)
  });

  const surfaceQuery = useQuery({
    queryKey: ['security-surface', selected],
    queryFn: () => apiRequest<Surface>(`/api/v1/security/applications/${selected}/surface`),
    enabled: mayRead && Boolean(selected)
  });

  const scansQuery = useQuery({
    queryKey: ['security-scans', selected],
    queryFn: () => apiRequest<Scan[]>(`/api/v1/security/scans?applicationId=${selected}&take=10`),
    enabled: mayRead && Boolean(selected)
  });

  // Every finding, filtered here rather than by the API, so the tiles count the same list the
  // table shows: a tile reading "High 3" above a table filtered to resolved findings showing
  // none was two numbers about one thing that disagreed.
  const findingsQuery = useQuery({
    queryKey: ['security-findings', selected],
    queryFn: () => apiRequest<Finding[]>(
      `/api/v1/security/findings?${new URLSearchParams({ applicationId: selected })}`),
    enabled: mayRead && Boolean(selected)
  });
  const allFindings = findingsQuery.data ?? [];
  const openFindings = allFindings.filter(isOpen);

  const latestScanFindings = scansQuery.data?.find(scan => scan.status === 'completed')?.findings ?? [];
  const newInLatest = useMemo(
    () => new Set(latestScanFindings.filter(f => f.isNew).map(f => f.id)), [latestScanFindings]);

  const byStatus = (finding: Finding) =>
    statusFilter === '' ? true : statusFilter === 'open' ? isOpen(finding) : finding.status === statusFilter;
  // 249 findings rendered at once on a real scan. The tiles narrow it; a search over title
  // and address is what finds the one somebody is asking about.
  const matchingFindings = allFindings.filter(
    finding => byStatus(finding) && underTile(finding, severity.filter, newInLatest));
  const findingView = useTableView(
    matchingFindings, f => [f.reference, f.title, f.endpoint, f.category, f.severity, f.cwe], 50);
  useEffect(() => { findingView.resetPage(); }, [severity.filter, statusFilter, selected]);

  const toggleDetails = (id: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  // The attack surface is the other long table here: 249 rows of every address a check could
  // be pointed at, which is the list a reader scans to ask "did it look at this screen?".
  // Searchable by address for exactly that question.
  const surfaceView = useTableView(
    surfaceQuery.data?.items ?? [], i => [i.identifier, i.why, i.kind], 50);

  /**
   * Asking QA NXT to scan this application.
   *
   * The refusals are the useful part of this control, so they are shown as the API worded them
   * rather than as "something went wrong": "nobody has authorized this", "discovery has not
   * walked it" and "you do not hold security:scan:destructive" each tell somebody what to do
   * next, and a generic failure tells them to ask an engineer.
   */
  const startScan = useMutation({
    mutationFn: () => apiRequest<StartedScan>('/api/v1/security/scans/start', {
      method: 'POST', body: { applicationId: selected }
    }),
    onSuccess: scan => {
      setStarted(scan);
      queryClient.invalidateQueries({ queryKey: ['security-scans'] });
    }
  });

  // The queued scan, watched until a worker reports it. Polling stops the moment it is no
  // longer queued, and the interval is generous: a security scan is not a progress bar.
  const queuedScan = useQuery({
    queryKey: ['security-scan', started?.securityScanId],
    queryFn: () => apiRequest<Scan>(`/api/v1/security/scans/${started!.securityScanId}`),
    enabled: Boolean(started?.securityScanId),
    refetchInterval: query =>
      (query.state.data as Scan | undefined)?.status === 'queued' ? 4000 : false
  });

  const queuedStatus = queuedScan.data?.status;

  useEffect(() => {
    if (!queuedStatus || queuedStatus === 'queued') return;
    // It has reported. Everything on this page is now out of date.
    queryClient.invalidateQueries({ queryKey: ['security-scans'] });
    queryClient.invalidateQueries({ queryKey: ['security-findings'] });
    queryClient.invalidateQueries({ queryKey: ['security-trend'] });
  }, [queuedStatus, queryClient]);

  // Selecting a different application drops the watch: the scan belongs to the old one, and
  // leaving its banner up would attach a result to an application it says nothing about.
  useEffect(() => {
    setStarted(null);
    startScan.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  const triage = useMutation({
    mutationFn: ({ id, status, justification }: { id: string; status: string; justification: string }) =>
      apiRequest<Finding>(`/api/v1/security/findings/${id}/triage`, {
        method: 'POST', body: { status, justification }
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['security-findings'] });
      queryClient.invalidateQueries({ queryKey: ['security-trend'] });
      setTriaging(null);
    }
  });

  const latestScan = scansQuery.data?.[0];
  const trend = trendQuery.data;

  const maxSeverityTotal = useMemo(() => Math.max(
    1, ...(trend?.points ?? []).map(p => p.critical + p.high + p.medium + p.low)), [trend]);

  const authorizationPanel = (
    <>
          {/* ---- Authorization, first, because nothing else matters without it ---- */}
          <Card
            title="Authorization"
            description="What a named person has allowed QA NXT to test here"
            actions={mayAuthorize ? (
              <button
                type="button"
                className={scopeQuery.data ? 'btn-secondary btn-sm' : 'btn-primary btn-sm'}
                onClick={() => setEditingScope(open => !open)}
                data-testid="scope-edit"
              >
                {editingScope
                  ? 'Close'
                  : scopeQuery.data ? 'Edit authorization' : 'Authorize this application'}
              </button>
            ) : undefined}
          >
            {scopeQuery.isLoading && <Spinner label="Loading the scope" />}
            {scopeQuery.isError && (
              <EmptyState
                title="This application has not been authorized for security testing"
                description={
                  'There is no security scope. That is not a configuration gap to fill in casually: '
                  + 'a scope records that a named person authorized testing of this application, and '
                  + 'until somebody writes one, nothing here can be scanned.'
                  + (mayAuthorize
                    ? ' Use "Authorize this application" to write one.'
                    : ' Writing one needs the security:authorize permission, which this account'
                      + ' does not have. A project administrator can do it.')
                }
              />
            )}
            {scopeQuery.data && (
              <p className="text-sm text-ink" data-testid="security-scope-line">
                {scopeQuery.data.enabled ? 'Authorized' : 'Authorization disabled'}
                {scopeQuery.data.authorizedAt ? ` ${formatRelative(scopeQuery.data.authorizedAt)}` : ''}
                {' · '}{scopeQuery.data.allowedDomains || 'no hosts allowed'}
                {' · '}active testing {scopeQuery.data.allowActiveTesting ? 'permitted' : 'not permitted'}
                {' · '}destructive {scopeQuery.data.allowDestructiveTesting ? 'permitted' : 'not permitted'}
                {' · '}production {scopeQuery.data.allowProduction ? 'permitted' : 'not permitted'}
              </p>
            )}
            {scopeQuery.data && (
              <details className="mt-2 text-sm">
              <summary className="cursor-pointer text-ink-muted">Show the full authorization</summary>
              <dl className="grid gap-3 sm:grid-cols-2 [&_dt]:text-xs [&_dt]:font-medium [&_dt]:text-ink-subtle [&_dd]:text-sm [&_dd]:text-ink [&_dd]:mb-2" data-testid="security-scope">
                <dt>Status</dt>
                <dd><StatusBadge status={scopeQuery.data.enabled ? 'enabled' : 'disabled'} /></dd>
                <dt>Authorization</dt>
                <dd>{scopeQuery.data.authorizationNote ?? <span className="text-ink-muted">none</span>}</dd>
                <dt>Authorized</dt>
                <dd>
                  {scopeQuery.data.authorizedAt
                    ? formatRelative(scopeQuery.data.authorizedAt)
                    : <span className="text-ink-muted">never</span>}
                </dd>
                <dt>Hosts</dt>
                <dd>{scopeQuery.data.allowedDomains
                  || <span className="text-ink-muted">none — an empty allowlist permits nothing</span>}</dd>
                <dt>Active testing</dt>
                <dd>{scopeQuery.data.allowActiveTesting ? 'permitted' : 'not permitted'}</dd>
                <dt>Destructive</dt>
                <dd>{scopeQuery.data.allowDestructiveTesting
                  ? <StatusBadge status="permitted" /> : 'not permitted'}</dd>
                <dt>Production</dt>
                <dd>{scopeQuery.data.allowProduction
                  ? <StatusBadge status="permitted" /> : 'not permitted'}</dd>
              </dl>
              </details>
            )}
          </Card>

          {mayAuthorize && (
            <SecurityScopeEditor
              applicationId={selected}
              applicationName={applications.find(a => a.id === selected)?.name ?? 'this application'}
              // Offered as a starting point, not applied silently: the host the application
              // already points at is almost always the one being authorized, and making the
              // user retype it invites a typo that would quietly permit nothing.
              suggestedHost={hostOf(applications.find(a => a.id === selected)?.baseUrl)}
              existing={scopeQuery.data ?? null}
              open={editingScope}
              onClose={() => setEditingScope(false)}
            />
          )}

    </>
  );

  // What the latest scan that reported actually ran, and the verdict that follows from it. A
  // queued or abandoned scan has no result, so it neither replaces the last one nor reads as one.
  const reported = scansQuery.data?.find(scan => scan.status === 'completed');
  const latestPoint = trend?.points.find(p => p.scanId === reported?.id);
  const checksConfigured = reported?.checksConfigured?.length ?? latestPoint?.checksConfigured ?? 0;
  const checksRun = reported?.checksExecuted?.length ?? latestPoint?.checksExecuted ?? 0;
  const coverageEnough = reported?.gate.rules.find(r => r.name === 'Enough of the configured checks executed')?.passed ?? false;
  const scanned = Boolean(reported);
  const verdict = securityVerdict({
    scanned, checksRun, checksConfigured, coverageEnough,
    open: trend?.openNow ?? 0, critical: trend?.openCritical ?? 0, high: trend?.openHigh ?? 0
  });
  const untestedGroups = groupUntested(reported?.untestedAreas ?? []);
  // A zero from a partial scan is a zero from the part that ran. Said beside the zero, because
  // "Critical 0" on its own was read as "no critical problems".
  const zeroHint = (value: number | undefined) =>
    scanned && value === 0 && !coverageEnough ? `of the ${checksRun} checks that ran` : undefined;

  const exportFindings = (rows: Finding[], label: string) => {
    const csv = toCsv(
      ['Reference', 'Finding', 'Severity', 'Why this severity', 'Confidence', 'Status', 'Category', 'Weakness (CWE)',
        'OWASP', 'Method', 'Address', 'Field', 'Signed in as', 'What was found', 'Why it matters', 'How to fix it',
        'How to see it again', 'Check', 'First seen', 'Last seen', 'Triage note'],
      rows.map(f => [f.reference, f.title, humanize(f.severity), f.severityExplanation ?? '', humanize(f.confidence),
        humanize(f.status), humanize(f.category), f.cwe ?? '', [f.owaspWebCategory, f.owaspApiCategory].filter(Boolean).join(' / '),
        f.httpMethod ?? '', f.endpoint ?? '', f.parameter ?? '', f.observedAsRole ?? '', f.description ?? '', f.impact ?? '',
        f.remediation ?? '', f.reproductionSteps ?? '', f.testId ?? '', f.firstSeenAt, f.lastSeenAt, f.dispositionNote ?? '']));
    const name = applications.find(app => app.id === selected)?.name ?? 'application';
    const safe = name.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'application';
    downloadCsv(`${safe}-security-findings-${label}.csv`, csv);
  };

  if (!mayRead) {
    return (
      <>
        <PageHeader title="Security" />
        <EmptyState
          title="You do not have access to security findings"
          description={
            'A security finding is a working description of how to break the application, so it '
            + 'needs the security:read permission rather than the read access that covers test '
            + 'results. A QA lead or an administrator can grant it.'
          }
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Security"
        description="Findings, the coverage behind them, and what has not been tested"
        actions={
          <select
            className="input w-auto"
            value={selected}
            onChange={event => setApplicationId(event.target.value)}
            aria-label="Application"
            data-testid="security-application"
          >
            {applications.map(app => <option key={app.id} value={app.id}>{app.name}</option>)}
          </select>
        }
      />

      {!selected && (
        <EmptyState
          title="No applications"
          description="Register an application before it can be security tested"
        />
      )}

      {selected && (
        <>
          {/* The authorization comes first only when it is what stops everything. */}
          {(scopeQuery.isError || scopeQuery.isLoading || editingScope) && authorizationPanel}

          {/* ---- The verdict, first: one sentence, then the tiles it rests on ----- */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className={`text-base font-medium ${VERDICT_TONE[verdict.tone]}`} data-testid="security-verdict">{verdict.headline}</p>
              <p className="text-sm text-ink-muted">
                {reported
                  ? `From ${reported.reference}, ${reported.profile} profile, ${formatRelative(reported.startedAt)}`
                  : 'No scan of this application has reported yet.'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {reported && <StatusBadge status={reported.gate.outcome} title="What the security gate decided" />}
              {mayScan && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => startScan.mutate()}
                  disabled={startScan.isPending || queuedStatus === 'queued'}
                  data-testid="security-start-scan"
                >
                  {startScan.isPending ? 'Queueing…' : 'Scan this application'}
                </button>
              )}
            </div>
          </div>

          {/* The same shape as a test run: every tile is a count you can press to see the
              findings behind it, and the coverage sits beside the findings because a zero
              from five checks out of thirty-two is not the zero it looks like. */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-2" data-testid="security-tiles">
            <Metric label="Open findings" value={findingsQuery.data ? openFindings.length : '—'}
                    tone={openFindings.length > 0 ? 'bad' : 'neutral'}
                    hint={zeroHint(findingsQuery.data ? openFindings.length : undefined)}
                    onClick={() => severity.set(null)} active={severity.filter === null} />
            <Metric label="Critical" value={findingsQuery.data ? openFindings.filter(f => underTile(f, 'critical', newInLatest)).length : '—'}
                    tone="bad" hint={zeroHint(findingsQuery.data ? openFindings.filter(f => underTile(f, 'critical', newInLatest)).length : undefined)}
                    onClick={() => severity.toggle('critical')} active={severity.is('critical')} />
            <Metric label="High" value={findingsQuery.data ? openFindings.filter(f => underTile(f, 'high', newInLatest)).length : '—'}
                    tone="bad" hint={zeroHint(findingsQuery.data ? openFindings.filter(f => underTile(f, 'high', newInLatest)).length : undefined)}
                    onClick={() => severity.toggle('high')} active={severity.is('high')} />
            <Metric label="Medium" value={findingsQuery.data ? openFindings.filter(f => underTile(f, 'medium', newInLatest)).length : '—'}
                    onClick={() => severity.toggle('medium')} active={severity.is('medium')} />
            <Metric label="Low or informational" value={findingsQuery.data ? openFindings.filter(f => underTile(f, 'low', newInLatest)).length : '—'}
                    onClick={() => severity.toggle('low')} active={severity.is('low')} />
            <Metric label="New in the latest scan" value={reported ? newInLatest.size : '—'}
                    hint={reported && latestScanFindings.some(f => f.isRegression)
                      ? `${latestScanFindings.filter(f => f.isRegression).length} came back after being fixed` : undefined}
                    onClick={() => severity.toggle('new')} active={severity.is('new')} />
            <Metric label="Checks that ran" value={reported ? `${checksRun} of ${checksConfigured}` : '—'}
                    tone={reported && !coverageEnough ? 'warn' : 'neutral'}
                    hint={reported && checksConfigured > checksRun ? `${checksConfigured - checksRun} did not run — reasons below` : undefined} />
            <Metric label="Requests the authorization refused" value={reported ? reported.requestsBlocked : '—'}
                    tone={(reported?.requestsBlocked ?? 0) > 0 ? 'warn' : 'neutral'}
                    hint={reported ? `${reported.requestsIssued.toLocaleString()} sent` : undefined} />
          </div>
          {reported?.refusalExplanation && (
            <p className="mb-4 text-sm text-warn" data-testid="security-refusals">{reported.refusalExplanation}</p>
          )}
          {reported && !coverageEnough && (
            <p className="mb-4 text-sm text-ink-muted">
              Only {checksRun} of the {checksConfigured} checks this scan was configured with ran, so the counts above are
              from that part. The rest are listed below by what stopped them, with what would fix it.
            </p>
          )}

          {mayScan && (startScan.isError || started) && (
            <div className="mb-4">
              {startScan.isError && (
                <p className="text-sm text-bad" data-testid="security-start-refused">
                  {startScan.error instanceof ApiError
                    ? startScan.error.displayMessage
                    : 'The scan could not be started.'}
                </p>
              )}

              {started && !startScan.isError && (
                <div data-testid="security-started">
                  <p className="text-sm text-ink">{started.summary}</p>

                  {queuedStatus === 'abandoned' ? (
                    // The platform gave up on it. Not a result either, and the reason belongs on
                    // the screen rather than only in a log somebody would have to go and find.
                    <p className="mt-2 text-sm text-bad" data-testid="security-abandoned">
                      <StatusBadge status="abandoned" />{' '}
                      {queuedScan.data?.errorMessage
                        ?? 'No worker reported this scan, so the platform stopped waiting for it.'}
                    </p>
                  ) : queuedStatus === 'queued' || !queuedStatus ? (
                    // A queued scan has issued no requests, and a screen that showed it beside a
                    // green tick would be reporting a build as tested when nothing had been.
                    <p className="mt-2 text-sm text-ink-muted" data-testid="security-queued-note">
                      <StatusBadge status="queued" />{' '}
                      {started.reference} has not run yet. Nothing about this application&rsquo;s
                      security has been established by queueing it, and nothing here should be read
                      as a result until a worker reports.
                    </p>
                  ) : (
                    <p className="mt-2 text-sm text-ink" data-testid="security-reported">
                      <StatusBadge status={queuedScan.data?.gate.outcome ?? queuedStatus} />{' '}
                      {queuedScan.data?.gate.summary}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {allFindings.length > 0 && (
            <div className="mb-4 flex flex-wrap items-center gap-2 text-sm" role="group" aria-label="Download findings">
              <span className="text-ink-muted">Download (CSV, opens in Excel):</span>
              <button type="button" className="btn-secondary btn-sm"
                      onClick={() => exportFindings(allFindings, 'all')}>Every finding ({allFindings.length})</button>
              <button type="button" className="btn-secondary btn-sm" disabled={openFindings.length === 0}
                      onClick={() => exportFindings(openFindings, 'open')}>Open ({openFindings.length})</button>
              {matchingFindings.length !== allFindings.length && matchingFindings.length !== openFindings.length && (
                <button type="button" className="btn-secondary btn-sm"
                        onClick={() => exportFindings(matchingFindings, 'shown')}>As shown ({matchingFindings.length})</button>
              )}
            </div>
          )}

          {/* ---- Findings ---------------------------------------------------- */}
          <Card
            title="Findings"
            description="Open a finding to see what was found, why it matters, how to see it again and how to fix it"
            actions={
              <select
                className="input w-auto"
                value={statusFilter}
                onChange={event => setStatusFilter(event.target.value)}
                aria-label="Status"
              >
                <option value="open">Open (not set aside)</option>
                <option value="">Every status</option>
                <option value="potential">Potential</option>
                <option value="confirmed">Confirmed</option>
                <option value="needsReview">Needs review</option>
                <option value="regressed">Regressed</option>
                <option value="falsePositive">False positive</option>
                <option value="accepted">Accepted</option>
                <option value="resolved">Resolved</option>
              </select>
            }
          >
            {findingsQuery.isLoading && <Spinner label="Loading findings" />}
            {findingsQuery.isError && <ErrorNotice error={findingsQuery.error} />}
            {findingsQuery.data && matchingFindings.length === 0 && (
              <EmptyState
                title={allFindings.length > 0 ? 'No findings match these filters' : 'No stored findings'}
                description={
                  allFindings.length > 0
                    ? `${plural(allFindings.length, 'finding')} are stored for this application; clear the tile or change the status to see them.`
                    : (trend?.points.length ?? 0) === 0
                      ? 'Nothing has been scanned, so this says nothing about the application.'
                      : 'Within the scope and coverage of the scans recorded here, no findings are '
                        + 'stored. This is not a statement that the application is secure, and areas '
                        + 'those scans did not reach are untested rather than clean.'
                }
              />
            )}
            <FilterNote label={severity.filter === null ? null : TILE_LABEL[severity.filter]} onClear={() => severity.set(null)} />
            {matchingFindings.length > 0 && (
              <>
              <div className="mt-3">
                <TableSearch
                  id="security-finding-search"
                  value={findingView.query}
                  onChange={findingView.setQuery}
                  placeholder="Search findings by title, address or weakness"
                  resultLabel={findingView.query ? `${findingView.matchCount.toLocaleString()} of ${matchingFindings.length.toLocaleString()} match` : undefined}
                />
              </div>
              <div className="table-wrap mt-3">
              <table className="table" data-testid="security-findings">
                <thead>
                  <tr>
                    <th>Finding</th><th>Severity</th><th>Where</th>
                    <th>Status</th><th>Last seen</th><th />
                  </tr>
                </thead>
                <tbody>
                  {findingView.visible.map(finding => {
                    const open = expanded.has(finding.id);
                    return (
                    <Fragment key={finding.id}>
                    <tr>
                      <td>
                        <button
                          type="button"
                          className="text-left font-medium text-brand hover:underline"
                          onClick={() => toggleDetails(finding.id)}
                          aria-expanded={open}
                          aria-controls={`finding-${finding.id}`}
                        >
                          {finding.title}
                        </button>
                        <div className="text-xs text-ink-subtle mt-0.5">
                          <span className="font-mono">{finding.reference}</span>
                          {' · '}{humanize(finding.category)}
                          {finding.cwe && <> · <span className="font-mono">{finding.cwe}</span></>}
                          {newInLatest.has(finding.id) && <> · new</>}
                        </div>
                        {finding.isRegression && <div className="mt-1"><StatusBadge status="regression" /></div>}
                      </td>
                      <td>
                        <StatusBadge status={finding.severity} title={finding.severityExplanation ?? undefined} />
                        <div className="mt-1 text-xs text-ink-muted">{humanize(finding.confidence)} confidence</div>
                      </td>
                      <td className="text-xs text-ink-muted max-w-xs">
                        <code className="font-mono break-all">{finding.httpMethod ? `${finding.httpMethod} ` : ''}{finding.endpoint ?? '—'}</code>
                        {finding.parameter && <div>{/header/i.test(finding.category) ? 'header' : 'field'} <code className="font-mono">{finding.parameter}</code></div>}
                        {finding.observedAsRole && (
                          <div>{/^(unauthenticated|anonymous)$/i.test(finding.observedAsRole) ? 'not signed in' : `signed in as ${finding.observedAsRole}`}</div>
                        )}
                      </td>
                      <td>
                        <StatusBadge status={finding.status} />
                        {finding.dispositionNote && (
                          <div className="text-xs text-ink-muted line-clamp-2" title={finding.dispositionNote}>{finding.dispositionNote}</div>
                        )}
                      </td>
                      <td className="text-xs text-ink-muted whitespace-nowrap">{formatRelative(finding.lastSeenAt)}</td>
                      <td>
                        {mayTriage && (
                          <button
                            type="button"
                            className="btn btn-sm btn-secondary"
                            onClick={() => setTriaging(finding)}
                          >
                            Triage
                          </button>
                        )}
                      </td>
                    </tr>
                    {open && (
                      <tr id={`finding-${finding.id}`} className="bg-surface-sunken">
                        <td colSpan={6}>
                          <FindingDetails finding={finding} />
                        </td>
                      </tr>
                    )}
                    </Fragment>
                    );
                  })}
                </tbody>
              </table>
              </div>
              <Pagination
                page={findingView.page} pageCount={findingView.pageCount}
                from={findingView.from} to={findingView.to}
                matchCount={findingView.matchCount} total={matchingFindings.length}
                onPage={findingView.setPage} noun="findings"
              />
              </>
            )}
          </Card>

          {/* ---- Why the rest did not run, grouped by what fixes it ----------------- */}
          {untestedGroups.length > 0 && (
            <Card
              title={checksConfigured > checksRun
                ? `Why ${plural(checksConfigured - checksRun, 'check')} did not run`
                : 'What these checks could not decide'}
              description="Grouped by cause, with what would fix it. Open a row for every check and address."
            >
              <div className="table-wrap">
              <table className="table" data-testid="security-untested">
                <thead><tr><th>Why</th><th>Checks</th><th>How to fix it</th></tr></thead>
                <tbody>
                  {untestedGroups.map(group => (
                    <tr key={group.key}>
                      <td className="align-top">
                        <details>
                          <summary className="cursor-pointer font-medium text-ink">{group.title}</summary>
                          <ul className="mt-2 space-y-1 text-xs text-ink-muted">
                            {group.lines.map((line, i) => (
                              <li key={i}>
                                {line.check && <code className="font-mono">{line.check}</code>}
                                {line.target && <> on <code className="font-mono">{line.target}</code></>}
                                {line.check || line.target ? ': ' : ''}{line.note}
                              </li>
                            ))}
                          </ul>
                        </details>
                      </td>
                      <td className="align-top tabular-nums" title={group.checks.join(', ')}>
                        {group.checks.length}
                        {group.lines.length > group.checks.length && (
                          <span className="block text-xs text-ink-subtle">{plural(group.lines.length, 'place')}</span>
                        )}
                      </td>
                      <td className="align-top text-sm text-ink-muted">{group.fix}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </Card>
          )}

          {/* ---- The gate, drawn the way a test run draws its quality gate --------- */}
          {latestScan && (
            <Card
              title="Security gate"
              description={`How ${latestScan.reference} was judged: ${latestScan.gate.rules.filter(r => r.measured && r.passed).length} of ${latestScan.gate.rules.length} rules passed`}
              actions={<StatusBadge status={latestScan.gate.outcome} />}
            >
              <div data-testid="security-gate">
                <p className="text-sm text-ink" data-testid="security-gate-summary">{gateSummaryWithoutUntested(latestScan.gate.summary)}</p>
                <ul className="space-y-2 mt-3">
                  {latestScan.gate.rules.map(rule => (
                    <li key={rule.name} className="flex items-start gap-2.5">
                      <span className={`mt-0.5 ${!rule.measured ? 'text-warn' : rule.passed ? 'text-good' : 'text-bad'}`} aria-hidden="true">
                        <Icon name={!rule.measured ? 'warning' : rule.passed ? 'check' : 'cross'} />
                      </span>
                      <div>
                        <div className="text-sm font-medium text-ink">
                          {rule.name}
                          {!rule.measured && <span className="ml-1.5 badge bg-warn-light text-warn">not measured</span>}
                        </div>
                        <p className="text-xs text-ink-muted">{rule.explanation}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </Card>
          )}

          {scopeQuery.data && !scopeQuery.isError && !editingScope && authorizationPanel}

          {/* ---- The trend, with its line broken where it has to be ---------- */}
          <details className="card mb-4 px-5 py-3">
            <summary className="cursor-pointer text-sm font-medium text-ink">
              Trend across {plural(trend?.points.length ?? 0, 'scan')}
            </summary>
            {trend && (
              <p className="mt-3 text-sm text-ink-muted" data-testid="security-summary">{trend.summary}</p>
            )}
            <p className="mt-2 text-xs text-ink-subtle">A scan not comparable to the one before it (it ran fewer checks, or a narrower scope) is drawn hollow, because fewer findings from less testing is not progress.</p>
            {trendQuery.isLoading && <Spinner label="Loading the trend" />}
            {(trend?.points.length ?? 0) === 0 && !trendQuery.isLoading && (
              <EmptyState
                title="Nothing has been scanned"
                description="This is not a clean result. No security scan has been recorded for this application, so nothing is known about it from QA NXT."
              />
            )}
            {(trend?.points.length ?? 0) > 0 && (
              <ol
                className="flex items-end gap-3 overflow-x-auto h-48 pt-2"
                data-testid="security-trend"
              >
                {trend!.points.map(point => {
                  const total = point.critical + point.high + point.medium + point.low;
                  const height = Math.round((total / maxSeverityTotal) * 100);
                  return (
                    <li
                      key={point.scanId}
                      className="flex h-full min-w-[5.5rem] flex-col justify-end gap-1"
                      title={point.notComparableBecause ?? point.reference}
                    >
                      <div
                        // Hollow rather than filled where the scan is not comparable to the one
                        // before it. The eye reads a solid falling bar as progress, and this is
                        // exactly the case where it would not be.
                        className={
                          point.comparableToPrevious
                            ? 'w-full rounded-t bg-brand'
                            : 'w-full rounded-t border-2 border-dashed border-warn bg-transparent'
                        }
                        style={{ height: `${Math.max(height, 3)}%` }}
                        aria-hidden
                      />
                      <strong className="text-sm text-ink">{total}</strong>
                      <span className="text-xs text-ink-muted">
                        {point.checksExecuted}/{point.checksConfigured} checks
                      </span>
                      <span className="text-xs text-ink-subtle">{formatRelative(point.at)}</span>
                      {!point.comparableToPrevious && (
                        <span className="text-xs font-semibold text-warn">not comparable</span>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </details>

          {/* ---- What is being tested, and what is not ------------------------ */}
          <details className="card mb-4 px-5 py-3">
            <summary className="cursor-pointer text-sm font-medium text-ink">
              What was in scope to test: {plural(surfaceQuery.data?.items.length ?? 0, 'address', 'addresses')}
            </summary>
            <div className="mt-3" />
            {surfaceQuery.isLoading && <Spinner label="Loading the surface" />}
            {surfaceQuery.data && (
              <>
                <p className="text-sm text-ink" data-testid="security-surface-summary">
                  {surfaceQuery.data.summary}
                </p>

                {/* The caveats come before the list, deliberately. A reader who takes the
                    items as complete will treat everywhere else as safe, and nothing here
                    has looked at anywhere else. */}
                {surfaceQuery.data.caveats.length > 0 && (
                  <ul className="mt-3 space-y-1" data-testid="security-surface-caveats">
                    {surfaceQuery.data.caveats.map(caveat => (
                      <li key={caveat} className="text-sm text-warn flex gap-2">
                        <span aria-hidden>•</span><span>{caveat}</span>
                      </li>
                    ))}
                  </ul>
                )}

                {surfaceQuery.data.items.length > 0 && (
                  <>
                  <div className="mt-4">
                    <TableSearch
                      id="security-surface-search"
                      value={surfaceView.query}
                      onChange={surfaceView.setQuery}
                      placeholder="Search the surface by address"
                      resultLabel={surfaceView.query ? `${surfaceView.matchCount.toLocaleString()} of ${surfaceQuery.data.items.length.toLocaleString()} match` : undefined}
                    />
                  </div>
                  <table className="table mt-3" data-testid="security-surface">
                    <thead>
                      <tr>
                        <th>Where</th>
                        <th>Why it is here</th>
                        <th>Checks it implies</th>
                      </tr>
                    </thead>
                    <tbody>
                      {surfaceView.visible.map(item => (
                        <tr key={item.id}>
                          <td>
                            <code className="font-mono text-xs">
                              {item.httpMethod ? `${item.httpMethod} ` : ''}{item.identifier}
                            </code>
                            {item.requiresAuthentication ? (
                              <span className="block text-xs text-ink-muted">needs a session</span>
                            ) : null}
                          </td>
                          {/* Stated so a reader can disagree with it. A surface nobody can
                              argue with is one nobody checks. */}
                          <td className="text-sm text-ink-muted">{item.why}</td>
                          <td className="text-xs font-mono text-ink-muted">
                            {item.relevantChecks.join(', ')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <Pagination
                    page={surfaceView.page} pageCount={surfaceView.pageCount}
                    from={surfaceView.from} to={surfaceView.to}
                    matchCount={surfaceView.matchCount}
                    total={surfaceQuery.data.items.length}
                    onPage={surfaceView.setPage} noun="addresses"
                  />
                  </>
                )}
              </>
            )}
          </details>

          {triaging && (
            <TriageDialog
              finding={triaging}
              pending={triage.isPending}
              error={triage.error}
              onCancel={() => setTriaging(null)}
              onSubmit={(status, justification) =>
                triage.mutate({ id: triaging.id, status, justification })}
            />
          )}
        </>
      )}
    </>
  );
}

/**
 * Everything known about one finding, in the order somebody acting on it needs it: what was
 * seen, why it matters, how to fix it, then how to see it again. A finding that showed only a
 * title and an address left the reader to open the bug report to learn what was wrong.
 */
function FindingDetails({ finding }: { finding: Finding }) {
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
  const nothing = !finding.description && !finding.impact && !finding.remediation && !finding.reproductionSteps;
  return (
    <dl className="grid gap-4 py-2 md:grid-cols-2" data-testid="security-finding-details">
      {section('What was found', finding.description)}
      {section('Why it matters', finding.impact)}
      {section('How to fix it', finding.remediation)}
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
function TriageDialog({ finding, pending, error, onCancel, onSubmit }: {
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
    <Card title={`Triage ${finding.reference}`} description={finding.title}>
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
function hostOf(baseUrl: string | undefined): string {
  if (!baseUrl) return '';
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return '';
  }
}
