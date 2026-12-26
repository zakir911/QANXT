import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../api/client';
import { Permissions, useAuth } from '../lib/auth';
import { useProject } from '../lib/project';
import { Card, EmptyState, ErrorNotice, FilterNote, Metric, PageHeader, Spinner, StatusBadge, TestingTypeTag, useMetricFilter, type TestingType } from '../components/ui';
import { categoryLabel } from '../lib/quality';
import { FailureReport } from '../components/FailureReport';

interface DefectSummary {
  id: string; reference: string; title: string; severity: string; status: string; category?: string | null;
  affectedTestCount: number; occurrenceCount: number; firstSeenAt?: string | null; lastSeenAt?: string | null;
  applicationFormId?: string | null; regressionTestCaseId?: string | null;
  externalKey?: string | null; externalUrl?: string | null;
  testingType?: TestingType | null;
}

interface IntegrationRow { id: string; kind: string; name: string; isEnabled: boolean }

interface DefectDetail {
  summary: DefectSummary; description: string; stepsToReproduce: string; expectedBehaviour: string; actualBehaviour: string;
  affectedTests: { testCaseId: string; reference: string; name: string; failureId: string; executionId: string; at: string }[];
  /** Whether its retest allows resolving it, and why. */
  retest?: string | null;
}

/**
 * SAN-004: a defect a person found, with the steps its retest repeats. The server refuses one
 * without steps and an expected result, so the form does too.
 */
export function ReportDefectCard({ projectId, onReported }: { projectId: string; onReported: (id: string) => void }) {
  const [title, setTitle] = useState('');
  const [steps, setSteps] = useState('');
  const [expected, setExpected] = useState('');
  const [actual, setActual] = useState('');
  const [error, setError] = useState<unknown>(null);
  const report = useMutation({
    mutationFn: () => apiRequest<DefectDetail>('/api/v1/defects', {
      method: 'POST',
      body: { projectId, title: title.trim(), stepsToReproduce: steps.trim(), expectedBehaviour: expected.trim(), actualBehaviour: actual.trim() }
    }),
    onSuccess: made => { setTitle(''); setSteps(''); setExpected(''); setActual(''); setError(null); onReported(made.summary.id); },
    onError: setError
  });
  const ready = title.trim() && steps.trim() && expected.trim();
  return (
    <Card title="Report a defect found by hand" description="Its steps and expected result become a retest a person repeats; the defect can be resolved once that retest passes.">
      {error ? <ErrorNotice error={error} /> : null}
      <div className="grid gap-2 md:grid-cols-2">
        <input className="input md:col-span-2" aria-label="Defect title" placeholder="What is wrong" value={title} onChange={e => setTitle(e.target.value)} />
        <textarea className="input" rows={3} aria-label="Steps to reproduce" placeholder="Steps to reproduce" value={steps} onChange={e => setSteps(e.target.value)} />
        <textarea className="input" rows={3} aria-label="Expected result" placeholder="What should happen" value={expected} onChange={e => setExpected(e.target.value)} />
        <textarea className="input md:col-span-2" rows={2} aria-label="What happened" placeholder="What happened instead" value={actual} onChange={e => setActual(e.target.value)} />
      </div>
      <button type="button" className="btn-primary btn-sm mt-2" disabled={!ready || report.isPending} onClick={() => report.mutate()}>Report defect</button>
    </Card>
  );
}

/**
 * Defects, one per underlying problem.
 *
 * Failures that share a symptom and a place are proposed as one defect, with every affected
 * test listed under it. A proposal is not a finding until a person confirms it; a confirmed
 * defect can become a permanent regression test.
 */
type DefectGroup = 'proposed' | 'confirmed' | 'resolved' | 'dismissed';
const GROUP_LABEL: Record<DefectGroup, string> = { proposed: 'Needs review', confirmed: 'Confirmed', resolved: 'Resolved', dismissed: 'Rejected or duplicate' };
const GROUP_OF: Record<string, DefectGroup | undefined> = {
  proposed: 'proposed', open: 'confirmed', triaged: 'confirmed', inProgress: 'confirmed', resolved: 'resolved', rejected: 'dismissed', duplicate: 'dismissed'
};

export default function DefectsPage() {
  /** Which affected test's full failure report is open, if any. */
  const [openReport, setOpenReport] = useState<string | null>(null);
  const { can } = useAuth();
  const { projectId } = useProject();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('');
  const group = useMetricFilter<DefectGroup>();
  // A run's failed test links here with ?id=, so the bug it was filed under opens directly.
  const [searchParams] = useSearchParams();
  const [open, setOpen] = useState<string | null>(searchParams.get('id'));
  const [error, setError] = useState<unknown>(null);

  const { data: defects = [], isLoading } = useQuery({
    // All of them, filtered here: the tiles count every status, so they need every defect.
    queryKey: ['defects', projectId],
    queryFn: () => apiRequest<DefectSummary[]>(`/api/v1/defects?projectId=${projectId}`),
    enabled: Boolean(projectId)
  });
  const { data: detail } = useQuery({
    queryKey: ['defect', open],
    queryFn: () => apiRequest<DefectDetail>(`/api/v1/defects/${open}`),
    enabled: Boolean(open)
  });

  const refresh = async () => {
    setError(null);
    await queryClient.invalidateQueries({ queryKey: ['defects'] });
    await queryClient.invalidateQueries({ queryKey: ['defect'] });
  };
  const setDefectStatus = useMutation({
    mutationFn: ({ id, next }: { id: string; next: string }) => apiRequest(`/api/v1/defects/${id}/status`, { method: 'POST', body: { status: next } }),
    onSuccess: refresh, onError: setError
  });
  // Trackers a confirmed defect can be sent to. Only Jira and Azure DevOps take defects; the
  // other kinds receive notifications.
  const { data: trackers = [] } = useQuery({
    queryKey: ['integrations', projectId],
    queryFn: () => apiRequest<IntegrationRow[]>(`/api/v1/integrations?projectId=${projectId}`),
    enabled: Boolean(projectId) && can(Permissions.defectWrite),
    select: rows => rows.filter(r => r.isEnabled && ['jira', 'azureDevOps'].includes(r.kind))
  });
  const exportDefect = useMutation({
    mutationFn: ({ id, integrationId, update = false }: { id: string; integrationId: string; update?: boolean }) =>
      apiRequest(`/api/v1/defects/${id}/export`, { method: 'POST', body: { integrationId, update } }),
    onSuccess: refresh, onError: setError
  });
  const regression = useMutation({
    mutationFn: (id: string) => apiRequest<{ testCaseId: string }>(`/api/v1/defects/${id}/regression-test`, { method: 'POST' }),
    onSuccess: refresh, onError: setError
  });

  if (!projectId) return <EmptyState title="Choose a project" description="Defects belong to a project" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Defects"
        description="One defect per underlying problem, however many tests found it. Proposed until a person confirms it."
        actions={
          <select className="input" aria-label="Filter by status" value={status} onChange={e => { setStatus(e.target.value); group.set(null); }}>
            <option value="">All statuses</option>
            {['proposed', 'open', 'triaged', 'inProgress', 'resolved', 'rejected', 'duplicate'].map(s => <option key={s} value={s}>{s === 'open' ? 'Confirmed (open)' : s === 'inProgress' ? 'In progress' : s[0]!.toUpperCase() + s.slice(1)}</option>)}
          </select>
        }
      />
      {error ? <ErrorNotice error={error} /> : null}
      {can(Permissions.defectWrite) ? <ReportDefectCard projectId={projectId} onReported={id => { void refresh(); setOpen(id); }} /> : null}
      {isLoading ? <Spinner label="Loading defects" /> : null}
      {!isLoading && defects.length === 0 ? <EmptyState title="No defects" description="A failing test that shows an application problem proposes one here" /> : null}

      {defects.length > 0 ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <Metric label="Defects" value={defects.length} onClick={() => { group.set(null); setStatus(''); }} active={group.filter === null && !status} />
          {(['proposed', 'confirmed', 'resolved', 'dismissed'] as DefectGroup[]).map(key => (
            <Metric key={key} label={GROUP_LABEL[key]} value={defects.filter(d => GROUP_OF[d.status] === key).length}
                    tone={key === 'proposed' ? 'warn' : key === 'confirmed' ? 'bad' : key === 'resolved' ? 'good' : 'neutral'}
                    onClick={() => { group.toggle(key); setStatus(''); }} active={group.is(key)} />
          ))}
        </div>
      ) : null}
      <FilterNote label={group.filter ? GROUP_LABEL[group.filter] : null} onClear={() => group.set(null)} />

      {defects.length > 0 ? (
        <Card>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Defect</th><th>Severity</th><th>Status</th><th>Type of testing</th><th>Affected tests</th><th>Occurrences</th><th>Actions</th></tr></thead>
              <tbody>
                {defects.filter(d => (group.filter === null || GROUP_OF[d.status] === group.filter) && (!status || d.status === status)).map(d => (
                  <tr key={d.id}>
                    <td>
                      <button type="button" className="text-left text-brand underline" aria-expanded={open === d.id} onClick={() => setOpen(open === d.id ? null : d.id)}>
                        {d.reference}: {d.title}
                      </button>
                    </td>
                    <td><StatusBadge status={d.severity === 'major' ? 'high' : d.severity === 'blocker' ? 'critical' : d.severity} title={d.severity} /></td>
                    <td><StatusBadge status={d.status === 'open' ? 'confirmed' : d.status} title={d.status} /></td>
                    <td className="text-xs">{d.testingType ? <TestingTypeTag type={d.testingType} /> : d.category ? categoryLabel(d.category) : '—'}</td>
                    <td>{d.affectedTestCount}</td>
                    <td>{d.occurrenceCount}</td>
                    <td><div className="flex max-w-md flex-wrap gap-1">
                      {can(Permissions.defectWrite) && d.status === 'proposed' ? (
                        <>
                          <button type="button" className="btn-secondary btn-sm" onClick={() => setDefectStatus.mutate({ id: d.id, next: 'Open' })}>Confirm</button>
                          <button type="button" className="btn-secondary btn-sm" onClick={() => setDefectStatus.mutate({ id: d.id, next: 'Rejected' })}>Reject</button>
                        </>
                      ) : null}
                      {can(Permissions.defectWrite) && ['open', 'triaged', 'inProgress'].includes(d.status) ? (
                        // The server decides: it refuses until the retest passed, and the refusal says why.
                        <button type="button" className="btn-secondary btn-sm" onClick={() => setDefectStatus.mutate({ id: d.id, next: 'Resolved' })}>Resolve</button>
                      ) : null}
                      {can(Permissions.testWrite) && !['proposed', 'rejected', 'duplicate'].includes(d.status) ? (
                        d.regressionTestCaseId
                          ? <Link className="btn-secondary btn-sm" to={`/tests/${d.regressionTestCaseId}`}>Regression test</Link>
                          : <button type="button" className="btn-secondary btn-sm" onClick={() => regression.mutate(d.id)}>Make regression test</button>
                      ) : null}
                      {d.externalKey ? (<>
                        {d.externalUrl
                          ? <a className="btn-secondary btn-sm" href={d.externalUrl} target="_blank" rel="noreferrer" title="Open it in the tracker">In tracker: {d.externalKey}</a>
                          : <span className="text-xs">{d.externalKey}</span>}
                        {can(Permissions.defectWrite) && trackers.map(t => (
                          <button key={t.id} type="button" className="btn-secondary btn-sm" disabled={exportDefect.isPending}
                                  title={`Add a comment to ${d.externalKey} with this defect's current state`}
                                  onClick={() => exportDefect.mutate({ id: d.id, integrationId: t.id, update: true })}>Update in {t.name}</button>
                        ))}
                      </>) : can(Permissions.defectWrite) && !['proposed', 'rejected', 'duplicate'].includes(d.status) ? trackers.map(t => (
                        <button key={t.id} type="button" className="btn-secondary btn-sm" disabled={exportDefect.isPending}
                                onClick={() => exportDefect.mutate({ id: d.id, integrationId: t.id })}>Send to {t.name}</button>
                      )) : null}
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      {open && detail ? (
        <Card title={`${detail.summary.reference}: ${detail.summary.title}`} description={detail.description}>
          {detail.summary.testingType && <div className="mb-3"><TestingTypeTag type={detail.summary.testingType} /></div>}
          <div className="grid gap-4 md:grid-cols-2 text-sm">
            <div><h3 className="label">Expected</h3><p>{detail.expectedBehaviour}</p></div>
            <div><h3 className="label">Actual</h3><p className="whitespace-pre-wrap">{detail.actualBehaviour}</p></div>
            <div className="md:col-span-2"><h3 className="label">Steps to reproduce</h3><pre className="whitespace-pre-wrap text-xs">{detail.stepsToReproduce}</pre></div>
            {detail.retest ? <div className="md:col-span-2" data-testid="defect-retest"><h3 className="label">Retest</h3><p>{detail.retest}</p></div> : null}
          </div>
          <h3 className="label mt-4">Affected tests ({detail.affectedTests.length})</h3>
          <ul className="text-sm list-disc pl-5">
            {detail.affectedTests.map(t => (
              <li key={t.failureId}>
                <Link className="text-brand underline" to={`/tests/${t.testCaseId}`}>{t.reference}</Link> {t.name}
                {' — '}<Link className="text-brand underline" to={`/executions/${t.executionId}`}>evidence</Link>
                {' · '}
                {/* The full failure report. The endpoint behind it has always returned
                    expected against actual, the error, the steps that reproduce it and the
                    logs, and no screen reached it — so a developer handed "TC-0970 failed"
                    had to open the execution and read a trace to learn what the product
                    already knew. */}
                <button type="button" className="text-brand underline"
                        aria-expanded={openReport === t.failureId}
                        onClick={() => setOpenReport(openReport === t.failureId ? null : t.failureId)}>
                  {openReport === t.failureId ? 'hide the report' : 'full report'}
                </button>
              </li>
            ))}
          </ul>
          {openReport && (
            <div className="mt-4">
              <FailureReport failureId={openReport} />
            </div>
          )}
        </Card>
      ) : null}
    </div>
  );
}
