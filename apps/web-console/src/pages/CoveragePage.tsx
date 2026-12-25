import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../api/client';
import { useProject } from '../lib/project';
import { Card, EmptyState, ErrorNotice, FilterNote, Metric, PageHeader, Pagination, Spinner, StatusBadge, TableSearch, useMetricFilter, useTableView } from '../components/ui';
import {
  ApplicationPicker, categoryLabel, percent, useApplications, useSelectedApplication,
  type ApplicationCoverage, type CategoryCoverage, type FormCoverage, type GapView
} from '../lib/quality';

/** TSC-051: one page's result for one check, as the API reports it. */
export interface CheckCell { status: string; testCaseId?: string | null; note?: string | null }
export interface CheckGrid {
  checks: string[];
  pages: { pageId: string; route: string; name: string; cells: Record<string, CheckCell> }[];
  totals: Record<string, number>;
}

const CELL: Record<string, { label: string; tone: string }> = {
  passed: { label: 'Passed', tone: 'bg-good-light text-good' },
  failed: { label: 'Failed', tone: 'bg-bad-light text-bad' },
  'needs-review': { label: 'Needs review', tone: 'bg-warn-light text-warn' },
  skipped: { label: 'Skipped', tone: 'bg-surface-sunken text-ink-muted' },
  'not-run': { label: 'Not run', tone: 'bg-surface-sunken text-ink-muted' },
  'not-applicable': { label: 'N/A', tone: 'text-ink-subtle' }
};

/** TSC-051: every page against every page check. A cell links to its test where there is one. */
export interface MatrixCell { browser: string; viewport: string; size: string; configured: boolean; tests: number; passed: number; failed: number; status: string; detail: string }
export interface BrowserMatrix { browsers: string[]; viewports: string[]; cells: MatrixCell[]; summary: string }

const MATRIX_LABEL: Record<string, string> = {
  passing: 'Passed', failing: 'Failed', untested: 'Untested', 'ran-outside': 'Ran (not configured)', outside: '—'
};

/** CBR-015: browser by screen size, each configured cell filled from what ran there or named untested. */
export function BrowserMatrixTable({ matrix }: { matrix: BrowserMatrix }) {
  const columns = [...new Map(matrix.cells.map(c => [c.size, `${c.viewport} ${c.size}`])).entries()];
  return (
    <>
      <p className="text-sm">{matrix.summary}</p>
      <table className="mt-2 text-sm">
        <thead><tr><th className="pr-3 text-left">Browser</th>{columns.map(([size, label]) => <th key={size} className="pr-3 text-left">{label}</th>)}</tr></thead>
        <tbody>
          {matrix.browsers.map(browser => (
            <tr key={browser}>
              <th scope="row" className="pr-3 text-left font-normal">{browser}</th>
              {columns.map(([size]) => {
                const cell = matrix.cells.find(c => c.browser === browser && c.size === size);
                return <td key={size} className="pr-3" title={cell?.detail}>{cell ? `${MATRIX_LABEL[cell.status] ?? cell.status}${cell.tests > 0 ? ` (${cell.passed}/${cell.tests})` : ''}` : '—'}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

export function CheckGridTable({ grid }: { grid: CheckGrid }) {
  if (grid.pages.length === 0 || grid.checks.length === 0)
    return <p className="text-sm text-ink-muted">No page has a page-level check yet. Generate tests to fill the grid.</p>;
  return (
    <div className="space-y-2">
      <p className="text-xs text-ink-muted" data-testid="check-grid-totals">
        {Object.keys(CELL).filter(k => grid.totals[k]).map(k => `${grid.totals[k]} ${CELL[k]!.label.toLowerCase()}`).join(', ')}
      </p>
      <div className="overflow-x-auto">
        <table className="table text-xs">
          <thead><tr><th>Page</th>{grid.checks.map(c => <th key={c} scope="col">{c}</th>)}</tr></thead>
          <tbody>
            {grid.pages.map(row => (
              <tr key={row.pageId}>
                <th scope="row" className="text-left font-normal"><span className="font-mono">{row.route}</span> <span className="text-ink-muted">{row.name}</span></th>
                {grid.checks.map(check => {
                  const cell = row.cells[check] ?? { status: 'not-applicable' };
                  const shown = CELL[cell.status] ?? { label: cell.status, tone: '' };
                  const badge = <span className={`badge ${shown.tone}`} title={cell.note ?? undefined}>{shown.label}</span>;
                  return <td key={check}>{cell.testCaseId ? <Link to={`/tests/${cell.testCaseId}`} aria-label={`${row.route} ${check}: ${shown.label}`}>{badge}</Link> : badge}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** UAT-003: the requirements a business stated, traced to the tests that name them. */
export interface RequirementTrace {
  key: string; title: string; owner: string; status: string;
  tests: { testCaseId: string; reference: string; name: string; outcome: string }[];
}
export interface RequirementTraceability {
  requirements: RequirementTrace[];
  testsNamingUnknownRequirements: { testCaseId: string; reference: string; name: string; namesRequirement: string }[];
  testsNamingNoRequirement: number;
  summary: string;
}
interface ImportResult { added: number; updated: number; rejected: { line: number; reason: string }[]; summary: string }

const REQUIREMENT_STATUS: Record<string, { label: string; tone: string }> = {
  passing: { label: 'Passing', tone: 'bg-good-light text-good' },
  failing: { label: 'Failing', tone: 'bg-bad-light text-bad' },
  'not-run': { label: 'Not run', tone: 'bg-surface-sunken text-ink-muted' },
  untested: { label: 'No test', tone: 'bg-warn-light text-warn' }
};

export function RequirementsCard({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient();
  const [csv, setCsv] = useState('');
  const { data: trace } = useQuery({
    queryKey: ['requirements-trace', projectId],
    queryFn: () => apiRequest<RequirementTraceability>(`/api/v1/projects/${projectId}/requirements/traceability`)
  });
  const importer = useMutation({
    mutationFn: (text: string) => apiRequest<ImportResult>(`/api/v1/projects/${projectId}/requirements/import`, { method: 'POST', body: { csv: text } }),
    onSuccess: () => { setCsv(''); void queryClient.invalidateQueries({ queryKey: ['requirements-trace', projectId] }); }
  });
  return (
    <Card title="Requirements" description="The requirements the business stated, each with its owner, and the tests that name them. A test names a requirement by its key in the test's requirement field.">
      <div className="space-y-4">
        {trace ? <p className="text-sm" data-testid="requirements-summary">{trace.summary}</p> : null}
        {trace && trace.requirements.length > 0 ? (
          <table className="table text-sm">
            <thead><tr><th>Key</th><th>Requirement</th><th>Owner</th><th>Status</th><th>Tests</th></tr></thead>
            <tbody>
              {trace.requirements.map(r => {
                const shown = REQUIREMENT_STATUS[r.status] ?? { label: r.status, tone: '' };
                return (
                  <tr key={r.key}>
                    <td className="font-mono">{r.key}</td><td>{r.title}</td><td>{r.owner}</td>
                    <td><span className={`badge ${shown.tone}`}>{shown.label}</span></td>
                    <td>{r.tests.length === 0
                      ? <span className="text-ink-muted">Ask {r.owner} how it should be tested</span>
                      : r.tests.map(t => <Link key={t.testCaseId} className="mr-2" to={`/tests/${t.testCaseId}`} title={t.outcome}>{t.reference}</Link>)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : null}
        {trace && trace.testsNamingUnknownRequirements.length > 0 ? (
          <div>
            <h3 className="text-sm font-semibold">Tests naming a requirement that is not on the list</h3>
            <p className="text-xs text-ink-muted">Either the key in the test is mistyped, or the list is missing a requirement.</p>
            <ul className="text-sm">
              {trace.testsNamingUnknownRequirements.map(o => (
                <li key={`${o.testCaseId}-${o.namesRequirement}`}><Link to={`/tests/${o.testCaseId}`}>{o.reference} {o.name}</Link> names <span className="font-mono">{o.namesRequirement}</span></li>
              ))}
            </ul>
          </div>
        ) : null}
        {trace && trace.testsNamingNoRequirement > 0 ? <p className="text-xs text-ink-muted">{trace.testsNamingNoRequirement} tests name no requirement.</p> : null}
        <div className="space-y-2">
          <label htmlFor="requirements-csv" className="text-sm font-medium">Import requirements (CSV with key, title and owner columns)</label>
          <textarea id="requirements-csv" className="input w-full font-mono text-xs" rows={4} value={csv} onChange={e => setCsv(e.target.value)}
            placeholder={'key,title,owner\nPAY-1,Pay a saved payee,Asha (Payments)'} />
          <button className="btn" disabled={csv.trim() === '' || importer.isPending} onClick={() => importer.mutate(csv)}>Import</button>
          {importer.error ? <ErrorNotice error={importer.error} /> : null}
          {importer.data ? (
            <div className="text-sm" data-testid="requirements-import-result">
              <p>{importer.data.summary}</p>
              {importer.data.rejected.length > 0 ? <ul className="text-xs text-ink-muted">{importer.data.rejected.map(r => <li key={r.line}>Line {r.line}: {r.reason}</li>)}</ul> : null}
            </div>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

const DISPUTE_STATUS_LABEL: Record<string, string> = {
  pending: 'Under review', passed: 'Reviewed: the reason stands', failed: 'Reviewed: the reason was wrong',
  blocked: 'Review blocked', notapplicable: 'Review closed'
};

/**
 * TSC-052: a person who thinks the tool's reason for a gap is wrong says why, and the gap becomes
 * a review task. The gap and the coverage figure do not change until the review decides.
 */
export function GapDispute({ applicationId, gap }: { applicationId: string; gap: GapView }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const dispute = useMutation({
    mutationFn: () => apiRequest(`/api/v1/coverage-gaps/${gap.id}/dispute`, { method: 'POST', body: { reason: why } }),
    onSuccess: async () => {
      setProblem(null); setWhy(''); setOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['coverage', applicationId] });
    },
    onError: (e: unknown) => setProblem(e instanceof Error ? e.message : String(e))
  });
  const status = gap.disputeTaskId ? DISPUTE_STATUS_LABEL[gap.disputeStatus ?? 'pending'] ?? gap.disputeStatus : null;
  return (
    <div className="space-y-1" data-testid="gap-dispute">
      {status ? <Link className="text-xs text-brand underline" to="/human-tasks">{status}</Link> : null}
      {open ? (
        <div className="space-y-1">
          <label className="label" htmlFor={`dispute-${gap.id}`}>Why is this reason wrong?</label>
          <textarea id={`dispute-${gap.id}`} className="input text-xs" rows={2} value={why} onChange={e => setWhy(e.target.value)} />
          <div className="flex gap-1">
            <button type="button" className="btn-secondary btn-sm" disabled={dispute.isPending || why.trim() === ''}
                    onClick={() => dispute.mutate()}>Send for review</button>
            <button type="button" className="btn-secondary btn-sm" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <button type="button" className="btn-secondary btn-sm" onClick={() => setOpen(true)}>
          {gap.disputeTaskId && gap.disputeStatus === 'pending' ? 'Add to the dispute' : 'Dispute this reason'}
        </button>
      )}
      {problem ? <p className="text-xs text-bad" role="alert">{problem}</p> : null}
    </div>
  );
}

const GAP_STATUS_LABEL: Record<string, string> = {
  'not-covered': 'Not covered', 'partially-covered': 'Partially covered', 'human-required': 'Human verification',
  unsupported: 'Unsupported here', unknown: 'Unknown'
};

/**
 * Coverage as measured.
 *
 * Every number on this page is counted by the API from tests that exist and executions that
 * happened. Coverage and pass rate are shown separately because they answer different
 * questions — "was it tested?" and "did it work?" — and gaps are listed with the reason for
 * each, so "not 100%" always comes with what is missing and why.
 */
type FormFilter = 'failed' | 'notRun' | 'belowFull' | 'gaps';
const FORM_FILTER_LABEL: Record<FormFilter, string> = { failed: 'Forms with failing tests', notRun: 'Forms with tests not yet run', belowFull: 'Forms below a 100% pass rate', gaps: 'Forms with gaps' };

export default function CoveragePage() {
  const { projectId } = useProject();
  const { data: applications = [], isLoading: loadingApps } = useApplications();
  const [applicationId, setApplicationId] = useSelectedApplication(applications);
  const [gapFilter, setGapFilter] = useState('all');
  const [expanded, setExpanded] = useState<string | null>(null);
  const formFilter = useMetricFilter<FormFilter>();

  const { data: coverage, isLoading, error, refetch } = useQuery({
    queryKey: ['coverage', applicationId],
    queryFn: () => apiRequest<ApplicationCoverage>(`/api/v1/applications/${applicationId}/coverage`),
    enabled: Boolean(applicationId),
    refetchInterval: 15_000
  });
  const { data: checkGrid } = useQuery({
    queryKey: ['check-grid', applicationId],
    queryFn: () => apiRequest<CheckGrid>(`/api/v1/applications/${applicationId}/check-grid`),
    enabled: Boolean(applicationId),
    refetchInterval: 30_000
  });

  const { data: browserMatrix } = useQuery({
    queryKey: ['browser-matrix', applicationId],
    queryFn: () => apiRequest<BrowserMatrix>(`/api/v1/applications/${applicationId}/browser-matrix`),
    enabled: Boolean(applicationId),
  });

  const gaps = useMemo(() => (coverage?.gaps ?? []).filter(g => gapFilter === 'all' || g.status === gapFilter), [coverage, gapFilter]);
  // 771 gap rows rendered at once on a real project, 84,372 pixels of them. Searchable and
  // paged like every other long table, so a reader can find the gap they were told about.
  const gapView = useTableView(gaps, g =>
    [g.formName, g.fieldKey, g.missing, g.reason, g.recommendedAction], 50);
  useEffect(() => { gapView.resetPage(); }, [gapFilter]);

  // The form cards are the other long thing here: one card per discovered form, each with a
  // dozen figures, so a wide application rendered thousands of nodes below the fold. Twenty
  // a page, searchable by name and route.
  const shownForms = useMemo(() => (coverage?.forms ?? []).filter(form =>
    formFilter.filter === null
    || formFilter.filter === 'failed' && form.failed > 0
    || formFilter.filter === 'notRun' && form.notRun > 0
    || formFilter.filter === 'belowFull' && form.passPercent !== null && form.passPercent < 100
    || formFilter.filter === 'gaps' && form.gaps > 0), [coverage, formFilter.filter]);
  const formView = useTableView(shownForms, f => [f.name, f.route], 20);
  useEffect(() => { formView.resetPage(); }, [formFilter.filter]);

  if (!projectId) return <EmptyState title="Choose a project" description="Coverage is measured per application" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Coverage"
        description="Measured from what ran, never estimated. A category that does not apply to a form is N/A and does not count against it."
        actions={applications.length > 0 ? <ApplicationPicker applications={applications} value={applicationId} onChange={setApplicationId} /> : undefined}
      />
      {loadingApps || isLoading ? <Spinner label="Measuring coverage" /> : null}
      {error ? <ErrorNotice error={error} onRetry={() => void refetch()} /> : null}

      {coverage ? (
        <>
          <p className="text-sm text-ink-muted" role="status">{coverage.statement}</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
            <div className="lg:col-span-2"><Metric label="Coverage" value={percent(coverage.overallCoveragePercent)} tone={tone(coverage.overallCoveragePercent)}
              hint="Weighted share of applicable tests that have run, with each open gap counted against it."
              onClick={() => formFilter.set(null)} active={formFilter.filter === null} /></div>
            <Metric label="Pass rate" value={percent(coverage.passPercent)} tone={tone(coverage.passPercent)} hint="Of the tests that ran, how many passed. Shows forms below 100%."
              onClick={() => formFilter.toggle('belowFull')} active={formFilter.is('belowFull')} />
            <Metric label="Tests" value={`${coverage.surface.executedTests} / ${coverage.surface.testableTests}`} hint="Executed of active tests. Shows forms with tests not yet run."
              onClick={() => formFilter.toggle('notRun')} active={formFilter.is('notRun')} />
            <Metric label="Failed" value={coverage.surface.failedTests} tone={coverage.surface.failedTests > 0 ? 'bad' : 'good'} hint="Shows forms with failing tests."
              onClick={() => formFilter.toggle('failed')} active={formFilter.is('failed')} />
            <Metric label="Gaps" value={coverage.gaps.length} tone={coverage.gaps.length ? 'warn' : 'good'} hint="Shows forms with gaps, and the gap list."
              onClick={() => formFilter.toggle('gaps')} active={formFilter.is('gaps')} />
          </div>
          <FilterNote label={formFilter.filter === null ? null : FORM_FILTER_LABEL[formFilter.filter]} onClear={() => formFilter.set(null)} />

          <Card title="Surface" description="What exists, what can be tested, what was, and what cannot be here">
            <dl className="kv grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-4 text-sm">
              <div><dt>Pages discovered</dt><dd>{coverage.surface.discoveredPages}</dd></div>
              <div><dt>Forms discovered</dt><dd>{coverage.surface.discoveredForms}</dd></div>
              <div><dt>Fields discovered</dt><dd>{coverage.surface.discoveredFields}</dd></div>
              <div><dt>API endpoints observed</dt><dd>{coverage.surface.discoveredEndpoints}</dd></div>
              <div><dt>Partially covered</dt><dd>{coverage.surface.partiallyCovered}</dd></div>
              <div><dt>Not covered</dt><dd>{coverage.surface.notCovered}</dd></div>
              <div><dt>Boundaries unknown</dt><dd>{coverage.surface.unknownBoundaries}</dd></div>
              <div><dt>Need a person</dt><dd><Link className="text-brand underline" to="/human-tasks">{coverage.surface.humanRequired}</Link></dd></div>
              <div><dt>Unsupported here</dt><dd>{coverage.surface.unsupported}</dd></div>
            </dl>
          </Card>

          <Card title="Coverage by dimension">
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Dimension</th><th>Discovered</th><th>With tests</th><th>Executed</th><th>What it means</th></tr></thead>
                <tbody>
                  {coverage.dimensions.map(d => (
                    <tr key={d.dimension}><td className="font-medium">{d.dimension}</td><td>{d.discovered}</td><td>{d.tested}</td><td>{d.executed}</td><td className="text-xs text-ink-muted">{d.detail}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {coverage.relations && coverage.relations.length > 0 && (
            <Card title="Relations tested" description="General relations checked where no exact expected value exists. A relation with no tests was not offered by this application's screens.">
              <div className="table-wrap">
                <table className="table" data-testid="coverage-relations">
                  <thead><tr><th>Relation</th><th>Tests</th><th>Executed</th><th>Failed</th></tr></thead>
                  <tbody>
                    {coverage.relations.map(r => (
                      <tr key={r.technique}><td>{r.relation}</td><td>{r.tests}</td><td>{r.executed}</td><td>{r.failed}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          <Card title="Coverage by testing category">
            <CategoryTable categories={coverage.categories} />
          </Card>

          <div className="mb-1">
            <TableSearch
              id="coverage-form-search"
              value={formView.query}
              onChange={formView.setQuery}
              placeholder="Search forms by name or route"
              resultLabel={formView.query ? `${formView.matchCount.toLocaleString()} of ${shownForms.length.toLocaleString()} match` : undefined}
            />
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Form</th><th>Coverage</th><th>Pass rate</th><th>Tests</th>
                  <th>Failed</th><th>Gaps</th><th>Human checks</th><th></th>
                </tr>
              </thead>
              <tbody>
                {formView.visible.map(form => (
                  <FormRow key={form.formId} form={form} open={expanded === form.formId}
                           onToggle={() => setExpanded(expanded === form.formId ? null : form.formId)} />
                ))}
              </tbody>
            </table>
          </div>
          <Pagination
            page={formView.page} pageCount={formView.pageCount}
            from={formView.from} to={formView.to}
            matchCount={formView.matchCount} total={coverage.forms.length}
            onPage={formView.setPage} noun="forms"
          />

          {browserMatrix ? (
            <Card title="Browsers and screen sizes" description="The configured matrix, each cell from the latest result of every test run there. Untested cells are named.">
              <BrowserMatrixTable matrix={browserMatrix} />
            </Card>
          ) : null}

          {checkGrid ? (
            <Card title="Checks by page" description="Every page against every page check, from each test's latest run. Hover a cell for why it reads as it does.">
              <CheckGridTable grid={checkGrid} />
            </Card>
          ) : null}

          <Card
            title={`Gaps (${coverage.gaps.length})`}
            description="Everything that could not be tested automatically, and why. Nothing is left out silently."
            actions={
              <select className="input" aria-label="Filter gaps" value={gapFilter} onChange={e => setGapFilter(e.target.value)}>
                <option value="all">All</option>
                {Object.entries(GAP_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            }
          >
            <div className="mb-3">
              <TableSearch
                id="coverage-gap-search"
                value={gapView.query}
                onChange={gapView.setQuery}
                placeholder="Search gaps by form or field"
                resultLabel={gapView.query ? `${gapView.matchCount.toLocaleString()} of ${gaps.length.toLocaleString()} match` : undefined}
              />
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Status</th><th>Form</th><th>Field</th><th>Category</th><th>Missing</th><th>Why</th><th>What to do</th><th>Disagree?</th></tr></thead>
                <tbody>
                  {gapView.visible.map(g => (
                    <tr key={g.id}>
                      <td><StatusBadge status={g.status === 'unsupported' ? 'skipped' : g.status === 'human-required' ? 'review' : 'partiallyCompleted'} title={GAP_STATUS_LABEL[g.status]} /> <span className="text-xs">{GAP_STATUS_LABEL[g.status]}</span></td>
                      <td className="text-xs">{g.formName ?? 'Application'}</td>
                      <td className="text-xs font-mono">{g.fieldKey ?? '—'}</td>
                      <td className="text-xs">{categoryLabel(g.category)}</td>
                      <td className="text-xs">{g.missing}</td>
                      <td className="text-xs text-ink-muted">{g.reason}</td>
                      <td className="text-xs">{g.recommendedAction}</td>
                      <td>{applicationId ? <GapDispute applicationId={applicationId} gap={g} /> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              page={gapView.page} pageCount={gapView.pageCount}
              from={gapView.from} to={gapView.to}
              matchCount={gapView.matchCount} total={coverage.gaps.length}
              onPage={gapView.setPage} noun="gaps"
            />
          </Card>
        </>
      ) : null}

      <RequirementsCard projectId={projectId} />
    </div>
  );
}

function tone(value: number | null | undefined): 'good' | 'warn' | 'bad' | 'neutral' {
  if (value === null || value === undefined) return 'neutral';
  return value >= 90 ? 'good' : value >= 60 ? 'warn' : 'bad';
}

/**
 * One form, one row.
 *
 * This was a Card, and 24 of them sat in a two-column grid: every card the same width with
 * the same six figures in the same places, which is what a template looks like, and the page
 * ran to 12,134px. The figures were already tabular — the card was a table row wearing a
 * border. The detail that used to be inside each card now opens under the row that asked
 * for it, so the page shows all 24 forms at once and the depth on demand.
 */
function FormRow({ form, open, onToggle }: { form: FormCoverage; open: boolean; onToggle(): void }) {
  const counted = form.categories.filter(c => c.status !== 'not-selected' && c.status !== 'n/a');
  const detailId = `form-detail-${form.formId}`;
  return (
    <>
      <tr>
        <td>
          <span className="font-medium">{form.name}</span>
          <span className="block font-mono text-xs text-ink-muted">{form.route}</span>
        </td>
        <td className="tabular-nums font-medium">{percent(form.coveragePercent)}</td>
        <td className="tabular-nums">{percent(form.passPercent)}</td>
        <td className="tabular-nums text-xs">{form.executed} of {form.generated}</td>
        <td className={`tabular-nums ${form.failed > 0 ? 'text-bad font-medium' : 'text-ink-muted'}`}>{form.failed}</td>
        <td className={`tabular-nums ${form.gaps > 0 ? 'text-warn' : 'text-ink-muted'}`}>{form.gaps}</td>
        <td className="tabular-nums text-xs">{form.humanTasksOpen} open of {form.humanTasks}</td>
        <td>
          <button type="button" className="btn-secondary btn-sm"
                  aria-expanded={open} aria-controls={detailId} onClick={onToggle}>
            {open ? 'Hide' : 'Categories'}
          </button>
        </td>
      </tr>
      {open && (
        <tr id={detailId}>
          <td colSpan={8} className="bg-surface-sunken">
            <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-1 text-sm">
              <div><dt className="text-ink-muted inline">Fields: </dt><dd className="inline font-medium">{form.fields}</dd></div>
              <div><dt className="text-ink-muted inline">Passed: </dt><dd className="inline font-medium text-good">{form.passed}</dd></div>
              <div><dt className="text-ink-muted inline">Not run: </dt><dd className="inline font-medium">{form.notRun}</dd></div>
              <div><dt className="text-ink-muted inline">Findings: </dt><dd className="inline font-medium">{form.findings}</dd></div>
            </dl>
            <ul className="mt-3 grid grid-cols-2 lg:grid-cols-4 gap-x-6 text-sm font-mono">
              {counted.map(c => (
                <li key={c.category} className="flex justify-between gap-2">
                  <span className="text-ink-muted">{categoryLabel(c.category)}:</span>
                  <span className="tabular-nums">{c.executed}/{c.generated}{c.openGaps > 0 ? ` (+${c.openGaps} gap)` : ''}</span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-ink-muted">
              Not applicable here: {form.categories.filter(c => c.status === 'n/a').map(c => categoryLabel(c.category)).join(', ') || 'none'}.
              {' '}Not selected for testing: {form.categories.filter(c => c.status === 'not-selected').map(c => categoryLabel(c.category)).join(', ') || 'none'}.
            </p>
          </td>
        </tr>
      )}
    </>
  );
}

function CategoryTable({ categories }: { categories: CategoryCoverage[] }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>Category</th><th>Status</th><th>Generated</th><th>Executed</th><th>Passed</th><th>Failed</th><th>Open gaps</th><th>Human</th><th>Weight</th><th>Coverage</th></tr></thead>
        <tbody>
          {categories.map(c => (
            <tr key={c.category}>
              <td>{categoryLabel(c.category)}</td>
              <td className="text-xs">{c.status}</td>
              <td>{c.generated}</td><td>{c.executed}</td><td>{c.passed}</td>
              <td className={c.failed > 0 ? 'text-bad font-semibold' : ''}>{c.failed}</td>
              <td>{c.openGaps}</td><td>{c.humanTasks}</td><td>{c.weight}</td>
              <td>{c.coveragePercent === null ? 'N/A' : `${c.coveragePercent}%`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
