import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Activity, BadgeCheck, Bot, CalendarClock, ChevronLeft, FileSearch, FlaskConical,
  FileDown, Folder, Gauge, Layers, LifeBuoy, ListChecks, Lightbulb, Menu, Play, PanelLeft,
  ScrollText, Settings as SettingsIcon, ShieldCheck, Sparkles, Image as ImageIcon, UserCheck, Wrench, X,
  type LucideIcon
} from 'lucide-react';
import { apiRequest } from '../api/client';
import { Breadcrumbs } from './feedback';
import { useAuth } from '../lib/auth';
import { useProject } from '../lib/project';
import { BreadcrumbProvider, useBreadcrumbName } from '../lib/breadcrumb';
import { VersionBadge } from './VersionBadge';

interface Meta { product: string; tagline: string; version: string; commit?: string }

/**
 * The application shell: a collapsible sidebar, a top bar and the content.
 *
 * This replaced a two-row horizontal nav. That row worked once it was split and measured,
 * but it had a ceiling: twenty destinations is already more than a horizontal bar holds at
 * 1280px, and the product has more coming. A sidebar scales down the page rather than
 * across it, groups without a second row, and gives the dense pages their vertical space
 * back. It is also what a QA lead coming from Linear, Datadog or Postman expects to find.
 *
 * The numbered workflow is kept exactly as it was. It is the best thing about the old
 * navigation — it teaches the order of the job to somebody who has never done it here — and
 * it becomes a vertical spine rather than being thrown away with the row that carried it.
 */

type Item = { to: string; label: string; icon: LucideIcon; end?: boolean; step?: number; title?: string };

/** The job, in the order it is done. The numbers are the teaching. */
const WORKFLOW: Item[] = [
  { to: '/projects', label: 'Projects', icon: Folder, step: 1, title: 'Choose or create the project' },
  { to: '/applications', label: 'Applications', icon: Layers, step: 2, title: 'Add the application and its sign-in' },
  { to: '/discovery', label: 'Discovery', icon: FileSearch, step: 3, title: 'Explore the application to find its pages and forms' },
  { to: '/testing', label: 'Testing', icon: FlaskConical, step: 4, title: 'Choose what to test, generate the tests and run them' },
  { to: '/runs', label: 'Test runs', icon: Play, step: 5, title: 'Follow the run and download the bug report' },
  // Security follows the automated run because that is when it is done: the scan reads the
  // same map the tests were built from, and its findings join the defects reviewed next.
  { to: '/security', label: 'Security', icon: ShieldCheck, step: 6, title: 'Scan the application for security weaknesses and read the findings' },
  { to: '/defects', label: 'Defects', icon: Activity, step: 7, title: 'Confirm or reject what the tests found' },
  { to: '/human-tasks', label: 'Human checks', icon: UserCheck, step: 8, title: 'Do the checks only a person can make' },
  { to: '/coverage', label: 'Coverage', icon: Gauge, step: 9, title: 'See what was tested and what was not' }
];

/** Everything that is not a step, grouped by the question it answers. */
const SECTIONS: { heading: string; items: Item[] }[] = [
  {
    heading: 'Evidence',
    items: [
      { to: '/tests', label: 'Test cases', icon: ListChecks, title: 'Every test, searchable' },
      { to: '/failures', label: 'Failures', icon: LifeBuoy, title: 'Failures grouped by cause' },
      { to: '/repository', label: 'Repository', icon: ScrollText, title: 'The application model discovery built' },
      { to: '/audit', label: 'Audit', icon: FileSearch, title: 'Who did what, and when' },
      { to: '/verification', label: 'Verification', icon: BadgeCheck, title: "The product's own verification record" },
      { to: '/reports', label: 'Reports', icon: FileDown, title: 'Everything this project will hand you as a file' }
    ]
  },
  {
    heading: 'Automation',
    items: [
      { to: '/schedules', label: 'Schedules', icon: CalendarClock, title: 'Runs that start on their own' },
      { to: '/healing', label: 'Healing', icon: Wrench, title: 'Repairs waiting for your approval' },
      { to: '/visual-baselines', label: 'Visual baselines', icon: ImageIcon, title: 'Page appearances waiting for your approval' },
      { to: '/agent', label: 'Agent', icon: Bot, title: 'The autonomous agent and its proposals' },
      { to: '/insights', label: 'Insights', icon: Lightbulb, title: 'Questions answered from the records' }
    ]
  },
  {
    heading: 'Setup',
    items: [{ to: '/settings', label: 'Settings', icon: SettingsIcon, title: 'People, providers and quality gates' }]
  }
];

const ALL: Item[] = [
  { to: '/', label: 'Dashboard', icon: Sparkles, end: true },
  ...WORKFLOW, ...SECTIONS.flatMap(s => s.items)
];

const COLLAPSED_KEY = 'qanxt.sidebar.collapsed';

/**
 * Whether the sidebar is collapsed, remembered between visits.
 *
 * Wrapped because storage throws in a private window and comes back empty after a reader
 * clears site data; a navigation that fails to render because it could not read a
 * preference would be a poor trade for remembering one.
 */
function useCollapsed() {
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(COLLAPSED_KEY) === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0'); } catch { /* not worth failing over */ }
  }, [collapsed]);
  return [collapsed, setCollapsed] as const;
}

function NavRow({ item, collapsed, onNavigate, height = 'h-9' }: {
  item: Item; collapsed: boolean; onNavigate: () => void;
  /** h-9 (36) for the workflow spine, h-8 (32) for the reference sections. */
  height?: 'h-9' | 'h-8';
}) {
  const Icon = item.icon;
  return (
    <li>
      <NavLink
        to={item.to}
        end={item.end}
        title={collapsed ? item.label : item.title}
        onClick={onNavigate}
        className={({ isActive }) =>
          `group flex ${height} items-center gap-2.5 rounded px-2 text-[13px] transition-colors ${
            isActive
              ? 'bg-brand-light font-medium text-brand'
              : 'text-ink-muted hover:bg-surface-sunken hover:text-ink'
          } ${collapsed ? 'justify-center px-0' : ''}`
        }
      >
        {/* One icon box width in every row, so the labels start on one line down the list. */}
        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
          <Icon size={16} strokeWidth={1.5} aria-hidden />
        </span>
        {!collapsed && <span className="truncate">{item.label}</span>}
        {/* The workflow step, written as one. A bare number in a box where a count usually
            sits was read as a count: "Defects 6" was taken for six defects on a run that had
            eight. */}
        {!collapsed && item.step !== undefined && (
          <span aria-hidden className="ml-auto shrink-0 text-[10px] font-medium uppercase tracking-normal text-ink-subtle">
            Step {item.step}
          </span>
        )}
      </NavLink>
    </li>
  );
}

function Shell() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { projects, projectId, setProjectId } = useProject();
  const [collapsed, setCollapsed] = useCollapsed();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const navRef = useRef<HTMLElement | null>(null);
  const [navMore, setNavMore] = useState(false);
  const measureNav = useCallback(() => {
    const el = navRef.current;
    if (!el) return;
    setNavMore(el.scrollHeight - el.clientHeight - el.scrollTop > 1);
  }, []);
  useEffect(() => {
    measureNav();
    const el = navRef.current;
    if (!el) return;
    const observer = new ResizeObserver(measureNav);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measureNav, collapsed, filter]);
  const matches = (item: Item) =>
    filter.trim() === '' || item.label.toLowerCase().includes(filter.trim().toLowerCase());
  const shownWorkflow = WORKFLOW.filter(matches);
  const shownSections = SECTIONS
    .map(section => ({ ...section, items: section.items.filter(matches) }))
    .filter(section => section.items.length > 0);
  const nothingMatches = filter.trim() !== '' && shownWorkflow.length === 0 && shownSections.length === 0
    && !matches(ALL[0]!);

  // Branding comes from the server so renaming the product is a configuration change.
  const { data: meta } = useQuery({
    queryKey: ['meta'],
    queryFn: () => apiRequest<Meta>('/api/v1/meta', { authenticated: false }),
    // Asked again every few minutes and on returning to the tab, so the version beside the
    // user follows a deploy rather than showing the one the page was opened on.
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true
  });

  // A route change closes the drawer. Without this, tapping a link on a phone leaves the
  // panel covering the page it just opened.
  useEffect(() => { setDrawerOpen(false); }, [location.pathname]);

  const handleSignOut = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const here = ALL.find(i => (i.end ? location.pathname === i.to : location.pathname.startsWith(i.to)));
  /**
   * Where this page sits. A section page is one crumb; a detail page under it is two, with
   * the section linked. The detail's own name belongs to the page, which sets it in its own
   * PageHeader — the shell does not know what a run is called and must not guess.
   */
  const deeperThanSection = Boolean(here && here.to !== '/' && location.pathname !== here.to);
  const detailName = useBreadcrumbName();
  const trail: { label: string; to?: string }[] = here
    ? deeperThanSection
      ? [{ label: here.label, to: here.to }, { label: detailName ?? 'Loading…' }]
      : [{ label: here.label }]
    : [{ label: 'Dashboard' }];
  const width = collapsed ? 'lg:w-14' : 'lg:w-60';

  const sidebar = (
    <>
      <div className={`flex h-12 items-center gap-2 border-b border-line px-3 ${collapsed ? 'lg:justify-center lg:px-0' : ''}`}>
        {!collapsed && (
          <span className="truncate font-semibold text-ink">{meta?.product ?? 'QA NXT'}</span>
        )}
        <button
          type="button"
          onClick={() => setCollapsed(!collapsed)}
          aria-expanded={!collapsed}
          aria-label={collapsed ? 'Expand the navigation' : 'Collapse the navigation'}
          className="ml-auto hidden h-7 w-7 items-center justify-center rounded text-ink-subtle
                     hover:bg-surface-sunken hover:text-ink lg:inline-flex"
        >
          {collapsed ? <PanelLeft size={16} strokeWidth={1.5} aria-hidden />
                     : <ChevronLeft size={16} strokeWidth={1.5} aria-hidden />}
        </button>
        <button type="button" onClick={() => setDrawerOpen(false)} aria-label="Close the navigation"
                className="ml-auto inline-flex h-7 w-7 items-center justify-center rounded
                           text-ink-subtle hover:bg-surface-sunken hover:text-ink lg:hidden">
          <X size={16} strokeWidth={1.5} aria-hidden />
        </button>
      </div>

      <nav aria-label="Main" ref={navRef} onScroll={measureNav}
           className={`flex-1 overflow-y-auto px-2 py-3 ${navMore ? 'border-b border-line' : ''}`}>
        {nothingMatches && (
          <p role="status" className="px-2 py-3 text-xs text-ink-muted">
            Nothing matches “{filter.trim()}”
          </p>
        )}
        {matches(ALL[0]!) && (
          <ul className="space-y-0.5">
            <NavRow item={ALL[0]!} collapsed={collapsed} onNavigate={() => setDrawerOpen(false)} />
          </ul>
        )}

        {shownWorkflow.length > 0 && (
          <>
            <p className={`px-2 pb-1 pt-5 text-xs font-medium text-ink-subtle ${collapsed ? 'lg:sr-only' : ''}`}>
              Workflow
            </p>
            <ul className="space-y-0.5">
              {shownWorkflow.map(item => (
                <NavRow key={item.to} item={item} collapsed={collapsed} onNavigate={() => setDrawerOpen(false)} />
              ))}
            </ul>
          </>
        )}

        {shownSections.map(section => (
          <div key={section.heading}>
            {/* 24 above the heading and 4 below it, so a heading sits with its own items
                rather than floating between two groups. */}
            <p className={`px-2 pb-1 pt-5 text-xs font-medium text-ink-subtle ${collapsed ? 'lg:sr-only' : ''}`}>
              {section.heading}
            </p>
            <ul className="space-y-0.5">
              {section.items.map(item => (
                <NavRow key={item.to} item={item} collapsed={collapsed} height="h-8"
                        onNavigate={() => setDrawerOpen(false)} />
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <div className={`border-t border-line p-2 ${collapsed ? 'lg:px-0' : ''}`}>
        {!collapsed && (
          <div className="flex items-center gap-2 px-2 pb-1">
            <p className="min-w-0 truncate text-xs text-ink-subtle" title={user?.email}>
              {user?.displayName}
            </p>
            <span className="ml-auto"><VersionBadge server={meta} /></span>
          </div>
        )}
        <button type="button" onClick={handleSignOut}
                title={collapsed ? 'Sign out' : undefined}
                className={`flex h-9 w-full items-center gap-2.5 rounded px-2 text-[13px] text-ink-muted
                            hover:bg-surface-sunken hover:text-ink ${collapsed ? 'lg:justify-center lg:px-0' : ''}`}>
          <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
            <ChevronLeft size={16} strokeWidth={1.5} aria-hidden className="rotate-180" />
          </span>
          {!collapsed && <span>Sign out</span>}
        </button>
      </div>
    </>
  );

  return (
    <div className="flex min-h-full">
      {/* The first thing a keyboard reaches, and hidden until then. WCAG 2.4.1. */}
      <a href="#main"
         className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded
                    focus:border focus:border-line focus:bg-surface focus:px-4 focus:py-2
                    focus:text-sm focus:font-medium focus:text-brand">
        Skip to the main content
      </a>

      {/* Desktop: a column. Below lg it is a drawer, so a phone gets the whole width. */}
      {/* lg:sticky with lg:h-screen, not lg:static. As a static flex child the sidebar
          stretched to the height of the page — measured at 2846px on the dashboard — so on
          any long screen the navigation scrolled away off the top and you had to come back
          up to move. Sticky keeps it in place and lets its own list scroll inside it. */}
      <aside className={`fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r border-line bg-surface
                         transition-transform lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${width}
                         ${drawerOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        {sidebar}
      </aside>
      {drawerOpen && (
        <div className="fixed inset-0 z-30 bg-ink/30 lg:hidden" aria-hidden
             onClick={() => setDrawerOpen(false)} />
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-3 border-b border-line
                           bg-surface px-4">
          <button type="button" onClick={() => setDrawerOpen(true)} aria-label="Open the navigation"
                  aria-expanded={drawerOpen}
                  className="inline-flex h-8 w-8 items-center justify-center rounded text-ink-muted
                             hover:bg-surface-sunken hover:text-ink lg:hidden">
            <Menu size={16} strokeWidth={1.5} aria-hidden />
          </button>

          <div className="min-w-0 flex-1">
            <Breadcrumbs trail={trail} className="" />
          </div>

          <input
            type="search"
            value={filter}
            onChange={e => setFilter(e.target.value)}
            placeholder="Find a screen"
            aria-label="Find a screen"
            className="hidden h-7 w-40 shrink-0 rounded border border-line bg-surface px-2 text-xs
                       placeholder:text-ink-subtle focus:border-brand sm:block"
          />

          <label className="flex shrink-0 items-center gap-2 text-xs text-ink-muted">
            <span className="hidden sm:inline">Project</span>
            <select value={projectId ?? ''} onChange={e => setProjectId(e.target.value || null)}
                    aria-label="Project"
                    className="max-w-[14rem] rounded border border-line bg-surface px-2 py-1 text-xs text-ink">
              <option value="">All projects</option>
              {projects.map(project => (
                <option key={project.id} value={project.id}>{project.name}</option>
              ))}
            </select>
          </label>
        </header>

        {/* tabIndex={-1} so the skip link can move focus here; without it the browser
            scrolls but focus stays behind, and the next Tab returns to the navigation. */}
        <main id="main" tabIndex={-1}
              className="flex-1 w-full max-w-[1180px] px-4 py-6 focus:outline-none">
          <Outlet />
        </main>

        <footer className="border-t border-line bg-surface px-4 py-3 text-xs text-ink-subtle">
          {meta?.product ?? 'QA NXT'} {meta?.version} · Runs offline on the built-in rules engine ·
          Synthetic and customer data is masked before it is stored.
        </footer>
      </div>
    </div>
  );
}


/**
 * The provider has to sit above the Shell rather than inside it: the Shell reads the name a
 * page below it sets, and a context read in the same component that provides it sees the
 * value one render late.
 */
export default function Layout() {
  return (
    <BreadcrumbProvider>
      <Shell />
    </BreadcrumbProvider>
  );
}
