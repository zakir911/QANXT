import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, apiUpload } from '../api/client';
import { Permissions, useAuth } from '../lib/auth';
import { useProject } from '../lib/project';
import { Card, EmptyState, ErrorNotice, FilterNote, Metric, PageHeader, Pagination, Spinner, StatusBadge, TableSearch, useTableView } from '../components/ui';
import { categoryLabel } from '../lib/quality';

interface HumanTask {
  id: string; formName?: string | null; testCaseId?: string | null; title: string; category: string; reason: string;
  steps: string; expectedResult: string; status: string; comments?: string | null; origin: string;
  evidence: { storageKey: string; name: string; contentType: string; sizeBytes: number; uploadedAt: string }[];
  completedAt?: string | null;
}

const STATUSES = ['pending', 'passed', 'failed', 'blocked', 'notApplicable'];
const LABEL: Record<string, string> = { pending: 'Pending', passed: 'Passed', failed: 'Failed', blocked: 'Blocked', notApplicable: 'Not applicable' };

/**
 * The checks only a person can make, with the reason a machine could not, the steps, and
 * what should happen. A verdict is a person's and is never overwritten by the platform.
 */
export default function HumanTasksPage() {
  const { can } = useAuth();
  const { projectId } = useProject();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('pending');
  const [error, setError] = useState<unknown>(null);
  const [comments, setComments] = useState<Record<string, string>>({});

  const { data: tasks = [], isLoading } = useQuery({
    // Every task, filtered here, so the tiles can count each status.
    queryKey: ['human-tasks', projectId],
    queryFn: () => apiRequest<HumanTask[]>(`/api/v1/human-tasks?projectId=${projectId}`),
    enabled: Boolean(projectId)
  });

  // Each task is a card carrying a comment box and four verdict buttons, so the whole list
  // rendered 405 cards: 116,135 pixels and 11,873 DOM nodes, with 405 solid-blue buttons
  // competing for the eye on one screen. Twenty-five at a time is a session of work; the
  // rest are a page away.
  const shown = tasks.filter(task => !status || task.status === status);
  const view = useTableView(shown, t => [t.title, t.formName, t.reason, t.steps, t.origin], 25);
  useEffect(() => { view.resetPage(); }, [status]);

  const refresh = async () => { setError(null); await queryClient.invalidateQueries({ queryKey: ['human-tasks'] }); };
  const verdict = useMutation({
    mutationFn: ({ id, next }: { id: string; next: string }) =>
      apiRequest(`/api/v1/human-tasks/${id}/verdict`, { method: 'POST', body: { status: next, comments: comments[id] || null } }),
    onSuccess: refresh, onError: setError
  });
  const upload = useMutation({
    mutationFn: ({ id, file }: { id: string; file: File }) => {
      const form = new FormData();
      form.append('file', file);
      return apiUpload(`/api/v1/human-tasks/${id}/evidence`, form);
    },
    onSuccess: refresh, onError: setError
  });

  if (!projectId) return <EmptyState title="Choose a project" description="Verification tasks belong to a project" />;
  const mayWrite = can(Permissions.testWrite);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Human verification"
        description="What a machine cannot decide — screen-reader experience, business rules, brute-force protection — done and recorded like any other result"
        actions={
          <select className="input" aria-label="Filter by status" value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">All</option>
            {STATUSES.map(s => <option key={s} value={s}>{LABEL[s]}</option>)}
          </select>
        }
      />
      {error ? <ErrorNotice error={error} /> : null}
      {isLoading ? <Spinner label="Loading tasks" /> : null}
      {!isLoading && tasks.length === 0 ? <EmptyState title="Nothing here" description="Generation and manual-test import create tasks for anything that needs a person" /> : null}

      {tasks.length > 0 ? (
        <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
          <Metric label="All tasks" value={tasks.length} onClick={() => setStatus('')} active={status === ''} />
          {STATUSES.map(s => (
            <Metric key={s} label={LABEL[s] ?? s} value={tasks.filter(t => t.status === s).length}
                    tone={s === 'passed' ? 'good' : s === 'failed' ? 'bad' : s === 'pending' ? 'warn' : 'neutral'}
                    onClick={() => setStatus(status === s ? '' : s)} active={status === s} />
          ))}
        </div>
      ) : null}
      <FilterNote label={status ? LABEL[status] ?? status : null} onClear={() => setStatus('')} />
      <div className="mb-3">
        <TableSearch
          id="human-task-search"
          value={view.query}
          onChange={view.setQuery}
          placeholder="Search checks by title or form"
          resultLabel={view.query ? `${view.matchCount.toLocaleString()} of ${shown.length.toLocaleString()} match` : undefined}
        />
      </div>

      {view.visible.map(task => (
        <Card key={task.id} title={task.title}
          description={`${categoryLabel(task.category)}${task.formName ? ` · ${task.formName}` : ''} · ${task.origin}`}
          actions={<StatusBadge status={['pending', 'passed', 'failed'].includes(task.status) ? task.status : 'skipped'} title={LABEL[task.status] ?? task.status} />}>
          <div className="grid gap-3 md:grid-cols-3 text-sm">
            <div><h3 className="label">Why a person</h3><p>{task.reason}</p></div>
            <div><h3 className="label">Steps</h3><p className="whitespace-pre-wrap">{task.steps}</p></div>
            <div><h3 className="label">Expected</h3><p className="whitespace-pre-wrap">{task.expectedResult}</p></div>
          </div>
          {task.evidence.length > 0 ? (
            <p className="mt-2 text-xs">Evidence: {task.evidence.map(e => `${e.name} (${Math.round(e.sizeBytes / 1024)} KB)`).join(', ')}</p>
          ) : null}
          {task.comments ? <p className="mt-2 text-sm"><span className="label">Comments:</span> {task.comments}</p> : null}
          {mayWrite ? (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <label className="text-sm flex-1 min-w-[16rem]">
                <span className="label block">Comment</span>
                <input className="input w-full" value={comments[task.id] ?? ''} onChange={e => setComments({ ...comments, [task.id]: e.target.value })}
                  placeholder="What you observed (required for a failure)" />
              </label>
              {['passed', 'failed', 'blocked', 'notApplicable'].map(next => (
                <button key={next} type="button" className={next === 'failed' ? 'btn-danger btn-sm' : 'btn-secondary btn-sm'}
                  disabled={verdict.isPending} onClick={() => verdict.mutate({ id: task.id, next })}>
                  {LABEL[next]}
                </button>
              ))}
              <label className="btn-secondary btn-sm cursor-pointer">
                Attach evidence
                <input type="file" className="sr-only" accept="image/*,application/pdf,text/plain,video/webm,video/mp4"
                  onChange={e => { const file = e.target.files?.[0]; if (file) upload.mutate({ id: task.id, file }); e.target.value = ''; }} />
              </label>
            </div>
          ) : null}
        </Card>
      ))}

      <Pagination
        page={view.page} pageCount={view.pageCount}
        from={view.from} to={view.to}
        matchCount={view.matchCount} total={tasks.length}
        onPage={view.setPage} noun="checks"
      />

      <ChecklistsCard projectId={projectId} mayWrite={mayWrite} />
    </div>
  );
}

/** USA-012, UAT-004, UAT-006: guided person checks made from a template, with a pass share. */
export interface ChecklistTemplate { id: string; label: string; entryPrompt: string; entryExample: string; itemsPerEntry: number }
export interface Checklist {
  id: string; templateLabel: string; name: string; total: number; passed: number; failed: number; pending: number;
  passShare: number | null; summary: string;
  items: { taskId: string; title: string; status: string; comments: string | null }[];
}

export function ChecklistsCard({ projectId, mayWrite }: { projectId: string; mayWrite: boolean }) {
  const queryClient = useQueryClient();
  const [template, setTemplate] = useState('');
  const [name, setName] = useState('');
  const [entries, setEntries] = useState('');
  const { data: templates = [] } = useQuery({
    queryKey: ['checklist-templates'],
    queryFn: () => apiRequest<ChecklistTemplate[]>('/api/v1/checklist-templates')
  });
  const { data: checklists = [] } = useQuery({
    queryKey: ['checklists', projectId],
    queryFn: () => apiRequest<Checklist[]>(`/api/v1/checklists?projectId=${projectId}`)
  });
  const chosen = templates.find(t => t.id === template) ?? templates[0];
  // EXP-007: charters for an exploratory session, suggested from an application's least-covered
  // and most-changed forms, put into the entries for a person to edit before making the checklist.
  const exploring = chosen?.id === 'exploratory-session';
  const [charterApp, setCharterApp] = useState('');
  const [charterNote, setCharterNote] = useState('');
  const { data: applications = [] } = useQuery({
    queryKey: ['applications', projectId],
    queryFn: () => apiRequest<{ id: string; name: string }[]>(`/api/v1/applications?projectId=${projectId}`),
    enabled: exploring && mayWrite
  });
  const suggest = useMutation({
    mutationFn: (applicationId: string) => apiRequest<{ line: string; because: string[] }[]>(`/api/v1/checklists/charters?applicationId=${applicationId}`),
    onSuccess: found => {
      if (found.length === 0) { setCharterNote('No form in this application has a coverage gap, a failing or healed test, or is new, so there is nothing to suggest.'); return; }
      setCharterNote(found.map(f => `${(f.line.split('|')[0] ?? '').trim()}: ${f.because.join(', ')}`).join('\n'));
      setEntries(found.map(f => f.line).join('\n'));
    }
  });
  const lines = entries.split('\n').map(l => l.trim()).filter(Boolean);
  const create = useMutation({
    mutationFn: () => apiRequest<Checklist>('/api/v1/checklists', { method: 'POST', body: { projectId, template: chosen!.id, name, entries: lines } }),
    onSuccess: () => {
      setEntries(''); setName('');
      void queryClient.invalidateQueries({ queryKey: ['checklists', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['human-tasks'] });
    }
  });
  return (
    <Card title="Checklists" description="Guided checks a person makes: tasks for a first-time user, documents, scenarios, accessibility and language judgements, usability measures, print, feedback and exploratory sessions. Each item becomes a check above, and the share that passed is counted here.">
      <div className="space-y-4">
        {checklists.length === 0 ? <p className="text-sm text-ink-muted">No checklists yet.</p> : (
          <table className="table text-sm">
            <thead><tr><th>Checklist</th><th>Kind</th><th>Passed</th><th>Result</th></tr></thead>
            <tbody>
              {checklists.map(c => (
                <tr key={c.id}>
                  <td>{c.name}</td><td>{c.templateLabel}</td>
                  <td data-testid={`checklist-share-${c.id}`}>{c.passShare === null ? 'No verdict yet' : `${Math.round(c.passShare * 100)}%`}</td>
                  <td>{c.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {mayWrite && chosen ? (
          <div className="space-y-2">
            <div className="flex gap-2">
              <select className="input" aria-label="Checklist kind" value={chosen.id} onChange={e => setTemplate(e.target.value)}>
                {templates.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
              <input className="input flex-1" aria-label="Checklist name" placeholder="Name, e.g. Release 4.2 letters" value={name} onChange={e => setName(e.target.value)} />
            </div>
            <label htmlFor="checklist-entries" className="text-xs text-ink-muted">{chosen.entryPrompt}{chosen.itemsPerEntry > 1 ? ` Each line makes ${chosen.itemsPerEntry} checks.` : ''}</label>
            {exploring ? (
              <div className="flex gap-2 items-center">
                <select className="input" aria-label="Suggest charters from" value={charterApp} onChange={e => setCharterApp(e.target.value)}>
                  <option value="">Choose an application</option>
                  {applications.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
                <button className="btn" disabled={!charterApp || suggest.isPending} onClick={() => suggest.mutate(charterApp)}>Suggest charters</button>
              </div>
            ) : null}
            {exploring && charterNote ? <p className="text-xs text-ink-muted whitespace-pre-line" data-testid="charter-reasons">{charterNote}</p> : null}
            {suggest.error ? <ErrorNotice error={suggest.error} /> : null}
            <textarea id="checklist-entries" className="input w-full text-sm" rows={3} placeholder={chosen.entryExample} value={entries} onChange={e => setEntries(e.target.value)} />
            <button className="btn" disabled={lines.length === 0 || create.isPending} onClick={() => create.mutate()}>Make checklist</button>
            {create.error ? <ErrorNotice error={create.error} /> : null}
          </div>
        ) : null}
      </div>
    </Card>
  );
}
