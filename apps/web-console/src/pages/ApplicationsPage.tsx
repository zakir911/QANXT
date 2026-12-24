import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../api/client';
import { Permissions, useAuth } from '../lib/auth';
import { useProject } from '../lib/project';
import { Card, EmptyState, ErrorNotice, Metric, PageHeader, Spinner, StatusBadge, useDisclosedPanel, useMetricFilter } from '../components/ui';
import { formatRelative, humanize } from '../lib/format';
import { ConfirmDialog, SkeletonTable } from '../components/feedback';

interface ApplicationSummary {
  id: string; projectId: string; name: string; baseUrl: string; description: string;
  authStrategy: string; hasCredentials: boolean;
  pageCount: number; elementCount: number; apiEndpointCount: number; journeyCount: number;
  lastDiscoveredAt?: string; lastDiscoveryStatus?: string;
  respectRobotsTxt: boolean; interactionMode?: string; createdAt: string;
}

// The same words the Strategy dropdown uses. The card printed the wire value, so an
// application registered through the form's own "Form login" option came back reading
// "Authentication: formLogin" — the one piece of camelCase on a card that is otherwise
// prose. Unknown values fall through to humanize rather than being hidden, so a strategy
// added to the API but not to this map still reads as something.
const AUTH_STRATEGY_LABELS: Record<string, string> = {
  none: 'none',
  formLogin: 'Form login',
  bearerToken: 'Bearer token',
  basicAuth: 'HTTP basic'
};

interface ApplicationDetail {
  id: string; name: string; baseUrl: string; description: string;
  allowedDomains: string; excludedPaths: string;
  maxCrawlDepth: number; maxPages: number;
  respectRobotsTxt: boolean; interactionMode: string;
  seedUrls: string; useSitemap: boolean; pagesPerRouteShape?: number;
  authStrategy: string; loginUrl?: string | null; loginFlowJson?: string | null; hasCredentials: boolean;
}

/** The sign-in hints stored with an application; the form edits four of them. */
const LOGIN_HINTS = ['successUrlContains', 'usernameSelector', 'passwordSelector', 'submitSelector'] as const;

function parseLoginFlow(json: string | null | undefined): Record<string, unknown> {
  if (!json) return {};
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export default function ApplicationsPage() {
  const discovered = useMetricFilter<'done' | 'never' | 'other'>();
  const { can } = useAuth();
  const { projectId, project } = useProject();
  // The id being edited, or null. An application could be created with credentials and
  // then never changed: the API has always accepted a PATCH for every field, and the
  // console offered one toggle. Somebody who registered an application before knowing its
  // login had to delete it and start again.
  const [editingId, setEditingId] = useState<string | null>(null);
  /** The application whose robots.txt respect is about to be switched off. */
  const [pendingRobots, setPendingRobots] = useState<{ id: string; name: string } | null>(null);
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  // Told about both states: the panel is the same element whether it is adding or editing,
  // so Escape and focus restore have to cover both or they silently stop working on edit.
  const panel = useDisclosedPanel(
    'add-application',
    adding || editingId !== null,
    () => { setAdding(false); setEditingId(null); setError(null); });
  const [error, setError] = useState<unknown>(null);

  const { data: applications = [], isLoading, refetch } = useQuery({
    queryKey: ['applications', projectId],
    enabled: Boolean(projectId),
    queryFn: () => apiRequest<ApplicationSummary[]>(
      `/api/v1/applications?projectId=${projectId}`)
  });

  const create = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiRequest('/api/v1/applications', { method: 'POST', body }),
    onSuccess: async () => {
      setAdding(false);
      setError(null);
      await queryClient.invalidateQueries({ queryKey: ['applications'] });
    },
    onError: setError
  });

  const setRobots = useMutation({
    mutationFn: ({ applicationId, respectRobotsTxt }: { applicationId: string; respectRobotsTxt: boolean }) =>
      apiRequest(`/api/v1/applications/${applicationId}`, {
        method: 'PATCH', body: { respectRobotsTxt }
      }),
    onSuccess: async () => {
      setError(null);
      await queryClient.invalidateQueries({ queryKey: ['applications'] });
    },
    onError: setError
  });

  // The summary does not carry the crawl boundary, budgets or login URL, so an edit has to
  // read the detail. Credentials are deliberately absent from it: they are write-only.
  const { data: editing } = useQuery({
    queryKey: ['application-detail', editingId],
    queryFn: () => apiRequest<ApplicationDetail>(`/api/v1/applications/${editingId}`),
    enabled: Boolean(editingId)
  });

  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: unknown }) =>
      apiRequest(`/api/v1/applications/${id}`, { method: 'PATCH', body }),
    onSuccess: async () => {
      setError(null);
      setEditingId(null);
      await queryClient.invalidateQueries({ queryKey: ['applications'] });
    },
    onError: setError
  });

  const startDiscovery = useMutation({
    mutationFn: (applicationId: string) =>
      apiRequest('/api/v1/discovery/runs', { method: 'POST', body: { applicationId } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['discovery-runs'] });
      await refetch();
    },
    onError: setError
  });

  /**
   * Builds the payload for both create and edit.
   *
   * On an edit the credential fields are left blank unless the user is replacing them:
   * credentials are write-only, so the form cannot show what is stored, and sending empty
   * strings would wipe a working login the moment somebody edited the page budget.
   */
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const username = String(form.get('username') ?? '');
    const password = String(form.get('password') ?? '');
    const authStrategy = String(form.get('authStrategy') ?? 'none');
    // "" on an edit means "keep the stored setting"; the API reads null that way.
    const otpMode = String(form.get('otpMode') ?? '') || null;
    const otpValue = String(form.get('otpValue') ?? '').trim();

    // FormData gives "" for a field the user emptied, never null, so `?? default` never
    // fires for one. Blank means "I did not choose", which is the default: clearing
    // "Excluded paths" used to submit an empty list and silently drop the only control
    // stopping a crawl from opening sign-out or a delete link, and clearing a budget
    // submitted 0, which the API refuses by naming a range the user never typed.
    const blankMeansDefault = (key: string) => String(form.get(key) ?? '').trim();
    const text = (key: string, fallback: string) => blankMeansDefault(key) || fallback;
    const count = (key: string, fallback: number) => {
      const typed = blankMeansDefault(key);
      return typed === '' ? fallback : Number(typed);
    };

    const body = {
      name: String(form.get('name') ?? ''),
      baseUrl: String(form.get('baseUrl') ?? ''),
      description: String(form.get('description') ?? ''),
      allowedDomains: String(form.get('allowedDomains') ?? ''),
      excludedPaths: text('excludedPaths', '/logout,/signout,/delete'),
      maxCrawlDepth: count('maxCrawlDepth', 3),
      maxPages: count('maxPages', 50),
      pagesPerRouteShape: count('pagesPerRouteShape', 3),
      // An unchecked checkbox sends nothing, so the absence is the "off" — reading it as
      // a missing field would leave the default on and silently ignore the choice.
      respectRobotsTxt: form.get('respectRobotsTxt') !== null,
      interactionMode: String(form.get('interactionMode') ?? 'links'),
      seedUrls: String(form.get('seedUrls') ?? ''),
      // An unchecked box sends nothing, so absence is the "off".
      useSitemap: form.get('useSitemap') !== null,
      authStrategy,
      loginUrl: String(form.get('loginUrl') ?? '') || null,
      // Hints this form does not edit are kept; the four it shows are what the user left in them.
      loginFlowJson: (() => {
        const flow = parseLoginFlow(editing?.loginFlowJson);
        for (const key of LOGIN_HINTS) {
          const value = String(form.get(key) ?? '').trim();
          if (value) flow[key] = value; else delete flow[key];
        }
        return Object.keys(flow).length > 0 || editing?.loginFlowJson ? JSON.stringify(flow) : null;
      })(),
      // Credentials are write-only: they are encrypted on arrival and never returned.
      // null means "leave whatever is stored alone", which is the only safe reading of an
      // empty field on an edit; blank fields inside an object keep their stored values too.
      credentials: authStrategy === 'formLogin'
        && (username || password || otpValue || (otpMode !== null && (otpMode !== 'none' || editingId)))
        ? { username, password, bearerToken: null, storageStateJson: null, otpMode, otpValue }
        : null
    };

    if (editingId) update.mutate({ id: editingId, body });
    else create.mutate({ ...body, projectId });
  };

  if (!projectId) {
    return (
      <Card>
        <EmptyState
          title="Select a project"
          description="Applications belong to a project. Choose one from the header, or create a project first."
          action={<Link to="/projects" className="btn-primary">Go to projects</Link>}
        />
      </Card>
    );
  }

  if (isLoading) return (
    <>
      <PageHeader title="Applications" description="The applications under test in this project" />
      <SkeletonTable rows={5} columns={4} label="Loading applications" />
    </>
  );

  return (
    <>
      <PageHeader
        title="Applications"
        description={`Applications under test in ${project?.name ?? 'this project'}.`}
        actions={can(Permissions.applicationWrite) && (
          // Stays mounted while the panel is open so aria-expanded can actually say so,
          // and so a keyboard user has a way back out (QA pass, ISSUE-003).
          <button type="button" className="btn-primary"
                  onClick={() => { setAdding(!adding); setError(null); }} {...panel.triggerProps}>
            Add application
          </button>
        )}
      />

      {(adding || editingId) && (
        <Card title={editingId ? `Edit ${editing?.name ?? 'application'}` : 'Add an application'}
              {...panel.panelProps}
              description={editingId
                ? 'Changing the login or the crawl boundary takes effect on the next discovery run.'
                : 'Discovery will stay inside the allowed domains and budgets you set here.'}
              className="mb-4">
          {editingId && !editing ? (
            // The fields use defaultValue, which only applies when the input mounts. Showing
            // the form before the detail arrives would fill it with create-defaults and then
            // leave them there, so somebody saving immediately would overwrite their real
            // crawl boundary and budgets with values they never typed.
            <Spinner label="Loading the application" />
          ) : (
          /* Keyed so switching between add and edit re-applies the defaults rather than
             leaving the previous application's values in the fields. */
          <form key={editingId ?? 'new'} onSubmit={handleSubmit}
                className="grid gap-3.5 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="app-name">Name</label>
              <input id="app-name" name="name" required className="input" placeholder="Demo Bank"
                     defaultValue={editing?.name ?? ''} />
            </div>
            <div>
              <label className="label" htmlFor="baseUrl">Base URL</label>
              <input id="baseUrl" name="baseUrl" type="url" required className="input"
                     placeholder="http://localhost:4200/dashboard"
                     defaultValue={editing?.baseUrl ?? ''} />
              <p className="mt-1 text-xs text-ink-muted">Where discovery starts once signed in.</p>
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="description">Description</label>
              <input id="description" name="description" className="input"
                     defaultValue={editing?.description ?? ''} />
            </div>
            <div>
              <label className="label" htmlFor="allowedDomains">Additional allowed domains</label>
              <input id="allowedDomains" name="allowedDomains" className="input" placeholder="cdn.example.com"
                     defaultValue={editing?.allowedDomains ?? ''} />
              <p className="mt-1 text-xs text-ink-muted">Comma-separated. The base URL's host is always allowed.</p>
            </div>
            <div>
              <label className="label" htmlFor="excludedPaths">Excluded paths</label>
              <input id="excludedPaths" name="excludedPaths" className="input"
                     defaultValue={editing?.excludedPaths ?? '/logout,/signout,/delete'} />
              <p className="mt-1 text-xs text-ink-muted">Paths the crawler must never open.</p>
            </div>
            <div>
              <label className="label" htmlFor="maxCrawlDepth">Crawl depth</label>
              <input id="maxCrawlDepth" name="maxCrawlDepth" type="number" min={1} max={10}
                     defaultValue={editing?.maxCrawlDepth ?? 3} className="input" />
            </div>
            <div>
              <label className="label" htmlFor="maxPages">Page budget</label>
              <input id="maxPages" name="maxPages" type="number" min={1} max={1000}
                     defaultValue={editing?.maxPages ?? 50} className="input" />
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="pagesPerRouteShape">Pages per route</label>
              <input id="pagesPerRouteShape" name="pagesPerRouteShape" type="number" min={0} max={1000}
                     defaultValue={editing?.pagesPerRouteShape ?? 3} className="input" />
              <p className="mt-1 text-xs text-ink-muted">
                Pages that share one route, such as /accounts/1 and /accounts/2, are usually one
                screen with different data. Discovery maps this many of each and lists the rest
                as not opened. 0 maps every page.
              </p>
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="seedUrls">Routes to explore (optional)</label>
              <textarea id="seedUrls" name="seedUrls" rows={3} className="input"
                        placeholder={'/dashboard\n/users\n/reports/monthly'}
                        defaultValue={editing?.seedUrls?.split(',').join('\n') ?? ''} />
              <p className="mt-1 text-xs text-ink-muted">
                Leave this empty for most applications: discovery starts at the base URL, signs in,
                and follows every link it finds by itself, page after page, within the depth and
                page budget. Add a route only for a page nothing links to, such as a deep link
                sent by email. If the menu is made of buttons rather than links, choose "Also
                click navigation controls" below instead of listing every page. One per line or
                comma separated; paths or full URLs. Each one is still checked against the allowed
                domains, the excluded paths and robots.txt.
              </p>
            </div>
            <div className="sm:col-span-2">
              <label className="flex items-center gap-2 text-sm text-ink" htmlFor="useSitemap">
                <input id="useSitemap" name="useSitemap" type="checkbox"
                       defaultChecked={editing?.useSitemap ?? true} />
                Read the application's sitemap
              </label>
              <p className="mt-1 text-xs text-ink-muted">
                Discovery reads /sitemap.xml and explores what it lists. A plain request for a
                file the application publishes about itself.
              </p>
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="interactionMode">How discovery explores</label>
              <select id="interactionMode" name="interactionMode" className="input"
                      defaultValue={editing?.interactionMode ?? 'links'}>
                <option value="links">Follow links only</option>
                <option value="navigation">Also click navigation controls</option>
                <option value="interactive">Click anything that does not look like it changes data</option>
              </select>
              <ul className="mt-1 space-y-1 text-xs text-ink-muted">
                <li><strong className="text-ink">Follow links only:</strong> opens every link it finds and
                  clicks nothing. The safest choice. Enough when the menu is made of ordinary links.</li>
                <li><strong className="text-ink">Also click navigation controls:</strong> also presses buttons in
                  the menu, sidebar and tabs. Choose this when the menu is buttons rather than links, which is
                  common in single-page apps: with links only, discovery finds the first screen and stops.</li>
                <li><strong className="text-ink">Click anything that does not look like it changes data:</strong> also
                  presses other buttons on each screen, such as "View", "Details" or "Show more", to reach
                  screens only they open. Finds the most, and clicks the most on a running system.</li>
                <li>No choice ever presses a button whose label reads like delete, pay, send, save or submit.</li>
              </ul>
            </div>
            <div className="sm:col-span-2">
              <label className="flex items-center gap-2 text-sm text-ink" htmlFor="respectRobotsTxt">
                <input id="respectRobotsTxt" name="respectRobotsTxt" type="checkbox"
                       defaultChecked={editing?.respectRobotsTxt ?? true} />
                Respect robots.txt
              </label>
              <p className="mt-1 text-xs text-ink-muted">
                Discovery reads the site's robots.txt and will not open a path it disallows. If the
                file cannot be read at all, nothing is explored, because rules nobody can see are
                not permission. Turn this off only for an application you are responsible for.
              </p>
            </div>

            <fieldset className="sm:col-span-2 grid gap-3.5 sm:grid-cols-2 border-t border-line pt-3.5">
              <legend className="label">Authentication</legend>
              <div>
                <label className="label" htmlFor="authStrategy">Strategy</label>
                <select id="authStrategy" name="authStrategy" className="input"
                        defaultValue={editing?.authStrategy ?? 'formLogin'}>
                  <option value="none">None — the application needs no sign-in</option>
                  <option value="formLogin">Form login</option>
                  <option value="bearerToken">Bearer token</option>
                  <option value="basicAuth">HTTP basic</option>
                </select>
              </div>
              <div>
                <label className="label" htmlFor="loginUrl">Login URL</label>
                <input id="loginUrl" name="loginUrl" type="url" className="input"
                       placeholder="http://localhost:4200/login"
                       defaultValue={editing?.loginUrl ?? ''} />
              </div>
              <div>
                <label className="label" htmlFor="username">Username</label>
                <input id="username" name="username" className="input" autoComplete="off" />
              </div>
              <div>
                <label className="label" htmlFor="password">Password</label>
                <input id="password" name="password" type="password" className="input" autoComplete="off" />
                <p className="mt-1 text-xs text-ink-muted">
                  Encrypted with AES-256-GCM on arrival. Never returned by the API, never written to evidence.
                  {editing?.hasCredentials
                    ? ' Credentials are already stored. Leave both fields blank to keep them.'
                    : ''}
                </p>
              </div>
              <div>
                <label className="label" htmlFor="otpMode">Second step after sign-in (one-time code)</label>
                <select id="otpMode" name="otpMode" className="input" defaultValue={editingId ? '' : 'none'}>
                  {editingId && <option value="">Keep what is stored</option>}
                  <option value="none">None — no code is asked for</option>
                  <option value="fixed">Fixed test code</option>
                  <option value="totp">Authenticator app secret (TOTP)</option>
                </select>
              </div>
              <div>
                <label className="label" htmlFor="otpValue">Code or secret</label>
                <input id="otpValue" name="otpValue" type="password" className="input" autoComplete="off"
                       placeholder="246810 or JBSWY3DPEHPK3PXP" />
                <p className="mt-1 text-xs text-ink-muted">
                  For an application that asks for a code after the password. A fixed code is one the
                  test environment always accepts. An authenticator secret is the key behind the QR
                  code when the test account's authenticator was set up (letters A–Z and digits
                  2–7); the worker computes the current code from it at every sign-in. Codes sent by
                  SMS or email cannot be read automatically: ask for a fixed test code for the test
                  account instead. Encrypted like the password and masked in evidence.
                  {editingId ? ' Leave blank to keep the stored code.' : ''}
                </p>
              </div>
              <div className="sm:col-span-2">
                <label className="label" htmlFor="successUrlContains">Post-login URL contains</label>
                <input id="successUrlContains" name="successUrlContains" className="input" placeholder="/dashboard"
                       defaultValue={String(parseLoginFlow(editing?.loginFlowJson).successUrlContains ?? '')} />
                <p className="mt-1 text-xs text-ink-muted">
                  How the platform confirms sign-in worked instead of mapping the login page repeatedly.
                </p>
              </div>
              <details className="sm:col-span-2" open={LOGIN_HINTS.slice(1).some(key => parseLoginFlow(editing?.loginFlowJson)[key])}>
                <summary className="cursor-pointer text-sm text-ink">Sign-in page fields (only if sign-in fails)</summary>
                <p className="mt-1 text-xs text-ink-muted">
                  The worker finds the sign-in form itself, including one that renders late, sits in a
                  frame, or asks for the user id and the password on separate screens. If it still
                  cannot, the failure lists the fields it saw; put a CSS selector for each control here,
                  such as <code>#userId</code> or <code>input[name="loginPwd"]</code>.
                </p>
                <div className="mt-2 grid gap-3.5 sm:grid-cols-3">
                  {([['usernameSelector', 'Selector: user name field', '#userId'], ['passwordSelector', 'Selector: password field', 'input[name="pwd"]'],
                     ['submitSelector', 'Selector: sign-in button', 'button#login']] as const).map(([key, label, placeholder]) => (
                    <div key={key}>
                      <label className="label" htmlFor={key}>{label}</label>
                      <input id={key} name={key} className="input font-mono text-xs" placeholder={placeholder}
                             defaultValue={String(parseLoginFlow(editing?.loginFlowJson)[key] ?? '')} />
                    </div>
                  ))}
                </div>
              </details>
            </fieldset>

            {error !== null && <div className="sm:col-span-2"><ErrorNotice error={error} /></div>}

            <div className="sm:col-span-2 flex gap-2">
              <button type="submit" className="btn-primary"
                      disabled={create.isPending || update.isPending}>
                {editingId
                  ? (update.isPending ? 'Saving…' : 'Save changes')
                  : (create.isPending ? 'Creating…' : 'Create application')}
              </button>
              <button type="button" className="btn-secondary"
                      onClick={() => { setAdding(false); setEditingId(null); setError(null); }}>
                Cancel
              </button>
            </div>
          </form>
          )}
        </Card>
      )}

      {applications.length === 0 && !adding ? (
        <Card>
          <EmptyState
            title="No applications yet"
            description="Add the web application you want to test. The platform will explore it, build a model of its pages and elements, and generate tests from that model."
            action={can(Permissions.applicationWrite) && (
              <button type="button" className="btn-primary" onClick={() => setAdding(true)} {...panel.triggerProps}>Add your first application</button>
            )}
          />
        </Card>
      ) : (
        <>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-4">
          <Metric label="Applications" value={applications.length} onClick={() => discovered.set(null)} active={discovered.filter === null} />
          <Metric label="Discovered" value={applications.filter(a => a.lastDiscoveryStatus === 'completed').length} tone="good"
                  onClick={() => discovered.toggle('done')} active={discovered.is('done')} />
          <Metric label="Not yet discovered" value={applications.filter(a => !a.lastDiscoveryStatus).length} tone="warn"
                  onClick={() => discovered.toggle('never')} active={discovered.is('never')} />
          <Metric label="Discovery failed or running" value={applications.filter(a => a.lastDiscoveryStatus && a.lastDiscoveryStatus !== 'completed').length}
                  onClick={() => discovered.toggle('other')} active={discovered.is('other')} />
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          {applications.filter(a => discovered.filter === null
              || discovered.filter === 'done' && a.lastDiscoveryStatus === 'completed'
              || discovered.filter === 'never' && !a.lastDiscoveryStatus
              || discovered.filter === 'other' && a.lastDiscoveryStatus && a.lastDiscoveryStatus !== 'completed').map(application => (
            <Card
              key={application.id}
              title={application.name}
              description={application.baseUrl}
              actions={application.lastDiscoveryStatus
                ? <StatusBadge status={application.lastDiscoveryStatus} />
                : <span className="badge bg-surface-sunken text-ink-muted">Not yet discovered</span>}
            >
              <dl className="grid grid-cols-4 gap-3 mb-4">
                {/* Each count opens what it counts. */}
                <div className="kv"><dt>Pages</dt><dd className="font-semibold"><Link className="text-brand hover:underline" to={`/applications/${application.id}/graph`}>{application.pageCount}</Link></dd></div>
                <div className="kv"><dt>Elements</dt><dd className="font-semibold"><Link className="text-brand hover:underline" to={`/applications/${application.id}/graph`}>{application.elementCount}</Link></dd></div>
                <div className="kv"><dt>API calls</dt><dd className="font-semibold"><Link className="text-brand hover:underline" to={`/applications/${application.id}/graph`}>{application.apiEndpointCount}</Link></dd></div>
                <div className="kv"><dt>Journeys</dt><dd className="font-semibold"><Link className="text-brand hover:underline" to="/tests">{application.journeyCount}</Link></dd></div>
              </dl>

              <p className="text-xs text-ink-muted mb-3">
                Authentication: {AUTH_STRATEGY_LABELS[application.authStrategy] ?? humanize(application.authStrategy)}
                {application.hasCredentials && ' · credentials configured'}
                {application.lastDiscoveredAt && ` · last explored ${formatRelative(application.lastDiscoveredAt)}`}
              </p>

              {/* The off state is the one worth noticing without reading, because it is the
                  one where a crawl ignores what the site asked for. On is the default and
                  stays as quiet prose. */}
              <p className="text-xs mb-3">
                {application.respectRobotsTxt ? (
                  <span className="text-ink-muted">Crawl boundary: robots.txt is respected.</span>
                ) : (
                  <span className="badge bg-warn-light text-warn">robots.txt is ignored</span>
                )}
              </p>

              <div className="flex flex-wrap items-center gap-2">
                {can(Permissions.discoveryRun) && (
                  <button
                    type="button"
                    className="btn-primary btn-sm"
                    disabled={startDiscovery.isPending}
                    onClick={() => startDiscovery.mutate(application.id)}
                  >
                    {startDiscovery.isPending ? 'Starting…' : 'Run discovery'}
                  </button>
                )}
                {can(Permissions.applicationWrite) && (
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    data-testid={`edit-${application.id}`}
                    onClick={() => {
                      setEditingId(application.id);
                      setAdding(false);
                      setError(null);
                    }}
                    {...panel.triggerProps}
                  >
                    Edit
                  </button>
                )}
                {application.pageCount > 0 && (
                  <Link to={`/applications/${application.id}/graph`} className="btn-secondary btn-sm">
                    View application map
                  </Link>
                )}
                {can(Permissions.applicationWrite) && (
                  <label className="flex items-center gap-2 text-xs text-ink ml-auto">
                    <input
                      type="checkbox"
                      checked={application.respectRobotsTxt}
                      // Scoped to the card being saved. A single isPending would disable
                      // every application's checkbox while one of them is in flight.
                      disabled={setRobots.isPending && setRobots.variables?.applicationId === application.id}
                      onChange={event => {
                        const respectRobotsTxt = event.target.checked;
                        // Only the off direction is confirmed. Turning it back on restores
                        // the default and needs no ceremony; turning it off from a list card
                        // is a decision about somebody else's site and is too easy to click.
                        if (!respectRobotsTxt) {
                          setPendingRobots({ id: application.id, name: application.name });
                          return;
                        }
                        setRobots.mutate({ applicationId: application.id, respectRobotsTxt });
                      }}
                    />
                    Respect robots.txt
                  </label>
                )}
              </div>
            </Card>
          ))}
        </div>
        </>
      )}
      <ConfirmDialog
        open={pendingRobots !== null}
        title="Ignore robots.txt on this application?"
        body={<>Discovery will open paths <span className="font-medium text-ink">{pendingRobots?.name}</span> asked
              crawlers to leave alone. This is a decision about somebody else's site, it is recorded in the audit
              log, and it stays off until you turn it back on.</>}
        confirmLabel="Ignore robots.txt"
        busy={setRobots.isPending}
        onCancel={() => setPendingRobots(null)}
        onConfirm={() => {
          if (pendingRobots) setRobots.mutate({ applicationId: pendingRobots.id, respectRobotsTxt: false });
          setPendingRobots(null);
        }}
      />
    </>
  );
}
