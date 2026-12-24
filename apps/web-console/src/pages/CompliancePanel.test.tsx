import { describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiRequest = vi.fn();
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return { ...actual, apiRequest: (path: string, options?: unknown) => apiRequest(path, options) };
});
vi.mock('../lib/auth', async () => {
  const actual = await vi.importActual<typeof import('../lib/auth')>('../lib/auth');
  return { ...actual, useAuth: () => ({ can: () => true }) };
});
const { CompliancePanel } = await import('./CompliancePanel');

describe('CompliancePanel (CMP-015)', () => {
  test('packs show their edition, a choice is saved, and each clause shows its status', async () => {
    apiRequest.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === '/api/v1/compliance/packs') return Promise.resolve([
        { id: 'gdpr', name: 'GDPR', version: 'Regulation (EU) 2016/679', clauses: [] },
        { id: 'pci-dss', name: 'PCI DSS', version: 'PCI DSS v4.0.1 (June 2024)', clauses: [] }
      ]);
      if (options?.method === 'PUT') return Promise.resolve(['gdpr', 'pci-dss']);
      return Promise.resolve({
        selected: ['gdpr'], summary: '1 clause(s) failing across 1 rule pack(s).',
        packs: [{ id: 'gdpr', name: 'GDPR', version: 'Regulation (EU) 2016/679', failing: 1, passing: 0, noFinding: 0, notTested: 0, personChecks: 0,
          clauses: [{ id: 'Art. 7', title: 'Consent', status: 'failing', explanation: 'Evidence shows this obligation broken.', evidence: ['1 failed AssertNoPreTickedConsent check(s)'] }] }]
      });
    });
    render(<QueryClientProvider client={new QueryClient()}><CompliancePanel projectId="p1" /></QueryClientProvider>);

    expect(await screen.findByText('(PCI DSS v4.0.1 (June 2024))')).toBeInTheDocument();
    const gdpr = await screen.findByRole('checkbox', { name: /GDPR/ });
    await waitFor(() => expect(gdpr).toBeChecked());
    fireEvent.click(screen.getByRole('checkbox', { name: /PCI DSS/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save rules' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/projects/p1/compliance', { method: 'PUT', body: { packs: ['gdpr', 'pci-dss'] } }));

    const section = screen.getByRole('region', { name: 'GDPR' });
    expect(within(section).getByText('Failing')).toBeInTheDocument();
    expect(within(section).getByText(/1 failed AssertNoPreTickedConsent check\(s\)/)).toBeInTheDocument();
  });
});
