import { describe, expect, test, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiRequest = vi.fn();
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return { ...actual, apiRequest: (path: string, options?: unknown) => apiRequest(path, options) };
});

import { onlyListed, pageStates, PageCorrection } from './ApplicationGraphPage';

/** TSC-048: a page only the sitemap or the route list names is marked as not linked from any page. */
describe('onlyListed', () => {
  test('a page found only in a list is not reachable by navigation', () => {
    expect(onlyListed('sitemap')).toBe(true);
    expect(onlyListed('route list')).toBe(true);
    expect(onlyListed('sitemap, route list')).toBe(true);
  });
  test('a page links, the start address or another account reached is', () => {
    expect(onlyListed('links, sitemap')).toBe(false);
    expect(onlyListed('start address, route list')).toBe(false);
    expect(onlyListed('another account, route list')).toBe(false);
    expect(onlyListed('links')).toBe(false);
    expect(onlyListed(undefined)).toBe(false);
    expect(onlyListed('')).toBe(false);
  });
});

/** TSC-050: the states a page was seen in are read back one per line; a line without a kind is not a state. */
describe('pageStates', () => {
  test('reads each line as a kind and what showed it, keeping a colon inside the evidence', () => {
    expect(pageStates('empty: "No payees: none yet"\nloading: div.spinner showed while the page loaded'))
      .toEqual([{ kind: 'empty', evidence: '"No payees: none yet"' }, { kind: 'loading', evidence: 'div.spinner showed while the page loaded' }]);
    expect(pageStates('broken line\nerror: the page answered 500')).toEqual([{ kind: 'error', evidence: 'the page answered 500' }]);
    expect(pageStates(undefined)).toEqual([]);
    expect(pageStates('')).toEqual([]);
  });
});

/** TSC-005: the map's correction controls send what the person chose, and removal needs a reason. */
describe('PageCorrection', () => {
  const page = {
    id: 'p1', route: '/old', title: 'Old statements', normalizedUrl: 'x', kind: 'List', depth: 1,
    requiresAuthentication: false, elementCount: 3, loadTimeMs: 1, consoleErrorCount: 0, hasScreenshot: false, lastSeenAt: ''
  };
  const show = (over: Partial<typeof page> & { removedAt?: string; removedReason?: string } = {}) => render(
    <QueryClientProvider client={new QueryClient()}><PageCorrection applicationId="a1" page={{ ...page, ...over }} /></QueryClientProvider>);
  beforeEach(() => { apiRequest.mockReset(); apiRequest.mockResolvedValue({}); });

  test('renames, and removes only once a reason is given', async () => {
    const user = userEvent.setup();
    show();
    await user.type(screen.getByLabelText('Name on the map'), 'Statement archive');
    await user.click(screen.getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/applications/a1/pages/p1', { method: 'PATCH', body: { displayName: 'Statement archive' } }));

    expect(screen.getByRole('button', { name: 'Remove from map' })).toBeDisabled();
    await user.type(screen.getByLabelText('Why remove it'), 'retired');
    await user.click(screen.getByRole('button', { name: 'Remove from map' }));
    await waitFor(() => expect(apiRequest).toHaveBeenLastCalledWith('/api/v1/applications/a1/pages/p1', { method: 'PATCH', body: { removed: true, reason: 'retired' } }));
  });

  test('a removed page says why and can be restored', async () => {
    const user = userEvent.setup();
    show({ removedAt: '2026-12-24T12:00:00Z', removedReason: 'retired' });
    expect(screen.getByText(/Removed from the map: retired\. It gets no tests and no security scan\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/applications/a1/pages/p1', { method: 'PATCH', body: { removed: false } }));
  });
});
