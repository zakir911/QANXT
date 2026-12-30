import { mkdir, writeFile } from 'node:fs/promises';
import { readPageStates } from './page-states.js';
import { visibleLoadingIndicators } from '../execution/page-sweeps.js';
import { watchSettling } from '../browser/settle.js';
import { join } from 'node:path';
import type { BrowserContext, ConsoleMessage, Page, Request, Response } from 'playwright';
import type {
  DiscoveredForm,
  AuthConfig, CrawlBudget, DiscoveredApiEndpoint, DiscoveredElement, DiscoveredPage,
  DiscoveredTransition, DiscoveryCompletionReport, DiscoveryLimit, StateChangingLink
} from '@qa-nxt/shared-types';
import { buildLocatorFor } from '../browser/locator-builder.js';
import { buildLocator } from '../browser/locator-resolver.js';
import { SecretMasker } from '../security/masker.js';
import { isUrlAllowed, normalizeUrl, visitKey } from '../security/url-guard.js';
import { RobotsPolicy, requestContextFetcher } from '../security/robots.js';
import type { Logger } from '../util/logger.js';
import { ADDRESS_NO_APPLICATION_SERVES, classifyPage, inferRequiresAuthentication, answersWithoutASession,
  PAGES_PROBED_FOR_PUBLIC_ACCESS, chooseIdentitiesToMapAs, PAGES_REREAD_PER_IDENTITY,
  PAGES_MAPPED_PER_IDENTITY, IDENTITIES_MAPPED, IDENTITIES_SIGNED_IN,
  navigationShapesNotYetMapped } from './classify.js';
import { decide, linkLooksMutating, looksMutating, submitsGetForm } from './clickable.js';
import { fillRequiredControlsOfGetForm } from './page-extractor.js';
import { declaresStep } from './wizard-step.js';
import type { RawClickCandidate } from './page-extractor.js';

/** Controls examined per page. Enough for a full sidebar, bounded so one dense page
 * cannot consume a crawl's whole action budget. */
const MAX_CLICK_CANDIDATES = 40;

/** URLs taken from a sitemap. Bounded so a large public sitemap cannot replace the
 * crawl with a list, while still being far more than most applications publish. */
const MAX_SITEMAP_URLS = 500;
import { collectClickCandidates, extractPage, type RawElement, type RawPageCapture } from './page-extractor.js';
import { readScrollExtent, readUnsupportedSurfaces } from './unsupported-surfaces.js';
import { extractForms, type RawForm } from './form-extractor.js';
import { findOpener, formIsVisible, probeForm, type FormOpener } from './form-probe.js';
import { performLogin, type LoginResult } from '../browser/authenticator.js';
import { CONCURRENT_SESSION, checkSessionSurvivesLoad, navigateInApp, performLogout, sessionGate, sessionKey } from '../browser/session.js';
import { plural, word } from '../util/plural.js';
import { fullPageShot } from '../util/screenshot-bounds.js';

/**
 * Bounded breadth-first exploration of an application.
 *
 * Every constraint here exists because an unbounded crawler is a hazard: it hammers the
 * target, follows itself round paginated loops forever, wanders onto third-party domains,
 * and eventually clicks something destructive. Depth, page, action and time budgets, URL
 * normalization, an allowlist and an exclusion list are all enforced before each
 * navigation, not after. When the application asks for robots.txt to be respected, that is
 * enforced in the same place and on the same terms.
 */

export interface CrawlOptions {
  baseUrl: string;
  budget: CrawlBudget;
  auth: AuthConfig;
  artifactDir: string;
  navigationTimeoutMs: number;
  /**
   * Reports progress and may answer with an instruction to stop, which is how a cancelled
   * run reaches a crawl already in flight.
   */
  onProgress?: (message: string, visited: number, queued: number)
    => void | Promise<void> | Promise<{ shouldStop: boolean; reason?: string }>;
  /**
   * When the run began, as the control plane recorded it.
   *
   * The time budget is measured from here, not from the moment this process picked the job
   * up. A crawl whose worker died and whose job was reclaimed would otherwise start a fresh
   * full budget, so a run with a declared 15-minute budget could spend an hour exploring
   * somebody's application — measured at 20 minutes on a 900s budget after one restart.
   */
  runStartedAtMs?: number;
}

/** A mapped page plus the links found on it, which are crawl state rather than part of
 *  what is reported back to the control plane. */
/** How many controls the dependency probe may change on one page. */
const MAX_PROBE_INTERACTIONS_PER_PAGE = 60;

interface CrawledPage extends DiscoveredPage {
  links: string[];
  /**
   * The hrefs of links this page carries inside a navigation region.
   *
   * Crawl state, like `links`, and stripped from the report for the same reason: it is how
   * the crawler decides where to go next, not part of the map it hands back. It is kept
   * because whether a link lives in a navigation region decides whether a mutating word in
   * it names an action or the screen it opens, and `DiscoveredElement` is a shared contract
   * that should not grow a field for a decision local to crawling.
   */
  navHrefs: string[];
  /**
   * URLs the crawler will try because a JSON collection named the records behind them.
   *
   * Crawl state like the two above. A JSON API's instance endpoints are linked from
   * nothing: `/api/orders` answers with a list of orders carrying their ids, and
   * `/api/orders/ord-1` exists but no document on the application points at it. Opening
   * one is a hypothesis, tested by making the request and seeing what comes back, not an
   * assumption: a 404 records nothing and says so in the log.
   */
  apiInstanceCandidates: ApiInstanceCandidate[];
  /**
   * For each link on this page that sits in a row, that row's short cell values.
   *
   * Crawl state like the three above, and deliberately not part of the map: a row on a
   * customer list holds names, emails and amounts, and the report has no use for them. The
   * crawler uses them for one decision only — which instances of a route to spend its
   * allowance on — and nothing derived from them is stored except the masked column values
   * named in the progress log.
   */
  rowCellsByHref: Record<string, string[]>;
}

/** A URL the crawler built from a record a collection named, with the identifier it used. */
interface ApiInstanceCandidate {
  url: string;
  id: string;
}

/**
 * How many addresses of one route shape may be mapped when each was reached by submitting
 * the one before it. The same bound the chain builder puts on a flow it is willing to drive
 * (`WizardChain.MaxSteps`). It was six, and a twelve-step loan application at `?step=N` lost
 * steps seven to twelve here before any other limit was met: an application form, an
 * insurance quote or an onboarding of twelve pages is an ordinary product, not a misread.
 */
export const STEPS_PER_FLOW = 25;

interface QueueEntry {
  url: string;
  depth: number;
  parentNormalizedUrl?: string;
  viaAccessibleName?: string;
  /**
   * The record identifier this URL was built from, when the crawler built it.
   *
   * It is the difference between knowing and guessing. `normalizeUrl` turns a numeric path
   * segment into `{id}` because a number in a path is almost always one; it leaves `ord-1`
   * alone, correctly, because an opaque string there is as likely to be a route name. When
   * the crawler made the URL by taking an id out of a collection, there is nothing to infer
   * — the segment is an identifier because that is where it came from — and the endpoint is
   * recorded as `/api/orders/{id}` rather than as one order's address.
   *
   * Which matters because the surface is what the security engine tests: every
   * authorization check needs a path with a parameter in it to compare two identities
   * against, and reported inconclusive without one.
   */
  apiInstanceId?: string;
  /**
   * This address was arrived at by submitting a form, not by following a link.
   *
   * It exempts the entry from the route-shape cap, and that cap is why it exists. The cap
   * stops a list of a thousand records becoming a thousand near-identical page nodes, and
   * it counts instances of a route shape — but a wizard spread across addresses is
   * frequently one route shape with a different step in the query, so its steps all count
   * against the same allowance. Measured on the banking lab: `/payments/transfer`,
   * `?step=1` and `?step=2` filled the default allowance of three and **step three was
   * skipped**, which is the confirmation screen and the one that matters.
   *
   * A page you can only reach by completing a form is not another row of a listing. It gets
   * its own small allowance instead, so a flow that loops cannot run away with the crawl.
   */
  reachedBySubmitting?: boolean;
}

export class Crawler {
  private readonly masker: SecretMasker;
  private readonly pages = new Map<string, CrawledPage>();
  private readonly transitions: DiscoveredTransition[] = [];
  private readonly apiEndpoints = new Map<string, DiscoveredApiEndpoint>();
  /**
   * Which named controls each account was shown, per page: visitKey → account label → names.
   *
   * The primary crawl's own entry is recorded the same way, so the comparison is between two
   * readings taken the same way rather than between a browser and a raw fetch.
   */
  private readonly controlsOfferedTo = new Map<string, Map<string, string[]>>();
  private readonly consoleErrors: { level: string; message: string; url?: string; occurredAt: string }[] = [];
  private readonly progressLog: string[] = [];
  /** TSC-004: each limit reached, as data for the report. */
  private readonly limitsReached: DiscoveryLimit[] = [];
  /** TSC-001: what discovery could not read, by kind, with the pages it was found on. */
  private readonly unsupported = new Map<string, { pages: Set<string>; items: number }>();
  /** Route shapes already scrolled to the bottom: one instance says whether a list loads on scroll. */
  private readonly scrollChecked = new Set<string>();
  private readonly visited = new Set<string>();
  /** Pages visited per route shape, e.g. "/accounts/*" -> 3. Loop protection. */
  private readonly routeShapeCounts = new Map<string, number>();
  private blockedByPolicy = 0;

  /**
   * Record addresses derived from a collection the page fetched for itself.
   *
   * Kept on the crawler rather than returned with a page because the responses arrive on the
   * network listener, asynchronously, and not as the return value of anything. Drained by
   * the crawl loop. A response that lands after this page's turn is drained on the next one,
   * which is why this is a field and not a local.
   */
  private readonly observedInstanceCandidates = new Map<string, ApiInstanceCandidate>();

  /**
   * Addresses the crawler is itself fetching from inside the page, right now.
   *
   * The network listener records the application's own traffic, and it cannot tell the
   * application's fetch from the crawler's. So the in-page probe for a derived record address
   * came back through the listener and was recorded a second time, untemplated: clinic-spa's
   * surface carried `/api/patients/{id}` and `/api/patients/pat-1` and `/api/patients/pat-2`
   * as three endpoints for one route, and the scan then had three targets where it had one
   * route to test. A scanner's own traffic is not the application's API surface.
   */
  private readonly probingNow = new Set<string>();
  /** Links not followed because their own words say they change something. */
  private mutatingLinksSkipped = 0;
  /** Addresses asked for while signed in that landed on the sign-in page instead. */
  private landedOnSignIn: string[] = [];
  /** The same links, kept so the report can name them and not only count them. */
  private readonly stateChangingLinks = new Map<string, StateChangingLink>();
  /**
   * The sockets the browser opened while mapping, by path: the application's own, observed
   * rather than guessed. Path only, never the query, because a socket address is a common place
   * to carry a token.
   */
  private readonly webSockets = new Map<string, { path: string; foundOnUrl: string }>();
  private actionsUsed = 0;
  /** Null when the application has asked for robots.txt to be ignored. */
  private robots: RobotsPolicy | null = null;
  private lastNavigationAt = 0;
  /** Navigation-shaped controls not clicked because the crawl is in links-only mode.
   * Counted so a crawl that found one page can say why rather than looking complete. */
  private navigationNotFollowed = 0;
  /** URLs still waiting when a budget stopped the crawl, so the map can say how much of
   *  the application it never opened rather than only that it stopped early. */
  private unexplored: string[] = [];
  /** FUN-001: the routes the owner listed and the sitemap named, so the end of the crawl can
   *  say which of them were not mapped and why. A route list is a statement of what the
   *  application has; a map that silently lacks one of them reads as complete. */
  private readonly seeds = new Map<string, { url: string; source: string }>();
  /** TSC-048: every list a seeded address appeared in, by visitKey ('route list', 'sitemap'). */
  private readonly seedSources = new Map<string, Set<string>>();
  /** Why an address was passed over, by visit key, from wherever the crawl decided it. */
  private readonly passedOver = new Map<string, string>();
  /** Where an address was answered from after a redirect, by the key that was asked for. */
  private readonly answeredAt = new Map<string, string>();
  /** FUN-008: controls that were pressed and did nothing observable. */
  private readonly possiblyDeadControls: string[] = [];
  /** Pages skipped because their route shape had already been mapped to the cap, held per
   *  shape as the set of distinct URLs rather than a count of events: every page that links
   *  to a capped record raises the skip again, so counting events reports a number many
   *  times the real one. A defect that only exists for a record in one state lives behind
   *  this cap — three instances of /declarations/{id} chosen by crawl order will usually
   *  all be in the wrong one — so the report says so rather than leaving it to be inferred. */
  private readonly cappedByRouteShape = new Map<string, Set<string>>();
  /** The application signs out on a page load, so pages are opened from inside it. */
  private inApp = false;
  /** Where the sign-in landed: the first page of the signed-in application. */
  private landingUrl: string | undefined;
  private signedIn = false;
  private leaveSession: (() => void) | undefined;

  constructor(
    private readonly context: BrowserContext,
    private readonly options: CrawlOptions,
    private readonly logger: Logger
  ) {
    this.masker = new SecretMasker().withLiterals([
      options.auth.password, options.auth.bearerToken, options.auth.username, options.auth.otpValue,
      // The extra identities' credentials are masked on the same footing as the primary's.
      // A second account whose password reaches the exploration log is a leak the first
      // account's masking does nothing about.
      ...(options.auth.additionalIdentities ?? []).flatMap(i => [i.username, i.password])
    ]);
  }

  async run(discoveryRunId: string, workerId: string, signal?: AbortSignal): Promise<DiscoveryCompletionReport> {
    const startedAt = new Date().toISOString();
    const deadline = crawlDeadline(
      this.options.budget.timeoutSeconds, this.options.runStartedAtMs, Date.now());
    let status: DiscoveryCompletionReport['status'] = 'completed';
    let errorMessage: string | undefined;

    const page = await this.context.newPage();
    this.attachListeners(page);

    // Declared out here because the pass that asks which pages need a session runs after the
    // crawl's own try block has closed and its session has been signed out.
    let authenticated = false;

    try {
      await this.loadRobotsPolicy(page);

      let signInPage: CrawledPage | null = null;
      if (this.options.auth.strategy !== 'none') {
        // Map the sign-in page before signing in. Afterwards the application redirects a
        // signed-in visitor away from it, so this is the only moment it can be captured —
        // and a model with no sign-in screen cannot produce a sign-in test, which is the
        // one test almost every application needs (BUG-0008).
        signInPage = await this.captureLoginPage(page);

        const login = await this.authenticate(page);
        authenticated = login.succeeded;
        if (login.succeeded) {
          this.signedIn = true;
          this.landingUrl = page.url();
          // Does a fresh page load keep the user signed in? Banking applications often
          // keep the session only in the page; loading each page by address would then
          // map nothing but signed-out shells.
          if (this.options.auth.strategy === 'formLogin') {
            this.inApp = !(await sessionGate.survivesLoad(sessionKey(this.options.auth),
              () => checkSessionSurvivesLoad(page, this.options.auth, this.options.navigationTimeoutMs)));
            if (this.inApp) this.note('This application signs out on a page load (its session lives in the page), so discovery moves through it from inside: by its links and its router, never by loading an address.');
          }
        }
        if (!login.succeeded) {
          // Continuing would produce a map of the login page repeated many times, which
          // is worse than useless — it looks like a successful crawl.
          throw new Error(`Authentication failed: ${this.masker.maskText(login.message)}`);
        }
      }

      // The base URL, then everything the owner named, then anything the application
      // publishes about itself. A crawl that can only follow links covers only what is
      // linked, which on a client-side-routed application is the landing page alone.
      //
      // Signed in, the crawl starts where the sign-in landed. A base URL that is the login
      // page (a common choice) would otherwise send the crawl back to the sign-in screen,
      // and from there only to the public pages it links to.
      const start = authenticated && this.landingUrl && !this.isLoginPage(this.landingUrl) ? this.landingUrl : this.options.baseUrl;
      const queue: QueueEntry[] = [{ url: start, depth: 0 }];
      if (visitKey(start) !== visitKey(this.options.baseUrl) && !(authenticated && this.isLoginPage(this.options.baseUrl))) {
        queue.push({ url: this.options.baseUrl, depth: 0 });
      }

      // What the sign-in page links to, which nothing used to follow.
      //
      // The sign-in page is mapped before signing in, and its links were read, recorded on
      // the page and then dropped: the queue below is seeded from the landing URL and the
      // owner's route list, and the pre-sign-in capture happens outside the loop that
      // follows links. So a page reachable *only* from the sign-in screen was never mapped.
      //
      // That is not an obscure corner. Password reset lives there, and so do registration,
      // help, terms and a public locator — on most applications the sign-in page is the
      // only place any of them is linked from. Found on a target built to measure the
      // detection rate against an application the product had not seen: nine routes were
      // unreached and `/account/reset` was one, with a password-reset flow behind it whose
      // tokens are sequential.
      //
      // Through `collectLinks`, not as raw URLs, so these go through the same rules every
      // other link does: the host and exclusion guard, and the refusal to follow a link
      // whose own words say it changes something. A "Sign out" link on a sign-in page would
      // otherwise end the session the crawl is about to establish.
      if (signInPage) {
        for (const link of this.collectLinks(signInPage, 0)) {
          if (this.isLoginPage(link.url)) continue;
          if (queue.some(entry => visitKey(entry.url) === visitKey(link.url))) continue;
          queue.push({ ...link, depth: 0, viaAccessibleName: link.viaAccessibleName ?? 'a link on the sign-in page' });
        }
      }

      for (const seed of this.options.budget.seedUrls ?? []) {
        const resolved = this.resolveSeed(seed);
        if (resolved && visitKey(resolved) !== visitKey(this.options.baseUrl)) {
          queue.push({ url: resolved, depth: 0, viaAccessibleName: 'a route you listed' });
          if (!this.seeds.has(visitKey(resolved))) this.seeds.set(visitKey(resolved), { url: resolved, source: 'your route list' });
          this.addSeedSource(resolved, 'route list');
        }
      }

      if (this.options.budget.useSitemap) {
        for (const fromSitemap of await this.readSitemap(page)) {
          if (!queue.some(entry => visitKey(entry.url) === visitKey(fromSitemap))) {
            queue.push({ url: fromSitemap, depth: 0, viaAccessibleName: 'the sitemap' });
          }
          if (!this.seeds.has(visitKey(fromSitemap))) this.seeds.set(visitKey(fromSitemap), { url: fromSitemap, source: 'the sitemap' });
          this.addSeedSource(fromSitemap, 'sitemap');
        }
      }

      if (queue.length > 1) {
        this.note(`Starting from ${queue.length} URLs: the base URL plus `
          + `${queue.length - 1} from your route list and the sitemap.`);
      }

      while (queue.length > 0) {
        if (signal?.aborted) { status = 'cancelled'; break; }

        if (Date.now() > deadline) {
          status = 'partiallyCompleted';
          this.note(`Stopped: the ${this.options.budget.timeoutSeconds}s exploration budget was reached.`);
          this.recordFrontier(queue);
          break;
        }
        if (this.pages.size >= this.options.budget.maxPages) {
          status = 'partiallyCompleted';
          this.note(`Stopped: the ${this.options.budget.maxPages}-page budget was reached.`);
          this.recordFrontier(queue);
          break;
        }
        if (this.actionsUsed >= this.options.budget.maxActions) {
          status = 'partiallyCompleted';
          this.note(`Stopped: the ${this.options.budget.maxActions}-action budget was reached.`);
          this.recordFrontier(queue);
          break;
        }

        const entry = queue.shift()!;
        const normalized = visitKey(entry.url);
        if (this.visited.has(normalized)) continue;
        // The sign-in page was mapped before signing in; going back to it signed in would
        // at best show it again and at worst sign the crawl out.
        if (authenticated && this.isLoginPage(entry.url)) {
          this.visited.add(normalized);
          this.passOver(normalized, 'it is the sign-in page, which was mapped before signing in');
          continue;
        }

        const guard = isUrlAllowed(entry.url, {
          allowedHosts: this.options.budget.allowedHosts,
          excludedPathPrefixes: this.options.budget.excludedPathPrefixes,
          allowPrivateNetworks: this.options.budget.allowPrivateNetworks
        });
        if (!guard.allowed) {
          this.blockedByPolicy++;
          this.note(`Skipped ${entry.url}: ${guard.reason}`);
          this.passOver(normalized, guard.reason ?? 'the application\'s exploration rules exclude it');
          continue;
        }

        const robots = await this.robots?.allows(entry.url);
        if (robots && !robots.allowed) {
          this.blockedByPolicy++;
          this.note(`Skipped ${entry.url}: ${robots.reason}`);
          this.passOver(normalized, robots.reason ?? 'robots.txt disallows it');
          continue;
        }

        // An API address is retrieved, not navigated to, when the session lives in the page.
        //
        // In that mode discovery moves through the application by its router, because a
        // document load signs it out. Pushing an API address through a client-side router
        // fetches nothing: the router does not recognise `/api/patients/pat-1`, renders
        // whatever its fallback renders, and the crawl records that screen under the address
        // it asked for. clinic-spa produced three such pages — duplicates of its schedule
        // screen, with that screen's form on each — and the form engine then designed a full
        // suite against every one of them: 396 tests where 199 were real, and the record
        // endpoint still missing from the surface it was derived for.
        //
        // `apiInstanceId` marks the entries that are API addresses by construction: each was
        // built from an identifier read out of a JSON collection. Those are fetched from
        // inside the page, which carries the in-page session, and recorded as endpoints.
        if (this.inApp && entry.apiInstanceId !== undefined) {
          this.visited.add(normalized);
          await this.retrieveApiInstance(page, entry.url, entry.apiInstanceId);
          continue;
        }

        const shape = routeShapeOf(entry.url);
        const shapeCount = this.routeShapeCounts.get(shape) ?? 0;
        const cap = entry.reachedBySubmitting
          ? Math.max(this.perShapeCap(), STEPS_PER_FLOW)
          : this.perShapeCap();
        if (shapeCount >= cap) {
          // One more /accounts/<id> teaches nothing the first few did not; without this
          // cap a list of a thousand records is a thousand near-identical page nodes.
          const capped = this.cappedByRouteShape.get(shape) ?? new Set<string>();
          capped.add(normalized);
          this.cappedByRouteShape.set(shape, capped);
          this.note(`Skipped ${entry.url}: already mapped ${shapeCount} pages matching ${shape}.`);
          this.passOver(normalized, `${plural(shapeCount, 'page')} matching ${shape} had already been mapped, which is the per-route cap`);
          continue;
        }
        this.routeShapeCounts.set(shape, shapeCount + 1);

        this.visited.add(normalized);
        const discovered = await this.visit(page, entry, authenticated);
        if (!discovered) continue;

        // The answer to a progress report can say to stop. That is how cancelling a run
        // reaches a crawl that is already running: before this, the run row was marked
        // cancelled and the crawl carried on opening and clicking pages until its budget
        // ran out, which on a real application means the tool keeps touching a system
        // after being told to stop.
        const ack = await this.options.onProgress?.(
          `Explored ${discovered.route || '/'} (${discovered.elements.length} elements)`,
          this.pages.size, queue.length);
        if (ack && typeof ack === 'object' && ack.shouldStop) {
          status = 'cancelled';
          this.note(`Stopped: the control plane asked the crawl to stop — ${ack.reason ?? 'the run is no longer in flight'}.`);
          break;
        }

        if (entry.depth < this.options.budget.maxDepth) {
          for (const link of this.collectLinks(discovered, entry.depth)) {
            if (!this.visited.has(visitKey(link.url))) queue.push(link);
          }

          // Records a JSON collection named. Queued before clicking, because a GET for a
          // record the application just listed is as cheap and as certain as a link.
          // Both sources of the same hypothesis: a collection the crawler opened as a
          // document, and one the page fetched for itself. The second is drained from the
          // crawler because it arrives on the network listener rather than as a return
          // value, and it is the only source an application with no server-rendered markup
          // has.
          const derived = [
            ...discovered.apiInstanceCandidates,
            ...this.observedInstanceCandidates.values()
          ];
          this.observedInstanceCandidates.clear();
          for (const candidate of derived) {
            if (!this.visited.has(visitKey(candidate.url))) {
              queue.push({
                url: candidate.url, depth: entry.depth + 1,
                parentNormalizedUrl: visitKey(discovered.url),
                viaAccessibleName: 'a record this collection listed',
                apiInstanceId: candidate.id
              });
            }
          }

          // Clicking comes after link following so the cheap, certain route is exhausted
          // first and the budget is spent on pages nothing else would have reached.
          for (const clicked of await this.probeInteractions(page, entry, discovered)) {
            if (!this.visited.has(visitKey(clicked.url))) queue.push(clicked);
          }
        }
      }
    } catch (error) {
      status = this.pages.size > 0 ? 'partiallyCompleted' : 'failed';
      errorMessage = this.masker.maskText(error instanceof Error ? error.message : String(error));
      this.logger.error('Discovery run failed', error, { discoveryRunId });
      this.note(`Discovery failed: ${errorMessage}`);
    } finally {
      // Sign out, so an application that allows one session per user lets the next job in.
      if (this.signedIn) await performLogout(page).catch(() => false);
      await page.close().catch(() => undefined);
      this.leaveSession?.();
    }

    // Which pages actually need the session, asked rather than assumed. This runs after the
    // sign-out above because it needs a context with no session in it at all.
    await this.establishWhichPagesNeedASession(authenticated);

    // What a different account can see that this one cannot. Also after the sign-out, and in
    // a context of its own per identity.
    await this.mapAsOtherIdentities(authenticated);

    if (this.landedOnSignIn.length > 0) {
      const shown = this.landedOnSignIn.slice(0, 6).join(', ');
      this.note(`${plural(this.landedOnSignIn.length, 'address', 'addresses')} asked for while signed in ${this.landedOnSignIn.length === 1 ? 'was' : 'were'} answered with the sign-in page `
        + `(${shown}${this.landedOnSignIn.length > 6 ? ', …' : ''}). The session ended during the crawl, so this map is missing whatever those addresses `
        + 'serve. Look for a control that signs out or a session that expires quickly, and map again.');
    }

    // Pages the crawl chose not to open, said once at the end as well as per link. A
    // reader who sees "7 pages" and a map missing the approvals screen should not have to
    // search the progress log to learn that it was deliberate.
    if (this.mutatingLinksSkipped > 0) {
      this.note(
        `${plural(this.mutatingLinksSkipped, 'link')} ${this.mutatingLinksSkipped === 1 ? 'was' : 'were'} not followed because their own words say `
        + 'they change something — approve, delete, cancel and the like. Mapping an '
        + 'application must not alter it. Each one is named above. To map them anyway, turn '
        + 'on state-changing interaction for this application.');
    }

    // A crawl stopped by a budget has to account for itself too, and this was the one
    // stop that did not. "Stopped: the 900s exploration budget was reached" says the map is
    // partial; it does not say whether one page was left or four hundred, and a coverage
    // figure computed over the pages that were opened reads the same either way. The
    // frontier is known at the moment of the stop, so it is reported.
    // What this map is a view of, said at the end where the other limits are said.
    //
    // Measured on the freight target: ops.lead holds role-operations, which has
    // shipment:cancel and not claim:settle. An interactive crawl as that account reached
    // /shipments/:id/cancel three times over and never reached /claims/:id/settle — not
    // because it declined to press Settle but because the application does not render Settle
    // for a role without the permission, so there was nothing on the page to press. The same
    // crawl as an administrator found it on the first pass. Nothing the first map produced
    // said any of that, which is the same confusion as an untested area reading as a clean
    // one.
    //
    // The identity is deliberately not named. The first version of this note interpolated the
    // username, the masker redacted it as the personal data it is, and the note read "This
    // map is what ***REDACTED*** can see" — worse than saying nothing, because it looks like
    // information. Whoever reads this configured the identity and can see it in the
    // application's settings; what they cannot see anywhere else is that the map is bounded
    // by it.
    //
    // It also does not claim to know what it missed. A control absent from the page leaves
    // nothing to count, so any number here would be invented.
    if (this.options.auth.strategy !== 'none') {
      this.note(
        'This map is what the signed-in identity can see. A control the application does not '
        + 'render for that identity is on no page here and was never followed, because there '
        + 'was nothing to follow — so this map cannot say what it leaves out. Mapping again as '
        + 'an identity holding other permissions is how to find out.');
    }

    // What a link-following crawl of a server-rendered application cannot find.
    //
    // A crawl follows what the pages link to. An application that renders on the server does
    // not link to its own JSON API, and its pages fetch little or nothing, so the API surface
    // a crawl sees is whatever happened to be fetched — not what the application serves.
    //
    // Measured on a 137-screen server-rendered application: discovery *completed*, mapping
    // 164 pages and 221 targets, with two API endpoints. One of the two that were missing was
    // `/api/shipments/{id}`, which is the only kind of address an object-level authorization
    // check can be pointed at — so that check had nothing to run on, and the report said the
    // surface was complete because, as a map of what was walked, it was.
    //
    // The remedy is a setting that already exists: seed the API's collection addresses, and
    // the instance URLs are built from the identifiers the collection names. Saying so here
    // beats leaving a reader to infer a complete API surface from a complete crawl.
    if (apiSurfaceLooksUnwalked(this.pages.size, this.apiEndpoints.size)) {
      const htmlPages = this.pages.size;
      const endpoints = this.apiEndpoints.size;
      this.note(
        `${plural(htmlPages, 'page')} ${htmlPages === 1 ? 'was' : 'were'} mapped and ${plural(endpoints, 'API endpoint')} found. A crawl `
        + 'follows what the pages link to, and an application rendered on the server does not '
        + 'link to its own API — so this is the API surface its pages happened to fetch, not '
        + 'the one it serves. Seeding the API\'s collection addresses is what maps the rest: '
        + 'the instance addresses are built from the identifiers a collection names.');
    }

    this.reportUnmappedSeeds();

    if (this.possiblyDeadControls.length > 0) {
      const unique = [...new Set(this.possiblyDeadControls)];
      const shown = unique.slice(0, 20);
      this.note(`${plural(unique.length, 'control')} ${unique.length === 1 ? 'was' : 'were'} pressed and did nothing observable — no navigation, no request, `
        + `no change to the page, no dialog and no new tab — so ${unique.length === 1 ? 'it is a possible dead control' : 'each is a possible dead control'} to check by hand: `
        + shown.join('; ') + (unique.length > shown.length ? `; and ${unique.length - shown.length} more` : '')
        + '. A control whose effect lies outside the page, such as copying to the clipboard or printing, reads the same, '
        + 'which is why this is for review and is not reported as a defect.');
    }

    if (this.unexplored.length > 0) {
      const examples = this.unexplored.slice(0, 5).map(url => routeShapeOf(url));
      this.limitsReached.push({
        kind: 'budget', subject: 'crawl budget', count: this.unexplored.length,
        examples: [...new Set(this.unexplored.map(url => safeRoute(url)))].slice(0, 10),
        reason: 'the budget stopped the crawl with these addresses still waiting to be opened'
      });
      this.note(
        `${this.unexplored.length} URL(s) were still waiting to be opened when the budget `
        + `stopped the crawl, so this map is partial by that much: ${examples.join(', ')}`
        + `${this.unexplored.length > examples.length ? ', and others' : ''}. Raise the `
        + 'budget on the application, or list the routes that matter, to reach them.');
    }

    // And the per-shape cap, which is the other way a map comes back missing something
    // real. Three instances of a route chosen by crawl order are three records in whatever
    // state the list happened to show first; a defect that only exists for a record in
    // another state sits behind exactly this line, unreachable and unnamed.
    if (this.cappedByRouteShape.size > 0) {
      const total = [...this.cappedByRouteShape.values()].reduce((sum, urls) => sum + urls.size, 0);
      const shapes = [...this.cappedByRouteShape.entries()]
        .sort((a, b) => b[1].size - a[1].size).slice(0, 5)
        .map(([shape, urls]) => `${shape} (${urls.size})`);
      for (const [shape, urls] of this.cappedByRouteShape)
        this.limitsReached.push({
          kind: 'route-cap', subject: shape, count: urls.size,
          examples: [...urls].map(url => safeRoute(url)).slice(0, 10),
          reason: `${plural(this.options.budget.maxInstancesPerRouteShape, 'page')} matching this route had already been mapped, which is the per-route sample (the application's "pages per route" setting; 0 maps every page)`
        });
      this.note(
        `${plural(total, 'page')} ${total === 1 ? 'was' : 'were'} not opened because their route had already been mapped `
        + `${plural(this.options.budget.maxInstancesPerRouteShape, 'time')}: ${shapes.join(', ')}. `
        + 'Instances are taken in crawl order, so a defect that only shows on a record in a '
        + 'state none of those instances is in will not be reached.');
    }

    // A thin crawl has to account for itself. One page can mean the application has one
    // page, or that the crawler was not allowed to reach the rest — and only the first
    // reading is visible from the numbers, which is how a crawl that found nothing ends
    // up looking like a crawl that found everything.
    if (this.pages.size <= 1 && status === 'completed') {
      if (this.navigationNotFollowed > 0) {
        this.note(
          `Only ${plural(this.pages.size, 'page')} ${this.pages.size === 1 ? 'was' : 'were'} explored, and ${this.navigationNotFollowed} `
          + `${word(this.navigationNotFollowed, 'navigation control')} `
        + `${this.navigationNotFollowed === 1 ? 'was' : 'were'} left unclicked because this application is set to `
          + 'follow links only. Set "How discovery explores" to "Also click navigation '
          + 'controls" on the application, or list its routes, to reach the rest.');
      } else if ((this.options.budget.seedUrls ?? []).length === 0) {
        this.note(
          `Only ${plural(this.pages.size, 'page')} ${this.pages.size === 1 ? 'was' : 'were'} explored and no link was found to follow. `
          + 'If this application routes without links, list its routes on the application '
          + 'so discovery can open them directly.');
      }
    }

    return {
      discoveryRunId,
      status,
      startedAt,
      completedAt: new Date().toISOString(),
      workerId,
      // `links` is crawl state; the report carries only the page model.
      pages: (() => {
        const linked = this.linkedAddresses();
        return [...this.pages.values()]
          .map(({ links, navHrefs, apiInstanceCandidates, rowCellsByHref, ...page }) => ({ ...page, foundBy: this.foundBy(page, linked) }));
      })(),
      transitions: this.transitions,
      apiEndpoints: [...this.apiEndpoints.values()],
      // Only pages more than one account was asked about. A page with one reading cannot
      // support a comparison, and shipping it would invite a reader to treat "nobody else was
      // asked" as "nobody else is shown it".
      controlsOfferedTo: [...this.controlsOfferedTo]
        .filter(([, byAccount]) => byAccount.size > 1)
        .map(([normalizedUrl, byAccount]) => ({
          normalizedUrl, byAccount: Object.fromEntries(byAccount)
        })),
      consoleErrors: this.consoleErrors,
      pagesBlockedByPolicy: this.blockedByPolicy,
      stateChangingLinks: [...this.stateChangingLinks.values()],
      webSockets: [...this.webSockets.values()],
      limitsReached: [...this.limitsReached, ...this.unsupportedSurfaceLimits()],
      errorMessage,
      progressLog: this.progressLog.join('\n')
    };
  }

  /**
   * Reads robots.txt for the base URL's origin, or records that the application asked for
   * it to be ignored.
   *
   * The user agent is taken from the browser rather than invented: group selection in
   * robots.txt is only meaningful against the string the site actually sees, and the worker
   * drives a real browser that sends a real browser's user-agent.
   *
   * The fetch goes through the browser context's own request API so it shares the crawl's
   * proxy settings and cookie jar. Failing to read robots.txt is not caught here: when the
   * rules cannot be read, `RobotsPolicy` refuses the origin and says why, and that refusal
   * is the point.
   */
  private async loadRobotsPolicy(page: Page): Promise<void> {
    if (!this.options.budget.respectRobotsTxt) {
      this.note('robots.txt is not being consulted: this application is configured to ignore it.');
      return;
    }

    const userAgent = await page.evaluate(() => navigator.userAgent).catch(() => '');
    if (userAgent === '') {
      // Only the wildcard group can match an empty user-agent, so a site's rules for this
      // browser specifically would be skipped. Rare, and not worth failing a run over, but
      // it changes which rules were honoured and so belongs in the evidence.
      this.note('Could not read the browser user-agent, so only robots.txt rules for '
        + '"User-agent: *" are being applied.');
    }

    this.robots = new RobotsPolicy(
      requestContextFetcher(this.context.request, Math.min(this.options.navigationTimeoutMs, 10_000)),
      userAgent,
      (origin, description) => this.note(`${origin}: ${description}`)
    );
  }

  /** Honours a `Crawl-delay` the origin published, measured from the last navigation. */
  private async waitForCrawlDelay(url: string): Promise<void> {
    const delayMs = this.robots?.crawlDelayMsFor(url) ?? 0;
    if (delayMs <= 0) return;

    const waitMs = delayMs - (Date.now() - this.lastNavigationAt);
    if (waitMs <= 0) return;
    await new Promise(resolve => setTimeout(resolve, waitMs));
  }

  /**
   * Maps what a second account can see and the first cannot.
   *
   * A crawl holds one identity, and what an application shows depends on who is asking. On a
   * university registry the grade-override screen is in a registrar's navigation and simply
   * absent from a lecturer's — not refused, not greyed out, absent. So the screen is never
   * mapped, the endpoint behind it (the screen's own form action) is never learned, and the
   * check that would catch a lecturer overriding a grade has nothing to point at. The same
   * gap misses the freight target's adjustment page.
   *
   * Revisiting addresses the primary identity was *denied* would not help: nothing was
   * denied, because nothing was requested. The navigation is what differs, so the navigation
   * is what gets read again.
   *
   * Three constraints shape this, and each of them cost something to learn:
   *
   *   The primary crawl stays the authority on the page model. This pass adds addresses and
   *   changes none, so a run with no extra identities configured maps exactly what it mapped
   *   before.
   *
   *   A context per identity, never a shared one. Evidence attributed to the wrong account is
   *   worse than no evidence: "a lecturer reaches the override screen" and "a registrar
   *   reaches it" are opposite facts about the application, and a leaked cookie turns one
   *   into the other silently.
   *
   *   Bounded, in both directions. Pages re-read per identity, new addresses mapped per
   *   identity, and identities. A second full crawl per account would multiply a run's cost
   *   by the size of the organisation chart.
   *
   * Which accounts, when more are configured than the bound allows, is decided by role rather
   * than by position — see `chooseIdentitiesToMapAs`.
   */
  private async mapAsOtherIdentities(authenticated: boolean): Promise<void> {
    const others = chooseIdentitiesToMapAs(
      this.options.auth.additionalIdentities ?? [], IDENTITIES_SIGNED_IN);
    if (!authenticated || others.length === 0 || this.pages.size === 0) return;

    if (this.inApp) {
      // Mapped as the other accounts anyway, moving the way the primary crawl already moves.
      //
      // This used to return here, and the reason it gave was wrong: "a second sign-in cannot
      // be driven the same way". It can. A fresh browser context signs in through the
      // application's own form exactly as the primary crawl did, and `navigateInApp` — which
      // this crawler has used for in-app sessions all along — moves between that application's
      // screens by its own links and its own router, never by loading an address, so it cannot
      // sign the account out.
      //
      // What the bail cost: the whole multi-account capability, on every client-rendered
      // application. Measured on clinic-spa, whose log read "2 further accounts were
      // configured, and the application was not mapped as any of them" — and whose planted
      // defect is precisely a control one of those accounts is not shown. The applications
      // this matters most for are the ones it excluded by construction.
      this.note(`This application keeps its session in the page, so each further account is `
        + 'signed in in a browser context of its own and moved through the application by its '
        + 'own links and router rather than by loading addresses. A screen its router will not '
        + 'reach from where that account lands is not read, and that is a narrower limit than '
        + 'not looking at all.');
    }

    const browser = this.context.browser();
    if (!browser) {
      this.note('Further accounts were configured but no browser was available to map the '
        + 'application as them.');
      return;
    }

    // Shallowest first: role-conditional navigation lives on the pages a session lands on.
    const reRead = [...this.pages.values()]
      .filter(candidate => candidate.kind !== 'document' && !this.isLoginPage(candidate.url))
      .sort((a, b) => a.depth - b.depth)
      .slice(0, PAGES_REREAD_PER_IDENTITY)
      .map(candidate => candidate.url);

    const loginOptions = {
      navigationTimeoutMs: this.options.navigationTimeoutMs,
      actionTimeoutMs: this.options.navigationTimeoutMs
    };

    let slotsUsed = 0;
    for (const identity of others) {
      if (slotsUsed >= IDENTITIES_MAPPED) {
        this.note(`The application was mapped as ${plural(slotsUsed, 'further account')} and `
          + `${identity.label} was not reached: that is the bound on how many navigations one `
          + 'run compares, not a statement that this account sees nothing of its own.');
        break;
      }
      let session: BrowserContext | undefined;
      try {
        session = await browser.newContext();
        const page = await session.newPage();
        this.attachListeners(page);

        const login = await performLogin(
          page,
          { ...this.options.auth, username: identity.username, password: identity.password },
          loginOptions);
        this.actionsUsed += login.actionsUsed;
        if (!login.succeeded) {
          this.note(`Could not sign in as ${identity.label}, so nothing was mapped as that `
            + `account: ${this.masker.maskText(login.message)}. A screen only that role can `
            + 'see is not in this map.');
          continue;
        }

        const queue: QueueEntry[] = [];
        for (const url of reRead) {
          for (const offered of await this.navigationOfferedTo(page, url, identity.label)) {
            if (queue.some(entry => visitKey(entry.url) === visitKey(offered.url))) continue;
            queue.push(offered);
          }
        }

        // Whether this account's navigation differs, before a slot is spent finding out.
        //
        // An account offering only further identifiers under shapes already mapped is showing
        // the same navigation with its own records in it, and crawling it produces pages that
        // read as new and teach nothing. See `navigationShapesNotYetMapped` for the run that
        // established this.
        const newShapes = navigationShapesNotYetMapped(
          queue.map(entry => routeShapeOf(entry.url)),
          new Set(this.routeShapeCounts.keys()));
        if (newShapes.length === 0) {
          this.note(`Signed in as ${identity.label}: every address its navigation offers is of `
            + 'a route shape already mapped, so this account is shown the same navigation as '
            + 'the primary one, with its own records in it. No page was captured as this '
            + 'account and the bound on accounts crawled was not spent on it.');
          await performLogout(page).catch(() => false);
          continue;
        }

        const mapped: string[] = [];
        while (queue.length > 0 && mapped.length < PAGES_MAPPED_PER_IDENTITY) {
          const entry = queue.shift()!;
          const normalized = visitKey(entry.url);
          if (this.visited.has(normalized)) continue;
          if (this.isLoginPage(entry.url)) { this.visited.add(normalized); continue; }

          const guard = isUrlAllowed(entry.url, {
            allowedHosts: this.options.budget.allowedHosts,
            excludedPathPrefixes: this.options.budget.excludedPathPrefixes,
            allowPrivateNetworks: this.options.budget.allowPrivateNetworks
          });
          if (!guard.allowed) {
            this.blockedByPolicy++;
            this.note(`Skipped ${entry.url}: ${guard.reason}`);
            continue;
          }
          const robots = await this.robots?.allows(entry.url);
          if (robots && !robots.allowed) {
            this.blockedByPolicy++;
            this.note(`Skipped ${entry.url}: ${robots.reason}`);
            continue;
          }

          this.visited.add(normalized);
          const discovered = await this.visit(page, entry, true);
          if (!discovered) continue;

          // Which account reached it, on the page itself. A reader needs this: the whole
          // reason the page is here is that one identity sees it and another does not.
          discovered.reachedAs = identity.label;
          mapped.push(discovered.route || '/');

          for (const link of this.collectLinks(discovered, entry.depth)) {
            if (!this.visited.has(visitKey(link.url))) queue.push(link);
          }
        }

        if (mapped.length > 0) slotsUsed++;

        this.note(mapped.length === 0
          ? `Mapped the application as ${identity.label} as well and found no screen the `
            + 'primary account had not already reached.'
          : `${plural(mapped.length, 'screen')} ${mapped.length === 1 ? 'was' : 'were'} reached as ${identity.label} and by no other `
            + `account in this run: ${mapped.join(', ')}. Each is recorded with that account `
            + 'against it, because which role can open a screen is part of what the screen is.');

        // Sign out, so an application allowing one session per account lets the next one in.
        await performLogout(page).catch(() => false);
      } catch (error) {
        this.note(`Mapping the application as ${identity.label} failed: `
          + this.masker.maskText(error instanceof Error ? error.message : String(error))
          + '. The rest of the map is unaffected.');
      } finally {
        await session?.close().catch(() => undefined);
      }
    }
  }

  /**
   * The addresses this page offers an account, read from its links alone.
   *
   * Links only, and no capture: the page itself is already in the map from the primary crawl,
   * and re-recording it as a second identity would overwrite a mapped page with another
   * account's view of it. What is wanted here is the difference between two navigations, which
   * is in the hrefs.
   *
   * The same two refusals every other link goes through still apply, for the same reasons: a
   * link whose own words say it changes something is not followed (mapping must not alter the
   * application), and the host and exclusion guard is applied where the address is dequeued.
   */
  /**
   * What this account is shown on the page already open, by name.
   *
   * Hidden and disabled controls are not counted as offered. An application that draws every
   * action and hides the ones you may not use is declaring the restriction just as clearly as
   * one that omits them, and counting them would read it exactly backwards.
   */
  private async recordControlsOffered(page: Page, url: string, label: string): Promise<void> {
    try {
      const shown = await page.$$eval(
        'button, [role="button"], input[type="submit"], input[type="button"], a[href]',
        nodes => nodes
          .filter(node => {
            const element = node as HTMLElement;
            if (element.hasAttribute('disabled')) return false;
            const style = window.getComputedStyle(element);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
            return element.getClientRects().length > 0;
          })
          .map(node => ((node as HTMLElement).getAttribute('aria-label')
            ?? (node.textContent ?? '')).trim().slice(0, 120))
          .filter(name => name.length > 0));
      if (shown.length === 0) return;
      const key = visitKey(url);
      const forThisPage = this.controlsOfferedTo.get(key) ?? new Map<string, string[]>();
      forThisPage.set(label, [...new Set(shown)]);
      this.controlsOfferedTo.set(key, forThisPage);
    } catch {
      // A page that cannot be read for controls is not a reason to abandon it.
    }
  }

  /** The account the primary crawl holds, named the way the extra accounts are. */
  private primaryLabel(): string {
    return this.options.auth.username
      ? `the primary account (${this.options.auth.username})`
      : 'the primary account';
  }

  private async navigationOfferedTo(page: Page, url: string, label: string): Promise<QueueEntry[]> {
    try {
      // The same movement the primary crawl uses for this application. An in-app session is
      // lost by a document load, so for one of those the router is the only way in — and it is
      // also the more faithful reading, because a screen reached through the application's own
      // navigation has passed the application's own guards.
      if (this.inApp) {
        await navigateInApp(page, url, this.options.navigationTimeoutMs);
      } else {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.options.navigationTimeoutMs });
      }
    } catch {
      return [];
    }

    // The named controls this account is shown here, before the links.
    //
    // This is the evidence `authz.readonly` and `authz.vertical` could never get. Both decide
    // whether the application itself declares a function restricted, and both read the screen
    // over HTTP with no browser — which works on server-rendered markup and reads a shell on
    // anything client-rendered. clinic-spa's /schedule answers 244 bytes to a plain GET and
    // draws its Cancel control afterwards, so no fetch of it can say who is offered that
    // control. This page is already open, in a real browser, as this account: the answer is
    // right here and was being thrown away.
    //
    // Recorded for every re-read page, not only pages that turn out to differ, because the
    // interesting case is a screen *both* accounts can open where one of them is shown less.
    await this.recordControlsOffered(page, url, label);

    let anchors: { href: string; name: string }[];
    try {
      anchors = await page.$$eval('a[href]', nodes => nodes.map(node => ({
        href: (node as HTMLAnchorElement).href,
        name: (node.textContent ?? '').trim().slice(0, 120)
      })));
    } catch {
      return [];
    }

    const out: QueueEntry[] = [];
    const seen = new Set<string>();
    for (const anchor of anchors) {
      const normalized = visitKey(anchor.href);
      if (seen.has(normalized) || this.visited.has(normalized)) continue;
      seen.add(normalized);

      if (linkLooksMutating(anchor.name, anchor.href, false)) {
        const shape = routeShapeOf(anchor.href);
        if (!this.stateChangingLinks.has(shape)) {
          this.stateChangingLinks.set(shape, {
            url: anchor.href, foundOnUrl: url,
            ...(anchor.name ? { accessibleName: anchor.name } : {})
          });
        }
        this.mutatingLinksSkipped++;
        continue;
      }

      out.push({
        url: anchor.href,
        depth: 1,
        parentNormalizedUrl: visitKey(url),
        viaAccessibleName: anchor.name
          ? `"${anchor.name}", offered to ${label} and not to the primary account`
          : `a link offered to ${label} and not to the primary account`
      });
    }
    return out;
  }

  /**
   * Asks each mapped address whether it answers a caller with no session.
   *
   * `requiresAuthentication` was decided by `inferRequiresAuthentication`, whose own comment
   * says a page is treated as behind authentication if reaching it required a session — and
   * which established only that the *crawl* held one. Every page in an authenticated crawl
   * came back protected, public pages included.
   *
   * That is not a cosmetic flag. The surface builder reads it to decide which checks a page
   * gets, and `authz.missing` reads it to decide whether an unauthenticated 200 is a leak. On
   * a university registry whose password-reset page is public by design, the scan reported
   * "Protected data is served to an unauthenticated caller" against it: a false positive on a
   * page whose whole purpose is to be reachable by someone who cannot sign in.
   *
   * The probe can only ever clear the flag, never set it. Anything uncertain — a request that
   * threw, no browser to borrow, a redirect away, a body carrying a password field — leaves
   * the page protected, which is the reading that costs a false positive rather than a miss.
   * So this change can remove a wrong finding and cannot introduce one.
   */

  /**
   * The body this application returns for an address no application would route, or null
   * when it refuses one properly.
   *
   * A client-rendered application serves one shell for every address and draws the screen in
   * the browser, so a credential-free `GET /dashboard` comes back 200, at the address asked
   * for, with no password field in the markup — indistinguishable from a page that really is
   * public. Measured on the lab bank: eight private routes, eight identical 598-byte
   * answers, and every one of them cleared.
   *
   * Asking for an address the application cannot be routing settles it. If that comes back
   * 2xx with a body, the application has a catch-all and no credential-free fetch can
   * establish access for any page on it.
   */
  private async whatThisApplicationServesForAnything(
    anonymous: BrowserContext,
    candidates: { url: string }[],
    timeout: number
  ): Promise<string | null> {
    const first = candidates[0];
    if (!first) return null;
    let probe: URL;
    try {
      probe = new URL(ADDRESS_NO_APPLICATION_SERVES, first.url);
    } catch {
      return null;
    }
    try {
      const response = await anonymous.request.get(probe.toString(), { timeout });
      if (response.status() < 200 || response.status() >= 300) return null;
      const body = await response.text();
      return body.trim() === '' ? null : body;
    } catch {
      // A probe that could not be sent proves nothing either way; the per-page requests
      // below are left to speak for themselves.
      return null;
    }
  }

  private async establishWhichPagesNeedASession(authenticated: boolean): Promise<void> {
    if (!authenticated || this.pages.size === 0) return;

    const browser = this.context.browser();
    if (!browser) {
      this.note('Whether each page needs a session could not be established: no browser was '
        + 'available for a request carrying no credentials. Every page stays recorded as '
        + 'needing one, which is the cautious reading.');
      return;
    }

    const timeout = Math.min(this.options.navigationTimeoutMs, 10_000);
    let anonymous: BrowserContext | undefined;
    const open: string[] = [];
    try {
      // A context of its own, so nothing this crawl signed in as can leak into the probe.
      anonymous = await browser.newContext();
      const candidates = [...this.pages.values()]
        .filter(candidate => candidate.requiresAuthentication)
        .slice(0, PAGES_PROBED_FOR_PUBLIC_ACCESS);

      // What this application answers to an address it cannot be routing. When a real
      // page's answer matches it, the answer is a catch-all and says nothing about who may
      // see the page. One request per origin, before any of the real ones.
      const catchAllBody = await this.whatThisApplicationServesForAnything(anonymous, candidates, timeout);
      if (catchAllBody !== null) {
        this.note('This application answers an address it cannot be routing with the same body '
          + 'it answers real addresses with, so a request carrying no credentials cannot show '
          + 'whether a page needs a session. Pages stay recorded as needing one, which is the '
          + 'cautious reading, and the pages that genuinely are public are not separated out.');
        return;
      }

      for (const candidate of candidates) {
        let answered: { status: number; url: string; body: string } | null = null;
        try {
          const response = await anonymous.request.get(candidate.url, { timeout });
          answered = { status: response.status(), url: response.url(), body: await response.text() };
        } catch {
          continue; // Unknown stays protected.
        }

        if (!answersWithoutASession(answered, candidate.url)) continue;
        candidate.requiresAuthentication = false;
        open.push(candidate.route || '/');
      }
    } catch (error) {
      this.note('Whether each page needs a session could not be established: '
        + this.masker.maskText(error instanceof Error ? error.message : String(error))
        + '. Every page stays recorded as needing one.');
    } finally {
      await anonymous?.close().catch(() => undefined);
    }

    if (open.length > 0) {
      this.note(`${plural(open.length, 'page')} answered a caller with no session and are recorded as `
        + `public rather than protected: ${open.slice(0, 12).join(', ')}`
        + `${open.length > 12 ? ', and others' : ''}. A check that reads an unauthenticated `
        + '200 as a leak would otherwise report each of them.');
    }
  }

  /**
   * Visits and records the login page, unauthenticated.
   *
   * Failing here must not fail the run: the page is worth having, but it is not worth
   * losing a whole crawl over, and the sign-in that follows is the part that matters.
   */
  private async captureLoginPage(page: Page): Promise<CrawledPage | null> {
    const loginUrl = this.options.auth.loginUrl;
    if (!loginUrl) return null;

    const guard = isUrlAllowed(loginUrl, {
      allowedHosts: this.options.budget.allowedHosts,
      excludedPathPrefixes: this.options.budget.excludedPathPrefixes,
      allowPrivateNetworks: this.options.budget.allowPrivateNetworks
    });
    if (!guard.allowed) {
      this.note(`Did not map the sign-in page: ${guard.reason}`);
      return null;
    }

    const robots = await this.robots?.allows(loginUrl);
    if (robots && !robots.allowed) {
      // Signing in still goes ahead. robots.txt governs what a crawler may retrieve on its
      // own account, and the authenticator navigates to the login page because a person
      // with an account told it to; what it must not do is add the page to the map as a
      // crawl result.
      this.note(`Did not map the sign-in page: ${robots.reason}`);
      return null;
    }

    try {
      const normalized = visitKey(loginUrl);
      this.visited.add(normalized);
      this.routeShapeCounts.set(routeShapeOf(loginUrl), 1);
      const captured = await this.visit(page, { url: loginUrl, depth: 0 }, false);
      if (captured) this.note(`Mapped the sign-in page before signing in (${captured.elements.length} elements).`);
      return captured;
    } catch (error) {
      this.note(`Could not map the sign-in page: ${this.masker.maskText(String(error))}`);
      return null;
    }
  }

  private isLoginPage(url: string): boolean {
    const login = this.options.auth.loginUrl;
    if (!login) return false;
    try { return normalizeUrl(url) === normalizeUrl(login); } catch { return false; }
  }

  /** Back to a page: from inside the application when a load would sign it out. */
  private async reopen(page: Page, url: string): Promise<void> {
    if (this.inApp) {
      await navigateInApp(page, url, this.options.navigationTimeoutMs).catch(() => undefined);
    } else {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.options.navigationTimeoutMs }).catch(() => undefined);
    }
  }

  /**
   * Puts a page back to its starting state without loading it: away to another page of
   * the application and back, which makes a single-page application build it afresh.
   */
  private async resetInApp(page: Page, url: string): Promise<void> {
    const elsewhere = this.landingUrl && normalizeUrl(this.landingUrl) !== normalizeUrl(url)
      ? this.landingUrl
      : [...this.pages.values()].map(p => p.url).find(other => normalizeUrl(other) !== normalizeUrl(url));
    if (elsewhere) await navigateInApp(page, elsewhere, this.options.navigationTimeoutMs).catch(() => undefined);
    await navigateInApp(page, url, this.options.navigationTimeoutMs).catch(() => undefined);
  }

  private async authenticate(page: Page): Promise<LoginResult> {
    this.note('Signing in to the application under test.');
    const loginOptions = { navigationTimeoutMs: this.options.navigationTimeoutMs, actionTimeoutMs: this.options.navigationTimeoutMs };
    const key = this.options.auth.strategy === 'formLogin' ? sessionKey(this.options.auth) : undefined;
    const exclusive = key ? sessionGate.isSingle(key) : false;
    if (key && !this.leaveSession) this.leaveSession = await sessionGate.enter(key);
    let result = await performLogin(page, this.options.auth, loginOptions);
    if (key && !result.succeeded && CONCURRENT_SESSION.test(result.message) && !exclusive) {
      this.note('The application refused a second session for this account; waiting for its other sessions to end, then signing in again.');
      this.leaveSession = await sessionGate.becomeExclusive(key, this.leaveSession ?? (() => undefined));
      result = await performLogin(page, this.options.auth, loginOptions);
    }
    this.note(result.succeeded ? 'Signed in successfully.' : `Sign-in failed: ${this.masker.maskText(result.message)}`);
    this.actionsUsed += result.actionsUsed;
    return result;
  }

  private async visit(page: Page, entry: QueueEntry, authenticated: boolean): Promise<CrawledPage | null> {
    let loadingAtArrival: string[] = [];
    await this.waitForCrawlDelay(entry.url);

    const started = Date.now();
    let httpStatus: number | undefined;
    let documentContentType: string | undefined;
    let documentBody: string | undefined;
    let documentRequiresAuth = false;

    try {
      this.lastNavigationAt = started;
      if (this.inApp && authenticated) {
        await navigateInApp(page, entry.url, this.options.navigationTimeoutMs);
        httpStatus = undefined;
      } else {
        const response = await page.goto(entry.url, {
          waitUntil: 'domcontentloaded',
          timeout: this.options.navigationTimeoutMs
        });
        httpStatus = response?.status();
        documentContentType = response?.headers()['content-type'];
        loadingAtArrival = await visibleLoadingIndicators(page).catch(() => []);
        if (response && (isJsonContentType(documentContentType) || !isScreenContentType(documentContentType))) {
          documentBody = await response.text().catch(() => undefined);
          // Whether this request carried a session, read from the request itself rather
          // than assumed. allHeaders() includes what the browser adds at the network layer
          // — the cookie, and the Authorization header a token sign-in set on the context —
          // which request.headers() does not. It decides whether the surface treats the
          // endpoint as authenticated, and an authenticated endpoint taking an identifier
          // is the shape that implies the object-authorization check.
          const sent = await response.request().allHeaders().catch(() => ({} as Record<string, string>));
          documentRequiresAuth = Boolean(sent['authorization'] || sent['cookie']);
        }
      }
      this.actionsUsed++;

      // Single-page applications finish rendering after DOMContentLoaded; a short network
      // settle catches the content without waiting on long-poll connections that never idle.
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
    } catch (error) {
      // A link that serves a file rather than a page is not a failure. Playwright reports
      // it by throwing "Download is starting", which went into the exploration log as
      // "Could not load ...", so every CSV or PDF export on a page read as a broken link.
      const raw = error instanceof Error ? error.message : String(error);
      const download = /download is starting/i.test(raw);
      this.note(download
        ? `Did not open ${entry.url}: it serves a file download, not a page.`
        : `Could not load ${entry.url}: ${this.masker.maskText(tidyForLog(raw))}`);
      this.passOver(visitKey(entry.url), download ? 'it serves a file download, not a page'
        : `it could not be loaded (${this.masker.maskText(tidyForLog(raw)).slice(0, 120)})`);
      return null;
    }

    const capture = await page.evaluate(extractPage, 400) as RawPageCapture;
    const loadTimeMs = Date.now() - started;
    const normalized = visitKey(capture.url);

    // A redirect may have landed us somewhere already mapped (typically the login page).
    if (normalized !== visitKey(entry.url)) this.answeredAt.set(visitKey(entry.url), normalized);
    if (normalized !== visitKey(entry.url) && this.pages.has(normalized)) {
      this.visited.add(normalized);
      this.passOver(visitKey(entry.url), this.isLoginPage(capture.url)
        ? 'it answered with the sign-in page' : `it redirected to ${safeRoute(capture.url)}, which was already mapped`);
      // Landing on the sign-in page while signed in means the session ended, and every
      // address after it lands there too. Dropped silently, a crawl that lost its session
      // two seconds in reported two pages as though the application had two.
      if (authenticated && this.signedIn && this.isLoginPage(capture.url)) this.landedOnSignIn.push(safeRoute(entry.url));
      return null;
    }

    // Mark where we actually landed, not only what we asked for. The queue loop records
    // entry.url, so a redirect left the landing URL unvisited: the base URL redirecting to
    // /dashboard mapped that page, then the explicit /dashboard link in the navigation
    // mapped it again 650ms later — a duplicate line in the exploration log and a page
    // spent from the budget for nothing.
    this.visited.add(normalized);

    // A URL this crawler invented, which the application says is not there, is not a page.
    //
    // `entry.apiInstanceId` is set only for an address the crawler built itself, by appending
    // an identifier it read out of a collection. A 404 is the application answering that the
    // guess was wrong. `readJsonDocument` already refuses to record such a URL as an
    // *endpoint*, and says so in the exploration log — "it is recorded as an endpoint rather
    // than a page" — but the page record below was written unconditionally, so the same dead
    // guess was filed as a page anyway and the note was false.
    //
    // Measured on the demo bank: 14 of 25 discovered pages were `/api/...` documents and 11
    // of those answered 404, among them three `/api/dashboard/{id}` addresses the application
    // has never had. Those three were classified `dashboard`, on the word in the URL, so the
    // page list carried three dashboards that do not exist, each getting a full page suite.
    //
    // The distinction is whose idea the URL was, not the status. A 404 on a URL the
    // application itself linked to is a dead link: a real finding, which stays a page so the
    // report can say the link is broken.
    if (entry.apiInstanceId !== undefined && httpStatus === 404) {
      this.note(`${safeRoute(capture.url)} answered 404, so the identifier read from its `
        + 'collection does not address a record this way. Nothing is recorded: an address '
        + 'this crawler invented and the application denies is neither a page nor an endpoint.');
      return null;
    }

    const screenshotKey = await this.captureScreenshot(page, normalized);
    const domKey = await this.captureDom(page, normalized);
    await this.noteUnsupportedSurfaces(page, capture.url);
    const states = await readPageStates(page, httpStatus, loadingAtArrival);
    const accessibilityKey = await this.captureAccessibilityTree(page, normalized);
    // The controls this account is shown here, read the same way the extra-account pass reads
    // them. Before `captureForms`, which probes and therefore changes the page's controls.
    //
    // Recorded for the primary account too, and that is the point: the comparison that decides
    // whether the application restricts a control has to be between two readings taken the same
    // way, in the same kind of browser, with the same notion of "shown". Comparing a browser
    // against a raw fetch is what `authz.readonly` was reduced to doing, and on a client-rendered
    // application it could only ever answer "neither copy names it".
    if (authenticated) await this.recordControlsOffered(page, normalized, this.primaryLabel());

    // After the screenshot and DOM, because probing changes the page's controls.
    const forms = await this.captureForms(page);

    const discovered: CrawledPage = {
      url: capture.url,
      normalizedUrl: normalized,
      route: safeRoute(capture.url),
      title: capture.title,
      // What the response was decides this, ahead of any guess from the URL or the text.
      // `/api/dashboard/{id}` is not a dashboard because "dashboard" appears in its path.
      // A response that is not HTML is not a screen either, whatever the browser draws for
      // it: a plain-text statement download was designed as a page, and its accessibility
      // test failed on "Documents must have a <title>" and "<html> must have a lang
      // attribute" — about the wrapper Chromium puts round a text file, filed as the
      // application's fault.
      // Only a successful one, though: an error answered in plain text — "Not Found" is how
      // several frameworks say it — is the application's reply to a link it published, and a
      // broken link has to stay on the page list for the report to be able to name it.
      kind: isJsonContentType(documentContentType) || isFileServed(documentContentType, httpStatus)
        ? 'document' : classifyPage(capture),
      depth: entry.depth,
      parentNormalizedUrl: entry.parentNormalizedUrl,
      requiresAuthentication: inferRequiresAuthentication(capture, authenticated),
      httpStatus,
      loadTimeMs,
      ...(states.length > 0 ? { states } : {}),
      consoleErrorCount: 0,
      visibleTextExcerpt: this.masker.maskText(capture.visibleTextExcerpt),
      screenshotKey,
      domKey,
      accessibilityKey,
      elements: capture.elements.map(element => this.toDiscoveredElement(element, capture.elements)),
      forms,
      links: capture.links,
      navHrefs: capture.elements
        .filter(element => element.inNav && element.attributes['href'])
        .map(element => element.attributes['href']!),
      apiInstanceCandidates: this.readJsonDocument(
        capture.url, httpStatus, documentContentType, documentBody, entry.apiInstanceId,
        documentRequiresAuth, entry.parentNormalizedUrl),
      rowCellsByHref: Object.fromEntries(capture.elements
        .filter(element => element.attributes['href'] && element.rowCells)
        .map(element => [element.attributes['href']!, element.rowCells!]))
    };

    // A machine-readable response is not a page, and the page list is the map of the
    // application's screens.
    //
    // `readJsonDocument` above has already recorded this address on the API surface, where
    // the contract checks and the security scan look for it, and said so in the exploration
    // log: "it is recorded as an endpoint rather than a page". Writing the page record as
    // well made that note false and put JSON bodies in the screen map, where the page
    // designer then asked whether their colours carried meaning and whether they laid out at
    // tablet width.
    //
    // It is deliberately not enough to mark the kind and leave it in the list. Marking alone
    // would let the precision measurement exclude documents from its comparison — and the
    // eleven invented addresses this run used to carry answered 404 *with JSON bodies*, so
    // they would have been excluded too and the measurement would have passed with the
    // defect in place. A document that is not in the page list cannot be missed that way.
    //
    // `discovered` is still returned, because the queue loop reads the links and the record
    // addresses this document names, and that derivation is the only route an application
    // with no server-rendered markup has to its own record endpoints.
    const isDocument = discovered.kind === 'document';

    if (!isDocument) {
      this.pages.set(normalized, discovered);

      if (entry.parentNormalizedUrl && entry.parentNormalizedUrl !== normalized) {
        this.transitions.push({
          fromNormalizedUrl: entry.parentNormalizedUrl,
          toNormalizedUrl: normalized,
          action: 'click',
          triggerAccessibleName: entry.viaAccessibleName
        });
      }
    }

    const formSummary = forms.length === 0 ? '' : `, ${plural(forms.length, 'form')} with ${plural(forms.reduce((n, f) => n + f.fields.length, 0), 'field')}`;
    this.note(`Mapped ${discovered.route || '/'} — ${discovered.elements.length} elements, ${capture.links.length} links${formSummary}, kind=${discovered.kind}`);
    return discovered;
  }


  /**
   * Reads every form on the page and what its answers change.
   *
   * Probing has its own per-page limit rather than drawing on the crawl's action budget:
   * it is bounded by the number of controls on one page, and a page with a long form would
   * otherwise spend the budget that reaches the rest of the application. A form that could
   * not be read is reported and skipped, never allowed to fail the page.
   */
  private async captureForms(page: Page): Promise<DiscoveredForm[]> {
    let raw: RawForm[];
    try {
      raw = await page.evaluate(extractForms, 300) as RawForm[];
    } catch (error) {
      this.note(`Could not read the forms on ${page.url()}: ${this.masker.maskText(tidyForLog(String(error)))}`);
      return [];
    }

    const forms: DiscoveredForm[] = [];
    let remaining = MAX_PROBE_INTERACTIONS_PER_PAGE;
    for (const form of raw) {
      const masked: RawForm = {
        ...form,
        fields: form.fields.map(field => ({
          ...field,
          defaultValue: field.defaultValue === null ? null : this.masker.maskText(field.defaultValue)
        })),
        hiddenFieldValues: form.hiddenFieldValues === undefined ? undefined : Object.fromEntries(
          Object.entries(form.hiddenFieldValues).map(([name, value]) => [name, this.masker.maskText(value)]))
      };
      if (remaining <= 0) {
        forms.push({ ...masked, dependencies: [], probeNote: 'Not probed: the per-page probing limit was reached.' });
        continue;
      }
      // A form whose fields are all hidden at load lives behind something — usually a
      // dialog. Find what opens it, so tests can open it too; probe it open.
      let hiddenAtLoad = false;
      let opener: FormOpener | undefined;
      if (form.fields.length > 0 && !form.isMultiStep && !(await formIsVisible(page, form))) {
        hiddenAtLoad = true;
        const found = await findOpener(page, form, this.inApp ? (p, url) => this.resetInApp(p, url) : undefined).catch(() => ({ opener: undefined, stoppedBecause: undefined }));
        opener = found.opener;
        remaining -= MAX_PROBE_INTERACTIONS_PER_PAGE / 6;
        if (!opener) {
          this.note(`The form ${form.key} on ${page.url()} is hidden when the page loads and nothing on the page was found to open it${found.stoppedBecause ? ` (${found.stoppedBecause})` : ''}.`);
          forms.push({ ...masked, dependencies: [], hiddenAtLoad, opener: null, probeNote: 'Hidden when the page loads; no control that opens it was found.' });
          continue;
        }
      }
      const open = async () => {
        if (!opener) return;
        const settling = await watchSettling(page);
        await buildLocator(page, opener.locator).first().click({ timeout: 2000 }).catch(() => undefined);
        await settling.wait({ atLeastMs: 300 });
      };
      let current = masked;
      if (opener) {
        // Read the form again with it open: which fields show is what a user sees once it
        // is open, not the all-hidden state of the closed dialog, which would make every
        // field look conditional.
        await open();
        const reopened = (await page.evaluate(extractForms, 300).catch(() => [] as RawForm[]) as RawForm[])
          .find(f => f.domIndex === form.domIndex && f.key === form.key);
        if (reopened) current = { ...masked, fields: masked.fields.map(field => ({ ...field, visible: reopened.fields.find(r => r.key === field.key)?.visible ?? field.visible })),
          buttons: masked.buttons.map(button => ({ ...button, visible: reopened.buttons.find(r => r.label === button.label)?.visible ?? button.visible })) };
      }
      try {
        const probe = await probeForm(page, current, remaining, open, this.inApp ? (p, url) => this.resetInApp(p, url) : undefined);
        remaining -= probe.interactions;
        if (probe.stoppedBecause) this.note(`Stopped probing ${form.key} on ${page.url()}: ${probe.stoppedBecause}.`);
        forms.push({ ...current, dependencies: probe.dependencies, probeNote: probe.stoppedBecause, hiddenAtLoad, opener: opener ?? null });
      } catch (error) {
        forms.push({ ...masked, dependencies: [], probeNote: `Probe failed: ${tidyForLog(String(error))}` });
      }
    }
    return forms;
  }

  /**
   * Turns one entry from the owner's route list into an absolute URL.
   *
   * Accepts a path or a whole URL, because people write both and refusing one of them
   * teaches nothing. Anything that will not resolve is reported rather than dropped: a
   * route somebody listed and that was silently ignored is worse than one that errors,
   * since the crawl afterwards looks complete.
   */
  private resolveSeed(seed: string): string | null {
    const trimmed = seed.trim();
    if (trimmed.length === 0) return null;

    try {
      return new URL(trimmed, this.options.baseUrl).toString();
    } catch {
      this.note(`Ignored "${trimmed}" from your route list: it is not a URL or a path.`);
      return null;
    }
  }

  /**
   * Reads the application's own sitemap for routes nothing links to.
   *
   * A plain GET of a file the application publishes about itself, through the same browser
   * context so it carries the session. Index sitemaps are followed one level, which covers
   * the common shape without turning a crawl into a sitemap crawl.
   *
   * Failure is silent by design beyond a log line: most applications have no sitemap, and
   * saying so on every run would train people to ignore the exploration log.
   */
  private async readSitemap(page: Page): Promise<string[]> {
    const candidates = ['/sitemap.xml', '/sitemap_index.xml'];
    const found = new Set<string>();

    for (const candidate of candidates) {
      if (found.size >= MAX_SITEMAP_URLS) break;

      let xml: string;
      try {
        const url = new URL(candidate, this.options.baseUrl).toString();
        const response = await page.request.get(url, { timeout: 10_000 });
        if (!response.ok()) continue;
        xml = await response.text();
      } catch {
        continue;
      }

      // Deliberately a regex and not an XML parser. The only thing wanted is the <loc>
      // values, the worker has no XML dependency, and a malformed sitemap should yield
      // whatever it does contain rather than throwing the crawl away.
      const locations = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map(m => m[1]!);

      for (const location of locations) {
        if (found.size >= MAX_SITEMAP_URLS) break;

        // An index sitemap lists sitemaps. One level deep only.
        if (/sitemap.*\.xml$/i.test(location) && !candidates.includes(location)) {
          try {
            const nested = await page.request.get(location, { timeout: 10_000 });
            if (!nested.ok()) continue;
            const nestedXml = await nested.text();
            for (const inner of [...nestedXml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)]) {
              if (found.size >= MAX_SITEMAP_URLS) break;
              if (!/\.xml$/i.test(inner[1]!)) found.add(inner[1]!);
            }
          } catch {
            // A nested sitemap that will not load costs us its entries, nothing more.
          }
          continue;
        }

        found.add(location);
      }
    }

    if (found.size > 0) {
      this.note(`Read ${found.size} URL(s) from the sitemap.`);
    }

    return [...found];
  }

  /**
   * Finds pages that nothing links to, by clicking the controls that lead to them.
   *
   * An admin application whose sidebar is buttons calling a client-side router has no
   * anchor for the crawler to follow, so link-only discovery saw the landing page and
   * stopped. This presses the controls that look like they navigate and records wherever
   * the URL ends up.
   *
   * What it will press is decided by {@link decide}, outside the browser, and is cautious
   * by default: anything shaped like a state change is skipped unless the application
   * explicitly permits it. The reasons are written to the exploration log, because a page
   * that was not explored is worth as much to a reader as one that was.
   *
   * After every click the crawler returns to the page it started from. A click that opens
   * a modal, or does nothing at all, must not leave the next candidate being judged
   * against a page that is no longer there.
   */
  private async probeInteractions(
    page: Page, entry: QueueEntry, discovered: CrawledPage
  ): Promise<QueueEntry[]> {
    const mode = this.options.budget.interactionMode;

    if (mode === 'links') {
      // Still look, so the run can report what it chose not to do. A crawl that found one
      // page because clicking is off is indistinguishable from an application with one
      // page, and the second reading is the one people take.
      try {
        const candidates = await page.evaluate(
          collectClickCandidates, MAX_CLICK_CANDIDATES) as RawClickCandidate[];
        this.navigationNotFollowed += candidates.filter(c =>
          decide(c, 'navigation', false).click).length;
      } catch {
        // Counting is advisory; failing to count must not fail the crawl.
      }
      return [];
    }

    const found: QueueEntry[] = [];
    const startUrl = page.url();

    let candidates: RawClickCandidate[];
    try {
      candidates = await page.evaluate(collectClickCandidates, MAX_CLICK_CANDIDATES) as RawClickCandidate[];
    } catch (error) {
      this.note(`Could not look for clickable navigation on ${discovered.route || '/'}: `
        + this.masker.maskText(tidyForLog(error instanceof Error ? error.message : String(error))));
      return [];
    }

    let skipped = 0;

    for (const candidate of candidates) {
      if (this.actionsUsed >= this.options.budget.maxActions) {
        this.note('Stopped looking for clickable navigation: the action budget was reached.');
        break;
      }

      const decision = decide(candidate, mode, this.options.budget.allowStateChangingClicks);
      if (!decision.click) {
        // Only the interesting refusals are logged. "It is an ordinary link" would be
        // every anchor on the page and would bury the ones that matter.
        //
        // A control whose own label reads as mutating is always interesting, whatever the
        // reason it was refused, because it is the control the application's state-changing
        // setting is *about*. Logged on the label rather than only on the reason: clinic-spa's
        // cancel button was refused for being a non-navigation control in navigation mode,
        // which is not one of the two reasons below, so a run with state-changing clicks
        // authorised recorded "skipped 1 control(s)" and nothing else. Someone who turns that
        // setting on and sees nothing happen deserves to be told which setting stopped it.
        if (decision.reason.includes('changes data') || decision.reason.includes('form')
            || looksMutating(candidate.accessibleName)) {
          this.note(`Did not click "${candidate.accessibleName || candidate.tagName}" on `
            + `${discovered.route || '/'}: ${decision.reason}.`);
        }
        skipped++;
        continue;
      }

      try {
        const locator = page.locator(candidate.selector).first();
        if (await locator.count() === 0) continue;

        // A GET form with required controls refuses to submit until they hold something, so
        // the click does nothing at all: no navigation, no error, nothing to record. The
        // wizard step this exists to reach is exactly that shape.
        // The form this press submits, and whether it says it is one step of a flow. A POST
        // step is filled and pressed only where the application's state-changing setting
        // authorises it: a journey that saves each page and redirects to the next is otherwise
        // a single screen, because the browser will not send an empty required field.
        const pressedForm = candidate.formDomIndex >= 0 && candidate.type === 'submit'
          ? discovered.forms?.find(form => form.domIndex === candidate.formDomIndex)
          : undefined;
        const postStep = Boolean(pressedForm && candidate.formMethod === 'post'
          && this.options.budget.allowStateChangingClicks
          && declaresStep(pressedForm, discovered.url, 'post-redirect'));
        if (submitsGetForm(candidate) || postStep) {
          // Evaluated against the located element rather than a selector string: the
          // candidate's selector is Playwright's own dialect when the control has no id or
          // test id, and the page cannot parse it.
          const filled = await locator.evaluate(fillRequiredControlsOfGetForm, { allowPost: postStep })
            .catch((error: unknown) => {
              this.note(`Could not fill the GET form at ${discovered.route || '/'} before pressing `
                + `"${candidate.accessibleName || candidate.tagName}": `
                + `${this.masker.maskText(tidyForLog(error instanceof Error ? error.message : String(error)))}. `
                + 'The submission will not have been made, so whatever that control leads to is unmapped.');
              return [] as string[];
            });
          if (filled.length > 0) {
            this.note(`Filled ${plural(filled.length, 'required field')} on the ${postStep ? 'POST step' : 'GET form'} at `
              + `${discovered.route || '/'} (${filled.join(', ')}) so that "`
              + `${candidate.accessibleName || candidate.tagName}" could submit. `
              + (postStep
                ? 'The form declares itself one step of a flow and state-changing interaction is authorised for '
                  + 'this application, so this submission may have stored what was typed. '
                : 'A GET submits nothing the application stores, and this is recorded because ')
              + (postStep ? 'It is recorded because ' : '')
              + 'a crawl that typed into an application has to say so.');
          }
        }

        // Which addresses this press is followed by.
        //
        // The two halves of one authorization fact — the control a screen offers, and the
        // request behind it — were recorded in different places and never joined. On a
        // client-rendered application the endpoint appears nowhere in the markup: the Cancel
        // button on clinic-spa's schedule carries a JavaScript handler and no action, so a
        // check reading the screen cannot say which address it is for, and a check reading the
        // endpoint cannot say who is shown the control. Taken together they are the whole
        // claim, which is why this is worth a set difference.
        //
        // A difference and not a listener, deliberately: `recordApiCall` already keys every
        // call it sees, so what is new after the press is what the press revealed. Calls
        // already seen are not re-attributed, because an application that fetches the same
        // address on every render would otherwise have that address attributed to whichever
        // control happened to be pressed first.
        const addressesBefore = new Set(this.apiEndpoints.keys());
        // FUN-008: whether the press did anything a person could see or a server could
        // receive. Watched four ways at once: a request, a change to the document, a dialog,
        // and a new tab. A navigation is read from the address afterwards.
        let effects = 0;
        const sawEffect = () => { effects++; };
        // Whether the press was a POST the server answered with a redirect: the
        // save-and-continue shape, where the next step is the page redirected to. 307 and 308
        // repeat the POST, so what they land on is a POST answer and is not counted.
        let postRedirected = false;
        const sawNavigation = (response: { status(): number; request(): { method(): string; isNavigationRequest(): boolean; frame(): unknown } }) => {
          const request = response.request();
          if (request.isNavigationRequest() && request.frame() === page.mainFrame()
            && request.method() === 'POST' && [301, 302, 303].includes(response.status())) postRedirected = true;
        };
        page.on('response', sawNavigation);
        const sawDialog = (dialog: { dismiss(): Promise<void> }) => { effects++; void dialog.dismiss().catch(() => undefined); };
        page.on('request', sawEffect);
        page.on('dialog', sawDialog);
        page.context().on('page', sawEffect);
        const watching = await page.evaluate(startWatchingTheDocument).catch(() => false);
        this.actionsUsed++;
        try {
          await locator.click({ timeout: 5000, noWaitAfter: true });
          // Long enough for a client-side route change to land, short enough that a page
          // of inert buttons does not cost the whole crawl.
          await page.waitForTimeout(400);
          await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined);
        } finally {
          page.off('request', sawEffect);
          page.off('response', sawNavigation);
          page.off('dialog', sawDialog);
          page.context().off('page', sawEffect);
        }
        if (watching && visitKey(page.url()) === visitKey(startUrl) && effects === 0) {
          const changes = await page.evaluate(stopWatchingTheDocument).catch(() => -1);
          // A submit the browser held back because the form is not filled in is the browser
          // working, not a dead control.
          const refusedByItsForm = await locator.evaluate(el => {
            const form = (el as HTMLButtonElement).form;
            return Boolean(form && !form.noValidate && !form.checkValidity());
          }).catch(() => true);
          if (changes === 0 && !refusedByItsForm) {
            this.possiblyDeadControls.push(`"${candidate.accessibleName || candidate.tagName}" on ${discovered.route || '/'}`);
          }
        }

        // A control with no accessible name is not attributed: the name is the whole signature,
        // and "the unnamed control" cannot be looked for as another account.
        for (const [key, endpoint] of candidate.accessibleName ? this.apiEndpoints : []) {
          if (addressesBefore.has(key) || endpoint.triggeredByControl) continue;
          endpoint.triggeredByControl = {
            accessibleName: candidate.accessibleName,
            onNormalizedUrl: discovered.normalizedUrl
          };
          this.note(`Pressing "${candidate.accessibleName || candidate.tagName}" on `
            + `${discovered.route || '/'} was followed by ${key}, so that control and that `
            + 'address are recorded as two halves of one fact. Which accounts are shown the '
            + 'control is what decides whether the application restricts it.');
        }

        const after = page.url();
        let continuesAFlow = false;
        if (visitKey(after) !== visitKey(startUrl)) {
          // Where submitting this form goes, recorded against the form itself.
          //
          // A wizard spread across addresses advances by submitting the step's own form, and
          // this is the only moment the crawl can see that: the form's action and hidden
          // fields say where the request is sent, not where the application puts the user.
          // Attributed by the form's position among the page's forms, which the click
          // candidate and the form extractor compute the same way.
          //
          // Recorded whether or not the address is new, because the second step of a wizard
          // is often a page the crawl has already mapped, and the join matters either way.
          const submitted = candidate.formDomIndex >= 0
            ? discovered.forms?.find(form => form.domIndex === candidate.formDomIndex)
            : undefined;
          // A GET submission, or a POST step the server answered with a redirect. A POST
          // answered in place is rendered at the address it posted to, which is not the page a
          // GET of that address serves, and recording it as a step closed the bank's payment
          // flow into a cycle (defect 235) — which is why the redirect is required, not assumed.
          const by = submitsGetForm(candidate) ? 'get' as const
            : postStep && postRedirected ? 'post-redirect' as const : undefined;
          if (submitted && by && !submitted.submittingLedTo) {
            submitted.submittingLedTo = after;
            submitted.submittingLedToBy = by;
            this.note(`Submitting the ${submitted.name || 'form'} at ${discovered.route || '/'} `
              + `led to ${after}${by === 'post-redirect' ? ' (the server answered the POST with a redirect)' : ''}, `
              + 'so a test of that page can be reached by filling this one.');
          }
          if (submitted && by && declaresStep(submitted, discovered.url, by)) continuesAFlow = true;
        }
        if (visitKey(after) !== visitKey(startUrl) && !this.visited.has(visitKey(after))) {
          found.push({
            url: after,
            // The next step of a flow is not a level deeper into the application: it is the
            // same task carried on. Counted as depth, the default of three stopped every journey
            // at its third page, and the bound of ten at its tenth. The flow is bounded instead
            // by the per-shape allowance and the page budget, and named pages by the budget.
            depth: continuesAFlow ? entry.depth : entry.depth + 1,
            parentNormalizedUrl: discovered.normalizedUrl,
            viaAccessibleName: candidate.accessibleName || undefined,
            reachedBySubmitting: candidate.formDomIndex >= 0 && candidate.type === 'submit'
          });
          this.note(`Found ${after} by clicking "${candidate.accessibleName || candidate.tagName}".`);
        }
      } catch {
        // A control that will not take a click is not a failure of the crawl. It may have
        // been re-rendered out from under us, which on a live application is ordinary.
      }

      // Back to where we started, whatever the click did.
      if (visitKey(page.url()) !== visitKey(startUrl)) {
        await this.reopen(page, startUrl);
        await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined);
      } else {
        // Same URL, but a modal or a menu may now be open. Escape closes most of them and
        // costs nothing when there is nothing to close.
        await page.keyboard.press('Escape').catch(() => undefined);
      }
    }

    if (found.length > 0 || skipped > 0) {
      this.note(`Clicked through ${discovered.route || '/'}: found ${plural(found.length, 'page')} `
        + `no link pointed at, skipped ${plural(skipped, 'control')}.`);
    }

    return found;
  }

  /**
   * TSC-001: record what this page holds that discovery cannot read. After the screenshot and
   * DOM, because scrolling a list that loads on scroll changes both. Never fails the page: a
   * reading that throws leaves the page mapped and says nothing about it.
   */
  private async noteUnsupportedSurfaces(page: Page, url: string): Promise<void> {
    const route = safeRoute(url);
    const add = (kind: string, items: number) => {
      if (items <= 0) return;
      const entry = this.unsupported.get(kind) ?? { pages: new Set<string>(), items: 0 };
      entry.pages.add(route); entry.items += items;
      this.unsupported.set(kind, entry);
    };
    try {
      const reading = await page.evaluate(readUnsupportedSurfaces);
      add('shadow DOM', reading.shadowControls);
      add('canvas', reading.canvases);
      add('frames', reading.frames);
      const shape = routeShapeOf(url);
      if (this.scrollChecked.has(shape)) return;
      this.scrollChecked.add(shape);
      const before = await page.evaluate(readScrollExtent);
      // A page too short to scroll cannot load on scroll; this only saves the wait.
      if (before.height < before.viewport * 1.5) return;
      // More content: the document taller *and* at least five new elements, because an image
      // finishing its load makes it taller without adding anything.
      const grows = (timeout: number) => page.waitForFunction(
        ([height, elements]) => (document.scrollingElement ?? document.documentElement).scrollHeight > height
          && document.getElementsByTagName('*').length - elements >= 5,
        [before.height, before.elements] as const, { timeout }).then(() => true, () => false);
      // The control: a page that grows while nobody scrolls (a live feed, a ticker) would read
      // as loading on scroll. Growth without the scroll says nothing about scrolling.
      if (await grows(400)) return;
      await page.evaluate(() => window.scrollTo(0, (document.scrollingElement ?? document.documentElement).scrollHeight));
      if (await grows(1200)) add('infinite scroll', 1);
      await page.evaluate(() => window.scrollTo(0, 0));
    } catch { /* the page stays mapped; this reading is best effort */ }
  }

  /** The limits recorded for content discovery could not read, one per kind. */
  private unsupportedSurfaceLimits(): DiscoveryLimit[] {
    const what: Record<string, (items: number) => string> = {
      'shadow DOM': n => `${plural(n, 'control')} inside shadow roots, which discovery does not read, so they are not mapped or tested`,
      'canvas': n => `${plural(n, 'canvas', 'canvases')} drawn on the page, whose content is pixels discovery cannot read, so nothing drawn there is checked`,
      'frames': n => `${plural(n, 'frame')} whose content discovery does not read, so the controls and text inside are not mapped or tested`,
      'infinite scroll': () => 'a list that loads more as it is scrolled, mapped only as far as it had loaded when the page settled'
    };
    return [...this.unsupported.entries()].map(([kind, { pages, items }]) => ({
      kind: 'unsupported-surface' as const, subject: kind, count: pages.size,
      examples: [...pages].slice(0, 10), reason: what[kind]!(items)
    }));
  }

  /** TSC-054: pages mapped per route shape. 0 (or anything not a positive number) maps every page. */
  private perShapeCap(): number {
    const cap = this.options.budget.maxInstancesPerRouteShape;
    return typeof cap === 'number' && cap > 0 ? cap : Number.POSITIVE_INFINITY;
  }

  private addSeedSource(url: string, source: string): void {
    const key = visitKey(url);
    if (!this.seedSources.has(key)) this.seedSources.set(key, new Set());
    this.seedSources.get(key)!.add(source);
  }

  /** Every address some other mapped page links to or was clicked through to. */
  private linkedAddresses(): Set<string> {
    const linked = new Set<string>();
    for (const page of this.pages.values()) {
      const self = visitKey(page.url);
      for (const href of page.links) { const key = visitKey(href); if (key !== self) linked.add(key); }
    }
    for (const t of this.transitions) if (t.fromNormalizedUrl !== t.toNormalizedUrl) linked.add(visitKey(t.toNormalizedUrl));
    return linked;
  }

  /**
   * TSC-048: which sources found a page. A page only a list names, and no page links to, is an
   * orphan a user cannot navigate to; a page only links found, when a sitemap was read, is one
   * the sitemap forgot. The ingest flags both.
   */
  private foundBy(page: DiscoveredPage, linked: Set<string>): string[] {
    const key = visitKey(page.url);
    const sources: string[] = [];
    if (key === visitKey(this.options.baseUrl)) sources.push('start address');
    if (linked.has(key)) sources.push('links');
    for (const s of this.seedSources.get(key) ?? []) sources.push(s);
    if (page.reachedAs) sources.push('another account');
    return sources;
  }

  private collectLinks(page: CrawledPage, depth: number): QueueEntry[] {
    const links = page.links;
    const out: QueueEntry[] = [];
    const seen = new Set<string>();

    for (const href of links) {
      const normalized = visitKey(href);
      if (seen.has(normalized) || this.visited.has(normalized)) continue;
      seen.add(normalized);

      const anchor = page.elements.find(e => e.kind === 'link' && e.attributes['href'] && href.endsWith(e.attributes['href']!));
      const name = anchor?.accessibleName ?? '';
      const inNav = page.navHrefs.some(nav => href.endsWith(nav) || nav.endsWith(href));

      // A link that says it changes something is not followed, and the crawl says so.
      // Mapping an application must not alter it: a run against a permit register
      // approved every permit in it through links exactly like this one.
      // A link whose own words say it changes something.
      //
      // Recorded whether or not it is followed, which it was not before: the record lived
      // inside the refusal, so turning state-changing interaction *on* made the crawl
      // forget these links entirely. The attack surface reads them to decide what to
      // probe, so the two settings cancelled each other out — refuse and the address is
      // known but the scan may not touch it, allow and the scan may touch it but the
      // address is no longer known. The fact and the refusal are separate things.
      //
      // Keyed by route shape: a register with a thousand rows offers a thousand approve
      // links, and a reader needs to know the shape exists, once.
      if (linkLooksMutating(name, href, inNav)) {
        const shape = routeShapeOf(href);
        if (!this.stateChangingLinks.has(shape)) {
          this.stateChangingLinks.set(shape, {
            url: href, foundOnUrl: page.url,
            ...(name ? { accessibleName: name } : {})
          });
        }
      }

      // Not followed even when state-changing interaction is authorised.
      //
      // The authorisation exists for a control whose endpoint cannot be learned any other
      // way: clinic-spa hides its cancel button from a receptionist, and the only way to
      // find out what it calls is to press it. A link is not that. Its address is in its
      // own href, and the line above records it whether or not it is followed, so the
      // attack surface has it either way.
      //
      // Following it costs a detection. permits-legacy approves a permit through
      // `/approve.asp?id=1`, a GET any signed-in role may issue with no token — PL_D01, and
      // the whole reason that target exists. With interaction authorised the crawl followed
      // it and approved permits 1 and 2 while mapping. `request.safe-verb-state-change`
      // then probed the same address, read `/list.asp` before and after, saw nothing change
      // because the permit was already approved, and reported:
      //
      //   "answered 200 and /list.asp is unchanged, so this check saw no state change. It
      //    cannot conclude there was none ... and it will not record an untested endpoint
      //    as a safe one."
      //
      // Which is the check behaving correctly on evidence the crawl had already spent. The
      // measured cost: permits-legacy read 4 of 4 in navigation mode and 3 of 4 with
      // interaction authorised, losing the one defect that authorisation was supposed to
      // help with.
      //
      // The accepted cost of this rule is coverage: a page reachable only by following such
      // a link is not mapped, and `stateChangingLinks` is where a reader sees what was left
      // alone. That is the right trade. A check that deliberately exercises the address with
      // a witness either side learns more than a crawl that walks into it, and mapping an
      // application still must not alter it.
      if (linkLooksMutating(name, href, inNav)) {
        this.mutatingLinksSkipped++;
        this.note(`Did not follow ${href}${name ? ` ("${name}")` : ''}: it looks like it changes `
          + `something, and mapping an application must not alter it. Its address is recorded `
          + `either way, and the security scan probes it deliberately, reading the application `
          + `before and after — which following it here would make impossible.`);
        continue;
      }

      out.push({
        url: href,
        depth: depth + 1,
        parentNormalizedUrl: page.normalizedUrl,
        viaAccessibleName: name || undefined
      });
    }
    return this.spreadAcrossColumns(out, page);
  }

  /**
   * Orders instances of the same route so the per-route allowance covers different records
   * rather than three rows of the same table.
   *
   * The cap exists because one more /accounts/<id> teaches nothing the first few did not.
   * That is true of a column the records agree on and false of one they differ in: a
   * declaration that is rejected and a declaration that is accepted are not the same page
   * shown twice, and on this project's own lab the difference is a planted defect that
   * only exists for the rejected one. The crawl took the first three rows, which were all
   * in states the defect does not live in, and the page that holds it is linked from
   * nowhere because the application does not draw the link for a rejected record.
   *
   * What makes a column worth spreading across is its shape, not its meaning. A column
   * every row agrees on says nothing. A column where every row differs is an identifier, a
   * reference or a date, and spreading across it is the document order it replaces. A
   * column taking a few values across many rows is a state, a type or an owner, whatever
   * the application calls it — so the column chosen is the one with the fewest distinct
   * values above one, and the order then takes one row per value before a second of any.
   *
   * Nothing here decides what to skip. The cap still does that, and raising it still
   * reaches more; this only decides which instances the allowance is spent on, which is
   * the part that was left to document order.
   */
  private spreadAcrossColumns(entries: QueueEntry[], page: CrawledPage): QueueEntry[] {
    // Built once. A list page can offer hundreds of record links, and resolving each
    // candidate's row against a freshly built index would be quadratic in that count.
    const rows = Object.entries(page.rowCellsByHref);
    const byShape = new Map<string, QueueEntry[]>();
    for (const entry of entries) {
      const shape = routeShapeOf(entry.url);
      const group = byShape.get(shape) ?? [];
      group.push(entry);
      byShape.set(shape, group);
    }

    const out: QueueEntry[] = [];
    for (const [shape, group] of byShape) {
      // Below the cap nothing is skipped, so the order changes nothing and the work and
      // the log line are not worth spending.
      if (group.length <= this.perShapeCap()) { out.push(...group); continue; }

      const groupRows = group.map(entry => rowFor(entry.url, rows));
      const column = chooseVaryingColumn(groupRows);
      if (column === null) { out.push(...group); continue; }

      const values = group.map((_, index) => (groupRows[index]?.[column] ?? '').toLowerCase());
      const ordered = oneOfEachFirst(group, values);
      const distinct = new Set(values.filter(Boolean));
      this.note(
        `${plural(group.length, 'link')} matching ${shape} differ in one column, which takes `
        + `${plural(distinct.size, 'value')}: ${[...distinct].slice(0, 6).map(value => this.masker.maskText(value)).join(', ')}. `
        + `Taking one of each first, so the ${this.options.budget.maxInstancesPerRouteShape}-instance `
        + 'allowance is not spent on one of them.');
      out.push(...ordered);
    }
    return out;
  }



  private toDiscoveredElement(element: RawElement, page: readonly RawElement[]): DiscoveredElement {
    // The whole page is passed so the locator can be checked for uniqueness, not just built.
    const built = buildLocatorFor(element, page);
    return {
      kind: element.kind as DiscoveredElement['kind'],
      tagName: element.tagName,
      ariaRole: element.ariaRole ?? undefined,
      accessibleName: element.accessibleName ? this.masker.maskText(element.accessibleName) : undefined,
      text: element.text ? this.masker.maskText(element.text) : undefined,
      label: element.label ?? undefined,
      placeholder: element.placeholder ?? undefined,
      testId: element.testId ?? undefined,
      elementId: element.elementId ?? undefined,
      name: element.name ?? undefined,
      type: element.type ?? undefined,
      title: element.title ?? undefined,
      // A field's current value can be customer data; it is masked like any other content.
      value: element.value ? this.masker.maskText(element.value) : undefined,
      cssSelector: element.cssSelector ?? undefined,
      xpath: element.xpath ?? undefined,
      domPath: element.domPath ?? undefined,
      parentSignature: element.parentSignature ?? undefined,
      neighbourText: element.neighbourText ? this.masker.maskText(element.neighbourText) : undefined,
      bounding: element.bounding,
      isVisible: element.isVisible,
      isEnabled: element.isEnabled,
      isRequired: element.isRequired,
      attributes: element.attributes,
      preferredLocator: built.preferred,
      stabilityScore: built.stability
    };
  }

  private attachListeners(page: Page): void {
    page.on('console', (message: ConsoleMessage) => {
      if (message.type() !== 'error' && message.type() !== 'warning') return;
      this.consoleErrors.push({
        level: message.type() === 'error' ? 'error' : 'warn',
        message: this.masker.maskText(message.text()).slice(0, 4000),
        url: page.url(),
        occurredAt: new Date().toISOString()
      });
    });

    page.on('pageerror', error => {
      this.consoleErrors.push({
        level: 'pageerror',
        message: this.masker.maskText(error.message).slice(0, 4000),
        url: page.url(),
        occurredAt: new Date().toISOString()
      });
    });

    // API discovery: XHR/fetch traffic is the application's own API surface, which is
    // what later feeds API test generation and UI-action-to-call correlation.
    page.on('response', (response: Response) => {
      void this.recordApiCall(response).catch(() => undefined);
    });

    // The sockets the application opens. The origin check reads the root page and its scripts
    // for a socket address and otherwise tries a short list of conventional paths, so a socket
    // an application builds its address for at run time was never asked about. The browser
    // knows exactly which it opened.
    page.on('websocket', socket => this.recordSocket(socket.url(), page.url()));
  }

  /** Recorded only on a host the crawl is allowed to visit: another site's socket is not ours to test. */
  private recordSocket(address: string, foundOnUrl: string): void {
    let parsed: URL;
    try { parsed = new URL(address); } catch { return; }
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return;
    const base = new URL(this.options.baseUrl);
    const allowed = this.options.budget.allowedHosts ?? [];
    if (parsed.hostname !== base.hostname && !allowed.includes(parsed.hostname)) return;
    const path = parsed.pathname || '/';
    if (this.webSockets.has(path)) return;
    this.webSockets.set(path, { path, foundOnUrl });
    this.note(`The application opened a socket at ${path} on ${new URL(foundOnUrl).pathname}, so `
      + 'whether that socket checks who opens it is asked of that address rather than of a guess.');
  }

  private async recordApiCall(response: Response): Promise<void> {
    const request: Request = response.request();
    const resourceType = request.resourceType();
    if (resourceType !== 'xhr' && resourceType !== 'fetch') return;

    const url = response.url();
    // Not the application's traffic: the crawler's own probe for a derived record address,
    // which records itself, templated, when it answers.
    if (this.probingNow.has(url)) return;
    const template = normalizeUrl(url);
    const key = `${request.method()} ${template}`;
    const timing = request.timing();
    const durationMs = timing.responseEnd > 0
      ? Math.max(0, Math.round(timing.responseEnd - Math.max(0, timing.requestStart)))
      : 0;

    const status = response.status();
    const isSuccess = status >= 200 && status < 300;

    let responseSample: string | undefined;
    const contentType = response.headers()['content-type'] ?? '';
    if (contentType.includes('application/json')) {
      try {
        const body = await response.text();
        responseSample = this.masker.maskJson(body).slice(0, 4000);
        this.deriveInstancesFromObservedCollection(url, request.method(), status, body);
      } catch {
        // A response body can be unavailable (redirects, aborted requests); the endpoint
        // is still worth recording without a sample.
      }
    }

    const existing = this.apiEndpoints.get(key);
    if (existing) {
      existing.timesObserved += 1;

      // The status and the sample must describe the same response.
      //
      // This used to set the status and return, leaving the sample from the first
      // observation. An endpoint seen signed-out and then signed-in — GET /api/session
      // answers 401 {"error":…} and then 200 {"user":…} — ended up recorded as status 200
      // carrying the 401 body. The contract baseline then inherited that pair, and every
      // later check compared a real success response against an error body it had never
      // actually returned with that status, reporting the absence of "error" as a breaking
      // change (BUG-0040).
      //
      // A success response wins and is not displaced by a later failure: the baseline is
      // meant to describe what a caller gets when the endpoint works, and a 401 picked up
      // while crawling signed-out pages is not that. Otherwise the most recent observation
      // wins, so an endpoint only ever seen failing is still recorded honestly.
      // An observation that read no body does not displace one that did.
      //
      // `await response.text()` above throws whenever the body is no longer available — a
      // response served from cache, a request the page abandoned by navigating, an aborted
      // fetch — and leaves `responseSample` undefined. Keeping status and sample together,
      // which the paragraph above is about, then meant a later unreadable repeat replaced the
      // only body ever captured with nothing.
      //
      // Every API contract check rests on that body: no sample, no baseline; no baseline,
      // nothing to diff, so the checks asking whether a removed field is a breaking change
      // report their own inputs as undefined rather than answering. Eight checks in the
      // product's own verification failed exactly that way, from this one line. It is
      // non-deterministic — the same endpoint, same 200, same content type, had a 608-byte
      // sample in two recorded runs and none in three others — which is how it survived.
      //
      // The trade: where a repeat brings no body, nothing is updated, so the status stays the
      // one that describes the stored sample. An endpoint that later succeeded without a
      // readable body therefore still reports its earlier status until an observation arrives
      // carrying both. That is the lesser wrong. Reporting the new status beside the old body
      // is BUG-0040 again, and reporting it with no body is this bug.
      const existingIsSuccess = existing.statusCode !== undefined
        && existing.statusCode >= 200 && existing.statusCode < 300;
      const broughtASample = responseSample !== undefined;
      const holdsASample = existing.responseSample !== undefined;

      if ((isSuccess || !existingIsSuccess) && (broughtASample || !holdsASample)) {
        existing.statusCode = status;
        existing.responseSample = responseSample;
        existing.responseContentType = contentType || undefined;
      }
      return;
    }

    // allHeaders() includes headers the browser adds at the network layer (cookies in
    // particular), which request.headers() does not — and a cookie is exactly what marks
    // a same-origin API call as authenticated.
    const requestHeaders = await request.allHeaders().catch(() => request.headers());
    const postData = request.postData();
    this.apiEndpoints.set(key, {
      method: request.method(),
      urlTemplate: template,
      sampleUrl: url.slice(0, 2000),
      statusCode: status,
      durationMs,
      requestSample: postData ? this.masker.maskJson(postData).slice(0, 4000) : undefined,
      responseSample,
      requestContentType: requestHeaders['content-type'],
      responseContentType: contentType || undefined,
      requiresAuthentication: Boolean(requestHeaders['authorization'] || requestHeaders['cookie']),
      triggeredByNormalizedUrl: visitKey(request.frame()?.url() ?? url),
      timesObserved: 1
    });
  }

  /**
   * A page that is really a JSON body: recorded as the endpoint it is, and read for the
   * records it names.
   *
   * Endpoints were only ever recorded from XHR and fetch traffic, which is how a browser
   * application calls its API. Open the same URL in the address bar and the browser calls
   * it a document, so a JSON API visited directly was filed as a page with no elements and
   * no kind — and the attack surface, built from endpoints, had none. Measured on a
   * token-authenticated order API: three pages, zero endpoints, and every authorization
   * check inconclusive for want of a path to test.
   *
   * The second half is the identifiers. A collection answers with the records it holds and
   * nothing on the application links to any of them: `/api/orders` lists orders carrying
   * their ids, `/api/orders/ord-1` exists, and no document anywhere points at it. So the
   * ids are read out and the instance URLs offered to the queue — as a hypothesis, tested
   * by a GET. REST's shape is a convention, not a rule, so nothing is assumed: the request
   * is made, and a 404 maps nothing and says so in the log like any other dead link.
   *
   * Bounded deliberately. At most a handful per collection, because the point is to put the
   * shape of the endpoint on the surface, not to walk every record in the database — and
   * the route-shape cap would stop it anyway, later and more expensively.
   */
  /**
   * Fetches a derived record address from inside the application and records what it is.
   *
   * Used only where a document load would sign the crawl out. The request goes through the
   * page's own `fetch`, so it carries whatever the application uses to authenticate itself —
   * a cookie, a header the application's code sets, or a token it holds in memory — none of
   * which a fresh document load would have.
   *
   * A 404 records nothing: the address was a hypothesis about REST's convention, and the
   * application has said there is no route there. A 401 or 403 is recorded, because "this
   * route exists and refuses me" is exactly what an authorization check needs to compare two
   * identities against.
   */
  private async retrieveApiInstance(page: Page, url: string, id: string): Promise<void> {
    let answer: { status: number; contentType: string; body: string } | null = null;
    this.probingNow.add(url);
    try {
      answer = await page.evaluate(async (target: string) => {
        const response = await fetch(target, { credentials: 'include' });
        return {
          status: response.status,
          contentType: response.headers.get('content-type') ?? '',
          body: (await response.text()).slice(0, 8000)
        };
      }, url);
    } catch {
      this.note(`${safeRoute(url)} could not be retrieved from inside the application.`);
      return;
    } finally {
      // Left in place briefly: the listener fires after evaluate() resolves.
      setTimeout(() => this.probingNow.delete(url), 5_000);
    }
    if (answer === null) return;

    if (answer.status === 404) {
      this.note(`${safeRoute(url)} answered 404, so the identifier read from its collection `
        + 'does not address a record this way.');
      return;
    }
    if (!isJsonContentType(answer.contentType)) {
      this.note(`${safeRoute(url)} did not answer JSON, so it is not recorded as a record `
        + 'endpoint.');
      return;
    }

    const template = templateForInstance(url, id) ?? normalizeUrl(url);
    const key = `GET ${template}`;
    if (this.apiEndpoints.has(key)) return;
    this.apiEndpoints.set(key, {
      method: 'GET',
      urlTemplate: template,
      sampleUrl: url.slice(0, 2000),
      statusCode: answer.status,
      durationMs: 0,
      responseSample: this.masker.maskJson(answer.body).slice(0, 4000),
      responseContentType: answer.contentType,
      requiresAuthentication: true,
      triggeredByNormalizedUrl: visitKey(url),
      timesObserved: 1
    });
    this.note(`${safeRoute(url)} answered ${answer.status} with JSON when fetched from inside `
      + `the application, so ${safeRoute(template)} is recorded as a record endpoint.`);
  }

  /**
   * Reads record identifiers out of a collection the application fetched for itself.
   *
   * The identifier derivation existed already, and ran only on a JSON document the crawler
   * had navigated to. That is the server-rendered case: freight links to `/api/shipments`,
   * the crawler opens it as a page, and `/api/shipments/{id}` goes on the surface.
   *
   * A client-rendered application never does that. clinic-spa's screens fetch
   * `/api/patients?q=` from their own JavaScript, so the collection arrives on the network
   * listener and its body is recorded as a sample — with `pat-1` and `pat-2` in it — and
   * nothing was ever derived from it. `/api/patients/{id}` therefore never reached the
   * security surface, `authz.bola` had no record route to compare two clinicians against,
   * and CS_D03 — a clinician reading another clinician's patient, a critical planted
   * authorization defect — was reported as a gap on an application whose own traffic
   * contained the addresses needed to find it.
   *
   * Which is the wrong way round. Record-level routes are where object-level authorization
   * defects live, they are the routes no document points at, and an SPA's API is entirely
   * background fetches. The derivation was absent exactly where it is most needed.
   *
   * The same policy guard the queue applies is applied here rather than later, so an
   * analytics or CDN host an application talks to does not have addresses invented under it
   * and then enqueued only to be refused.
   */
  private deriveInstancesFromObservedCollection(
    url: string, method: string, status: number, body: string
  ): void {
    if (method !== 'GET' || status < 200 || status >= 300) return;

    const guard = isUrlAllowed(url, {
      allowedHosts: this.options.budget.allowedHosts,
      excludedPathPrefixes: this.options.budget.excludedPathPrefixes,
      allowPrivateNetworks: this.options.budget.allowPrivateNetworks
    });
    if (!guard.allowed) return;

    const ids = identifiersIn(body);
    if (ids.length === 0) return;

    const candidates = instanceUrlsFor(url, ids)
      .filter(candidate => !this.visited.has(visitKey(candidate.url))
        && !this.observedInstanceCandidates.has(candidate.url));
    if (candidates.length === 0) return;

    for (const candidate of candidates) this.observedInstanceCandidates.set(candidate.url, candidate);
    this.note(`${safeRoute(url)} was fetched by the application and named ${plural(ids.length, 'record')}; `
      + `trying ${candidates.length} of them as addresses under it, which the application may `
      + 'or may not serve.');
  }

  private readJsonDocument(
    url: string,
    status: number | undefined,
    contentType: string | undefined,
    body: string | undefined,
    instanceId: string | undefined,
    requiresAuthentication: boolean,
    // The screen whose link led here. A document is not a page, so the document itself can
    // never be the witness a check observes against; the screen that published the link can,
    // and it is the one evidence of whose record this is — a statement download names a
    // statement, and the account it belongs to is on the screen that linked to it.
    foundOnNormalizedUrl?: string
  ): ApiInstanceCandidate[] {
    if (body === undefined) return [];
    const json = isJsonContentType(contentType);
    if (!json && !isFileServed(contentType, status)) return [];

    // A hypothesis that came back 404 is not an endpoint.
    //
    // `instanceId` is set only for a URL this crawler built itself, by appending an
    // identifier it read out of a collection. That is a guess at REST's convention, and a
    // 404 is the application saying the guess was wrong — there is no route there. Recording
    // it anyway put twelve rows on freight's surface for a route that does not exist, named
    // `{id}` so they read as record endpoints, because the 404 body was JSON:
    //
    //   /api/shipments/shp-0001/{id}   sample: /api/shipments/shp-0001/BOOKED   404
    //
    // That URL exists because "BOOKED" was read out of a shipment as if it were a record
    // identifier. The surface then carries one fabricated template per record, which crowds
    // out real endpoints under a page or time cap — and `/api/shipments/{id}`, the one an
    // object-level authorization check needs, is a separate row a short crawl can miss.
    //
    // The distinction is the status, not the guessing. A 403 on an invented URL means the
    // route is there and refused, which is exactly what the surface wants; a 404 means it
    // was never there. A 404 on a URL the *application* linked to is a dead link, which is
    // a different report and still reaches the notes below.
    if (instanceId !== undefined && status === 404) {
      this.note(`${safeRoute(url)} answered 404, so the identifier read from its collection `
        + 'does not address a record this way. Nothing is recorded as an endpoint: a route '
        + 'that is not there is not a route.');
      return [];
    }

    // The endpoint, whatever else it answered: an API that 403s is still an API, and the
    // surface wants to know it is there.
    const template = instanceId === undefined
      ? normalizeUrl(url)
      : templateForInstance(url, instanceId) ?? normalizeUrl(url);
    const key = `GET ${template}`;
    if (!this.apiEndpoints.has(key)) {
      this.apiEndpoints.set(key, {
        method: 'GET',
        urlTemplate: template,
        sampleUrl: url.slice(0, 2000),
        statusCode: status,
        durationMs: 0,
        responseSample: (json ? this.masker.maskJson(body) : this.masker.maskText(body)).slice(0, 4000),
        responseContentType: contentType,
        requiresAuthentication,
        triggeredByNormalizedUrl: foundOnNormalizedUrl ?? visitKey(url),
        timesObserved: 1
      });
      this.note(json
        ? `${safeRoute(url)} answered JSON, so it is recorded as an endpoint rather than a page.`
        : `${safeRoute(url)} answered ${mediaTypeOf(contentType)}, not a page, so it is recorded as an endpoint `
          + 'rather than designed as a screen.');
    }

    // Record addresses are only read out of JSON; a text or binary body names none this way.
    if (!json) return [];
    if (status === undefined || status < 200 || status >= 300) return [];

    const ids = identifiersIn(body);
    if (ids.length === 0) return [];

    const candidates = instanceUrlsFor(url, ids);
    if (candidates.length > 0) {
      this.note(`${safeRoute(url)} named ${plural(ids.length, 'record')}; trying ${candidates.length} of them `
        + 'as addresses under it, which the application may or may not serve.');
    }
    return candidates;
  }

  private async captureScreenshot(page: Page, normalized: string): Promise<string | undefined> {
    try {
      const name = `${fileSafe(normalized)}.png`;
      const path = join(this.options.artifactDir, name);
      await mkdir(this.options.artifactDir, { recursive: true });
      const bounds = await fullPageShot(page);
      await page.screenshot({ path, fullPage: true, clip: bounds.clip, animations: 'disabled' });
      return name;
    } catch (error) {
      this.logger.warn('Screenshot capture failed', { url: normalized, error: String(error) });
      return undefined;
    }
  }

  private async captureDom(page: Page, normalized: string): Promise<string | undefined> {
    try {
      const html = await page.content();
      const name = `${fileSafe(normalized)}.html`;
      await mkdir(this.options.artifactDir, { recursive: true });
      // Masked before it touches the disk: the DOM of a signed-in page routinely contains
      // names, balances and tokens.
      await writeFile(join(this.options.artifactDir, name), this.masker.maskText(html), 'utf8');
      return name;
    } catch (error) {
      this.logger.warn('DOM capture failed', { url: normalized, error: String(error) });
      return undefined;
    }
  }

  private async captureAccessibilityTree(page: Page, normalized: string): Promise<string | undefined> {
    try {
      const snapshot = await page.accessibility.snapshot({ interestingOnly: true });
      if (!snapshot) return undefined;
      const name = `${fileSafe(normalized)}.a11y.json`;
      await mkdir(this.options.artifactDir, { recursive: true });
      await writeFile(join(this.options.artifactDir, name),
        this.masker.maskJson(JSON.stringify(snapshot, null, 2)), 'utf8');
      return name;
    } catch (error) {
      this.logger.warn('Accessibility snapshot failed', { url: normalized, error: String(error) });
      return undefined;
    }
  }

  /**
   * What was left in the queue when a budget stopped the crawl.
   *
   * Deduped on the same visit key the crawl uses and filtered to what it had not already
   * opened, so the number is URLs the crawl would have gone to and not queue bookkeeping.
   */
  private passOver(key: string, reason: string): void {
    this.passedOver.set(key, reason);
  }

  /**
   * FUN-001: every route the owner listed, or the sitemap named, that is not on the map, each
   * with the reason the crawl has for it. A route answered by a redirect to a page that was
   * mapped is on the map under that page's address and is not listed.
   */
  private reportUnmappedSeeds(): void {
    if (this.seeds.size === 0) return;
    const mapped = (key: string) => this.pages.has(key)
      || (this.answeredAt.has(key) && this.pages.has(this.answeredAt.get(key)!) && !this.passedOver.has(key));
    const waiting = new Set(this.unexplored.map(url => visitKey(url)));
    const missed: string[] = [];
    for (const [key, seed] of this.seeds) {
      if (mapped(key)) continue;
      const reason = this.passedOver.get(key)
        ?? (waiting.has(key) ? 'the crawl stopped on its budget before reaching it'
          : this.visited.has(key) ? 'it was opened and answered with something other than a page (a document or an address that does not exist)'
            : 'the crawl ended before reaching it');
      missed.push(`${safeRoute(seed.url)} (from ${seed.source}): ${reason}`);
      this.limitsReached.push({ kind: 'unreached-route', subject: safeRoute(seed.url), count: 1, examples: [], reason: `listed in ${seed.source} and not mapped: ${reason}` });
    }
    if (missed.length === 0) {
      this.note(`All ${plural(this.seeds.size, 'route')} from your route list and the sitemap ${this.seeds.size === 1 ? 'was' : 'were'} mapped.`);
      return;
    }
    const shown = missed.slice(0, 25);
    this.note(`${missed.length} of the ${plural(this.seeds.size, 'route')} from your route list and the sitemap ${missed.length === 1 ? 'was' : 'were'} not mapped: `
      + shown.join('; ') + (missed.length > shown.length ? `; and ${missed.length - shown.length} more` : '') + '.');
  }

  private recordFrontier(queue: { url: string }[]): void {
    const seen = new Set<string>();
    this.unexplored = queue
      .map(entry => entry.url)
      .filter(url => {
        const key = visitKey(url);
        if (this.visited.has(key) || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }

  private note(message: string): void {
    const line = `[${new Date().toISOString()}] ${this.masker.maskText(tidyForLog(message))}`;
    this.progressLog.push(line);
    this.logger.info(message);
  }
}


/**
 * Makes driver output fit a log that is rendered one entry per line.
 *
 * Playwright's errors are written for a terminal: they carry ANSI colour codes and a
 * multi-line "Call log:" trailer. Both went into the console verbatim, so the exploration
 * log showed literal escape sequences — `[2m  - navigating to "…"[22m` — and a stack of
 * driver internals in the middle of a list of pages. The message itself is worth keeping;
 * the terminal formatting around it is not.
 */
export function tidyForLog(message: string): string {
  const withoutColour = message
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;]*m/g, '')
    // The same codes turn up with the escape byte already lost, as a bare "[2m".
    .replace(/\[\d{1,3}m/g, '');

  const firstLine = withoutColour.split(/\r?\n/)[0] ?? '';
  return firstLine.replace(/\s+/g, ' ').trim();
}

/**
 * The shape of a route with its final segment generalised: /accounts/acc-1001 and
 * /accounts/acc-1002 share the shape /accounts/*. Used only for loop protection, never
 * as a page's identity.
 */
/**
 * The column these rows differ in by a few values rather than by all of them.
 *
 * Returns null when no column qualifies — every row agreeing, or every row differing — in
 * which case document order is as good an order as any and the caller leaves it alone.
 */
/** The row a link sits in, matched the way the crawler's anchor lookup matches hrefs. */
function rowFor(url: string, rows: Array<[string, string[]]>): string[] | undefined {
  for (const [href, cells] of rows) {
    if (url.endsWith(href)) return cells;
  }
  return undefined;
}

export function chooseVaryingColumn(rows: Array<string[] | undefined>): number | null {
  const present = rows.filter((row): row is string[] => Array.isArray(row));
  if (present.length < 2) return null;

  const width = Math.min(...present.map(row => row.length));
  let best: { column: number; distinct: number } | null = null;

  for (let column = 0; column < width; column++) {
    const values = present.map(row => (row[column] ?? '').trim().toLowerCase());
    // A column some rows leave empty is not a column these records differ in; it is a
    // column the table does not always fill.
    if (values.some(value => !value)) continue;
    const distinct = new Set(values).size;
    // One value says nothing. As many values as rows is an identifier or a date, and
    // spreading across it reproduces the order it was meant to replace.
    if (distinct < 2 || distinct >= present.length) continue;
    if (best === null || distinct < best.distinct) best = { column, distinct };
  }
  return best?.column ?? null;
}

/**
 * Reorders items so one of each value comes before a second of any, keeping the original
 * order inside each value and across the values' first appearances. A stable round-robin:
 * the first three of rejected/accepted/accepted/rejected/held are rejected, accepted, held.
 */
export function oneOfEachFirst<T>(items: T[], values: string[]): T[] {
  const buckets = new Map<string, T[]>();
  for (const [index, item] of items.entries()) {
    const key = values[index] ?? '';
    const bucket = buckets.get(key) ?? [];
    bucket.push(item);
    buckets.set(key, bucket);
  }

  const out: T[] = [];
  while (out.length < items.length) {
    for (const bucket of buckets.values()) {
      const next = bucket.shift();
      if (next !== undefined) out.push(next);
    }
  }
  return out;
}

export function routeShapeOf(url: string): string {
  let path: string;
  try { path = new URL(url).pathname; } catch { return url; }
  const segments = path.split('/').filter(Boolean);
  if (segments.length === 0) return '/';
  // Only a segment that looks like a record's identifier is a variable: /accounts/8812 and
  // /accounts/9001 are one page shown twice, but /Retail/accounts and /Retail/transfer are
  // two pages. Treating every last segment as a variable capped an application whose
  // pages all live under one prefix at three pages.
  return '/' + segments.map(segment => isIdentifier(segment) ? '{id}' : segment.toLowerCase()).join('/');
}

/** Numbers, UUIDs, long hex, and codes that mix letters and several digits. */
export function isIdentifier(segment: string): boolean {
  const value = decodeURIComponent(segment);
  if (/^\d+$/.test(value)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return true;
  if (/^[0-9a-f]{12,}$/i.test(value)) return true;
  // ORD-2024-0042, a1b2c3d4: letters and at least three digits, no spaces.
  return /^[A-Za-z0-9_-]{6,}$/.test(value) && (value.match(/\d/g)?.length ?? 0) >= 3;
}

/** Counts every change to the document from now until it is asked. Runs in the page. */
function startWatchingTheDocument(): boolean {
  const w = window as unknown as { __qanxtChanges?: number; __qanxtObserver?: MutationObserver };
  w.__qanxtObserver?.disconnect();
  w.__qanxtChanges = 0;
  w.__qanxtObserver = new MutationObserver(records => { w.__qanxtChanges = (w.__qanxtChanges ?? 0) + records.length; });
  w.__qanxtObserver.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  return true;
}

/** The number of changes since watching began, or -1 when this is not the document that was
 *  being watched (it was replaced, so something happened). Runs in the page. */
function stopWatchingTheDocument(): number {
  const w = window as unknown as { __qanxtChanges?: number; __qanxtObserver?: MutationObserver };
  if (!w.__qanxtObserver) return -1;
  w.__qanxtObserver.disconnect();
  w.__qanxtObserver = undefined;
  return w.__qanxtChanges ?? -1;
}

function safeRoute(url: string): string {
  try { return new URL(url).pathname; } catch { return url; }
}

function fileSafe(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120);
}


/**
 * When a crawl must stop.
 *
 * Measured from when the run began, not from the moment a worker picked the job up. A
 * crawl whose worker died and whose job was reclaimed would otherwise start a fresh full
 * budget: measured on this project's own test lab, a run with a declared 900-second budget
 * was still mapping pages twenty minutes in, because the reclaim had reset its clock. A
 * budget that resets is not a budget.
 *
 * A reclaimed job whose budget has already gone is not given a deadline in the past. It
 * gets a short window instead — long enough to finish the page it is on and report what it
 * found, because a crawl that stops without reporting leaves the run looking stranded and
 * throws away the pages it already has.
 */
export function crawlDeadline(
  timeoutSeconds: number,
  runStartedAtMs: number | undefined,
  nowMs: number
): number {
  const budgetMs = Math.max(0, timeoutSeconds) * 1000;
  if (runStartedAtMs === undefined) return nowMs + budgetMs;

  const graceMs = Math.min(budgetMs, 30_000);
  return Math.max(runStartedAtMs + budgetMs, nowMs + graceMs);
}


/** How many records of one collection are opened. Enough to put the instance endpoint on
 *  the surface; not a walk through the database. */
const MAX_API_INSTANCES_PER_COLLECTION = 3;

/**
 * The endpoint template for a URL the crawler built from a known identifier: that segment,
 * and only that segment, becomes `{id}`.
 *
 * Matched on the value rather than on its position, so a collection that lives under a
 * nested path is handled without counting segments, and an id that happens to equal a
 * directory name earlier in the path cannot be the one replaced — the last occurrence is.
 */
export function templateForInstance(url: string, id: string): string | null {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }

  const segments = parsed.pathname.split('/');
  const encoded = encodeURIComponent(id);
  for (let i = segments.length - 1; i >= 0; i--) {
    if (segments[i] === id || segments[i] === encoded) {
      segments[i] = '{id}';
      return `${parsed.origin}${segments.join('/')}`;
    }
  }
  return null;
}

/**
 * Whether a crawl's API surface is too thin to be the application's own.
 *
 * Two numbers and a ratio, kept pure so both answers can be tested. The threshold earns its
 * place in both directions: below twenty pages almost any application looks API-poor and the
 * note would be noise, and one endpoint per twenty-five pages is the line between "this
 * application's pages fetch things" and "this application renders on the server and its API
 * is somewhere nothing linked to".
 *
 * Freight, measured: 164 pages, 2 endpoints — far under the line, and the two it found were
 * not the one an object-level authorization check needs.
 */
export function apiSurfaceLooksUnwalked(htmlPages: number, endpoints: number): boolean {
  if (htmlPages < 20) return false;
  return endpoints <= Math.max(2, Math.floor(htmlPages / 25));
}

/**
 * Whether a response is a screen: HTML, or a response that did not say what it is.
 *
 * Absence counts as a screen on purpose. A navigation inside a single-page application has no
 * response of its own to read a type from, and treating "not known" as "not a page" would
 * drop every screen such an application has.
 */
export function isScreenContentType(contentType: string | undefined): boolean {
  if (contentType === undefined || contentType.trim() === '') return true;
  const value = contentType.toLowerCase();
  return value.includes('text/html') || value.includes('application/xhtml');
}

/** A successful response that is neither a screen nor JSON: a file the application served. */
export function isFileServed(contentType: string | undefined, status: number | undefined): boolean {
  return !isScreenContentType(contentType) && !isJsonContentType(contentType)
    && status !== undefined && status >= 200 && status < 300;
}

/** The media type alone, for saying what a response was: "text/plain", not its parameters. */
export function mediaTypeOf(contentType: string | undefined): string {
  return (contentType ?? '').split(';')[0]!.trim().toLowerCase() || 'something other than a page';
}

export function isJsonContentType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const value = contentType.toLowerCase();
  // application/json, application/vnd.api+json, application/problem+json, text/json.
  return value.includes('/json') || value.includes('+json');
}

/**
 * The identifiers a JSON body names, in the order it names them.
 *
 * Only a string or a number directly under a record counts, and only under a field whose
 * name says it is an identifier. A nested object's id is left alone: an order carrying a
 * customer's id does not mean the collection serves customers.
 */
/**
 * The addresses a collection's own record identifiers suggest, under the collection's path.
 *
 * Extracted because it is now wanted from two places: a JSON collection the crawler
 * navigated to, and a JSON collection the page fetched for itself. The query string and
 * fragment are dropped — `/api/patients?q=` names records that live at `/api/patients/pat-1`,
 * not at `/api/patients/pat-1?q=` — and an identifier that cannot be put in a path is
 * skipped rather than reported, because a record that is not addressable this way may simply
 * not be.
 */
export function instanceUrlsFor(collectionUrl: string, ids: string[]): ApiInstanceCandidate[] {
  const candidates: ApiInstanceCandidate[] = [];
  for (const id of ids.slice(0, MAX_API_INSTANCES_PER_COLLECTION)) {
    try {
      const instance = new URL(collectionUrl);
      instance.search = '';
      instance.hash = '';
      instance.pathname = `${instance.pathname.replace(/\/$/, '')}/${encodeURIComponent(id)}`;
      candidates.push({ url: instance.toString(), id });
    } catch {
      // Nothing is reported: the collection is still recorded.
    }
  }
  return candidates;
}

export function identifiersIn(body: string): string[] {
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { return []; }

  const records: unknown[] = Array.isArray(parsed) ? parsed
    : parsed !== null && typeof parsed === 'object'
      ? Object.values(parsed as Record<string, unknown>).find(Array.isArray) as unknown[] ?? []
      : [];

  const ids: string[] = [];
  for (const record of records) {
    if (record === null || typeof record !== 'object') continue;
    for (const [field, value] of Object.entries(record as Record<string, unknown>)) {
      if (!IDENTIFIER_FIELD.test(field)) continue;
      if (typeof value === 'string' && value.trim() !== '' && value.length <= 128) { ids.push(value); break; }
      if (typeof value === 'number' && Number.isFinite(value)) { ids.push(String(value)); break; }
    }
  }
  return [...new Set(ids)];
}

/** id, orderId, order_id, uuid, reference, ref, key, slug, code — the names a record's own
 *  identifier is given. Matched whole, so "paid" and "idle" are not identifiers. */
const IDENTIFIER_FIELD = /^(id|_id|uuid|guid|key|slug|code|ref|reference|number|no|[a-z0-9]+(?:Id|_id|Uuid|_uuid|Key|_key|Ref|_ref))$/i;
