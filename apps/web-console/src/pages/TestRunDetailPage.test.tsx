import { describe, expect, test, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiRequest = vi.fn();
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return { ...actual, apiRequest: (path: string, options?: unknown) => apiRequest(path, options) };
});

import { CreatedRecords, SmokeTime, type RunCreatedRecords } from './TestRunDetailPage';

/** TSC-023: the run's created records are listed, and a clean-up test is made only on request. */
describe('CreatedRecords', () => {
  const listed: RunCreatedRecords = {
    runId: 'r1', summary: '2 accepted writes in this run created records.',
    records: [
      { testExecutionId: 'e1', testCaseId: 't1', testName: 'Add a payee', method: 'POST', requestUrl: 'http://bank.test/api/payees', statusCode: 201, address: 'http://bank.test/api/payees/p-1', addressFrom: 'location', canDelete: true, occurredAt: '2026-12-24T12:00:00Z' },
      { testExecutionId: 'e2', testCaseId: 't2', testName: 'Send a note', method: 'POST', requestUrl: 'http://bank.test/notes', statusCode: 302, address: null, addressFrom: null, canDelete: false, occurredAt: '2026-12-24T12:01:00Z' }
    ]
  };
  const show = () => render(
    <MemoryRouter initialEntries={['/runs/r1']}><QueryClientProvider client={new QueryClient()}>
      <Routes><Route path="/runs/:id" element={<CreatedRecords runId="r1" />} /><Route path="/tests/:id" element={<p>test page</p>} /></Routes>
    </QueryClientProvider></MemoryRouter>);
  beforeEach(() => { apiRequest.mockReset(); });

  test('lists each record with where its address came from, and makes the clean-up test only when asked', async () => {
    apiRequest.mockImplementation((path: string) => Promise.resolve(path.endsWith('/cleanup-test') ? { testCaseId: 'clean-1' } : listed));
    const user = userEvent.setup();
    show();
    expect(await screen.findByText('Records this run created (2)')).toBeInTheDocument();
    expect(screen.getByText('2 accepted writes in this run created records.')).toBeInTheDocument();
    expect(screen.getByText('from the Location header')).toBeInTheDocument();
    expect(screen.getByText('The application did not say where it went.')).toBeInTheDocument();
    expect(apiRequest).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Make a clean-up test (1)' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/testruns/r1/created-records/cleanup-test', { method: 'POST' }));
    expect(await screen.findByText('test page')).toBeInTheDocument();
  });

  test('nothing deletable means no clean-up button', async () => {
    apiRequest.mockResolvedValue({ ...listed, records: [listed.records[1]!] });
    show();
    expect(await screen.findByText('Records this run created (1)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /clean-up/ })).toBeNull();
  });
});

/** SMK-018: the smoke tests' time is shown, and marked when it is over the stated limit. */
describe('SmokeTime', () => {
  test('over the limit is marked; within it is plain; no note shows nothing', () => {
    const { unmount } = render(<SmokeTime note="The smoke tests took 3m 20s, over the stated limit of 3m 00s." />);
    expect(screen.getByTestId('run-smoke-time')).toHaveTextContent('Smoke over its limit: The smoke tests took 3m 20s, over the stated limit of 3m 00s.');
    expect(screen.getByTestId('run-smoke-time').className).toContain('text-bad');
    unmount();
    const within = render(<SmokeTime note="The smoke tests took 40s, within the stated limit of 1m 00s." />);
    expect(screen.getByTestId('run-smoke-time')).toHaveTextContent(/^The smoke tests took 40s/);
    expect(screen.getByTestId('run-smoke-time').className).not.toContain('text-bad');
    within.unmount();
    render(<SmokeTime note={null} />);
    expect(screen.queryByTestId('run-smoke-time')).toBeNull();
  });
});
