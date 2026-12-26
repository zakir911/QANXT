import { useEffect, useRef, useState } from 'react';
import type { ReactNode, Ref } from 'react';
import { humanize } from '../lib/format';
import { CustodyTag } from './CustodyTag';

/** Status colouring, in one place so a verdict never looks different on two screens. */
const STATUS_TONE: Record<string, string> = {
  passed: 'bg-good-light text-good',
  healed: 'bg-info-light text-info',
  flaky: 'bg-warn-light text-warn',
  failed: 'bg-bad-light text-bad',
  error: 'bg-bad-light text-bad',
  blocked: 'bg-warn-light text-warn',
  skipped: 'bg-surface-sunken text-ink-muted',
  cancelled: 'bg-surface-sunken text-ink-muted',
  timedOut: 'bg-bad-light text-bad',
  running: 'bg-brand-light text-brand',
  queued: 'bg-surface-sunken text-ink-muted',
  pending: 'bg-surface-sunken text-ink-muted',
  completed: 'bg-good-light text-good',
  partiallyCompleted: 'bg-warn-light text-warn',
  proposed: 'bg-warn-light text-warn',
  applied: 'bg-info-light text-info',
  approved: 'bg-good-light text-good',
  rejected: 'bg-bad-light text-bad',
  reverted: 'bg-surface-sunken text-ink-muted',
  critical: 'bg-bad-light text-bad',
  high: 'bg-warn-light text-warn',
  medium: 'bg-brand-light text-brand',
  low: 'bg-surface-sunken text-ink-muted',
  informational: 'bg-surface-sunken text-ink-muted',

  // Security. The finding statuses carry weight in one direction only: something confirmed
  // or regressed is coloured as a problem, and something a person set aside is deliberately
  // quiet rather than green — a false positive is not an achievement, it is a decision.
  potential: 'bg-warn-light text-warn',
  confirmed: 'bg-bad-light text-bad',
  regressed: 'bg-bad-light text-bad',
  regression: 'bg-bad-light text-bad',
  needsReview: 'bg-warn-light text-warn',
  falsePositive: 'bg-surface-sunken text-ink-muted',
  accepted: 'bg-surface-sunken text-ink-muted',
  resolved: 'bg-good-light text-good',

  // Gate outcomes. REVIEW is amber rather than green on purpose: it covers "nobody scanned",
  // and a green badge there would be the exact misreading the gate exists to prevent.
  pass: 'bg-good-light text-good',
  review: 'bg-warn-light text-warn',
  fail: 'bg-bad-light text-bad',
  'not measured': 'bg-warn-light text-warn',

  // Scope state.
  enabled: 'bg-good-light text-good',
  disabled: 'bg-surface-sunken text-ink-muted',
  permitted: 'bg-warn-light text-warn'
};

const IN_PROGRESS = new Set(['running', 'queued', 'pending', 'inProgress', 'in_progress', 'starting']);

export function StatusBadge({ status, title }: { status: string; title?: string }) {
  const tone = STATUS_TONE[status] ?? 'bg-surface-sunken text-ink-muted';
  // Work still under way turns, so "running" is visibly alive and not a label that might
  // have been left behind by something that stopped.
  const busy = IN_PROGRESS.has(status);
  return (
    <span className={`badge ${tone} inline-flex items-center gap-1.5`} title={title}>
      {busy && <span className="inline-block h-3 w-3 rounded-full border-2 border-current border-t-transparent animate-spin" aria-hidden="true" data-testid="status-spinner" />}
      {humanize(status)}
    </span>
  );
}

/** The kind of testing a test case, defect or security finding falls under, from the server. */
export interface TestingType { name: string; group: string }

/**
 * The testing-type tag: which kind of testing a record falls under, nothing more.
 *
 * Outlined and neutral on purpose. DESIGN.md gives every colour a fixed meaning (red is a real
 * failure, amber is not run), and a type is not a verdict, so it must not borrow one. A
 * security finding reads "Security · Authentication" so the family is never lost when the
 * area is shown. A record nothing describes gets no tag rather than a guessed one.
 */
export function TestingTypeTag({ type }: { type?: TestingType | null }) {
  if (!type) return null;
  const label = type.group === 'Security' && type.name !== 'Security' ? `Security · ${type.name}` : type.name;
  return (
    <span className="badge inline-flex items-center whitespace-nowrap border border-line-strong bg-surface text-ink"
          title={`Type of testing: ${type.group} — ${type.name}`} data-testid="testing-type">
      {label}
    </span>
  );
}

export function Card({ id, title, description, actions, children, className = '', labelledBy, sectionRef }: {
  id?: string;
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Set by {@link useDisclosedPanel} so a panel that appears on demand names itself. */
  labelledBy?: string;
  sectionRef?: Ref<HTMLElement>;
}) {
  return (
    <section
      id={id}
      ref={sectionRef}
      className={`card ${className}`}
      aria-labelledby={labelledBy}
    >
      {(title || actions) && (
        <header className="flex flex-wrap items-start justify-between gap-4 px-5 py-4 border-b border-line">
          {/* flex-wrap and min-w-0 are what keep a narrow viewport from scrolling sideways.
              `.badge` is whitespace-nowrap and the actions are shrink-0, so a card whose
              title and status badge together exceed the width had no way to give: neither
              side could shrink, and the row ran past the screen (QA pass, ISSUE-002,
              measured at 430px against a 375px viewport). Wrapping drops the actions onto
              their own line instead, and min-w-0 lets a long title shrink rather than
              push, because a flex item defaults to min-width:auto. */}
          <div className="min-w-0">
            {title && <h2 id={labelledBy} className="text-base font-semibold text-ink">{title}</h2>}
            {description && <p className="text-sm text-ink-muted mt-0.5">{description}</p>}
          </div>
          {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
        </header>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}

/**
 * Wires a form panel that appears when a button is pressed.
 *
 * These panels opened with nothing to announce them and focus left on `<body>`, so a
 * keyboard or screen-reader user got no signal that a form had appeared and had to tab
 * through the header and fifteen navigation links to reach the first field.
 *
 * They are laid out inline, in the page flow, so they are NOT modals: marking them
 * `aria-modal` would tell a screen reader the rest of the page is inert when it is not.
 * A named region plus moved focus is the accurate treatment — the panel announces itself,
 * and the trigger says whether it is open.
 *
 * For the trigger to say that, it has to still be on the page while the panel is open.
 * Every caller used to drop it (`{open && <button …>}`), so `aria-expanded` could only
 * ever be read as "false": a control that announces collapsed and then disappears instead
 * of announcing expanded. Callers keep the trigger mounted and let it toggle, which also
 * gives a keyboard user somewhere to go back to (QA pass, ISSUE-003).
 *
 * `onClose` wires Escape and focus return. Without it the panel still works, but a
 * keyboard user who lands in it can only leave by finding Cancel or tabbing the whole
 * form (ISSUE-004). Escape is handled only while focus is inside the panel: the page
 * around it is live, not inert, so Escape pressed elsewhere is not ours to swallow.
 *
 * `id` must be unique on the page; pass something stable like 'new-project'.
 */
export function useDisclosedPanel(id: string, open: boolean, onClose?: () => void) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const headingId = `${id}-heading`;

  // Held in a ref so an inline arrow from the caller does not resubscribe the key
  // listener on every render.
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });

  // Whatever had focus when the panel opened, so closing can hand it back.
  const openedFrom = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    openedFrom.current = document.activeElement as HTMLElement | null;
    const first = sectionRef.current?.querySelector<HTMLElement>(
      'input:not([type="hidden"]), select, textarea'
    );
    // preventScroll: the panel is already in view, and yanking the viewport on open is
    // its own annoyance.
    first?.focus({ preventScroll: true });
  }, [open]);

  // Where focus goes when the panel closes. Left alone it lands on <body>, which strands
  // a keyboard user at the top of the document after every cancel.
  //
  // Not a ref on the trigger: `triggerProps` is spread onto more than one button on some
  // pages (a header action and an empty-state action), and one ref across several
  // elements is last-one-wins, so focus came back to an arbitrary trigger. The opener is
  // the right target, and when it has since unmounted — the empty-state button goes away
  // as soon as the panel it opened appears — any mounted trigger for this panel will do.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) {
      const opener = openedFrom.current;
      // `document.body` is connected but not focusable, so it is not a usable target:
      // a panel opened by a programmatic click (or any path that never focused a control)
      // would otherwise "restore" focus to nothing and leave the user on <body>.
      const usable = opener !== null && opener.isConnected && opener !== document.body;
      const target = usable ? opener : document.querySelector<HTMLElement>(`[aria-controls="${id}"]`);
      target?.focus({ preventScroll: true });
    }
    wasOpen.current = open;
  }, [open, id]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const inside = sectionRef.current?.contains(document.activeElement);
      if (!inside) return;
      event.stopPropagation();
      onCloseRef.current?.();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  return {
    /** Spread onto the button that opens the panel. Keep it mounted while open. */
    triggerProps: { 'aria-expanded': open, 'aria-controls': id } as const,
    /** Spread onto the Card that is the panel. */
    panelProps: { id, labelledBy: headingId, sectionRef } as const
  };
}

export function Metric({ label, value, tone = 'neutral', hint, onClick, active = false }: {
  label: string;
  value: ReactNode;
  tone?: 'neutral' | 'good' | 'bad' | 'warn' | 'info';
  hint?: string;
  /** Makes the tile a filter or a link: pressing it reaches the records behind the figure. */
  onClick?: () => void;
  /** Whether this tile's filter is the one applied. */
  active?: boolean;
}) {
  const tones = {
    neutral: 'text-ink',
    good: 'text-good',
    bad: 'text-bad',
    warn: 'text-warn',
    info: 'text-info'
  };
  /**
   * A zero is never coloured, whatever tone the caller asked for.
   *
   * DESIGN.md: "Red appears only where something really failed." A tile reading FAILED 0 in
   * red says the opposite of what it counts, and the Test runs page showed three coloured
   * zeros side by side — a violet 0, a green 0 and a red 0 — none of which stood for
   * anything that happened. Colour here is a verdict, so it belongs to the number being
   * non-zero, not to the label above it. The caller keeps passing its tone; this only
   * withholds it while there is nothing to report.
   */
  const nothingToReport = value === 0 || value === '0';
  const tone_ = nothingToReport ? 'neutral' : tone;

  /*
   * A metric tile IS the custody tag DESIGN.md specifies: a count, a muted label, and a way
   * to reach the records behind it. It had been drawn as a plain card, so a figure you can
   * open and a figure you can only take on trust looked the same. The tag draws that line.
   */
  return (
    <CustodyTag
      label={label}
      value={value}
      hint={hint}
      tone={tones[tone_]}
      onOpen={onClick}
      active={active}
      openLabel={onClick
        ? (active
            ? `Showing ${label.toLowerCase()} — press again to show all`
            : `Show only ${label.toLowerCase()}`)
        : undefined}
    />
  );
}

/** One filter a row of metric tiles selects: pressing the active tile clears it. */
export function useMetricFilter<T extends string>(initial: T | null = null) {
  const [filter, setFilter] = useState<T | null>(initial);
  return {
    filter,
    set: setFilter,
    toggle: (value: T) => setFilter(current => (current === value ? null : value)),
    is: (value: T) => filter === value
  };
}

/** Says which tile filter is applied, with a way back to everything. */
export function FilterNote({ label, onClear }: { label: string | null; onClear: () => void }) {
  if (!label) return null;
  return (
    <div className="mb-3 flex items-center gap-2 text-sm" role="status">
      <span className="text-ink-muted">Showing only:</span>
      <span className="badge bg-brand/10 text-brand">{label}</span>
      <button type="button" className="text-brand hover:underline text-sm" onClick={onClear}>Show all</button>
    </div>
  );
}

/**
 * The empty state carries the next action rather than just reporting absence — an empty
 * screen that tells you nothing is the most common way a product feels broken when it is
 * merely new.
 */
/**
 * An empty exhibit: the custody tag with nothing filed in it.
 *
 * unslop's visuals pass asks for one moment that could only belong to this product, built
 * from what the product itself deals with rather than from stock decoration — and says an
 * empty state is one of the few places in an app that earns a visual at all. QA NXT's object
 * is the tagged exhibit, so an empty screen shows an empty tag: the ground, the punched hole
 * and the torn leading edge are all there, and the two rules where a count and a label
 * belong are blank.
 *
 * It is decoration in the strict sense — it carries no information the heading does not —
 * so it is hidden from assistive technology and drawn only where a screen has nothing else
 * to show.
 */
function EmptyExhibit() {
  return (
    <div aria-hidden className="mx-auto mb-5 w-40">
      <div className="relative rounded border border-solid border-tag-edge bg-tag px-4 py-3.5"
           style={{ borderLeftStyle: 'dashed', borderLeftWidth: 2 }}>
        <span className="absolute left-0 top-1/2 -ml-[3px] -mt-[4px] h-2 w-2 rounded-full
                         border border-tag-edge bg-surface-sunken" />
        {/* Where the label goes. */}
        <span className="block h-1.5 w-12 rounded-sm bg-tag-edge/60" />
        {/* Where the count goes. Wider and taller, because a count is the loud part. */}
        <span className="mt-2.5 block h-3.5 w-20 rounded-sm border border-dashed border-unbacked" />
      </div>
    </div>
  );
}

export function EmptyState({ title, description, action }: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="text-center py-12 px-6">
      <EmptyExhibit />
      <h3 className="text-base font-semibold text-ink">{title}</h3>
      <p className="mt-1.5 text-sm text-ink-muted max-w-md mx-auto">{description}</p>
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

/**
 * `action` is the way out when retrying cannot work.
 *
 * "Try again" is the right offer for a request that failed in transit. It is the wrong and
 * only offer for a record that does not exist: opening a run id that was never real left
 * the reader on a dead end whose one button could never succeed, with no link back to the
 * list. A caller that knows the resource is missing passes somewhere to go instead.
 */
export function ErrorNotice(
  { error, onRetry, action }: { error: unknown; onRetry?: () => void; action?: ReactNode }
) {
  const message = error instanceof Error ? error.message : String(error);
  const correlationId = (error as { correlationId?: string }).correlationId;
  // What the API says is wrong with each field. The headline alone — "The registration details
  // are not valid." — names no field and no rule, so a person typing a nine-character password
  // under a hint asking for twelve was told only that something was wrong. Every form in the
  // console shows its errors through here, so every one of them had the same gap.
  const fieldErrors = (error as { fieldErrors?: Record<string, string[]> }).fieldErrors;
  const reasons = fieldErrors
    ? [...new Set(Object.values(fieldErrors).flat().filter(reason => reason.trim().length > 0))]
    : [];

  return (
    <div role="alert" className="rounded-lg border border-bad/25 bg-bad-light px-4 py-3">
      <p className="text-sm font-semibold text-bad">{message}</p>
      {reasons.length > 0 && (
        <ul className="mt-1 list-disc pl-5 text-sm text-bad">
          {reasons.map(reason => <li key={reason}>{reason}</li>)}
        </ul>
      )}
      {correlationId && (
        <p className="mt-1 text-xs text-bad/80 font-mono">Reference: {correlationId}</p>
      )}
      {(onRetry || action) && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {onRetry && (
            <button type="button" onClick={onRetry} className="btn-secondary btn-sm">
              Try again
            </button>
          )}
          {action}
        </div>
      )}
    </div>
  );
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 text-sm text-ink-muted py-8 justify-center" role="status">
      <span
        className="inline-block h-4 w-4 rounded-full border-2 border-line border-t-brand animate-spin"
        aria-hidden="true"
      />
      {label}…
    </div>
  );
}

export function PageHeader({ title, description, actions }: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
      <div>
        <h1 className="text-display font-semibold text-ink">{title}</h1>
        {description && <p className="text-sm text-ink-muted mt-1">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

/** A labelled note that content came from the built-in rules, not a model. */
export function ProviderNote({ provider, model, isLocal }: {
  provider: string;
  model: string;
  isLocal: boolean;
}) {
  return (
    <p className="text-xs text-ink-muted">
      {isLocal ? (
        <>Generated by QA NXT's built-in rules (<span className="font-mono">{model}</span>) — no model provider is configured.</>
      ) : (
        <>Generated by <span className="font-medium">{provider}</span> <span className="font-mono">{model}</span>.</>
      )}
    </p>
  );
}

export function ConfidenceBar({ value }: { value: number }) {
  const tone = value >= 85 ? 'bg-good' : value >= 70 ? 'bg-warn' : 'bg-bad';
  return (
    <div className="flex items-center gap-2 min-w-[8rem]">
      <div className="h-1.5 flex-1 rounded-full bg-line overflow-hidden">
        <div className={`h-full ${tone}`} style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
      </div>
      <span className="text-xs font-semibold tabular-nums text-ink-muted w-9 text-right">{value}%</span>
    </div>
  );
}

/**
 * Search and paging over a long list, as one hook so every table behaves the same way.
 *
 * Measured on a real project before this existed: the test case list rendered **7,774 rows
 * in one table** — 489,741 pixels tall, 132,745 DOM nodes — with no search and no paging.
 * The status cards above it filter, which helps until you filter to "never run" and get
 * 7,304 rows. Coverage did the same with 771. Finding one test meant scrolling half a
 * million pixels or using the browser's own find, which only sees what is rendered.
 *
 * Three decisions worth stating, because each is a trade:
 *
 * Search filters the whole list, not the page you are looking at. A search that only looked
 * at the current page would be a worse lie than no search at all.
 *
 * Paging rather than infinite scroll or virtualisation. A QA lead needs to say "row 340 of
 * 7,774" to somebody else and have them find it, which an infinite list cannot do; and
 * paging keeps the DOM small without the scroll-position bugs virtualisation brings.
 *
 * Changing the search or the filter returns to page one. Staying on page 40 of a list that
 * now has two pages shows an empty table, which reads as "nothing found" when the truth is
 * "you are past the end".
 */
export function useTableView<T>(
  rows: readonly T[],
  searchFields: (row: T) => (string | null | undefined)[],
  pageSize = 50
) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);

  const needle = query.trim().toLowerCase();
  const matched = needle === ''
    ? rows
    : rows.filter(row => searchFields(row).some(
        field => typeof field === 'string' && field.toLowerCase().includes(needle)));

  const pageCount = Math.max(1, Math.ceil(matched.length / pageSize));
  // Clamped rather than stored, so a filter applied from somewhere else in the page cannot
  // strand the reader past the end without this hook being told.
  const current = Math.min(page, pageCount);
  const start = (current - 1) * pageSize;
  const visible = matched.slice(start, start + pageSize);

  return {
    query,
    setQuery: (next: string) => { setQuery(next); setPage(1); },
    /** Call when something outside the search changes which rows qualify. */
    resetPage: () => setPage(1),
    visible,
    total: rows.length,
    matchCount: matched.length,
    page: current,
    pageCount,
    setPage,
    /** The range being shown, 1-based and inclusive, for "341 to 390 of 7,774". */
    from: matched.length === 0 ? 0 : start + 1,
    to: Math.min(start + pageSize, matched.length)
  };
}

/** A search box over a table. Labelled, because a bare magnifying glass is not a label. */
export function TableSearch(
  { value, onChange, placeholder, id = 'table-search', resultLabel }:
  { value: string; onChange: (next: string) => void; placeholder: string; id?: string;
    resultLabel?: string }
) {
  return (
    <div className="flex items-center gap-3">
      <label htmlFor={id} className="sr-only">{placeholder}</label>
      <input
        id={id}
        type="search"
        className="input w-80 max-w-full"
        placeholder={placeholder}
        value={value}
        onChange={event => onChange(event.target.value)}
      />
      {/* Announced, so somebody using a screen reader learns the list changed under them. */}
      <span className="text-sm text-ink-muted" role="status" aria-live="polite">{resultLabel}</span>
    </div>
  );
}

/**
 * Paging controls, shown only when there is more than one page.
 *
 * The count is always the denominator as well as the range, because DESIGN.md's rule about
 * never showing a figure without what it is out of applies here too: "Page 3 of 156" tells
 * you where you are, "341 to 390 of 7,774" tells you how much is left.
 */
export function Pagination(
  { page, pageCount, from, to, matchCount, total, onPage, noun }:
  { page: number; pageCount: number; from: number; to: number; matchCount: number;
    total: number; onPage: (page: number) => void; noun: string }
) {
  const filtered = matchCount !== total;
  const summary = matchCount === 0
    ? `No ${noun} match`
    : `${from.toLocaleString()} to ${to.toLocaleString()} of ${matchCount.toLocaleString()} ${noun}`
      + (filtered ? ` (filtered from ${total.toLocaleString()})` : '');

  if (pageCount <= 1) {
    return <p className="mt-3 text-sm text-ink-muted" role="status">{summary}</p>;
  }

  return (
    <nav className="mt-3 flex items-center justify-between gap-4" aria-label={`${noun} pages`}>
      <p className="text-sm text-ink-muted" role="status" aria-live="polite">{summary}</p>
      <div className="flex items-center gap-2">
        <button
          type="button" className="btn-secondary"
          onClick={() => onPage(page - 1)} disabled={page <= 1}
        >
          Previous
        </button>
        <span className="text-sm text-ink-muted tabular-nums">
          Page {page.toLocaleString()} of {pageCount.toLocaleString()}
        </span>
        <button
          type="button" className="btn-secondary"
          onClick={() => onPage(page + 1)} disabled={page >= pageCount}
        >
          Next
        </button>
      </div>
    </nav>
  );
}
