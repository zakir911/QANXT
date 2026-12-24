/**
 * TSC-042: an element id a framework or build generated, which changes between builds or
 * renders and so must never anchor a stored locator: React's useId (`:r1:`, `«r1»`), MUI, Ember,
 * Ext JS, YUI, Headless UI, Radix, react-select, Downshift, rc-components, and ids carrying a hash
 * or a long counter. A stable, hand-written id (`email`, `save-order`) is kept.
 *
 * The page extractor and the form extractor run inside the page and cannot import this, so each
 * holds a copy of these three patterns; `generated-id.test.ts` fails if a copy drifts.
 */
export const GENERATED_ID_PATTERNS = [
  /^(?:.*(?::[rR][0-9a-zA-Z]+:|«[rR][0-9a-zA-Z]+»).*|mui-\d+|ember\d+|ext-(?:gen|comp-)\d+|yui_.+|headlessui-.+-\d+|radix-.+|react-select-\d+-.+|downshift-\d+(?:-.+)?|rc[_-](?:select|tabs|menu)[_-]\d+.*)$/,
  /(?:^|[-_])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8,}(?:$|[-_])/,
  /\d{6,}/
];

export function looksGenerated(id: string): boolean {
  return GENERATED_ID_PATTERNS.some(pattern => pattern.test(id));
}
