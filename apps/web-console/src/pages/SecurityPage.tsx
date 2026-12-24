import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiRequest } from '../api/client';
import { Permissions, useAuth } from '../lib/auth';
import { useProject } from '../lib/project';
import { CompliancePanel } from './CompliancePanel';
import { Card, EmptyState, FilterNote, Metric, PageHeader, Pagination, Spinner, StatusBadge, TableSearch, useMetricFilter, useTableView } from '../components/ui';
import { formatDuration, formatRelative, humanize, plural } from '../lib/format';
import SecurityScopeEditor from './SecurityScopeEditor';
import { securityVerdict } from '../lib/untested';
import {
  type AppSummary, type Finding, type Scan, type SecurityScope, type StartedScan, type Surface, type Trend,
  VERDICT_TONE, gateLabel, hostOf, isOpen, severityCounts
} from './securityShared';

type ScanFilter = 'review' | 'partial' | 'notReported';
const SCAN_FILTER_LABEL: Record<ScanFilter, string> = {
  review: 'Scans whose gate did not pass', partial: 'Scans that ran only part of their checks', notReported: 'Scans with no result'
};

const checksOf = (scan: Scan) => ({
  run: scan.checksExecuted?.length ?? scan.testsExecuted,
  configured: scan.checksConfigured?.length ?? scan.testsExecuted + scan.testsSkipped
});
const isPartial = (scan: Scan) => scan.status === 'completed' && checksOf(scan).run < checksOf(scan).configured;
const scanFilterOf = (scan: Scan, filter: ScanFilter) =>
  filter === 'notReported' ? scan.status !== 'completed'
    : filter === 'partial' ? isPartial(scan)
      : scan.status === 'completed' && scan.gate.outcome.toLowerCase() !== 'pass';

/**
 * Every security scan of an application, the way Test runs lists every run: the figures, then
 * one row per scan, and a scan opens on its own page with its findings and its report.
 *
 * Two decisions shape it, and both are about what it refuses to show. An application nobody
 * has scanned and one scanned thoroughly with nothing found must never read the same, so the
 * empty state says which it is. And the trend breaks its line where scans are not comparable,
 * because narrowing a scope makes findings fall and a chart that rewards that is worse than none.
 */
export default function SecurityPage() {
  const filter = useMetricFilter<ScanFilter>();
  const { can } = useAuth();
  const { projectId } = useProject();
  const queryClient = useQueryClient();
  const [applicationId, setApplicationId] = useState('');
  const [started, setStarted] = useState<StartedScan | null>(null);
  const [editingScope, setEditingScope] = useState(false);
  const [showAuthorization, setShowAuthorization] = useState(false);

  const mayRead = can(Permissions.securityRead);
  const mayScan = can(Permissions.securityScan);
  const mayAuthorize = can(Permissions.securityAuthorize);

  const { data: applications = [] } = useQuery({
    queryKey: ['applications', projectId],
    queryFn: () => apiRequest<AppSummary[]>(`/api/v1/applications?projectId=${projectId}`),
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
    queryFn: () => apiRequest<Scan[]>(`/api/v1/security/scans?applicationId=${selected}&take=50`),
    enabled: mayRead && Boolean(selected)
  });
  // Every open finding of the application, across scans, so the tile agrees with the trend.
  const findingsQuery = useQuery({
    queryKey: ['security-findings', selected],
    queryFn: () => apiRequest<Finding[]>(`/api/v1/security/findings?${new URLSearchParams({ applicationId: selected })}`),
    enabled: mayRead && Boolean(selected)
  });

  const scans = scansQuery.data ?? [];
  const shownScans = scans.filter(scan => filter.filter === null || scanFilterOf(scan, filter.filter));
  const scanView = useTableView(shownScans, s => [s.reference, s.profile, s.status, s.gate.outcome], 25);
  useEffect(() => { scanView.resetPage(); }, [filter.filter, selected]);
  const surfaceView = useTableView(surfaceQuery.data?.items ?? [], i => [i.identifier, i.why, i.kind], 50);

  /**
   * Asking QA NXT to scan this application. The refusals are the useful part, so they are shown
   * as the API worded them: "nobody has authorized this" tells somebody what to do next.
   */
  const startScan = useMutation({
    mutationFn: () => apiRequest<StartedScan>('/api/v1/security/scans/start', { method: 'POST', body: { applicationId: selected } }),
    onSuccess: scan => {
      setStarted(scan);
      queryClient.invalidateQueries({ queryKey: ['security-scans'] });
    }
  });

  // The queued scan, watched until a worker reports it.
  const queuedScan = useQuery({
    queryKey: ['security-scan', started?.securityScanId],
    queryFn: () => apiRequest<Scan>(`/api/v1/security/scans/${started!.securityScanId}`),
    enabled: Boolean(started?.securityScanId),
    refetchInterval: query => (query.state.data as Scan | undefined)?.status === 'queued' ? 4000 : false
  });
  const queuedStatus = queuedScan.data?.status;

  useEffect(() => {
    if (!queuedStatus || queuedStatus === 'queued') return;
    queryClient.invalidateQueries({ queryKey: ['security-scans'] });
    queryClient.invalidateQueries({ queryKey: ['security-findings'] });
    queryClient.invalidateQueries({ queryKey: ['security-trend'] });
  }, [queuedStatus, queryClient]);

  // A different application drops the watch: the scan belongs to the old one.
  useEffect(() => {
    setStarted(null);
    startScan.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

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

  // The latest scan that reported decides the verdict; a queued or abandoned one has no result.
  const reported = scans.find(scan => scan.status === 'completed');
  const latest = reported ? checksOf(reported) : { run: 0, configured: 0 };
  const coverageEnough = reported?.gate.rules.find(r => r.name === 'Enough of the configured checks executed')?.passed ?? false;
  const openFindings = (findingsQuery.data ?? []).filter(isOpen);
  const criticalAndHigh = openFindings.filter(f => ['critical', 'high'].includes(f.severity.toLowerCase())).length;
  const verdict = securityVerdict({
    scanned: Boolean(reported), checksRun: latest.run, checksConfigured: latest.configured, coverageEnough,
    open: trend?.openNow ?? openFindings.length, critical: trend?.openCritical ?? 0, high: trend?.openHigh ?? 0
  });
  const zeroHint = (value: number | undefined) =>
    reported && value === 0 && !coverageEnough ? `of the ${latest.run} checks that ran` : undefined;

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
        description="Every security scan, what it found and what it could not test"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select className="input w-auto" value={selected} onChange={event => setApplicationId(event.target.value)}
                    aria-label="Application" data-testid="security-application">
              {applications.map(app => <option key={app.id} value={app.id}>{app.name}</option>)}
            </select>
            {selected && (
              <button type="button" className="btn-secondary" data-testid="security-authorization"
                      aria-expanded={showAuthorization} onClick={() => setShowAuthorization(open => !open)}>
                Authorization
              </button>
            )}
            {selected && mayScan && (
              <button type="button" className="btn-primary" onClick={() => startScan.mutate()}
                      disabled={startScan.isPending || queuedStatus === 'queued'} data-testid="security-start-scan">
                {startScan.isPending ? 'Queueing…' : 'Scan this application'}
              </button>
            )}
          </div>
        }
      />

      {!selected && <EmptyState title="No applications" description="Register an application before it can be security tested" />}

      {selected && (
        <>
          {/* The authorization comes first only when it is what stops everything, or when asked for. */}
          {(scopeQuery.isError || scopeQuery.isLoading || editingScope || showAuthorization) && authorizationPanel}

          {mayScan && (startScan.isError || started) && (
            <div className="mb-4 text-sm">
              {startScan.isError ? (
                <p className="text-bad" data-testid="security-start-refused">
                  {startScan.error instanceof ApiError ? startScan.error.displayMessage : 'The scan could not be started.'}
                </p>
              ) : started && (
                <div data-testid="security-started" className="flex flex-wrap items-center gap-2">
                  {queuedStatus === 'abandoned' ? (
                    <p className="text-bad" data-testid="security-abandoned">
                      <StatusBadge status="abandoned" />{' '}
                      {queuedScan.data?.errorMessage ?? 'No worker reported this scan, so the platform stopped waiting for it.'}
                    </p>
                  ) : queuedStatus === 'queued' || !queuedStatus ? (
                    // A queued scan has issued no requests and is never drawn beside a result.
                    <p className="text-ink-muted" data-testid="security-queued-note">
                      <StatusBadge status="queued" />{' '}
                      {started.reference} is queued with {plural(started.checksToRun, 'check')} and has not run yet;
                      nothing here should be read as a result until a worker reports.
                    </p>
                  ) : (
                    <p className="text-ink" data-testid="security-reported">
                      <StatusBadge status={queuedScan.data?.gate.outcome ?? queuedStatus} />{' '}
                      {started.reference} has reported. Gate: {gateLabel(queuedScan.data?.gate.outcome)}.{' '}
                      <Link to={`/security/scans/${started.securityScanId}`} className="text-brand hover:underline">Open the scan</Link>
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="mb-4">
            <p className={`text-base font-medium ${VERDICT_TONE[verdict.tone]}`} data-testid="security-verdict">{verdict.headline}</p>
            {reported && (
              <p className="text-sm text-ink-muted">
                From <Link to={`/security/scans/${reported.id}`} className="text-brand hover:underline">{reported.reference}</Link>,
                {' '}{humanize(reported.profile)} profile, {formatRelative(reported.startedAt)}
              </p>
            )}
          </div>

          {/* "Scans" is the whole and the two beside it are its parts, so it gets the width of two. */}
          {scans.length > 0 && (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6 mb-4" data-testid="security-tiles">
              <div className="lg:col-span-2">
                <Metric label="Scans" value={scans.length} onClick={() => filter.set(null)} active={filter.filter === null} />
              </div>
              <Metric label="Gate did not pass" value={scans.filter(s => scanFilterOf(s, 'review')).length} tone="warn"
                      onClick={() => filter.toggle('review')} active={filter.is('review')} />
              <Metric label="Ran part of their checks" value={scans.filter(isPartial).length} tone="warn"
                      onClick={() => filter.toggle('partial')} active={filter.is('partial')} />
              <Metric label="Open findings" value={findingsQuery.data ? openFindings.length : '—'}
                      tone={openFindings.length > 0 ? 'bad' : 'neutral'}
                      hint={zeroHint(findingsQuery.data ? openFindings.length : undefined)} />
              <Metric label="Critical and high" value={findingsQuery.data ? criticalAndHigh : '—'} tone="bad"
                      hint={zeroHint(findingsQuery.data ? criticalAndHigh : undefined)} />
            </div>
          )}
          <FilterNote label={filter.filter === null ? null : SCAN_FILTER_LABEL[filter.filter]} onClear={() => filter.set(null)} />

          {scansQuery.isLoading && <Spinner label="Loading scans" />}
          {scansQuery.data && scans.length === 0 && (
            <Card>
              <EmptyState
                title="Nothing has been scanned"
                description="This is not a clean result. No security scan has been recorded for this application, so this page says nothing about the application yet."
              />
            </Card>
          )}
          {scans.length > 0 && (
            <>
              {scans.length > 10 && (
                <div className="mb-3">
                  <TableSearch id="security-scan-search" value={scanView.query} onChange={scanView.setQuery}
                               placeholder="Search scans by reference, profile or status"
                               resultLabel={scanView.query ? `${scanView.matchCount} of ${shownScans.length} match` : undefined} />
                </div>
              )}
              <div className="table-wrap mb-4">
                <table className="table" data-testid="security-scans">
                  <thead>
                    <tr><th>Scan</th><th>Status</th><th>Open findings</th><th>Checks that ran</th><th>Gate</th><th>Duration</th><th>Started</th></tr>
                  </thead>
                  <tbody>
                    {scanView.visible.map(scan => {
                      const done = scan.status === 'completed';
                      const checks = checksOf(scan);
                      const counts = severityCounts(scan.findings);
                      return (
                        <tr key={scan.id}>
                          <td>
                            <Link to={`/security/scans/${scan.id}`} className="font-medium font-mono text-brand hover:underline">{scan.reference}</Link>
                            <div className="text-xs text-ink-subtle mt-0.5">{humanize(scan.profile)} profile</div>
                          </td>
                          <td><StatusBadge status={scan.status} /></td>
                          <td className="text-xs tabular-nums whitespace-nowrap">
                            {!done ? <span className="text-ink-subtle">—</span>
                              : counts.open === 0 ? <span className="text-ink-subtle">none</span>
                                : (
                                  <>
                                    <span className="font-medium text-ink">{counts.open}</span>
                                    {counts.critical > 0 && <span className="text-bad"> · {counts.critical} critical</span>}
                                    {counts.high > 0 && <span className="text-bad"> · {counts.high} high</span>}
                                    {counts.medium > 0 && <span> · {counts.medium} medium</span>}
                                    {counts.low > 0 && <span className="text-ink-muted"> · {counts.low} low</span>}
                                  </>
                                )}
                          </td>
                          <td className={`tabular-nums text-xs ${done && checks.run < checks.configured ? 'text-warn' : ''}`}
                              title={done && checks.run < checks.configured ? `${checks.configured - checks.run} did not run; open the scan for why` : undefined}>
                            {done ? `${checks.run} of ${checks.configured}` : '—'}
                          </td>
                          <td>
                            {done ? <StatusBadge status={scan.gate.outcome} title={gateLabel(scan.gate.outcome)} /> : <span className="text-xs text-ink-subtle">—</span>}
                          </td>
                          <td className="tabular-nums text-xs">{scan.durationMs ? formatDuration(scan.durationMs) : '—'}</td>
                          <td className="text-xs text-ink-muted whitespace-nowrap">{formatRelative(scan.startedAt)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {scanView.pageCount > 1 && (
                <Pagination page={scanView.page} pageCount={scanView.pageCount} from={scanView.from} to={scanView.to}
                            matchCount={scanView.matchCount} total={shownScans.length} onPage={scanView.setPage} noun="scans" />
              )}
            </>
          )}

          {/* ---- The trend, with its line broken where it has to be ---------- */}
          {(trend?.points.length ?? 0) > 0 && (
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
          )}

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

        </>
      )}
      {projectId && <CompliancePanel projectId={projectId} />}
    </>
  );
}
