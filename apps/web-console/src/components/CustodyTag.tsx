import type { ReactNode } from 'react';

/**
 * DESIGN.md's signature component, built at last.
 *
 * The design system's north star is that "proven numbers look different from unproven ones",
 * and it specifies the custody tag down to the punched hole. None of it existed in the code:
 * every figure on every screen was set identically, so a count you could open and a count you
 * could only take on trust were indistinguishable, and the one detail that makes this console
 * itself was a paragraph in a file nobody renders.
 *
 * Backed: tag ground, a 1px tag-edge border, a dashed 2px leading edge and a 4px punched
 * hole, with the count in the count face above a muted label. It is a control — hover sets
 * the border to primary, focus-visible draws a 2px primary ring — because a tagged exhibit
 * you cannot open is just a sticker.
 *
 * Unbacked: a dashed unbacked border and unbacked ink, no tag ground and no hole. DESIGN.md:
 * "Any figure without evidence must use this, never a tag." Showing it is the point — the
 * alternative is hiding figures nobody can defend, which is how a pack fails an audit.
 */
export function CustodyTag({ label, value, hint, tone = '', onOpen, active = false, openLabel }: {
  label: string;
  value: ReactNode;
  hint?: string;
  /** A text-* class. Colour is a verdict and belongs to the caller. */
  tone?: string;
  /** What opens the proof. Leaving it out makes this an unbacked count. */
  onOpen?: () => void;
  active?: boolean;
  /**
   * What pressing the tag does, e.g. "Show only failed". It is a hint, never the accessible
   * name: the name has to contain the visible label, or a reader using speech says "failed"
   * and nothing matches (WCAG 2.5.3, Label in Name). The label and count stay the name;
   * this is added to it.
   */
  openLabel?: string;
}) {
  const backed = Boolean(onOpen);

  const body = (
    <>
      {backed && (
        /* The punched hole, 4px, bitten out of the leading edge. It sits on the page ground
           rather than the tag's, which is what makes it read as a hole and not a dot. */
        <span aria-hidden
              className="absolute left-0 top-1/2 -ml-[3px] -mt-[4px] h-2 w-2 rounded-full
                         border border-tag-edge bg-surface-sunken" />
      )}
      {/*
        * ink-muted, not ink-subtle. The tag introduced a third surface — the tag ground at
        * #edf2f9 — and ink-subtle was picked against white and sunken. Measured on the tag
        * it is 4.3:1, under the 4.5 that WCAG 2.2 AA needs for 12px text; ink-muted is
        * 4.82:1 on the same ground. A label nobody can read is not a label.
        */}
      <span className="block text-xs font-medium text-ink-muted">{label}</span>
      <span className={`mt-1 block text-display font-semibold tabular-nums
                        ${backed ? 'font-count' : 'text-unbacked'} ${tone}`}>{value}</span>
      {hint && <span className="mt-1 block text-xs text-ink-muted">{hint}</span>}
    </>
  );

  if (!backed) {
    return (
      <div className="relative rounded border border-dashed border-unbacked bg-surface p-5"
           data-custody="unbacked">
        {body}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-pressed={active}
      title={openLabel ?? 'Open the records behind this figure'}
      data-custody="backed"
      /* Solid hairline on three sides, dashed only on the leading edge — a tag torn from a
         perforated strip, not a dashed box. Per-side border-style has no Tailwind utility,
         so the leading edge is set here. */
      style={{ borderLeftStyle: 'dashed', borderLeftWidth: 2 }}
      className={`relative block w-full rounded border border-solid border-tag-edge
                  bg-tag p-5 text-left transition-colors
                  hover:border-brand focus-visible:outline-none focus-visible:ring-2
                  focus-visible:ring-brand focus-visible:ring-offset-2
                  focus-visible:ring-offset-surface-sunken
                  ${active ? 'border-brand ring-2 ring-brand/30' : ''}`}>
      {body}
    </button>
  );
}
