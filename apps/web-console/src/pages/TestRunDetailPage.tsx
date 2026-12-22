import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { apiRequest } from '../api/client';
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
  /** Said when tests in this run were designed before QA NXT was last updated. */
  designAgeNote?: string | null;
}

type Verdict = 'passed' | 'failed' | 'notRun' | 'healed' | 'application' | 'test' | 'environment' | 'bugs';
const VERDICT_LABEL: Record<Verdict, string> = {
  passed: 'Passed', failed: 'Failed', notRun: 'Not run (skipped or blocked)', healed: 'Healed',
  application: 'Failed because of the application', test: 'Could not run as written (a test problem)',
  environment: 'Could not run (the environment)', bugs: 'Filed as a bug'
};
const KIND_LABEL: Record<string, string> = { application: 'Application', test: 'Test problem', environment: 'Environment' };
const KIND_HINT: Record<string, string> = {
  test: 'The test itself could not run as written. Not a bug in the application.',
  environment: 'The application could not be reached or used as configured. Not a bug in the application.'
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
  /** "application", "test" or "environment" for a failed test; null otherwise. */
  failureKind?: string | null; failureSummary?: string | null; defectId?: string | null; defectTitle?: string | null;
}

/** Whether a row belongs under a tile, so the tiles, the table and the downloads agree. */
function belongsTo(execution: ExecutionRow, verdict: Verdict | null): boolean {
  if (verdict === null) return true;
  if (verdict === 'application' || verdict === 'test' || verdict === 'environment')
    return VERDICT_OF[execution.status] === 'failed' && (execution.failureKind ?? 'application') === verdict;
  if (verdict === 'bugs') return Boolean(execution.defectId);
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
export default function TestRunDetailPage() {
  const { runId } = useParams<{ runId: string }>();
  const queryClient = useQueryClient();
  const [liveStep, setLiveStep] = useState<Record<string, string>>({});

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

  const notRunOrCouldNot = (e: ExecutionRow) => belongsTo(e, 'notRun') || belongsTo(e, 'test') || belongsTo(e, 'environment');
  const passedOrHealed = (e: ExecutionRow) => belongsTo(e, 'passed') || belongsTo(e, 'healed');
  const exportRows = (include: (e: ExecutionRow) => boolean, label: string) => {
    const rows = executions.filter(include);
    const csv = toCsv(
      ['Test', 'Name', 'Result', 'Whose problem', 'Bug', 'What happened', 'Steps passed', 'Steps', 'Duration (ms)', 'Browser', 'Priority'],
      rows.map(e => [e.reference, e.name, humanize(e.status),
        VERDICT_OF[e.status] === 'failed' ? KIND_LABEL[e.failureKind ?? 'application'] : '',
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
        <Metric label="Bugs found" value={run.bugCount} tone={run.bugCount > 0 || run.applicationFailureCount > 0 ? 'bad' : 'neutral'}
                hint={run.applicationFailureCount === 0 ? 'no test failed because of the application'
                  : run.bugCount === 0 ? `${run.applicationFailureCount} failing ${run.applicationFailureCount === 1 ? 'test' : 'tests'}, not yet grouped into bugs`
                  : `from ${run.applicationFailureCount} failing ${run.applicationFailureCount === 1 ? 'test' : 'tests'}`}
                onClick={() => verdict.toggle('application')} active={verdict.is('application')} />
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

      {!isActive && executions.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-sm" role="group" aria-label="Download results">
          <span className="text-ink-muted">Download (CSV, opens in Excel):</span>
          <button type="button" className="btn-secondary btn-sm" onClick={() => exportRows(() => true, 'all')}>All ({executions.length})</button>
          <button type="button" className="btn-secondary btn-sm" disabled={run.passedCount + run.healedCount === 0}
                  onClick={() => exportRows(passedOrHealed, 'passed')}>Passed ({executions.filter(passedOrHealed).length})</button>
          <button type="button" className="btn-secondary btn-sm" disabled={run.applicationFailureCount === 0}
                  onClick={() => exportRows(e => belongsTo(e, 'application'), 'failed')}>Failing tests behind the bugs ({executions.filter(e => belongsTo(e, 'application')).length})</button>
          <button type="button" className="btn-secondary btn-sm" disabled={couldNotRun + run.skippedCount + run.blockedCount === 0}
                  onClick={() => exportRows(notRunOrCouldNot, 'not-run')}>Not run or could not run ({executions.filter(notRunOrCouldNot).length})</button>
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
                  <StatusBadge status={execution.status} />
                  {VERDICT_OF[execution.status] === 'failed' && execution.failureKind && execution.failureKind !== 'application' && (
                    <div className="mt-1 text-xs text-warn" title={KIND_HINT[execution.failureKind]}>{KIND_LABEL[execution.failureKind]}</div>
                  )}
                  {execution.defectId && (
                    <Link to={`/defects?id=${execution.defectId}`} className="mt-1 block text-xs text-bad hover:underline"
                          title={execution.defectTitle ?? undefined}>bug</Link>
                  )}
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
