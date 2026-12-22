import { describe, expect, test, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiRequest = vi.fn();
const permissions = { current: new Set<string>() };
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return {
    ...actual,
    apiRequest: (path: string, options?: { method?: string }) => apiRequest(path, options),
    apiBlobUrl: () => Promise.resolve('blob:baseline')
  };
});
vi.mock('../lib/auth', async () => {
  const actual = await vi.importActual<typeof import('../lib/auth')>('../lib/auth');
  return { ...actual, useAuth: () => ({ can: (p: string) => permissions.current.has(p) }) };
});
vi.mock('../lib/project', async () => {
  const actual = await vi.importActual<typeof import('../lib/project')>('../lib/project');
  return { ...actual, useProject: () => ({ projectId: 'project-1' }) };
});

// jsdom has no object URLs; the page revokes the ones it made when an image goes away.
URL.revokeObjectURL = vi.fn();

const VisualBaselinesPage = (await import('./VisualBaselinesPage')).default;

const baseline = (id: string, name: string, approved: boolean) => ({
  id, projectId: 'project-1', testCaseId: 't-1', testCaseName: 'Home page looks right', name,
  browser: 'Chromium', viewportWidth: 1280, viewportHeight: 720, width: 1280, height: 720, approved
});

const renderPage = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <VisualBaselinesPage />
  </QueryClientProvider>
);

beforeEach(() => {
  apiRequest.mockReset();
  permissions.current = new Set();
  apiRequest.mockImplementation((path: string, options?: { method?: string }) => {
    if (options?.method === 'POST') return Promise.resolve({});
    if (path.startsWith('/api/v1/visualbaselines?projectId=project-1')) {
      return Promise.resolve([baseline('b-1', 'home', false), baseline('b-2', 'about', true)]);
    }
    throw new Error(`unexpected call to ${path}`);
  });
});

describe('VisualBaselinesPage', () => {
  test('opens on the baselines waiting for approval, with their image', async () => {
    renderPage();
    expect(await screen.findByText(/home · 1280×720 · Chromium/)).toBeInTheDocument();
    expect(screen.queryByText(/about · 1280×720/)).not.toBeInTheDocument();
    expect(await screen.findByAltText('Baseline home of Home page looks right')).toHaveAttribute('src', 'blob:baseline');
  });

  test('someone who may edit tests can approve, and the approval is sent for that baseline', async () => {
    permissions.current = new Set(['test:write']);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Approve this appearance' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/visualbaselines/b-1/approve', { method: 'POST' }));
  });

  test('someone who may only read sees no approve button', async () => {
    renderPage();
    await screen.findByText(/home · 1280×720/);
    expect(screen.queryByRole('button', { name: 'Approve this appearance' })).not.toBeInTheDocument();
  });
});
