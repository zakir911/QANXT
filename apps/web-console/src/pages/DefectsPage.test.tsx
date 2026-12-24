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

import { ReportDefectCard } from './DefectsPage';

/** SAN-004: a defect found by hand is reported with the steps its retest repeats. */
describe('ReportDefectCard', () => {
  const onReported = vi.fn();
  const show = () => render(<MemoryRouter><QueryClientProvider client={new QueryClient()}><ReportDefectCard projectId="p1" onReported={onReported} /></QueryClientProvider></MemoryRouter>);
  beforeEach(() => { apiRequest.mockReset(); onReported.mockReset(); });

  test('cannot be sent without steps and an expected result, then sends all four fields', async () => {
    apiRequest.mockResolvedValue({ summary: { id: 'd9' } });
    const user = userEvent.setup();
    show();
    const button = screen.getByRole('button', { name: 'Report defect' });
    await user.type(screen.getByLabelText('Defect title'), 'Total ignores discount');
    await user.type(screen.getByLabelText('Steps to reproduce'), 'Apply 10%');
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText('Expected result'), 'Total is 90');
    await user.type(screen.getByLabelText('What happened'), 'Total is 100');
    await user.click(button);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/defects', { method: 'POST', body: {
      projectId: 'p1', title: 'Total ignores discount', stepsToReproduce: 'Apply 10%', expectedBehaviour: 'Total is 90', actualBehaviour: 'Total is 100' } }));
    await waitFor(() => expect(onReported).toHaveBeenCalledWith('d9'));
  });

  test('a refusal is shown, not swallowed', async () => {
    apiRequest.mockRejectedValue(new Error('Give the steps to reproduce it'));
    const user = userEvent.setup();
    show();
    await user.type(screen.getByLabelText('Defect title'), 'x');
    await user.type(screen.getByLabelText('Steps to reproduce'), 'y');
    await user.type(screen.getByLabelText('Expected result'), 'z');
    await user.click(screen.getByRole('button', { name: 'Report defect' }));
    expect(await screen.findByText(/Give the steps to reproduce it/)).toBeInTheDocument();
    expect(onReported).not.toHaveBeenCalled();
  });
});
