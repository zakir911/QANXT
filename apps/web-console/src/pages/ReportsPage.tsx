import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { FileDown, FileText, ShieldCheck, Gauge } from 'lucide-react';
import { apiRequest } from '../api/client';
import { useProject } from '../lib/project';
import { Card, EmptyState, ErrorNotice, PageHeader } from '../components/ui';
import { BugReportDownloads } from '../components/BugReportDownloads';
import { SkeletonTable } from '../components/feedback';
import { formatRelative, plural } from '../lib/format';

/**
 * Everything the product will hand you as a file, in one place.
 *
 * The exports existed and were scattered: a run's bug report lived on that run's page, the
 * verification report on the verification page, and nothing said which of the four things a
 * QA lead is asked for at the end of a release actually exists yet.
 *
 * So this page says both. What can be downloaded is listed with its formats. What cannot —
 * coverage and security, which the product measures and does not yet export — is named as
 * not available rather than left out, because a reports page that silently omits two of the
 * four reads as though they were never asked for.
 */

interface Run {
  id: string; name: string; status: string; completedAt?: string;
  totalCount: number; passedCount: number; failedCount: number;
}

export default function ReportsPage() {
  const { projectId, project } = useProject();

  const { data: runs = [], isLoading, error, refetch } = useQuery({
    queryKey: ['testruns', projectId, 'reports'],
    enabled: Boolean(projectId),
    queryFn: () => apiRequest<Run[]>(`/api/v1/testruns?projectId=${projectId}`)
  });

  if (!projectId) {
    return (
      <>
        <PageHeader title="Reports" description="What this project will hand you as a file" />
        <Card><EmptyState title="Choose a project"
                          description="Reports are produced per project, from its runs and its records." /></Card>
      </>
    );
  }
  if (isLoading) return (
    <>
      <PageHeader title="Reports" description="What this project will hand you as a file" />
      <SkeletonTable rows={4} columns={4} label="Loading reports" />
    </>
  );
  if (error) return <ErrorNotice error={error} onRetry={() => void refetch()} />;

  // A report is produced from a run that finished. A queued or running one has nothing to give.
  const finished = runs.filter(run => run.completedAt);

  return (
    <>
      <PageHeader title="Reports" description={`${project?.name ?? 'This project'} · what it will hand you as a file`} />

      <Card
        title="Bug reports"
        description="One per finished run: every failure with its evidence, ready to hand to developers"
        className="mb-4"
      >
        {finished.length === 0 ? (
          <EmptyState
            title="No finished run yet"
            description="A bug report is produced from a run that completed. Start one from Testing and it appears here."
            action={<Link to="/testing#step-4" className="btn-primary">Go to Testing</Link>}
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Run</th><th>Result</th><th>Finished</th><th>Download</th></tr></thead>
              <tbody>
                {finished.map(run => (
                  <tr key={run.id}>
                    <td>
                      <Link to={`/runs/${run.id}`} className="font-medium text-brand hover:underline">{run.name}</Link>
                    </td>
                    <td className="text-xs">
                      <span className="text-good">{plural(run.passedCount, 'passed', 'passed')}</span>
                      {run.failedCount > 0 && <span className="text-bad"> · {run.failedCount} failed</span>}
                    </td>
                    <td className="text-xs text-ink-muted">{formatRelative(run.completedAt)}</td>
                    <td><BugReportDownloads runId={run.id} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-3 items-start">
        <Card title="Verification report" description="The product's own golden-run record">
          <p className="text-sm text-ink-muted">
            What the golden suite found the last time it ran, check by check.
          </p>
          <Link to="/verification" className="btn-secondary mt-3 inline-flex">
            <FileText size={16} strokeWidth={1.5} aria-hidden /> Open the record
          </Link>
        </Card>

        {/*
          * Named, not omitted. The product measures both of these and cannot yet hand either
          * over as a file. A reports page that simply left them out would read as though
          * nobody had asked, which is the opposite of true — they are the two a QA lead is
          * asked for most often at the end of a release.
          */}
        <Card title="Coverage report" description="Not available as a file yet">
          <p className="text-sm text-ink-muted">
            Coverage is measured and shown on its own page. There is no export for it, so this
            is a gap rather than something to look for elsewhere.
          </p>
          <Link to="/coverage" className="btn-secondary mt-3 inline-flex">
            <Gauge size={16} strokeWidth={1.5} aria-hidden /> See coverage on screen
          </Link>
        </Card>

        <Card title="Security report" description="Not available as a file yet">
          <p className="text-sm text-ink-muted">
            Findings, their severity and what was not scanned are on the Security page. There is
            no export for them yet.
          </p>
          <Link to="/security" className="btn-secondary mt-3 inline-flex">
            <ShieldCheck size={16} strokeWidth={1.5} aria-hidden /> See security on screen
          </Link>
        </Card>
      </div>

      <p className="mt-4 flex items-center gap-2 text-xs text-ink-subtle">
        <FileDown size={14} strokeWidth={1.5} aria-hidden />
        Bug reports download as HTML to read, JSON to process, or a zip carrying the screenshots and traces.
      </p>
    </>
  );
}
