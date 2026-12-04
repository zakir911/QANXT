/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // Named by role rather than hue, so a rebrand is a token change.
        surface: { DEFAULT: '#ffffff', sunken: '#f6f8fb', raised: '#ffffff' },
        // subtle was #8798ac, which is 2.95:1 on white — below the 4.5:1 WCAG AA needs for
        // the 12px text it is used on (metric labels, key names, the footer). #667382 keeps
        // the same hue and reads as the same grey, at 4.84:1 on white and 4.55:1 on sunken,
        // so it passes on both surfaces it actually appears over.
        ink: { DEFAULT: '#101a2b', muted: '#5b6b82', subtle: '#667382' },
        line: { DEFAULT: '#e2e8f2', strong: '#cbd5e3' },
        brand: { DEFAULT: '#0b5efd', dark: '#0847c4', light: '#e8f0ff' },
        // Each status colour has to clear 4.5:1 against its own light badge background, not
        // just against white — a badge is where these colours are actually read. good was
        // 4.12:1 on good-light and brand 4.48:1 on brand-light; bad and info already passed.
        good: { DEFAULT: '#117e55', light: '#e6f5ee' },
        bad: { DEFAULT: '#c02626', light: '#fdecec' },
        // warn on warn-light was 3.82:1, and a "Not measured" badge is exactly the text
        // somebody needs to be able to read. #a06000 is 4.58:1 on the light background and
        // 5.04:1 on white.
        warn: { DEFAULT: '#a06000', light: '#fdf3e2' },
        info: { DEFAULT: '#5a4bd6', light: '#eeecfd' },
        // The application chrome. It was a one-off `bg-[#0b2545]` in Layout.tsx — the only
        // hard-coded hex in a component, and therefore the one colour a rebrand would miss.
        // Deliberately NOT `seal` (#13213d): DESIGN.md reserves the evidence tokens for
        // evidence and says never to use them for decoration or layout.
        chrome: '#0b2545',
        // Evidence tokens. DESIGN.md reserves these for evidence and says never to use them
        // for decoration or layout: the custody tag's ground and punched edge, and the
        // treatment for a figure with no proof behind it.
        tag: { DEFAULT: '#edf2f9', edge: '#b9c6da' },
        unbacked: '#9aa6b8'
      },
      fontFamily: {
        // DESIGN.md names three faces and its decision log records Plex replacing Inter on
        // 2026-10-17. That replacement was never carried out: `Inter` stayed declared here
        // with no @font-face and no package behind it, so it always fell through to
        // system-ui. Measured before this change — a span set in `Inter` and one set in
        // `system-ui` rendered at the identical 237.63px, and `document.fonts` was empty.
        // Every reader saw their own system font, which is the one thing a design system
        // cannot specify.
        sans: ['IBM Plex Sans', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['IBM Plex Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
        // Evidence-backed counts and the signed pack's docket line only. DESIGN.md: its
        // wide, stamped shapes make a count read as a label you can pick up.
        count: ['Martian Mono', 'IBM Plex Mono', 'ui-monospace', 'monospace']
      },
      borderRadius: {
        // DESIGN.md's radius scale, and nothing above it. `rounded-xl` and `rounded-2xl`
        // are removed rather than left reachable: the card class had drifted to 12px, which
        // is a step the design system does not contain, and a utility that exists gets used.
        DEFAULT: '4px',
        sm: '2px',
        md: '6px',
        lg: '8px',
        full: '9999px'
      },
      fontSize: {
        // DESIGN.md's scale: 26 / 18 / 14 / 13 / 12. Named by role so a page cannot reach
        // for a size the design system never chose.
        display: ['1.625rem', { lineHeight: '2rem' }],
        heading: ['1.125rem', { lineHeight: '1.5rem' }],
        table: ['0.8125rem', { lineHeight: '1.45' }]
      }
    }
  },
  plugins: []
};
