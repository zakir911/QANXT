import type { ElementKind, PageKind } from './enums.js';
import type { LocatorDescriptor } from './locator.js';

/**
 * What the crawler reports for one page. The signals captured here are exactly the
 * ones the locator engine later scores against, so a healed locator can always be
 * explained in terms of something that was observed.
 */
export interface DiscoveredPage {
  url: string;
  normalizedUrl: string;
  route: string;
  title: string;
  kind: PageKind;
  depth: number;
  parentNormalizedUrl?: string;
  requiresAuthentication: boolean;
  httpStatus?: number;
  loadTimeMs: number;
  consoleErrorCount: number;
  visibleTextExcerpt: string;
  screenshotKey?: string;
  domKey?: string;
  accessibilityKey?: string;
  elements: DiscoveredElement[];
  /** Forms on the page, each with its fields, constraints and observed dependencies. */
  forms?: DiscoveredForm[];
  /**
   * The account this page was reached as, when it was not the primary one.
   *
   * A label, never a credential. Unset for everything the primary crawl mapped, which is
   * almost every page: it is set only for a screen that one identity can see and another
   * cannot, and a reader needs to know which, because "an operations user reaches the
   * adjustment page" and "only a registrar reaches it" are different facts about the
   * application.
   */
  reachedAs?: string;
  /** TSC-048: which sources found this page: 'start address', 'links', 'sitemap', 'route list', 'another account'. */
  foundBy?: string[];
  /** TSC-050: loading, empty and error states this page was seen in while it was mapped, each
   * with what showed it. Only what was observed: a state not listed was not seen, which is not
   * the same as the page having no such state. */
  states?: PageStateObservation[];
}

export interface PageStateObservation {
  kind: 'loading' | 'empty' | 'error';
  evidence: string;
}

export interface DiscoveredElement {
  kind: ElementKind;
  tagName: string;
  ariaRole?: string;
  accessibleName?: string;
  text?: string;
  label?: string;
  placeholder?: string;
  testId?: string;
  elementId?: string;
  name?: string;
  type?: string;
  title?: string;
  value?: string;
  cssSelector?: string;
  xpath?: string;
  domPath?: string;
  parentSignature?: string;
  neighbourText?: string;
  bounding: { x: number; y: number; width: number; height: number };
  isVisible: boolean;
  isEnabled: boolean;
  /** A read-only control accepts nothing, so it is not a validation surface. */
  isReadOnly?: boolean;
  isRequired: boolean;
  /** A select's options, so a generated test can choose a real one rather than guess. */
  options?: Array<{ value: string; label: string }>;
  attributes: Record<string, string>;
  preferredLocator: LocatorDescriptor;
  stabilityScore: number;
}

export interface DiscoveredTransition {
  fromNormalizedUrl: string;
  toNormalizedUrl: string;
  action: string;
  triggerAccessibleName?: string;
}

export interface DiscoveredApiEndpoint {
  method: string;
  urlTemplate: string;
  sampleUrl: string;
  /** How many times this call was seen during the run. */
  timesObserved: number;
  statusCode?: number;
  durationMs: number;
  requestSample?: string;
  responseSample?: string;
  requestContentType?: string;
  responseContentType?: string;
  requiresAuthentication: boolean;
  triggeredByNormalizedUrl?: string;
  /**
   * The control whose press was followed by this call appearing, where a crawl pressed one.
   *
   * An **observation**, and a best-effort one: it says this address was first seen in the
   * window after that control was pressed, not that the control is the only way to reach it.
   * A call the application also makes on its own, or one already seen before the press, is not
   * attributed here at all — an attribution that might be wrong is worse than none, because
   * what rests on it is a privilege claim.
   *
   * It exists because a control and the request behind it are the two halves of one authorization
   * fact and nothing joined them. A client-rendered application draws a Cancel button with a
   * JavaScript handler: the endpoint it calls appears nowhere in the markup, so a check reading
   * the screen cannot tell which address the control is for, and a check reading the endpoint
   * cannot tell who is shown the control. With both, "this control is shown to a clinician and
   * withheld from reception, and the endpoint behind it accepts reception's request" is an
   * observation rather than an inference.
   */
  triggeredByControl?: {
    /**
     * What a person reading the screen would call it, which is also the only signature that
     * holds across accounts.
     *
     * Not a test id: the controls this matters for are per-record — clinic-spa's schedule
     * draws `cancel-apt-1`, `cancel-apt-2` — so an id identifies a row rather than a control,
     * and two accounts looking at different records would never match. The accessible name is
     * what the application calls the action, for everybody who is shown it.
     */
    accessibleName: string;
    /** The page it was pressed on, so the comparison knows which screen to re-read. */
    onNormalizedUrl: string;
  };
}

export interface DiscoveryProgressReport {
  discoveryRunId: string;
  pagesVisited: number;
  pagesQueued: number;
  elementsFound: number;
  currentUrl?: string;
  message: string;
  occurredAt: string;
}

/** A link whose words say it changes something, which the crawl therefore did not follow. */
export interface StateChangingLink {
  /** The absolute URL, as the page gave it. */
  url: string;
  /** The link's accessible name, where it had one. */
  accessibleName?: string;
  /** The page the link was found on. */
  foundOnUrl: string;
}

export interface DiscoveryCompletionReport {
  discoveryRunId: string;
  status: 'completed' | 'failed' | 'partiallyCompleted' | 'cancelled';
  startedAt: string;
  completedAt: string;
  workerId: string;
  pages: DiscoveredPage[];
  transitions: DiscoveredTransition[];
  apiEndpoints: DiscoveredApiEndpoint[];
  /**
   * Which named controls each account was shown, per page.
   *
   * The other half of `DiscoveredApiEndpoint.triggeredByControl`. An endpoint knows which
   * control's press revealed it; this says who that control was offered to. Together they are
   * the whole of an authorization claim a screen can make: *a control the privileged account is
   * shown and the lesser one is not is the application declaring the route restricted* — which
   * `authz.vertical` wrote down long before anything could supply it.
   *
   * Read in a real browser for every account, including the primary one, so the comparison is
   * between two readings taken the same way. That is the point: reading one account's screen in
   * a browser and the other's over HTTP is what reduced these checks to "neither copy names this
   * endpoint" on every client-rendered application.
   *
   * An account missing from a page's entry was not asked, which is different from being shown
   * nothing. Only the pages the extra-account pass re-read carry more than one account.
   */
  controlsOfferedTo?: {
    normalizedUrl: string;
    /** Account label → the names of the controls it was shown, deduplicated. */
    byAccount: Record<string, string[]>;
  }[];
  consoleErrors: { level: string; message: string; url?: string; occurredAt: string }[];
  pagesBlockedByPolicy: number;
  /**
   * Links the crawl refused to follow because their own words say they change something.
   *
   * Carried as data rather than only as lines in the progress log, because each one is
   * worth a reader's attention in its own right: a GET that approves a permit is a
   * cross-site request forgery waiting for someone to send the URL. Discovery cannot
   * establish that it changes state without following it, which is the one thing it must
   * not do, so the control plane records each as a gap for a human rather than a finding
   * it has not earned.
   */
  stateChangingLinks?: StateChangingLink[];
  /**
   * The same-origin sockets the browser opened while mapping, by path (never the query, which
   * is a common place to carry a token), with the page that opened each.
   */
  webSockets?: { path: string; foundOnUrl: string }[];
  /**
   * TSC-004, TSC-056: every limit the crawl reached, as data rather than only as log lines, so
   * each becomes a named gap a person reviews: a route shape mapped to its cap (with the
   * addresses not opened), the budget stopping the crawl (with what was still waiting), and a
   * route the owner listed or the sitemap named that was not mapped (with the reason).
   */
  limitsReached?: DiscoveryLimit[];
  errorMessage?: string;
  progressLog: string;
}

export interface DiscoveryLimit {
  kind: 'route-cap' | 'budget' | 'unreached-route' | 'unsupported-surface';
  /** The route shape, "crawl budget", or the listed route itself. */
  subject: string;
  /** How many addresses the limit kept from being opened (1 for an unreached route). */
  count: number;
  /** Up to ten of those addresses, as paths. */
  examples: string[];
  reason: string;
}

// ---- Forms -------------------------------------------------------------------

export interface DiscoveredFormOption {
  value: string;
  label: string;
  disabled: boolean;
}

export interface DiscoveredFormField {
  key: string;
  name: string | null;
  elementId: string | null;
  testId: string | null;
  label: string | null;
  hasAssociatedLabel: boolean;
  accessibleName: string | null;
  placeholder: string | null;
  tagName: string;
  /** The control as a tester names it: text, email, number, select, multiselect, radio, checkbox, switch, textarea, file, … */
  controlType: string;
  htmlType: string | null;
  role: string | null;
  required: boolean;
  readOnly: boolean;
  disabled: boolean;
  visible: boolean;
  defaultValue: string | null;
  checked: boolean;
  constraints: Record<string, string>;
  options: DiscoveredFormOption[];
  autocomplete: string | null;
  inputMode: string | null;
  describedByText: string | null;
  ariaInvalid: boolean;
  /** Index of the step or section the field sits in, when the form has several. */
  group: number;
  groupLabel: string | null;
  locator: LocatorDescriptor;
}

export interface DiscoveredFormButton {
  label: string;
  type: string;
  testId: string | null;
  role: 'submit' | 'next' | 'previous' | 'reset' | 'cancel' | 'other';
  visible: boolean;
  disabled: boolean;
  locator: LocatorDescriptor;
}

export interface DiscoveredForm {
  key: string;
  name: string;
  hasFormElement: boolean;
  /** Position among the page's <form> elements, or -1 for an implicit form. */
  domIndex: number;
  action: string | null;
  method: string;
  enctype: string | null;
  noValidate: boolean;
  hasCsrfToken: boolean;
  hiddenFieldNames: string[];
  /**
   * What each hidden field carries, the anti-forgery token excepted. A confirmation step is a
   * submit over hidden fields — the payee, the amount, the reference — and a request without
   * them is refused before anything a check asks about is reached. Masked like any default.
   */
  hiddenFieldValues?: Record<string, string>;
  locator: LocatorDescriptor;
  fields: DiscoveredFormField[];
  buttons: DiscoveredFormButton[];
  groupCount: number;
  visibleGroup: number;
  isMultiStep: boolean;
  stepIndicatorText: string | null;
  /** What changing each select, checkbox and radio group did to the rest of the form. */
  dependencies: FormDependency[];
  /** Why the dependency probe stopped early, when it did. */
  probeNote?: string;
  /** No field of the form was visible when the page loaded. */
  hiddenAtLoad?: boolean;
  /** The control that reveals a form hidden at load (a dialog's "Contact us"), when one was found. */
  opener?: { label: string; locator: LocatorDescriptor } | null;
  /**
   * The address the crawl arrived at after filling this form's required controls and
   * pressing its submit — set only when that actually happened and it went somewhere new.
   *
   * An observation, never an inference. A wizard spread across addresses advances from one
   * step to the next by submitting the step's own form, so this is what joins a step to the
   * one after it, and it is the only honest way to join them: the form's action and its
   * hidden fields can be read, but what the application does with them cannot.
   *
   * Absent for almost every form. A POST form is submitted while mapping only where the
   * application's state-changing setting authorises it *and* the form declares itself one step
   * of a flow; it is recorded here only when the server answered with a redirect to another
   * address, because a POST answered in place is rendered at the address it posted to, which
   * is not the page a GET of that address serves (defect 235).
   */
  submittingLedTo?: string;
  /** How {@link submittingLedTo} was observed: a GET submission, or a POST answered with a
   * redirect (the save-and-continue shape). Absent on records made before it existed, which
   * were all GET. */
  submittingLedToBy?: 'get' | 'post-redirect';
}

/** One observed effect of answering a control: fields shown, hidden, made required, or repopulated. */
export interface FormDependency {
  trigger: string;
  triggerLabel: string;
  triggerValue: string;
  shows: string[];
  hides: string[];
  becomesRequired: string[];
  /** Selects whose options changed, with the options they then held. */
  optionsOf: Record<string, string[]>;
}

