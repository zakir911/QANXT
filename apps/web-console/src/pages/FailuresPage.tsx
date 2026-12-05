import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { apiRequest } from '../api/client';
import { useProject } from '../lib/project';
import { Card, EmptyState, ErrorNotice, FilterNote, PageHeader, StatusBadge, useMetricFilter} from '../components/ui';
import { formatPercent, formatRelative } from '../lib/format';
import { SkeletonTable } from '../components/feedback';

interface DashboardView {
  summary: { failed: number; newFailures: number; failureRatePercent: number };
  topFailingTests: {
    testCaseId: string; reference: string; name: string; failureCount: number;
    executionCount: number; lastMessage?: string; category?: string; lastFailedAt?: string;
  }[];
  failureCategories: { category: string; count: number }[];
}

/**
 * Failures grouped by what they are, rather than a flat log.
 *
 * The category is what decides who should look at a failure, so it leads: an application
 * defect goes to the developers, a locator change goes to whoever maintains the test, and
 * an environment problem goes to whoever runs the environment.
 */
export default function FailuresPage() {
  const category = useMetricFilter<string>();
  const { projectId, project } = useProject();

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['dashboard', projectId, 'failures'],
    enabled: Boolean(projectId),
    queryFn: () => apiRequest<DashboardView>(
      `/api/v1/dashboard?windowDays=30&projectId=${projectId}`)
  });

  if (isLoading) return (
    <>
      <PageHeader title="Failures" description="What kind of problem each failure actually is" />
      <SkeletonTable rows={6} columns={5} label="Loading failures" />
    </>
  );
  if (error) return <ErrorNotice error={error} onRetry={() => void refetch()} />;
  if (!data) return null;

  return (
    <>
      <PageHeader
        title="Failures"
        description={`${project?.name ?? 'All projects'} · the last 30 days`}
      />

      {data.topFailingTests.length === 0 ? (
        <Card>
          <EmptyState
            title="Nothing is failing"
            description="No test has failed in the last 30 days. When one does, it appears here classified by what actually went wrong, with the evidence attached."
          />
        </Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3 mb-4">
            <Card title="Failure rate">
              <p className="text-display font-semibold text-bad tabular-nums">
                {formatPercent(data.summary.failureRatePercent)}
              </p>
            </Card>
            <Card title="Failed executions">
              <p className="text-display font-semibold tabular-nums">{data.summary.failed}</p>
            </Card>
            <Card title="New failures">
              <p className="text-display font-semibold text-warn tabular-nums">{data.summary.newFailures}</p>
              <p className="mt-1 text-xs text-ink-muted">
                These correlate with the most recent change and are worth looking at first.
              </p>
            </Card>
          </div>

          <Card title="By category" className="mb-4"
                description="What kind of problem each failure actually is, which decides who should look at it">
            <ul className="flex flex-wrap gap-2">
              {data.failureCategories.map(entry => (
                <li key={entry.category}>
                  {/* A category is a filter: pressing it lists only that kind of failure. */}
                  <button type="button" onClick={() => category.toggle(entry.category)} aria-pressed={category.is(entry.category)}
                          title={category.is(entry.category) ? 'Show every category' : `Show only ${entry.category}`}
                          className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 hover:border-brand ${category.is(entry.category) ? 'border-brand ring-2 ring-brand/30' : 'border-line'}`}>
                    <StatusBadge status={entry.category} />
                    <span className="text-sm font-semibold tabular-nums">{entry.count}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Card>

          <FilterNote label={category.filter} onClear={() => category.set(null)} />
          <Card title="Most frequent failures">
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr><th>Test</th><th>Category</th><th>Occurrences</th><th>Last seen</th><th>Message</th></tr>
                </thead>
                <tbody>
                  {data.topFailingTests.filter(test => category.filter === null || test.category === category.filter).map(test => (
                    <tr key={test.testCaseId}>
                      <td>
                        <Link to={`/tests/${test.testCaseId}`} className="font-medium text-brand hover:underline">
                          {test.reference} {test.name}
                        </Link>
                      </td>
                      <td>{test.category ? <StatusBadge status={test.category} /> : '—'}</td>
                      <td className="tabular-nums">{test.failureCount}</td>
                      <td className="text-xs text-ink-muted whitespace-nowrap">{formatRelative(test.lastFailedAt)}</td>
                      <td className="text-xs text-ink-muted max-w-md"><span className="line-clamp-2">{test.lastMessage ?? '—'}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </>
  );
}
