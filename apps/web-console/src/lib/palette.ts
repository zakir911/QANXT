/**
 * The token colours, as values, for the places that cannot use a Tailwind class.
 *
 * Recharts takes `stroke` and `fill` as strings, so the dashboard had grown its own colour
 * table of ten hand-written hexes. Six of them were near-misses of a token rather than the
 * token — `#b26b00` for warning (`#a06000`), `#0b5fff` for the brand (`#0b5efd`), `#12855a`
 * for success (`#117e55`) — and one was `#8798ac`, the grey this project deliberately
 * retired for reading at 2.95:1 on white. Near-identical tints of the same hue are what a
 * palette turns into when every file picks its own; this file is the single place they come
 * from, and it mirrors tailwind.config.js, which mirrors DESIGN.md.
 */
export const PALETTE = {
  brand: '#0b5efd',
  good: '#117e55',
  bad: '#c02626',
  warn: '#a06000',
  info: '#5a4bd6',
  ink: '#101a2b',
  inkMuted: '#5b6b82',
  inkSubtle: '#667382',
  line: '#e2e8f2',
  lineStrong: '#cbd5e3',
  /** The application chrome. Not `seal`: DESIGN.md reserves the evidence tokens for evidence. */
  chrome: '#0b2545'
} as const;
