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
  errorMessage?: string;
  progressLog: string;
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
   * Absent for almost every form. A POST form is never submitted while mapping, so a step
   * whose own submit changes data has no value here, which is correct — reaching that step
   * is a test, not a crawl.
   */
  submittingLedTo?: string;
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

