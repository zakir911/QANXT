import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, X } from 'lucide-react';

/**
 * The pieces a screen needs while it is waiting, asking or reporting.
 *
 * All four sit on DESIGN.md's tokens: 8px panels, 6px controls, 4px chips, depth from
 * borders and the sunken surface rather than shadows, and no gradients. The one shadow in
 * here is on the dialog, which DESIGN.md allows for overlays at exactly one offset.
 */

/* ---------------------------------------------------------------- Skeleton */

/**
 * A grey bar where content will be, instead of a spinner.
 *
 * A spinner says "something is happening". A skeleton says "a table is coming, with roughly
 * this many rows", so the page does not jump when it arrives and a reader can start aiming
 * their eyes. It is aria-hidden with a live region beside it, because a screen reader should
 * hear "Loading" once rather than read out a scaffold.
 */
export function Skeleton({ className = '' }: { className?: string }) {
  return <span aria-hidden className={`block rounded bg-line/70 ${className}`} />;
}

export function SkeletonText({ lines = 3, className = '' }: { lines?: number; className?: string }) {
  return (
    <span aria-hidden className={`block space-y-2 ${className}`}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className={`h-3 ${i === lines - 1 ? 'w-2/5' : i % 2 ? 'w-4/5' : 'w-full'}`} />
      ))}
    </span>
  );
}

/** The shape of a loading table: a header rule and rows at the real row height. */
export function SkeletonTable({ rows = 6, columns = 5, label = 'Loading' }: {
  rows?: number; columns?: number; label?: string;
}) {
  return (
    <div className="card overflow-hidden">
      <span className="sr-only" role="status">{label}</span>
      <div aria-hidden className="bg-surface-sunken border-b border-line px-4 py-2.5 flex gap-4">
        {Array.from({ length: columns }, (_, i) => <Skeleton key={i} className="h-3 flex-1" />)}
      </div>
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} aria-hidden className="px-4 py-2.5 border-b border-line/70 last:border-b-0 flex gap-4">
          {Array.from({ length: columns }, (_, c) => (
            <Skeleton key={c} className={`h-3 ${c === 0 ? 'flex-[2]' : 'flex-1'}`} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** The shape of a loading row of metric tiles. */
export function SkeletonMetrics({ count = 4, label = 'Loading' }: { count?: number; label?: string }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <span className="sr-only" role="status">{label}</span>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} aria-hidden className="card p-5">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="mt-3 h-7 w-24" />
          <Skeleton className="mt-2 h-3 w-32" />
        </div>
      ))}
    </div>
  );
}

/* ----------------------------------------------------------------- Tooltip */

/**
 * A short definition on a technical term, on hover AND on focus.
 *
 * Hover-only would hide it from anybody using a keyboard, which in a QA tool is a large part
 * of the audience. The term keeps a dotted underline so a reader can tell there is something
 * to read before they go looking for it.
 */
export function Tooltip({ text, children }: { text: string; children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-flex">
      <span
        tabIndex={0}
        aria-describedby={open ? id : undefined}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}
        className="underline decoration-dotted decoration-line-strong underline-offset-2
                   focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand rounded-sm"
      >
        {children}
      </span>
      {open && (
        <span role="tooltip" id={id}
              className="absolute bottom-full left-0 z-30 mb-1.5 w-64 rounded border border-line-strong
                         bg-surface px-3 py-2 text-xs font-normal leading-relaxed text-ink">
          {text}
        </span>
      )}
    </span>
  );
}

/* ------------------------------------------------------------ ConfirmDialog */

/**
 * A confirmation before something that cannot be undone.
 *
 * DESIGN.md: destructive actions are ink-outlined with a confirm, not red, so red stays a
 * verdict rather than a mood. `confirmPhrase` asks the reader to type the thing's name for
 * the genuinely irreversible cases; without it, one deliberate press is enough.
 *
 * Focus moves into the dialog on open and returns to whatever opened it on close, because a
 * dialog you can tab behind is not a dialog.
 */
export function ConfirmDialog({ open, title, body, confirmLabel = 'Confirm', confirmPhrase,
                                onConfirm, onCancel, busy = false }: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel?: string;
  /** When given, the reader must type this exactly before the action is enabled. */
  confirmPhrase?: string;
  onConfirm: () => void;
  onCancel: () => void;
  busy?: boolean;
}) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const [typed, setTyped] = useState('');

  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    setTyped('');
    const first = panel.current?.querySelector<HTMLElement>('input, button');
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onCancel(); return; }
      if (e.key !== 'Tab' || !panel.current) return;
      const focusable = [...panel.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input, a[href], [tabindex]:not([tabindex="-1"])')];
      if (focusable.length === 0) return;
      const firstEl = focusable[0]!;
      const lastEl = focusable[focusable.length - 1]!;
      if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus(); }
      else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      (opener.current as HTMLElement | null)?.focus?.();
    };
  }, [open, onCancel]);

  if (!open) return null;
  const ready = !confirmPhrase || typed.trim() === confirmPhrase;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/30 px-4"
         onMouseDown={e => { if (e.target === e.currentTarget) onCancel(); }}>
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId}
           className="w-full max-w-md rounded-lg border border-line bg-surface p-5"
           style={{ boxShadow: '0 8px 24px rgba(16,26,43,0.12)' }}>
        <h2 id={titleId} className="text-heading font-semibold text-ink">{title}</h2>
        <div className="mt-2 text-sm text-ink-muted">{body}</div>
        {confirmPhrase && (
          <label className="mt-4 block">
            <span className="label">Type <span className="font-mono text-ink">{confirmPhrase}</span> to continue</span>
            <input className="input" value={typed} onChange={e => setTyped(e.target.value)}
                   autoComplete="off" spellCheck={false} />
          </label>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn-danger" onClick={onConfirm} disabled={!ready || busy}
                  aria-describedby={ready ? undefined : titleId}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------- Breadcrumbs */

/** Where this page sits, and the way back. The last crumb is the page and is not a link. */
export function Breadcrumbs({ trail, className = 'mb-3' }: {
  trail: { label: string; to?: string }[];
  /** The shell renders these inside a fixed-height bar, where a bottom margin would push. */
  className?: string;
}) {
  if (trail.length === 0) return null;
  return (
    <nav aria-label="Breadcrumb" className={className}>
      <ol className="flex flex-wrap items-center gap-1 text-xs text-ink-muted">
        {trail.map((crumb, i) => {
          const last = i === trail.length - 1;
          return (
            <li key={`${crumb.label}-${i}`} className="flex items-center gap-1">
              {i > 0 && <ChevronRight size={14} strokeWidth={1.5} aria-hidden className="text-ink-subtle" />}
              {crumb.to && !last
                ? <Link to={crumb.to} className="hover:text-ink hover:underline">{crumb.label}</Link>
                : <span aria-current={last ? 'page' : undefined} className={last ? 'text-ink' : ''}>{crumb.label}</span>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/* -------------------------------------------------------------------- Toast */

export interface Notice { id: number; tone: 'good' | 'bad'; text: string }

/**
 * What just happened, after an action that changed something.
 *
 * It is a live region rather than a decoration: a reader who cannot see the corner of the
 * screen still hears that the thing they pressed worked. An error stays until dismissed,
 * because an error nobody read is an error nobody fixed; a success clears itself.
 */
export function Toasts({ notices, onDismiss }: { notices: Notice[]; onDismiss: (id: number) => void }) {
  return (
    <div aria-live="polite" aria-atomic="false"
         className="fixed bottom-4 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
      {notices.map(n => (
        <div key={n.id} role={n.tone === 'bad' ? 'alert' : 'status'}
             className={`flex items-start gap-2 rounded border px-3 py-2.5 text-sm ${
               n.tone === 'bad' ? 'border-bad/30 bg-bad-light text-bad' : 'border-good/30 bg-good-light text-good'}`}>
          <span className="flex-1">{n.text}</span>
          <button type="button" onClick={() => onDismiss(n.id)} aria-label="Dismiss"
                  className="shrink-0 rounded-sm hover:opacity-70 focus-visible:outline-none
                             focus-visible:ring-2 focus-visible:ring-current">
            <X size={14} strokeWidth={1.5} aria-hidden />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Holds the notices for a screen. An error waits to be read; a success clears itself. */
export function useNotices() {
  const [notices, setNotices] = useState<Notice[]>([]);
  const next = useRef(1);
  const dismiss = (id: number) => setNotices(list => list.filter(n => n.id !== id));
  const push = (tone: Notice['tone'], text: string) => {
    const id = next.current++;
    setNotices(list => [...list, { id, tone, text }]);
    if (tone === 'good') setTimeout(() => dismiss(id), 5000);
  };
  return {
    notices, dismiss,
    succeeded: (text: string) => push('good', text),
    failed: (text: string) => push('bad', text)
  };
}
