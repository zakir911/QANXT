import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiBlobUrl, apiRequest } from '../api/client';
import { Permissions, useAuth } from '../lib/auth';
import { useProject } from '../lib/project';
import { Card, EmptyState, ErrorNotice, Metric, PageHeader, StatusBadge } from '../components/ui';
import { formatRelative } from '../lib/format';
import { SkeletonTable } from '../components/feedback';

export interface VisualBaseline {
  id: string; projectId: string; testCaseId: string; testCaseName: string; name: string;
  browser: string; viewportWidth: number; viewportHeight: number; width: number; height: number;
  approved: boolean; approvedByUserId?: string; approvedAt?: string; sourceTestRunId?: string; updatedAt?: string;
}

/**
 * The appearances visual checks are held to, and the decision that makes each one agreed.
 *
 * The first capture of a page becomes its baseline because there was nothing to compare with.
 * Until a person approves it, a match only says the page has not changed since then, and runs
 * report it as "matches an unapproved baseline". Approving says it looks the way it should.
 */
export default function VisualBaselinesPage() {
  const { can } = useAuth();
  const { projectId } = useProject();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<'' | 'waiting' | 'approved'>('waiting');
  const [error, setError] = useState<unknown>(null);

  const { data: baselines = [], isLoading } = useQuery({
    queryKey: ['visual-baselines', projectId],
    enabled: Boolean(projectId),
    queryFn: () => apiRequest<VisualBaseline[]>(`/api/v1/visualbaselines?projectId=${projectId}`)
  });

  const approve = useMutation({
    mutationFn: (id: string) => apiRequest(`/api/v1/visualbaselines/${id}/approve`, { method: 'POST' }),
    onSuccess: async () => {
      setError(null);
      await queryClient.invalidateQueries({ queryKey: ['visual-baselines'] });
    },
    onError: setError
  });

  const header = (
    <PageHeader
      title="Visual baselines"
      description="How each checked page is meant to look. A baseline nobody approved records what the page first looked like, not what anyone agreed to."
    />
  );
  if (isLoading) return <>{header}<SkeletonTable rows={4} columns={3} label="Loading visual baselines" /></>;

  const waiting = baselines.filter(b => !b.approved);
  const shown = baselines.filter(b => filter === '' || (filter === 'waiting' ? !b.approved : b.approved));

  return (
    <>
      {header}
      {error !== null && <div className="mb-4"><ErrorNotice error={error} /></div>}

      {baselines.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-3 mb-4">
          <Metric label="Baselines" value={baselines.length} onClick={() => setFilter('')} active={filter === ''} />
          <Metric label="Waiting for approval" value={waiting.length} tone="warn"
                  onClick={() => setFilter('waiting')} active={filter === 'waiting'} />
          <Metric label="Approved" value={baselines.length - waiting.length} tone="good"
                  onClick={() => setFilter('approved')} active={filter === 'approved'} />
        </div>
      )}

      {shown.length === 0 ? (
        <Card>
          <EmptyState
            title={baselines.length === 0 ? 'No visual baselines yet' : 'Nothing here'}
            description={baselines.length === 0
              ? 'A visual check stores its first capture as a baseline. They appear here for approval.'
              : 'No baseline matches this filter.'}
          />
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {shown.map(baseline => (
            <Card
              key={baseline.id}
              title={baseline.testCaseName}
              description={`${baseline.name} · ${baseline.viewportWidth}×${baseline.viewportHeight} · ${baseline.browser}`}
              actions={<StatusBadge status={baseline.approved ? 'approved' : 'proposed'} />}
            >
              <BaselineImage id={baseline.id} alt={`Baseline ${baseline.name} of ${baseline.testCaseName}`} />
              <dl className="space-y-1.5 text-xs mt-3">
                {baseline.updatedAt && <div className="kv"><dt>Captured</dt><dd>{formatRelative(baseline.updatedAt)}</dd></div>}
                {baseline.approvedAt && <div className="kv"><dt>Approved</dt><dd>{formatRelative(baseline.approvedAt)}</dd></div>}
              </dl>
              {!baseline.approved && can(Permissions.testWrite) && (
                <div className="pt-3">
                  <button type="button" className="btn-primary btn-sm" disabled={approve.isPending}
                          onClick={() => approve.mutate(baseline.id)}>
                    Approve this appearance
                  </button>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}

function BaselineImage({ id, alt }: { id: string; alt: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current: string | null = null;
    let cancelled = false;
    apiBlobUrl(`/api/v1/visualbaselines/${id}/image`)
      .then(made => { if (cancelled) URL.revokeObjectURL(made); else { current = made; setUrl(made); } })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; if (current) URL.revokeObjectURL(current); };
  }, [id]);
  if (failed) return <p className="text-sm text-bad">The image could not be loaded.</p>;
  if (!url) return <div className="h-40 rounded-lg bg-surface-sunken" aria-label="Loading image" />;
  return <img src={url} alt={alt} className="w-full rounded-lg border border-line" />;
}
