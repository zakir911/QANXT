import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { apiRequest } from '../api/client';
import { useProject } from '../lib/project';
import { Card, EmptyState, ErrorNotice, FilterNote, Metric, PageHeader, StatusBadge, useMetricFilter} from '../components/ui';
import { formatDuration, formatRelative, formatPercent } from '../lib/format';
import { SkeletonTable } from '../components/feedback';

interface TestRunSummary {
  id: string; projectId: string; name: string; status: string; trigger: string; browser: string;
  createdAt: string; startedAt?: string; completedAt?: string; durationMs: number;
  totalCount: number; passedCount: number; failedCount: number; skippedCount: number;
  blockedCount: number; healedCount: number; flakyCount: number;
  qualityGatePassed?: boolean; ciBuildId?: string; ciBranch?: string;
  applicationFailureCount: number; testProblemCount: number; environmentProblemCount: number; bugCount: number;
  reviewCount?: number;
}

type RunState = 'inProgress' | 'passed' | 'failed' | 'other';
/**
 * These tiles count RUNS. The Results column counts the tests inside a run, and both used
 * the bare words "passed" and "failed": a screen with one cancelled run showed "Passed 0"
 * and "Failed 0" immediately above a row reading "348 passed · 57 failed". Same words,
 * different nouns, eighty pixels apart.
 */
const RUN_STATE_LABEL: Record<RunState, string> = { inProgress: 'Runs in progress', passed: 'Runs passed', failed: 'Runs failed', other: 'Runs cancelled or blocked' };
const stateOf = (status: string): RunState =>
  status === 'queued' || status === 'running' ? 'inProgress' : status === 'passed' ? 'passed' : status === 'failed' || status === 'error' ? 'failed' : 'other';

export default function TestRunsPage() {
  const { projectId } = useProject();
  const state = useMetricFilter<RunState>();

  const { data: runs = [], isLoading, error, refetch } = useQuery({
    queryKey: ['testruns', projectId],
    enabled: Boolean(projectId),
    queryFn: () => apiRequest<TestRunSummary[]>(
      `/api/v1/testruns?limit=30&projectId=${projectId}`),
    refetchInterval: query => {
      const rows = query.state.data as TestRunSummary[] | undefined;
      return rows?.some(r => r.status === 'queued' || r.status === 'running') ? 3000 : 20_000;
    }
  });

  if (isLoading) return (
    <>
      <PageHeader title="Test runs" description="Every execution, its evidence and its quality gate" />
      <SkeletonTable rows={5} columns={7} label="Loading test runs" />
    </>
  );
  if (error) return <ErrorNotice error={error} onRetry={() => void refetch()} />;

  return (
    <>
      <PageHeader
        title="Test runs"
        description="Every execution, its evidence and its quality gate"
        actions={<Link to="/testing#step-4" className="btn-secondary">Start a run from Testing</Link>}
      />

      {/* "Runs" is the whole and the four beside it are its parts, so it gets the width of
          two. Five tiles of equal size said they were five peers, and a reader had to add
          four numbers to notice the first one already held their sum. */}
      {runs.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6 mb-4">
          <div className="lg:col-span-2">
            <Metric label="Runs" value={runs.length} onClick={() => state.set(null)} active={state.filter === null} />
          </div>
          {(['inProgress', 'passed', 'failed', 'other'] as RunState[]).map(key => (
            <Metric key={key} label={RUN_STATE_LABEL[key]} value={runs.filter(r => stateOf(r.status) === key).length}
                    tone={key === 'passed' ? 'good' : key === 'failed' ? 'bad' : key === 'inProgress' ? 'info' : 'neutral'}
                    onClick={() => state.toggle(key)} active={state.is(key)} />
          ))}
        </div>
      )}
      <FilterNote label={state.filter === null ? null : RUN_STATE_LABEL[state.filter]} onClear={() => state.set(null)} />

      {runs.length === 0 ? (
        <Card>
          <EmptyState
            title="No runs yet"
            description="Generate the tests and run them from the Testing page. Each run captures screenshots, a trace, network and console output for every execution."
            action={<Link to="/testing" className="btn-primary">Go to Testing</Link>}
          />
        </Card>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Run</th><th>Status</th><th>Results</th><th>Bugs</th><th>Pass rate</th>
                <th>Gate</th><th>Duration</th><th>Started</th>
              </tr>
            </thead>
            <tbody>
              {runs.filter(run => state.filter === null || stateOf(run.status) === state.filter).map(run => {
                // Tests that could not run say nothing about the application and stay out of the rate.
                const verdicts = run.passedCount + run.applicationFailureCount + run.healedCount;
                const passRate = verdicts === 0 ? null : (run.passedCount + run.healedCount) * 100 / verdicts;
                return (
                  <tr key={run.id}>
                    <td>
                      <Link to={`/runs/${run.id}`} className="font-medium text-brand hover:underline">
                        {run.name}
                      </Link>
                      <div className="text-xs text-ink-subtle mt-0.5">
                        {run.browser} · {run.trigger}
                        {run.ciBranch && ` · ${run.ciBranch}`}
                        {run.ciBuildId && ` · build ${run.ciBuildId}`}
                      </div>
                    </td>
                    <td><StatusBadge status={run.status} /></td>
                    <td className="text-xs tabular-nums whitespace-nowrap">
                      <span className="text-good">{run.passedCount} passed</span>
                      {run.bugCount > 0 && <span className="text-bad"> · {run.bugCount} {run.bugCount === 1 ? 'bug' : 'bugs'}</span>}
                      {(run.reviewCount ?? 0) > 0 && (
                        <span className="text-warn" title="Failed, but the evidence does not say whose fault it is. Open the run and decide.">
                          {' · '}{run.reviewCount} {run.reviewCount === 1 ? 'needs' : 'need'} a look
                        </span>
                      )}
                      {run.healedCount > 0 && <span className="text-info"> · {run.healedCount} healed</span>}
                      {run.testProblemCount + run.environmentProblemCount + run.blockedCount > 0 && (
                        <span className="text-warn" title="Tests that could not run as written or could not reach the application. Not bugs in the application.">
                          {' · '}{run.testProblemCount + run.environmentProblemCount + run.blockedCount} could not run
                        </span>
                      )}
                    </td>
                    <td className="tabular-nums">
                      {run.bugCount > 0
                        ? <Link to={`/runs/${run.id}`} className="font-medium text-bad hover:underline">{run.bugCount}</Link>
                        : <span className="text-ink-subtle">0</span>}
                    </td>
                    <td className="tabular-nums" title={passRate === null ? undefined : `${run.passedCount + run.healedCount} of ${verdicts} that ran`}>
                      {passRate === null ? '—' : formatPercent(passRate)}
                      {passRate !== null && <div className="text-xs text-ink-subtle">{run.passedCount + run.healedCount} of {verdicts}</div>}
                    </td>
                    <td>
                      {run.qualityGatePassed === undefined || run.qualityGatePassed === null
                        ? <span className="text-xs text-ink-subtle">—</span>
                        : run.qualityGatePassed
                          ? <span className="badge bg-good-light text-good">passed</span>
                          : <span className="badge bg-bad-light text-bad">failed</span>}
                    </td>
                    <td className="tabular-nums text-xs">{run.durationMs > 0 ? formatDuration(run.durationMs) : '—'}</td>
                    <td className="text-xs text-ink-muted whitespace-nowrap">
                      {formatRelative(run.startedAt ?? run.createdAt)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
