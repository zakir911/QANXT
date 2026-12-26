import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiDownload, apiRequest } from '../api/client';
import { Permissions, useAuth } from '../lib/auth';
import { useProject } from '../lib/project';
import { Card, EmptyState, ErrorNotice, FilterNote, Metric, PageHeader, Pagination, Spinner, StatusBadge, TableSearch, TestingTypeTag, useMetricFilter, useTableView } from '../components/ui';
import { formatDuration, formatRelative, humanize, plural } from '../lib/format';
import { Icon } from '../components/Icon';
import { useSetBreadcrumbName } from '../lib/breadcrumb';
import { gateSummaryWithoutUntested, groupUntested, securityVerdict } from '../lib/untested';
import {
  type AppSummary, type Finding, type Scan, type SeverityTile,
  FindingDetails, TILE_LABEL, TriageDialog, VERDICT_TONE, answeredWithoutCredentials, downloadFindingsCsv, findingName, gateLabel, isOpen, underTile
} from './securityShared';

/**
 * One security scan: what it found, what it could not test and how the gate judged it.
 *
 * The Security page used to be all of this for the latest scan, above the list of every scan,
 * with the authorization, the trend and the surface in between. A reader looking for "what did
 * last night's scan find" scrolled past five sections to reach it. This page is shaped the way
 * a test run is: the figures, the findings, then why the rest did not run.
 */
export default function SecurityScanPage() {
  const { scanId = '' } = useParams();
  const { can } = useAuth();
  const { projectId } = useProject();
  const queryClient = useQueryClient();
  const severity = useMetricFilter<SeverityTile>();
  // Open findings by default: the ones a person has set aside are a decision already taken.
  const [statusFilter, setStatusFilter] = useState('open');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [triaging, setTriaging] = useState<Finding | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const mayRead = can(Permissions.securityRead);
  const mayTriage = can(Permissions.securityTriage);

  const scanQuery = useQuery({
    queryKey: ['security-scan', scanId],
    queryFn: () => apiRequest<Scan>(`/api/v1/security/scans/${scanId}`),
    enabled: mayRead && Boolean(scanId),
    // Watched until a worker reports. A security scan is not a progress bar, so not often.
    refetchInterval: query => {
      const status = (query.state.data as Scan | undefined)?.status;
      return status === 'queued' || status === 'running' ? 4000 : false;
    }
  });
  const scan = scanQuery.data;
  useSetBreadcrumbName(scan?.reference);

  const { data: applications = [] } = useQuery({
    queryKey: ['applications', projectId],
    queryFn: () => apiRequest<AppSummary[]>(`/api/v1/applications?projectId=${projectId}`),
    enabled: mayRead && Boolean(projectId)
  });
  const applicationName = applications.find(a => a.id === scan?.applicationId)?.name ?? 'application';

  const triage = useMutation({
    mutationFn: ({ id, status, justification }: { id: string; status: string; justification: string }) =>
      apiRequest<Finding>(`/api/v1/security/findings/${id}/triage`, { method: 'POST', body: { status, justification } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['security-scan', scanId] });
      queryClient.invalidateQueries({ queryKey: ['security-findings'] });
      queryClient.invalidateQueries({ queryKey: ['security-scans'] });
      queryClient.invalidateQueries({ queryKey: ['security-trend'] });
      setTriaging(null);
    }
  });

  const findings = scan?.findings ?? [];
  const openFindings = findings.filter(isOpen);
  const newHere = useMemo(() => new Set(findings.filter(f => f.isNew).map(f => f.id)), [findings]);
  const byStatus = (f: Finding) => statusFilter === '' ? true : statusFilter === 'open' ? isOpen(f) : f.status === statusFilter;
  const matching = findings.filter(f => byStatus(f) && underTile(f, severity.filter, newHere));
  const findingView = useTableView(matching, f => [f.reference, f.title, findingName(f), f.endpoint, f.category, f.severity, f.cwe], 50);
  useEffect(() => { findingView.resetPage(); }, [severity.filter, statusFilter]);

  const toggleDetails = (id: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const downloadReport = async () => {
    setDownloading(true);
    setDownloadError(null);
    try {
      await apiDownload(`/api/v1/security/scans/${scanId}/report`, `qanxt-security-report-${scan?.reference ?? 'scan'}.html`);
    } catch (caught) {
      setDownloadError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setDownloading(false);
    }
  };

  if (!mayRead) {
    return (
      <>
        <PageHeader title="Security scan" />
        <EmptyState
          title="You do not have access to security findings"
          description="A security finding is a working description of how to break the application, so it needs the security:read permission. A QA lead or an administrator can grant it."
        />
      </>
    );
  }
  if (scanQuery.isLoading) return <><PageHeader title="Security scan" /><Spinner label="Loading the scan" /></>;
  if (scanQuery.isError || !scan) {
    return (
      <>
        <PageHeader title="Security scan" />
        <ErrorNotice error={scanQuery.error} />
        <Link to="/security" className="btn-secondary btn-sm mt-3 inline-block">Back to security scans</Link>
      </>
    );
  }

  const reported = scan.status === 'completed';
  const checksConfigured = scan.checksConfigured?.length ?? scan.testsExecuted + scan.testsSkipped;
  const checksRun = scan.checksExecuted?.length ?? scan.testsExecuted;
  const coverageEnough = scan.gate.rules.find(r => r.name === 'Enough of the configured checks executed')?.passed ?? false;
  const count = (tile: SeverityTile) => openFindings.filter(f => underTile(f, tile, newHere)).length;
  const verdict = securityVerdict({
    scanned: reported, checksRun, checksConfigured, coverageEnough,
    open: openFindings.length, critical: count('critical'), high: count('high')
  });
  const untestedGroups = groupUntested(scan.untestedAreas ?? []);
  const openToAnyone = answeredWithoutCredentials(scan.untestedAreas ?? []);
  // A zero from a partial scan is a zero from the part that ran, said beside the zero.
  const zeroHint = (value: number) => reported && value === 0 && !coverageEnough ? `of the ${checksRun} checks that ran` : undefined;
  const regressions = findings.filter(f => f.isRegression).length;

  return (
    <>
      <PageHeader
        title={scan.reference}
        description={[
          applicationName, `${humanize(scan.profile)} profile`, `started ${formatRelative(scan.startedAt)}`,
          scan.durationMs ? `took ${formatDuration(scan.durationMs)}` : null
        ].filter(Boolean).join(' · ')}
        actions={
          <div className="flex items-center gap-2">
            {reported && (
              <>
                <button type="button" className="btn-primary" onClick={() => void downloadReport()} disabled={downloading}
                        data-testid="security-report-download"
                        title="One HTML file with every finding: what was found, why it matters, how to fix it and how to see it again">
                  {downloading ? 'Preparing…' : 'Download report'}
                </button>
                <button type="button" className="btn-secondary" disabled={findings.length === 0}
                        onClick={() => downloadFindingsCsv(findings, applicationName, scan.reference)}
                        title="Every finding of this scan as a spreadsheet">
                  CSV
                </button>
                <button type="button" className="btn-secondary" data-testid="security-sarif-download"
                        onClick={() => void apiDownload(`/api/v1/security/scans/${scanId}/sarif`, `qanxt-security-${scan.reference}.sarif`)
                          .catch(caught => setDownloadError(caught instanceof Error ? caught.message : String(caught)))}
                        title="Every finding of this scan as SARIF, for GitHub code scanning and other tools that read it">
                  SARIF
                </button>
                <button type="button" className="btn-secondary" data-testid="security-xlsx-download"
                        onClick={() => void apiDownload(`/api/v1/security/scans/${scanId}/xlsx`, `qanxt-security-${scan.reference}.xlsx`)
                          .catch(caught => setDownloadError(caught instanceof Error ? caught.message : String(caught)))}
                        title="Every finding of this scan as an Excel workbook">
                  Excel
                </button>
              </>
            )}
            <StatusBadge status={scan.status} />
            <Link to="/security" className="btn-secondary">Back</Link>
          </div>
        }
      />
      {downloadError && <p role="alert" className="mb-4 text-sm text-bad">{downloadError}</p>}

      {scan.status === 'queued' || scan.status === 'running' ? (
        <Card>
          <p className="text-sm text-ink-muted" data-testid="security-queued-note">
            <StatusBadge status={scan.status} />{' '}
            {scan.reference} has not reported yet, so nothing here should be read as a result. This page updates when a worker reports.
          </p>
        </Card>
      ) : !reported ? (
        <Card>
          <p className="text-sm text-bad" data-testid="security-abandoned">
            {scan.errorMessage ?? 'No worker reported this scan, so the platform stopped waiting for it.'}
          </p>
        </Card>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <p className={`text-base font-medium ${VERDICT_TONE[verdict.tone]}`} data-testid="security-verdict">{verdict.headline}</p>
            <StatusBadge status={scan.gate.outcome} title="What the security gate decided" />
          </div>

          {/* Every tile is a count you can press to see the findings behind it, and the coverage
              sits beside them because a zero from five checks out of thirty-two is not the zero
              it looks like. */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-2" data-testid="security-tiles">
            <Metric label="Open findings" value={openFindings.length} tone={openFindings.length > 0 ? 'bad' : 'neutral'}
                    hint={zeroHint(openFindings.length)} onClick={() => severity.set(null)} active={severity.filter === null} />
            <Metric label="Critical" value={count('critical')} tone="bad" hint={zeroHint(count('critical'))}
                    onClick={() => severity.toggle('critical')} active={severity.is('critical')} />
            <Metric label="High" value={count('high')} tone="bad" hint={zeroHint(count('high'))}
                    onClick={() => severity.toggle('high')} active={severity.is('high')} />
            <Metric label="Medium" value={count('medium')}
                    onClick={() => severity.toggle('medium')} active={severity.is('medium')} />
            <Metric label="Low or informational" value={count('low')}
                    onClick={() => severity.toggle('low')} active={severity.is('low')} />
            <Metric label="New in this scan" value={newHere.size}
                    hint={regressions > 0 ? `${regressions} came back after being fixed` : undefined}
                    onClick={() => severity.toggle('new')} active={severity.is('new')} />
            <Metric label="Checks that ran" value={`${checksRun} of ${checksConfigured}`} tone={coverageEnough ? 'neutral' : 'warn'}
                    hint={checksConfigured > checksRun ? `${checksConfigured - checksRun} did not run, reasons below` : undefined} />
            <Metric label="Requests the authorization refused" value={scan.requestsBlocked}
                    tone={scan.requestsBlocked > 0 ? 'warn' : 'neutral'}
                    hint={`${scan.requestsIssued.toLocaleString()} sent`} />
          </div>
          {scan.refusalExplanation && (
            <p className="mb-4 text-sm text-warn" data-testid="security-refusals">{scan.refusalExplanation}</p>
          )}

          {openToAnyone.length > 0 && (
            <div className="mb-4 rounded-md border border-warn bg-warn-light px-4 py-3" data-testid="security-check-by-hand">
              <p className="text-sm font-medium text-warn">Worth checking by hand: {plural(openToAnyone.length, 'address', 'addresses')} answered with no sign-in at all</p>
              <p className="mt-1 text-sm text-ink">
                Open each in a private browser window. Real data means it is open to anyone and comes before everything else here;
                an error or the sign-in page means the application refuses with a 200 status.
              </p>
              <ul className="mt-2 space-y-0.5 text-xs">
                {openToAnyone.map(place => <li key={place}><code className="font-mono break-all">{place}</code></li>)}
              </ul>
            </div>
          )}

          <Card
            title="Findings"
            description="Open a finding to see what was found, why it matters, how to fix it and how to see it again"
            actions={
              <select className="input w-auto" value={statusFilter} onChange={event => setStatusFilter(event.target.value)} aria-label="Status">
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
            {matching.length === 0 && (
              <EmptyState
                title={findings.length > 0 ? 'No findings match these filters' : 'No findings in this scan'}
                description={findings.length > 0
                  ? `${plural(findings.length, 'finding')} belong to this scan; clear the tile or change the status to see them.`
                  : 'Within what this scan reached, nothing was found. This is not a statement that the application is secure: '
                    + 'what it did not reach is untested rather than clean.'}
              />
            )}
            <FilterNote label={severity.filter === null ? null : TILE_LABEL[severity.filter]} onClear={() => severity.set(null)} />
            {matching.length > 0 && (
              <>
                <div className="mt-3">
                  <TableSearch
                    id="security-finding-search"
                    value={findingView.query}
                    onChange={findingView.setQuery}
                    placeholder="Search findings by title, address or weakness"
                    resultLabel={findingView.query ? `${findingView.matchCount.toLocaleString()} of ${matching.length.toLocaleString()} match` : undefined}
                  />
                </div>
                <div className="table-wrap mt-3">
                  <table className="table" data-testid="security-findings">
                    <thead>
                      <tr><th>Finding</th><th>Severity</th><th>Where</th><th>Status</th><th>Last seen</th><th /></tr>
                    </thead>
                    <tbody>
                      {findingView.visible.map(finding => {
                        const open = expanded.has(finding.id);
                        return (
                          <Fragment key={finding.id}>
                            <tr>
                              <td>
                                <button type="button" className="text-left font-medium text-brand hover:underline"
                                        onClick={() => toggleDetails(finding.id)} aria-expanded={open} aria-controls={`finding-${finding.id}`}>
                                  {findingName(finding)}
                                </button>
                                <div className="text-xs text-ink-subtle mt-0.5">
                                  <span className="font-mono">{finding.reference}</span>
                                  {' · '}{humanize(finding.category)}
                                  {finding.cwe && <> · <span className="font-mono">{finding.cwe}</span></>}
                                  {newHere.has(finding.id) && <> · new</>}
                                </div>
                                {finding.testingType && <div className="mt-1"><TestingTypeTag type={finding.testingType} /></div>}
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
                                  <button type="button" className="btn btn-sm btn-secondary" onClick={() => setTriaging(finding)}>Triage</button>
                                )}
                              </td>
                            </tr>
                            {open && (
                              <tr id={`finding-${finding.id}`} className="bg-surface-sunken">
                                <td colSpan={6}><FindingDetails finding={finding} /></td>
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
                  matchCount={findingView.matchCount} total={matching.length}
                  onPage={findingView.setPage} noun="findings"
                />
              </>
            )}
          </Card>

          {triaging && (
            <TriageDialog
              finding={triaging}
              pending={triage.isPending}
              error={triage.error}
              onCancel={() => setTriaging(null)}
              onSubmit={(status, justification) => triage.mutate({ id: triaging.id, status, justification })}
            />
          )}

          {untestedGroups.length > 0 && (
            <Card
              title={checksConfigured > checksRun ? `Why ${plural(checksConfigured - checksRun, 'check')} did not run` : 'What these checks could not decide'}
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

          <Card
            title="Security gate"
            description={`${gateLabel(scan.gate.outcome)}: ${scan.gate.rules.filter(r => r.measured && r.passed).length} of ${scan.gate.rules.length} rules passed`}
            actions={<StatusBadge status={scan.gate.outcome} />}
          >
            <div data-testid="security-gate">
              <p className="text-sm text-ink" data-testid="security-gate-summary">{gateSummaryWithoutUntested(scan.gate.summary)}</p>
              <ul className="space-y-2 mt-3">
                {scan.gate.rules.map(rule => (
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
        </>
      )}
    </>
  );
}
