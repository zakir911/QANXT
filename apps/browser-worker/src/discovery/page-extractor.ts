/**
 * In-page element extraction.
 *
 * The function below is serialised into the browser, so it must be self-contained: no
 * imports, no closures over worker state. It gathers exactly the signals the locator
 * engine later scores against, which is what makes a healing decision explainable in
 * terms of something that was actually observed on the page.
 */

export interface RawElement {
  kind: string;
  tagName: string;
  ariaRole: string | null;
  accessibleName: string | null;
  text: string | null;
  label: string | null;
  placeholder: string | null;
  testId: string | null;
  elementId: string | null;
  name: string | null;
  type: string | null;
  title: string | null;
  value: string | null;
  cssSelector: string | null;
  xpath: string | null;
  domPath: string | null;
  parentSignature: string | null;
  neighbourText: string | null;
  /**
   * The cells of the row this element sits in, when it sits in one.
   *
   * A list page is the only place that says which of its records differ and how. A crawl
   * that opens three records chosen by document order opens three rows of the same table,
   * and a defect that only exists for a record in one state is behind whichever rows it
   * did not pick. The cells are what lets the crawl spread its allowance across the values
   * a column actually takes, without being told what the column means.
   *
   * Short values only, and at most a handful: a status, a date, a reference. A cell
   * holding a paragraph is not a column worth spreading across.
   */
  rowCells: string[] | null;
  bounding: { x: number; y: number; width: number; height: number };
  isVisible: boolean;
  isEnabled: boolean;
  isReadOnly: boolean;
  isRequired: boolean;
  options?: Array<{ value: string; label: string }>;
  attributes: Record<string, string>;
  /**
   * True when the element sits in a navigation region.
   *
   * Recorded because a word list cannot tell a link that performs an action from a link
   * named after the screen it opens: "Fund transfer" and "Approve" read the same to a
   * matcher, and refusing both cost a banking application its transfer screen. A region
   * whose job is to move you around is structural evidence rather than a guess at wording.
   */
  inNav: boolean;
}

export interface RawPageCapture {
  title: string;
  url: string;
  visibleTextExcerpt: string;
  elements: RawElement[];
  links: string[];
  formCount: number;
  hasPasswordField: boolean;
  headings: string[];
  errorMessages: string[];
  successMessages: string[];
}

/**
 * Serialised into the page by the crawler. Kept as one function because Playwright
 * evaluates a single callable; helpers are declared inside it for the same reason.
 */
export function extractPage(maxElements: number): RawPageCapture {
  const TEST_ID_ATTRIBUTES = ['data-testid', 'data-test-id', 'data-test', 'data-qa', 'data-cy'];

  const isVisible = (element: Element): boolean => {
    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const textOf = (element: Element): string =>
    (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);

  const testIdOf = (element: Element): string | null => {
    for (const attribute of TEST_ID_ATTRIBUTES) {
      const value = element.getAttribute(attribute);
      if (value) return value;
    }
    return null;
  };

  /**
   * An element's name from its content, the way a browser computes it: a child that is not laid
   * out inline is set apart by spaces, and hidden content is left out.
   *
   * textContent glues every piece of text together, so IdentitySense's heading
   * <h1>Live Monitor<span class="badge">Live</span></h1> was recorded as "Live MonitorLive" — a
   * name no browser gives it — and the tests looking for that heading failed on a page that
   * showed it, filed as a Major bug.
   */
  const nameFromContent = (element: Element): string => {
    const parts: string[] = [];
    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) { parts.push(node.textContent ?? ''); return; }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const child = node as Element;
      if (child.getAttribute('aria-hidden') === 'true') return;
      const style = getComputedStyle(child);
      if (style.display === 'none' || style.visibility === 'hidden') return;
      const label = child !== element ? child.getAttribute('aria-label')?.trim() : null;
      const apart = child !== element && style.display !== 'inline' && style.display !== 'contents';
      if (apart) parts.push(' ');
      if (label) parts.push(label);
      else child.childNodes.forEach(walk);
      if (apart) parts.push(' ');
    };
    walk(element);
    return parts.join('').replace(/\s+/g, ' ').trim().slice(0, 300);
  };

  /**
   * Approximates the accessible name the way assistive technology computes it:
   * aria-label, then aria-labelledby, then an associated <label>, then the element's
   * own text, then placeholder/title/alt.
   */
  const accessibleNameOf = (element: Element): string | null => {
    const ariaLabel = element.getAttribute('aria-label');
    if (ariaLabel?.trim()) return ariaLabel.trim();

    const labelledBy = element.getAttribute('aria-labelledby');
    if (labelledBy) {
      const names = labelledBy.split(/\s+/)
        .map(id => document.getElementById(id))
        .filter((node): node is HTMLElement => node !== null)
        .map(node => textOf(node))
        .filter(Boolean);
      if (names.length > 0) return names.join(' ');
    }

    if (element.id) {
      const label = document.querySelector(`label[for="${CSS.escape(element.id)}"]`);
      if (label) {
        const labelText = textOf(label);
        if (labelText) return labelText;
      }
    }

    const wrappingLabel = element.closest('label');
    if (wrappingLabel) {
      const labelText = textOf(wrappingLabel);
      if (labelText) return labelText;
    }

    const own = nameFromContent(element);
    if (own) return own;

    const alt = element.getAttribute('alt');
    if (alt?.trim()) return alt.trim();
    const placeholder = element.getAttribute('placeholder');
    if (placeholder?.trim()) return placeholder.trim();
    const title = element.getAttribute('title');
    if (title?.trim()) return title.trim();
    const value = (element as HTMLInputElement).value;
    if (element.tagName === 'INPUT' && value) return String(value).slice(0, 100);

    return null;
  };

  const labelTextOf = (element: Element): string | null => {
    if (element.id) {
      const label = document.querySelector(`label[for="${CSS.escape(element.id)}"]`);
      if (label) return textOf(label) || null;
    }
    const wrapping = element.closest('label');
    return wrapping ? textOf(wrapping) || null : null;
  };

  /** Implicit ARIA role, good enough for the roles the engine actually targets. */
  const roleOf = (element: Element): string | null => {
    const explicit = element.getAttribute('role');
    if (explicit?.trim()) return explicit.trim();

    const tag = element.tagName.toLowerCase();
    const type = (element.getAttribute('type') ?? '').toLowerCase();

    switch (tag) {
      case 'a': return element.hasAttribute('href') ? 'link' : null;
      case 'button': return 'button';
      case 'select': return element.hasAttribute('multiple') ? 'listbox' : 'combobox';
      case 'textarea': return 'textbox';
      case 'table': return 'table';
      case 'dialog': return 'dialog';
      case 'nav': return 'navigation';
      case 'main': return 'main';
      case 'form': return 'form';
      case 'img': return 'img';
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': return 'heading';
      case 'input':
        switch (type) {
          case 'button': case 'submit': case 'reset': return 'button';
          case 'checkbox': return 'checkbox';
          case 'radio': return 'radio';
          case 'range': return 'slider';
          case 'number': return 'spinbutton';
          case 'search': return 'searchbox';
          case 'email': case 'tel': case 'url': case 'text': case '': return 'textbox';
          case 'password': return null;     // password inputs have no implicit ARIA role
          default: return null;
        }
      default: return null;
    }
  };

  const kindOf = (element: Element): string => {
    const tag = element.tagName.toLowerCase();
    const type = (element.getAttribute('type') ?? '').toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset'].includes(type))) return 'button';
    if (tag === 'select') return 'select';
    if (tag === 'textarea') return 'textArea';
    if (tag === 'form') return 'form';
    if (tag === 'table') return 'table';
    if (tag === 'dialog') return 'dialog';
    if (tag === 'nav') return 'navigation';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'img') return 'image';
    if (element.getAttribute('role') === 'alert') return 'alert';
    if (element.getAttribute('role') === 'tab') return 'tab';
    if (element.getAttribute('role') === 'menu' || tag === 'menu') return 'menu';
    if (tag === 'input') {
      switch (type) {
        case 'password': return 'passwordInput';
        case 'number': return 'numberInput';
        case 'date': case 'datetime-local': case 'month': case 'week': case 'time': return 'dateInput';
        case 'file': return 'fileInput';
        case 'checkbox': return 'checkbox';
        case 'radio': return 'radio';
        default: return 'textInput';
      }
    }
    return 'unknown';
  };

  /**
   * A last-resort CSS path that can only ever match this element; never the preferred locator.
   *
   * It stopped at six levels and added a position only where a tag had same-tag siblings, so
   * on a screen built from repeated cards several controls shared one path, and a test using it
   * refused to choose ("matched 2 elements"). Every step now carries its position and the path is
   * anchored at the nearest ancestor whose id is unique on the page, or at the body: such a path
   * matches at most one element whatever else the page draws later.
   */
  // TSC-042: a copy of GENERATED_ID_PATTERNS (src/browser/generated-id.ts); this runs in the page.
  const GENERATED_ID_PATTERNS = [
    /^(?:.*(?::[rR][0-9a-zA-Z]+:|«[rR][0-9a-zA-Z]+»).*|mui-\d+|ember\d+|ext-(?:gen|comp-)\d+|yui_.+|headlessui-.+-\d+|radix-.+|react-select-\d+-.+|downshift-\d+(?:-.+)?|rc[_-](?:select|tabs|menu)[_-]\d+.*)$/,
    /(?:^|[-_])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8,}(?:$|[-_])/,
    /\d{6,}/
  ];
  const stableId = (id: string | null | undefined): id is string => !!id && !GENERATED_ID_PATTERNS.some(p => p.test(id));
  const uniqueId = (node: Element): boolean => {
    try { return document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1; } catch { return false; }
  };
  const cssPathOf = (element: Element): string => {
    if (stableId(element.id) && uniqueId(element)) return `#${CSS.escape(element.id)}`;

    const parts: string[] = [];
    let current: Element | null = element;
    while (current && current !== document.body && current.nodeType === Node.ELEMENT_NODE && parts.length < 40) {
      if (current !== element && stableId(current.id) && uniqueId(current)) {
        return `#${CSS.escape(current.id)} > ${parts.join(' > ')}`;
      }
      const parent: Element | null = current.parentElement;
      const siblings = parent ? Array.from(parent.children).filter(c => c.tagName === current!.tagName) : [current];
      parts.unshift(`${current.tagName.toLowerCase()}:nth-of-type(${siblings.indexOf(current) + 1})`);
      current = parent;
    }
    return `body > ${parts.join(' > ')}`;
  };

  const xpathOf = (element: Element): string => {
    const parts: string[] = [];
    let current: Element | null = element;
    while (current && current.nodeType === Node.ELEMENT_NODE) {
      let index = 1;
      let sibling = current.previousElementSibling;
      while (sibling) {
        if (sibling.tagName === current.tagName) index++;
        sibling = sibling.previousElementSibling;
      }
      parts.unshift(`${current.tagName.toLowerCase()}[${index}]`);
      current = current.parentElement;
    }
    return '/' + parts.join('/');
  };

  /** Tag chain from the root: the ancestry signal used for structural similarity. */
  const domPathOf = (element: Element): string => {
    const parts: string[] = [];
    let current: Element | null = element;
    while (current && parts.length < 12) {
      parts.unshift(current.tagName.toLowerCase());
      current = current.parentElement;
    }
    return parts.join('/');
  };

  const parentSignatureOf = (element: Element): string | null => {
    const parent = element.parentElement;
    if (!parent) return null;
    const role = parent.getAttribute('role') ?? '';
    const testId = testIdOf(parent) ?? '';
    const classes = (parent.className && typeof parent.className === 'string')
      ? parent.className.split(/\s+/).filter(Boolean).slice(0, 3).join('.')
      : '';
    return [parent.tagName.toLowerCase(), role, testId, classes].filter(Boolean).join('|');
  };

  /** Accessible text of the nearest siblings: the neighbourhood signal for healing. */
  const neighbourTextOf = (element: Element): string | null => {
    const parent = element.parentElement;
    if (!parent) return null;
    const siblings = Array.from(parent.children).filter(child => child !== element).slice(0, 4);
    const text = siblings.map(sibling => textOf(sibling)).filter(Boolean).join(' | ');
    return text ? text.slice(0, 300) : null;
  };

  /**
   * The row an element sits in, as its cells' short texts.
   *
   * Tables, ARIA grids and list items all count, because a record list is written all
   * three ways. The element's own cell is kept in place rather than dropped, so a column
   * index means the same thing for every row of the same table.
   */
  const rowCellsOf = (element: Element): string[] | null => {
    const row = element.closest('tr, [role="row"], li, [role="listitem"]');
    if (!row) return null;
    const cells = Array.from(row.querySelectorAll('td, th, [role="cell"], [role="gridcell"]'));
    // A list item has no cells; its own text is the one value it offers.
    const values = (cells.length > 0 ? cells : [row])
      .slice(0, 8)
      .map(cell => textOf(cell).replace(/\s+/g, ' ').trim().slice(0, 40));
    return values.some(Boolean) ? values : null;
  };

  const interestingAttributes = (element: Element): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      // Stable, semantic attributes only: class and style churn with every redesign.
      if (name.startsWith('data-') || name.startsWith('aria-')
        || ['role', 'type', 'name', 'href', 'for', 'placeholder', 'title', 'alt', 'required', 'disabled'].includes(name)) {
        out[name] = attribute.value.slice(0, 200);
      }
    }
    return out;
  };

  const SELECTOR = [
    'a[href]', 'button', 'input', 'select', 'textarea', 'form', 'table', 'dialog', 'nav',
    '[role]', '[onclick]', '[data-testid]', '[data-test-id]', '[data-test]', '[data-qa]', '[data-cy]',
    'h1', 'h2', 'h3', 'summary', '[contenteditable="true"]'
  ].join(',');

  const seen = new Set<Element>();
  const elements: RawElement[] = [];

  for (const element of Array.from(document.querySelectorAll(SELECTOR))) {
    if (elements.length >= maxElements) break;
    if (seen.has(element)) continue;
    seen.add(element);

    const rect = element.getBoundingClientRect();
    const visible = isVisible(element);
    // Invisible elements are still captured when they carry a test id or a role: a
    // hidden dialog today is a visible dialog after the next click.
    if (!visible && !testIdOf(element) && !element.getAttribute('role')) continue;

    elements.push({
      kind: kindOf(element),
      tagName: element.tagName.toLowerCase(),
      ariaRole: roleOf(element),
      accessibleName: accessibleNameOf(element),
      text: textOf(element) || null,
      label: labelTextOf(element),
      placeholder: element.getAttribute('placeholder'),
      testId: testIdOf(element),
      elementId: element.id || null,
      name: element.getAttribute('name'),
      type: element.getAttribute('type'),
      title: element.getAttribute('title'),
      value: element instanceof HTMLInputElement && element.type !== 'password'
        ? (element.value || null) : null,
      cssSelector: cssPathOf(element),
      xpath: xpathOf(element),
      domPath: domPathOf(element),
      parentSignature: parentSignatureOf(element),
      neighbourText: neighbourTextOf(element),
      rowCells: rowCellsOf(element),
      // The same selector the click candidates use, so a link and a button in the same
      // region are judged by the same rule.
      inNav: element.closest('nav, [role="navigation"], [role="menubar"], [role="menu"]') !== null,
      bounding: {
        x: Math.round(rect.x), y: Math.round(rect.y),
        width: Math.round(rect.width), height: Math.round(rect.height)
      },
      isVisible: visible,
      // A control that declares itself disabled to assistive technology is disabled as far as
      // anyone using the page is concerned, even though the browser will still deliver a click.
      isEnabled: !(element as HTMLInputElement).disabled && element.getAttribute('aria-disabled') !== 'true',
      // Captured because a read-only control accepts nothing, from a test or a person, so
      // generating validation tests for it produces tests that can only ever fail on a
      // fill timeout and be read as application defects.
      isReadOnly: (element as HTMLInputElement).readOnly === true
        || element.getAttribute('aria-readonly') === 'true',
      isRequired: element.hasAttribute('required') || element.getAttribute('aria-required') === 'true',
      // A select's options, so a generated test can choose a real one. Without them the
      // planner had nothing to pass to selectOption and used a hard-coded "1", which
      // matches by value or label and so matched nothing on a select of identifiers.
      // Capped: a country list is 250 options and the first few are all a test needs.
      options: element instanceof HTMLSelectElement
        ? Array.from(element.options).slice(0, 12).map(option => ({
            value: option.value,
            label: (option.textContent ?? '').trim().slice(0, 80)
          }))
        : undefined,
      attributes: interestingAttributes(element)
    });
  }

  const usable = (href: string) => Boolean(href)
    && !href.startsWith('javascript:') && !href.startsWith('mailto:') && !href.startsWith('tel:');

  const links = Array.from(document.querySelectorAll('a[href]'))
    .map(anchor => (anchor as HTMLAnchorElement).href)
    .filter(usable);

  // Destinations a control *declares* rather than carries in an href.
  //
  // An application whose navigation is buttons calling a client-side router writes the
  // destination into an attribute: `<button data-route="/claims/clm-0001">CLM-0001</button>`.
  // That is the application stating where the control goes, in its own markup, and it is the
  // same kind of evidence as a form's `action` — better than an observed request, not worse,
  // because nothing has to be sent or pressed to read it.
  //
  // Reading it rather than clicking matters three ways: it costs no action budget, it works
  // in link-only mode where nothing may be pressed at all, and it cannot change the
  // application. Whether the address is then *followed* is decided elsewhere, by the same
  // guard that refuses to follow a link whose words say it changes something — recorded
  // either way, so a check that probes it deliberately still can.
  //
  // Measured on freight: every claim reference is such a button, so no claim detail page and
  // no settlement form was ever reached by a crawl that does not click, and
  // FP_D11_VIEWER_CAN_SETTLE_CLAIM sat behind both.
  const ROUTE_ATTRIBUTES = [
    'data-route', 'data-href', 'data-url', 'data-link', 'data-to', 'data-path',
    'data-navigate', 'data-target-url', 'routerlink', 'ng-href', 'to'
  ];
  const declared: string[] = [];
  for (const attribute of ROUTE_ATTRIBUTES) {
    for (const element of Array.from(document.querySelectorAll(`[${attribute}]`))) {
      // An anchor already carries its destination; `to` is also an ordinary attribute on
      // unrelated elements, so it is read only where the element is a control.
      if (element.tagName === 'A') continue;
      const value = (element.getAttribute(attribute) ?? '').trim();
      if (!value || !value.startsWith('/') && !/^https?:/i.test(value)) continue;
      if (!usable(value)) continue;
      try { declared.push(new URL(value, location.href).href); } catch { /* not an address */ }
    }
  }

  const messagesFrom = (selector: string): string[] =>
    Array.from(document.querySelectorAll(selector))
      .map(node => textOf(node))
      .filter(text => text.length > 0 && text.length < 500)
      .slice(0, 10);

  return {
    title: document.title,
    url: location.href,
    visibleTextExcerpt: (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 4000),
    elements,
    links: Array.from(new Set([...links, ...declared])),
    formCount: document.querySelectorAll('form').length,
    hasPasswordField: document.querySelectorAll('input[type="password"]').length > 0,
    headings: Array.from(document.querySelectorAll('h1,h2,h3')).map(h => textOf(h)).filter(Boolean).slice(0, 20),
    errorMessages: messagesFrom('[role="alert"], .error, .alert-danger, .invalid-feedback, [data-testid*="error"]'),
    successMessages: messagesFrom('[role="status"], .success, .alert-success, [data-testid*="success"]')
  };
}

/**
 * Collects the controls a crawl might click to reach a page nothing links to.
 *
 * Serialised into the page like {@link extractPage}, so it is self-contained and may not
 * reference anything outside itself. It reports facts only — tag, role, label, whether it
 * sits in a form or a nav, whether it is disabled — and decides nothing. What may actually
 * be clicked is decided outside the browser, in clickable.ts, where it can be unit tested
 * without a page.
 */
export function collectClickCandidates(maxCandidates: number): RawClickCandidate[] {
  const SELECTOR = [
    'button',
    '[role="button"]',
    '[role="link"]',
    '[role="menuitem"]',
    '[role="menuitemradio"]',
    '[role="tab"]',
    '[role="treeitem"]',
    'a:not([href])',
    '[onclick]'
  ].join(',');

  const visible = (element: Element): boolean => {
    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const nameOf = (element: Element): string => {
    const aria = element.getAttribute('aria-label');
    if (aria && aria.trim()) return aria.trim();

    const labelledBy = element.getAttribute('aria-labelledby');
    if (labelledBy) {
      const target = document.getElementById(labelledBy);
      if (target?.textContent?.trim()) return target.textContent.trim();
    }

    const title = element.getAttribute('title');
    if (title && title.trim()) return title.trim();

    return (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  };

  /** A selector that finds this element again after the page has been reloaded. */
  const selectorFor = (element: Element, index: number): string => {
    const testId = element.getAttribute('data-testid') ?? element.getAttribute('data-test-id');
    if (testId) return `[data-testid="${testId}"], [data-test-id="${testId}"]`;

    const id = element.getAttribute('id');
    // Numeric-leading ids are legal in HTML and illegal in a bare CSS id selector.
    if (id && /^[A-Za-z][\w-]*$/.test(id)) return `#${id}`;

    return `${SELECTOR} >> nth=${index}`;
  };

  const out: RawClickCandidate[] = [];
  const elements = Array.from(document.querySelectorAll(SELECTOR));

  for (let i = 0; i < elements.length && out.length < maxCandidates; i += 1) {
    const element = elements[i]!;
    if (!visible(element)) continue;

    out.push({
      index: i,
      tagName: element.tagName.toLowerCase(),
      role: element.getAttribute('role') ?? (element.tagName === 'BUTTON' ? 'button' : ''),
      accessibleName: nameOf(element),
      type: element.getAttribute('type') ?? '',
      href: element.getAttribute('href') ?? '',
      inForm: element.closest('form') !== null,
      // The form's method, normalised by the DOM to 'get' or 'post'. A submit inside a GET
      // form is navigation: HTTP defines GET as safe, and that is exactly how a wizard
      // spread across addresses advances from one step to the next.
      formMethod: (element.closest('form') as HTMLFormElement | null)?.method?.toLowerCase() ?? '',
      // Where the form posts, path only: a button reading "Exit" in a form posting to /logout
      // ends the crawl's own session as surely as one reading "Sign out".
      formAction: (() => {
        const form = element.closest('form') as HTMLFormElement | null;
        try { return form ? new URL(form.action, location.href).pathname : ''; } catch { return ''; }
      })(),
      // Which form, not just whether there is one. A crawl that presses a wizard step's
      // Continue and lands somewhere new has observed where that form goes, and the form is
      // what a later test has to fill to get there again.
      formDomIndex: (() => {
        const form = element.closest('form') as HTMLFormElement | null;
        return form ? Array.prototype.indexOf.call(document.forms, form) : -1;
      })(),
      inNav: element.closest('nav, [role="navigation"], [role="menubar"], [role="menu"]') !== null,
      disabled: element.hasAttribute('disabled')
        || element.getAttribute('aria-disabled') === 'true',
      selector: selectorFor(element, i)
    });
  }

  return out;
}

/** One clickable control as the page reports it. Judged outside the browser. */
export interface RawClickCandidate {
  index: number;
  tagName: string;
  role: string;
  accessibleName: string;
  type: string;
  href: string;
  inForm: boolean;
  /** 'get', 'post', or '' when the control is not in a form. */
  formMethod: string;
  /** The path the enclosing form posts to, or '' when the control is not in a form. */
  formAction?: string;
  /** Index of the enclosing form among the page's forms, or -1. */
  formDomIndex: number;
  inNav: boolean;
  disabled: boolean;
  selector: string;
}

/**
 * Satisfies a GET form's required controls so that pressing its submit actually submits.
 *
 * Takes the control itself rather than a selector for it, and that is the whole of a fix
 * worth remembering. It used to take `candidate.selector`, which for a control with no id
 * and no test id is a Playwright selector — `button,[role="button"],… >> nth=0` — and
 * `document.querySelector` cannot parse that dialect. So this threw inside the page, the
 * throw was swallowed by the caller's `.catch`, the required field stayed empty, the
 * browser refused the submission, and the click did nothing at all. Silently: no note, no
 * failure, and a wizard whose Continue button happens to carry a test id advanced while an
 * identical one that does not never moved. Playwright hands the resolved element straight
 * to `locator.evaluate`, so there is no selector to re-parse and no dialect to get wrong.
 *
 * Pressing the button is necessary and not sufficient. A wizard's first step is a form with
 * required controls and nothing chosen, so the browser refuses the submission and the click
 * does nothing at all — no navigation, no error, no evidence that anything was attempted.
 *
 * Measured on a retail banking target's payment wizard, in a real browser:
 *
 *   selectRequired: true,  selectValue: "",  firstOption: <option value="">Choose a payee</option>
 *   formValid: false
 *   click Continue -> url unchanged
 *
 * So discovery reached the search form, whose single field is optional and which therefore
 * submits, and reached no step of the wizard. Seventeen of that target's thirty-four planted
 * defects live behind those steps.
 *
 * **A GET form, or a POST step the caller was authorised to submit.** HTTP defines GET as safe,
 * the caller has already refused a submit whose label reads as mutating, and filling a search
 * box or a step selector changes nothing on the server. A POST form is filled only when the
 * caller passes `allowPost`, which it does only where the application's state-changing setting
 * authorises the press *and* the form declares itself one step of a flow. Without that a
 * journey that saves each page and redirects to the next stopped at its first page, because
 * the browser refused to send an empty required field and nothing was ever submitted.
 *
 * **The value fits what the field declares.** It used to be `1` for every number and the
 * pattern was not read at all, so a loan amount with a minimum of 1,000 and a company number
 * declared as eight digits were both refused by the browser, the press did nothing, and every
 * step after them was unmapped — measured on a twelve-step journey that mapped two steps of
 * twelve. A number takes the field's minimum when it has one, kept under its maximum; a value
 * the browser still calls invalid for its pattern is rebuilt from the pattern.
 *
 * Deliberately minimal, in three ways. Only controls that are **required and empty** are
 * touched, so a form the application has already prefilled is submitted as the application
 * left it. The value chosen is the **first real option** for a select and a plainly synthetic
 * value for a text field — this is "a person choosing the first thing in the list to see what
 * the next screen looks like", not test data. And `password`, `file` and `hidden` controls are
 * never touched: a hidden field is the application's own state, and the other two have no
 * benign value.
 *
 * Returns the names it filled, for the run's own record. A crawl that typed into an
 * application has to say so.
 */
export function fillRequiredControlsOfGetForm(control: Element, options?: { allowPost?: boolean }): string[] {
  const form = control?.closest('form');
  if (!form) return [];
  if ((form as HTMLFormElement).method?.toLowerCase() !== 'get' && !options?.allowPost) return [];

  // A value for a `pattern`, built from the pattern rather than guessed. Self-contained,
  // because this function runs inside the page. Covers the shapes forms actually declare —
  // character classes, escapes and literals with `{n}`, `{n,m}`, `+`, `*` and `?` — and gives
  // up (returns null) on anything else, alternation and groups included, so the caller keeps
  // the value it had rather than typing a wrong one.
  const fromPattern = (pattern: string): string | null => {
    let out = '';
    let i = 0;
    const source = pattern.replace(/^\^/, '').replace(/\$$/, '');
    while (i < source.length) {
      let atom = '';
      const c = source[i] ?? '';
      if (c === '(' || c === '|' || c === ')') return null;
      if (c === '[') {
        const end = source.indexOf(']', i + 1);
        if (end < 0) return null;
        const body = source.slice(i + 1, end);
        if (body.startsWith('^')) return null;
        const range = /^(?:\\.|.)-(?:\\.|.)/.exec(body);
        const first = body[0] ?? 'a';
        atom = range ? (first === '0' ? '1' : first) : first === '\\' ? (body[1] === 'd' ? '1' : 'a') : first;
        if (atom === ' ' && body.length > 1) atom = body.replace(/ /g, '')[0] ?? 'a';
        i = end + 1;
      } else if (c === '\\') {
        const e = source[i + 1];
        atom = e === 'd' ? '1' : e === 'w' ? 'a' : e === 's' ? ' ' : e ?? '';
        i += 2;
      } else if (c === '.') {
        atom = 'a'; i++;
      } else {
        atom = c; i++;
      }
      let times = 1;
      const q = /^(\{(\d+)(?:,(\d*))?\}|\+|\*|\?)/.exec(source.slice(i));
      if (q) {
        if (q[2] !== undefined) times = Number(q[2]) || (q[3] ? 1 : 0);
        else if (q[1] === '+') times = 1;
        else times = 0;
        if (q[2] !== undefined && Number(q[2]) === 0 && q[3]) times = 1;
        i += (q[1] ?? '').length;
      }
      out += atom.repeat(times);
    }
    return out;
  };

  const filled: string[] = [];
  const SYNTHETIC = 'qanxt';

  for (const field of Array.from(form.elements)) {
    const element = field as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    if (!element.required || element.disabled) continue;
    const kind = (element.getAttribute('type') ?? element.tagName).toLowerCase();
    if (kind === 'password' || kind === 'file' || kind === 'hidden') continue;
    // A box or a choice is filled by ticking it, and its `value` is never empty — "on" by
    // default — so reading the value said a required consent box was already answered and
    // it was never ticked: the browser refused the step and nothing after it was reached.
    const choice = kind === 'checkbox' || kind === 'radio';
    if (choice) {
      const input = element as HTMLInputElement;
      if (input.checked) continue;
      if (kind === 'radio' && input.name && Array.from(form.querySelectorAll('input[type="radio"]'))
        .some(other => (other as HTMLInputElement).name === input.name && (other as HTMLInputElement).checked)) continue;
    } else if (element.value !== '') continue;

    if (element.tagName === 'SELECT') {
      const select = element as HTMLSelectElement;
      const real = Array.from(select.options).find(option => option.value !== '');
      if (!real) continue;
      select.value = real.value;
    } else {
    // What the field is, where the application says so, and what it is called where it does
    // not. `<input type="number">` is a declaration; a text input labelled "Amount (£)" is the
    // same field with the declaration left out, and it is the ordinary case in finance.
    //
    // Measured on the bank's payment wizard, which mapped as
    // `?step=3&amount=qanxt&reference=`. That address exists because the application accepts
    // the word; one that validates its amount would have refused the submission, step two
    // would never have been reached, and the run would have said nothing about why. Seventeen
    // of that target's thirty-four planted defects live behind those steps, so the chain
    // breaking silently is the whole wizard capability going quiet on a stricter application.
    //
    // Separators become spaces before the words are matched. `payment_date` and `line_total`
    // are the ordinary spellings of a field name, and `_` is a word character — so a
    // `\b`-bounded pattern matched neither, and both took the synthetic value while the test
    // asserting otherwise failed. Caught by the fixtures rather than by reading them.
    //
    // The same word list the control plane already keeps in `LocalElementRules`, cut to what
    // this function can act on. Narrow on purpose: a word that is only sometimes a number
    // ("reference", "from", "to") is left to the synthetic value, because typing 1 into a
    // reference field is no better than typing a word into an amount.
    const declares = (attribute: string, pattern: RegExp) =>
      pattern.test(element.getAttribute(attribute) ?? '');
    const calledLike = (pattern: RegExp) => pattern.test([
      element.getAttribute('name') ?? '',
      element.getAttribute('id') ?? '',
      element.getAttribute('placeholder') ?? '',
      element.getAttribute('aria-label') ?? '',
      (element.labels?.[0]?.textContent ?? '')
    ].join(' ').toLowerCase().replace(/[^a-z0-9]+/g, ' '));

    const wantsANumber = kind === 'number' || kind === 'range'
      || declares('inputmode', /^(numeric|decimal)$/i)
      || declares('pattern', /^\^?\[?(\\d|0-9)/)
      || calledLike(/\b(amount|price|cost|total|balance|salary|fee|quantity|qty|count|units?)\b/);
    const wantsADate = kind === 'date'
      || calledLike(/\b(date|day|dob|birth|expiry|expires|due)\b/);
    const wantsAnEmail = kind === 'email' || calledLike(/\b(e-?mail)\b/);

    if (wantsANumber) {
      // Inside the declared range. The minimum is the obvious "first thing a person would try"
      // value for a range; under a maximum below one, the maximum.
      const min = Number(element.getAttribute('min'));
      const max = Number(element.getAttribute('max'));
      let value = element.getAttribute('min') !== null && Number.isFinite(min) ? min : 1;
      if (element.getAttribute('max') !== null && Number.isFinite(max) && value > max) value = max;
      element.value = String(value);
    } else if (wantsADate) {
      element.value = '2026-01-01';
    } else if (wantsAnEmail) {
      element.value = `${SYNTHETIC}@example.invalid`;
    } else if (kind === 'checkbox' || kind === 'radio') {
      (element as HTMLInputElement).checked = true;
    } else {
      element.value = SYNTHETIC;
    }
    }

    // A value the browser still refuses for its pattern is rebuilt from the pattern. Checked on
    // the element rather than assumed, because the browser is what decides whether the press
    // submits anything.
    const declared = element.getAttribute('pattern');
    if (declared && 'validity' in element && element.validity.patternMismatch) {
      const built = fromPattern(declared);
      if (built !== null) element.value = built;
    }

    filled.push(element.getAttribute('name') ?? element.getAttribute('id') ?? kind);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }

  return filled;
}
