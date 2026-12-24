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

import { ChecklistsCard, type Checklist, type ChecklistTemplate } from './HumanTasksPage';

/** USA-012, UAT-004, UAT-006: making a checklist and reading its pass share. */
describe('ChecklistsCard', () => {
  const templates: ChecklistTemplate[] = [
    { id: 'first-time-user', label: 'First-time user tasks', entryPrompt: 'One main task per line.', entryExample: 'Pay a bill', itemsPerEntry: 1 },
    { id: 'outgoing-document', label: 'Documents that leave the business', entryPrompt: 'One document type per line.', entryExample: 'Invoice', itemsPerEntry: 6 }
  ];
  const lists: Checklist[] = [
    { id: 'b1', templateLabel: 'First-time user tasks', name: 'Launch', total: 4, passed: 3, failed: 1, pending: 0, passShare: 0.75, summary: '3 of 4 decided items passed (75%).', items: [] },
    { id: 'b2', templateLabel: 'Documents that leave the business', name: 'Letters', total: 6, passed: 0, failed: 0, pending: 6, passShare: null, summary: 'No item has a verdict yet; 6 of 6 waiting.', items: [] }
  ];
  const show = (mayWrite = true) => render(<MemoryRouter><QueryClientProvider client={new QueryClient()}><ChecklistsCard projectId="p1" mayWrite={mayWrite} /></QueryClientProvider></MemoryRouter>);
  beforeEach(() => {
    apiRequest.mockReset();
    apiRequest.mockImplementation((path: string) => Promise.resolve(path === '/api/v1/checklist-templates' ? templates : path.startsWith('/api/v1/checklists?') ? lists : lists[0]));
  });

  test('shows each checklist with its pass share, and no share until something is decided', async () => {
    show();
    expect(await screen.findByTestId('checklist-share-b1')).toHaveTextContent('75%');
    expect(screen.getByTestId('checklist-share-b2')).toHaveTextContent('No verdict yet');
  });

  test('makes a checklist from one entry per line, saying how many checks a line makes', async () => {
    const user = userEvent.setup();
    show();
    await user.selectOptions(await screen.findByLabelText('Checklist kind'), 'outgoing-document');
    expect(screen.getByText(/Each line makes 6 checks/)).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Make checklist' });
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText('Checklist name'), 'Q4');
    await user.type(screen.getByLabelText(/One document type per line/), 'Invoice{enter}{enter}Statement');
    await user.click(button);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/checklists',
      { method: 'POST', body: { projectId: 'p1', template: 'outgoing-document', name: 'Q4', entries: ['Invoice', 'Statement'] } }));
  });

  test('a reader without write permission sees the results and no form', async () => {
    show(false);
    expect(await screen.findByTestId('checklist-share-b1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make checklist' })).not.toBeInTheDocument();
  });
});
