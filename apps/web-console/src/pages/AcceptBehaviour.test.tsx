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

import { AcceptBehaviour } from './ExecutionDetailPage';

/** REG-010: a failing text check's reading is accepted with a reason. */
describe('AcceptBehaviour', () => {
  const show = (message: string) => render(<MemoryRouter><QueryClientProvider client={new QueryClient()}><AcceptBehaviour actionId="a1" errorMessage={message} /></QueryClientProvider></MemoryRouter>);
  beforeEach(() => apiRequest.mockReset());

  test('offered for a reading, sent with the reason, and the server summary shown', async () => {
    apiRequest.mockResolvedValue({ summary: 'Accepted new behaviour at step 3: "Total" is now "Total (incl. VAT)".' });
    const user = userEvent.setup();
    show('Expected the element to contain "Total" but it read "Total (incl. VAT)" (waited 5000ms).');
    await user.click(screen.getByRole('button', { name: 'Accept as new behaviour' }));
    const accept = screen.getByRole('button', { name: 'Accept' });
    expect(accept).toBeDisabled();
    await user.type(screen.getByLabelText('Why this behaviour is intended'), 'CR-118');
    await user.click(accept);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/test-actions/a1/accept-behaviour', { method: 'POST', body: { reason: 'CR-118' } }));
    expect(await screen.findByTestId('behaviour-accepted')).toHaveTextContent('is now "Total (incl. VAT)"');
  });

  test('not offered for an empty reading or a failure that read no value', () => {
    show('Expected the element to contain "Total" but it read "" (waited 5000ms).');
    expect(screen.queryByRole('button', { name: 'Accept as new behaviour' })).not.toBeInTheDocument();
    show('No element matched testId=total');
    expect(screen.queryByRole('button', { name: 'Accept as new behaviour' })).not.toBeInTheDocument();
  });
});
