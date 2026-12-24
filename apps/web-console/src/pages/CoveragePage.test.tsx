import { describe, expect, test, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiRequest = vi.fn();
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return { ...actual, apiRequest: (path: string, options?: unknown) => apiRequest(path, options) };
});

import { BrowserMatrixTable, CheckGridTable, GapDispute, RequirementsCard, type CheckGrid, type RequirementTraceability } from './CoveragePage';
import type { GapView } from '../lib/quality';

/** TSC-052: a person disputes the reason given for a gap, and must say why. */
describe('GapDispute', () => {
  const gap: GapView = { id: 'g1', category: 'boundary', missing: 'server-side size limit', reason: 'No maximum declared.', recommendedAction: 'State it.', status: 'unknown' };
  const show = (over: Partial<GapView> = {}) => render(
    <MemoryRouter><QueryClientProvider client={new QueryClient()}><GapDispute applicationId="a1" gap={{ ...gap, ...over }} /></QueryClientProvider></MemoryRouter>);
  beforeEach(() => { apiRequest.mockReset(); apiRequest.mockResolvedValue({}); });

  test('sends the objection only once it says why', async () => {
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: 'Dispute this reason' }));
    expect(screen.getByRole('button', { name: 'Send for review' })).toBeDisabled();
    await user.type(screen.getByLabelText('Why is this reason wrong?'), 'The API documents a limit of 10.');
    await user.click(screen.getByRole('button', { name: 'Send for review' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/coverage-gaps/g1/dispute', { method: 'POST', body: { reason: 'The API documents a limit of 10.' } }));
  });

  test('a gap under review says so and offers to add to it; a reviewed one says how it ended', () => {
    const { unmount } = show({ disputeTaskId: 't1', disputeStatus: 'pending' });
    expect(screen.getByRole('link', { name: 'Under review' })).toHaveAttribute('href', '/human-tasks');
    expect(screen.getByRole('button', { name: 'Add to the dispute' })).toBeInTheDocument();
    unmount();
    show({ disputeTaskId: 't1', disputeStatus: 'failed' });
    expect(screen.getByRole('link', { name: 'Reviewed: the reason was wrong' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dispute this reason' })).toBeInTheDocument();
  });

  test('a refusal from the server is shown', async () => {
    apiRequest.mockRejectedValue(new Error('Say why the reason is wrong, so the review has something to check.'));
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: 'Dispute this reason' }));
    await user.type(screen.getByLabelText('Why is this reason wrong?'), ' x');
    await user.click(screen.getByRole('button', { name: 'Send for review' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Say why the reason is wrong');
  });
});

/** TSC-051: the grid shows each page against each check, links a cell to its test, and says why. */
describe('CheckGridTable', () => {
  const grid: CheckGrid = {
    checks: ['page-opens', 'data-states'],
    pages: [
      { pageId: 'p1', route: '/payments', name: 'Make a payment', cells: {
        'page-opens': { status: 'passed', testCaseId: 't1' },
        'data-states': { status: 'not-applicable', note: 'no such check was designed for this page' } } },
      { pageId: 'p2', route: '/statements', name: 'statements', cells: {
        'page-opens': { status: 'needs-review', testCaseId: 't2', note: "failed, classified as locator change rather than the application's" },
        'data-states': { status: 'failed', testCaseId: 't3' } } }
    ],
    totals: { passed: 1, 'needs-review': 1, failed: 1, 'not-applicable': 1 }
  };
  const show = (g: CheckGrid) => render(<MemoryRouter><CheckGridTable grid={g} /></MemoryRouter>);

  test('each cell reads as its status, links to its test, and carries why', () => {
    show(grid);
    expect(screen.getByRole('link', { name: '/payments page-opens: Passed' })).toHaveAttribute('href', '/tests/t1');
    expect(screen.getByRole('link', { name: '/statements data-states: Failed' })).toHaveAttribute('href', '/tests/t3');
    expect(screen.getByText('Needs review')).toHaveAttribute('title', "failed, classified as locator change rather than the application's");
    expect(screen.getByText('N/A')).toHaveAttribute('title', 'no such check was designed for this page');
    expect(screen.queryByRole('link', { name: /payments data-states/ })).toBeNull();
    expect(screen.getByTestId('check-grid-totals')).toHaveTextContent('1 passed, 1 failed, 1 needs review, 1 n/a');
  });

  test('an empty grid says what to do', () => {
    show({ checks: [], pages: [], totals: {} });
    expect(screen.getByText('No page has a page-level check yet. Generate tests to fill the grid.')).toBeInTheDocument();
  });
});

/** UAT-003: requirements with owners, traced to tests, and orphans both ways. */
describe('RequirementsCard', () => {
  const trace: RequirementTraceability = {
    requirements: [
      { key: 'PAY-1', title: 'Pay a payee', owner: 'Asha', status: 'passing', tests: [{ testCaseId: 't1', reference: 'TC-1', name: 'Pay', outcome: 'passed' }] },
      { key: 'PAY-3', title: 'Statement', owner: 'Chen', status: 'untested', tests: [] }
    ],
    testsNamingUnknownRequirements: [{ testCaseId: 't2', reference: 'TC-2', name: 'Limit', namesRequirement: 'PAY-9' }],
    testsNamingNoRequirement: 4,
    summary: '1 of 2 requirements are named by a test and 1 by none.'
  };
  const show = () => render(<MemoryRouter><QueryClientProvider client={new QueryClient()}><RequirementsCard projectId="p1" /></QueryClientProvider></MemoryRouter>);
  beforeEach(() => { apiRequest.mockReset(); });

  test('shows each requirement with its owner, links its tests, and names who to ask about an untested one', async () => {
    apiRequest.mockResolvedValue(trace);
    show();
    expect(await screen.findByTestId('requirements-summary')).toHaveTextContent('1 of 2 requirements');
    expect(screen.getByRole('link', { name: 'TC-1' })).toHaveAttribute('href', '/tests/t1');
    expect(screen.getByText('Ask Chen how it should be tested')).toBeInTheDocument();
    expect(screen.getByText('No test')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'TC-2 Limit' }).closest('li')).toHaveTextContent('names PAY-9');
    expect(screen.getByText('4 tests name no requirement.')).toBeInTheDocument();
    expect(apiRequest).toHaveBeenCalledWith('/api/v1/projects/p1/requirements/traceability', undefined);
  });

  test('imports pasted CSV and lists each row it did not import with its reason', async () => {
    const user = userEvent.setup();
    apiRequest.mockImplementation((path: string) => Promise.resolve(path.endsWith('/import')
      ? { added: 1, updated: 0, rejected: [{ line: 3, reason: 'PAY-4 has no owner' }], summary: '1 added, 0 updated, 1 rows not imported.' }
      : { ...trace, requirements: [], testsNamingUnknownRequirements: [], testsNamingNoRequirement: 0, summary: 'No requirements have been imported.' }));
    show();
    const button = screen.getByRole('button', { name: 'Import' });
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText(/Import requirements/), 'key,owner');
    await user.click(button);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/projects/p1/requirements/import', { method: 'POST', body: { csv: 'key,owner' } }));
    expect(await screen.findByTestId('requirements-import-result')).toHaveTextContent('Line 3: PAY-4 has no owner');
  });
});

describe('BrowserMatrixTable (CBR-015)', () => {
  test('every configured cell shows its result or says untested, with why on hover', () => {
    render(<BrowserMatrixTable matrix={{
      browsers: ['chromium', 'firefox'], viewports: ['desktop 1440x900', 'mobile 390x844'],
      summary: '2 of 4 configured browser and screen-size combinations have run; 2 untested.',
      cells: [
        { browser: 'chromium', viewport: 'desktop', size: '1440x900', configured: true, tests: 3, passed: 3, failed: 0, status: 'passing', detail: 'All 3 passed.' },
        { browser: 'chromium', viewport: 'mobile', size: '390x844', configured: true, tests: 2, passed: 1, failed: 1, status: 'failing', detail: '1 of 2 failed.' },
        { browser: 'firefox', viewport: 'desktop', size: '1440x900', configured: true, tests: 0, passed: 0, failed: 0, status: 'untested', detail: 'Configured, and no test has run in firefox at 1440x900.' },
        { browser: 'firefox', viewport: 'mobile', size: '390x844', configured: true, tests: 0, passed: 0, failed: 0, status: 'untested', detail: 'Configured, and no test has run in firefox at 390x844.' }
      ]
    }} />);
    expect(screen.getByText('2 of 4 configured browser and screen-size combinations have run; 2 untested.')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'mobile 390x844' })).toBeInTheDocument();
    expect(screen.getByText('Passed (3/3)')).toHaveAttribute('title', 'All 3 passed.');
    expect(screen.getByText('Failed (1/2)')).toBeInTheDocument();
    expect(screen.getAllByText('Untested')[0]).toHaveAttribute('title', 'Configured, and no test has run in firefox at 1440x900.');
  });
});
