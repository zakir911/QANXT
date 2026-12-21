import { describe, expect, test, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const apiRequest = vi.fn();
const apiDownload = vi.fn();
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return {
    ...actual,
    apiRequest: (path: string, options?: unknown) => apiRequest(path, options),
    apiDownload: (path: string, name: string) => apiDownload(path, name)
  };
});

const permissions = { current: new Set<string>() };
vi.mock('../lib/auth', async () => {
  const actual = await vi.importActual<typeof import('../lib/auth')>('../lib/auth');
  return { ...actual, useAuth: () => ({ can: (p: string) => permissions.current.has(p) }) };
});

vi.mock('../lib/project', async () => {
  const actual = await vi.importActual<typeof import('../lib/project')>('../lib/project');
  return { ...actual, useProject: () => ({ projectId: 'project-1' }) };
});

const SecurityPage = (await import('./SecurityPage')).default;
const SecurityScanPage = (await import('./SecurityScanPage')).default;

const APPLICATIONS = [{ id: 'app-1', name: 'Access control lab' }];

const SCOPE = {
  id: 'scope-1', applicationId: 'app-1', enabled: true,
  authorizationNote: 'Authorized by Ada for the QA environment, reviewed 2026-09-01.',
  authorizedByUserId: 'user-1', authorizedAt: '2026-09-20T09:00:00Z',
  allowedDomains: '127.0.0.1', allowActiveTesting: true,
  allowDestructiveTesting: false, allowProduction: false
};

const FINDING = {
  id: 'finding-1', reference: 'SF-1', category: 'BOLA',
  title: 'alice can read a resource owned by bob',
  severity: 'high', confidence: 'high', status: 'confirmed',
  cwe: 'CWE-639', owaspWebCategory: 'A01:2021',
  endpoint: '/api/accounts/{id}', parameter: 'id', observedAsRole: 'alice',
  firstSeenAt: '2026-09-20T09:00:00Z', lastSeenAt: '2026-09-23T09:00:00Z',
  isNew: false, isRegression: false, dispositionNote: null
};

const trend = (overrides: Record<string, unknown> = {}) => ({
  applicationId: 'app-1',
  points: [
    { scanId: 's1', reference: 'SCAN-1', at: '2026-09-21T09:00:00Z', profile: 'standard',
      critical: 0, high: 2, medium: 1, low: 0, informational: 0, newFindings: 3, regressions: 0,
      checksConfigured: 5, checksExecuted: 5, requestsIssued: 120, requestsBlocked: 0,
      comparableToPrevious: true, notComparableBecause: null },
    { scanId: 's2', reference: 'SCAN-2', at: '2026-09-23T09:00:00Z', profile: 'standard',
      critical: 0, high: 1, medium: 0, low: 0, informational: 0, newFindings: 0, regressions: 0,
      checksConfigured: 5, checksExecuted: 1, requestsIssued: 12, requestsBlocked: 0,
      comparableToPrevious: false,
      notComparableBecause: "This scan executed 1 check(s) against the previous scan's 5. A drop in "
        + 'findings cannot be read as an improvement.' }
  ],
  openNow: 1, openCritical: 0, openHigh: 1,
  medianDaysToResolution: null, resolvedCount: 0,
  summary: '1 open finding(s) across 2 scan(s). This describes what those scans reached; areas they '
    + 'did not reach are untested, not clean. 1 of 2 scan(s) are not comparable to the one before them.',
  ...overrides
});

const SCAN = {
  id: 's2', reference: 'SCAN-2', profile: 'standard', status: 'completed', applicationId: 'app-1', durationMs: 95_000,
  requestsIssued: 12, requestsBlocked: 0, testsExecuted: 1, testsSkipped: 4,
  startedAt: '2026-09-23T09:00:00Z', findings: [FINDING],
  gate: {
    outcome: 'review', blocked: false,
    summary: 'NEEDS REVIEW. 1 open finding(s) (1 high) from 1 of 5 configured check(s).',
    rules: [
      { name: 'A security scan ran', passed: true, measured: true, explanation: '12 request(s) issued.' },
      { name: 'Enough of the configured checks executed', passed: false, measured: true,
        explanation: '1 of 5 configured check(s) executed (20%; the policy requires 80%).' }
    ],
    reasons: ['Only 1 of 5 configured check(s) executed.']
  }
};

const STARTED = {
  securityScanId: 's3', reference: 'SCAN-3', queue: 'qanxt:security', jobId: '1-0',
  targets: 5, checksToRun: 3, checksConfigured: 3,
  summary: 'Queued SCAN-3: 3 of 3 implied check(s) across 5 discovered target(s).'
};

/** The queued scan, before any worker has touched it. */
const QUEUED = {
  ...SCAN, id: 's3', reference: 'SCAN-3', status: 'queued',
  requestsIssued: 0, testsExecuted: 0, testsSkipped: 0, findings: [],
  gate: {
    outcome: 'review', blocked: false,
    summary: 'NOT SCANNED. No security tests were executed for this build, so nothing is known '
      + 'about its security posture from QA NXT.',
    rules: [], reasons: []
  }
};

const SURFACE = {
  applicationId: 'app-1',
  items: [{
    kind: 'endpoint', id: 'i1', identifier: '/api/accounts/{id}', httpMethod: 'GET',
    requiresAuthentication: true, changesState: false, acceptsInput: false,
    acceptsFileUpload: false, carriesObjectIdentifier: true, carriesUrlParameter: false,
    parameters: ['id'], relevantChecks: ['authz.bola', 'api.excessive-data'],
    why: 'an endpoint the UI called, carrying an object identifier'
  }],
  pagesInGraph: 4, endpointsInGraph: 1, graphLastSeenAt: '2026-09-23T09:00:00Z',
  caveats: [
    'This is what discovery walked, not the application. Anything a crawl did not reach is '
    + 'absent from this surface and is untested rather than safe.'
  ],
  checksImplied: ['authz.bola', 'api.excessive-data'],
  summary: '1 item(s) from 4 page(s) and 1 endpoint(s). Together they imply 2 security check(s).'
};

function route(path: string, overrides: Record<string, unknown> = {}) {
  if (path.startsWith('/api/v1/applications')) return APPLICATIONS;
  if (path.includes('/surface')) return overrides.surface ?? SURFACE;
  if (path.includes('/scope')) {
    if (overrides.noScope) throw new Error('404');
    return SCOPE;
  }
  if (path.includes('/trend')) return overrides.trend ?? trend();
  if (path === '/api/v1/security/scans/start') {
    if (overrides.startRefusal) throw overrides.startRefusal;
    return STARTED;
  }
  // One scan by id: the scan page's own scan, or the queued one the list watches after starting it.
  if (path === '/api/v1/security/scans/s2') return overrides.scan ?? SCAN;
  if (/\/security\/scans\/[^?]+$/.test(path)) return overrides.queuedScan ?? QUEUED;
  if (path.includes('/scans')) return overrides.scans ?? [SCAN];
  if (path.includes('/findings')) return overrides.findings ?? [FINDING];
  throw new Error(`unexpected call to ${path}`);
}

function renderPage(overrides: Record<string, unknown> = {}) {
  return renderAt('/security', overrides);
}

/** A scan's own page, reached the way a reader reaches it: from its row in the list. */
function renderScan(overrides: Record<string, unknown> = {}) {
  return renderAt('/security/scans/s2', overrides);
}

function renderAt(at: string, overrides: Record<string, unknown>) {
  apiRequest.mockImplementation((path: string, options?: { body?: unknown }) => {
    // apiRequest serialises the body itself, so a caller passing an already-stringified one
    // double-encodes it and the API rejects the request. A mocked transport accepts either
    // shape happily, which is exactly how that shipped here unnoticed — so the mock is strict
    // about it instead.
    if (typeof options?.body === 'string') {
      return Promise.reject(new Error(
        `${path} was sent an already-serialised body. apiRequest stringifies it, so this arrives `
        + 'at the API as a JSON string rather than an object and is refused.'));
    }
    try { return Promise.resolve(route(path, overrides)); }
    catch (error) { return Promise.reject(error); }
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/security" element={<SecurityPage />} />
          <Route path="/security/scans/:scanId" element={<SecurityScanPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>);
}

beforeEach(() => {
  apiRequest.mockReset();
  apiDownload.mockReset();
  permissions.current = new Set(['security:read', 'security:triage', 'security:scan']);
});

describe('SecurityPage: the list of scans', () => {
  test('a reader without security:read is told why, not shown an empty page', async () => {
    permissions.current = new Set(['project:read']);
    renderPage();

    expect(await screen.findByText(/do not have access to security findings/i)).toBeInTheDocument();
    // The reason matters as much as the refusal: somebody has to know which permission to ask for.
    expect(screen.getByText(/security:read/)).toBeInTheDocument();
  });

  test('an application with no scope is described as unauthorized, not unconfigured', async () => {
    renderPage({ noScope: true });

    expect(await screen.findByText(/has not been authorized for security testing/i)).toBeInTheDocument();
    expect(screen.getByText(/until somebody writes one, nothing here can be scanned/i)).toBeInTheDocument();
  });

  test('an application with no scans says nothing has been tested, never that it is clean', async () => {
    renderPage({
      trend: trend({ points: [], openNow: 0, openCritical: 0, openHigh: 0,
        summary: 'No security scan has been recorded for this application. That is not a clean '
          + 'result: nothing has been tested.' }),
      scans: [], findings: []
    });

    // The list is where a reader lands, so the list says it; the trend is not drawn at all
    // rather than drawing an empty chart beside it.
    expect(await screen.findByRole('heading', { name: /Nothing has been scanned/i })).toBeInTheDocument();
    expect(screen.getByText(/This is not a clean result/i)).toBeInTheDocument();
    expect(screen.getByText(/says nothing about the application/i)).toBeInTheDocument();
  });

  test('a scan that is not comparable to the one before it is labelled, not smoothed over', async () => {
    renderPage();

    const chart = await screen.findByTestId('security-trend');
    expect(chart).toBeInTheDocument();
    // Two points, one flagged. A falling bar that nobody marks is the failure mode.
    expect(screen.getByText('not comparable')).toBeInTheDocument();
    expect(screen.getByText(/1\/5 checks/)).toBeInTheDocument();
  });

  test('a queued scan is never drawn as a result', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByTestId('security-start-scan'));

    const note = await screen.findByTestId('security-queued-note');
    expect(note).toHaveTextContent(/has not run yet/i);
    expect(note).toHaveTextContent(/nothing here should be read as a result/i);
    // The gate summary of a completed scan must not be borrowed for one that has not run.
    expect(screen.queryByTestId('security-reported')).not.toBeInTheDocument();
  });

  test('once the worker reports, the scan says what the gate decided', async () => {
    const user = userEvent.setup();
    renderPage({ queuedScan: { ...SCAN, id: 's3', reference: 'SCAN-3' } });

    await user.click(await screen.findByTestId('security-start-scan'));

    const reported = await screen.findByTestId('security-reported');
    expect(reported).toHaveTextContent(/NEEDS REVIEW/i);
    expect(screen.queryByTestId('security-queued-note')).not.toBeInTheDocument();
    // Short, with the way to the scan, rather than the gate's whole paragraph.
    expect(within(reported).getByRole('link', { name: 'Open the scan' })).toHaveAttribute('href', '/security/scans/s3');
    expect(reported).not.toHaveTextContent(/1 open finding\(s\)/);
  });

  test('a refused scan shows the reason the API gave, not a generic failure', async () => {
    const user = userEvent.setup();
    const { ApiError } = await import('../api/client');
    renderPage({
      startRefusal: new ApiError(
        'Nothing has been discovered for this application, so there is nowhere to point a security '
        + 'check. Run discovery first.',
        400, 'validation_failed')
    });

    await user.click(await screen.findByTestId('security-start-scan'));

    // The refusal is the useful part of this control. "Something went wrong" would send
    // somebody to an engineer for an answer already in the response.
    expect(await screen.findByTestId('security-start-refused'))
      .toHaveTextContent(/Run discovery first/i);
  });

  test('the attack surface names its caveats before it lists anything', async () => {
    renderPage();

    const caveats = await screen.findByTestId('security-surface-caveats');
    // Order matters on this page more than anywhere else. A reader who takes the item list as
    // complete treats everywhere else as safe, and nothing here has looked at anywhere else.
    expect(caveats).toHaveTextContent(/untested rather than safe/i);

    const summary = screen.getByTestId('security-surface-summary');
    expect(caveats.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_PRECEDING)
      .toBeTruthy();
  });

  test('each surface item says why it is there, in terms a reader can disagree with', async () => {
    renderPage();

    const table = await screen.findByTestId('security-surface');
    expect(table).toHaveTextContent('/api/accounts/{id}');
    // The reason, not just the verdict: a surface nobody can argue with is one nobody checks.
    expect(table).toHaveTextContent(/carrying an object identifier/i);
    expect(table).toHaveTextContent('authz.bola');
  });

  test('a reader without security:scan is not offered the control', async () => {
    permissions.current = new Set(['security:read']);
    renderPage();

    await screen.findByTestId('security-scans');
    expect(screen.queryByTestId('security-start-scan')).not.toBeInTheDocument();
  });

  test('every scan is a row that opens its own page, with its findings, coverage and gate', async () => {
    const passed = { ...SCAN, id: 's1', reference: 'SCAN-1', findings: [], durationMs: 60_000,
      checksConfigured: ['a', 'b'], checksExecuted: ['a', 'b'],
      gate: { ...SCAN.gate, outcome: 'pass', rules: [{ name: 'Enough of the configured checks executed', passed: true, measured: true, explanation: '2 of 2.' }] } };
    renderPage({ scans: [{ ...SCAN, checksConfigured: ['a', 'b', 'c', 'd', 'e'], checksExecuted: ['a'] }, passed] });

    const table = await screen.findByTestId('security-scans');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByRole('link', { name: 'SCAN-2' })).toHaveAttribute('href', '/security/scans/s2');
    expect(rows[0]).toHaveTextContent('1 · 1 high');
    // A partial scan's coverage is amber, so "nothing found" from one check is not read as clean.
    expect(within(rows[0]!).getByText('1 of 5')).toHaveClass('text-warn');
    expect(within(rows[1]!).getByText('2 of 2')).not.toHaveClass('text-warn');
    expect(rows[1]).toHaveTextContent('none');
    // The list carries no finding detail and no gate paragraph: those are on the scan's page.
    expect(screen.queryByTestId('security-findings')).not.toBeInTheDocument();
    expect(screen.queryByTestId('security-gate-summary')).not.toBeInTheDocument();
  });

  test('a queued scan in the list has no findings count and no gate', async () => {
    renderPage({ scans: [{ ...QUEUED, findings: [FINDING] }, SCAN] });

    const rows = within(await screen.findByTestId('security-scans')).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('SCAN-3');
    expect(rows[0]).not.toHaveTextContent('1 · 1 high');
    expect(rows[0]).not.toHaveTextContent(/of \d/);
  });

  test('the tiles count scans and press through to the ones that need attention', async () => {
    const user = userEvent.setup();
    const passed = { ...SCAN, id: 's1', reference: 'SCAN-1', findings: [], checksConfigured: ['a'], checksExecuted: ['a'],
      gate: { ...SCAN.gate, outcome: 'pass' } };
    renderPage({ scans: [{ ...SCAN, checksConfigured: ['a', 'b', 'c', 'd', 'e'], checksExecuted: ['a'] }, passed] });

    const tiles = await screen.findByTestId('security-tiles');
    const tile = (label: string) => within(tiles).getByText(label).closest('button')!;
    expect(tile('Scans')).toHaveTextContent('2');
    expect(tile('Gate did not pass')).toHaveTextContent('1');
    expect(tile('Ran part of their checks')).toHaveTextContent('1');

    await user.click(tile('Gate did not pass'));
    const table = screen.getByTestId('security-scans');
    expect(within(table).getByText('SCAN-2')).toBeInTheDocument();
    expect(within(table).queryByText('SCAN-1')).not.toBeInTheDocument();
  });

  test('the list opens with the verdict of the latest scan that reported, and links to it', async () => {
    renderPage({ scans: [QUEUED, SCAN] });

    expect(await screen.findByTestId('security-verdict')).toHaveTextContent('1 open finding (1 high), and only 1 of 5 checks ran, so there may be more.');
    const from = screen.getByTestId('security-verdict').nextElementSibling as HTMLElement;
    expect(from).toHaveTextContent('From SCAN-2');
    expect(within(from).getByRole('link', { name: 'SCAN-2' })).toHaveAttribute('href', '/security/scans/s2');
  });

  test('the authorization is one press away rather than a section the scans sit under', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByTestId('security-scans');
    expect(screen.queryByTestId('security-scope-line')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('security-authorization'));
    expect(screen.getByTestId('security-scope-line')).toHaveTextContent(/active testing permitted/);
  });
});

describe('SecurityScanPage: one scan', () => {
  test('a reader without security:read is told why, not shown the scan', async () => {
    permissions.current = new Set(['project:read']);
    renderScan();
    expect(await screen.findByText(/do not have access to security findings/i)).toBeInTheDocument();
    expect(apiRequest).not.toHaveBeenCalledWith('/api/v1/security/scans/s2', undefined);
  });

  test('an empty findings list after a real scan is qualified rather than reported as secure', async () => {
    renderScan({ scan: { ...SCAN, findings: [] } });

    expect(await screen.findByText(/not a statement that the application is secure/i)).toBeInTheDocument();
    expect(screen.getByText(/untested rather than clean/i)).toBeInTheDocument();
  });

  test('the page opens with one verdict, and a zero from a partial scan says so beside it', async () => {
    renderScan({
      scan: { ...SCAN, findings: [], checksConfigured: Array.from({ length: 32 }, (_, i) => `c${i}`),
        checksExecuted: ['c0', 'c1', 'c2', 'c3', 'c4'] }
    });

    expect(await screen.findByTestId('security-verdict'))
      .toHaveTextContent('Not enough was tested to call this clean: only 5 of 32 checks ran.');
    expect(screen.getByText('5 of 32')).toBeInTheDocument();
    expect(screen.getByText('27 did not run, reasons below')).toBeInTheDocument();
    expect(screen.getAllByText('of the 5 checks that ran')).toHaveLength(3);
  });

  test('why checks did not run is grouped by what fixes it, with every line still there', async () => {
    const untestedAreas = [
      'injection.sql on /search: Refused by the scope guard: The scope does not permit active testing..',
      'injection.xss on /search: Refused by the scope guard: The scope does not permit active testing..',
      'authz.bola on /orders/{id}: Not evaluated: the owning and intruding identities are the same one.'
    ];
    renderScan({ scan: { ...SCAN, untestedAreas, checksConfigured: ['a', 'b', 'c', 'd', 'e'], checksExecuted: ['a'] } });

    const table = await screen.findByTestId('security-untested');
    expect(screen.getByRole('heading', { name: 'Why 4 checks did not run' })).toBeInTheDocument();
    expect(within(table).getByText('The authorization does not permit active testing')).toBeInTheDocument();
    expect(within(table).getByText('Needs test accounts to sign in with')).toBeInTheDocument();
    expect(within(table).getByText(/Edit the authorization and permit active testing/)).toBeInTheDocument();
    expect(within(table).getAllByRole('listitem')).toHaveLength(3);
  });

  test('requests the scope refused are explained up top with the change that allows them', async () => {
    const refusalExplanation = '38 requests were refused by this application\'s security scope: 38 because the scope '
      + 'does not permit active testing. To run them, open Security, choose Edit authorization and tick Active testing.';
    renderScan({ scan: { ...SCAN, requestsBlocked: 38, refusalExplanation } });
    expect(await screen.findByTestId('security-refusals')).toHaveTextContent(refusalExplanation);
  });

  test('a scan the scope refused nothing in has no refusal line', async () => {
    renderScan();
    await screen.findByTestId('security-verdict');
    expect(screen.queryByTestId('security-refusals')).not.toBeInTheDocument();
  });

  test("the gate's untested list is not printed twice as one paragraph", async () => {
    renderScan({ scan: { ...SCAN, gate: { ...SCAN.gate,
      summary: 'NEEDS REVIEW. 1 open finding(s). Untested: injection.sql on /search: refused; b: c.' } } });

    const summary = await screen.findByTestId('security-gate-summary');
    expect(summary).toHaveTextContent(/^NEEDS REVIEW\. 1 open finding\(s\)\. What was not tested is listed by cause on this page\.$/);
  });

  test('the gate shows every rule, including the one that failed', async () => {
    renderScan();

    expect(await screen.findByTestId('security-gate-summary')).toHaveTextContent(/NEEDS REVIEW/);
    expect(screen.getByText('Enough of the configured checks executed')).toBeInTheDocument();
    expect(screen.getByText(/the policy requires 80%/)).toBeInTheDocument();
  });

  test('triage will not submit a suppression until the justification says something', async () => {
    const user = userEvent.setup();
    renderScan();

    await user.click(await screen.findByRole('button', { name: /triage/i }));

    const form = await screen.findByTestId('security-triage');
    expect(form).toBeInTheDocument();

    const save = screen.getByRole('button', { name: /save/i });
    expect(save).toBeDisabled();
    expect(screen.getByText(/indistinguishable from turning the check off/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/justification/i), 'too short');
    expect(save).toBeDisabled();

    await user.clear(screen.getByLabelText(/justification/i));
    await user.type(
      screen.getByLabelText(/justification/i),
      'Reviewed against the source: the handler filters by the caller id.');
    await waitFor(() => expect(save).toBeEnabled());
  });

  test('opening a finding shows what was found, why it matters, how to fix it and how to see it again', async () => {
    const user = userEvent.setup();
    renderScan({ scan: { ...SCAN, findings: [{
      ...FINDING, httpMethod: 'GET', testId: 'authz.bola',
      description: 'alice read account 2002, which belongs to bob.',
      impact: 'Any customer can read any other customer\'s account.',
      remediation: 'Check the owner of the record against the caller on every read.',
      reproductionSteps: '1. Sign in as alice\n2. GET /api/accounts/2002 → 200',
      severityExplanation: 'High (14/19): straightforward to exploit.'
    }] } });

    const title = await screen.findByRole('button', { name: FINDING.title });
    expect(title).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('security-finding-details')).not.toBeInTheDocument();

    await user.click(title);

    const details = screen.getByTestId('security-finding-details');
    expect(title).toHaveAttribute('aria-expanded', 'true');
    expect(within(details).getByText('What was found').nextSibling).toHaveTextContent('alice read account 2002');
    expect(within(details).getByText('Why it matters').nextSibling).toHaveTextContent('Any customer can read');
    expect(within(details).getByText('How to fix it').nextSibling).toHaveTextContent('Check the owner');
    expect(within(details).getByText('Why this severity').nextSibling).toHaveTextContent('High (14/19)');
    expect(within(details).getByText(/GET \/api\/accounts\/2002/)).toBeInTheDocument();
    expect(within(details).getByText('authz.bola')).toBeInTheDocument();

    await user.click(title);
    expect(screen.queryByTestId('security-finding-details')).not.toBeInTheDocument();
  });

  test('a finding recorded with no description says so rather than opening blank', async () => {
    const user = userEvent.setup();
    renderScan();
    await user.click(await screen.findByRole('button', { name: FINDING.title }));
    expect(screen.getByTestId('security-finding-details')).toHaveTextContent(/recorded without a description/);
  });

  test('a finding leads with its plain name, says what it means and numbers the fix, keeping the technical name', async () => {
    const user = userEvent.setup();
    renderScan({ scan: { ...SCAN, findings: [{
      ...FINDING, remediation: 'Compare the owner of account 2002 with the caller.',
      plainTitle: 'One customer can see or change another customer\'s records',
      plainExplanation: 'By changing the record number in an address, a signed-in user reached a record that belongs to someone else.',
      fixSteps: ['Load the record and check that it belongs to the signed-in user.', 'Return 404 when it does not.']
    }] } });

    await user.click(await screen.findByRole('button', { name: 'One customer can see or change another customer\'s records' }));

    const details = screen.getByTestId('security-finding-details');
    expect(within(details).getByText('In plain words').nextSibling).toHaveTextContent('By changing the record number');
    const fix = within(details).getByText('How to fix it').nextSibling as HTMLElement;
    expect(within(fix).getAllByRole('listitem').map(li => li.textContent)).toEqual([
      'Load the record and check that it belongs to the signed-in user.', 'Return 404 when it does not.']);
    expect(fix).toHaveTextContent('For this finding: Compare the owner of account 2002 with the caller.');
    expect(within(details).getByText('Technical name').nextSibling).toHaveTextContent(FINDING.title);
  });

  test('the severity tiles count open findings and press through to them', async () => {
    const user = userEvent.setup();
    const medium = { ...FINDING, id: 'f2', reference: 'SF-2', severity: 'medium', title: 'referrer-policy is not set' };
    const low = { ...FINDING, id: 'f3', reference: 'SF-3', severity: 'informational', title: 'server banner disclosed' };
    const resolved = { ...FINDING, id: 'f4', reference: 'SF-4', severity: 'high', status: 'resolved', title: 'an old fixed flaw' };
    renderScan({ scan: { ...SCAN, findings: [FINDING, medium, low, resolved] } });

    const tiles = await screen.findByTestId('security-tiles');
    const tile = (label: string) => within(tiles).getByText(label).closest('button')!;
    await waitFor(() => expect(tile('Open findings')).toHaveTextContent('3'));
    expect(tile('High')).toHaveTextContent('1');
    expect(tile('Medium')).toHaveTextContent('1');
    expect(tile('Low or informational')).toHaveTextContent('1');

    const table = screen.getByTestId('security-findings');
    expect(within(table).queryByText('an old fixed flaw')).not.toBeInTheDocument();

    await user.click(tile('Medium'));
    expect(within(table).getByText('referrer-policy is not set')).toBeInTheDocument();
    expect(within(table).queryByText(FINDING.title)).not.toBeInTheDocument();

    await user.click(tile('Medium'));
    await user.selectOptions(screen.getByLabelText('Status'), '');
    expect(within(screen.getByTestId('security-findings')).getByText('an old fixed flaw')).toBeInTheDocument();
  });

  test('the findings can be downloaded as a spreadsheet with their explanation in it', async () => {
    const user = userEvent.setup();
    const saved: string[] = [];
    // jsdom's Blob has no text(); FileReader is the reading it does implement.
    const createObjectURL = vi.fn((blob: Blob) => {
      const reader = new FileReader();
      reader.onload = () => saved.push(String(reader.result));
      reader.readAsText(blob);
      return 'blob:x';
    });
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    renderScan({ scan: { ...SCAN, findings: [{ ...FINDING, remediation: 'Check the owner on every read.' }] } });

    await user.click(await screen.findByRole('button', { name: 'CSV' }));

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toContain('How to fix it');
    expect(saved[0]).toContain('Check the owner on every read.');
    expect(saved[0]).toContain(FINDING.title);
  });

  test('a reader without security:triage is not offered the button at all', async () => {
    permissions.current = new Set(['security:read']);
    renderScan();

    await screen.findByTestId('security-findings');
    expect(screen.queryByRole('button', { name: /triage/i })).not.toBeInTheDocument();
  });
  test('the scan can be downloaded as a report to hand to developers', async () => {
    const user = userEvent.setup();
    renderScan();

    await user.click(await screen.findByTestId('security-report-download'));
    expect(apiDownload).toHaveBeenCalledWith('/api/v1/security/scans/s2/report', 'qanxt-security-report-SCAN-2.html');
  });

  test('a scan that has not reported offers no report, no figures and no verdict', async () => {
    renderScan({ scan: { ...QUEUED, id: 's2' } });

    expect(await screen.findByTestId('security-queued-note')).toHaveTextContent(/nothing here should be read as a result/);
    expect(screen.queryByTestId('security-report-download')).not.toBeInTheDocument();
    expect(screen.queryByTestId('security-tiles')).not.toBeInTheDocument();
    expect(screen.queryByTestId('security-verdict')).not.toBeInTheDocument();
  });

  test('the scan page names the scan, its application and how long it took, with a way back', async () => {
    renderScan();

    expect(await screen.findByRole('heading', { name: 'SCAN-2' })).toBeInTheDocument();
    expect(screen.getByText(/Access control lab · Standard profile · started .* · took 1m 35s/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/security');
  });

  test('addresses that answered with no sign-in are listed for a person to check, once each', async () => {
    const line = (url: string) => `authz.token on ${url}: Inconclusive: Answered without credentials: 200 to a request carrying no sign-in at all.`;
    renderScan({ scan: { ...SCAN, untestedAreas: [line('https://app.test/api/admin/logs'), line('https://app.test/api/admin/logs'),
      'authz.bola on /orders/{id}: Not evaluated: no second identity.'] } });

    const box = await screen.findByTestId('security-check-by-hand');
    expect(box).toHaveTextContent('1 address answered with no sign-in at all');
    expect(within(box).getAllByRole('listitem')).toHaveLength(1);
  });

  test('a scan where nothing answered unsigned has no such box', async () => {
    renderScan();
    await screen.findByTestId('security-verdict');
    expect(screen.queryByTestId('security-check-by-hand')).not.toBeInTheDocument();
  });
});
