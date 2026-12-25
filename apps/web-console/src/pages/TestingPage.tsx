import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../api/client';
import { Permissions, useAuth } from '../lib/auth';
import { useProject } from '../lib/project';
import { Card, EmptyState, ErrorNotice, PageHeader, Pagination, Spinner, StatusBadge, TableSearch, useTableView } from '../components/ui';
import {
  ApplicationPicker, categoryLabel, useApplications, useSelectedApplication, useTaxonomy,
  type ApplicationCoverage, type FormSummary, type TestingProfile
} from '../lib/quality';
import { plural } from '../lib/format';
import { Icon } from '../components/Icon';

const KNOWLEDGE_EXAMPLE = [
  'save with: Save Changes',
  'saved when: Settings saved',
  'value for Aadhaar number: 234123412346',
  'never press: Delete account',
  'api: GET /api/customers/{id}/payees',
].join('\n');

interface GenerationResult {
  testSuiteId: string; testSuiteName: string; forms: number; testsCreated: number; testsUpdated: number;
  testsUnchanged: number; testsDeprecated: number; testsLeftAsEdited: number; gaps: number; humanTasks: number;
  findings: number; usedAi: boolean; engine: string;
  perForm: { formId: string; name: string; route: string; fields: number; tests: number; gaps: number; humanTasks: number; testsByCategory: Record<string, number>; notApplicable: string[] }[];
  warnings: string[];
  pages?: number; pageTests?: number;
  perPage?: { pageId: string; name: string; route: string; tests: number; reachedByClicking: boolean; testsByCategory: Record<string, number> }[];
}

interface SelectionResult { testRunId?: string | null; mode: string; selected: number; explanation: string; securityScanId?: string | null; securityNote?: string | null }

const MODES: { key: string; label: string; description: string }[] = [
  { key: 'quick', label: 'Quick', description: 'Smoke, functional, required fields and automated accessibility.' },
  { key: 'standard', label: 'Standard', description: 'Quick, plus boundaries, validation, input handling, cross-field, dynamic, wizards, errors, security, API and states.' },
  { key: 'comprehensive', label: 'Comprehensive', description: 'Every category that applies to each form.' },
  { key: 'fullRegression', label: 'Full regression', description: 'Every category, for running the whole suite again.' },
  { key: 'custom', label: 'Custom', description: 'Exactly the categories you choose.' }
];

/**
 * How an application is to be tested, and the button that makes it so.
 *
 * The configuration says which categories apply; generation makes every applicable test for
 * every discovered form, with no cap; running chooses which of them to execute. Each step
 * says what it did, including what it could not do.
 */
export default function TestingPage() {
  const { can } = useAuth();
  const { projectId } = useProject();
  const queryClient = useQueryClient();
  const { data: applications = [], isLoading: loadingApps } = useApplications();
  const [applicationId, setApplicationId] = useSelectedApplication(applications);
  const { data: taxonomy } = useTaxonomy();
  const [draft, setDraft] = useState<TestingProfile | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [generation, setGeneration] = useState<GenerationResult | null>(null);
  const [lastRun, setLastRun] = useState<SelectionResult | null>(null);
  const [runBrowser, setRunBrowser] = useState('Chromium');
  const [watchRun, setWatchRun] = useState(false);
  const [stopOnSmoke, setStopOnSmoke] = useState(false);
  const [judgeFlaky, setJudgeFlaky] = useState(false);
  const [includeSecurity, setIncludeSecurity] = useState(false);
  const [securityProfile, setSecurityProfile] = useState('Standard');

  const { data: profile, isLoading: loadingProfile } = useQuery({
    queryKey: ['testing-profile', applicationId],
    queryFn: () => apiRequest<TestingProfile>(`/api/v1/applications/${applicationId}/testing-profile`),
    enabled: Boolean(applicationId)
  });
  useEffect(() => { if (profile) setDraft(profile); }, [profile]);

  const { data: forms = [], isLoading: loadingForms } = useQuery({
    queryKey: ['forms', applicationId],
    queryFn: () => apiRequest<FormSummary[]>(`/api/v1/applications/${applicationId}/forms`),
    enabled: Boolean(applicationId)
  });

  // Whether tests already exist, for the step status; and whether security testing is
  // authorised, which decides whether the scan can be offered at all.
  const { data: coverage } = useQuery({
    queryKey: ['coverage', applicationId],
    queryFn: () => apiRequest<ApplicationCoverage>(`/api/v1/applications/${applicationId}/coverage`),
    enabled: Boolean(applicationId)
  });
  const { data: securityScope } = useQuery({
    queryKey: ['security-scope', applicationId],
    queryFn: () => apiRequest<{ enabled: boolean; authorizedAt?: string | null }>(`/api/v1/security/applications/${applicationId}/scope`).catch(() => null),
    enabled: Boolean(applicationId)
  });

  const effective = useMemo(() => {
    if (!draft || !taxonomy) return new Set<string>();
    if (draft.mode === 'custom') return new Set(draft.categories);
    return new Set(taxonomy.modes.find(m => m.mode === draft.mode.toLowerCase())?.categories ?? []);
  }, [draft, taxonomy]);

  const save = useMutation({
    mutationFn: (body: TestingProfile) => apiRequest<TestingProfile>(`/api/v1/applications/${applicationId}/testing-profile`, { method: 'PUT', body }),
    onSuccess: async () => { setError(null); await queryClient.invalidateQueries({ queryKey: ['testing-profile', applicationId] }); },
    onError: setError
  });

  const generate = useMutation({
    mutationFn: () => apiRequest<GenerationResult>(`/api/v1/applications/${applicationId}/form-tests/generate`, { method: 'POST', body: {} }),
    onSuccess: async result => {
      setError(null);
      setGeneration(result);
      await queryClient.invalidateQueries({ queryKey: ['coverage'] });
    },
    onError: setError
  });

  const run = useMutation({
    mutationFn: (body: { mode: string; categories?: string[] }) =>
      apiRequest<SelectionResult>(`/api/v1/applications/${applicationId}/runs`, {
        method: 'POST',
        body: { ...body, browser: runBrowser, ...(watchRun ? { headless: false } : {}), ...(stopOnSmoke ? { stopOnSmokeFailure: true } : {}), ...(judgeFlaky ? { repeatFailuresToJudgeFlakiness: true } : {}), ...(includeSecurity ? { includeSecurity: true, securityProfile } : {}) }
      }),
    onSuccess: result => { setError(null); setLastRun(result); },
    onError: setError
  });

  // Above the early return below, because a hook that runs on only some renders changes the
  // hook order and React throws. Placed next to the table it serves, which reads better and
  // is wrong.
  //
  // Step 1 listed all 91 discovered forms at once. It is a "check what was found" step, so
  // the reader arrives looking for one particular form to confirm it was seen — which is a
  // search, not a scroll.
  const formView = useTableView(forms, f => [f.name, f.route, f.method], 25);

  if (!projectId) return <EmptyState title="Choose a project" description="Testing is configured per application within a project" action={<Link to="/projects" className="btn-primary">Go to projects</Link>} />;

  const toggle = (key: string) => {
    if (!draft) return;
    const next = new Set(effective);
    if (next.has(key)) next.delete(key); else next.add(key);
    setDraft({ ...draft, mode: 'custom', categories: [...next] });
  };
  const setAll = (all: boolean) => draft && taxonomy && setDraft({
    ...draft, mode: 'custom', categories: all ? taxonomy.categories.map(c => c.key) : []
  });
  const dirty = JSON.stringify(draft) !== JSON.stringify(profile);
  const groups = taxonomy ? [...new Set(taxonomy.categories.map(c => c.group))] : [];

  // Where the tester is in the four steps, so the page says what to do next.
  const pageCount = coverage?.surface.discoveredPages ?? 0;
  const step1Done = forms.length > 0 || pageCount > 0;
  const step2Done = Boolean(draft) && !dirty && effective.size > 0;
  const testsExist = (coverage?.surface.testableTests ?? 0) > 0 || generation !== null;

  /**
   * Which single step the reader can act on right now.
   *
   * This is a four-step wizard whose steps are all on one page, and each carried its own
   * solid-blue button. Three were lit at once on a project that had already generated its
   * tests — so the page offered three equally loud "do this" buttons, two of which were for
   * work already finished. DESIGN.md allows one primary per view, and the reason is exactly
   * this: the blue button is how a reader is told what to do next, and three of them tell
   * them nothing.
   *
   * Every step's button still works, and a step already done can still be redone — it is
   * only the emphasis that moves. The button that is lit is the one the wizard is waiting on.
   */
  const nextAction: 'save' | 'generate' | 'run' | 'follow' =
    !step2Done ? 'save'
    : !testsExist ? 'generate'
    : lastRun?.testRunId ? 'follow'
    : 'run';
  const scopeAuthorised = Boolean(securityScope?.enabled && securityScope?.authorizedAt);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Testing"
        description="Four steps: check what discovery found, choose what to test, generate the tests, and run them — with a security scan if you want one. No AI model is needed."
        actions={applications.length > 0 ? <ApplicationPicker applications={applications} value={applicationId} onChange={setApplicationId} /> : undefined}
      />
      {error ? <ErrorNotice error={error} /> : null}
      {loadingApps ? <Spinner label="Loading applications" /> : null}
      {!loadingApps && applications.length === 0 ? (
        <EmptyState title="No applications" description="Add the application you want to test, then run discovery on it. Its forms then appear here." action={<Link className="btn-primary" to="/applications">Add an application</Link>} />
      ) : null}

      {applicationId ? (
        <ol className="grid gap-2 sm:grid-cols-4" aria-label="Progress">
          {[
            { n: 1, label: 'Check the forms', done: step1Done },
            { n: 2, label: 'Choose what to test', done: step2Done },
            { n: 3, label: 'Generate the tests', done: testsExist },
            { n: 4, label: 'Run the tests', done: lastRun?.testRunId != null }
          ].map(item => (
            <li key={item.n}>
              <a href={`#step-${item.n}`} className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${item.done ? 'border-good/40 bg-good-light text-good' : 'border-line text-ink-muted'}`}>
                <span className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold ${item.done ? 'bg-good text-white' : 'bg-surface-sunken text-ink'}`}>{item.done ? <Icon name="check" className="text-white" /> : item.n}</span>
                {item.label}
              </a>
            </li>
          ))}
        </ol>
      ) : null}

      {applicationId ? (
        <Step n={1} id="step-1" title={`Check what discovery found (${pageCount} page${pageCount === 1 ? '' : 's'}, ${forms.length} form${forms.length === 1 ? '' : 's'})`}
          done={step1Done}
          help="Every page discovery reached gets page tests: it opens, it is reached through the menu, it is not shown signed out, and the accessibility, load-time and screen-size checks. Every form below also gets its own form tests. If a page or form you expect is missing, run discovery again — signed in, if it is behind a login.">
          {loadingForms ? <Spinner label="Loading forms" /> : forms.length === 0 && pageCount === 0 ? (
            <EmptyState title="Nothing discovered yet" description="Run discovery on this application first. Every page it reaches, and every form with its fields and their limits, appears here."
              action={<Link to="/discovery" className="btn-primary">Go to Discovery</Link>} />
          ) : forms.length === 0 ? (
            <p className="text-sm text-ink-muted">{plural(pageCount, 'page')} discovered and no forms. Each page gets page tests in step 3.</p>
          ) : (
            <>
            <div className="mb-3">
              <TableSearch
                id="testing-form-search"
                value={formView.query}
                onChange={formView.setQuery}
                placeholder="Search forms by name or page"
                resultLabel={formView.query ? `${formView.matchCount.toLocaleString()} of ${forms.length.toLocaleString()} match` : undefined}
              />
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Form</th><th>Page</th><th>Fields</th><th>Required</th><th>Dependencies</th><th>Kind</th><th>Changed</th></tr></thead>
                <tbody>
                  {formView.visible.map(form => (
                    <tr key={form.id}>
                      <td>{form.name}</td>
                      <td className="font-mono text-xs">{form.route}</td>
                      <td>{form.fieldCount}</td>
                      <td>{form.requiredFieldCount}</td>
                      <td>{form.dependencyCount}</td>
                      <td>{form.isMultiStep ? 'Wizard' : form.method.toUpperCase()}{!form.hasCsrfToken && form.method !== 'get' ? ' · no token' : ''}</td>
                      <td className="text-xs">{form.changedAt ? new Date(form.changedAt).toLocaleString() : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              page={formView.page} pageCount={formView.pageCount}
              from={formView.from} to={formView.to}
              matchCount={formView.matchCount} total={forms.length}
              onPage={formView.setPage} noun="forms"
            />
            </>
          )}
        </Step>
      ) : null}

      {applicationId && draft && taxonomy ? (
        <Step n={2} id="step-2" title="Choose what to test" done={step2Done}
          help="Pick a mode. Comprehensive tests everything that applies to each form and suits most people. Ticking categories by hand switches to Custom. Save when you are done."
          actions={can(Permissions.applicationWrite) ? (
            <button type="button" className={`${nextAction === 'save' ? 'btn-primary' : 'btn-secondary'} btn-sm`} disabled={!dirty || save.isPending} onClick={() => save.mutate(draft)}>
              {save.isPending ? 'Saving…' : dirty ? 'Save configuration' : 'Saved'}
            </button>
          ) : undefined}>
          <fieldset className="mb-5">
            <legend className="label mb-2">Testing mode</legend>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
              {MODES.map(mode => (
                <label key={mode.key} className={`rounded-lg border p-3 text-sm cursor-pointer ${draft.mode.toLowerCase() === mode.key.toLowerCase() ? 'border-brand bg-brand-light' : 'border-line'}`}>
                  <input type="radio" name="testing-mode" className="mr-2" checked={draft.mode.toLowerCase() === mode.key.toLowerCase()}
                    onChange={() => setDraft({ ...draft, mode: mode.key, categories: mode.key === 'custom' ? [...effective] : draft.categories })} />
                  <span className="font-semibold">{mode.label}</span>
                  {mode.key === 'comprehensive' ? <span className="ml-1 badge bg-good-light text-good">Recommended</span> : null}
                  <span className="block text-xs text-ink-muted mt-1">{mode.description}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset>
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <legend className="label">Test categories ({effective.size} of {taxonomy.categories.length})</legend>
              <button type="button" className="btn-secondary btn-sm" onClick={() => setAll(true)}>Select all</button>
              <button type="button" className="btn-secondary btn-sm" onClick={() => setAll(false)}>Deselect all</button>
            </div>
            {groups.map(group => (
              <div key={group} className="mb-3">
                <h3 className="text-xs font-medium text-ink-subtle mb-1">{group}</h3>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {taxonomy.categories.filter(c => c.group === group).map(category => (
                    <label key={category.key} className="flex items-start gap-2 text-sm rounded border border-line p-2">
                      <input type="checkbox" checked={effective.has(category.key)} onChange={() => toggle(category.key)} aria-describedby={`cat-${category.key}`} />
                      <span>
                        <span className="font-medium">{category.name}</span>{' '}
                        {category.automation !== 'automated' ? <StatusBadge status={category.automation === 'human' ? 'review' : 'partiallyCompleted'} title={category.automation} /> : null}
                        <span id={`cat-${category.key}`} className="block text-xs text-ink-muted">{category.description}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </fieldset>

          <div className="mt-4">
            <label htmlFor="application-knowledge" className="label">What QA NXT should know about this application</label>
            <p id="application-knowledge-help" className="text-xs text-ink-muted mb-1">
              One fact per line. Each one stops a false bug: the button that saves when it is not obvious, the text a save shows,
              a valid value for a field, and buttons that must never be pressed. A line QA NXT does not understand is reported when you save.
            </p>
            <textarea id="application-knowledge" data-testid="application-knowledge" className="input w-full font-mono text-xs" rows={6}
              aria-describedby="application-knowledge-help" spellCheck={false}
              placeholder={KNOWLEDGE_EXAMPLE}
              value={draft.knowledge ?? ''} onChange={e => setDraft({ ...draft, knowledge: e.target.value })} />
          </div>

          <label className="mt-3 flex items-center gap-2 text-sm" title="A journey QA NXT inferred from discovery's click paths is filed as a draft in the test repository. It does not run or count until someone confirms it; it can also be edited or rejected there.">
            <input type="checkbox" checked={draft.confirmInferredJourneys ?? false}
              onChange={e => setDraft({ ...draft, confirmInferredJourneys: e.target.checked })} />
            Confirm inferred journeys before they count
          </label>

          <label className="mt-2 flex items-center gap-2 text-sm" title="Each screen's accessibility scan, layout at every width, text at 200% and resource check also run signed in as every other configured account that discovery saw the screen as. Checks built from one account's own controls are not repeated.">
            <input type="checkbox" checked={draft.pageChecksAsEachAccount ?? false}
              onChange={e => setDraft({ ...draft, pageChecksAsEachAccount: e.target.checked })} />
            Run each screen's UI checks as every account
          </label>

          <details className="mt-4">
            <summary className="text-sm font-medium cursor-pointer">Advanced: browsers, screen sizes, time budgets and coverage weights</summary>
            <div className="grid gap-4 md:grid-cols-3 mt-3">
              <fieldset>
                <legend className="label mb-1">Browsers</legend>
                {['Chromium', 'Firefox', 'Webkit'].map(browser => (
                  <label key={browser} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={draft.browsers.some(b => b.toLowerCase() === browser.toLowerCase())}
                      onChange={e => setDraft({ ...draft, browsers: e.target.checked ? [...draft.browsers, browser.toLowerCase()] : draft.browsers.filter(b => b.toLowerCase() !== browser.toLowerCase()) })} />
                    {browser}
                  </label>
                ))}
              </fieldset>
              <fieldset>
                <legend className="label mb-1">Screen sizes</legend>
                {draft.viewports.map((viewport, i) => (
                  <div key={viewport.name} className="flex items-center gap-2 text-sm mb-1">
                    <span className="w-16">{viewport.name}</span>
                    <input className="input w-20" aria-label={`${viewport.name} width`} type="number" min={200} max={4000} value={viewport.width}
                      onChange={e => setDraft({ ...draft, viewports: draft.viewports.map((v, j) => j === i ? { ...v, width: Number(e.target.value) } : v) })} />
                    ×
                    <input className="input w-20" aria-label={`${viewport.name} height`} type="number" min={200} max={4000} value={viewport.height}
                      onChange={e => setDraft({ ...draft, viewports: draft.viewports.map((v, j) => j === i ? { ...v, height: Number(e.target.value) } : v) })} />
                  </div>
                ))}
              </fieldset>
              <fieldset className="space-y-2 text-sm">
                <legend className="label mb-1">Budgets and probes</legend>
                <label className="flex items-center gap-2">Page load ≤
                  <input className="input w-24" type="number" min={100} value={draft.pageLoadBudgetMs} onChange={e => setDraft({ ...draft, pageLoadBudgetMs: Number(e.target.value) })} /> ms</label>
                <label className="flex items-center gap-2">Submission ≤
                  <input className="input w-24" type="number" min={100} value={draft.submitBudgetMs} onChange={e => setDraft({ ...draft, submitBudgetMs: Number(e.target.value) })} /> ms</label>
                <label className="flex items-center gap-2">Visual threshold
                  <input className="input w-20" type="number" min={0} max={100} step={0.1} value={draft.visualThresholdPercent} onChange={e => setDraft({ ...draft, visualThresholdPercent: Number(e.target.value) })} /> %</label>
                <label className="flex items-start gap-2">
                  <input type="checkbox" checked={draft.allowSafeSecurityProbes} onChange={e => setDraft({ ...draft, allowSafeSecurityProbes: e.target.checked })} />
                  <span>Allow safe reflection probes <span className="block text-xs text-ink-muted">An inert marker element typed into text fields. No script. Turn off if the security scope forbids probing.</span></span>
                </label>
              </fieldset>
            </div>
            <p className="text-xs text-ink-muted my-2">Coverage weights: how much each category counts towards a form's coverage score. 0 leaves it out. A category that does not apply to a form never counts against it.</p>
            <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
              {taxonomy.categories.map(c => (
                <label key={c.key} className="text-xs flex items-center gap-1">
                  <span className="w-24 truncate" title={c.name}>{c.name}</span>
                  <input className="input w-14" type="number" min={0} max={10} value={draft.weights[c.key] ?? 1}
                    onChange={e => setDraft({ ...draft, weights: { ...draft.weights, [c.key]: Number(e.target.value) } })} />
                </label>
              ))}
            </div>
            <fieldset className="mt-3" data-testid="severity-rules">
              <legend className="text-xs font-medium">Severity rules</legend>
              <p className="text-xs text-ink-muted mb-1">
                The first rule that matches a failing test decides its defect's severity. Your rules are tried first, then the built-in ones:
                a security test files critical, a critical-priority test critical, high or medium priority major, anything else minor.
                A server error is always at least major, and an accessibility finding takes the scanner's own impact.
              </p>
              {(draft.severityRules ?? []).map((rule, i) => {
                const set = (patch: Partial<typeof rule>) => setDraft({ ...draft, severityRules: (draft.severityRules ?? []).map((r, j) => j === i ? { ...r, ...patch } : r) });
                return (
                  <div key={i} className="flex flex-wrap items-center gap-1 text-xs mb-1">
                    <span>A failing</span>
                    <select aria-label={`Rule ${i + 1} priority`} className="input w-28" value={rule.priority ?? ''} onChange={e => set({ priority: e.target.value || null })}>
                      <option value="">any priority</option>
                      {['critical', 'high', 'medium', 'low'].map(p => <option key={p} value={p}>{p} priority</option>)}
                    </select>
                    <select aria-label={`Rule ${i + 1} category`} className="input w-40" value={rule.category ?? ''} onChange={e => set({ category: e.target.value || null })}>
                      <option value="">any category</option>
                      {taxonomy.categories.map(c => <option key={c.key} value={c.key}>{c.name}</option>)}
                    </select>
                    <span>test files a</span>
                    <select aria-label={`Rule ${i + 1} severity`} className="input w-28" value={rule.severity} onChange={e => set({ severity: e.target.value })}>
                      {['blocker', 'critical', 'major', 'minor', 'trivial'].map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                    <span>defect</span>
                    <button type="button" className="btn-ghost btn-sm" onClick={() => setDraft({ ...draft, severityRules: (draft.severityRules ?? []).filter((_, j) => j !== i) })}>Remove</button>
                  </div>
                );
              })}
              <button type="button" className="btn-secondary btn-sm"
                onClick={() => setDraft({ ...draft, severityRules: [...(draft.severityRules ?? []), { category: null, priority: null, severity: 'major' }] })}>Add severity rule</button>
            </fieldset>
          </details>
        </Step>
      ) : applicationId && loadingProfile ? <Spinner label="Loading configuration" /> : null}

      {applicationId ? (
        <Step n={3} id="step-3" title="Generate the tests" done={testsExist}
          help="Makes every test that applies to each page and each form, with no cap, and lists anything it could not test as a gap. Generating again after a new discovery updates the same tests; tests you edited are left as you left them."
          actions={can(Permissions.testGenerate) ? (
            <button type="button" className={`${nextAction === 'generate' ? 'btn-primary' : 'btn-secondary'} btn-sm`} disabled={generate.isPending || !step1Done || dirty}
              title={dirty ? 'Save the configuration first (step 2)' : !step1Done ? 'Run discovery first (step 1)' : undefined} onClick={() => generate.mutate()}>
              {generate.isPending ? 'Generating…' : 'Generate tests'}
            </button>
          ) : undefined}>
          {dirty ? <p className="text-sm text-warn">Save the configuration in step 2 first.</p> : null}
          {!generation && testsExist && coverage ? (
            <p className="text-sm text-ink-muted">{coverage.surface.testableTests} tests are ready from an earlier generation. Generate again after a new discovery or a configuration change.</p>
          ) : null}
          {generation ? (
            <div className="rounded-lg border border-line p-4 text-sm" role="status">
              <p className="font-semibold">
                {generation.testsCreated} created, {generation.testsUpdated} updated, {generation.testsUnchanged} unchanged,
                {' '}{generation.testsDeprecated} deprecated across {plural(generation.pages ?? 0, 'page')} and {plural(generation.forms, 'form')}. {plural(generation.gaps, 'gap')}, {generation.humanTasks} human verification tasks, {plural(generation.findings, 'finding')}.
              </p>
              <p className="text-ink-muted text-xs mt-1">{generation.engine}. AI used: {generation.usedAi ? 'yes' : 'no'}.</p>
              {generation.perPage && generation.perPage.length > 0 ? (
                <div className="table-wrap mt-3">
                  <table className="table">
                    <thead><tr><th>Page</th><th>Tests</th><th>Reached by clicking</th><th>Categories</th></tr></thead>
                    <tbody>
                      {generation.perPage.map(page => (
                        <tr key={page.pageId}>
                          <td>{page.name}</td><td>{page.tests}</td>
                          <td className="text-xs">{page.reachedByClicking ? 'yes' : <span className="text-ink-muted">by address only</span>}</td>
                          <td className="text-xs">{Object.entries(page.testsByCategory).map(([k, v]) => `${categoryLabel(k)} ${v}`).join(' · ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
              {generation.perForm.length > 0 ? (
              <div className="table-wrap mt-3">
                <table className="table">
                  <thead><tr><th>Form</th><th>Tests</th><th>Gaps</th><th>Human</th><th>Categories</th><th>Not applicable</th></tr></thead>
                  <tbody>
                    {generation.perForm.map(form => (
                      <tr key={form.formId}>
                        <td>{form.name}</td><td>{form.tests}</td><td>{form.gaps}</td><td>{form.humanTasks}</td>
                        <td className="text-xs">{Object.entries(form.testsByCategory).map(([k, v]) => `${categoryLabel(k)} ${v}`).join(' · ')}</td>
                        <td className="text-xs text-ink-muted">{form.notApplicable.map(categoryLabel).join(', ') || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              ) : null}
              {generation.warnings.length > 0 ? (
                <ul className="mt-3 list-disc pl-5 text-xs text-warn">{generation.warnings.slice(0, 20).map(w => <li key={w}>{w}</li>)}</ul>
              ) : null}
            </div>
          ) : null}
        </Step>
      ) : null}

      {applicationId && can(Permissions.executionRun) ? (
        <Step n={4} id="step-4" title="Run the tests" done={lastRun?.testRunId != null}
          help="Runs every active test in the chosen browser, records evidence for each, and produces one bug report — with the security scan's findings in it too when you tick the box.">
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm">Browser
              <select className="input ml-2" value={runBrowser} onChange={e => setRunBrowser(e.target.value)}>
                <option>Chromium</option><option>Firefox</option><option>Webkit</option>
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm" title="Opens a browser window for each test on the worker's screen. A worker without a screen (Docker, a server) runs the tests headless as usual.">
              <input type="checkbox" checked={watchRun} onChange={e => setWatchRun(e.target.checked)} />
              Watch in a browser window
            </label>
            <label className="flex items-center gap-2 text-sm" title="When a critical-priority smoke test fails, the tests that have not started are recorded as not run, naming that test, instead of running against an application that is not up.">
              <input type="checkbox" checked={stopOnSmoke} onChange={e => setStopOnSmoke(e.target.checked)} />
              Stop if a critical smoke test fails
            </label>
            <label className="flex items-center gap-2 text-sm" title="Each failure is run once more. A test that passes the second time is reported as flaky and still counts as failed, because a defect that shows one time in two is still a defect.">
              <input type="checkbox" checked={judgeFlaky} onChange={e => setJudgeFlaky(e.target.checked)} />
              Repeat failures once to find flaky tests
            </label>
            <button type="button" className={nextAction === 'run' ? 'btn-primary' : 'btn-secondary'} disabled={run.isPending || !testsExist} title={!testsExist ? 'Generate the tests first (step 3)' : undefined}
              onClick={() => run.mutate({ mode: 'all' })}>
              {run.isPending ? 'Starting…' : includeSecurity ? 'Run all tests and the security scan' : 'Run all tests'}
            </button>
          </div>

          <fieldset className="mt-4 rounded-lg border border-line p-3">
            <legend className="label px-1">Security testing</legend>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={includeSecurity} onChange={e => setIncludeSecurity(e.target.checked)} disabled={!scopeAuthorised} />
              <span>
                Also run a security scan, and put its findings in the same bug report
                <span className="block text-xs text-ink-muted">
                  {scopeAuthorised
                    ? 'The scan stays within the security scope authorised for this application. Passive only observes; Standard sends safe, non-destructive checks.'
                    : <>Security testing needs the application's owner to authorise a scope first — which hosts and paths may be probed, and how hard. <Link to="/security" className="text-brand underline">Authorise it on the Security page</Link>, then come back.</>}
                </span>
              </span>
            </label>
            {includeSecurity ? (
              <label className="mt-2 flex items-center gap-2 text-sm">Scan depth
                <select className="input" value={securityProfile} onChange={e => setSecurityProfile(e.target.value)}>
                  <option value="Passive">Passive — observe only</option>
                  <option value="Standard">Standard — safe active checks</option>
                </select>
              </label>
            ) : null}
          </fieldset>

          <details className="mt-3">
            <summary className="text-sm font-medium cursor-pointer">Other ways to run</summary>
            <div className="flex flex-wrap items-center gap-2 mt-2">
              <button type="button" className="btn-secondary btn-sm" disabled={run.isPending} onClick={() => run.mutate({ mode: 'failed' })}>Run failed</button>
              <button type="button" className="btn-secondary btn-sm" disabled={run.isPending} onClick={() => run.mutate({ mode: 'impacted' })}>Run impacted by changes</button>
              <button type="button" className="btn-secondary btn-sm" disabled={run.isPending} onClick={() => run.mutate({ mode: 'regression' })}>Run regression suite</button>
              <button type="button" className="btn-secondary btn-sm" disabled={run.isPending || effective.size === 0}
                onClick={() => run.mutate({ mode: 'selection', categories: [...effective] })}>Run selected categories</button>
            </div>
            <p className="mt-2 text-xs text-ink-muted">Schedules (daily, weekly) and CI runs use the same tests: see Schedules and the CLI's <code>qanxt run</code>.</p>
          </details>

          {lastRun ? (
            <div className="mt-4 rounded-lg border border-line p-3 text-sm" role="status">
              <p>{plural(lastRun.selected, 'test')} selected. {lastRun.explanation}</p>
              {lastRun.securityNote ? <p className={`mt-1 ${lastRun.securityScanId ? 'text-ink' : 'text-warn'}`}>{lastRun.securityNote}</p> : null}
              {lastRun.testRunId ? (
                <p className="mt-2"><Link className={`${nextAction === 'follow' ? 'btn-primary' : 'btn-secondary'} btn-sm`} to={`/runs/${lastRun.testRunId}`}>Follow the run and download the bug report →</Link></p>
              ) : null}
            </div>
          ) : null}
        </Step>
      ) : null}
    </div>
  );
}

/** One numbered step: what it is for, whether it is done, and its controls. */
function Step({ n, id, title, help, done, actions, children }: {
  n: number; id: string; title: string; help: string; done: boolean; actions?: ReactNode; children: ReactNode;
}) {
  return (
    <Card id={id}
      title={<span className="flex items-center gap-2">
        <span className={`inline-flex h-7 w-7 items-center justify-center rounded-full text-sm font-semibold ${done ? 'bg-good text-white' : 'bg-brand text-white'}`} aria-hidden>{done ? <Icon name="check" className="text-white" /> : n}</span>
        <span>Step {n}: {title}</span>
      </span>}
      description={help}
      actions={actions}>
      {children}
    </Card>
  );
}
