import { useQuery } from '@tanstack/react-query';
import { apiRequest } from '../api/client';
import { Card, ErrorNotice, StatusBadge } from './ui';
import { SkeletonText } from './feedback';
import { formatDateTime, plural } from '../lib/format';

/**
 * Everything the product recorded about one failure, in the order somebody debugging reads it.
 *
 * `/api/v1/failures/{id}/report` has existed and returned all of this — expected against
 * actual, the error and its stack, steps that reproduce it, the API calls the page made, the
 * console and network logs, the artifacts, the browser and viewport it happened in — and no
 * screen in the console reached it. A developer handed "TC-0970 failed" had to open the
 * execution, find the right action and read the trace to learn what the product already knew.
 *
 * Expected and actual lead, because that is the question. The logs follow, because they are
 * the answer to "why" and nobody wants them first.
 */

interface Report {
  failureId: string; testReference: string; testName: string;
  applicationName: string; pageUrl?: string | null; formName?: string | null; field?: string | null;
  severity: string; priority: string;
  expected: string; actual: string; error: string; stackTrace?: string | null;
  url?: string | null; browser: string; browserVersion?: string | null; viewport?: string | null;
  at: string; environment?: string | null;
  apiExchanges: unknown[]; consoleLogs: unknown[]; networkLogs: unknown[]; artifacts: unknown[];
  reproductionSteps: string[];
  failureCategory: string; diagnosisSummary?: string | null;
}

export function FailureReport({ failureId }: { failureId: string }) {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['failure-report', failureId],
    queryFn: () => apiRequest<Report>(`/api/v1/failures/${failureId}/report`)
  });

  if (isLoading) return <Card title="Failure report"><SkeletonText lines={6} /></Card>;
  if (error) return <ErrorNotice error={error} onRetry={() => void refetch()} />;
  if (!data) return null;

  return (
    <Card
      title={`${data.testReference} · ${data.testName}`}
      description={`${data.applicationName}${data.formName ? ` · ${data.formName}` : ''}${data.field ? ` · ${data.field}` : ''}`}
      actions={<StatusBadge status={data.failureCategory} />}
    >
      {data.diagnosisSummary && (
        <p className="mb-4 rounded border border-line bg-surface-sunken px-3 py-2 text-sm text-ink">
          {data.diagnosisSummary}
        </p>
      )}

      {/* The question first. */}
      <div className="grid gap-4 text-sm md:grid-cols-2">
        <div>
          <h4 className="label">Expected</h4>
          <p className="whitespace-pre-wrap">{data.expected}</p>
        </div>
        <div>
          <h4 className="label">Actual</h4>
          <p className="whitespace-pre-wrap">{data.actual}</p>
        </div>
      </div>

      {data.error && (
        <div className="mt-4">
          <h4 className="label">Error</h4>
          <pre className="overflow-x-auto rounded bg-surface-sunken p-3 text-xs">{data.error}</pre>
        </div>
      )}

      {data.reproductionSteps.length > 0 && (
        <div className="mt-4">
          <h4 className="label">Steps that reproduce it</h4>
          <ol className="list-decimal space-y-0.5 pl-5 text-sm">
            {data.reproductionSteps.map((step, i) => <li key={i}>{step}</li>)}
          </ol>
        </div>
      )}

      {/* Where it happened, so a developer can tell "only on this browser" from "always". */}
      <dl className="kv mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div><dt>When</dt><dd>{formatDateTime(data.at)}</dd></div>
        <div><dt>Browser</dt><dd>{data.browser}{data.browserVersion ? ` ${data.browserVersion}` : ''}</dd></div>
        {data.viewport && <div><dt>Viewport</dt><dd className="font-mono text-xs">{data.viewport}</dd></div>}
        {data.environment && <div><dt>Environment</dt><dd>{data.environment}</dd></div>}
        {data.url && <div className="sm:col-span-2 lg:col-span-4"><dt>Address</dt>
          <dd className="break-all font-mono text-xs">{data.url}</dd></div>}
      </dl>

      {/* The evidence behind it, counted so nobody expands an empty section. */}
      <p className="mt-4 text-xs text-ink-muted">
        {[
          plural(data.apiExchanges.length, 'API exchange'),
          plural(data.consoleLogs.length, 'console message'),
          plural(data.networkLogs.length, 'network call'),
          plural(data.artifacts.length, 'artifact')
        ].join(' · ')}
      </p>

      {data.stackTrace && (
        <details className="mt-3">
          <summary className="cursor-pointer text-xs text-ink-muted hover:text-brand">Stack trace</summary>
          <pre className="mt-2 max-h-72 overflow-auto rounded bg-surface-sunken p-3 text-xs">{data.stackTrace}</pre>
        </details>
      )}
    </Card>
  );
}
