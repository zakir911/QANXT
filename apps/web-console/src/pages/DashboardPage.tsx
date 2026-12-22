import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, LabelList, ResponsiveContainer,
  Tooltip, XAxis, YAxis
} from 'recharts';
import { apiRequest } from '../api/client';
import { useProject } from '../lib/project';
import { Card, EmptyState, ErrorNotice, Metric, PageHeader, StatusBadge } from '../components/ui';
import { formatCount, formatDuration, formatPercent, humanize, plural } from '../lib/format';
import { PALETTE } from '../lib/palette';
import { SkeletonMetrics, SkeletonTable } from '../components/feedback';
import { WorkflowStepper, type Stage } from '../components/WorkflowStepper';

interface DashboardView {
  summary: {
    totalProjects: number; totalApplications: number;
    totalTests: number; enabledTests: number; executionsInWindow: number;
    passed: number; failed: number; skipped: number; blocked: number; healed: number; flaky: number;
    passRatePercent: number; failureRatePercent: number; averageDurationMs: number;
    newFailures: number; openDefects: number; pendingHealingProposals: number;
    regressionRiskScore: number; regressionRiskRationale: string;
    applicationFailures: number; testProblems: number; environmentProblems: number;
    bugFailures?: number; reviewFailures?: number;
    proposedDefects: number;
  };
  trend: { date: string; passed: number; failed: number; healed: number; flaky: number; passRatePercent: number }[];
  topFailingTests: {
    testCaseId: string; reference: string; name: string; failureCount: number;
    executionCount: number; lastMessage?: string; category?: string; lastFailedAt?: string;
  }[];
  topUnstableTests: {
    testCaseId: string; reference: string; name: string; flakinessScore: number;
    executionCount: number; passCount: number; failCount: number;
  }[];
  failureCategories: { category: string; count: number }[];
  healing: {
    total: number; applied: number; proposed: number; approved: number;
    rejected: number; averageConfidence: number; verifiedCount: number;
  };
  security: {
    anyScanRecorded: boolean; lastScanAt?: string | null;
    applications: number; applicationsNotAuthorized: number; applicationsNeverScanned: number;
    openCritical: number; openHigh: number; openMedium: number; openLow: number; openTotal: number;
    regressions: number; unjustifiedSuppressions: number;
    summary: string;
  };
  slowestTests: { testCaseId: string; reference: string; name: string; averageDurationMs: number }[];
}

/**
 * Ten failure categories are not ten states, and they were being drawn as ten hues — a red
 * bar, an amber bar, a violet bar, two different oranges and a purple nobody chose. Each bar
 * is already named on the axis and now carries its count, so the colour was telling the
 * reader nothing the label did not.
 *
 * One bar leads. `applicationDefect` is the only category that means the application under
 * test is broken, which is the thing a QA lead acts on, so it takes the red DESIGN.md
 * reserves for a real failure. A test defect, a locator change or a flaky network is a
 * problem with the run, not a verdict on the application, and sits in a neutral step.
 */
const LEADING_CATEGORY = 'applicationDefect';
const categoryColour = (category: string) =>
  category === LEADING_CATEGORY ? PALETTE.bad : PALETTE.lineStrong;

export default function DashboardPage() {
  // Every tile opens the page that lists what it counts.
  const navigate = useNavigate();
  const { projectId, project } = useProject();

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['dashboard', projectId],
    enabled: Boolean(projectId),
    queryFn: () => apiRequest<DashboardView>(
      `/api/v1/dashboard?windowDays=30&projectId=${projectId}`),
    refetchInterval: 30_000
  });

  // A new account has no project, so the query never runs and `data` stays undefined. That
  // used to fall through to `return null`, which rendered the navigation, the footer and
  // about a thousand pixels of nothing — the first screen anybody sees after signing up.
  // Every other page in the console has an empty state; this one is the one that needed it
  // most and was the only one without.
  if (!projectId) {
    return (
      <>
        <PageHeader
          title="Welcome to QA NXT"
          description="Point it at a web application and it explores the application, writes the tests, runs them in a real browser and keeps the evidence"
        />
        <Card>
          <EmptyState
            title="Create a project to begin"
            description="A project groups the applications, tests and quality rules for one product. After that you add the application and its sign-in, and discovery maps it for you."
            action={<Link to="/projects" className="btn-primary">Create your first project</Link>}
          />
          <ol className="mx-auto mt-2 mb-8 max-w-md space-y-2 text-sm text-ink-muted">
            <li><span className="font-medium text-ink">1. Project</span> — the product you are testing.</li>
            <li><span className="font-medium text-ink">2. Application</span> — its address and a sign-in.</li>
            <li><span className="font-medium text-ink">3. Discovery</span> — it maps the screens and forms.</li>
            <li><span className="font-medium text-ink">4. Testing</span> — it writes the tests and runs them.</li>
          </ol>
        </Card>
      </>
    );
  }

  if (isLoading) return (
    <>
      <PageHeader title="Quality dashboard" description={project?.name ?? 'All projects'} />
      <SkeletonMetrics count={4} label="Loading quality metrics" />
      <div className="mt-6"><SkeletonTable rows={5} columns={4} label="" /></div>
    </>
  );
  if (error) return <ErrorNotice error={error} onRetry={() => void refetch()} />;

  // A project that exists but has no run yet. Also silence before this.
  if (!data) {
    return (
      <>
        <PageHeader title="Dashboard" description={project?.name ?? undefined} />
        <Card>
          <EmptyState
            title="Nothing has run yet"
            description="Add an application to this project and run discovery against it. The numbers here appear after the first test run."
            action={<Link to="/applications" className="btn-primary">Add an application</Link>}
          />
        </Card>
      </>
    );
  }

  const { summary } = data;
  /**
   * Whether the failing-test list actually has a frequency to rank by. With one run in the
   * window every test fails once, and ten rows reading "1 failure" under the heading "Most
   * frequent failures / Where to look first" tell a reader the top one matters most. It does
   * not; the order is whatever the query returned.
   */
  const rankedByFrequency =
    data?.topFailingTests?.length
      ? new Set(data.topFailingTests.map(t => t.failureCount)).size > 1
      : false;

  /**
   * The workflow, with each stage's state read off the records rather than assumed.
   *
   * "Done" here means the records show it happened, never that the screen exists. A stage
   * with nothing behind it reads as not started, which is the honest answer and the one a
   * first-time user needs.
   */
  const stages: Stage[] = [
    { label: 'Projects', to: '/projects',
      state: summary.totalProjects > 0 ? 'done' : 'current',
      detail: plural(summary.totalProjects, 'project') },
    { label: 'Applications', to: '/applications',
      state: summary.totalApplications > 0 ? 'done' : summary.totalProjects > 0 ? 'current' : 'todo',
      detail: plural(summary.totalApplications, 'application') },
    { label: 'Discovery', to: '/discovery',
      state: summary.totalTests > 0 ? 'done' : summary.totalApplications > 0 ? 'current' : 'todo',
      detail: summary.totalTests > 0 ? 'mapped' : 'not run yet' },
    { label: 'Tests', to: '/testing',
      state: summary.totalTests > 0 ? 'done' : 'todo',
      detail: plural(summary.totalTests, 'test') },
    { label: 'Runs', to: '/runs',
      state: summary.executionsInWindow > 0 ? 'done' : summary.totalTests > 0 ? 'current' : 'todo',
      detail: plural(summary.executionsInWindow, 'execution') },
    { label: 'Security', to: '/security',
      state: !data.security.anyScanRecorded ? 'todo'
        : data.security.openCritical > 0 ? 'attention' : 'done',
      detail: data.security.anyScanRecorded
        ? plural(data.security.openTotal, 'open finding')
        : 'never scanned' },
    { label: 'Defects', to: '/defects',
      state: summary.openDefects + summary.proposedDefects > 0 ? 'attention' : summary.executionsInWindow > 0 ? 'done' : 'todo',
      detail: summary.proposedDefects > 0 ? `${formatCount(summary.proposedDefects)} to review`
        : summary.openDefects > 0 ? `${plural(summary.openDefects, 'open defect')}` : 'none open' },
    { label: 'Coverage', to: '/coverage',
      state: summary.executionsInWindow > 0 ? 'done' : 'todo',
      detail: summary.executionsInWindow > 0 ? `${formatPercent(summary.passRatePercent)} pass rate` : 'nothing measured' }
  ];

  /** The first stage that is not finished, so the screen names one thing to do. */
  const firstOpen = stages.find(stage => stage.state === 'current')
    ?? stages.find(stage => stage.state === 'attention')
    ?? stages.find(stage => stage.state === 'todo');
  const nextAction = firstOpen && {
    label: `Go to ${firstOpen.label}`,
    to: firstOpen.to,
    // The detail is already a phrase about the stage ("never scanned", "3 open defects"),
    // so it reads as the reason on its own. Wrapping it produced "this project is at never
    // scanned".
    why: firstOpen.state === 'attention'
      ? `${firstOpen.detail}, waiting on a decision`
      : firstOpen.detail
  };

  const riskTone = summary.regressionRiskScore >= 60 ? 'bad'
    : summary.regressionRiskScore >= 30 ? 'warn' : 'good';

  return (
    <>
      <PageHeader
        title="Quality dashboard"
        description={`${project ? project.name : 'All projects'} · the last 30 days`}
      />

      {summary.executionsInWindow === 0 ? (
        <Card>
          <EmptyState
            title="No executions in this window"
            description="Nothing has run in the last 30 days, so there are no metrics to show. Every number here is computed from stored executions — none of it is estimated."
            action={<Link to="/runs" className="btn-primary">Go to test runs</Link>}
          />
        </Card>
      ) : (
        <>
          {/* Where this project has got to, above the numbers. A reader who has never used
              the product needs the shape of the job before they need its figures. */}
          <div className="mb-6">
            <WorkflowStepper stages={stages} nextAction={nextAction || undefined} />
          </div>

          {/* What is in view, and the two counts that decide whether somebody acts today.
              Every figure here comes from the payload; none is computed in the browser. */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-4">
            <Metric label="Projects" value={formatCount(summary.totalProjects)}
                    onClick={() => navigate('/projects')} hint="in view" />
            <Metric label="Applications" value={formatCount(summary.totalApplications)}
                    onClick={() => navigate('/applications')} hint="under test" />
            <Metric label="Critical findings" value={data.security.openCritical}
                    tone={data.security.openCritical > 0 ? 'bad' : 'neutral'}
                    onClick={() => navigate('/security')}
                    hint={data.security.anyScanRecorded
                      ? `${data.security.openHigh} high, ${data.security.openMedium} medium, ${data.security.openLow} low`
                      : 'no scan recorded'} />
            {/* One tile for "what is wrong with the application", as on the run page. A separate
                "Failed: the application 15" beside "Open defects 8" read as two competing answers;
                the failing tests are the detail behind the bugs, so they are its hint. */}
            {/* Confirmed and proposed together, so the figure agrees with "Bugs found" on the run
                page; how many still want a person's review is the hint. "0, 9 more to review" read
                as no bugs. */}
            <Metric label="Open bugs" value={formatCount(summary.openDefects + summary.proposedDefects)}
                    tone={summary.openDefects + summary.proposedDefects > 0 ? 'bad' : 'neutral'}
                    onClick={() => navigate('/defects')}
                    hint={[
                      (summary.bugFailures ?? 0) > 0
                        ? `from ${formatCount(summary.bugFailures ?? 0)} failing ${summary.bugFailures === 1 ? 'test' : 'tests'}`
                        : 'no bug in the application found',
                      summary.proposedDefects > 0 ? `${formatCount(summary.proposedDefects)} to confirm` : null,
                      (summary.reviewFailures ?? 0) > 0 ? `${formatCount(summary.reviewFailures ?? 0)} more ${summary.reviewFailures === 1 ? 'failure needs' : 'failures need'} a look` : null
                    ].filter(Boolean).join(' · ')} />
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-4">
            <Metric label="Pass rate" onClick={() => navigate('/runs')} value={formatPercent(summary.passRatePercent)}
                    tone={summary.passRatePercent >= 95 ? 'good' : summary.passRatePercent >= 80 ? 'warn' : 'bad'}
                    hint={`${formatCount(summary.passed + summary.healed)} of ${formatCount(summary.passed + summary.applicationFailures + summary.healed)} that ran`} />
            <Metric label="Healed" onClick={() => navigate('/healing')} value={summary.healed} tone={summary.healed > 0 ? 'info' : 'neutral'}
                    hint={`${plural(summary.pendingHealingProposals, 'proposal')} awaiting review`} />
            <Metric label="Regression risk" onClick={() => navigate('/coverage')} value={`${summary.regressionRiskScore}/100`} tone={riskTone}
                    hint={summary.regressionRiskRationale} />
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-6">
            <Metric label="Total tests" onClick={() => navigate('/repository')} value={formatCount(summary.totalTests)} hint={`${formatCount(summary.enabledTests)} enabled`} />
            <Metric label="Executions" onClick={() => navigate('/runs')} value={formatCount(summary.executionsInWindow)}
                    hint={`avg ${formatDuration(summary.averageDurationMs)}`} />
            <Metric label="Blocked" onClick={() => navigate('/runs')} value={summary.blocked} tone={summary.blocked > 0 ? 'warn' : 'neutral'}
                    hint="preconditions not met" />
            {/* Not "Could not run": the runs list uses that phrase for blocked tests too, and one
                run read "8 could not run" there beside "Could not run 0" here. */}
            <Metric label="Failed: test or environment" onClick={() => navigate('/failures')}
                    value={summary.testProblems + summary.environmentProblems}
                    tone={summary.testProblems + summary.environmentProblems > 0 ? 'warn' : 'neutral'}
                    hint={`${summary.testProblems} test, ${summary.environmentProblems} environment; not bugs`} />
          </div>

          <div className="grid gap-4 lg:grid-cols-3 mb-4">
            <Card title="Execution trend" description="Verdicts per day" className="lg:col-span-2">
              {data.trend.length < 2 ? (
                <p className="text-sm text-ink-muted py-8 text-center">
                  {data.trend.length === 0
                    ? 'Nothing has run in this window yet'
                    : `A trend needs two days; this window holds one (${data.trend[0]?.date})`}
                </p>
              ) : (
                <ResponsiveContainer width="100%" height={240}>
                  <AreaChart data={data.trend} margin={{ top: 4, right: 8, bottom: 0, left: -20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke={PALETTE.line} vertical={false} />
                    <XAxis dataKey="date" stroke={PALETTE.inkSubtle} fontSize={12} tickLine={false} axisLine={false} />
                    <YAxis stroke={PALETTE.inkSubtle} fontSize={12} tickLine={false} axisLine={false} allowDecimals={false} />
                    <Tooltip contentStyle={{ borderRadius: 8, border: `1px solid ${PALETTE.line}`, fontSize: 13 }} />
                    <Area type="monotone" dataKey="passed" stackId="1" stroke={PALETTE.good} fill={PALETTE.good} fillOpacity={0.25} name="Passed" />
                    <Area type="monotone" dataKey="healed" stackId="1" stroke={PALETTE.info} fill={PALETTE.info} fillOpacity={0.25} name="Healed" />
                    <Area type="monotone" dataKey="failed" stackId="1" stroke={PALETTE.bad} fill={PALETTE.bad} fillOpacity={0.25} name="Failed" />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </Card>

            <Card title="Failure categories" description="What is actually going wrong">
              {data.failureCategories.length === 0 ? (
                <p className="text-sm text-ink-muted py-8 text-center">No failures in this window.</p>
              ) : (
                <ResponsiveContainer width="100%" height={240}>
                  <BarChart data={data.failureCategories} layout="vertical" margin={{ left: 40, right: 12 }}>
                    <XAxis type="number" hide allowDecimals={false} />
                    <YAxis type="category" dataKey="category" width={120} stroke={PALETTE.inkMuted} fontSize={11}
                           tickLine={false} axisLine={false} tickFormatter={humanize} />
                    <Tooltip contentStyle={{ borderRadius: 8, border: `1px solid ${PALETTE.line}`, fontSize: 13 }}
                             formatter={(value: number) => [value, 'failures']}
                             labelFormatter={humanize} />
                    <Bar dataKey="count" radius={[0, 4, 4, 0]}>
                      {/* The count sits on the bar. Before this it existed only in the
                          tooltip, so the chart showed which category was biggest and
                          refused to say by how much — and a printed pack has no hover. */}
                      <LabelList dataKey="count" position="right" fontSize={11} fill={PALETTE.inkMuted} />
                      {data.failureCategories.map(entry => (
                        <Cell key={entry.category} fill={categoryColour(entry.category)} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              )}
            </Card>
          </div>

          {/* items-start, so each card is as tall as its own content. Stretched to match,
              the "Least stable tests" card became a 780px box holding one sentence next to a
              ten-row list — a dead band that read as something failing to load. */}
          <div className="grid gap-4 lg:grid-cols-2 items-start">
            <Card title={rankedByFrequency ? 'Most frequent failures' : 'Failing tests'}
                  description={rankedByFrequency
                    ? 'Where to look first'
                    : `Each of these failed ${data.topFailingTests[0]?.failureCount === 1 ? 'once' : 'the same number of times'} in this window, so there is no frequency to rank by`}>
              {data.topFailingTests.length === 0 ? (
                <p className="text-sm text-ink-muted py-6 text-center">Nothing is failing.</p>
              ) : (
                <ul className="divide-y divide-line">
                  {data.topFailingTests.map(test => (
                    <li key={test.testCaseId} className="py-2.5 first:pt-0 last:pb-0">
                      <div className="flex items-start justify-between gap-3">
                        <Link to={`/tests/${test.testCaseId}`} className="text-sm font-medium text-brand hover:underline">
                          {test.reference} {test.name}
                        </Link>
                        <span className="font-mono text-xs text-ink-muted tabular-nums shrink-0">
                          {plural(test.failureCount, 'failure')}
                        </span>
                      </div>
                      {test.category && <div className="mt-1"><StatusBadge status={test.category} /></div>}
                      {test.lastMessage && (
                        <p className="mt-1 text-xs text-ink-muted line-clamp-2">{test.lastMessage}</p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card title="Least stable tests"
                  description="Tests whose verdict keeps changing — these erode trust in the suite">
              {data.topUnstableTests.length === 0 ? (
                <p className="text-sm text-ink-muted py-6 text-center">
                  Every test that ran more than once produced a consistent result.
                </p>
              ) : (
                <ul className="divide-y divide-line">
                  {data.topUnstableTests.map(test => (
                    <li key={test.testCaseId} className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3">
                      <Link to={`/tests/${test.testCaseId}`} className="text-sm font-medium text-brand hover:underline">
                        {test.reference} {test.name}
                      </Link>
                      <span className="text-xs text-ink-muted tabular-nums shrink-0">
                        {test.flakinessScore}/100 over {test.executionCount} runs
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            {/*
              Security sits beside self-healing rather than on a page of its own, because the
              brief asks for it to be first-class alongside everything else here — and because
              the number that matters most is one nobody would go looking for: how many
              applications have never been scanned. A project with three findings and two
              applications nobody pointed a scanner at is in a very different state from one
              with three findings and full coverage, and without that count they look the same.
            */}
            <Card
              title="Security"
              description="Findings, and what has not been scanned"
              actions={<Link to="/security" className="btn btn-secondary btn-sm">Open</Link>}
            >
              {!data.security.anyScanRecorded ? (
                <div data-testid="dashboard-security-unscanned">
                  <StatusBadge status="not measured" />
                  <p className="mt-2 text-sm text-ink">{data.security.summary}</p>
                </div>
              ) : (
                <>
                  <dl className="grid grid-cols-3 gap-4" data-testid="dashboard-security">
                    <div className="kv">
                      <dt>Open</dt>
                      <dd className={`text-lg font-semibold ${data.security.openTotal > 0 ? 'text-warn' : 'text-good'}`}>
                        {data.security.openTotal}
                      </dd>
                    </div>
                    <div className="kv">
                      <dt>Critical</dt>
                      <dd className={`text-lg font-semibold ${data.security.openCritical > 0 ? 'text-bad' : ''}`}>
                        {data.security.openCritical}
                      </dd>
                    </div>
                    <div className="kv">
                      <dt>High</dt>
                      <dd className={`text-lg font-semibold ${data.security.openHigh > 0 ? 'text-bad' : ''}`}>
                        {data.security.openHigh}
                      </dd>
                    </div>
                    <div className="kv">
                      <dt>Regressions</dt>
                      <dd className={`text-lg font-semibold ${data.security.regressions > 0 ? 'text-bad' : ''}`}>
                        {data.security.regressions}
                      </dd>
                    </div>
                    {/* The count that is usually missing, and the reason this card exists. */}
                    <div className="kv">
                      <dt>Never scanned</dt>
                      <dd className={`text-lg font-semibold ${data.security.applicationsNeverScanned > 0 ? 'text-warn' : ''}`}>
                        {data.security.applicationsNeverScanned}
                      </dd>
                    </div>
                    <div className="kv">
                      <dt>Not authorized</dt>
                      <dd className={`text-lg font-semibold ${data.security.applicationsNotAuthorized > 0 ? 'text-warn' : ''}`}>
                        {data.security.applicationsNotAuthorized}
                      </dd>
                    </div>
                  </dl>
                  <p className="mt-3 text-xs text-ink-muted">{data.security.summary}</p>
                </>
              )}
            </Card>

            <Card title="Self-healing" description="Locator repairs and their review state">
              <dl className="grid grid-cols-3 gap-4">
                <div className="kv"><dt>Total</dt><dd className="text-lg font-semibold">{data.healing.total}</dd></div>
                <div className="kv"><dt>Applied in run</dt><dd className="text-lg font-semibold text-info">{data.healing.applied}</dd></div>
                <div className="kv"><dt>Awaiting review</dt><dd className="text-lg font-semibold text-warn">{data.healing.proposed}</dd></div>
                <div className="kv"><dt>Approved</dt><dd className="text-lg font-semibold text-good">{data.healing.approved}</dd></div>
                <div className="kv"><dt>Rejected</dt><dd className="text-lg font-semibold">{data.healing.rejected}</dd></div>
                <div className="kv"><dt>Avg confidence</dt><dd className="text-lg font-semibold">{data.healing.averageConfidence}%</dd></div>
              </dl>
              {data.healing.total > 0 && (
                <p className="mt-3 text-xs text-ink-muted">
                  {data.healing.verifiedCount} of {data.healing.total} were verified by re-running the action they replaced.
                </p>
              )}
              {data.healing.proposed > 0 && (
                <Link to="/healing" className="btn-secondary btn-sm mt-3">Review proposals</Link>
              )}
            </Card>

            <Card title="Slowest tests" description="Average duration">
              {data.slowestTests.length === 0 ? (
                <p className="text-sm text-ink-muted py-6 text-center">No timing data yet.</p>
              ) : (
                <ul className="divide-y divide-line">
                  {data.slowestTests.map(test => (
                    <li key={test.testCaseId} className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3">
                      <Link to={`/tests/${test.testCaseId}`} className="text-sm font-medium text-brand hover:underline">
                        {test.reference} {test.name}
                      </Link>
                      <span className="text-xs text-ink-muted tabular-nums shrink-0">
                        {formatDuration(test.averageDurationMs)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </>
      )}
    </>
  );
}
