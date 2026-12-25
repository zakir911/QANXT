import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { apiDownload, apiRequest } from '../api/client';
import { useExecutionStream, type ExecutionEvent } from '../lib/live';
import { Card, ErrorNotice, FilterNote, Metric, PageHeader, StatusBadge, useMetricFilter} from '../components/ui';
import { BugReportDownloads } from '../components/BugReportDownloads';
import { formatDuration, formatPercent, formatRelative, humanize } from '../lib/format';
import { Icon } from '../components/Icon';
import { useSetBreadcrumbName } from '../lib/breadcrumb';
import { SkeletonTable } from '../components/feedback';
import { downloadCsv, toCsv } from '../lib/csv';

interface TestRunSummary {
  id: string; name: string; status: string; browser: string; trigger: string;
  startedAt?: string; completedAt?: string; durationMs: number;
  totalCount: number; passedCount: number; failedCount: number; skippedCount: number;
  blockedCount: number; healedCount: number; flakyCount: number; qualityGatePassed?: boolean;
  securityScanId?: string | null;
  /** Failed tests split by whose problem the failure is, and the bugs they were filed under. */
  applicationFailureCount: number; testProblemCount: number; environmentProblemCount: number; bugCount: number;
  /** Failed tests filed under a bug, whose cause is not settled, and filed under a bug marked "not a bug". */
  bugTestCount?: number; reviewCount?: number; dismissedCount?: number;
  /** Said when tests in this run were designed before QA NXT was last updated. */
  designAgeNote?: string | null;
  smokeTimeNote?: string | null;
  toolVersionsNote?: string | null;
}

// A failed test is exactly one of bug, review, test, environment or dismissed, decided by the
// server (FailureKinds.OutcomeOf). The table never says a bare "Failed": "Bugs found 8" above
// 39 rows reading "Failed" left a reader unable to say what the other 31 were.
type Verdict = 'passed' | 'failed' | 'notRun' | 'healed' | 'bug' | 'review' | 'test' | 'environment' | 'dismissed';
const VERDICT_LABEL: Record<Verdict, string> = {
  passed: 'Passed', failed: 'Failed', notRun: 'Not run (skipped or blocked)', healed: 'Healed',
  bug: 'Bugs', review: 'Needs a look', test: 'Could not run as written (a test problem)',
  environment: 'Could not run (the environment)', dismissed: 'Marked not a bug'
};
const KIND_LABEL: Record<string, string> = {
  bug: 'Bug', review: 'Needs a look', test: 'Test problem', environment: 'Environment problem', dismissed: 'Not a bug'
};
const KIND_HINT: Record<string, string> = {
  bug: 'The application did something wrong. Open the bug to see every test it affects.',
  review: 'The test failed, but the evidence does not say whose fault it is (for example a step timed out). Open it and decide.',
  test: 'The test itself could not run as written. Not a bug in the application.',
  environment: 'The application could not be reached or used as configured. Not a bug in the application.',
  dismissed: 'Filed under a bug that a person marked "not a bug".'
};
const KIND_STYLE: Record<string, string> = {
  bug: 'bg-bad-light text-bad', review: 'bg-warn-light text-warn', test: 'bg-surface-sunken text-ink-muted',
  environment: 'bg-surface-sunken text-ink-muted', dismissed: 'bg-surface-sunken text-ink-muted'
};
const VERDICT_OF: Record<string, Verdict | undefined> = {
  passed: 'passed', flaky: 'passed', failed: 'failed', error: 'failed', timedOut: 'failed',
  skipped: 'notRun', blocked: 'notRun', cancelled: 'notRun', healed: 'healed'
};

interface ExecutionRow {
  id: string; testCaseId: string; reference: string; name: string; status: string;
  startedAt?: string; completedAt?: string; durationMs: number; attempt: number;
  stepsTotal: number; stepsPassed: number; stepsFailed: number; stepsHealed: number;
  consoleErrorCount: number; networkErrorCount: number; errorMessage?: string;
  workerId?: string; browser: string; priority: string;
  /** "bug", "review", "test", "environment" or "dismissed" for a failed test; null otherwise. */
  failureKind?: string | null; failureSummary?: string | null; defectId?: string | null; defectTitle?: string | null;
}

/** Whether a row belongs under a tile, so the tiles, the table and the downloads agree. */
function belongsTo(execution: ExecutionRow, verdict: Verdict | null): boolean {
  if (verdict === null) return true;
  if (verdict === 'bug' || verdict === 'review' || verdict === 'test' || verdict === 'environment' || verdict === 'dismissed')
    return VERDICT_OF[execution.status] === 'failed' && (execution.failureKind ?? 'review') === verdict;
  return VERDICT_OF[execution.status] === verdict;
}

interface QualityGateResult {
  passed: boolean;
  summary: string;
  rules: {
    ruleId: string; name: string; metric: string; operator: string;
    threshold: number; actualValue: number; passed: boolean; isBlocking: boolean; explanation: string;
  }[];
}

/**
 * A run in progress, and the record of one that has finished.
 *
 * While a run is live this screen shows the step the browser is on right now, which is the
 * difference between watching a test and waiting for one.
 */
/** TSC-023: what the run created in the application, as the API lists it. */
export interface CreatedRecord {
  testExecutionId: string; testCaseId: string; testName: string; method: string; requestUrl: string;
  statusCode: number; address?: string | null; addressFrom?: string | null; canDelete: boolean; occurredAt: string;
}
export interface RunCreatedRecords { runId: string; records: CreatedRecord[]; summary: string }

const ADDRESS_FROM: Record<string, string> = {
  location: 'the Location header', 'response-id': 'the id in the answer', redirect: 'where the browser was sent'
};

/** TSC-023: the records a finished run created, and a clean-up test made (not run) on request. */
export function CreatedRecords({ runId }: { runId: string }) {
  const navigate = useNavigate();
  const { data } = useQuery({
    queryKey: ['created-records', runId],
    queryFn: () => apiRequest<RunCreatedRecords>(`/api/v1/testruns/${runId}/created-records`)
  });
  const cleanup = useMutation({
    mutationFn: () => apiRequest<{ testCaseId: string }>(`/api/v1/testruns/${runId}/created-records/cleanup-test`, { method: 'POST' }),
    onSuccess: made => navigate(`/tests/${made.testCaseId}`)
  });
  if (!data) return null;
  const deletable = data.records.filter(r => r.canDelete).length;
  return (
    <Card
      title={`Records this run created (${data.records.length})`}
      description={data.summary}
      className="mb-4"
      actions={deletable > 0 ? (
        <button type="button" className="btn-secondary btn-sm" disabled={cleanup.isPending} onClick={() => cleanup.mutate()}
                title="Makes an API test that deletes these records. It is not run until you run it.">
          Make a clean-up test ({deletable})
        </button>
      ) : undefined}
    >
      {cleanup.isError && <p role="alert" className="mb-2 text-sm text-bad">{(cleanup.error as Error).message}</p>}
      {data.records.length > 0 && (
        <div className="overflow-x-auto">
          <table className="table text-xs">
            <thead><tr><th>Test</th><th>Write</th><th>Answer</th><th>Record</th></tr></thead>
            <tbody>
              {data.records.map((record, index) => (
                <tr key={`${record.testExecutionId}-${index}`}>
                  <td><Link to={`/tests/${record.testCaseId}`} className="text-brand hover:underline">{record.testName}</Link></td>
                  <td className="font-mono break-all">{record.method} {record.requestUrl}</td>
                  <td>{record.statusCode}</td>
                  <td>{record.address
                    ? <span><span className="font-mono break-all">{record.address}</span> <span className="text-ink-muted">from {ADDRESS_FROM[record.addressFrom ?? ''] ?? record.addressFrom}</span></span>
                    : <span className="text-ink-muted">The application did not say where it went.</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export default function TestRunDetailPage() {
  const { runId } = useParams<{ runId: string }>();
  const queryClient = useQueryClient();
  const [liveStep, setLiveStep] = useState<Record<string, string>>({});

  const navigate = useNavigate();
  const repeat = useMutation({
    mutationFn: (runId: string) => apiRequest<{ id: string }>(`/api/v1/testruns/${runId}/repeat`, { method: 'POST' }),
    onSuccess: next => navigate(`/runs/${next.id}`)
  });
  const { data: run, isLoading, error, refetch } = useQuery({
    queryKey: ['testrun', runId],
    queryFn: () => apiRequest<TestRunSummary>(`/api/v1/testruns/${runId}`),
    enabled: Boolean(runId),
    refetchInterval: query => {
      const value = query.state.data as TestRunSummary | undefined;
      return value && (value.status === 'queued' || value.status === 'running') ? 2500 : false;
    }
  });

  const isActive = run?.status === 'queued' || run?.status === 'running';
  const verdict = useMetricFilter<Verdict>();

  const { data: executions = [] } = useQuery({
    queryKey: ['run-executions', runId],
    queryFn: () => apiRequest<ExecutionRow[]>(`/api/v1/testruns/${runId}/executions`),
    enabled: Boolean(runId),
    refetchInterval: isActive ? 2500 : false
  });

  const { data: gate } = useQuery({
    queryKey: ['run-gate', runId],
    queryFn: () => apiRequest<QualityGateResult>(`/api/v1/testruns/${runId}/quality-gate`),
    enabled: Boolean(runId) && !isActive
  });

  // SAN-012: console errors and warnings new since the previous run of the same tests.
  const { data: consoleChanges } = useQuery({
    queryKey: ['run-console-changes', runId],
    queryFn: () => apiRequest<{ summary: string; new: { level: string; message: string; count: number; page?: string | null }[] }>(`/api/v1/testruns/${runId}/console-changes`),
    enabled: Boolean(runId) && !isActive
  });

  const { connected } = useExecutionStream({
    runId,
    enabled: Boolean(isActive),
    onEvent: (event: ExecutionEvent) => {
      if (event.type === 'action.completed' && event.executionId) {
        const description = String(event.payload.description ?? '');
        setLiveStep(previous => ({ ...previous, [event.executionId!]: description }));
      }
      if (event.type === 'execution.completed' || event.type === 'run.completed') {
        void queryClient.invalidateQueries({ queryKey: ['run-executions', runId] });
        void queryClient.invalidateQueries({ queryKey: ['testrun', runId] });
      }
    }
  });

  useEffect(() => {
    if (!isActive) setLiveStep({});
  }, [isActive]);

  // Above every early return: a hook that runs on some renders and not others is
  // the one mistake React will not forgive, and this page returns early three times.
  useSetBreadcrumbName(run?.name);

  if (isLoading) return (
    <>
      <PageHeader title="Test run" />
      <SkeletonTable rows={6} columns={6} label="Loading run" />
    </>
  );
  // A record that does not exist will not start existing on a retry, so the way back to
  // the list is offered alongside it rather than leaving a dead end.
  if (error) return (
    <ErrorNotice
      error={error}
      onRetry={() => void refetch()}
      action={<Link to="/runs" className="btn-secondary btn-sm">Back to test runs</Link>}
    />
  );
  if (!run) return null;

  // A test that could not run as written says nothing about the application, so it is not in
  // the pass rate either way: 110 failures of which 87 were one locator the test got wrong
  // read as a broken application.
  const verdicts = run.passedCount + run.applicationFailureCount + run.healedCount;
  const passRate = verdicts === 0 ? null : (run.passedCount + run.healedCount) * 100 / verdicts;
  const finished = executions.filter(e => !['queued', 'pending', 'running'].includes(e.status)).length;
  const couldNotRun = run.testProblemCount + run.environmentProblemCount;
  // Counted from the rows when the server is older than these fields.
  const bugTests = run.bugTestCount ?? executions.filter(e => belongsTo(e, 'bug')).length;
  const review = run.reviewCount ?? executions.filter(e => belongsTo(e, 'review')).length;
  const dismissed = run.dismissedCount ?? executions.filter(e => belongsTo(e, 'dismissed')).length;

  const notRunOrCouldNot = (e: ExecutionRow) => belongsTo(e, 'notRun') || belongsTo(e, 'test') || belongsTo(e, 'environment');
  const passedOrHealed = (e: ExecutionRow) => belongsTo(e, 'passed') || belongsTo(e, 'healed');
  const exportRows = (include: (e: ExecutionRow) => boolean, label: string) => {
    const rows = executions.filter(include);
    const csv = toCsv(
      ['Test', 'Name', 'Result', 'Outcome', 'Bug', 'What happened', 'Steps passed', 'Steps', 'Duration (ms)', 'Browser', 'Priority'],
      rows.map(e => [e.reference, e.name, humanize(e.status),
        VERDICT_OF[e.status] === 'failed' ? KIND_LABEL[e.failureKind ?? 'review'] : '',
        e.defectTitle ?? '', e.failureSummary ?? e.errorMessage ?? '',
        e.stepsPassed, e.stepsTotal, e.durationMs, e.browser, e.priority]));
    const safe = run.name.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'run';
    downloadCsv(`${safe}-${label}.csv`, csv);
  };

  return (
    <>
      <PageHeader
        title={run.name}
        description={`${run.browser} · ${humanize(run.trigger)} · started ${formatRelative(run.startedAt)}`}
        actions={
          <div className="flex items-center gap-2">
            {isActive && (
              <span className={`badge ${connected ? 'bg-good-light text-good' : 'bg-warn-light text-warn'}`}>
                {connected ? 'live' : 'polling'}
              </span>
            )}
            {!isActive && <BugReportDownloads runId={run.id} />}
            {!isActive && (
              <button type="button" className="btn-secondary" disabled={repeat.isPending} onClick={() => repeat.mutate(run.id)}
                title="Runs the same tests again with the same browser, environment and settings, so the two runs can be compared.">
                {repeat.isPending ? 'Starting…' : 'Repeat this run'}
              </button>
            )}
            <StatusBadge status={run.status} />
            <Link to="/runs" className="btn-secondary">Back</Link>
          </div>
        }
      />

      {/* Re-running a test re-runs what was designed when it was designed. Without this, a run
          after an update re-files bugs the update fixed, and reads as the fixes not working. */}
      {run.designAgeNote && (
        <p className="mb-4 rounded-md border border-warn bg-warn-light px-3 py-2 text-sm text-warn" data-testid="run-design-age">
          {run.designAgeNote}
        </p>
      )}
      <SmokeTime note={run.smokeTimeNote} />
      {run.toolVersionsNote && <p data-testid="run-tool-versions" className="mb-4 text-xs text-ink-muted">{run.toolVersionsNote}</p>}
      {consoleChanges && (
        <div data-testid="run-console-changes" className="mb-4 text-xs">
          <p className="text-ink-muted">{consoleChanges.summary}</p>
          {consoleChanges.new.length > 0 && (
            <ul className="list-disc pl-5">
              {consoleChanges.new.map(m => <li key={`${m.level}|${m.message}`}><span className="font-medium">{m.level}</span> {m.message}{m.count > 1 ? ` (×${m.count})` : ''}{m.page ? ` on ${m.page}` : ''}</li>)}
            </ul>
          )}
        </div>
      )}

      {isActive && (
        <div className="mb-4">
          <div className="flex items-center justify-between text-sm mb-1.5">
            <span className="font-medium text-ink">Progress</span>
            <span className="tabular-nums text-ink-muted">{finished} of {run.totalCount} complete</span>
          </div>
          <div className="h-2 rounded-full bg-line overflow-hidden">
            <div className="h-full w-full origin-left bg-brand transition-transform duration-300 ease-out"
                 style={{ transform: `scaleX(${run.totalCount === 0 ? 0 : finished / run.totalCount})` }} />
          </div>
        </div>
      )}

      {/* Whose problem each failure is, said by the tiles themselves. "110 failed" beside "8
          bugs" left a team to discover that 87 of the 110 were one problem in the test. Red is
          kept for failures the application caused; a test that could not run as written is
          amber with its reason, as DESIGN.md asks of anything that did not run. */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-2">
        <Metric label="Total" value={run.totalCount} onClick={() => verdict.set(null)} active={verdict.filter === null} />
        <Metric label="Passed" value={run.passedCount} tone="good" onClick={() => verdict.toggle('passed')} active={verdict.is('passed')} />
        {/* One tile, not two. "Failed: the application 110" beside "Bugs 8" read as two
            competing answers; they are one answer at two zoom levels. The bug count is the
            headline and the failing tests behind it are its detail. Clicking lists every
            failing test the application caused, which is what a reader wants to open. */}
        <Metric label="Bugs found" value={run.bugCount} tone={run.bugCount > 0 ? 'bad' : 'neutral'}
                hint={bugTests === 0 ? 'no bug in the application found'
                  : `from ${bugTests} failing ${bugTests === 1 ? 'test' : 'tests'}`}
                onClick={() => verdict.toggle('bug')} active={verdict.is('bug')} />
        {/* Failures the evidence does not settle get their own tile rather than being counted as
            the application's: a timeout is not a bug until somebody has looked. */}
        <Metric label="Needs a look" value={review} tone={review > 0 ? 'warn' : 'neutral'}
                hint={review === 0 ? 'every failure has a known cause' : 'failed, cause not clear: open and decide'}
                onClick={() => verdict.toggle('review')} active={verdict.is('review')} />
        <Metric label="Could not run: test problem" value={run.testProblemCount} tone="warn"
                hint="not a bug in the application"
                onClick={() => verdict.toggle('test')} active={verdict.is('test')} />
        <Metric label="Could not run: environment" value={run.environmentProblemCount} tone="warn"
                hint="not a bug in the application"
                onClick={() => verdict.toggle('environment')} active={verdict.is('environment')} />
        <Metric label="Not run" value={run.skippedCount + run.blockedCount} tone="warn"
                hint="skipped or blocked"
                onClick={() => verdict.toggle('notRun')} active={verdict.is('notRun')} />
        <Metric label="Pass rate" value={passRate === null ? '—' : formatPercent(passRate)}
                tone={passRate === null ? 'neutral' : passRate >= 95 ? 'good' : passRate >= 80 ? 'warn' : 'bad'}
                hint={verdicts === 0 ? (isActive ? 'still running' : formatDuration(run.durationMs))
                  : `${run.passedCount + run.healedCount} of ${verdicts} that ran${run.healedCount > 0 ? `, ${run.healedCount} healed` : ''}`} />
      </div>
      {!isActive && couldNotRun > 0 && (
        <p className="mb-4 text-sm text-ink-muted">
          {couldNotRun} more {couldNotRun === 1 ? 'test' : 'tests'} could not run as written, so {couldNotRun === 1 ? 'it says' : 'they say'} nothing
          about the application yet. {couldNotRun === 1 ? 'It is' : 'They are'} listed under the amber tiles with the reason for each.
        </p>
      )}
      {!isActive && dismissed > 0 && (
        <p className="mb-4 text-sm text-ink-muted">
          {dismissed} failing {dismissed === 1 ? 'test is' : 'tests are'} not counted as bugs because a person marked what {dismissed === 1 ? 'it' : 'they'} found
          "not a bug". <button type="button" className="text-brand hover:underline" onClick={() => verdict.toggle('dismissed')}>Show {dismissed === 1 ? 'it' : 'them'}</button>
        </p>
      )}

      {!isActive && executions.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-sm" role="group" aria-label="Download results">
          <span className="text-ink-muted">Download (CSV, opens in Excel):</span>
          <button type="button" className="btn-secondary btn-sm" onClick={() => exportRows(() => true, 'all')}>All ({executions.length})</button>
          <button type="button" className="btn-secondary btn-sm" disabled={run.passedCount + run.healedCount === 0}
                  onClick={() => exportRows(passedOrHealed, 'passed')}>Passed ({executions.filter(passedOrHealed).length})</button>
          <button type="button" className="btn-secondary btn-sm" disabled={bugTests === 0}
                  onClick={() => exportRows(e => belongsTo(e, 'bug'), 'bugs')}>Tests behind the bugs ({bugTests})</button>
          <button type="button" className="btn-secondary btn-sm" disabled={review === 0}
                  onClick={() => exportRows(e => belongsTo(e, 'review'), 'needs-a-look')}>Needs a look ({review})</button>
          <button type="button" className="btn-secondary btn-sm" disabled={couldNotRun + run.skippedCount + run.blockedCount === 0}
                  onClick={() => exportRows(notRunOrCouldNot, 'not-run')}>Not run or could not run ({executions.filter(notRunOrCouldNot).length})</button>
          <button type="button" className="btn-secondary btn-sm" data-testid="run-xlsx-download"
                  title="The run as an Excel workbook: a summary sheet and every attempt of every test"
                  onClick={() => void apiDownload(`/api/v1/testruns/${run.id}/xlsx`, `qanxt-run-${run.id}.xlsx`)}>Excel workbook</button>
        </div>
      )}

      {gate && (
        <Card
          title="Quality gate"
          description={gate.summary}
          className="mb-4"
          actions={gate.passed
            ? <span className="badge bg-good-light text-good">passed</span>
            : <span className="badge bg-bad-light text-bad">failed</span>}
        >
          {gate.rules.length === 0 ? (
            <p className="text-sm text-ink-muted">
              No quality gates are configured for this project, so a run can never block a pipeline.
            </p>
          ) : (
            <ul className="space-y-2">
              {gate.rules.map(rule => (
                <li key={rule.ruleId} className="flex items-start gap-2.5">
                  <span className={`mt-0.5 ${rule.passed ? 'text-good' : rule.isBlocking ? 'text-bad' : 'text-warn'}`}
                        aria-hidden="true">
                    <Icon name={rule.passed ? 'check' : 'cross'} />
                  </span>
                  <div>
                    <div className="text-sm font-medium text-ink">
                      {rule.name}
                      {!rule.isBlocking && <span className="ml-1.5 badge bg-surface-sunken text-ink-muted">warning only</span>}
                    </div>
                    <p className="text-xs text-ink-muted">{rule.explanation}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {!isActive && <CreatedRecords runId={run.id} />}

      {run.securityScanId && (
        <p className="mb-3 text-sm">
          A security scan ran with these tests; its findings are in the bug report. <Link to="/security" className="text-brand underline">See it on the Security page</Link>.
        </p>
      )}
      <FilterNote label={verdict.filter === null ? null : VERDICT_LABEL[verdict.filter]} onClear={() => verdict.set(null)} />
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Test</th><th>Status</th><th>Steps</th><th>Duration</th>
              <th>Evidence signals</th><th>Message</th>
            </tr>
          </thead>
          <tbody>
            {executions.filter(e => belongsTo(e, verdict.filter)).map(execution => (
              <tr key={execution.id}>
                <td>
                  <Link to={`/executions/${execution.id}`} className="font-medium text-brand hover:underline">
                    {execution.reference} {execution.name}
                  </Link>
                  <div className="text-xs text-ink-subtle mt-0.5">
                    {execution.workerId ?? '—'}
                    {execution.attempt > 1 && ` · attempt ${execution.attempt}`}
                  </div>
                  {execution.status === 'running' && liveStep[execution.id] && (
                    <div className="mt-1 text-xs text-brand">→ {liveStep[execution.id]}</div>
                  )}
                </td>
                <td>
                  {VERDICT_OF[execution.status] === 'failed' ? (
                    <>
                      <span className={`badge ${KIND_STYLE[execution.failureKind ?? 'review']}`} title={KIND_HINT[execution.failureKind ?? 'review']}>
                        {KIND_LABEL[execution.failureKind ?? 'review']}
                      </span>
                      {execution.defectId && execution.defectTitle && (
                        <Link to={`/defects?id=${execution.defectId}`} className="mt-1 block max-w-56 text-xs text-bad hover:underline"
                              title="Open the bug">{execution.defectTitle}</Link>
                      )}
                    </>
                  ) : <StatusBadge status={execution.status} />}
                </td>
                <td className="text-xs tabular-nums whitespace-nowrap">
                  {execution.stepsPassed}/{execution.stepsTotal}
                  {execution.stepsHealed > 0 && <span className="text-info"> · {execution.stepsHealed} healed</span>}
                </td>
                <td className="tabular-nums text-xs">{formatDuration(execution.durationMs)}</td>
                <td className="text-xs whitespace-nowrap">
                  {execution.consoleErrorCount > 0 && (
                    <span className="text-bad">{execution.consoleErrorCount} console</span>
                  )}
                  {execution.consoleErrorCount > 0 && execution.networkErrorCount > 0 && ' · '}
                  {execution.networkErrorCount > 0 && (
                    <span className="text-bad">{execution.networkErrorCount} network</span>
                  )}
                  {execution.consoleErrorCount === 0 && execution.networkErrorCount === 0 && (
                    <span className="text-ink-subtle">clean</span>
                  )}
                </td>
                <td className="text-xs text-ink-muted max-w-sm">
                  <span className="line-clamp-2" title={execution.errorMessage ?? undefined}>
                    {execution.failureSummary ?? execution.errorMessage ?? '—'}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** SMK-018: the smoke tests' time against the stated `smoke-time` limit, marked when over. */
export function SmokeTime({ note }: { note?: string | null }) {
  if (!note) return null;
  const over = note.includes('over the stated limit');
  return (
    <p data-testid="run-smoke-time" className={`mb-4 rounded-md border px-3 py-2 text-sm ${over ? 'border-bad bg-bad-light text-bad' : 'border-line text-ink-muted'}`}>
      {over ? 'Smoke over its limit: ' : ''}{note}
    </p>
  );
}
