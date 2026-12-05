import { Link } from 'react-router-dom';
import { Check } from 'lucide-react';

/**
 * Where this project has got to, and the one thing to do next.
 *
 * The sidebar numbers the workflow, which teaches the order. It cannot say how far along
 * this project is, so a first-time user knew there were eight steps and not which one they
 * were on. This does: done, current, and not started yet, with the next action named.
 *
 * Every stage is derived from a figure the dashboard already returns. Nothing here is
 * assumed: a stage is complete because the records say so, and a project that skipped a
 * stage shows it skipped rather than being quietly marked done.
 */

export type StageState = 'done' | 'current' | 'todo' | 'attention';

export interface Stage {
  label: string;
  to: string;
  state: StageState;
  /** What the records say about this stage, in a few words. */
  detail: string;
}

export function WorkflowStepper({ stages, nextAction }: {
  stages: Stage[];
  nextAction?: { label: string; to: string; why: string };
}) {
  return (
    <section aria-label="Progress through the workflow" className="card p-4">
      <ol className="flex flex-wrap gap-x-1 gap-y-3">
        {stages.map((stage, i) => {
          const done = stage.state === 'done';
          const current = stage.state === 'current';
          const attention = stage.state === 'attention';
          return (
            <li key={stage.to} className="flex min-w-0 items-center gap-1">
              <Link
                to={stage.to}
                aria-current={current ? 'step' : undefined}
                className={`flex min-w-0 items-center gap-2 rounded px-2 py-1.5 transition-colors
                            hover:bg-surface-sunken ${current ? 'bg-brand-light' : ''}`}
              >
                <span aria-hidden
                      className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-[11px]
                                  font-medium ${
                        done ? 'bg-good text-white'
                        : attention ? 'bg-warn text-white'
                        : current ? 'bg-brand text-white'
                        : 'bg-surface-sunken text-ink-subtle'}`}>
                  {done ? <Check size={12} strokeWidth={2} aria-hidden /> : i + 1}
                </span>
                <span className="min-w-0">
                  <span className={`block truncate text-[13px] ${current || done ? 'text-ink' : 'text-ink-muted'}`}>
                    {stage.label}
                  </span>
                  <span className="block truncate text-xs text-ink-subtle">{stage.detail}</span>
                </span>
              </Link>
              {i < stages.length - 1 && (
                <span aria-hidden className="h-px w-3 shrink-0 bg-line-strong" />
              )}
            </li>
          );
        })}
      </ol>

      {nextAction && (
        <p className="mt-3 border-t border-line pt-3 text-sm text-ink-muted">
          <span className="text-ink">Next:</span>{' '}
          <Link to={nextAction.to} className="font-medium text-brand hover:underline">{nextAction.label}</Link>
          {' — '}{nextAction.why}
        </p>
      )}
    </section>
  );
}
