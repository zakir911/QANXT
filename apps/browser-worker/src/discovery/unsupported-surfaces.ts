/**
 * TSC-001: content discovery cannot read, found on the page so the run can say so.
 *
 * The page extractor reads `document`. It does not go into a shadow root or a frame, it cannot
 * read what is drawn on a canvas, and it maps a list as far as it was loaded when the page
 * settled. Each of those is reported with the pages it was found on, so a screen built from them
 * is a named gap rather than a page that looks mapped and is not.
 */
export interface SurfaceReading {
  /** Controls (inputs, buttons, links, selects) inside open shadow roots. */
  shadowControls: number;
  /** Visible canvases of at least 200 by 100 pixels. Smaller ones are icons and sparklines. */
  canvases: number;
  /** Visible frames of at least 100 by 50 pixels. */
  frames: number;
}

/** Serialised into the page by Playwright, so everything it uses is declared inside it. */
export function readUnsupportedSurfaces(): SurfaceReading {
  const CONTROL = 'input, button, select, textarea, a[href], [role="button"], [role="link"], [contenteditable="true"]';
  const shown = (el: Element, w: number, h: number) => {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width >= w && r.height >= h;
  };
  let shadowControls = 0;
  const walk = (root: Document | ShadowRoot, inside: boolean) => {
    for (const el of Array.from(root.querySelectorAll('*'))) {
      if (inside && el.matches(CONTROL)) shadowControls++;
      if (el.shadowRoot) walk(el.shadowRoot, true);
    }
  };
  walk(document, false);
  const canvases = Array.from(document.querySelectorAll('canvas')).filter(c => shown(c, 200, 100)).length;
  const frames = Array.from(document.querySelectorAll('iframe, frame')).filter(f => shown(f, 100, 50)).length;
  return { shadowControls, canvases, frames };
}

/** How tall the document is and how many elements it holds: read before and after a scroll. */
export function readScrollExtent(): { height: number; elements: number; viewport: number } {
  const root = document.scrollingElement ?? document.documentElement;
  return { height: root.scrollHeight, elements: document.getElementsByTagName('*').length, viewport: window.innerHeight };
}
