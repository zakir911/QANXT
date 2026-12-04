import { Check, X, AlertTriangle, type LucideIcon } from 'lucide-react';

/**
 * The console's only icon set.
 *
 * Before this there was none: four check-mark and cross text glyphs stood in for icons across
 * TestingPage, TestRunDetailPage and TestCaseDetailPage, each sized by whatever font-size it
 * inherited and each a different weight on a different machine, because a dingbat is drawn
 * by whichever fallback face the reader happens to have.
 *
 * One set, one size, one stroke. The icon takes the colour of the text it sits with rather
 * than carrying its own, and every icon occupies the same box so the labels beside them line
 * up in a column. unslop pass 3, and the rule that a line icon is not decoration: it is the
 * same statement the label makes, made faster.
 */
const SIZE = 16;
const STROKE = 1.5;

export const ICONS = { check: Check, cross: X, warning: AlertTriangle } as const;

export function Icon({ name, className = '', title }: {
  name: keyof typeof ICONS;
  /** The colour comes from here, as a text-* class. Icons never get a colour of their own. */
  className?: string;
  /** Give this only when the icon is the sole carrier of its meaning. */
  title?: string;
}) {
  const Glyph: LucideIcon = ICONS[name];
  return (
    <Glyph
      size={SIZE}
      strokeWidth={STROKE}
      className={`shrink-0 ${className}`}
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      aria-label={title}
    />
  );
}

/** The fixed box every icon sits in, so labels start on one line down a list. */
export function IconSlot({ children }: { children: React.ReactNode }) {
  return <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center">{children}</span>;
}
