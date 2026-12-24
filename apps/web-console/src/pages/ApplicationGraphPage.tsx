import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../api/client';
import { Card, ErrorNotice, PageHeader, StatusBadge} from '../components/ui';
import { humanize, plural } from '../lib/format';
import { useSetBreadcrumbName } from '../lib/breadcrumb';
import { SkeletonTable } from '../components/feedback';

interface GraphPage {
  id: string; route: string; title: string; normalizedUrl: string; kind: string;
  depth: number; requiresAuthentication: boolean; elementCount: number;
  httpStatus?: number; loadTimeMs: number; consoleErrorCount: number;
  parentPageId?: string; hasScreenshot: boolean; lastSeenAt: string;
  /** TSC-048: which sources found the page, comma-separated. */
  foundBy?: string;
  /** TSC-005: a person's corrections. */
  displayName?: string; removedAt?: string; removedReason?: string;
  /** TSC-050: states discovery saw the page in, one per line as "kind: what showed it". */
  observedStates?: string;
}

/** TSC-050: the stored states, read back as kind and evidence. */
export function pageStates(stored?: string): { kind: string; evidence: string }[] {
  if (!stored) return [];
  return stored.split('\n').map(line => {
    const at = line.indexOf(': ');
    return at < 0 ? null : { kind: line.slice(0, at), evidence: line.slice(at + 2) };
  }).filter((s): s is { kind: string; evidence: string } => s !== null);
}

/**
 * TSC-005: rename a page, take it off the map with a reason, or put it back. A removed page gets
 * no tests and no security scan; discovery keeps both corrections.
 */
export function PageCorrection({ applicationId, page }: { applicationId: string; page: GraphPage }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(page.displayName ?? '');
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (body: { displayName?: string; removed?: boolean; reason?: string }) =>
      apiRequest(`/api/v1/applications/${applicationId}/pages/${page.id}`, { method: 'PATCH', body }),
    onSuccess: async () => {
      setProblem(null); setReason('');
      await queryClient.invalidateQueries({ queryKey: ['graph', applicationId] });
    },
    onError: (e: unknown) => setProblem(e instanceof Error ? e.message : String(e))
  });
  return (
    <div className="mb-3 space-y-2 border-b border-line pb-3" data-testid="page-correction">
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <label className="label" htmlFor={`name-${page.id}`}>Name on the map</label>
          <input id={`name-${page.id}`} className="input" value={name} placeholder={page.title}
                 onChange={e => setName(e.target.value)} />
        </div>
        <button type="button" className="btn-secondary" disabled={save.isPending}
                onClick={() => save.mutate({ displayName: name })}>Rename</button>
      </div>
      {page.removedAt ? (
        <div className="flex items-center gap-2">
          <p className="flex-1 text-sm text-ink-muted">Removed from the map: {page.removedReason}. It gets no tests and no security scan.</p>
          <button type="button" className="btn-secondary" disabled={save.isPending}
                  onClick={() => save.mutate({ removed: false })}>Restore</button>
        </div>
      ) : (
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <label className="label" htmlFor={`reason-${page.id}`}>Why remove it</label>
            <input id={`reason-${page.id}`} className="input" value={reason}
                   placeholder="for example: retired screen, kept for old links"
                   onChange={e => setReason(e.target.value)} />
          </div>
          <button type="button" className="btn-secondary" disabled={save.isPending || reason.trim() === ''}
                  onClick={() => save.mutate({ removed: true, reason })}>Remove from map</button>
        </div>
      )}
      {problem && <p role="alert" className="text-sm text-bad">{problem}</p>}
    </div>
  );
}

/** A page only a list names, with nothing linking to it, cannot be navigated to. */
export function onlyListed(foundBy?: string): boolean {
  if (!foundBy) return false;
  const sources = foundBy.split(',').map(s => s.trim());
  return !sources.some(s => s === 'links' || s === 'start address' || s === 'another account')
    && sources.some(s => s === 'sitemap' || s === 'route list');
}

interface GraphView {
  pages: GraphPage[];
  transitions: { from: string; to: string; action: string; timesObserved: number }[];
  apiEndpoints: {
    id: string; method: string; urlTemplate: string; timesObserved: number;
    lastStatusCode?: number; averageDurationMs: number; requiresAuthentication: boolean;
    triggeredByPageId?: string;
  }[];
}

interface ElementView {
  page: { id: string; route: string; title: string; url: string };
  elements: {
    id: string; kind: string; tagName: string; ariaRole?: string; accessibleName?: string;
    label?: string; placeholder?: string; testId?: string; type?: string;
    isVisible: boolean; isEnabled: boolean; isRequired: boolean; stabilityScore: number;
    preferredLocator?: string;
  }[];
}

/**
 * The application knowledge graph: what the platform learned about the application.
 *
 * Rendered as a depth-ordered tree rather than a force-directed diagram, because the
 * question a QA engineer actually has is "what can I reach from here, and what is on it" —
 * which a tree answers and a hairball does not.
 */
export default function ApplicationGraphPage() {
  const { applicationId } = useParams<{ applicationId: string }>();
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['graph', applicationId],
    queryFn: () => apiRequest<GraphView>(`/api/v1/applications/${applicationId}/graph`),
    enabled: Boolean(applicationId)
  });

  const { data: elements } = useQuery({
    queryKey: ['page-elements', applicationId, selectedPageId],
    queryFn: () => apiRequest<ElementView>(
      `/api/v1/applications/${applicationId}/pages/${selectedPageId}/elements`),
    enabled: Boolean(selectedPageId)
  });

  // Above every early return: a hook that runs on some renders and not others is
  // the one mistake React will not forgive, and this page returns early three times.
  useSetBreadcrumbName('Application map');

  if (isLoading) return (
    <>
      <PageHeader title="Application map" />
      <SkeletonTable rows={5} columns={4} label="Loading the application map" />
    </>
  );
  if (error) return <ErrorNotice error={error} onRetry={() => void refetch()} />;
  if (!data) return null;

  const outgoing = (pageId: string) => data.transitions.filter(t => t.from === pageId);
  const byDepth = [...data.pages].sort((a, b) => a.depth - b.depth || a.route.localeCompare(b.route));

  return (
    <>
      <PageHeader
        title="Application map"
        description={`${plural(data.pages.length, 'page')}, ${plural(data.transitions.length, 'transition')}, ${plural(data.apiEndpoints.length, 'API call')} observed.`}
        actions={<Link to="/applications" className="btn-secondary">Back to applications</Link>}
      />

      <div className="grid gap-4 lg:grid-cols-5">
        <div className="lg:col-span-3 space-y-4">
          <Card title="Pages" description="Grouped by how many clicks from the entry point">
            <ul className="space-y-1.5">
              {byDepth.map(page => (
                <li key={page.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedPageId(page.id === selectedPageId ? null : page.id)}
                    aria-expanded={page.id === selectedPageId}
                    className={`w-full text-left rounded-lg border px-3 py-2.5 transition-colors ${
                      page.id === selectedPageId
                        ? 'border-brand bg-brand-light'
                        : 'border-line hover:bg-surface-sunken'
                    }`}
                    style={{ marginLeft: `${Math.min(page.depth, 4) * 16}px` }}
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`font-mono text-sm text-ink ${page.removedAt ? 'line-through' : ''}`}>{page.route || '/'}</span>
                      {page.removedAt && (
                        <span className="badge bg-surface-sunken text-ink-muted" title={page.removedReason}>removed by a person</span>
                      )}
                      <StatusBadge status={page.kind} />
                      {page.requiresAuthentication && (
                        <span className="badge bg-surface-sunken text-ink-muted">authenticated</span>
                      )}
                      {page.consoleErrorCount > 0 && (
                        <span className="badge bg-bad-light text-bad">{plural(page.consoleErrorCount, 'console error')}</span>
                      )}
                      {page.foundBy && (
                        <span className="badge bg-surface-sunken text-ink-muted" data-testid="found-by">found by: {page.foundBy}</span>
                      )}
                      {pageStates(page.observedStates).map(state => (
                        <span key={state.kind} className={`badge ${state.kind === 'error' ? 'bg-bad-light text-bad' : 'bg-surface-sunken text-ink-muted'}`}
                              title={`Seen while mapping: ${state.evidence}`} data-testid="page-state">{state.kind} state</span>
                      ))}
                      {onlyListed(page.foundBy) && (
                        <span className="badge bg-warn-light text-warn" title="Only the sitemap or the route list names this page, and no mapped page links to it.">not linked from any page</span>
                      )}
                      <span className="ml-auto text-xs text-ink-subtle">{page.elementCount} elements</span>
                    </div>
                    <div className="mt-0.5 text-xs text-ink-muted truncate">{page.displayName ?? page.title}</div>
                    {outgoing(page.id).length > 0 && (
                      <div className="mt-1 text-xs text-ink-subtle">
                        Leads to {plural(outgoing(page.id).length, 'page')}
                      </div>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </Card>

          {data.apiEndpoints.length > 0 && (
            <Card title="API calls observed"
                  description="Captured while driving the UI, and correlated to the page that made them">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr><th>Method</th><th>Endpoint</th><th>Seen</th><th>Status</th><th>Auth</th></tr>
                  </thead>
                  <tbody>
                    {data.apiEndpoints.map(endpoint => (
                      <tr key={endpoint.id}>
                        <td><span className="font-mono text-xs font-semibold">{endpoint.method}</span></td>
                        <td className="font-mono text-xs break-all">{endpoint.urlTemplate}</td>
                        <td className="tabular-nums">{endpoint.timesObserved}</td>
                        <td>{endpoint.lastStatusCode ?? '—'}</td>
                        <td>{endpoint.requiresAuthentication ? 'yes' : 'no'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>

        <div className="lg:col-span-2">
          {selectedPageId && elements ? (
            <Card
              title={elements.page.route || '/'}
              description={`${plural(elements.elements.length, 'element')} — the signals self-healing scores against`}
            >
              {(() => {
                const selected = data.pages.find(p => p.id === selectedPageId);
                return selected && applicationId
                  ? <PageCorrection key={`${selected.id}-${selected.removedAt ?? ''}`} applicationId={applicationId} page={selected} />
                  : null;
              })()}
              <ul className="space-y-2 max-h-[34rem] overflow-y-auto pr-1">
                {elements.elements.map(element => (
                  <li key={element.id} className="rounded-lg border border-line px-3 py-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="badge bg-surface-sunken text-ink-muted">{humanize(element.kind)}</span>
                      {element.testId && (
                        <span className="badge bg-good-light text-good font-mono">testId={element.testId}</span>
                      )}
                      <span className="ml-auto text-xs text-ink-subtle" title="How resistant the preferred locator is to UI change">
                        stability {element.stabilityScore}
                      </span>
                    </div>
                    <div className="mt-1 text-sm text-ink">
                      {element.accessibleName || element.label || element.placeholder || <em className="text-ink-subtle">no accessible name</em>}
                    </div>
                    <div className="mt-0.5 text-xs text-ink-muted font-mono">
                      &lt;{element.tagName}&gt;{element.ariaRole ? ` role=${element.ariaRole}` : ''}
                      {element.isRequired ? ' required' : ''}
                      {!element.isVisible ? ' hidden' : ''}
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          ) : (
            <Card title="Page details">
              <p className="text-sm text-ink-muted py-8 text-center">
                Select a page to see the elements the platform captured on it.
              </p>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
