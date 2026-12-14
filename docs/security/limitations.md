# Limitations

Stated here rather than discovered later. Everything below is a real boundary of what QA NXT's
security testing can establish today.

## DOM-based cross-site scripting needs a browser, and reports untested without one

The source is `location.hash`, which never reaches the server, and the sink runs after load. A
response-only scan gets byte-identical responses from the vulnerable and the corrected page, so
there is nothing in a response for it to observe.

A scan run by the worker opens a browser, writes an inert marker into the fragment and reports
only what executed (`SECW-013`, `SECW-014`). The marker sets one property on `window` and does
nothing else — no network call, no cookie read, no navigation — so the finding rests on the
payload having *run*, which is reproduction rather than inference.

Two boundaries remain. A scan that could not start a browser reports the area untested rather
than clean, and the engine's own response-only check still returns `notTestable` with the sinks
it saw, which is grounds to look and not a finding (`SECX-001`). And the markers reach HTML and
script-evaluating sinks; a sink they do not reach is untested rather than absent, which the
check says in its own words when nothing fires.

## Cloud metadata and internal infrastructure are untested, not clean

SSRF detection uses loopback and private-range destinations by default. Whether an application
would fetch `169.254.169.254` is not established, and the finding says so explicitly rather
than leaving the reader to assume that area was covered.

## Production scanning has never been exercised in its permitted form

Only the refusal path is verified (`SECG-016`, `SECG-017`, `SECG-018`). No production
environment exists here, and `SECN-001` records the permitted path as NOT VERIFIED rather than
implying it works.

## The detection rate does not generalise

34 of 34 planted flaws detected, 0 false positives on the corrected applications. Every one of
those flaws was written alongside the check that finds it. That is the right way to test a
detector and the wrong way to estimate how it will do against an application nobody has seen.

`SECN-003` records this as not measurable here. The number describes this lab.

## Discovery bounds what can be tested

The attack surface is derived from the knowledge graph, so everything downstream of it — which
checks a change calls for, which endpoints a scan targets — is bounded by what discovery
walked. A crawl that reached eleven pages produces a surface of eleven pages, and an
application with ninety has seventy-nine nobody has looked at.

A worker-run scan inherits the same bound: its targets are the surface, so a page discovery
never reached is not scanned and does not appear in the coverage fraction as a gap — the
fraction counts checks against the surface, not surface against the application. `SECW-002`
refuses to start a scan against an undiscovered application for the same reason, since a scan
with no targets would issue no requests and still be stored as a scan.

This is stated in the surface's own caveat list, in the change-impact response, in the summary
of every scan started from it, and here. There is no way around it short of running discovery
more thoroughly, and a tool that hid it would be telling a team that the places it did not look
do not exist.

## What is verified, and how

- **VERIFIED by execution**: every check, the scope guard, the severity model, the gate, the
  regression comparison, the triage workflow, the evidence writer, the RBAC matrix, the stored
  scope/scan/finding lifecycle, the trend, and the console page — the last by twelve component
  tests covering the refusals that matter (no permission to read, no permission to scan, no
  scope, no scans, an empty findings list after a real scan, an incomparable trend point, a
  triage dialog that will not submit without a justification, a refused scan showing the
  reason the API gave, and a queued scan that is never drawn as a result).
- **VERIFIED by execution**: a scan QA NXT starts and runs itself — queued from
  `POST /api/v1/security/scans/start`, consumed by the worker, issued against the application,
  and recorded against the scan that was started (`SECW-001` to `SECW-012`).
- **VERIFIED by execution**: a scan no worker reports is ended with its reason stated and its
  gate still reading NOT SCANNED, and a late report supersedes that — nine unit tests over the
  sweep and its two consequences, and both paths driven end to end against a running stack with
  the worker stopped and then restarted.
- **VERIFIED by execution**: DOM-based XSS found by driving a real browser at the lab's sink,
  and no finding against the same page with the sink corrected (`SECW-013` to `SECW-015`).
- **VERIFIED by execution**: an act performed outside an HTTP request reaches the audit trail.
  It did not, for as long as background work has existed: the organization came from the
  signed-in user, a sweep has none, and the record was logged as a warning and dropped. The
  logger falls back to the tenant now, and `AuditLoggerTests` pins the resolution including the
  case where nothing can answer and nothing is written.
- **VERIFIED by execution**: a schedule firing a security scan — queued with the schedule named
  in the trail, run by the worker, completed with findings — driven against a running stack with
  a one-minute cron. What a security schedule stores and refuses is `SECW-016`; the refusals that
  keep it away from destructive and production testing are unit tested.
- **NOT VERIFIED**: a worker-run scan against an authorized production environment, and the
  minute-long wait a scheduled firing needs (`SECW-N003`).

## A scheduled scan can never be destructive, and never touch production

A schedule starts a security scan on a cron, like the nightly regression. It runs with nobody's
permissions, which is the point rather than a shortcoming: destructive testing needs
`security:scan:destructive` and production needs `security:production`, both of which are
checked at the moment of the scan, and a background sweep holds neither. A schedule is a
standing instruction, and neither of those may rest on one.

So an unattended scan is always the standard profile against a non-production environment. To
scan production, or to permit destructive requests, somebody who holds the permission asks for
that run.

Two consequences worth knowing. Withdrawing a scope stops its schedule: the scan is refused, the
refusal is recorded, and three in a row disable the schedule with the reason attached — which is
what withdrawing authorization is supposed to do. And nothing is triggered by a deployment; the
cron is the only trigger there is.

## A scan whose worker stops is ended, but not retried

A sweep ends a scan no worker reported within the grace period (`Security:StrandedAfterMinutes`,
an hour by default), marks it `abandoned`, writes the reason onto the row and audits it. Its gate
still reports NOT SCANNED, because it is: an abandoned scan established nothing, and it sits
outside the set the gate counts as having run, exactly where the queued one was.

Two things it deliberately does not do. It does not retry — queueing another scan is somebody's
decision, not the platform's, and a scan that silently re-ran could re-run against an
authorization that has since been withdrawn. And it is not final: a worker that was slow rather
than dead still delivers, its report supersedes the abandonment and the stale note is cleared,
because real findings beat a presumption of death.

Nobody is notified. A scan that never ran is a gap in coverage rather than a finding, and the
notification channel is deliberately narrow — a new Critical and a regression, nothing else.

## Authenticated scanning depends on the application's own sign-in

The engine signs in through `POST /api/session` with synthetic credentials. An application
using SSO, MFA or a bespoke token exchange would need work before an authenticated scan could
run against it. Nothing here handles that.

## The cross-site request checks need a cookie, so they do not run against HTTP Basic

`request.csrf` and `request.origin` establish whether the application accepts a
state-changing request that did not come from its own pages. Both work by replaying a request
with the session's cookie and a foreign origin. An application authenticating with HTTP Basic
has no cookie to replay — the credential is on every request by construction, and a browser
will not attach it cross-site — so both checks report that they need an authenticated session
and stop.

Measured on the permits-legacy lab, which uses Basic deliberately: both checks are configured
and neither executes. The verdict is honest and the gap is real. An application in this shape
gets no cross-site coverage from these two checks, and the scan says so rather than counting
them as clean.

## A vertical escalation check cannot see a privilege the page never claims

`authz.vertical` asks whether a lower-privileged identity reaches what a higher-privileged one
reaches. Where the application permits both, both get the same answer, and the check reports
nothing — correctly, because nothing it can observe says one of them should have been refused.

That an approval ought to require an inspector is a declared authorization model. The page
does not carry it, so no check can derive it. This is the same class of ceiling as a business
rule stated nowhere in the markup: reachable by telling the product the rule, not by looking
harder at the application. Recorded here rather than left to look like coverage.

## The authorization checks read a screen as the server sends it, not as a browser renders it

`authz.readonly` and `authz.vertical` both decide whether the application itself declares a
function restricted, and both read that from the screen the control lives on. `authz.readonly`
fetches that screen as the read-only account and as an account that may write, and takes a
control shown to one and withheld from the other as the application's own declaration.
`authz.vertical` asks the stronger version: is the screen refused outright to the lesser role.

Both fetch it over HTTP, with no browser. On a server-rendered application that is the screen.
On a **client-rendered** one it is not: the response is a shell, the controls are drawn by
JavaScript after it loads, and no amount of reading the markup finds a control that is not in it.
Measured on the `clinic-spa` lab target, whose `/schedule` answers 244 bytes to a plain GET: both
copies of the screen are identical and neither names the endpoint, so the check reports
inconclusive and says exactly that.

Inconclusive, not clean — the distinction the report keeps. What it costs is the one shape of
authorization defect where the page is served to everyone and a **control inside it** is withheld,
on an application that renders in the client.

**`authz.readonly` now reads that evidence, and on a client-rendered application its finding can
reach `confirmed`.** Measured on `clinic-spa`, whose `/schedule` answers a 244-byte shell: the
`"Cancel"` control is shown to two clinicians and withheld from reception, both readings taken in
a browser on the same screen, and the endpoint behind it accepted reception's write. Where no such
comparison exists the check still falls back to the configured role and still reads `likely`,
saying so in its own wording.

**`authz.vertical` reads it too, and that half is unproven against a running application.** The
code is there: where the reading puts the privileged identity among the accounts shown the control
and the lesser identity among those it was withheld from — and neither on the other's side — the
check takes that as the declaration and sends the write, with the finding saying it was read in a
browser rather than fetched. Six fixtures and five mutations hold it.

What holds it is only fixtures. No target in the lab can ask the question, and the reason is
worth stating rather than hiding:

- the per-account reading is attached to an endpoint by the control that was seen to call it,
  which is recorded across a **click**, so it exists only on a run with state-changing
  interaction authorized — on the lab that is `clinic-spa` alone;
- and `clinic-spa` configures no `privileged` role, so `authz.vertical` reports inconclusive
  there before reaching any of this.

On `northwind-bank`, which does configure one, `/admin` is refused outright to the lesser account,
so discovery never reads that screen as that account, the reading is not a comparison, and the
fetched ground decides — correctly, and with the same two `CWE-285` findings as before the change.
So the new path changed nothing anywhere it could be measured, which is the regression result and
not a detection.

What would prove it is a target shaped the way the gap is described: **a screen served to both
roles with the privileged control drawn for only one of them**, the endpoint behind it reached by
pressing that control, and a `privileged` role configured. Nothing in the lab has that shape. It
is listed as the next measurement rather than claimed as a capability.

What the evidence captures, in two halves: the address a pressed control was followed by, which on
a JavaScript handler appears nowhere in the markup; and which accounts each screen offered its
named controls to, read in a real browser for every account including the primary one. Together
those are the whole of the rule `authz.vertical` wrote down — *a control the privileged user is
shown and the lesser user is not is the application declaring the route restricted*. Hidden and
disabled controls are not counted as offered.

One guard on both checks is worth naming because it was missing for a commit and would have
mattered: a set difference over the accounts says the control is restricted **to somebody**, not
restricted **from the account under test**. A control shown to the administrator and to the
auditor and withheld from a clerk is a comparison, and reporting it against the auditor — who is
shown the control — is the false positive these gates exist to prevent, arriving through better
evidence. Each check now requires the reading to put the identities it is comparing on the sides
its finding says they are on.

## Only HTTP is tested

No WebSocket, no gRPC, no GraphQL-specific checks, no mobile API conventions. A GraphQL
endpoint would be probed as an ordinary HTTP POST, which finds some things and misses the ones
that matter most in GraphQL.

## Checks are written, not generated

QA NXT's AI generates functional tests. It does not generate security checks. A security check
whose logic a model invented would be a check nobody had reviewed, and the brief is explicit
that an AI-generated hypothesis is not proof. Findings are produced by deterministic code.

## What "no findings" means, precisely

It means: these checks, against these endpoints, within this scope, at this profile, on this
run, observed nothing they are built to observe. It does not mean the application is secure.
It does not mean there are no vulnerabilities. It does not mean a different scanner, a
different scope or a person would find nothing.
