import type { AccessibilityResult } from './accessibility.js';
import type { VisualComparison } from './visual.js';
import type { BrowserAction } from './actions.js';
import type {
  AuthenticationStrategy, BrowserName, ExecutionStatus, HealingPolicy, TestCaseKind
} from './enums.js';
import type { ElementFingerprint, LocatorDescriptor } from './locator.js';

/** Queue names, mirrored from the control plane so producers and consumers agree. */
export const QUEUE_NAMES = {
  discovery: 'qanxt:discovery',
  execution: 'qanxt:execution',
  agent: 'qanxt:agent',
  security: 'qanxt:security'
} as const;

/** How the worker authenticates into the application under test. */
/**
 * A second account discovery may map the application as.
 *
 * Needed because a crawl holds one identity, and what an application shows depends on who is
 * asking. A registrar-only screen is not in a lecturer's navigation at all — not refused, not
 * linked, simply absent — so neither the screen nor the endpoint behind it is ever mapped, and
 * a privilege escalation is exactly the defect that lives there.
 */
export interface AdditionalIdentity {
  /** How this account is named in the exploration log and in evidence. Never a credential. */
  label: string;
  username: string;
  password: string;
  /**
   * What this account is, when the owner said: 'registrar', 'admin', 'viewer'.
   *
   * Used to choose *which* accounts to map as when more are configured than will be used.
   * Role is what makes a navigation differ, so one account per distinct role reaches more of
   * the application than the first few accounts in a list — which on a university registry
   * were two students who see exactly what each other sees, while the registrar who has the
   * extra menu entry was never reached.
   */
  role?: string;
}

export interface AuthConfig {
  strategy: AuthenticationStrategy;
  loginUrl?: string;
  /** Declarative description of the login form; never contains the credentials. */
  usernameLocator?: LocatorDescriptor;
  passwordLocator?: LocatorDescriptor;
  submitLocator?: LocatorDescriptor;
  /** A locator whose appearance means the login worked. */
  successLocator?: LocatorDescriptor;
  successUrlContains?: string;
  /** Resolved at dispatch time from encrypted storage; never persisted by the worker. */
  username?: string;
  password?: string;
  /**
   * Further accounts to map the application as, after the primary crawl has finished.
   *
   * Resolved at dispatch like the password, and masked in evidence the same way. The primary
   * identity above stays the authority on the page model: these only add addresses nothing
   * reached, each recorded with the account that reached it.
   */
  additionalIdentities?: AdditionalIdentity[];
  bearerToken?: string;
  storageStateJson?: string;
  /**
   * A one-time code the application asks for after the password: none, a fixed code the
   * test environment accepts, or an authenticator (TOTP) secret the worker computes codes
   * from. Resolved at dispatch like the password and masked in evidence.
   */
  otpMode?: 'none' | 'fixed' | 'totp';
  otpValue?: string;
  /**
   * Token sign-in: where the credentials go, what comes back, and how it is sent after.
   *
   * Every field is optional. Unset means "try the usual spellings", which covers an API
   * that follows the convention and leaves one that does not describable rather than
   * unsupported.
   */
  tokenEndpoint?: string;
  tokenField?: string;
  tokenUsernameField?: string;
  tokenPasswordField?: string;
  tokenHeader?: string;
  /** An empty string sends the token with no word before it. */
  tokenPrefix?: string;
}

/** The crawl boundary. The worker refuses to leave it, whatever the page contains. */
export interface CrawlBudget {
  allowedHosts: string[];
  excludedPathPrefixes: string[];
  maxDepth: number;
  maxPages: number;
  maxActions: number;
  /**
   * How many pages sharing one route shape (e.g. /accounts/*) may be visited. This is
   * what stops a crawl from walking a thousand list items: URL normalization cannot tell
   * an opaque identifier from a route name, but repetition of a shape is unambiguous.
   */
  maxInstancesPerRouteShape: number;
  timeoutSeconds: number;
  allowPrivateNetworks: boolean;
  respectRobotsTxt: boolean;
  /**
   * Routes or absolute URLs to explore besides the base URL, already resolved and
   * de-duplicated by the control plane.
   *
   * The answer to an application the crawler cannot reach by following links: the owner
   * names the routes. Each one is still checked against the allowlist, the exclusions and
   * robots.txt before it is opened.
   */
  seedUrls: string[];
  /** Whether to read /sitemap.xml for routes nothing links to. */
  useSitemap: boolean;
  /**
   * How the crawler finds pages that no anchor links to.
   *
   * `links` follows `a[href]` only. That is all discovery ever did, and on a modern admin
   * application whose navigation is buttons calling a client-side router it finds the
   * landing page and nothing else: there is no href to follow.
   *
   * `navigation` additionally clicks controls that are navigation-shaped — inside a `nav`,
   * or carrying role `link`, `menuitem` or `tab` — and enqueues wherever the URL moves to.
   *
   * `interactive` clicks every enabled control that is not shaped like a state change.
   * It finds the most and takes the longest.
   *
   * None of these modes clicks something that looks like it changes data. That is governed
   * separately by {@link allowStateChangingClicks}, because "explore more" and "press the
   * delete button on somebody's production system" are different decisions.
   */
  interactionMode: CrawlInteractionMode;
  /**
   * Whether the crawler may click controls that look like they change state: a form's
   * submit button, anything inside a form, anything whose label reads like delete, remove,
   * pay, send, confirm or save.
   *
   * Off unless somebody turns it on for an application, and it is meant for a throwaway
   * environment. The crawler cannot know what a button does before pressing it, so this is
   * the one decision it must not make on anybody's behalf.
   */
  allowStateChangingClicks: boolean;
}

export type CrawlInteractionMode = 'links' | 'navigation' | 'interactive';

export interface DiscoveryJob {
  jobId: string;
  discoveryRunId: string;
  organizationId: string;
  projectId: string;
  applicationId: string;
  baseUrl: string;
  browser: BrowserName;
  headless: boolean;
  auth: AuthConfig;
  budget: CrawlBudget;
  /**
   * When the run began, ISO-8601, as the control plane recorded it.
   *
   * The crawl's time budget is measured from here rather than from the moment a worker
   * picks the job up, so a reclaimed job does not start a fresh full budget.
   */
  runStartedAt?: string;
  /** Job-scoped token the worker uses to post results back. */
  callbackToken: string;
  callbackBaseUrl: string;
  correlationId: string;
}

/**
 * The scope, carried into the job rather than looked up by the worker.
 *
 * A worker that fetched the scope itself could be pointed at a different one by whoever
 * enqueued the job; a worker that receives it can only do what the control plane already
 * decided somebody had authorized. The job is the authorization, and it is signed for by the
 * account that started the scan.
 */
export interface SecurityScopePayload {
  enabled: boolean;
  authorizationNote: string | null;
  allowedDomains: string[];
  allowedApiDomains: string[];
  allowedPaths: string[];
  blockedPaths: string[];
  environmentId: string | null;
  maxRequestsPerSecond: number;
  maxConcurrentRequests: number;
  maxScanDurationMinutes: number;
  allowActiveTesting: boolean;
  allowDestructiveTesting: boolean;
  allowProduction: boolean;
}

/** One thing to point checks at, from the discovered attack surface. */
export interface SecurityTarget {
  kind: 'page' | 'endpoint';
  identifier: string;
  httpMethod?: string;
  requiresAuthentication: boolean;
  /**
   * The surface established that reaching this address changes something. Every probe against
   * it is floored at state-changing risk, whatever the individual check declares, so the
   * scope guard governs it on the authorisation that was actually given.
   */
  changesState?: boolean;
  parameters: string[];
  checks: string[];
  /**
   * A page a check may read before and after acting, to observe that something changed
   * instead of inferring it from the verb or the URL. Discovery sets it to the page the
   * address was seen on; absent where it recorded none.
   */
  witnessUrl?: string | null;
  /**
   * On the item the application-wide probes are attached to: the paths of the sockets
   * discovery saw the browser open. The origin check asks these before any conventional path.
   */
  socketPaths?: string[] | null;
  /**
   * What a check that must *send* this endpoint's request should send.
   *
   * A write check establishes nothing against a request the endpoint refuses, and an empty
   * body is refused by every form endpoint that validates its fields. `requestSample` is a
   * JSON object of field names to values, built from the form the application declares;
   * `requestTokenField` is the field it reads its anti-forgery token from, so the control
   * request can put the token there and the probe can leave it out.
   */
  requestContentType?: string | null;
  requestSample?: string | null;
  requestTokenField?: string | null;
  /**
   * On an approval the owner declared: the address that raises the record it approves. The
   * maker-checker check raises one as each account and asks who may approve it.
   */
  raisedThrough?: string | null;
  /** A page discovery reached only as another configured account: that account's label. */
  reachedAs?: string | null;
  /**
   * What the application's own interface says about this write, where two accounts were read on
   * the screen whose control calls it.
   *
   * The whole of the rule `authz.vertical` wrote down and nothing could supply: *a control the
   * privileged account is shown and the lesser one is not is the application declaring the route
   * restricted*. Present only where it is a comparison — shown to at least one account and
   * withheld from at least one other, both read in a real browser on the same screen.
   *
   * **Absent means nothing was read, never "not restricted".** A check that finds it missing
   * falls back to the weaker evidence it had before and says in its finding which it used, so a
   * claim is never stronger than what established it.
   */
  declaredRestrictedControl?: {
    controlName: string;
    screenUrl: string;
    shownTo: string[];
    withheldFrom: string[];
  } | null;
  /**
   * One address discovery actually saw, query included. `identifier` is a template with the
   * query stripped, so a check that must *issue* the request uses this instead: an
   * application that identifies a record in the query string would otherwise be probed at an
   * address with no record in it.
   */
  sampleUrl?: string | null;
}

/** A synthetic identity the scan may sign in as. Never a real account. */
export interface SecurityIdentity {
  label: string;
  username: string;
  password: string;
  role?: string;
  resourceId?: string;
  /** The test account's authenticator seed (base32), when the owner gives it. Never reported. */
  totpSecret?: string | null;
  /** The organisation the account belongs to, in a multi-tenant application. */
  tenant?: string | null;
}

export interface SecurityScanJob {
  jobId: string;
  securityScanId: string;
  organizationId: string;
  projectId: string;
  applicationId: string;
  environmentId?: string | null;
  baseUrl: string;
  /** passive | standard | deep | regression. Bounds what the scan will attempt. */
  profile: string;
  scope: SecurityScopePayload;
  /** What to point checks at, and which checks each target implies. */
  targets: SecurityTarget[];
  /** The checks this run should execute. Narrower than the targets imply when a change
   *  selected a subset; the full implied set travels as checksConfigured so the gate can
   *  still read coverage honestly. */
  checksToRun: string[];
  checksConfigured: string[];
  identities: SecurityIdentity[];
  /**
   * Where this application's sign-in is, when its owner has said.
   *
   * The authentication checks have to be able to make a failed sign-in happen. With an HTML
   * form the scanner finds and submits the real one. With a JSON API there is no form, and
   * the fallback was a guess — `POST /api/session` with `{username, password}` — so against
   * an API whose sign-in is anywhere else every attempt hit a 404 and the lockout check
   * honestly reported that it could conclude nothing. The application already declares this
   * for the token sign-in it uses to run tests; it was simply never passed to the scan.
   */
  signIn?: SecurityScanSignIn;
  /** Whether this caller may issue destructive requests. Both this and the scope must allow. */
  callerMayRunDestructiveScans: boolean;
  isProductionEnvironment: boolean;
  productionTestingAuthorized: boolean;
  /**
   * Whether a scan of this production environment may sign in with the credentials the
   * application declares.
   *
   * Optional, and false when absent, so a control plane that says nothing gets the stricter
   * answer. Production refuses every state-changing request and a sign-in is a POST, so
   * without this a production scan holds no identity: measured on the lab, seven requests
   * refused including the sign-in, and every check needing an identity reporting inconclusive.
   * Broken access control is the largest category there is and none of it can be examined
   * anonymously, which is why the environment's owner can authorize authentication — and only
   * authentication. Every other state change stays refused, and a probe submitting a password
   * the application did not declare is never marked as authentication.
   */
  productionSignInAuthorized?: boolean;
  callbackToken: string;
  callbackBaseUrl: string;
  correlationId: string;
  /** How long the owner says a session lasts (business rules: `session idle 15m`). */
  sessionLimits?: { idleSeconds?: number | null; absoluteSeconds?: number | null } | null;
  /** API-009: the largest request body the owner says the application accepts, in bytes. */
  requestLimitBytes?: number | null;
  /** Socket messages only one role may send (business rules: `socket /path sends {...} only <role>`). */
  socketRules?: Array<{ path: string; message: string; role: string }>;
}

/** A sign-in the application declared, for the checks that must make one fail. */
export interface SecurityScanSignIn {
  /** Absolute URL. Relative is not useful here: the scan already knows its base. */
  endpoint: string;
  method?: string;
  /** How the credentials are carried. Unset means JSON. */
  contentType?: 'json' | 'form';
  usernameField?: string;
  passwordField?: string;
}

export interface ExecutionStepPlan {
  testStepId: string;
  order: number;
  action: BrowserAction;
  /** What the target looked like when the step was authored; used only when healing. */
  fingerprint?: ElementFingerprint;
  /** Assertions evaluated after the action succeeds. */
  assertions: PlannedAssertion[];
  continueOnFailure: boolean;
}

export interface PlannedAssertion {
  assertionId: string;
  type: string;
  target?: LocatorDescriptor;
  expected?: string;
  attribute?: string;
  negate: boolean;
  isSoft: boolean;
  description: string;
}

export interface ExecutionJob {
  jobId: string;
  executionId: string;
  organizationId: string;
  projectId: string;
  testRunId: string;
  testCaseId: string;
  testCaseName: string;
  testCaseVersion: number;
  /** 'api' cases need no page; a browser is still opened when the plan mixes the two. */
  testCaseKind?: TestCaseKind;
  attempt: number;
  browser: BrowserName;
  headless: boolean;
  baseUrl: string;
  /** Where relative API paths resolve. Falls back to baseUrl when the API shares the origin. */
  apiBaseUrl?: string;
  auth: AuthConfig;
  /**
   * E2E-002: the other accounts a step acts as, by the name the owner wrote (`by approver kim`),
   * sent only for accounts a step names. `primary` is the application's own account. Registered
   * with the masker on arrival, like `secrets`.
   */
  actors?: Array<{ account: string; username: string; password: string }>;
  steps: ExecutionStepPlan[];
  /** Values for `${data:...}` references, already resolved and, where sensitive, masked in logs. */
  data: Record<string, string>;
  /** Values for `${secret:...}` references. Registered with the masker on arrival. */
  secrets: Record<string, string>;
  capture: CaptureSettings;
  healing: HealingSettings;
  allowScriptExecution: boolean;
  /** False in an environment that refuses writes: POST/PUT/PATCH/DELETE are then refused. */
  allowMutatingApiRequests?: boolean;
  allowedHosts: string[];
  allowPrivateNetworks: boolean;
  defaultTimeoutMs: number;
  callbackToken: string;
  callbackBaseUrl: string;
  correlationId: string;
}

export interface CaptureSettings {
  video: boolean;
  trace: boolean;
  har: boolean;
  screenshotOnEveryAction: boolean;
  domSnapshotOnFailure: boolean;
  /**
   * Whether a trace and a video are kept for an execution that passed.
   *
   * Off by default, and that default is the difference between a product that can run a
   * real suite and one that cannot. A 6,354-test run wrote 7.3GB — 4.4GB of traces and
   * 2.7GB of video — filled the disk, killed the database twice and stranded 992 tests
   * with no verdict. Nobody opens the trace of a test that passed; a pass is evidenced by
   * its step results and its final screenshot, both of which are kept either way.
   *
   * Turn it on to debug a passing test, knowing what it costs per execution.
   */
  retainHeavyArtifactsOnPass?: boolean;
}

export interface HealingSettings {
  policy: HealingPolicy;
  /** 0-100. Candidates below this are never used, whatever the policy. */
  confidenceThreshold: number;
}

/** Streamed back to the control plane as each action completes. */
export interface ActionResultReport {
  order: number;
  testStepId?: string;
  action: string;
  description: string;
  status: ExecutionStatus;
  startedAt: string;
  durationMs: number;
  url?: string;
  locatorUsed?: LocatorDescriptor;
  locatorAlternatives?: RankedLocator[];
  maskedValue?: string;
  wasHealed: boolean;
  healingConfidence?: number;
  errorMessage?: string;
  screenshotKeys?: { before?: string; after?: string };
  /**
   * What an accessibility check found, when this step was one.
   *
   * Travels with the action rather than as a separate message so that a finding and the
   * step it came from cannot disagree about whether the step passed. Reported whether or
   * not the step failed on it: a failure that says "7 violations" and keeps the list is
   * half a report.
   */
  accessibility?: AccessibilityResult;
  /** What a visual check compared, when this step was one. */
  visual?: VisualComparison;
}

export interface RankedLocator {
  descriptor: LocatorDescriptor;
  score: number;
  rank: number;
  breakdown: Record<string, number>;
  stability: number;
}

export interface ExecutionCompletionReport {
  executionId: string;
  status: ExecutionStatus;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  browserVersion: string;
  workerId: string;
  stepsTotal: number;
  stepsPassed: number;
  stepsFailed: number;
  stepsHealed: number;
  consoleErrorCount: number;
  networkErrorCount: number;
  errorMessage?: string;
  errorStack?: string;
  artifacts: ArtifactReport[];
  consoleEvents: ConsoleEventReport[];
  networkEvents: NetworkEventReport[];
  healingEvents: HealingEventReport[];
}

export interface ArtifactReport {
  kind: string;
  name: string;
  storageKey: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  isMasked: boolean;
  actionOrder?: number;
  metadata?: Record<string, unknown>;
}

export interface ConsoleEventReport {
  level: string;
  message: string;
  stackTrace?: string;
  url?: string;
  occurredAt: string;
  actionOrder?: number;
}

export interface NetworkEventReport {
  method: string;
  url: string;
  resourceType?: string;
  statusCode?: number;
  durationMs: number;
  requestSizeBytes: number;
  responseSizeBytes: number;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  requestBodyExcerpt?: string;
  responseBodyExcerpt?: string;
  isFailed: boolean;
  failureText?: string;
  occurredAt: string;
  actionOrder?: number;
}

export interface HealingEventReport {
  testStepId: string;
  originalLocator: LocatorDescriptor;
  healedLocator: LocatorDescriptor;
  reason: string;
  confidence: number;
  breakdown: Record<string, number>;
  outcomeVerified: boolean;
  applied: boolean;
  occurredAt: string;
}
