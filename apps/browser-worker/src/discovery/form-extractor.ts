/**
 * In-page form extraction.
 *
 * Separate from the element extractor because a form is a unit a tester reasons about, and
 * the element extractor cannot see it as one: it caps at a few hundred elements, skips what
 * is hidden, and records each control on its own. A wizard's later steps and a field that
 * appears only for a business account are hidden at crawl time, and they are exactly the
 * fields a form-level test suite most needs to know about.
 *
 * Everything recorded here is something the page declares — required, minlength, pattern,
 * min, max, step, accept, the options of a select. Nothing is inferred about the server's
 * rules, because a crawler cannot see them, and a test generated from an inferred rule
 * would test the inference rather than the application.
 *
 * Serialised into the browser like extractPage: self-contained, no imports, no closures.
 */

import type {
  DiscoveredForm, DiscoveredFormButton, DiscoveredFormField, DiscoveredFormOption, LocatorDescriptor
} from '@qa-nxt/shared-types';

export type RawFormOption = DiscoveredFormOption;
export type RawFormField = DiscoveredFormField;
export type RawFormButton = DiscoveredFormButton;
export type RawForm = Omit<DiscoveredForm, 'dependencies' | 'probeNote'>;

export function extractForms(maxFields: number): RawForm[] {
  const TEST_ID_ATTRIBUTES = ['data-testid', 'data-test-id', 'data-test', 'data-qa', 'data-cy'];
  const CSRF_NAME = /csrf|xsrf|_token|authenticity|requestverification|anti.?forgery/i;

  const textOf = (element: Element | null): string =>
    (element?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);

  const testIdOf = (element: Element): string | null => {
    for (const attribute of TEST_ID_ATTRIBUTES) {
      const value = element.getAttribute(attribute);
      if (value) return value;
    }
    return null;
  };

  const isVisible = (element: Element): boolean => {
    if ((element as HTMLElement).closest('[hidden]')) return false;
    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const cssEscape = (value: string) => (window.CSS && CSS.escape ? CSS.escape(value) : value.replace(/["\\]/g, '\\$&'));

  const labelFor = (element: Element): { text: string | null; associated: boolean } => {
    const labels = (element as HTMLInputElement).labels;
    if (labels && labels.length > 0) {
      // A label wrapping a checkbox includes the checkbox's own (empty) text; that is fine.
      const text = Array.from(labels).map(l => textOf(l).replace(/\s*\*\s*$/, '')).filter(Boolean).join(' ');
      return { text: text || null, associated: true };
    }
    const labelledBy = element.getAttribute('aria-labelledby');
    if (labelledBy) {
      const text = labelledBy.split(/\s+/).map(id => textOf(document.getElementById(id))).filter(Boolean).join(' ');
      if (text) return { text, associated: true };
    }
    const aria = element.getAttribute('aria-label');
    if (aria?.trim()) return { text: aria.trim(), associated: true };
    return { text: null, associated: false };
  };

  /**
   * What a text box is for, read from its own words, when the application declares nothing.
   *
   * `type`, `inputmode`, `pattern` and `autocomplete` are the application telling you what a
   * field holds, and where any of them is present it is authoritative. Plenty of real forms
   * declare none of them: the banking lab's amount is `<input name="amount" required>` with a
   * label reading "Amount (£)" and nothing else, which is how a great many money fields are
   * written.
   *
   * Treated as plain text, such a field was filled with a marker string, so **no valid
   * submission ever reached the end of that payment flow** — the server answered 500 to every
   * one, four planted defects collapsed onto that single finding, and every refusal at the
   * final step became uninterpretable. A refusal with no accepted submission beside it
   * establishes nothing, which is defect 92's rule read from the other side.
   *
   * So the label, the placeholder and the field's name are read for what a tester would read
   * them for. Only a money or quantity reading is taken, and only to choose a *value* — the
   * field is still reported as the text box it is, because inventing a declared type would
   * make the boundary tests claim limits the application never stated.
   */
  const readsAsAFigure = (element: Element, labelText: string | null): boolean => {
    const words = [
      labelText ?? '',
      element.getAttribute('placeholder') ?? '',
      element.getAttribute('name') ?? '',
      element.getAttribute('aria-label') ?? ''
    ].join(' ').toLowerCase();
    if (words.trim() === '') return false;

    // A currency symbol beside the field, or a word that only names a figure. Deliberately
    // short: "value" and "number" are left out because a reference number and a property
    // value are not figures, and a wrong guess here fills a name field with 12.50.
    if (/[£$€¥₹]/.test(words)) return true;
    return /\b(amount|total|subtotal|balance|price|cost|fee|charge|rate|interest|apr|discount|quantity|qty|units|weight|percentage|percent|tax|vat|salary|deposit|credit|debit|instalment|installment)\b/
      .test(words);
  };

  const controlTypeOf = (element: Element): string => {
    const tag = element.tagName.toLowerCase();
    if (tag === 'textarea') return 'textarea';
    if (tag === 'select') return (element as HTMLSelectElement).multiple ? 'multiselect' : 'select';
    if (element.getAttribute('contenteditable') === 'true') return 'richtext';
    const type = (element.getAttribute('type') ?? 'text').toLowerCase();
    if (type === 'checkbox' && element.getAttribute('role') === 'switch') return 'switch';
    if (type === 'datetime-local') return 'datetime';
    if (type === 'text') {
      const mode = (element.getAttribute('inputmode') ?? '').toLowerCase();
      const auto = (element.getAttribute('autocomplete') ?? '').toLowerCase();
      if (auto === 'one-time-code') return 'otp';
      if (auto.startsWith('cc-number')) return 'cardNumber';
      if (mode === 'decimal') return 'decimal';
      if (mode === 'numeric') return 'numericText';
      if (element.getAttribute('role') === 'combobox' || element.hasAttribute('list')) return 'autocomplete';
    }
    return type;
  };

  /** A locator for the control, best first, with the rest as fallbacks. */
  /**
   * A name for a field that has none, from the text beside it: "Liveliness Threshold (slider)"
   * rather than "field-0" in every test name and report line. Only a display name — the field is
   * still reported as having no label, which is an accessibility finding in its own right.
   */
  const describedNear = (control: Element, controlType: string): string | null => {
    let node: Element | null = control.parentElement;
    for (let depth = 0; node && depth < 4; depth++, node = node.parentElement) {
      const text = Array.from(node.querySelectorAll('h1, h2, h3, h4, h5, h6, label, legend, span, p, div'))
        .filter(el => !el.contains(control) && !el.querySelector('input, select, textarea, button'))
        .map(el => (el.textContent ?? '').replace(/\s+/g, ' ').trim())
        .find(t => t.length >= 2 && t.length <= 60 && /[a-z]/i.test(t) && !/^\d+(\.\d+)?\s*%?$/.test(t));
      if (text) return `${text} (${controlType === 'range' ? 'slider' : `unlabelled ${controlType === 'text' ? 'text' : controlType} field`})`;
    }
    return null;
  };

  /** Whether a css selector picks out exactly this element and nothing else on the page. */
  // TSC-042: a copy of GENERATED_ID_PATTERNS (src/browser/generated-id.ts); this runs in the page.
  const GENERATED_ID_PATTERNS = [
    /^(?:.*(?::[rR][0-9a-zA-Z]+:|«[rR][0-9a-zA-Z]+»).*|mui-\d+|ember\d+|ext-(?:gen|comp-)\d+|yui_.+|headlessui-.+-\d+|radix-.+|react-select-\d+-.+|downshift-\d+(?:-.+)?|rc[_-](?:select|tabs|menu)[_-]\d+.*)$/,
    /(?:^|[-_])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8,}(?:$|[-_])/,
    /\d{6,}/
  ];
  const stableId = (id: string | null | undefined): id is string => !!id && !GENERATED_ID_PATTERNS.some(p => p.test(id));
  /** A form's id, when it is one a stored locator can lean on: not generated by a framework. */
  const formIdOf = (form: Element | null | undefined): string | null => form?.id && stableId(form.id) ? form.id : null;
  const pinsDown = (selector: string, element: Element): boolean => {
    try {
      const found = document.querySelectorAll(selector);
      return found.length === 1 && found[0] === element;
    } catch {
      return false;
    }
  };

  /**
   * A structural path that matches this element alone, now and on the next visit.
   *
   * It used to stop at six levels whatever it matched, and then at the shortest path that was
   * unique at the moment discovery looked. Both failed on IdentitySense's settings screen, which
   * is built from repeated cards: the short path was unique while one card was drawn and matched
   * two once the rest had rendered, so every test of the form refused to choose ("matched 2
   * elements") and about ninety never touched it.
   *
   * So every step carries its position, even where it has no same-tag siblings today, and the
   * path is anchored at the nearest ancestor with an id of its own, or at the body. A
   * child-combinator path with a position at every step can match at most one element, whatever
   * else the page draws later. If the layout itself changes it matches none, which a test reports
   * as the page having changed rather than silently picking the wrong field.
   */
  const uniquePath = (element: Element): string => {
    const path: string[] = [];
    let node: Element | null = element;
    while (node && node !== document.body && path.length < 40) {
      const parent: Element | null = node.parentElement;
      if (node !== element && node.id && /^[A-Za-z][\w-]*$/.test(node.id) && stableId(node.id) && pinsDown(`#${node.id}`, node)) {
        return `#${node.id} > ${path.join(' > ')}`;
      }
      const tag = node.tagName.toLowerCase();
      const siblings = parent ? Array.from(parent.children).filter(c => c.tagName === node!.tagName) : [node];
      path.unshift(`${tag}:nth-of-type(${siblings.indexOf(node) + 1})`);
      node = parent;
    }
    return `body > ${path.join(' > ')}`;
  };

  const locatorOf = (element: Element, label: string | null, labelUnique: boolean): LocatorDescriptor => {
    const candidates: LocatorDescriptor[] = [];
    const testId = testIdOf(element);
    if (testId && document.querySelectorAll(TEST_ID_ATTRIBUTES.map(a => `[${a}="${cssEscape(testId)}"]`).join(', ')).length <= 1) {
      candidates.push({ strategy: 'testId', value: testId });
    }
    if (element.id && /^[A-Za-z][\w-]*$/.test(element.id) && stableId(element.id) && pinsDown(`#${element.id}`, element)) candidates.push({ strategy: 'css', value: `#${element.id}` });
    if (label && labelUnique) candidates.push({ strategy: 'label', value: label, exact: true });
    const name = element.getAttribute('name');
    const form = element.closest('form');
    if (name) {
      const scope = formIdOf(form) && /^[A-Za-z][\w-]*$/.test(form!.id) ? `form#${form!.id} ` : '';
      const type = element.getAttribute('type');
      const suffix = type === 'radio' ? `[value="${cssEscape((element as HTMLInputElement).value)}"]` : '';
      const byName = `${scope}[name="${cssEscape(name)}"]${suffix}`;
      // Two forms on one page can both have a field called "email"; a name that is not unique
      // here is not an address for this control.
      if (pinsDown(byName, element)) candidates.push({ strategy: 'css', value: byName });
    }
    if (candidates.length === 0) candidates.push({ strategy: 'css', value: uniquePath(element) });
    const [primary, ...fallbacks] = candidates;
    return fallbacks.length > 0 ? { ...primary!, fallbacks } : primary!;
  };

  const GROUP = '[data-step], [role="tabpanel"], fieldset';
  /** A button whose words say it saves or submits what the fields hold. */
  const SAVING = /^(save|submit|update|apply|send|create|add|confirm|done|finish|publish|sign ?in|log ?in|register|sign ?up)\b/i;
  /** Steps or sections: the outermost fieldsets or marked steps inside the form that hold
   * controls. A radio group's fieldset inside a step belongs to that step. */
  const groupsOf = (root: Element): Element[] =>
    Array.from(root.querySelectorAll(GROUP))
      .filter(group => group.querySelector('input, select, textarea'))
      .filter(group => {
        const outer = group.parentElement?.closest(GROUP);
        return !outer || !root.contains(outer);
      });

  // A submit-type button submits, whatever it says: "Continue" on a one-page form is its
  // submit control. Only a plain button is read as a wizard's Next or Previous by its label.
  const buttonRole = (label: string, type: string): RawFormButton['role'] => {
    const lower = label.toLowerCase();
    if (type !== 'submit' && /^(next|continue|forward)\b/.test(lower)) return 'next';
    if (type !== 'submit' && /^(previous|back|prev)\b/.test(lower)) return 'previous';
    if (type === 'reset' || /^(reset|clear)\b/.test(lower)) return 'reset';
    if (/^(cancel|close)\b/.test(lower)) return 'cancel';
    if (type === 'submit') return 'submit';
    return 'other';
  };

  const describe = (root: Element, index: number, hasFormElement: boolean): RawForm => {
    const form = hasFormElement ? root as HTMLFormElement : null;
    const controls = Array.from(root.querySelectorAll('input, select, textarea, [contenteditable="true"]'))
      .filter(control => {
        const type = (control.getAttribute('type') ?? '').toLowerCase();
        return !['hidden', 'submit', 'button', 'reset', 'image'].includes(type);
      })
      // A control that belongs to another form (form="other") is not this form's.
      .filter(control => !hasFormElement || (control as HTMLInputElement).form === form || control.getAttribute('contenteditable') === 'true')
      .slice(0, maxFields);

    const groups = groupsOf(root);
    const labelTexts = controls.map(c => labelFor(c).text);
    const labelCounts = new Map<string, number>();
    for (const text of labelTexts) if (text) labelCounts.set(text, (labelCounts.get(text) ?? 0) + 1);

    const fields: RawFormField[] = [];
    const radioGroups = new Map<string, RawFormField>();

    controls.forEach((control, i) => {
      const input = control as HTMLInputElement;
      let controlType = controlTypeOf(control);
      const label = labelFor(control);
      // A text box whose own words say it holds a figure. Reported as `decimal` so a value
      // chosen for it is a number; the declared type is untouched, so nothing claims a limit
      // the application did not state.
      if (controlType === 'text' && readsAsAFigure(control, label.text)) controlType = 'decimal';
      const groupElement = groups.find(g => g.contains(control)) ?? null;
      const group = groupElement ? groups.indexOf(groupElement) : 0;
      const groupLegend = groupElement?.querySelector(':scope > legend');
      const nestedFieldset = control.closest('fieldset');
      const legendText = nestedFieldset ? textOf(nestedFieldset.querySelector(':scope > legend')).replace(/\s*\*\s*$/, '') : null;

      if (controlType === 'radio' && input.name) {
        const option = { value: input.value, label: label.text ?? input.value, disabled: input.disabled };
        const existing = radioGroups.get(input.name);
        if (existing) {
          existing.options.push(option);
          existing.required = existing.required || input.required;
          existing.visible = existing.visible || isVisible(control);
          return;
        }
      }

      const constraints: Record<string, string> = {};
      for (const attribute of ['minlength', 'maxlength', 'min', 'max', 'step', 'pattern', 'accept']) {
        const value = control.getAttribute(attribute);
        // maxlength="-1" is what some frameworks render for "no limit".
        if (value !== null && value !== '' && value !== '-1') constraints[attribute] = value.slice(0, 300);
      }
      if (control.hasAttribute('multiple')) constraints.multiple = 'true';

      const options: RawFormOption[] = control.tagName === 'SELECT'
        ? Array.from((control as HTMLSelectElement).options).slice(0, 200).map(o => ({
            value: o.value, label: textOf(o) || o.value, disabled: o.disabled
          }))
        : controlType === 'radio' ? [{ value: input.value, label: label.text ?? input.value, disabled: input.disabled }] : [];

      const describedBy = (control.getAttribute('aria-describedby') ?? '').split(/\s+/)
        .map(id => textOf(document.getElementById(id))).filter(Boolean).join(' ');

      const labelText = controlType === 'radio' ? (legendText || input.name) : label.text;
      const field: RawFormField = {
        key: input.name || control.id || testIdOf(control) || `field-${i}`,
        name: control.getAttribute('name'),
        elementId: control.id || null,
        testId: controlType === 'radio' ? null : testIdOf(control),
        label: labelText,
        hasAssociatedLabel: controlType === 'radio' ? Boolean(legendText) : label.associated,
        accessibleName: labelText ?? control.getAttribute('placeholder') ?? control.getAttribute('title')
          ?? control.getAttribute('aria-label') ?? describedNear(control, controlType),
        placeholder: control.getAttribute('placeholder'),
        tagName: control.tagName.toLowerCase(),
        controlType,
        htmlType: control.getAttribute('type'),
        role: control.getAttribute('role'),
        required: input.required || control.getAttribute('aria-required') === 'true',
        readOnly: input.readOnly === true || control.getAttribute('aria-readonly') === 'true',
        disabled: input.disabled === true || control.getAttribute('aria-disabled') === 'true',
        visible: isVisible(control),
        // A password's value is never captured.
        defaultValue: controlType === 'password' ? null : (input.value ?? null)?.toString().slice(0, 200) || null,
        checked: input.checked === true,
        constraints,
        options,
        autocomplete: control.getAttribute('autocomplete'),
        inputMode: control.getAttribute('inputmode'),
        describedByText: describedBy || null,
        ariaInvalid: control.getAttribute('aria-invalid') === 'true',
        group,
        groupLabel: groupLegend ? textOf(groupLegend) : null,
        locator: controlType === 'radio'
          ? { strategy: 'css', value: `${formIdOf(form) ? `form#${cssEscape(form!.id)} ` : ''}[name="${cssEscape(input.name)}"]` }
          : locatorOf(control, label.text, label.text !== null && labelCounts.get(label.text) === 1)
      };
      if (controlType === 'radio' && input.name) radioGroups.set(input.name, field);
      fields.push(field);
    });

    const BUTTONS = 'button, input[type="submit"], input[type="button"], input[type="reset"], [role="button"]';
    // A switch, tab, checkbox or menu item drawn as a <button> is a control that changes a
    // setting or a view, not an action of the form. IdentitySense's switches are
    // <button role="switch" value="on"> with no text; read as buttons they were all named
    // "on", and the settings form's tests pressed one instead of saving.
    const isControl = (button: Element) =>
      /^(switch|tab|checkbox|radio|menuitem|menuitemcheckbox|menuitemradio|option|slider)$/i.test(button.getAttribute('role') ?? '')
      || button.hasAttribute('aria-pressed');
    const labelOf = (button: Element) => (button.getAttribute('aria-label')
      ?? (textOf(button) || (button.tagName === 'INPUT' ? (button as HTMLInputElement).value : '') || '')).trim();
    let buttonElements = Array.from(root.querySelectorAll(BUTTONS))
      .filter(button => !isControl(button))
      .filter(button => !hasFormElement || (button as HTMLButtonElement).form === form || button.getAttribute('role') === 'button');
    // A form drawn without a form element is gathered from the smallest box holding its
    // fields, and its save button often sits outside that box: below a tab panel, in a
    // footer. Where the box has no button that says it saves, the nearest enclosing element
    // that does is searched, and only its saving buttons are taken.
    if (!hasFormElement && !buttonElements.some(b => SAVING.test(labelOf(b)))) {
      for (let outer = root.parentElement; outer; outer = outer.parentElement) {
        const saving = Array.from(outer.querySelectorAll(BUTTONS))
          .filter(b => !root.contains(b) && !isControl(b) && SAVING.test(labelOf(b)));
        if (saving.length > 0) { buttonElements = [...buttonElements, ...saving]; break; }
        if (outer === document.body) break;
      }
    }
    // Saving buttons first, so the cap never cuts the one that matters.
    buttonElements = [...buttonElements.filter(b => SAVING.test(labelOf(b))), ...buttonElements.filter(b => !SAVING.test(labelOf(b)))];
    const buttons: RawFormButton[] = buttonElements.slice(0, 30).map(button => {
      const label = labelOf(button);
      const type = (button.getAttribute('type') ?? (button.tagName === 'BUTTON' && hasFormElement ? 'submit' : 'button')).toLowerCase();
      const testId = testIdOf(button);
      // A button's name is only an address if no other button on the page shares it. The
      // settings screen had six "More info" buttons; the role-and-name locator matched all six
      // and the test refused to press any of them. Where the name repeats, the button is found
      // by where it is, keeping the name as the check that it is still the same control.
      const sameName = label
        ? Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"]'))
            .filter(other => ((other.getAttribute('aria-label') ?? (textOf(other) || (other as HTMLInputElement).value || '')).trim()) === label).length
        : 0;
      const byName: LocatorDescriptor | null = label ? { strategy: 'role', value: 'button', name: label } : null;
      const byPlace: LocatorDescriptor = { strategy: 'css', value: uniquePath(button) };
      const locator: LocatorDescriptor = testId
        ? { strategy: 'testId', value: testId, fallbacks: byName && sameName <= 1 ? [byName] : [byPlace] }
        : byName && sameName <= 1 ? byName
          : byName ? { ...byPlace, fallbacks: [] }
          : { strategy: 'css', value: `${formIdOf(form) ? `form#${cssEscape(form!.id)} ` : ''}[type="${type}"]` };
      return {
        label, type, testId, role: buttonRole(label, type),
        visible: isVisible(button),
        disabled: (button as HTMLButtonElement).disabled === true || button.getAttribute('aria-disabled') === 'true',
        locator
      };
    });

    const hidden = form ? Array.from(form.querySelectorAll('input[type="hidden"]')) as HTMLInputElement[] : [];
    const hiddenFieldNames = hidden.map(h => h.name).filter(Boolean).slice(0, 20);
    // The values too, never the token's: a request rebuilt from this form has to be able to
    // leave the token out, and a stored token is a credential in a database.
    const hiddenFieldValues: Record<string, string> = {};
    for (const h of hidden.slice(0, 20)) {
      if (!h.name || CSRF_NAME.test(h.name)) continue;
      hiddenFieldValues[h.name] = String(h.value ?? '').slice(0, 200);
    }
    const visibleGroups = groups.filter(g => isVisible(g));
    const hasNext = buttons.some(b => b.role === 'next');
    const isMultiStep = groups.length > 1 && visibleGroups.length < groups.length && hasNext;
    const indicator = root.querySelector('[aria-current="step"], .step-indicator, [data-step-indicator], [class*="stepper"]');
    // A step's progress is usually drawn above its form rather than inside it — "Page 3 of 12"
    // beside the heading — so a page-level reading is taken when the form carries none. Short
    // elements only, and never one inside navigation or a pager, because "Page 2 of 5" under a
    // listing is pagination rather than a flow. The control plane reads the result as the
    // application declaring a step, and "page" alone is enough only for a step that saved and
    // redirected; a GET submission has to say "step", "stage" or "phase".
    const progress = indicator ? null : (() => {
      const PROGRESS = /\b(step|stage|phase|part|page)\s+\d{1,2}\s*(of|\/)\s*\d{1,2}\b/i;
      const current = document.querySelector('[aria-current="step"]');
      if (current && textOf(current)) return current;
      const candidates = Array.from(document.querySelectorAll('main p, main span, main div, main li, main small, main strong, body > p, header p, h1, h2, h3, h4, [role="progressbar"]')).slice(0, 400);
      return candidates.find(el => {
        const text = textOf(el);
        if (!text || text.length > 80 || !PROGRESS.test(text)) return false;
        return !el.closest('nav, [role="navigation"], [class*="pagination" i], [aria-label*="pagination" i], table');
      }) ?? null;
    })();

    const heading = (() => {
      const label = root.getAttribute('aria-label') ?? (root.getAttribute('aria-labelledby') ? textOf(document.getElementById(root.getAttribute('aria-labelledby')!)) : '');
      if (label) return label;
      const own = root.querySelector('h1, h2, h3, legend');
      if (own && textOf(own)) return textOf(own);
      return textOf(document.querySelector('h1')) || document.title;
    })();

    // The key is how the same form is recognised across runs, so a generated id cannot be it.
    const key = (formIdOf(form) || form?.getAttribute('name') || testIdOf(root) || `form-${index + 1}`).slice(0, 120);
    const formLocator: LocatorDescriptor = testIdOf(root)
      ? { strategy: 'testId', value: testIdOf(root)!, fallbacks: formIdOf(form) ? [{ strategy: 'css', value: `form#${cssEscape(form!.id)}` }] : [] }
      : formIdOf(form) && /^[A-Za-z][\w-]*$/.test(form!.id) ? { strategy: 'css', value: `form#${form!.id}` }
      : hasFormElement ? { strategy: 'css', value: 'form', nth: Array.from(document.querySelectorAll('form')).indexOf(form!) }
      : { strategy: 'css', value: 'body' };

    return {
      key,
      name: heading.slice(0, 200),
      hasFormElement,
      domIndex: form ? Array.from(document.querySelectorAll('form')).indexOf(form) : -1,
      action: form ? (form.getAttribute('action') ? form.action : null) : null,
      method: (form?.getAttribute('method') ?? 'get').toLowerCase(),
      enctype: form?.getAttribute('enctype') ?? null,
      noValidate: form?.noValidate ?? true,
      hasCsrfToken: hidden.some(h => CSRF_NAME.test(h.name)) || Boolean(document.querySelector('meta[name*="csrf" i]')),
      hiddenFieldNames,
      hiddenFieldValues,
      locator: formLocator,
      fields,
      buttons,
      groupCount: Math.max(groups.length, 1),
      visibleGroup: Math.max(0, groups.findIndex(g => isVisible(g))),
      isMultiStep,
      stepIndicatorText: indicator ? textOf(indicator) : progress ? textOf(progress) : null
    };
  };

  /**
   * A form with nothing to fill in is still a form when it submits data the user cannot see.
   *
   * `fields` holds the controls a tester can type into, and a form with none of them used to
   * be dropped outright. That is right for a sign-out button in a form of its own: there is
   * no field-level question to ask about it. It is wrong for the **confirmation step of a
   * payment wizard**, which is a submit button over hidden fields carrying the payee, the
   * amount and the reference — the most important screen in the flow and the one where a
   * dropped answer costs money. On the banking lab that screen was mapped as a page and
   * then had no form, so it got no suite at all.
   *
   * So: kept when it has a submit and at least one hidden field that is not merely an
   * anti-forgery token. A lone token is not data the form is carrying, it is the mechanism
   * that lets it be carried, so a sign-out form stays excluded.
   */
  const carriesHiddenData = (form: RawForm): boolean => {
    const token = /csrf|xsrf|_token|authenticity|verification|antiforgery/i;
    return form.buttons.some(button => button.type === 'submit' || button.role === 'submit')
      && form.hiddenFieldNames.some(name => !token.test(name));
  };

  const forms = Array.from(document.querySelectorAll('form'))
    .map((form, i) => describe(form, i, true))
    .filter(form => form.fields.length > 0 || carriesHiddenData(form));

  // Controls with no form around them: a single-page application's form is often a div.
  // They are gathered into one implicit form per page rather than guessed into several.
  const orphans = Array.from(document.querySelectorAll('input, select, textarea'))
    .filter(control => !control.closest('form'))
    .filter(control => !['hidden', 'submit', 'button', 'reset', 'image'].includes((control.getAttribute('type') ?? '').toLowerCase()));
  if (orphans.length > 0) {
    let container: Element = orphans[0]!.parentElement ?? document.body;
    while (container !== document.body && !orphans.every(o => container.contains(o))) {
      container = container.parentElement ?? document.body;
    }
    const implicit = describe(container, forms.length, false);
    if (implicit.fields.length > 0 && implicit.buttons.length > 0) forms.push({ ...implicit, key: `implicit-${forms.length + 1}` });
  }

  return forms;
}

/** What the visible state of a form's fields and select options looks like right now. */
export function snapshotFormState(domIndex: number): Record<string, { visible: boolean; required: boolean; options: string[] }> {
  const root = domIndex < 0 ? document.body : document.querySelectorAll('form')[domIndex];
  const out: Record<string, { visible: boolean; required: boolean; options: string[] }> = {};
  if (!root) return out;
  for (const control of Array.from(root.querySelectorAll('input, select, textarea'))) {
    const input = control as HTMLInputElement;
    if (['hidden', 'submit', 'button'].includes(input.type)) continue;
    const key = input.name || input.id;
    if (!key) continue;
    const style = window.getComputedStyle(control);
    const rect = control.getBoundingClientRect();
    const visible = !control.closest('[hidden]') && style.display !== 'none' && style.visibility !== 'hidden'
      && rect.width > 0 && rect.height > 0;
    const previous = out[key];
    out[key] = {
      visible: visible || (previous?.visible ?? false),
      required: input.required || control.getAttribute('aria-required') === 'true',
      options: control.tagName === 'SELECT'
        ? Array.from((control as HTMLSelectElement).options).map(o => (o.textContent ?? '').trim()).slice(0, 100)
        : previous?.options ?? []
    };
  }
  return out;
}
