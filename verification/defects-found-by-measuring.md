# Defects in QA NXT found by trying to measure it

Every entry here was found by pointing the product at a 150-page application and watching
what happened, not by reading the code. Each one is recorded with the evidence that
established it, because the diagnosis is usually not what the symptom suggested.

The pattern worth noticing: of the twelve below, **six were found by a check that was
itself new**. A better failure message, a pre-flight, a collector that refuses to report
partial data — each immediately exposed something that had been invisible. The tooling that
makes a tool honest is the tooling that makes it diagnosable.

The last two are the sharpest version of the same point. A run stalled at 81% because every
job's credential had been stamped before its work was scheduled (10), and the guard written
to catch exactly that had never fired once, because it was tested against an imagined
message rather than a real one (11). Neither is visible from the code. Both are obvious
within a minute of watching a real run stop.

The twelfth is the uncomfortable one: the analyser that scores all of this was itself
over-crediting, and reported 3 detections where the evidence supported 2.

The first twelve came from one application. Entries 13 to 26 came from building three more
of different shapes, and they carry a second pattern: **nine of those fourteen are the same
mistake made in a second place** — a rule the engine learned and the worker did not, a URL
joined correctly in one module and concatenated in forty-three sites of another, an identity
model implemented carefully and then undone by two lines in a handler no test could reach.
A second application finds what a second reading of the code does not.

Entries 27 and 28 came from a third pattern, and the cheapest one: **reading what a check
actually asserts rather than what its name says it checks**. A retention test named after
going back looked only at the step the bug spares, and a coverage figure counted tests whose
own stored reason says they never ran. Neither needed a browser to find.

Entries 29 to 58 are dominated by one shape, and it is the most dangerous one here because it
looks like health: **a check that could not reach the thing it claimed to test, and said so
honestly, so nothing appeared broken.** An oracle whose premise had stopped holding. A crawl
that stopped at a budget and reported what it had rather than what it had not. Three checks
pointed at an address with the query stripped off, each reporting a truthful 404 about a page
that was never the one under test. A scan that recorded its findings and nothing about what
each check concluded, so "found nothing" and "never ran" were indistinguishable from outside.

The lesson they share is not that the third verdict is a problem. It is the opposite: in every
one of those cases the honest "not evaluated" is what made the fault findable at all, and a
suite that had reported them as passes would have hidden the lot. What was missing was never
the verdict — it was somewhere for the verdict's reason to go.

Two entries in this stretch are corrections to earlier entries in this same document, which is
the point of numbering them rather than editing them away: 49 named a check worth building and
asserted it would close two defects on two applications, and it closes one, because the second
cancels with a POST and a POST is not a safe verb. The claim was never tested before it was
written down.

---

## 1. Tests were authored with locators that address more than one element

**Symptom.** 18 failures reading `role=heading name="X" matched N elements`.

**Diagnosis.** `buildLocatorFor` chose a locator per element in isolation and never asked
whether it addressed one element. Two identical headings on a page, or a heading whose name
is a prefix of another, produced the same descriptor; `exact: false` meant "Shipment" also
matched "Shipment Details". The execution-time resolver refuses an ambiguous match, which is
correct, but by then a test had been authored, queued, dispatched and run, and the failure
it reported was the platform's own.

**Fix.** The crawler already maps the whole page's element list, so the uniqueness context
was in hand. Candidates that would match more than one element are skipped; a role+name
match tightens to an exact name when the substring match is the ambiguous part; `nth` is
pinned only when every candidate is ambiguous.

## 2. A failing `select` step reported only that it had waited

**Symptom.** 29 failures reading `locator.selectOption: Timeout 30000ms exceeded`.

**Diagnosis.** Playwright waits the full timeout for an option that will never arrive. From
that message a missing option, an empty dependent select and a disabled control are the same
event, and none of them is distinguishable from a slow page.

**Fix.** A failing select reads back what the control actually offers and names the cause.

**What it then revealed** — see 9.

## 3. Cancelling a run did not reach the crawl

**Symptom.** The worker log showed it crawling two discovery runs at once. One had been
marked cancelled fourteen minutes earlier and was still mapping pages.

**Diagnosis.** The control plane already refused to record progress for a finished run —
that guard was right and was working — but its answer was discarded. Nothing stopped the
crawl except its own clock.

**Why it matters.** On a real application the tool keeps opening pages and pressing controls
after being told to stop, which is the one thing this product promises it will not do.

**Fix.** The progress endpoint answers `shouldStop` with a reason; the crawl honours it and
records why it stopped. A delivery failure still answers "carry on": a blip in a
best-effort feed is not an instruction to abandon a crawl.

## 4. A reclaimed crawl started a fresh full time budget

**Symptom.** Same log. A run with a declared 900-second budget was twenty minutes in.

**Diagnosis.** The deadline was computed when the worker process began crawling, not when
the run began. A job whose worker died and was reclaimed got a whole new budget.

**Nearly misdiagnosed as** "the time budget is ignored". It is not ignored; it is enforced
from the wrong instant. The distinction is the whole fix, and the log only yielded it
because the stale crawl stopped exactly on schedule measured from its own restart.

**Fix.** The job carries the run's start time and the deadline is measured from there. A job
reclaimed after its budget has gone gets a short window, capped by the budget, rather than a
deadline in the past — a crawl that stops without reporting leaves the run looking stranded
and throws away every page it already has.

## 5. The server was never asked whether it enforces anything

**Symptom.** None. That is what made it the worst of these. Every test the engine wrote went
through the DOM, so a rule implemented in the browser alone looked enforced, and three of
the planted defects sat under passing tests.

**Fix.** `assertServerEnforces`, which sends the submission the browser just refused
straight to the form's action with the session's own cookies and asks for the refusal again.

**Verified true in the field.** On the lab's payment form the oracle reported that
`POST /billing/invoices/inv-0010/pay` accepted a submission the browser had refused for
want of a required "Date received". The handler validates `amount` and never looks at
`receivedOn`. The finding is correct.

## 6. Information carried by colour alone was never checked

**Diagnosis.** axe-core checks colour contrast, which is a different question from whether a
colour is the only thing saying what a row is. A status column of green, amber and red
squares passes every contrast rule.

**Fix.** `assertNotColourOnly`, reported only where a column's text-free cells disagree
about colour — one colour is decoration, two or more is data.

## 7. The new oracle would have passed 398 times without running

**Symptom.** Caught before execution, by reading the generated payload:
`{"form":{"strategy":"testid","value":"payment-form"}}`.

**Diagnosis.** Two faults in one line. The wire grammar spells that strategy `testId`, and
the oracle honoured only the `css` strategy anyway, falling back to the first `form` on the
page. Nearly every list page carries a search box first, so the fallback was the normal
path. A wrong submission gets refused — and this oracle reads a refusal as the server
enforcing the rule. All 398 would have **passed**, and the capability would have been
recorded as working on the strength of a check that never ran once.

**The uncomfortable part.** That exact failure mode is named in the oracle's own doc comment
as the one thing it must not have. It was built in anyway, two layers below where anyone
was reading.

**Fix.** The oracle resolves through the platform's own locator grammar; the designer
serialises the `LocatorDescriptor` itself instead of hand-assembling JSON. Hand-building it
caused both halves, and silently dropped the fallbacks, `name` and `nth` as well.

**Guard.** `preflight-suite.mjs` runs before execution and refuses a suite whose verbs,
locator spellings or step ordering are not coherent. It reads the strategy list from the
shared contract rather than restating it, since a spelling nobody checked was the whole bug.

## 8. Starting a run outlives any default HTTP client

**Symptom.** `TypeError: fetch failed`, twice, with no error logged on the API side and the
run executing perfectly well afterwards.

**Diagnosis, to the second.** Run created 02:57:28; the client gave up 03:02:30. Five
minutes and two seconds, against a caller timeout of ten minutes. That is Node's undici
`headersTimeout`, 300 seconds, which is independent of the caller's `AbortSignal`.
`StartAsync` commits the run and its executions and then, still inside the request, performs
one enqueue per execution, building a payload for each. At 5,887 executions that exceeds
five minutes.

**Nearly misdiagnosed twice.** First as a client timeout — which led to raising the caller's
timeout to ten minutes, the wrong layer, so it kept happening. Then as my own fault, for
rebuilding the API while it was running; the 300-second signature on a later failure where
nothing had been rebuilt ruled that out.

**Consequence.** The run proceeds and the caller has no run id, so every later stage is
lost. Three hours of execution produce no report.

**Status.** Not yet fixed. An earlier fix correctly detached the dispatch loop from the
request's cancellation token so the work completes; it left the loop inside the request, so
the caller still waits. The right shape is to return the run id as soon as the executions
are committed and dispatch behind it. Recorded rather than attempted, because it needs a
rebuild a running measurement cannot survive.

**Worked around** by `collect-run-result.mjs`, which reads what a run did from the control
plane's own tables, refuses to be read as a result while executions are outstanding, and
attributes each failure to the oracle whose wording raised it.

## 9. The suite invalidates its own test data as it runs

**Symptom.** 13 failures reading `Cannot select "inv-0008": that option is not offered. The
select has 25 option(s): "inv-0010" …`.

**Diagnosis.** The invoice selects list *unpaid* invoices. The designer captured `inv-0008`
at discovery time and an earlier test in the same run paid it.

**Visible only because of 2.** The same failures previously read
`locator.selectOption: Timeout` and were indistinguishable from a slow page.

**Status.** Classified as the engine's own fault so it is never counted as an application
defect. Counting it as one would be wrong in the most expensive direction: it inflates what
the tool appears to find while hiding a real weakness in how it chooses test data. The fix
is for a test that selects from a data-dependent list to resolve its value at execution
time, or to declare the dependency. Not yet done.

---

## 10. A run larger than two hours of work could never finish

**Symptom.** Run `accddf2b` designed 5,887 tests. At 04:48 the fleet was completing about
forty a minute and 1,116 executions were still queued. At 05:03 completions stopped dead.
Load fell to 0.24, the worker process was alive and idle, and the Redis stream held 1,116
entries, every one delivered to a consumer and never acknowledged.

**Evidence.** The worker log, from 05:03 onward, 866 times:

```
/api/v1/worker/executions/3e080446-.../started failed with 401
```

The run started at 02:57:29. The first 401 was at 05:03. Two hours and six minutes.

**Diagnosis.** `TestRunService` minted every execution's callback token when the execution
was *queued*:

```csharp
CallbackToken = _tokens.IssueWorkerToken(run.OrganizationId, execution.Id, "execution", TimeSpan.FromHours(2)),
```

Queue time is the suite's size over the fleet's size. The control plane knows neither when
it stamps the token. Those 1,116 executions were not slow or broken: their credential
expired before their work was ever scheduled, and no retry could change that. The larger
the suite, or the smaller the fleet, the more of the run is unreachable — a tool meant to
test applications of any size could not finish testing a large one.

**Why no constant fixes it.** Raising the lifetime moves the cliff; it does not remove it.
A 12,000-test suite on this same fleet would cross any constant chosen today.

**Fix.** `Security:WorkerToken` was already declared in this project's settings as "shared
secret a worker presents to exchange for job-scoped tokens", and nothing read it: the
exchange was specified and never built. It is built now
(`WorkerTokenController`). A worker whose callback is refused with 401 presents the fleet
secret once, receives a token for that job, and retries — without spending a retry attempt,
since the first attempt already established that the control plane is reachable and only
the credential was wrong. The embedded token stays as a fast path, so the exchange is only
reached by jobs that waited.

**What the exchange will not do.** Issue a token for a job that has finished. The check is
on the job's state, not the clock, so a leaked secret cannot reopen a closed run. "No such
job" and "that job has finished" return the same refusal, so the endpoint is not a way to
discover which run ids exist.

**Status.** Fixed. Seven integration tests and eight worker tests, including that a renewed
token is scoped exactly as narrowly as the one it replaced.

---

## 11. The guard against exactly this had never once fired

**Symptom.** The 1,116 refused jobs did not fail and stop. Each was released back to the
queue with a 15-minute retry, reclaimed, and refused again, five times over. Those retries
produced 1,110 further `429`s out of the control plane they were retrying against.

**Diagnosis.** `permanent-failure.ts` exists precisely to stop this; its own doc comment
describes the hot loop it was written to prevent. It carried a signature for a refused job:

```js
/\b(401|403|404)\b.*(discovery|execution|security|worker)|was not found\./i
```

It requires the status code to appear *before* the word. The real message is a URL and then
a number, and the URL contains `executions`. It never matched once.

```
> re.test("/api/v1/worker/executions/3e080446/started failed with 401")
false
```

A guard written against an imagined message and never run against a real one. Note that the
failure is silent in both directions: nothing reports that a signature never matches.

**Fix.** Stop re-deriving the verdict from the text. `ControlPlaneClient.ensureOk` already
decides retryability when it reads the response — 408, 429 and 5xx retryable, everything
else "a decision, not a blip". The classifier now honours that field. This also covers every
refusal the control plane can return rather than the three statuses someone thought to list.

**Status.** Fixed, with the real log line from this run as a test fixture and a test that
the verdict does not depend on where the status code falls in the message.

---

## 12. The measurement credited one failure to several defects

**Not a product defect — a defect in the thing measuring the product, which is worse.**

**Symptom.** The detection analysis reported **3 of 32 planted defects detected**.

**Diagnosis.** Two of the three shared their evidence with another defect. The line

```
Book a shipment — step 2: refuses Requested delivery date before Collection date
  → Expected the submission to be refused, but it was accepted
```

was counted as finding both `FP_D02_DELIVERY_BEFORE_COLLECTION`, which it is, and
`FP_D15_WIZARD_BACK_LOSES_DATA` ("going back from step 3 empties step 2"), which it plainly
is not — the word "step" appeared in the test's name, and a signal naming the defect's
screen needed only **one** keyword to count. The same colour-only finding was credited to
both `FP_D23` and `FP_D21`.

A measurement that flatters what it measures is worse than no measurement, and this one had
**no tests at all**, which is how it stayed wrong while every other number was checked.

**Fix.** One failure line is evidence of one defect. Each signal is awarded to the defect
whose keywords it matches most specifically, and naming the defect's own screen outranks
keyword count elsewhere — the colour finding on `/fleet/vehicles` is the colour defect's,
not that of an unlabelled-field defect on another screen that shares vocabulary. Eight
tests now cover the matcher, including that the result does not depend on the order the
defects are listed in.

**Corrected figure: 2 of 32**, reported below.

**A second instance, same run.** The security harness printed nothing under "what the scan
did not establish" after a scan that had recorded **204** reasons. It read only the
structured `untestedAreas` field; the scan detail response has no such field, and the
reasons reach it only as prose on the gate's reason. So a scan that was refused permission
to run 120 of its checks read as a clean one. The harness now falls back to the gate, and
refuses to print "17 skipped" with no account of what was skipped.

---

# Found by pointing it at applications of a different shape

Everything above came from one application: Meridian Freight, server-rendered, 137 screens.
Three more targets were built because one application can only show the defects that
application's conventions reach — a client-rendered scheduler whose server sends an empty
shell, a 2004-style permit register behind an HTTP Basic challenge that changes state
through links, and a token-authenticated API. Thirteen defects follow, and the pattern in
them is sharper than the pattern above: **nine of the thirteen are the same mistake made in
a second place.** A rule the engine learned and the worker did not; a URL joined correctly
in one module and concatenated in another; an identity model implemented in the engine and
undone by two lines in the handler.

## 13. Discovery changed the application it was mapping

**Symptom.** After a crawl of the permit register, all three permits read `approved`. They
had been seeded as two submitted and one approved.

**Diagnosis.** `decide` carries a careful list of words meaning a control writes —
`approve` and `revoke` among them — and refuses to click any control whose name matches.
It hands an anchor with a destination to link following with the reason "it is an ordinary
link and is already followed", and link following tested nothing. Harmless where everything
that writes is a button. Not harmless on an application built before anti-forgery tokens
were normal, where `<a href="/approve.asp?id=1">Approve</a>` is how approving works.

**Fix.** Link following applies the same test, and the crawl says what it refused. Getting
the rule right took three attempts and the first two were worse than the bug: applying the
button vocabulary to links refused `New application`, `Fund transfer`, `Checkout`, `Save a
draft` and an upload — every one of which only opens a form — and a guard that hides half
the application is not a safe guard. What separates them is not vocabulary but whether the
link addresses a record: `/approve.asp?id=1` acts on something, `/checkout` opens a screen.
A narrow set of words acts on arrival with nothing to act on (delete, clear, reset, revoke,
sign out) and is refused anywhere.

## 14. Discovery never applied basic or bearer credentials

**Symptom.** A crawl of a Basic-protected application reported a successful sign-in and then
mapped nothing.

**Diagnosis.** `performLogin` answers "using header-based authentication" for `basicAuth`
and `bearerToken`, on the understanding that the context already carries them. Execution did
that. Discovery created its context with no credentials at all, so every page answered 401.
Nothing noticed because every target in the lab used a sign-in form.

**Fix.** One mapping from an auth config to context options, used by both callers.

## 15. A sign-in form that marks nothing required got a synthesised username

**Symptom.** Eleven failures on one application, all "the form is still shown; messages:
'Those details were not recognised.'"

**Diagnosis.** The password came from configuration and the username did not. The rule
required the field to be marked `required`, and the form — the normal shape for an
application that validates on the server — marks nothing required. Every test expecting a
successful sign-in then failed, reporting a correct refusal as a defect.

**Fix.** The username goes in the field that says it is the username, or the form's only
text field. A second text field beside it is left to synthesis rather than given the
username too.

## 16. The acceptance oracle could not see a client-side re-render

**Symptom.** 23 of 43 failures against the client-rendered target were submissions the
application had accepted and acted on.

**Diagnosis.** A submission counted as accepted when a confirmation appeared or the form
gave way. An application rendered in the browser does neither: a search form pushes
`?q=...` and redraws its results in place, leaving a new, identical, visible form and no
banner.

**Fix.** A route change counts, which is the same evidence as a navigation. And where even
the route does not change — a booking form whose new row appears in the table above it — a
redraw answering a request the application answered without failing counts. Only together:
an application that posts, is answered 201 and throws the submission away leaves the screen
identical and still fails, which is the defect class that pairing exists to protect.

## 17. A form with no action was assumed to POST, and to an endpoint it never called

**Symptom.** "expected at least 1 POST request(s) but saw 0 (no submission was sent at
all)" on a form that had sent its submission and rendered the answer. And "expected at
least 1 request to /api/session" on a booking form.

**Diagnosis.** Two guesses. `SubmitMethod` ignored the form's own method unless the form
also carried an action, so every action-less form was tested for a POST — a form without an
action submits to the current URL, which is HTML's default and not a sign of scripting.
`EndpointPath` took the first non-GET endpoint the form's page had called, which on a
client-rendered page is whichever one came first: the booking form was assigned the sign-in.

**Fix.** A declared method is believed. Where nothing declares one, the test checks that the
submission reached the server without asserting a verb. One correlated write endpoint is an
answer; several are a gap naming what the choice was between.

## 18. Structural findings were only ever a count

**Symptom.** A design run reported "6 structural finding(s)" and there was no way to read
one.

**Diagnosis.** The engine records a message, a code, a severity and a field for each. The
coverage response exposed the count per form, and nothing else did anything. Reading one
meant querying the database.

**Fix.** `GET /api/v1/applications/{id}/form-findings`, worst first. "Every decision
auditable" is not satisfied by the number 1.

## 19. Forty-three probe URLs were built by concatenation

**Symptom.** Twelve missing-header findings naming URLs like `/schedule/schedule` and
`/default.asp/list.asp`.

**Diagnosis.** Every check built its probe as `${baseUrl}${path}` with paths that are
absolute. Correct only while the base URL has no path of its own, which every target
happened to satisfy. Registered against `http://host/schedule`, a sign-in probe went to
`http://host/schedule/api/session`.

The consequences were not cosmetic. Those twelve findings described the 404 page rather than
the application and named URLs that do not exist. Worse, sign-in failed for all three
identities, so **twenty-three checks — every authorization and authentication check in the
profile — reported inconclusive for want of an identity.** The scan said so plainly in its
untested list; that was the honest report of a scan whose identities had been broken by URL
arithmetic.

**Fix.** An absolute path resolves against the origin: one helper, used everywhere, with
those three URLs as its first test cases. The worker had its own copy of the same mistake,
and a third lived in how a page was targeted (21).

## 20. The engine could not sign in to an HTTP Basic application

**Diagnosis.** It looked for a sign-in form on eight paths, posted JSON to seven endpoints,
took 401 from all fifteen and returned null — with the credentials in its own
configuration.

**Fix.** Basic is tried first, because a 401 carrying `WWW-Authenticate` is the server
stating the answer. The challenge is established before the header is sent: a Basic header
to an application that does not use Basic is ignored, and reading the 200 that follows as a
sign-in would hand every authorization comparison two anonymous requests to find identical.

## 21. A page reached by a query parameter was scanned at a URL that does not serve it

**Diagnosis.** A page's route is its path. A page reached by `?id=1` is only served at that
address, and the scan was pointed at `/view.asp` where the application serves
`/view.asp?id=1`. On the permit register `/view.asp` answers "no such permit", so the header
checks measured that 404 and the personal-data check read a page holding nothing.

**Fix.** A page the route alone cannot reach is named by the address it was served at.
Ordinary pages keep their route, which is what a reader wants in a report.

## 22. The worker discarded every identity that was not a cookie

**Symptom.** A scan of the Basic-protected register reported every authorization check "an
owning identity is needed", after the engine had been taught to sign in with Basic.

**Diagnosis.** Two lines. `if (!session?.cookie) give up`, and then
`{ ...identity, cookie: session.cookie }` — so a session with no Set-Cookie was thrown away,
and what survived reached every check with its headers dropped. The engine's identity model
was covered by tests; these two lines were not reachable from one.

**Fix.** Any session that can authenticate counts, its headers travel through one mapper
rather than ten literals, and the pair is exported so a test can reach it.

## 23. Every record of a route after the first was skipped as already visited

**Symptom.** "Every total equals the sum of its lines" passed on the permit register, where
one permit's fees deliberately do not add up.

**Diagnosis.** The key answering "have I visited this page" was the key answering "what
route shape is this". `/view.asp?id=1`, `?id=2` and `?id=3` all collapse to
`/view.asp?id={v}`, which is right for a shape and wrong for a visit. So the check ran
against permit 1, whose fees add up, passed, and never opened permit 2. One record per route
is how a data-integrity suite reports green on an application full of broken arithmetic.

**Fix.** Two keys. The visit key keeps identifiers and normalises only what is incidental;
the route shape is unchanged and still bounds how many instances get crawled.

## 24. The sensitive-data check looked only for secrets

**Diagnosis.** Password hashes, API keys, JWTs, private keys, connection strings — and
nothing else. A register printing every applicant's national insurance number in full to
every signed-in user was clean by that standard, and so would be a page listing customers'
card numbers.

**Fix.** Payment cards, IBANs and two national identifiers, each recognised by its own
check digits or issuing rules rather than by shape: Luhn, mod-97, the issued ranges. That
arithmetic is the whole reason the precision holds. Email addresses and telephone numbers
are deliberately absent — a support address in a footer is not a leak, and a detector that
reports one teaches its readers to skim. The check also ran anonymously, so behind a sign-in
it examined the sign-in page; it reads as an identity now.

## 25. A critical finding on every route of every client-rendered application

**Symptom.** Three criticals on a three-screen application: "protected data is served to an
unauthenticated caller", about a 244-byte document holding a script tag and nothing else.

**Diagnosis.** `authz.missing` asked whether the anonymous request was refused and read
"not refused" as "the data leaked". An application rendered in the browser answers 200 with
the same empty shell on every route; the data arrives over an API, which does refuse. Fifty
routes would have raised fifty.

**Fix.** A finding requires that something was served — JSON with fields, or markup with
more than a page title's worth of visible text. A JSON error envelope is not data; a shell
shipping kilobytes of bundled script is still a shell. Where nothing was served the answer
is inconclusive with the reason, not a pass, which would read as "checked, and safe".

## 26. Privilege escalation reported on every authenticated collection

**Symptom.** "clerk can reach a route intended for inspector", high severity, confirmed CWE
confidence, about the form clerks use to file applications.

**Diagnosis.** The check concluded a defect from "the privileged role got 200 and the lesser
role also got 200". Nothing in that says the route was meant to be restricted, and on any
real application most authenticated collections are reachable by every role — that is what a
collection is.

**Fix.** A route naming itself administrative still produces the finding, marked likely
rather than confirmed and saying in the finding that the naming is a convention to confirm.
Everything else is inconclusive, with the reason. The stronger check is the application's own
interface — a control the privileged user is shown and the lesser user is not — which needs
per-role discovery the engine does not have, and is named in the finding as the way to settle
it.

## 27. The wizard retention check looked only at the first step

**Symptom.** A booking wizard that empties step two's fields when you step back from step
three. 6,344 tests against the application, none of which asked.

**Diagnosis.** The check existed, under the name `previous-keeps-answers`, and advanced
through step one, pressed Back, and read step one's answers. Step one is the step the bug
spares: a wizard that re-renders a later step from its defaults rather than from the draft
loses step two and keeps step one, which is exactly the shape of the defect. The check also
read only text-like fields, and step two of that wizard holds numbers and a selector, so
even pointed at the right step it would have asserted nothing.

**Fix.** Every step that can be returned to gets its own test, and numbers, dates and
selects are read back alongside text — `assertValue` reads them all through the control's
own value. Passwords, checkboxes and radios stay out: a tick is not a value the control
reports, and a password field is deliberately not read back. A step that cannot be completed
is recorded as a gap naming the field, not skipped silently.

## 28. A test that never ran counted towards coverage

**Symptom.** Coverage above zero for an application QA NXT could not sign in to.

**Diagnosis.** `Blocked` was in the list of statuses that mean a test executed. The worker
sets that status precisely when a test did not: it stores "Preconditions were not met — "
with the sign-in failure, or "Not run: this test reloads the page, and this application signs
the user out on any page load". Both went into the numerator of the coverage percentage.

**Fix.** Blocked is not a verdict. It is still counted and still reported in its own column
and in `notRun`, which is where a test that could not run belongs. Coverage is the share of
tests that ran, and a blocked test did not run.

## 29. A check the engine declared impossible was only unimplemented

**Symptom.** Every saving form carried the gap "the stored record — QA NXT has no access to
the application's database, and a stored record is only observable where the application shows
it back", and a human task to go and look. The first thing any tester does after pressing Save
was recorded as out of reach.

**Diagnosis.** The sentence is true of the database and false of the page. An application that
answers a save with a redirect has chosen to show the record back, and the values it was given
should be in what it shows. Nothing was stopping the engine from reopening that page and
looking; the gap had simply been written once and never re-read.

**Fix.** `assertSavedValuesReadBack`, and a third verdict to make it honest. A redirect alone
is not evidence that the destination shows the record — a thank-you page shows none of the
submission — so a page showing nothing submitted produces no verdict rather than a finding,
and only a page showing part of the record is a defect. Without that distinction the check
would have reported every well-behaved post-redirect-get application for losing data, which
would have been the largest class of false finding in the product.

## 30. Two validation tests that passed whatever the application did

**Symptom.** The AI-fallback planner's "Submit with required fields empty" and "Reject an
invalid amount" scenarios passed against every application they were pointed at.

**Diagnosis.** Both closed by asserting the submit control was still visible. A submit
control is on screen whether the application refused the submission, accepted it and redrew
the form, or accepted it and did nothing at all. The same mistake was found and fixed on the
planner's happy path — the code even carries the comment explaining why, naming BUG-0016 —
and the two refusal scenarios beside it kept making it.

The oracles that answer the question properly were already written, already shown failing
against a lab of deliberate defects, and used by the deterministic engine only.

**Fix.** `assertFormRejected` and `assertFormAccepted`, pointed at the form element
discovery records. Where discovery did not record one there is nothing to point them at, so
the scenario asserts nothing and its stated expectation says so: asserting nothing is worse
coverage and better information than asserting something that cannot fail.

## 31. A long job was handed to a second worker while the first was still running it

**Symptom.** In the discovery log of a 150-page crawl, two lines twelve seconds apart:

```
[13:18:07.102Z] Stopped: the 900s exploration budget was reached.
[13:18:09.461Z] Starting from 2 URLs: the base URL plus 1 from your route list and the sitemap.
[13:18:10.151Z] Mapped /dashboard — 61 elements, 30 links, kind=dashboard
[13:18:19.388Z] Stopped: the control plane asked the crawl to stop — the run is no longer
                in flight: it finished as PartiallyCompleted.
```

A second crawl of the same application started, mapped two pages, and was stopped.

**Diagnosis.** A pending stream entry is re-delivered once it has been idle longer than the
visibility window, and "idle" is counted from its last delivery rather than from any sign of
life. The worker never sent one. The crawl's exploration budget was 900 seconds and the
visibility window's default is 900 seconds, so the job was reclaimed at the moment the first
attempt was finishing.

What stopped the two crawls running together was the control plane refusing a crawl whose run
was no longer in flight — an accident of this run's timing. A budget a little under the window
would have had two browsers mapping one application at once, double-ingesting its pages, and,
before the link guard, changing it twice.

**Fix.** The worker renews its claim every third of the visibility window while a job is in
flight: `XCLAIM` with a minimum idle time of zero, back to the same consumer, and `JUSTID` so
the delivery counter is not incremented — keeping a long job alive must not spend its retry
budget. The recovery this replaces still works: a worker that actually stops renewing has its
job reclaimed, which the test asserts in the same breath as the renewal.

## 32. Twelve defects for one form, titled the wrong thing

**Symptom.** A 6,344-test run produced twelve defects on one credit-note form, every one
titled "Raise a credit note: refuses a valid submission". Two other forms produced six each
with the same title.

**Diagnosis.** Two separate mistakes behind one number.

The form is shown to an account that may not raise credit notes, and the application says so
in the page. The oracle read it correctly and recorded it verbatim: *"Expected the submission
to be accepted, but the form is still shown; fields marked invalid: invoiceId, amountGbp,
reason; messages: "You do not have permission to raise credit notes."; no confirmation is
shown; the route did not change."* Nothing downstream drew the distinction between an
application refusing a value and an application refusing an account, so a correctly working
permission check was filed as a validation defect.

And the defect signature included the field each test happened to be varying. A refused
submission is refused whatever a boundary test was doing to the note's length, so twelve
tests with one cause between them became twelve defects.

**Fix.** The field is no longer part of the signature for a refused submission; the refusal
message still is, so two different refusals on one form remain two defects. And a refusal
whose message names a permission is titled for what it is: the form is shown to an account
the application will not accept it from, so nothing about its rules could be tested. The
vocabulary is deliberately narrow — "not allowed" is excluded, because an application that
says a date is not allowed is talking about the value.

## 33. A form that said the submission worked was filed as refusing it

**Symptom.** From the same run, two failures with the application's own confirmation quoted
inside them:

> fields marked invalid: dataset, dateFrom, dateTo; no error message is shown; confirmation:
> "Export of shipments queued. You will be emailed when it is ready."

> fields marked invalid: file; no error message is shown; confirmation: "Document uploaded."

**Diagnosis.** A server-rendered form that answers in place re-renders itself empty with a
confirmation above it. Every required field on it is then natively invalid — `valueMissing`,
because it is empty — and the oracle counted that as the application reporting a problem. So
the acceptance check failed beside the message saying the submission had been accepted.

**Fix.** An empty required field is not the application reporting anything; it is the
browser's static view of an empty box. `:user-invalid` is the distinction the platform
already draws: it matches only once the user has interacted with the field or tried to submit
the form. A blocked submission still reports its fields, a freshly rendered empty form does
not, and `aria-invalid` and every other kind of invalidity — a bad pattern, a number out of
range — count as before. Both halves are tested, because removing the false refusal must not
remove the real one.

## 34. A dropdown option that had moved on was filed against the application

**Symptom.** Twenty-six failures on one run reading *"Cannot select "inv-0004": that option is
not offered. The select has 25 option(s): ..."*, every one of them recorded as a defect in the
application.

**Diagnosis.** The worker is right to refuse: it will not invent a selection. The test was
built from the options the page had when it was mapped, and by the time the suite reaches it
the application lists a different set — because records in a dropdown are created and consumed
as the system is used, including by other tests in the same run. Nothing classified that
symptom, and an unclassified failure is treated as the application's fault.

`DataIssue` existed as a category, was described in the bug report as "the test's data does not
suit the environment", and was missing from the list of categories that are not product
defects — which cost nothing while no rule produced it.

**Fix.** A rule that recognises it, with the options the page does offer kept verbatim as the
evidence, and `DataIssue` added to the two lists of categories that are not application
defects. The suggested action is to generate again or pin the field to data the environment
always has, and the report still carries it so a select that genuinely lost its options is
readable rather than silent.

## 35. A token-authenticated application could only be visited as a stranger

**Symptom.** The fourth target — a JSON API with a bearer-token sign-in — was driven for the
first time and mapped three public pages, no forms and no endpoints. Every test it wrote
then failed.

**Diagnosis.** Two separate things, and the first one hid the second.

The lab server died mid-run. A scan sent a request for `//`, `new URL("//", base)` raises
`ERR_INVALID_URL`, and uncaught in a request handler that stops the process — so twenty-three
tests failed with `ECONNREFUSED` against a target that was no longer there. The product got
that part right: the classifier attributed all twenty-three to the environment and concluded
nothing about the application. The lab now answers 400, as a real server would.

Underneath it, the real gap. `bearerToken` wants a token somebody has already obtained and
pasted in. The ordinary shape of a JSON API is an endpoint that takes a username and a
password and answers with a token, and there was no way to describe that — so an application
built that way could only be mapped as an anonymous caller. The security engine had been
doing this exchange for its own probes since the HTTP Basic work; the browser-side
authenticator had never been taught it. The same pattern as nine of the entries above: a rule
one half of the product knows and the other does not.

**Fix.** A `tokenLogin` strategy. The endpoint, the field the token comes back in, the fields
the credentials go out in and the header it is sent in are all declared in the login flow,
with the common spellings tried when the description is silent. The exchange goes through the
page's own request context, so it shares the cookie jar and the proxy with the browser the
tests run in, and the token is set as a context-level header, which reaches the page's own
fetch calls and the worker's API steps alike.

**Measured.** 23 of 23 tests failing and 0 of 4 defects, to 25 tests with 19 passing and 1 of
4 — the reflected XSS, now found. Discovery's own log is the proof the sign-in works: it reads
"Signed in successfully", and `/api/orders`, which answers 403 to a caller with no token,
came back 200.

## 36. A JSON API was mapped as pages, so it had no attack surface

**Symptom.** With the token sign-in working, the order API was still 1 of 4: three pages,
**zero endpoints**, and the object-authorization check never selected. The planted defect is
that any signed-in caller can read any order — the check written for exactly that, against
identities configured with the orders they own.

**Diagnosis.** Three links in one chain, each hiding the next.

Endpoints were only ever recorded from XHR and fetch traffic, which is how a browser
application calls its API. Open the same URL directly and the browser calls it a document, so
`/api/orders` was filed as a page with no elements and no kind — and the attack surface, built
from endpoints, had nothing on it.

Then, with the endpoint recorded, there was still no path to test: the check needs a template
carrying an identifier, and nothing on the application links to `/api/orders/ord-1`. A
collection answers with the records it holds and points at none of them.

Then, with the instance visited, `normalizeUrl` left `ord-1` alone — correctly, because an
opaque string in a path is as likely to be a route name as an id, which is why the freight
work made the visit key keep it. So the surface held one order's address, not `/api/orders/{id}`.

And underneath all three, the flag that decides whether an endpoint is authenticated was
hard-coded to false on the new path. An authenticated endpoint taking an identifier is the
shape that implies the check; an anonymous one is not.

**Fix.** A navigation that answers JSON is recorded as the endpoint it is. The identifiers in
a collection become addresses the crawler tries — a hypothesis tested by a GET, bounded to a
few per collection, with a 404 recording nothing and saying so, because REST's shape is a
convention and not a rule. A URL the crawler built from a known identifier is templated on
that identifier's own value rather than on what the segment looks like: there is nothing to
infer when you put the id there yourself. And whether the request carried a session is read
from the request's own headers, which include the cookie and the Authorization header a token
sign-in set.

**Measured.** 0 of 4 to 2 of 4 on this target, with the planted object-authorization defect
found by the check meant for it: *"bob can read a resource owned by alice — parameter id —
CWE-639"*.

---

## 37. Two oracles reported their own unmet premise as a defect in the application

**Symptom.** None, in the ordinary sense. These two checks had never once fired against a
real target, so nothing was wrong with any run — which is exactly why reading them was the
only way to find this.

**What they do.** `assertHiddenMeansForbidden` and `assertStateForbidsAction` are the only
two steps in the engine that act on an absence: a control the page withholds, a transition
the page does not offer. Both begin by confirming the premise on the page, because a
question asked of the wrong record answers nothing. `assertHiddenMeansForbidden` checks the
control is still missing or disabled; `assertStateForbidsAction` checks the page still says
the record is cancelled, rejected, void.

**The defect.** Both raised `OracleError` when the premise did not hold, and `OracleError`
means the assertion failed — which the engine reports as a defect in the application under
test. So a control that had become available, or a record that had moved on, would have been
filed against the application as a broken permission or a broken state machine. The engine
already has the right verdict for this and has had since the read-back oracle: an oracle
that cannot be evaluated is `InconclusiveError`, the step is `skipped`, and it counts as no
coverage. These two predate it and were never moved over.

The two existing tests for these branches asserted the message and not the verdict, so they
passed whichever of the two the oracle produced. That is the fourth time this session a test
has been found asserting less than its name claims.

**Fix.** Both premise branches raise `InconclusiveError`, with the reason kept. The tests now
assert the verdict as well as the wording, and a third test asserts the counterpart — that an
accepted request is still a failure — so making premises inconclusive cannot quietly soften
the finding this family exists to report. Reverting the fix fails exactly those two tests.

**Why it matters beyond the two steps.** A false premise could only produce a false defect,
so the premise had to be kept narrow, and the narrow premise is part of why these checks
never fire. Making an unconfirmed premise cost a skip instead of a false accusation is what
makes a wider premise safe to supply.

---

## 38. A map that stopped early said so, but not by how much

**Symptom.** Five of freight's thirty-two planted defects sit on screens discovery never
opened, and the run that missed them reported success with 150 pages and one line of
explanation: *"Stopped: the 900s exploration budget was reached."*

**The defect.** That line says the map is partial. It does not say whether the budget cut
off four pages or four hundred, and a coverage figure computed over the pages that were
opened reads exactly the same either way. The crawler already has two careful notes doing
precisely this job elsewhere — one for links it would not follow because their own words say
they change something, one for a crawl thin enough to need accounting for — and the comment
above the second says why: *"a crawl that found nothing ends up looking like a crawl that
found everything."* All three budget stops were the one case that did not account for itself,
and the frontier is sitting in a local variable at the moment each of them breaks.

The quieter half is the per-route cap. `maxInstancesPerRouteShape` is 3, instances are taken
in crawl order, and each skip was logged one line at a time with no total. On freight that
cap is the whole reason FP_D17 is unreachable: a declaration's release page is only linked
while the record is still releasable, so three instances chosen by crawl order are three
records in the wrong state, and the page where the defect lives is never linked from
anywhere. Nothing in the report connected the cap to the missing screen.

**Fix.** Every budget stop records what was still queued — deduplicated on the crawl's own
visit key and filtered to what it had not already opened, so the number is pages the crawl
would have gone to and not queue bookkeeping — and reports the count with examples and what
to raise. The cap reports its own total per route shape, and says in the same breath that
instances are taken in crawl order, so a defect that only shows on a record in another state
will not be reached. Five tests in `partial-map-accounting.test.ts`, including one that the
crawl finishing cleanly must not trip, and one fixing the count at the three distinct pages
rather than the forty-five skip events that counting raw queue entries produced.

**What this does not do.** It does not reach the five screens. It makes a partial map say how
partial it is, which is what the house rule about evidence requires of it, and it names the
cap as a cause so the next change has a target instead of a hunch.

**A note on my own fixture.** The cap test first failed because its records were `rec-1`
through `rec-6`, and the crawler does not read a one-digit suffix as an identifier — six
pages, six route shapes, no cap. The product was right and the test was wrong; four-digit
ids, as a real application writes them, and it engaged.

---

## 39. Three records of the same route, chosen by document order

**Symptom.** The freight crawl mapped three declarations and the per-route cap stopped it
there. All three were in states the planted defect does not live in, and the one it needs — a
rejected declaration — was further down the list.

**Why that was not recoverable later.** The defect is that a rejected declaration can still
be released. The application draws the Release link only while the record is still
releasable (`customs.js:206`), so a rejected declaration's release page is linked from
nowhere: the only way to it is from the record itself, and the record was never opened. Zero
release pages were mapped on a 150-page crawl. Raising the cap would help by accident;
raising it enough to be sure would mean opening every record of every list.

**The defect.** The cap's reasoning — one more `/accounts/{id}` teaches nothing the first few
did not — is true of a column the records agree on and false of one they differ in. A
declaration that is rejected and a declaration that is accepted are not the same page shown
twice. The cap was right and the selection was arbitrary: whatever document order offered
first.

**Fix.** Where a list shows a column its records differ in by a few values, the crawl takes
one record of each value before a second of any. The column is chosen by its shape, not by a
vocabulary of status words: a column every row agrees on says nothing, a column where every
row differs is a reference or a date and spreading across it reproduces the order it
replaces, and a column taking a handful of values across many rows is the one a small
allowance can cover. The run names the column and the values it took.

The row values stay crawl state and never enter the map. A row on a customer list holds
names, emails and amounts, and the only thing the crawler needs from them is which records
differ; the values that reach the progress log are masked like any other content. A test
asserts the field is absent from the report.

**Measured.** On a six-record list with the interesting record last and an allowance of
three, the crawl opens one record of each of the three states and reaches the record document
order could not reach. Reverting the change fails exactly those tests. Fifteen tests, eleven
of them on the two pure functions, because the choice of column is where this would quietly
stop working in a refactor.

**What it does not do.** It does not reach the five freight screens: four of those are the
budget, and that is a configuration matter now that a partial map says how partial it is
(#38). This closes the one of the five the budget was never going to reach.

**Two of my own expectations were wrong before the code was.** A fixture using `rec-1`
through `rec-6` produced no cap at all, because the crawler does not read a one-digit suffix
as an identifier — correctly. And a two-row table was asserted to have a column worth
spreading across, which is impossible: with two rows a column either agrees or has one value
per row. The product was right both times.

---

## 40. A quarter of a run's failures were the application enforcing a permission

**Symptom.** The full freight run reported 971 failures. 258 of them — 27 per cent — read
like this:

> Expected the submission to be accepted, but the form is still shown; no field is marked
> invalid; messages: "You do not have permission to raise credit notes."

**The defect.** A test that asks *is a valid submission accepted?* has a premise: that the
signed-in identity is allowed to make it. The application answering "you do not have
permission" is that premise failing, and it is the application enforcing a rule — the
opposite of misbehaving. Every one of those 258 was filed as the application failing to
accept a valid submission.

The diagnosis layer already knew. Product defect 32 taught it to recognise a permission
refusal and stop titling these as twelve separate defects. What it did not do was change the
*verdict*: the step still failed, the execution still failed, and the count still said 971.
Correct diagnosis sitting on top of a wrong verdict.

**Fix.** The acceptance oracle reads a permission refusal as its own premise failing and
reports the third verdict — not evaluated — naming what to do about it, because the remedy is
an identity that holds the permission and not a change to the application. The vocabulary is
the same list the diagnosis layer uses and excludes "not allowed" for the same reason: an
application says "that is not allowed" about a value as readily as about a person, and
reading a validation message as a permission wall would turn a real validation defect into a
step that reports nothing.

Fifteen tests. Ten on the vocabulary, because that is where this goes wrong in both
directions, and two against a new form-lab fixture — a form the identity may not use, refused
with no field marked invalid — plus the counterpart asserting that a refusal about the
*value* is still a failure.

## 41. An option another test had consumed was filed against the application

**Symptom.** 89 of the same 971, in two shapes: `that option is not offered` where the
select was populated with other records, and `the select has no selectable options`.

**The defect.** The first shape is a record another test in the same run has acted on — an
invoice paid, a vehicle assigned. The engine cannot tell that from the application losing an
option it should offer, and of the two readings only one can be stated as fact: this test did
not run. It was reported as the application misbehaving. The run's own collector already
labelled 59 of them *"stale test data: an option an earlier test in this run removed"* and
they were counted as application failures anyway.

**Fix.** The populated-but-not-this-value branch reaches no conclusion, with the reason. The
empty-select branch stays a failure, because a required select with nothing in it is a
problem whoever caused it — asserted explicitly, so softening the first case cannot soften
the second with it.

**Together with 40**: 347 of 971 reported failures, 36 per cent, were not the application
behaving wrongly. The run's own summary said *"931 of 971 were the application behaving
wrongly — none of which matched a planted defect"*, which is the sentence that should have
been read twice the first time it was printed.

## 42. Playwright's trace scratch is per browser, and the run never released it

**Symptom.** Every browser-backed test began failing with `ERR_INSUFFICIENT_RESOURCES`. The
disk was at 100 per cent with 4.5MB free — found while running the test suite for the two
fixes above, which is how it was noticed at all.

**What was on it.** 13GB in the product's own artifact store, and 13GB in 45
`/tmp/playwright-artifacts-*` directories, one of them 11GB with 7GB of blobs.

**The defect.** A trace's screenshots and DOM snapshots are written into a scratch directory
that belongs to the *browser process* and is shared by every context on it. It is removed
when the browser closes. The executor closes its context after every execution — correctly,
for isolation — and that frees none of it. The pool launches one browser per engine and keeps
it for the life of the worker, so one browser process accumulated the blobs of every
discarded trace in the run.

Product defect 27 stopped *saving* traces for passing tests, which was right and which this
does not undo. It did not stop *recording* them, and the recording is what fills the disk.
The comment that fix left behind — "a product that cannot finish a real suite is not a
product" — turned out to be about a cost it had not found.

**Fix.** A pooled browser is retired after a bounded number of contexts, 150 by default, and
closed once its last context is gone — never before, because closing a browser closes the
contexts of tests still running on it. A retired browser waiting on a context leaked by a
crashed test is given up on after five minutes, and the pool closes any that remain on
shutdown. The count is a constructor parameter: it trades launch time against disk, and a
test should not have to create 150 contexts to show the trade is made. At a second a launch
against a few seconds a test it amortises to under one per cent.

**And the two fixes above cut the other half.** 347 executions that were failures are now
skipped, and `shouldRetainHeavyArtifacts` already keeps nothing for a skip. A third of the
run's kept artifacts were traces and videos of tests that had established nothing.

---

## 43. A quarter of the run was the application enforcing a rule its markup never declared

**Symptom.** After 40 and 41 were fixed, 249 of the freight run's 971 failures remained in
one shape, and reading four of them was enough:

> messages: "The to date cannot be before the from date."
> messages: "The claim cannot exceed the declared value of £7,609.52."
> messages: "Only 757 outstanding on PO-2026-801."
> messages: "The code AB is already in use."
> messages: "4 mandatory check(s) are not complete."

**The defect.** Every one of those is the application being right. The suite builds a
submission that satisfies every rule the form declares — required, type, length, range,
step, pattern, the options a select offers — and these refusals name something else
entirely: a balance, a uniqueness, a workflow precondition, an ordering between two fields.
None of it is in the markup. The application enforced a rule it knows and the form does not
state, the suite's data did not satisfy it, and each one was filed as the application failing
to accept a valid submission.

These are the same ceilings this project has been documenting one at a time — FP_D01 wants a
rule about a resulting balance, FP_D04 wants a uniqueness the page does not state. The engine
was walking into them 249 times a run and calling each one a defect.

**The line, and why it holds.** A refusal that names a rule is the suite's data not
satisfying it. A refusal that names nothing is the application discarding a submission, and
that stays a failure — the "silently discards" and "dead end" oracles depend on it. Of the
249, **not one** had the silent shape: the query that separates them returned 249 and 0.

**Checked before it was changed.** Softening an acceptance oracle could hide a planted
defect, so the nine that were detected were read first. Exactly one is a submission the
application wrongly accepted — FP_D02, delivery before collection — and its evidence is
*"Expected the submission to be refused, but it was accepted"*. That is `assertFormRejected`,
a different oracle, untouched. The other eight came from the calculation oracle, the
structural pass, error association, colour, horizontal scroll, the security scan and a
missing anti-forgery token. Nothing is hidden.

**Fix.** The step reaches no conclusion and quotes what the application said, because that
sentence is the output worth having: this form's unmodelled rule, in the application's own
words. A list of those sentences is a coverage report — the rules the suite cannot yet
design for — and it is strictly more useful than 249 defects that are not defects.

**What 40, 41 and 43 come to together.** 596 of 971 reported failures, 61 per cent, were not
the application behaving wrongly. The run's own summary said 931 of 971 were. The remaining
375 include the 153 `assertServerEnforces` findings, which are the oracle doing exactly its
job, and 40 the run already counted as the tool failing to drive the page.

**Still owed.** The quoted rules should become coverage-gap rows rather than living only in a
skipped step's reason. That is where this goes next; it is not built, and saying so is
cheaper than implying the gap closes itself.

---

## 44. A stack trace in a JSON body was invisible to the stack-trace detector

**Symptom.** `token-api` measured 2 of 4, with TA_D04 — *"An unparseable order id returns a
stack trace and absolute paths"* — reported as missed. The machinery for it had been built
the day before: a `checkErrorDisclosure` check and a stack-trace pattern widened from .NET
alone to Node, Java, Python, PHP and Ruby.

**What made it findable.** The check had fired. Reading the scan's own findings rather than
the score showed `api.error-disclosure` on `/api/orders/{id}` — but only the half that says
*"an unparseable identifier makes the endpoint fail rather than refuse"*. `checkErrorDisclosure`
raises two findings, and the stack-trace one, which is what TA_D04 is about, had matched
nothing.

**The defect, which is two.** The lab's 500 body, copied from the running target:

```
{"error":"Cannot read properties of undefined (reading 'total')",
 "stack":"Error: ...\n    at Server.<anonymous> (file:///home/user/AIRA/.../server.js:127:21)"}
```

First: `JSON.stringify` writes a newline as the two characters backslash and n. Every frame
in a JSON body is separated by an escape sequence, and the pattern anchored each frame on
`\n` — a real line break. So it could not see a trace in a JSON body at all, which is the
one place the leak matters most and the shape every JSON API produces.

Second: Node reports an ES-module frame as a `file://` URL, and the path pattern allowed a
Windows drive letter before the path but no URL scheme. That alternative would have dropped
every frame of a modern Node service even printed as text.

Both were introduced by me, in the fix that broadened the pattern beyond .NET. The widening
was correct about the vocabulary and wrong about the shape, and a test asserting it matched a
Node trace *as text* passed throughout.

**Fix.** A frame break is a real newline, an escaped one, or the start of the string. A frame
path may carry a URL scheme. The same treatment for the Python and PHP alternatives, which
were anchored the same way. Five tests, built from the body copied out of the running lab
rather than from one written to match the pattern — including a guard that the wider frame
break has not started reading prose as a trace, which matters more now and not less.
Reverting it fails three of them.

**The lesson, again.** A test written from the same understanding as the code it tests
confirms the understanding, not the code. The thing that found this was a target, a planted
defect and a score that disagreed with what the check claimed to do.

---

## 45. A failed sign-in was sent to a guessed address

**Symptom.** `token-api` reported TA_D03 — *"Failed sign-ins are never slowed or blocked"* —
as missed, with the lockout check reporting that it could conclude nothing.

**The defect.** Every authentication check works by making a sign-in fail and reading the
answer. With an HTML form the scanner finds and submits the real one. With no form, the whole
of that path was `POST /api/session` with `{username, password}`: a guess at the address and
a guess at the field names. token-api signs in at `POST /api/auth/token`, so six "failed
sign-ins" were six 404s. The control probe correctly noticed that no sign-in had taken place
and the check said so — honest, and about a conversation that never happened.

This is the hard-coded-convention class that a whole earlier sweep went looking for, and it
survived the sweep. The application had declared its endpoint, its field names and its token
header since token sign-in was built. None of it was passed to the scan.

**Fix.** The declared sign-in is resolved in one place in the API — the same place the attack
surface already used to put the endpoint on the surface — and travels on the scan job to the
engine, which uses it in preference to the guess. Field names are left unset rather than
defaulted there, so the one place that knows the usual spellings stays the one place that
tries them. An application that declared nothing is no worse off than before.

## 46. The guard against a false finding was suppressing a true one

**Symptom.** With the address fixed, TA_D03 was still missed.

**The defect.** The lockout check has a control probe, added because an application that
refuses every request before reading a password answers six failed sign-ins identically and
that is not a throttling result. The control was an empty submission: if every attempt and an
empty one answered the same, conclude nothing.

token-api answers a wrong password `401 {"error":"invalid_credentials"}`. It answers a
submission with no credentials at all **identically** — same status, same body. That is
reasonable behaviour and completely indistinguishable to a negative control, so the guard
fired and the planted defect went untested. The guard is right about the case it was built
for and wrong about every API that behaves correctly, which is most of them.

**Fix.** A positive control instead of a negative one: one sign-in known to be good. An
endpoint that accepts a correct password is evaluating credentials, so identical refusals of
wrong ones are failed sign-ins. It is sent first, so a threshold the failed attempts trip
cannot block the control itself. An endpoint that refuses even a correct password still
concludes nothing — the case the guard exists for — and with no password to hand the
empty-submission control stays reachable rather than becoming a silent no-op.

**Measured.** `auth.lockout` now reports *"6 consecutive failed sign-ins were never
throttled"* against the real endpoint.

**What these two have in common.** Both were a check that could not reach the thing it
claimed to test, and both reported that honestly. Nothing in the run looked broken: no false
finding, no crash, a scan that said it had concluded nothing and was telling the truth. The
only thing that found them was a planted defect sitting behind the honesty, and a score that
would not move.

---

## 47. A link discovery would not follow was a gap and never a target

**Symptom.** Five planted defects on three different applications, all reported missed or
partially matched, with no false finding and nothing in any run that looked broken:

| Defect | Application | The control |
| --- | --- | --- |
| FP_D11 | freight | a claim a viewer may settle |
| FP_D17 | freight | a rejected declaration anyone may release |
| FP_D19 | freight | an evidence upload |
| CS_D04 | clinic-spa | a cancel hidden from a receptionist and permitted by the endpoint |
| PL_D01 | permits-legacy | a permit approval that is a GET any role may issue |

**How they turned out to be one defect.** Each sits behind a control whose own words say it
changes something, and discovery refuses to follow those — correctly, because mapping an
application must not alter it — recording a gap that says so. The gap was the end of it. The
address never reached the attack surface, so nothing probed it. The clinic log says it in its
own words: *"Did not click 'Cancel' on /schedule: its label 'Cancel' reads like it changes
data."*

The authorized run is what made it unarguable. With state-changing interaction and
destructive checks turned on, permits-legacy reached 10 pages instead of 7 and 11 scan
targets instead of 8 — and `/approve.asp` collected four passive header findings and not one
authorization check, because it had become a *page* and never an *endpoint*. Authorization
alone was never going to be enough.

And the instance-spread fix had already done its part: the freight crawl recorded
`/customs/declarations/dec-0002/release` as a state-changing link, which means it had reached
a releasable declaration and found the link. It then correctly declined to open it, and the
address went into a gap rather than onto the surface.

**Fix.** Those links go on the surface as the GET endpoints they are, deduplicated against
anything already there, carrying the authorization checks and `api.unsafe-method`. That check
is implied elsewhere for DELETE — *"it is a destructive verb"* — and this is its mirror image:
a safe verb doing an unsafe thing, which is worse, because a browser, a crawler or a link
preview will issue a GET unasked. Whether they are scanned remains the scope's decision, as
it should; the surface's job was to stop hiding them.

The gap prefix is now one shared constant. Two spellings of it would have made the new code
find nothing and say nothing, which is the same failure in a new place.

**What this does not claim.** It is committed, tested and unmeasured: the freight run in
flight holds the API, and restarting it mid-measurement would throw the run away. Five
defects are *in scope* that were not; whether the checks then catch them is the next run's
answer, not this entry's.

## 48. A run whose configuration was refused carried on and looked configured

**Symptom.** None, which is the point. The freight pipeline printed `(patch 400)` and kept
going.

**The defect.** Every number the run is configured with — the page budget, the time budget,
the action budget, the interaction mode, the routes to open — travels in one PATCH. The
driver logged the status code and carried on regardless. A 400 left the application on its
defaults: a 1800-second budget silently became 180, navigation mode became links, 10,000
actions became 400, and the six listed routes were not listed at all.

Caught by reading back what had actually been stored instead of trusting the log line. The
run would have spent hours measuring something other than what it said it measured, and the
only sign was four characters in a line nobody reads twice.

**Fix.** A refused patch stops the run, with the API's own message. The cap it hit — ten
thousand actions — and the message naming it were both right; the invocation asked for more
than the product allows.

**Why it belongs in this list.** It is not a product defect, it is a measurement defect, and
this document exists because measurements are the only thing that has found any of the
others. A harness that misreports its own configuration can invalidate every number in here,
and that is worse than a bug in a check.

---

## 49. The fix reached the surface; the check to use it does not exist

**What changed.** With the fact and the refusal separated (47, and the correction to it),
permits-legacy now records `GET /approve.asp` and `GET /revoke.asp` as endpoints, in both
modes, and they are scanned: `api.rate-limit` ran against `/approve.asp`, which nothing had
ever done. The false coverage gap is gone — it is no longer written where the crawl did
follow the link, so the report no longer says a thing was untested that was tested.

**Why PL_D01 is still not detected, precisely.** It needs a finding that says *this GET
changed state*. Nothing in the catalogue says that.

- `authz.vertical` is implied and runs. It asks whether a lower-privileged identity can
  reach what a higher-privileged one can. On this application every role can approve, so
  both identities get the same answer, and the check has no way to know that approving ought
  to be privileged. That is a declared authorization model, which the page does not carry —
  the same class of ceiling as a declared business rule.
- `api.unsafe-method` sounds right and is not: it creates an object and then tries to DELETE
  it. Pointing that at `/approve.asp` would probe something else entirely, so the
  implication was removed again rather than left to produce a confident irrelevance.

**What would close it.** A check that issues the link as a low-privilege identity and
establishes, by observation rather than by the verb, that something changed — then reports a
state change reachable by a safe verb with no anti-forgery token. That is a real check worth
building and it is not built.

**Two claims made here and since found wrong, both about the same defect.**

The first said the check would close PL_D01 and clinic-spa's CS_D04 together, "which are the
same shape". They are not. clinic-spa cancels an appointment with
`POST /api/appointments/:id/cancel`, and a POST is not a safe verb, so nothing about that
defect is this one. The error was reasoning from both being "a thing the crawl would not
press" to their being the same finding; what they share is how they are reached, not what is
wrong with them. Built from this paragraph the check closes one defect, not two.

The second was the replacement for the first: that CS_D04 needs the element model for one
identity compared against another's, and so is a feature rather than a fix. Also written
without being tested, and also wrong.

The cause was three layers below either guess. Three mentions of "cancel" exist in the whole
clinic-spa fixture: the comment describing the defect, the button markup, and the server route.
No line of client code ever joined the second to the third. The lab drew a Cancel button that
called nothing, so the application never issued `POST /api/appointments/:id/cancel`, discovery
never observed it, the endpoint never reached the attack surface, and no authorization check
could be pointed at it. The product was behaving correctly throughout.

Wiring the control, which is what the fixture's own ground truth describes, and authorising
interaction put the endpoint on the surface on the first run and produced three findings
against it — `authz.readonly` reporting *"A read-only account can perform a write"*, which is
the planted defect, with `request.csrf` and `request.origin` beside it. clinic-spa went to
4 of 4, and the matcher joined it without a word of its ground truth being touched.

Two wrong sentences about one defect is the lesson worth keeping. Both times the reasoning was
sound and the premise was untested. The question that settled it was not about the crawler or
the identities or the verb; it was "does the application actually do the thing", and it went
unasked through three runs and two written explanations by someone who had just spent the day
insisting that a check must observe rather than assume.

**Built, and it closed the one it could.** `request.safe-verb-state-change` was written from
this paragraph, in the shape this paragraph describes, and permits-legacy moved from 3 of 4 to
4 of 4: the witness page read identically at 2,292 bytes twice, differed after the probe, and
the finding joined PL_D01 on route and wording as *"A GET changes state, and needs no
anti-forgery token to do it"*, CWE-352, observed as the viewer identity. clinic-spa stays at
3 of 4, because the second defect this entry promised to close is not this shape at all.

Which leaves the entry worth keeping for what it got right rather than for its conclusion. It
turned a mystery into a named, bounded piece of work with the reason the existing checks could
not cover it, and the check built from that description worked on the first scan that carried
it. It also asserted a second defect was the same without checking the verb, and that cost a
claim rather than a day.

---

## 50. Starting a run re-read the whole element model once per test

**Symptom.** Dispatch of the 7,774-test freight suite took 266.7 seconds. The previous fix had
stopped it outliving the client, which was the visible failure, and left the cost in place.

Measured from the run's `created_at` to the audit entry the service writes after the whole
dispatch loop completes. A first reading of 257 seconds used `started_at`, which is nine
seconds later because another service stamps it when the first execution actually begins —
while dispatch is still running, since the worker consumes jobs as they are enqueued. Both
numbers describe the same event; only the first is measured from the wrong end of it.

**Diagnosis.** Measured rather than assumed, which is the only reason it was found. Redis
stamps every stream entry with a millisecond timestamp, so the ids in the API log give the
gap between consecutive enqueues directly: a uniform 33.8ms, median 28, quartiles 24 and 33.
Flat, so a fixed per-iteration cost rather than contention. Redis itself was not it — 200
`XADD`s each paying for a new process and a new connection cost under 1ms of server time
apiece.

Three awaits were still inside the loop. The expensive one was not an N+1 at all but N times
a whole table: `LoadFingerprintsAsync` read every element of every page of the application,
for one execution. On the freight target that query returns 8,599 rows and measures 19.8ms,
so starting the suite spent about 150 of its 267 seconds reading the same rows back 7,602
times, before EF materialised any of them. It then scanned those 8,599 elements linearly for
each step of each execution: roughly 163 million comparisons across the run.

**Fix.** The element model is the same answer for every test of an application, so it is
loaded once per application and indexed by the ways a locator can name a control, which
retires the scan as well as the query. The test data set a case draws on is cached per set,
and the per-execution `cases.First` lookup — quadratic over the run — is a dictionary.

**How the fix is held.** The index is a separate type so its behaviour can be checked against
the scan it replaces rather than against itself: 570 generated cases cover every locator
strategy against values present and absent in a model with repeated roles, labels and names,
and each asserts the index returns the element the scan returned. The load is now ordered,
which the scan never was, so which of two identically-named controls a fingerprint describes
no longer depends on what the database happened to return.

**Measured, and the first attempt at measuring it was worthless.** The same 2,069-test suite
dispatched in 104.9 seconds on the fixed build — *slower* per test than the 266.7-second
baseline. The box was at load average 13, peaking at 21.5 on four cores, with a 230-page crawl
running and the kernel killing processes for memory. A wall-clock number collected in that
state says nothing about the code, and reporting it either way would have been a guess wearing
a decimal point.

So the method logs each time it loads a model, because how seldom it runs *is* the fix, and
that count is immune to how busy the machine is. Then both behaviours were timed against the
same suite, the same element model and the same idle box, by temporarily restoring the
per-execution load:

| | element model loads | dispatch | per test |
| --- | --- | --- | --- |
| Loaded per execution | 2,017 | 43.26 s | 20.91 ms |
| Loaded once per application | **1** | **3.79 s** | **1.83 ms** |

2,069 tests against a 3,068-element model, load average 2.4, no worker running so nothing
competed. 11.4 times faster, and the load count is the part that cannot be argued with: 2,017
reads of the same table became one.

The freight target's full model is 8,599 elements rather than 3,068, so the saving there is
larger again. That figure is not stated here, because it has not been measured — the crawl
that would produce it was the thing starving the box.

---

## 51. The attack surface skipped an address already on it instead of marking it

**Symptom.** permits-legacy measured 3 of 4 with state-changing interaction on and off, and
the `ChangesState` flag the previous fix added was never observed on any item.

**Diagnosis.** Discovery records a mutating-looking link as an endpoint whether or not the
crawl followed it. By the time the link list is applied to the surface the address is already
there as an ordinary-looking `GET`, so the dedupe dropped it — and the one fact the surface
was missing, that it changes state, was attached to nothing. This is the same mistake as
keying the surface off the crawl's refusal, one layer along: the fact and the record of the
refusal are different things, and only the fact belongs on the surface.

**Fix.** An address already on the surface is marked, not skipped.

---

## 52. Three links to one address produced three identical endpoint rows

**Symptom.** Meridian Freight carried `GET /shipments/shp-0008/cancel` three times.

**Diagnosis.** The insert loop checked for an existing row with a database query while every
row it had added was still pending in the change tracker, unsaved and therefore invisible to
that query.

**Fix.** The addresses added by the loop are tracked in the loop.

---

## 53. The page a link was seen on was recorded in prose and nowhere usable

**Symptom.** Nothing to witness a state change against.

**Diagnosis.** The crawler reports `foundOnUrl` for every mutating link it declines to
follow, and the ingest put it in the human-readable reason on a coverage gap. The endpoint
row has a field for exactly this — `TriggeredByPageId` — and it was left null.

**Fix.** The ingest resolves `foundOnUrl` to the page and sets it, and the surface carries
that page through to the checks as the page they may read before and after acting.

---

## 54. Checks were pointed at an address with the query stripped off

**Symptom.** On permits-legacy, `authz.missing`, `authz.vertical` and `api.excessive-data`
each reported, honestly and in detail, that they could not tell whether `/approve.asp` was
reachable, because the application answered 404 — and said the same again about `/revoke.asp`.
Six probes, three checks, two addresses, no coverage.

**Diagnosis.** The surface identifies an endpoint by a template built by stripping the query.
That is right for grouping — `/view.asp?id=1` and `/view.asp?id=2` are one endpoint — and
wrong for sending a request to an application that identifies a record in the query string,
as plenty of older ones do. Every check was issuing `/approve.asp` with no `id`. The page
genuinely does not exist, the 404 was genuine, and each check's inconclusive verdict was
correct about the address it was given and useless about the endpoint it was meant to test.
Nothing was broken and nothing was tested.

Worth separating from the checks' own behaviour: the third verdict worked exactly as
intended here. Three checks declined to draw a conclusion they had not earned, and said why,
which is what made the real fault findable at all. A suite that had reported those as passes
would have hidden it completely.

**Fix.** The address a check issues is resolved once, before dispatch, rather than in each of
the twenty-eight places a runner reaches for it — because every one of them would otherwise
have to remember, and the one that forgot would report a clean inconclusive against an
address that does not exist. Narrow on purpose: a template carrying a placeholder is left
alone, since the check substitutes into it itself, and the sample address is preferred only
when it carries a query the template dropped.

---

## 55. A scan reported its findings and nothing about what each check concluded

**Symptom.** `request.safe-verb-state-change` was configured, did not execute, and no stored
record anywhere said why. Establishing the reason took an hour of elimination.

**Diagnosis.** The worker builds a per-check outcome carrying exactly the needed sentence —
refused by the scope guard, inconclusive and why, or executed — and nothing logged it. The
scan's stored snapshot lists which checks executed, which is enough to know that one did not
and not enough to know why. For a product whose whole argument is that untested must never
look like tested, the reason a check could not conclude is the most useful line it produces,
and it was going nowhere.

**Fix.** Each check's outcome is logged as it finishes, with the note. It paid for itself
within one run: it is how defect 54 above was found, five minutes after the first scan that
carried it.

---

## 56. The check that had to observe a change ran after five probes that caused it

**Symptom.** permits-legacy went back to 3 of 4. `request.safe-verb-state-change` executed,
reached no verdict, and said why: *"/approve.asp?id=1 answered 200 and /list.asp is unchanged,
so this check saw no state change."*

**Diagnosis.** A consequence of 54, and one I mapped for one check and not for the rest.
Resolving the address a check issues gave *every* check the working address, and the
authorization and injection probes against `/approve.asp` are all `GET`s. The order they ran
in was the alphabetical order the surface happened to produce, and the observing check came
tenth of eleven:

```
authz.missing       owner 200, unauthenticated 401
authz.vertical      Both inspector and clerk reach /approve.asp?id=1 (200 and 200)
injection.sql       unbalanced quote answered 401 ... tautology returned ? row(s)
injection.command   metacharacter answered 401 with no shell error signature
injection.template  3 arithmetic marker(s) returned unevaluated
...
request.safe-verb-state-change   Not evaluated: ... /list.asp is unchanged
```

Every one of those is a legitimate probe asking whether the server refuses, and every one of
them approved the permit. By the tenth check the record had been approved five times, the
witness page could not move, and the check that existed to see the change reported — honestly
— that it had seen none. Of a change its own suite had already spent.

The withdrawal of `api.rate-limit` from these addresses, two commits earlier, was the same
problem recognised in one check. Fifteen approvals was obvious. Five was not, because each of
the five had a good reason to be there.

**Fix.** On an address the surface established changes state, the check that needs an
untouched record runs first. A clean prior state is a resource and the first probe consumes it,
so order is part of the result rather than an implementation detail. Reads are left in whatever
order they arrived, because there is no reason to reorder them and every reason not to.

**What it does not solve, stated rather than discovered later.** Two checks that both need an
untouched record cannot both have one. The set holds a single check today, and a second entry
would be a design problem rather than a list to extend.

---

## 57. A map never said it was one identity's view

**Symptom.** None, which is the point. Freight's `/claims/:id/settle` sat unreached across
every run and every report of this project, and nothing anywhere said why.

**Diagnosis.** Established with a control group rather than inferred. `ops.lead`, the account
the freight measurements sign in as, holds `role-operations`: `shipment:cancel` yes,
`claim:settle` no. An interactive crawl as that account reached `/shipments/:id/cancel` three
times over and never reached `/claims/:id/settle`. Not because it declined to press Settle —
the application does not render Settle for a role without the permission, so there was nothing
on the page to press. The same crawl as an administrator logged
`Found .../claims/clm-0001/settle by clicking "Settle"` on the first pass.

So a map is bounded by the identity that made it, and the reader of one had no way to learn
that. The crawl already reports its unopened frontier and its per-route caps, which are the
two limits anyone thought to report; this third one was invisible, and an invisible limit is
indistinguishable from no limit.

**Fix.** The crawl says so at the end, where the other limits are said: this map is what the
signed-in identity can see, a control the application does not render for that identity is on
no page here, and mapping again as an identity holding other permissions is how to find out
what that leaves out.

**What it deliberately does not do, twice over.** It does not name the identity. The first
version interpolated the username, the masker redacted it as the personal data it is, and the
note read *"This map is what \*\*\*REDACTED\*\*\* can see"* — worse than silence, because it
looks like information and carries none. Whoever reads it configured the identity; what they
could not see anywhere was that the map is bounded by it. And it does not count what it
missed: a control absent from the page leaves nothing to count, so any number would be
invented. Both are asserted by tests, because both are the kind of thing a later edit
helpfully adds back.

---

## 58. A check wrote the reason it could not run and the reporting threw it away

**Symptom.** `api.error-disclosure` was the one check on the freight scan that produced no
outcome anyone could read: *"Refused by the scope guard: unknown."* Nothing had been refused.

**Diagnosis.** Two mistakes in one line, and the per-check logging added in 55 is what made
either visible.

```js
return { skipped: true, decision: 'This endpoint takes no identifier, …', findings: [] };
```

`skipped` means the scope guard refused the request — the worker's note for it says exactly
that — and nothing was refused. The check cannot evaluate an endpoint with no identifier in
its path, which is what `inconclusive` is for. Reporting "not permitted" where the truth is
"not evaluable" inverts the one distinction this product is built on, and does it in the
reader's direction: a refusal sounds like a setting somebody can change.

And `decision` is the scope guard's decision object everywhere else it appears, so the worker
read `.reason` off a string, got `undefined`, and printed `unknown`. The check had written a
perfectly good sentence — *"this endpoint takes no identifier, so there is nothing to make
unparseable"* — and the reporting layer discarded it, which is the same fault as 55 one layer
along: a reason that exists and does not arrive.

It was the only check in the engine doing this. Swept rather than assumed: one occurrence of
`decision: '` in the whole package.

**Fix.** The check returns `inconclusive` with a `reason`, as the convention has it. The
worker reads the guard's `explanation` first, then its `reason`, tolerates a decision that is
itself a string, and when there is genuinely nothing says so — *"no reason was given, which is
itself worth fixing"* — rather than `unknown`, because the two are different and only one of
them is a bug in this file.

**The test pinned both mistakes**, asserting `skipped: true` and the sentence in `decision`.
It now asserts the corrected contract and says in the body why the old one was wrong, because
a test that pins a false statement is worse than no test: it defends the behaviour from the
next person who notices.

---

## 59. Two checks existed, ran, and were absent from the list that governs them

**Symptom.** None, which is the point. Both checks worked. `request.safe-verb-state-change`
found permits-legacy's GET-that-settles and `api.error-disclosure` found freight's stack
trace. Neither was in `SecurityChecks.All`.

**Diagnosis.** That list is not a catalogue, it is a gate. Two code paths read it:

```csharp
if (string.IsNullOrWhiteSpace(check) || !SecurityChecks.All.Contains(check))
{
    notes.Add($"An open {finding.Category} finding names no known check ('{finding.TestId}'), "
            + "so nothing could be selected to cover it. It is not being re-tested by this run.");
    continue;
}
```

That block exists for one reason, stated two lines below it: *"a check that found something
and then stopped running is how a regression hides."* An open finding keeps its own check
selected whatever the change touched. A check absent from `All` fails that membership test, so
the finding it raised reads as naming an unknown check and is dropped from selection. The
permits-legacy CWE-352 finding, earned the same week, would not have been re-tested by the
next change-driven scan — defeated by its own safeguard, through the omission of one
identifier from one array.

The class's own doc comment had already named this failure: *"a check named one way in the
selector and another way in the scan record produces a gate that reports full coverage from a
scan that ran nothing."* Absent is worse than misnamed. A misnamed check is in the universe
and wrong about itself; an absent one cannot be reported as untested, because as far as the
coverage arithmetic is concerned it does not exist.

**Why nothing caught it.** The guard was there and was correct. `SECPL-027` compares the
platform's vocabulary against the engine's, in both directions, and would have failed on
either check. It asks the running platform for its list over HTTP, so it runs when somebody
runs the whole product verification and not otherwise. Nobody had. A guard that only fires in
the expensive suite is a guard against the wrong thing.

Read off disk, the drift was: 34 constants declared, 33 in `All`, 32 in the engine's mirror.

**Fix.** Three parts, because the omission and the reason it survived are different faults.

- `StateChangeBySafeVerb` added to `All`; `api.error-disclosure` and
  `request.safe-verb-state-change` added to the engine's mirror. The two lists are now
  identical at 34.
- A C# test that reads the declared constants by reflection and asserts every one appears in
  `All`. It repeats no names, so a check added without being listed fails here rather than in
  a scan.
- A node test that reads the C# source off disk and compares the two lists. No database, no
  API, no browser: it runs with the engine package's own suite, which is the cheapest suite
  that could possibly catch this. It does not replace `SECPL-027`, which proves the *running*
  platform serves what its source declares — something a file read cannot establish.

**Both guards were checked for sensitivity rather than assumed.** The C# test failed before
the one-line fix and passes after. The node test was run against a deliberately mutated
mirror, reported *"only in the platform: request.safe-verb-state-change"*, and went green when
the mirror was restored. A guard that has only ever been seen passing is not known to work.

---

## 60. Personal data in a URL was never a finding, only personal data in a body

**Symptom.** FP_D32, a customer contact search that submits an email address by GET, was
missed by every scan. No check in the engine asked the question.

**Diagnosis.** The sensitive-data check has this in its own file, and it is right:

> Email addresses and telephone numbers are deliberately absent. A support address in a
> footer is not a leak, and a detector that reports one teaches its readers to skim — which
> costs more than the finding is worth.

That reasoning holds for a response body and does not transfer to a URL. An address in a body
is read by whoever was already entitled to the page. The same address in a query string is
written to the web server's access log, every proxy log in between, the browser history of
what may be a shared terminal, and the `Referer` header of every request the page then makes
to a third party. The data has left the conversation it was part of. Same data, different
exposure, and the second one is CWE-598.

So this is not a correction of that decision. It is the question that decision did not cover.

**Fix.** A new check, `passive.pii-in-url`, on two kinds of evidence, neither of which is a
guess about a value:

- A query parameter whose *name* says what it holds. The name is better evidence than the
  contents: a value that looks like an email in one record may be empty in the next, and the
  parameter is a leak either way. A validated value raises confidence when one is there and
  its absence never lowers the finding.
- A form that will submit such a field by GET, read from the page's own markup — so it is
  found before anyone has used it. **A form with no method attribute submits by GET**, which
  is how most instances arrive: nobody chose it, and the check says so in the finding.

The name list is deliberately short. Every entry is a name whose only ordinary meaning is
personal data about an identifiable person: not `name`, which is as often a product's, nor
`id`, `account` or `reference`. A test holds fourteen ordinary parameter names — `q`, `id`,
`name`, `page`, `tier`, `reference`, `customerId`, `search` and the rest — and asserts every
one stays quiet, because a check that reports them all would be read once and skipped
thereafter.

**Measured against the live application, both ways.**

```
defect ON : 1 finding  — A form on /customers submits contactEmail by GET   (CWE-598)
defect OFF: 0 findings — the same form, method="post"
```

The control group is the half that matters: with the planted defect switched off the markup
becomes a POST and the check goes silent. Pointed at the address the form produces,
`/customers?contactEmail=…`, it raises both findings and gives the one with a real value in
it Medium confidence against the markup-only Low — the confidence model doing its job
unprompted.

The value itself is never written into a finding, and a test asserts that by searching the
serialised output for it.

---

## 62. The cookie check read the one request that issues no session cookie

**Symptom.** FP_D30 — the "remember me" branch reissuing the session cookie without HttpOnly —
was missed by every scan. `passive.cookies` ran, reported nothing, and looked clean.

**Diagnosis.** The check did one passive GET of the page under test and judged whatever
`Set-Cookie` came back. A page GET is close to the only request that does *not* issue a session
cookie: the cookie worth judging is minted by the authentication response, which this check
never made. It was looking at the wrong exchange and reporting a clean result from it.

The same fault had already been found and fixed one check along. `passive.sensitive-data`
carries this comment:

> Read as a signed-in identity where the job carries one. Anonymously, this check examined
> whatever an application shows a stranger — on anything behind a sign-in, the sign-in page —
> and reported it clean.

Cookies was left behind.

And one authentication exchange would not have been enough. `readSignInForm` had this:

```js
if (type === 'checkbox' || type === 'radio') continue;   // left as the form defaults
```

Leaving the box unticked is right — a scan should authenticate the way the form does. Throwing
away the fact that the box exists is not. A form offering "keep me signed in" has two
authentication paths, they are often written by different people at different times, and that
is how one of them ends up assembling its `Set-Cookie` by hand and losing `HttpOnly` doing it.

**Fix.** `signInExchanges` returns one exchange per way the form will authenticate: the default
submission, then one per optional control, each on its own rather than in combination, capped
so the number of requests is not decided by how many boxes somebody put on a login page. The
cookie check judges all of them and names which branch set the cookie, because "the session
cookie lacks HttpOnly" and "it lacks HttpOnly when you tick remember me" are different bugs to
go and fix.

**Three things fell out of it.**

A check that saw no cookies used to return exactly what a check that saw well-configured ones
returned. "Correct" and "never looked at" read identically. It is now `inconclusive` with the
reason, in three forms: credentials were examined and no session cookie appeared, credentials
were supplied but no sign-in form was found to use them on, or no credentials were given at
all. They are different states and a reader can act on each.

`attributesOf` only matched `name="value"`, so a bare HTML boolean — `checked`, `required`,
`disabled`, `readonly` — was invisible. A pre-ticked checkbox read identically to an unticked
one, and the loop above dropped it from the submission entirely, so the scan quietly signed in
differently from the form for any application that pre-ticks one.

**Measured on the live application.** The scan reports, twice:

```
[medium] Session cookie "lab_session" is missing HttpOnly when "remember" is enabled
```

The two headers side by side, from the same endpoint, are the whole defect:

```
no remember-me:   lab_session=…; Path=/; HttpOnly; SameSite=Lax
with remember-me: lab_session=…; Path=/; Max-Age=2592000; SameSite=Lax
```

---

## 63. A comparison check was handed one identity twice and called it inconclusive

**Symptom.** `authz.vertical` reported on five freight targets: *"Both administrator and
administrator reach this route."* Nothing had gone wrong, as far as the report was concerned.

**Diagnosis.** The worker resolves four identity slots. `privileged` and `readOnly` matched on
the role the caller declared — one of them had already been fixed once for only recognising
"admin" when the documentation said "privileged". `owner` and `intruder` were left taking
whatever came first and second:

```ts
const owner = (context: ScanContext) => [...context.identities.values()][0];
const intruder = (context: ScanContext) => [...context.identities.values()][1];
```

The freight launcher declares `privileged`, `owner`, `readonly`, in that order, which is the
order its own documentation uses. So `owner` returned the administrator, and `authz.vertical`,
which asks for the privileged identity and a lesser one, got the administrator twice. It
compared him with himself and reported that both roles reached the route — on evidence that
could not have come out any other way.

**This is the worst shape a false negative can take.** It was not a wrong finding, which
somebody would check. It was `inconclusive`, with a true and reasonable sentence attached
about most routes being reachable by every role — a limitation a reader would accept, standing
in for a check that could never have failed. The lesser identity held every privilege.

**Fix.** Both sides, because either alone leaves the hole.

The worker resolves every slot by declared role, falling back to position, and the lesser
identity for a vertical comparison is explicitly not the privileged one. The resolvers are
exported so a test can reach them, for the same reason `asActor` already was.

The engine refuses the comparison itself rather than trusting its caller. `checkBola`,
`checkVerticalEscalation` and `checkReadOnlyWrite` all establish that they have two distinct
identities first, and say how they know: the same object, the same label, the same session
cookie, or identical authentication headers. Label alone is not enough — a caller may hand the
same credential under two names. A refused comparison issues no request, which a test asserts
by giving it a scanner that throws.

**Verified on the live application.** Before: five occurrences of "administrator and
administrator". After: none, and the comparison reads "administrator and operations" — two
identities, so the check can now fail.

**A test's failure message is the bug in one line.** Reverting `owner` to position with the
test in place prints:

```
expected 'administrator' not to be 'administrator'
```

---

## 64. The check that finds an IDOR had never run

**Symptom.** `authz.bola` reported *"No resource belonging to the owning identity was supplied,
so there is nothing for another identity to try to read"* on every target of every run. FP_D12,
a planted IDOR, sat untested.

**Diagnosis.** The check is honest and the message is correct: it needs to know which record is
the owner's, and nothing ever told it. Every scan driver in this project declares identities as
label, username, password and role, because that is what signing in needs. `resourceId` is in
the type and no caller sets it.

**Fix.** The product already knows a record the identity can see. Discovery walks the
application *signed in*, so every address it recorded is one that identity reached and was
shown. `identifierFromSample` reads the concrete identifier off the sample URL the surface
already carries, and the bola runner uses it when no resource was declared.

A declared `resourceId` still wins: a caller who knows which record belongs to whom is a better
authority than a crawl.

**And the first version of this fix manufactured a false positive.** Measured against the live
application with two real identities, it reported:

```
CWE-639 | readonly can read a resource owned by ops.lead
```

The application is right and the finding was wrong. `/api/shipments/{id}` has no ownership
check because shipments do not belong to users, `role-viewer` holds `shipment:read` by design,
and a read-only auditor reading a shipment is the feature. **The control group is what caught
it: the finding persisted with the planted defect switched off.** Had I checked only that the
defect was now found, this would have shipped — a scanner reporting an IDOR on every record two
roles may legitimately share, which is worse than one that reports none.

The mistake was treating two halves of a premise as one. BOLA needs a record that one identity
may see *and another must not*, and an address the crawl reached establishes only the first
half. The vertical-escalation check already had this written down — *"Both roles reached it.
That is only a defect if the route was meant to be restricted, and nothing observed here says
it was"* — and I did not carry it across.

So a derived resource now carries `resourceOwnership: 'assumed'` and cannot found a finding. It
can still establish a **pass**, which is what the derivation is for: an endpoint that refuses
the second identity is access control working, and that verdict was previously unreachable.
When both read the record, the check says what is actually missing:

> Not evaluated: ops.lead and readonly both read shp-0001, and nothing establishes that it was
> private to the first. Its identifier was taken from an address discovery reached, which shows
> the record is visible to that identity and says nothing about whether the other was meant to
> see it — and a record two roles may both read is the ordinary case. Name a resource one
> identity owns, or map the application again as each identity and compare what each is shown.

That is more useful than the sentence it replaces, because the identifier is no longer what is
missing. **FP_D12 is therefore not claimed as found**, and the claim earlier in this session
that it was is withdrawn.

The matching is per path segment rather than by regex over the whole string, because the
failure that matters here is a *wrong* identifier, not a missing one — a check pointed at the
wrong record produces a finding or a clean result that means nothing. A sample that does not
line up with the template segment for segment yields nothing, as do a template with two
placeholders, a sample that is itself still a template, and a literal segment that disagrees.

---

## 65. The oracle that names a defect in its own error message could not report it

**Symptom.** FP_D10 — a listing whose count is computed before the filter is applied — was
missed. The product generates 5,709 tests named *"counts the rows it shows"*, one ran on
`/shipments`, and it passed.

**Diagnosis.** It passed correctly. The unfiltered page shows 25 rows of 40 and states 40,
which is what a pager is for. The defect only shows once a filter has removed rows, and
nothing ever filtered. The test opens the page and asserts.

So the first fault is that the one arrangement where the defect is visible was never visited —
while the oracle's own error message describes it exactly:

> A count and a list that disagree mean one of them is built from the wrong collection; the
> usual cause is **counting before filtering, which leaves the heading and the pager
> advertising rows the filter has already removed.**

**And pointing it at a filtered page was not enough.** Measured, with a browser, against the
live application: `/shipments?status=delivered` (4 rows, states 40) and
`/shipments?q=zzzznomatch` (0 rows, states 40) both passed. Two guards, each written against
a real false positive, between them made the oracle blind to its own subject.

```ts
const shown = snapshot.largestTableRows;
if (shown === 0) return found;        // ← discards the most informative case there is
...
if (snapshot.hasPagination) continue; // ← and freight's listing always renders a pager
```

The first was reaching for "this page has no table, so there is nothing to count" and was
written as "no rows", which also silences a filter that matched nothing — a result set with
nothing in it, beside a heading still advertising the whole population. The second is sound
for a bare claim on a paginated page, where the other rows are legitimately elsewhere, and it
applies to every page in this application.

**A third thing had to be true and wasn't.** Many applications, this one included, render an
empty state *instead of* an empty table:

```html
<div class="empty" data-testid="shipments-empty">No shipments match zzzznomatch.</div>
```

So "no table" and "not a listing" are not the same thing, and a page reading *"No shipments
match"* beside a heading advertising forty of them looked exactly like a page that was never a
listing at all. Recognising the empty state is what finally made the case judgeable.

**Fix.**

The snapshot now carries `hasTable`, `hasEmptyState` and `pagesClaimed`. Nothing is counted
only where the page is not a listing at all. Two new rules cover the empty case, and neither
needs to know the page size:

- A positive count stated beside an empty table or empty state. Pagination does not excuse it:
  no pager, however many pages it offers, makes the first page of a non-empty result set empty.
- A pager claiming more than one page while the first is empty. That is the page asserting its
  result set does not fit on one page, contradicted by what it rendered, on its own evidence.

And a new test, `count-matches-filtered`, navigates to the listing with its search parameter
set to a value no data contains — fixed rather than random, so a failure reproduces by pasting
the URL — and then asserts. Where discovery recorded no such field, it records a coverage gap
instead of a test, because a parameter the application ignores produces an unfiltered page and
a pass that establishes nothing.

**Measured on the live application, both ways.**

```
defect ON   /shipments                    PASS   (25 of 40 with a pager: correct)
            /shipments?status=delivered   PASS   (needs the page size; see below)
            /shipments?q=zzzznomatch      FAIL   "page 1 of 2" — the pager says there are 2
                                                 pages, so the first one cannot be empty,
                                                 but 0 row(s) are shown
defect OFF  all three                     PASS
```

**What this still cannot do**, stated rather than left to be discovered: the four-row case.
`?status=delivered` shows 4 rows under a pager claiming two pages, which is wrong, and proving
it needs the page size — knowable only by comparing against another page or by following the
pager to an empty page 2. The oracle judges one page at a time and says nothing here rather
than guessing. The zero-match filter is the probe that works without that knowledge, which is
why the test uses it.

---

## 66. The duplicate-submission test counted requests the browser sent, not orders the server placed

**Symptom.** FP_D16 — submitting the booking form twice creates two consignments — was missed.
The product generates 648 tests named *"sends one submission when the submit control is pressed
twice quickly"*, one ran on the booking form, and it passed.

**Diagnosis.** The assertion is on the wire, not on the application:

```csharp
var requests = JsonSerializer.Serialize(new { method, urlContains = path, maxCount = 1, countUnrefusedOnly = true });
...
new(BrowserActionType.AssertRequests, $"Confirm at most one {method} was sent", Value: requests)
```

Press submit twice, 120 ms apart, and assert at most one submission reached the server. When
the page's own script disables the button after the first press, one request goes out,
`maxCount: 1` is satisfied, and the test passes — having established that *this browser*
would not send the second. The handler, which is the only place the guard can do any good,
was never asked the question.

**The product's own test lab proves the distinction**, and had it the wrong way round. The
form-lab `/checkout` form is described as *"Order form whose submit control disables itself,
so a double click places one order"*, and its guard is:

```js
guarded.addEventListener('submit', () => {
  const button = guarded.querySelector('button[type=submit]');
  setTimeout(() => { button.disabled = true; ... });
});
```

That is all of it. Asked directly, with one token and one cookie — which is exactly what two
presses send — the endpoint places an order every time:

```
POST /checkout → 303  location: /checkout/done?ref=CHE-0003
POST /checkout → 303  location: /checkout/done?ref=CHE-0004
```

Two orders. The oracle test asserting a pass there was asserting a fact about Chromium.

**Fix.** A request expectation can now state how many requests the test was *trying* to
cause, separately from how many it will allow. The two are different questions, and the
duplicate-submission test needs both: it allows one submission to succeed and needs two to
arrive, because judging what a handler does with a second submission requires a second
submission to reach it.

Fewer than that and the premise did not hold, so it reports inconclusive with the reason —
*"the page prevented the rest in the browser, which is worth having and is not the same thing:
anything that is not this browser can still send them"* — rather than a pass.

Counted before the `countUnrefusedOnly` filter, deliberately. A second submission the server
*refused* is still a second submission that reached it, and that is the application working.

**What this changes in practice.** Three outcomes where there were two:

| what happened | before | after |
| --- | --- | --- |
| two reached the server, one record | pass | pass |
| two reached the server, two records | fail | fail |
| the page stopped the second | **pass** | **inconclusive** |

Only the third row moved, and it is the row that was lying. The test on freight's booking form
is in that row, which is why FP_D16 was missed: not a wrong answer, an answer to a question
nobody asked.

**Not claimed.** FP_D16 itself is not confirmed by this. Two attempts to exercise it through
the booking wizard were contaminated — the first by the draft being cleared after a confirm,
so a second sequential confirm creates an *empty* consignment rather than a duplicate, and the
second by seeded records matching the probe's own identifying fields. Both were withdrawn
rather than written up. What is established is read from the product's source and from
form-lab's endpoint: the oracle asserts the wrong thing, and the shape of application it
passes on is one that books twice.

**A fixture fault found on the way**, recorded because it is mine: the freight booking handler
does not re-validate at its confirm step, so a POST with no draft behind it creates a
consignment with no customer, no pieces and no weight. Several such records exist in the lab's
state from earlier runs.

---

## 67. The new personal-data check, measured end to end, and what the same run did not establish

**What the scan found.** `passive.pii-in-url`, added as defect 60, now runs as part of an
ordinary freight scan: 32 of 32 implied checks, up from 31, with 25 executed over 1,736
requests. It reports:

```
[critical] A form on /customers submits contactEmail by GET
    category PersonalDataInUrl   /customers
    CWE-598 · A01:2021
```

FP_D32, found by the product's own scan rather than by a harness calling the check directly.
The cookie finding from defect 62 appears in the same run, twice — *"Session cookie
`lab_session` is missing HttpOnly when `remember` is enabled"* — so both fixes hold in place.

**What the same run did not establish, and why.** `authz.bola` ran on one target,
`/api/view?path={v}`, whose identifier sits in a query parameter rather than a path segment, so
nothing could be derived for it. `/api/shipments/{id}` — the one FP_D12 needs — was not in the
surface at all. The crawl recorded **two** API endpoints for this application, because
discovery finished `partiallyCompleted` at 69 pages against the 185 a full map reaches.

**Correction.** This paragraph first called that the breadth-against-depth trade recorded
elsewhere in this document. It was not, and the run said so in its own words. See defect 71:
the crawl stopped on a 400-action budget this scan driver never set, at 69 of the 180 pages it
asked for, in 434 of the 1500 seconds it allowed. The ceiling was a default in the harness, not
a property of crawling.

**A discovery fault found while looking.** The endpoint templates include these:

```
/api/shipments/shp-0001/{id}   sample: /api/shipments/shp-0001/BOOKED
/api/shipments/shp-0002/{id}   sample: /api/shipments/shp-0002/BOOKED
/api/shipments/shp-0003/{id}   sample: /api/shipments/shp-0003/BOOKED
```

The application has one route here, `/api/shipments/:id`. The parameteriser kept the record
identifier as a literal and turned the status value into the parameter — backwards, and it
names the result `{id}`. One template per record follows, so the surface fills with
near-duplicates of an endpoint that does not exist, while the real one is a separate row that a
shorter crawl may miss entirely. Not yet fixed: recorded here with the evidence, because the
next thing to do about FP_D12 is this rather than another scan.

---

## 68. A guess the application refused was recorded as an endpoint

**Symptom.** Twelve rows on freight's attack surface for a route that does not exist:

```
/api/shipments/shp-0001/{id}   sample: /api/shipments/shp-0001/BOOKED   404
/api/shipments/shp-0002/{id}   sample: /api/shipments/shp-0002/BOOKED   404
/api/shipments/shp-0003/{id}   sample: /api/shipments/shp-0003/BOOKED   404
```

The application has one route here, `/api/shipments/:id`. Every one of those answered 404.

**Diagnosis.** Reading identifiers out of a collection and appending them is how the crawler
puts instance endpoints on the surface, and it is a good idea: REST's shape is a convention, so
the guess is tested with a GET rather than assumed. The handling of the answer was wrong.

"BOOKED" is not a record identifier. It is the `code` of the first entry in a shipment's
`events` array, and `identifiersIn` reads a nested array as a collection and `code` as its
record identifier. Reproduced exactly, on the live application's own response:

```
identifiers harvested from one shipment record: [ 'BOOKED' ]
```

So the crawler asked for `/api/shipments/shp-0001/BOOKED`, the application said 404 — and it
was recorded as an endpoint anyway, because the 404 body is JSON and the recording happens
before the status is looked at. The comment above it is right about the case it was written
for and was carrying more than it should:

> The endpoint, whatever it answered: an API that 403s is still an API, and the surface wants
> to know it is there.

A 403 on an invented URL means the route is there and refused, which the surface does want. A
404 means it was never there.

**Why it costs more than tidiness.** The templates are named `{id}`, so they read as record
endpoints to anyone and anything selecting by shape. One is produced per record, so the surface
fills with near-duplicates of a route that does not exist — and under a page or time cap those
displace real ones. `/api/shipments/{id}`, the single row an object-level authorization check
needs, is one entry among them that a short crawl can miss entirely. It did: the scan in defect
67 recorded two API endpoints for freight and that was not one of them.

**Fix.** A URL the crawler built itself — `instanceId` is set only for those — that answers 404
is not recorded as an endpoint. The note says so, because a hypothesis that failed is still
information. A 404 on a URL the *application* linked to is a dead link, which is a different
report and still reaches the notes.

The harvesting is left alone deliberately. Teaching `identifiersIn` that a record's nested
array is not a collection of that record's own instances would be a second change with its own
regression surface across four other targets, and it is not needed: the hypothesis is tested,
and testing it is what makes the answer available. The 404 gate is right whatever gets
harvested.

**The test was wrong before it was right.** The first version passed with the fix disabled —
worthless. Its fixture served records of `{ id, status, reference }`, and nothing in that shape
produces the fabrication. Rebuilt faithfully, with the nested `events` array carrying a `code`,
it fails with the gate removed:

```
× no endpoint is recorded for a route the application answered 404 for  → expected [ …(2) ] to deeply equal []
× no template is built below a record, where there is no route          → expected [ …(2) ] to deeply equal []
```

and passes with it restored. It drives the real crawler in a real browser against a real
server, so the mechanism under test is the one that ran against freight.

**Not claimed:** that freight's surface is now clean. That needs another full crawl, which is
eighteen minutes and has not been run since the fix. What is established is the mechanism, in
the crawler, with a test that fails without it.

---

## 69. A whole class of rule the engine was silent about

**Symptom.** FP_D04 — two invoices carrying the same reference — was missed, and the
measurement could not even score it. There is no uniqueness test anywhere in the product: a
search for one found 25 test names containing "duplicate", every one of them a form accepting
the literal string *"Duplicate invoice"* as a **Reason**.

**The defect is real and observable.** Measured both ways on the live application:

```
defect on    submit 1: "Invoice MF-U-9560 raised."    submit 2: "Invoice MF-U-9560 raised."
defect off   submit 1: "Invoice MF-U-16963 raised."   submit 2: "Invoice MF-U-16963 already exists."
```

Two submissions of one form, and the application's own words distinguish the cases. The engine
could perform that and does not.

**Why it is not simply asserted.** Because the engine cannot know the rule exists.

Freight's Reference field declares nothing about uniqueness. Its only hint is *"Leave blank to
generate one."* And a field named `reference` is as often a counterparty's own purchase-order
number — which several records legitimately share — as it is a key. Asserting uniqueness would
fail every application that allows duplicates by design.

That is the same mistake as defect 64: half a premise held as if it were the whole one. There,
a record the crawl reached was treated as a record the crawl's identity *owned*, and a shared
record became a reported leak; a control group caught it. The lesson transfers directly, and
this is the first place it was available to apply.

**Fix.** The engine stops being silent without pretending to a verdict. For a field whose name
says it holds a record's own reference, on a form that creates something, it records a coverage
gap marked `HumanRequired` and a human task with the steps written out:

> Open the form. Submit it with a Reference of your choosing, then submit it again with the same
> Reference and everything else valid.
>
> If Reference is meant to be unique, the second submission is refused and says so. If it is
> not, both are accepted and that is correct — say so, and this stops being asked.

Both answers are named, so the question can be closed rather than accumulating.

The name list is short and excludes the near misses on purpose: `name` is a person's or a
product's, `number` alone is a quantity as often as an identifier, and `email` is unique on an
account form and shared on a contact form. Across all of freight it matches nine fields, so the
answer sheet stays shorter than the report. A test asserts that an ordinary form — name,
contactEmail, pieces — raises nothing, and that a GET filter form raises nothing either,
because it creates no records to collide.

**What this does and does not change.** FP_D04 is still not found by the automated engine, and
is not claimed to be. What changed is that the gap is now named, with the steps to close it, in
the place a reader looks — and a stated requirement turns it into an automated test through the
requirement path, which is the right instrument for a rule somebody has written down.

---

## 70. The check that would have caught it could not be pointed at the wizard

**Symptom.** FP_D15 — stepping back from step 3 of the booking wizard empties step 2 — was
missed. Unlike most of these, the product already has exactly the right check.

`RetainsAnswersGoingBack` fills through a step, presses back, and asserts with `AssertValue`
that every field still holds what was entered. That is FP_D15's question, word for word. It
produced no test for freight's booking wizard, and neither did anything else in the multi-step
family.

**Diagnosis.** Two gates, both missed, both silently.

```csharp
if (!_form.IsMultiStep) return;
...
if (_previous is null) return;
```

`IsMultiStep` means one form whose fields are in groups — a wizard the *browser* runs. Freight's
is a wizard the *server* runs: one page per step at `?step=1`, `?step=2`, each with its own
`<form>`, and the control back to the previous step is an `<a href="…?step=1&back=1">Back</a>`
rather than a Previous button. So the form is not multi-step by that definition, there is no
previous button, and `MultiStep()` returned without a word.

Both shapes are ordinary. The server-rendered one is what checkouts, applications and
onboarding flows have looked like for twenty years.

**The defect is real and the oracle is right.** Measured by following freight's own Back link:

```
defect on    step 2 after Back: pieces "",  weight "",    declaredValue ""
defect off   step 2 after Back: pieces 9,   weight 777,   declaredValue 4242
```

**Fix.** The gap is named rather than guessed at. A form on a page whose address carries a
numeric step — `step`, `stage`, `phase`, `wizardstep`, `currentstep` — now records a coverage
gap saying that this is one step of a wizard spread across addresses, that nothing here fills a
step and checks what survives going back, and that a recorded journey is the instrument that
carries state across addresses.

`page=2` is excluded deliberately: that is a listing showing its second page, not a flow on its
second step, and without the distinction every paginated form in an application would carry a
gap about wizards. A test holds that line.

**Not fixed: reaching the wizard.** Modelling a flow across four addresses is a journey, not a
form, and building that is a feature rather than a correction — the product has a journey
recorder, which is where it belongs. What changed is that the engine no longer passes over the
shape in silence, and the reader is told which instrument to use.

---

## 71. The harness could not pass on the one budget that was binding

**Symptom.** Every freight security scan reached 69 pages and stopped. I attributed it, three
times in writing, to the breadth-against-depth trade recorded elsewhere here, and used it to
explain why `/api/shipments/{id}` was missing from the surface and why FP_D12 could not be
verified.

That was wrong, and the run had said so all along:

```
Stopped: the 400-action budget was reached.
```

**Diagnosis.** A crawl stops on whichever of four limits it meets first: pages, depth, time, or
actions. The numbers from the run's own record:

| budget | asked for | used |
| --- | --- | --- |
| pages | 180 | 69 |
| time | 1500s | 434s |
| actions | **400 (never set)** | **400** |

Nothing was blocked by policy. The scan driver set three budgets generously and left the fourth
at the application's default, and a crawl of this application spends roughly six actions a page
— so 400 actions is about 69 pages however high the other three are set.

**And the harness could not have set it.** `runDiscovery`, which every driver in the
verification suite uses, took `maxPages`, `maxDepth` and a timeout, and built its request body
from those three:

```js
const body = { applicationId, maxPages, maxDepth };
if (crawlSeconds !== undefined) body.timeoutSeconds = crawlSeconds;
```

The platform was configurable and honest the whole time. `StartDiscoveryRequest` accepts
`MaxActions` and clamps it to 1–100,000; `DiscoveryRunDetail` carries it with a comment saying
exactly why — *"MaxActions is here because a crawl that stops on its action budget cannot
otherwise be explained from its own record"*. Somebody had already thought this through. The
helper in front of it dropped the setting, so no caller could reach it.

**Fix.** `runDiscovery` forwards `maxActions` when asked. The freight scan driver sets it, and
now prints whichever budget stopped the crawl, in the run's own words, instead of leaving the
reader to infer it from a page count:

```js
const stoppedBecause = String(discovery.progressLog ?? '')
  .split('\n').filter(note => /^Stopped: /.test(note.trim()));
```

**The lesson is about me, not the code.** The product reported the cause accurately, in a
sentence naming the exact number. I read "partiallyCompleted, 69 page(s)" beside a cap of 180
and inferred the cap was the limit — the one explanation the numbers ruled out. Three write-ups
carried that inference as though it were a finding, and the corrections are made in place rather
than edited away.

It is also the second time in this session that the fix for a "fundamental limit" turned out to
be a default nobody had set. The first was `authz.bola`, which had never run because no driver
supplied a resource identifier.

---

## 72. FP_D24: the defect hides itself from the model that would find it

**Established, not fixed.** Recorded because the reason is exact and worth stating rather than
leaving as one more "missed".

**The defect, from the live page.** `/orders/sales/so-0002`, the approval dialog:

```html
defect on    <div class="modal" id="approve-modal" data-testid="approve-modal" hidden>
defect off   <div class="modal" id="approve-modal" data-testid="approve-modal"
                  role="dialog" aria-modal="true" aria-label="Approve this order" hidden>
```

No `role`, no `aria-modal`, no accessible name. A screen-reader user is never told it opened.

**Why nothing finds it.** Discovery classifies an element as a dialog from the `<dialog>` tag
or a `role` attribute:

```ts
if (tag === 'dialog') return 'dialog';
...
if (element.getAttribute('role') === 'alert') return 'alert';
```

The faulty version is a bare `<div>`, so it enters the element model as nothing at all. **The
omission that is the defect is the same omission that hides it from the model.** A check over
the element model cannot find a dialog that never became one, however the check is written.

Axe does not help either: a hidden `div` with no role carries no violation. There is nothing
wrong with the markup *as markup* — it is wrong as a dialog, and only behaviour says it is one.

**What would find it, and why it is not built here.** The dialog has to be recognised by what
it does rather than what it says: a control opens it, it covers the page, it holds a form and a
dismiss control, and only then is its lack of `role="dialog"` a finding. That is a behavioural
model of an overlay, and it needs interaction — the same class of work as reaching a wizard
spread across addresses in defect 70.

A markup-only heuristic is available — a hidden container holding a form and a button whose
only text is ✕ — and it is not being added at the end of this session on this much evidence.
Extending a premise past what the evidence supports is how the BOLA false positive in defect 64
was nearly shipped, and a new accessibility heuristic firing on every collapsed panel in an
application would cost more than this finding is worth.

So FP_D24 stays missed, with its cause named: not a check that asked the wrong question, but an
element model that cannot hold the subject.

---

## 73. A complete crawl of a server-rendered application reports a near-empty API

**Symptom.** With the action budget finally set (defect 71), freight's discovery **completed** —
not partially — mapping **164 pages and 221 targets**. It found **two API endpoints**.

The application has a JSON API. One of the addresses missing from those two was
`/api/shipments/{id}`, which is the only kind of address an object-level authorization check
can be pointed at, so `authz.bola` again had nothing to run on.

**Diagnosis.** A crawl follows what the pages link to. An application rendered on the server
does not link to its own API, and its pages fetch little or nothing, so the API surface a crawl
sees is whatever happened to be fetched — not what the application serves. Freight renders on
the server, so its two endpoints are the two its pages touched.

Nothing about that is a bug in the crawl. The problem is what it reads like. "Discovery
completed, 164 page(s), 221 target(s)" invites the conclusion that the surface is whole, and as
a map of what was walked it *is* whole. The scan's standing caveat — *"it describes what
discovery walked rather than the application"* — is true and too general to act on. I read
both and still spent the afternoon looking for the endpoint in the wrong place.

**Fix, in two parts.**

The crawl now says so when its own numbers show it. A page-heavy crawl that found almost no API
notes that a crawl follows what the pages link to, that an application rendered on the server
does not link to its own API, and that seeding the API's collection addresses is what maps the
rest — because the instance addresses are built from the identifiers a collection names.

The rule is a pure function so both answers can be tested, and the threshold is asserted in
both directions: `(164, 2)` and `(137, 0)` say yes, `(40, 12)` and `(164, 30)` say no — a
client-rendered application's pages fetch, so its API arrives as traffic — and `(19, 0)` says
no, because under twenty pages almost anything looks API-poor and the note would be noise.

And the freight scan driver seeds `/api/shipments`. That is not a workaround: it is the
configuration a server-rendered application needs, and the product has had the setting all
along. The driver also now fails loudly if its configuration PATCH is refused, rather than
running on and looking configured.

**The pattern worth naming.** Three times today the ceiling was a setting: the action budget
the harness could not pass on, the resource identifier no driver supplied, and now the seed
addresses nobody set. In each case the product was configurable and said what it had done, and
the thing in front of it either could not pass the setting through or never set it. A product
this careful about its own honesty deserves drivers that read what it says.

---

## 74. Seven high-severity findings calling a finance team's job an administrative breach

**Symptom.** With the action budget set, r8's larger surface produced seven findings the
previous runs had not:

```
high | operations reaches /billing/payments, which names itself administrative
high | operations reaches /billing/credit-notes/new, which names itself administrative
high | operations reaches /billing/surcharges, which names itself administrative
high | operations reaches /billing/invoices/new, which names itself administrative
high | operations reaches /reports/builder, which names itself administrative
high | operations reaches /reports/export, which names itself administrative
high | operations reaches /reports/scheduled, which names itself administrative
```

CWE-285, Improper Authorization, high severity, seven of them. All seven wrong.

**Diagnosis.** `authz.vertical` reports a finding when two roles both reach a route *and* the
route's own name says it was meant to be restricted. That second condition is a word list, and
the list contained `billing`, `invoices` and `reports`.

Those are not administrative. They name what a finance team does all day. Any application with
a billing or reporting area produces one of these for every route in it that two roles can
both reach — seven on freight, and hundreds on a real finance system.

Confirmed against the application: `ops.lead` receives 200 from `/billing/payments`,
`/billing/invoices/new` and `/reports/builder`. The write actions are guarded —
`/billing/invoices/new` checks `invoice:write` on its handler — so what the scan found was a
finance *page* being readable, which is the application working.

**Why it appeared now.** It was always there and could never fire. Until defect 63, the check
resolved both of its identities by position and compared the administrator with himself, so it
reported inconclusive and never reached the line that consults this list. The identity fix was
right, and what it exposed was this.

**Why this is the costliest kind of wrong.** Not because seven is many. Because a reader who
checks two of them, finds the application behaving correctly, and stops reading has been taught
that this report is noise — and the report also contains a real reflected XSS, a real
GET-that-settles, and real missing-HttpOnly findings. A scanner's credibility is spent per false
finding and is what every true one is cashed against.

**Fix.** The three business domains are out. The list now holds only words that name the
administration of the application itself: `admin`, `administration`, `superuser`, `root`,
`manage`, `console`, `backoffice`, `internal`, `users`, `roles`, `permissions`, `members`,
`staff`, `settings`, `config`, `system`, `audit`, `logs`.

Tested in both directions, which is what makes it a rule rather than a patch: the seven freight
routes and `/invoices/5003`, `/shipments`, `/customers`, `/claims/new` are not administrative;
`/admin/users`, `/admin/api-keys`, `/administration/roles`, `/settings/permissions`,
`/system/config`, `/back-office/staff`, `/internal/console` and `/admin/audit` still are. The
test was checked for sensitivity by putting `billing` back, and it failed with
*"/billing/payments is not an administrative route"*.

**Left standing, and named rather than guessed at:** `accounts`. In an administrative console it
means user accounts; in a bank it is the entire business. This project's own demo bank is where
that evidence would come from, and settling it is a measurement rather than a judgement to make
from here.

---

## 75. The largest finding family is wrong against the commonest architecture

**Established, not fixed.** Found while checking a number before quoting it, and it is the
most serious open item in this document.

**Symptom.** Scan r9 reported 283 findings. **108 of them — 38% — are one family:**

```
A state-changing request succeeds with no anti-CSRF token   ×54
A state-changing request is accepted from any origin        ×54
```

Fifty-four endpoints, two checks each. Freight carries an anti-forgery token on its forms and
enforces it.

**Diagnosis.** Asked directly:

```
POST /claims/new   (no token)   →  302   location: /claims/new
```

Redirected **back to the form it came from**, and no claim was created. That is how a
server-rendered application refuses: re-show the form, with a flash. Freight's handler does
exactly that — *"That form expired."*

The check's criterion, from its own source:

```js
if (withToken.status >= 400)   { /* inconclusive: refused even with a token */ }
if (withoutToken.status >= 400) { /* ok: refused without one */ }
// otherwise: "The request succeeded with a token and succeeded identically without one"
```

A 302 is under 400, so both requests "succeeded" and the finding is raised. **Every
server-rendered application that refuses by redirect-and-reshow produces one of these per
protected form** — the dominant idiom on the web. Fifty-four on this application; hundreds on
a real one.

**The product already knows how to judge this.** Its form engine says, in so many words:

> POST … accepted the submission: it answered 302 and redirected to /x with nothing that reads
> as a rejection.

Where it redirected, and whether a rejection is visible. The security check was left behind —
the same shape as the cookie check being left behind by sensitive-data in defect 62, and the
third time in this session that one half of the product knew something the other half did not.

**Why this one outranks everything else open.** Not the count. A scanner's credibility is spent
per false finding and every true one is cashed against it, and this family is 38% of the report.
A reader who checks two, finds the application correct, and stops reading will never reach the
reflected XSS, the GET-that-settles, the missing `HttpOnly` or the unauthenticated shipment API
— all of which are in the same file and all of which are real.

**Fix.** A shared `stateChangeAccepted(response, path)`, used by both checks, judging where the
answer went rather than only its number:

| answer | verdict |
| --- | --- |
| 4xx, 5xx | refused |
| 3xx back to the address posted to | **refused** — the form being shown again |
| 3xx to a sign-in | refused |
| 3xx to an error page | refused — "onward" alone is not acceptance |
| 3xx onward to somewhere else | accepted — a saved form redirects to what it saved |
| 3xx with no `Location` | refused; a redirect to nowhere settles nothing |
| 2xx | accepted |

Host and query are ignored when comparing paths, so `http://app.test/claims/new?error=1` is
recognised as the same address.

The error-page rule was added on a second reading of my own fix: an application that answers a
rejected write with `302 -> /error` redirects *onward*, so the first version called it
acceptance — the same confusion as the redirect-back case, one step along. It takes two patterns
rather than one, because the boundaries differ and merging them breaks real records: a word may
follow a hyphen, so `/access-denied` is an error page, but a status code may not, because
`/claims/clm-403` is a claim and reading it as an error page would turn a real finding into
silence. Both directions are tested, including `/customers/errorsmith` and `/reports/terrordome`
staying acceptances.

**Measured against the live application.** The two endpoints that were false findings:

```
/claims/new      inconclusive — it redirected back to /claims/new, which is how a form is shown
                 again after a refusal
/customers/new   inconclusive — the same
```

Eleven tests, and the four that matter were checked for sensitivity by disabling the
redirect-back rule: they fail, naming the exact case.

**What this does not yet do, stated rather than left to be found.** The check now reaches no
verdict at all on a form endpoint, because its probe does not look like the application's own
request: it sends JSON with the token in a header and an empty body, so a handler wanting a
urlencoded body with fields in it refuses — and refuses for the right reason. On freight that
includes `/warehouse/stock/{id}/adjust`, which genuinely has no token. Nothing is lost by it:
FP_D29 is found by the form engine checking the token field's presence, which is how it was
found before.

Turning those inconclusives into verdicts needs the control request shaped from what discovery
recorded — the endpoint's declared content type and a sample body. `SecurityTarget` carries
neither today, so that is a change across shared types, the surface builder and the worker, and
it is the next thing this check needs rather than something to guess at here.

**The trade is the right way round.** 108 confident false findings became 54 honest "not
evaluated"s with the reason attached. A reader can act on the second and was being trained by
the first to ignore the report.

---

## 76. The BOLA fix cost a real detection, and the measurement caught it

**What happened.** Re-measuring the three small targets after the day's changes — which is why
the re-measurement was worth doing — clinic-spa came in at 2 of 4 in navigation mode, with
CS_D03 surfacing as a *gap* rather than a finding. CS_D03 is *"a clinician can read a patient
record belonging to another clinician"*: a BOLA case, and BOLA was changed today.

**Diagnosis, and it is mine.** Defect 64 stopped a *derived* resource from founding a BOLA
finding, because on freight that produced a false positive — a read-only auditor reading a
shipment, which is the application working. On clinic-spa the same mechanism was producing a
**true** positive, because a patient record genuinely is private to one clinician.

So the fix traded a true detection on one target for removing a false one on another. Both
halves were real; the design was underdetermined. `clinic-spa/target.json` declared three
identities and no `resourceId` on any of them, so ownership was never stated and the check had
to guess — and guessing is what produced both outcomes.

**Fix: supply what the check asks for.** It had been asking all along, in the sentence defect 64
added — *"Name a resource one identity owns, or map the application again as each identity."*
`dr.okafor` is clinician `cl-1` and `pat-1` belongs to `cl-1`, so the target now declares it.

**Measured against the live application, both ways:**

```
declared  (target.json says pat-1 is okafor's)   CWE-639 | dr.nilsen can read a resource owned by dr.okafor
assumed   (what a crawl-derived id gets)         0 findings, inconclusive — "nothing establishes
                                                 that it was private to the first"
```

Which is the whole design working: the finding is founded where ownership is known, withheld
where it is guessed, and freight — which declares nothing — stays correctly silent.

**Why this is the argument for re-measuring after a change.** The BOLA fix was right, tested in
both directions, and verified against the application that motivated it. It still cost a
detection on a target I was not looking at, and nothing in the unit tests could have told me,
because the loss was in configuration rather than code. A green suite is not a measurement.

**One concern checked and dropped**: the uniqueness questions from defect 69 looked likely to be
noisy — 24 human tasks on a three-form application. None of the 24 come from that change;
clinic-spa has no reference-shaped field, which is what the short name list is for.

---

## 77. Two checks blamed the application for their own missing premise

**What the reader saw.** On permits-legacy and token-api, `request.csrf` and `request.origin`
each reported:

> An authenticated session is needed to send a cross-site request.

Which reads as the scan having failed to sign in. It had not. It was holding that identity's
headers at the time, and `authz.readonly` on the same target ran as the same identity and
reported a status code back from it — *"clerk could not write either (400)"*. A reader
reaching the first sentence concludes the product could not authenticate against the target,
and stops trusting the rest of the file.

**What was actually true, and is a better answer.** Both checks guard on the identity having
a *cookie*, and that guard is right. A browser attaches a cookie to a cross-site request by
itself, which is the entire mechanism forgery depends on. It never attaches an Authorization
header, because only the application's own code sets one. permits-legacy authenticates with
HTTP Basic and token-api with a bearer token, so **neither is exposed to this at all** — and
that is a property of the application worth stating, not a gap in the scan worth apologising
for.

**Fixed** by naming the scheme, read off the headers the scan is holding rather than off the
target's configuration, so the sentence stays true to what happened:

> Not evaluated: clerk authenticates with HTTP Basic credentials and the application set no
> session cookie. A browser attaches a cookie to a cross-site request on its own, which is
> what makes forgery possible; it does not attach HTTP Basic credentials, which only the
> application's own code sets. So there is no cross-site request here for an anti-forgery
> token to defend. That is a property of how this application authenticates, not a gap in the
> scan.

The verdict is unchanged — still `inconclusive`, because nothing was established about an
anti-forgery control. Only the reason changed, and the reason was the part that was wrong.

**A note on where the bar is.** `request.safe-verb-state-change`, written in this same area,
already explained itself this way: *"an anonymous GET that is refused says nothing about
whether a safe verb changes state for someone who is signed in."* Two checks in the same file
answered to two different standards. Eight tests now cover the scheme naming, including that
no branch of it can produce a false sentence — a function that would describe a cookie as
"headers rather than a cookie" is one caller away from printing that.

**Not a fix for the thing it looks like.** permits-legacy's CSRF-shaped defect, PL_D01, is
found — by `request.safe-verb-state-change`, as *"A GET changes state, and needs no
anti-forgery token to do it — CWE-352"*. That target is 4 of 4.

---

## 78. The product could not find record routes on any client-rendered application

**The defect.** Reading record identifiers out of a collection and trying them as addresses
under it — the thing that finds `/api/shipments/{id}` when no document anywhere links to it —
ran *only* on a JSON collection the crawler had navigated to as a document.

A client-rendered application never serves one. clinic-spa's screens fetch
`/api/patients?q=` from their own JavaScript. The collection arrived on the network listener,
its body was recorded as a response sample **with `pat-1` and `pat-2` in it**, and nothing was
ever derived from it. So:

```
endpoints discovery recorded for clinic-spa
  /api/patients?q={v}      GET   200     <- the collection, with the ids in its body
  /api/appointments        GET   200
  /api/appointments/apt-1/cancel  POST 200
  ...
  /api/patients/{id}       — never reached
```

`authz.bola` therefore had no record route on which to compare two clinicians, and **CS_D03 —
a clinician reading another clinician's patient record, a critical planted authorization
defect — came back as a gap** on an application whose own traffic carried the addresses needed
to find it.

**Which is exactly the wrong way round.** Record-level routes are where object-level
authorization defects live. They are the routes no document points at. And a client-rendered
application's API is *nothing but* background fetches. The derivation was absent precisely
where it is the only thing that would work.

**Fixed** by deriving from the collections the application fetches for itself, not only the
ones the crawler opens. The same policy guard the queue applies is applied at derivation, so
an analytics or CDN host the application talks to does not get addresses invented under it.

**Why the tests for this are end to end.** `identifiersIn` and the URL building were both
correct and unit-tested throughout, and never called. No unit test could have caught this,
because nothing was wrong with any unit. The test runs a real client-rendered application —
a mount point, a `fetch` for its collection, no anchor and no record id anywhere in the
markup — in a real Chromium, and asserts the record route reaches the surface *and* that the
application's own request log shows the GET that put it there. With the derivation disabled,
those two fail and the two shape guards beside them still pass, which is the right split.

**The runner had already said which branch this was.** Its note reads: *"ground truth names 1
route(s) nothing reached: /api/patients/:id — either a gap in discovery or a fixture that does
not exercise its own route."* It was the first branch. The note is worth keeping for the next
one.

---

## 79. An API address pushed through a client-side router, and the phantom pages it made

**Found by my own fix for defect 78, in the measurement that followed it.** The derivation
worked: discovery reached `/api/patients/pat-1` and `/api/patients/pat-2`, which it never had.
The numbers around it were wrong in a way worth reading carefully:

```
before:  4 page(s)   4 form(s)   199 test(s)   6 endpoint(s)
after:   7 page(s)   7 form(s)   396 test(s)   6 endpoint(s)
```

Three pages and 197 tests appeared, and **not one new endpoint**. `/api/patients/{id}` — the
whole object of the exercise — was still missing from the surface.

**What those three pages were.** Each recorded `visible_text_excerpt` was clinic-spa's
*schedule screen*, and each carried that screen's booking form, with `http_status` null:

```
url                                        http_status  text
/api/patients/pat-1                        (null)       "Schedule Schedule Patients Patient Start End Status pat-1 ..."
/api/patients/pat-2                        (null)       same
/api/appointments/apt-1                    (null)       same
```

Duplicates of one screen, filed under three addresses that answer JSON. The form engine then
designed a full suite against each: 396 tests where 199 were real.

**Why.** The crawl log says it plainly, in a sentence the product writes about itself:

> This application signs out on a page load (its session lives in the page), so discovery
> moves through it from inside: by its links and its router, **never by loading an address**.

That is right, and it is why clinic-spa can be crawled at all. But a client-side router does
not fetch `/api/patients/pat-1` — it does not recognise it, so it renders whatever its
fallback renders, and the crawl recorded that screen under the address it had asked for. The
derived addresses were correct; the way they were retrieved could not work.

**Fixed** by retrieving them instead of routing to them. An entry carrying `apiInstanceId` is
an API address *by construction* — built from an identifier read out of a JSON collection — so
in this mode it is fetched from inside the page, which carries the in-page session that a
fresh document load would not have, and recorded as an endpoint. A 404 records nothing. A 401
or 403 is recorded, because "this route exists and refuses me" is what an authorization
comparison needs.

**The test fixtures an application of this shape rather than asserting the branch.** It keeps
its token in a JavaScript variable — no cookie, no storage — so a document load genuinely
signs it out and the crawler genuinely enters this mode. With the branch disabled all three of
its assertions fail: the endpoint is missing, the application's request log never shows the
record address, and a phantom page appears under `/api/`. That last one is the assertion worth
keeping: `expect(pages.filter(p => p.url.includes('/api/'))).toEqual([])`.

**What this cost to find: one measurement.** The unit tests for defect 78 passed, the
end-to-end test passed, the fix was right, and the first run on a real application of the
shape it was written for still produced three phantom screens and doubled the test count. A
green suite said the derivation worked. Only the run said what it derived was unreachable.

---

## 80. The same false premise in a third check, and what the measurement cost

The shell rule was applied to the anti-forgery and origin checks, and the run that followed
showed it working: both false findings on `/` were gone, `CWE-639` on `/api/patients/{id}` and
`CWE-269` on `/api/appointments/apt-1/cancel` both survived. One finding remained:

```
CWE-269 | A read-only account can perform a write | http://127.0.0.1:4600/
```

`authz.readonly` compares the answer a writing identity gets with the answer a read-only one
gets. On an address with no handler for POST both receive the application's shell, the answers
match, and the finding is true exactly as worded and says nothing. The same premise, missed
because I fixed the two checks I had been looking at rather than the class.

**Fixed** by sharing `changedNothing` with it. Its two tests are the pair that matters: the
address that answers a shell founds nothing, and clinic-spa's cancel endpoint — which is
CS_D04, a planted defect — still founds `CWE-269`.

**The scoreboard for this one rule**, measured across the runs rather than reasoned about:

| | findings | targets |
| --- | --- | --- |
| before | 28 | 19 |
| after | 20 | 12 |

Seven of those targets were the crawler's own probe traffic recorded as the application's API
surface, and three of the findings were the shell read as a state change. Nothing a planted
defect depended on moved: all four are still found.

**Worth saying plainly.** Three checks shared one false premise and I fixed them one at a
time, each time believing I was done, because each time the only thing that disagreed with me
was the next run. The lesson is not about this premise. It is that a check which reports a
finding on evidence it cannot distinguish from nothing happening is not a check, and the only
thing that reliably exposes one is pointing the product at an application and reading every
finding it produces.

---

## 81. Authorising interaction cost the detection it was meant to enable

**Found by running permits-legacy with `--destructive` for the first time.** Every earlier
permits measurement had been in navigation mode. Under authorisation it read **3 of 4**, and
the defect it lost was PL_D01 — *"Approving a permit is a GET any signed-in role may issue,
with no token and no check"* — the single most authorisation-shaped defect in the target.

**The product said why, in its own words.** `request.safe-verb-state-change` reported:

> `/approve.asp?id=1` answered 200 and `/list.asp` is unchanged, so this check saw no state
> change. It cannot conclude there was none — the request may have changed something this page
> does not show — and it will not record an untested endpoint as a safe one.

That is the check working exactly as designed, refusing to call an endpoint safe on evidence
it does not have. The evidence was missing because **the crawl had already spent it**:

```
discovery log   [01:58:15] Explored /approve.asp (6 elements)
                [01:58:16] Explored /approve.asp (6 elements)
the register    BP-2026-0001  approved     (it is seeded "submitted")
                BP-2026-0002  approved
```

Mapping approved two permits. By the time the check read the listing before and after
approving permit 1, permit 1 was already approved, so nothing changed and the check correctly
declined.

**Why the existing guard did not cover it.** `probe-order.ts` exists for this exact failure —
its comment describes "a check whose whole job is observing a change reported that it had seen
none, of a change five earlier probes against the same address had already spent." That orders
probes *within* a scan. Nothing ordered discovery against the scan that follows it.

**The fix: a link that says it changes something is never followed, authorised or not.**

The authorisation is for a *control* whose endpoint cannot be learned any other way.
clinic-spa hides its cancel button from a receptionist, and pressing it is the only way to
discover `/api/appointments/{id}/cancel` — which is how CS_D04 is found. A link is not that.
Its address is in its own href, and the crawler already records it either way; a previous fix
in this same block separated the record from the refusal, with the comment *"The fact and the
refusal are separate things."* This change completes that thought: having separated them,
there is no longer any reason to follow the link.

**The accepted cost, stated rather than hidden:** a page reachable only by following such a
link is not mapped. That is the right trade. A check that exercises the address deliberately,
reading the application either side, learns strictly more than a crawl that walks into it —
and mapping an application still must not alter it.

**Nothing in 612 worker tests asserted the old behaviour**, which is why following these links
under authorisation survived as long as it did. The new test asserts the thing the application
itself can answer — `expect([...approved]).toEqual([])` — and fails on the old behaviour.

**What this says about the two configurations.** Before this, there was no single setting under
which all three small targets reached 4 of 4: clinic-spa needs interaction authorised to find
CS_D04, and permits-legacy was broken by the same authorisation losing PL_D01. The claim "all
three are at 4 of 4" was true only by reading each in its own best configuration, which is the
kind of bookkeeping this file exists to stop.

---

## 82. The write checks sent a body no form endpoint would accept

**Found by re-measuring freight after the shell rule and the derivation landed**, which is the
run I had told the user was outstanding because "its 11-of-17 figure predates them". The
comparison showed something I had not predicted: `MissingCsrfToken` fell from 54 findings to
12 and `MissingOriginValidation` with it, and among the 42 endpoints that went quiet was
`/warehouse/stock/:id/adjust` — **FP_D29_NO_CSRF_ON_ADJUSTMENT**, a planted defect.

My first reading was that the `changedNothing` rule I had added that morning had suppressed a
true finding. It had not. The reason the run itself gave was a different one:

> `request.csrf on .../adjust: Inconclusive: Not evaluated: the endpoint did not accept the
> request even with a token and a same-site origin — it redirected back to
> /warehouse/stock/stk-fxt-sku-001/adjust, which is how a form is shown again after a
> refusal.`

That is the redirect rule from defect 75 working exactly as designed, on a request that
genuinely was refused. Before that rule, the same refusal had been read as an acceptance, and
the finding had been raised **for the wrong reason**: the scan had never performed a state
change at all, so it had no evidence about the token either way. FP_D29 had been scored found
on a verdict reached by a broken premise, and fixing the premise exposed that.

**Why the endpoint refused.** Not the content type, which is what the reason text at the time
guessed at. The checks hard-code `body: {}`:

```ts
return request.checkCsrfToken(scanner, {
  baseUrl: context.baseUrl, path: target.identifier,
  session: { cookie: a.cookie, csrf: a.csrf }, body: {}
});
```

The handler reads `delta` out of the body and refuses a value that is not a whole number. With
FP_D29 on, the token check is skipped entirely — so the request was never failing on the
token. It was failing on the field the form declares.

**The A/B, against the running application, signed in as `warehouse`:**

| what was sent | answer | meaning |
| --- | --- | --- |
| `{}` as JSON | 302 → `/…/adjust` | the form again: refused |
| `{"delta":1,"reason":"Damage"}` as JSON | 302 → `/…/stk-fxt-sku-001` | the record: **accepted**, on-hand moved |
| `delta=1&reason=Damage` urlencoded, no token anywhere | 302 → `/…/stk-fxt-sku-001` | **accepted** |

The third row is the finding. An endpoint that accepts a state-changing POST carrying no
anti-forgery token, from a request that differs from the application's own only in that one
respect. The product could not reach it because it had never sent a request the endpoint would
take.

Note what the second row rules out: freight's `ctx.body()` parses JSON perfectly well. The
content type was never the blocker. The empty body was.

**What was built.** The form already declares everything needed, and the surface already had
the fields to carry it — `RequestContentType` and `RequestSampleJson` existed on the endpoint
input and were simply never populated for a form-declared write, under a comment that said
`what they are called is the form model's business rather than this one's`. That deferral is
what this defect is.

- `FormRequestShape.Of(form)` builds the body from the discovered form model, taking values
  from `ValueSynthesizer` — the same source the form test designer fills a happy-path
  submission from. Nothing is invented here that the product does not already use to fill
  that form.
- The anti-forgery token is deliberately **left out of the body** and its field name carried
  separately. A sample carrying a token would make the probe identical to the control, and the
  check would report a missing token on an application that enforces one.
- The control request places the token in that field *and* in a header; the probe places it in
  neither. A server that reads the token from the body does not look in a header, so without
  this an endpoint that enforces its token refuses the control and the check reaches no verdict
  against an application doing the right thing.
- `encodeBody` sends a urlencoded body as a form rather than as a JSON document.
- Two selects over the same list do not take the same option — a transfer form's "From site"
  and "To site" are the same list of warehouses, and an application that refuses a transfer
  from Felixstowe to Felixstowe is right to. The form test designer already carries that rule;
  this carries it for the same reason.
- An inconclusive reason now names what was sent: the content type, the fields, and where the
  token went. A reason that does not say that cannot be acted on.

**A side effect worth naming.** The fields a form declares now reach `Parameters`, so
`api.input-validation` and the injection checks stop reporting *"No parameter was discovered on
this endpoint to probe"* on every form endpoint of a server-rendered application.

**What the suites had to say about it beforehand: nothing.** 1789 C# tests, 202 engine tests
and 612 worker tests were green with `body: {}` in three checks. The failure is silent in the
worst way — each check correctly reported that it could reach no verdict, so nothing was red,
and 37 endpoints were simply never evaluated. The new tests are 17 in C# and 17 in the engine,
and the four that pin the write verdict fail on the old code.

---

## 83. A successful write read as a refusal, and a viewer settled a £5,953 claim

**Found while writing a test for defect 82**, when a scripted scanner that should have founded
a privilege-escalation finding returned none. `checkReadOnlyWrite` judges its two arms with
`refusal()`:

```js
if (status >= 300 && status < 400) {
  ...
  return { refused: true, how: `answered ${status} with no body, so nothing was served` };
}
```

That is right for every other check in the file. `checkBola`, `checkVerticalEscalation`,
`checkMissingAuthorization` and `checkTokenVerification` all ask whether a resource was
*served*, and a 3xx means it was not. `checkReadOnlyWrite` is the only one that sends a POST,
and on a write the same signal means the opposite: an application rendered on the server saves
and then redirects to what it saved. The 302 that `refusal` reads as *nothing was served* is
the write having succeeded.

**Both directions were wrong.** A read-only account that successfully wrote was reported
clean. And an endpoint that refused *both* accounts by re-showing its form passed the
`control.status >= 400` guard with 302 and founded a privilege-escalation finding against an
endpoint that wrote nothing for anybody.

This is the same inversion as defect 75, in the authorization family, found a day later and
only because a test fixture disagreed with the code.

**The live proof, one request, as `readonly` on freight.** The claim page tells that account:

> *Settling a claim needs the claim:settle permission, which your role does not hold.*

| | `data-status` | settled |
| --- | --- | --- |
| before | `submitted` | — |
| the viewer posts `settledAmountGbp=1` → 302 → `/claims/clm-0001` | | |
| after | `settled` | £1.00 |

A £5,953.11 claim settled for £1.00 by an account the application itself says may not settle
claims. That is **FP_D11_VIEWER_CAN_SETTLE_CLAIM**, and freight's r10 scan reported zero
`PrivilegeEscalation` findings.

It needed both fixes to be reachable: without defect 82's body the endpoint refuses the
settlement for want of an amount, and without this one the successful 302 reads as a refusal.
Two independent faults in series over one planted defect, which is the argument for measuring
rather than reading.

**The fix** is one check. `stateChangeAccepted` replaces `refusal` on both write arms — the
primitive defect 75 built for exactly this question — and the finding now says what each
account's request did rather than quoting two status codes that mean the opposite of what they
appear to.

---

## 84. Forty confident findings, most of them wrong, because a refusal and a success land in the same place

**Found by distrusting my own improvement.** The run after defects 82 and 83 looked like a
clear win: `MissingCsrfToken` 12 → 20, `MissingOriginValidation` 12 → 20, and
`PrivilegeEscalation` **0 → 20** where freight had never produced one. Forty findings that had
not existed the run before.

Two things about that list were wrong before I checked anything. The CSRF and the escalation
endpoints were **the same twenty**, which is the sort of coincidence worth a second look. And
neither FP_D29 (`/warehouse/stock/:id/adjust`) nor FP_D11 (`/claims/:id/settle`) was among
them — the two planted defects the previous two fixes had been built to reach.

**What the twenty actually are.** Freight's shipment edit, checked against the running
application:

```
POST /shipments/shp-0005/edit   _csrf=wrong      ->  302  location: /shipments/shp-0005
POST /shipments/shp-0005/edit   _csrf=<real>     ->  302  location: /shipments/shp-0005
```

Identical. And the endpoint enforces its token correctly: after the first, `pieces` was
unchanged at 18; after the second it was 9. The handler's own line says it:

```js
if (!await csrfValid(ctx)) { setFlash(ctx, 'error', 'That form expired.');
                             return ctx.redirect(`/shipments/${shipment.id}`); }
```

A refusal and a success go to the same address and differ only in the flash message waiting on
the page they land on. `stateChangeAccepted` reads the Location header, sees "redirected
onward, not back to the form" for both arms, and calls both accepted. So the check reports a
missing anti-forgery token on an endpoint that has one, and a privilege escalation against an
account whose write was refused.

So defect 82's fix — finally sending a body the endpoint would take — did not turn 37 silent
inconclusives into verdicts. It turned them into **confident wrong answers**, which is worse
than the silence it replaced. This is defect 75's failure mode reached from the opposite
direction, and it is the reason the r11 numbers are not in `multi-target-results.md`.

**The fix is the one the commit that caused it already named.** `bee41cd6` was called *"A
redirect is not an answer: the CSRF and origin checks now read where it went"* — and it read
where it went from the header. The next step is to actually go there. `arrivedAt` follows each
arm's redirect once and reads the page, and `distinguishedTheTwo` compares what the
application said:

- **An error only the probe was shown** → the probe was refused → clean, quoting the
  application's own words back (`the application answered "That form expired."`).
- **The same page for both** → the application did not distinguish them → the finding stands.
  This is FP_D11: writer and viewer both told *"Claim settled."*
- **Different for some other reason** → `inconclusive`, saying so. A page carrying a view
  counter or a timestamp is not evidence either way, and reporting a finding on it would be
  guessing. This costs real detections on applications whose pages vary, and that cost is
  taken deliberately: the alternative is manufacturing findings, which is the thing this file
  exists to stop.

An alert both arms see — a maintenance banner, a stale-rates notice — says nothing about
either request and is ignored.

**Cost:** two extra GETs per endpoint where both arms looked accepted *and* the answer was a
redirect. A refused control costs none, and a 2xx answer costs none, because nothing was
inferred from a redirect in either case. I had the control's read running before the
control's verdict at first, which spent a request on endpoints that were never going to be
evaluated; a test that pins "the probe is not worth sending once the control failed" caught
it.

**The order these three defects had to be fixed in is the point.** 82 let the checks issue a
request the endpoint would accept. 83 let a write be judged as a write. 84 stopped the result
being a confident lie. Fixing any one or two of them alone would have left the product worse
than before: 82 and 83 without 84 is exactly the 40-finding run above.

---

## 85. The scan never held an anti-forgery token for any server-rendered application

**Found by not believing the improvement either.** With defect 84's destination read in place,
freight's false findings collapsed: `PrivilegeEscalation` 20 → 2, `MissingCsrfToken` 20 → 10.
Then I checked the ten that survived, and `/shipments/shp-0005/edit` was among them — the exact
endpoint I had proven by hand, an hour earlier, **enforces its token correctly**.

So the destination read had not worked there, and the reason turned out to be upstream of all
three of the previous defects:

```js
const readCsrf = (body) =>
  (body && typeof body === 'object' && body.csrfToken) ? body.csrfToken : null;
```

That is the only place a scan ever got an anti-forgery token. A JSON field called `csrfToken`.
Freight serves its token the way every server-rendered application does — a hidden input,
`<input type="hidden" name="_csrf" value="…">` — so `session.csrf` was **null for every
freight scan ever run**, and for every application of that shape.

**Why that was invisible until now, and why it then produced findings rather than silence.**
The anti-forgery check's control request is the application's own request, token included. With
no token the control is refused. Before defect 82 the control was refused anyway, for want of a
body, so nothing downstream could tell the two causes apart. Once the body was right, the
control was refused *for the token alone* — and on an endpoint that answers a refusal with a
redirect to the record rather than by re-showing the form, that refusal is invisible in the
status and the Location. Both arms refused identically. Two identical answers, two identical
landing pages. Defect 84's rule read "identical" as *the application did not distinguish them*,
which is true, and not the point.

Ten findings, each against an endpoint doing the right thing, each caused by the scan not
holding a credential it had never been able to read.

**Two fixes, because one of them is a capability and the other is a guard.**

The capability: `readCsrf` now reads a hidden input whose name says it is a token — the same
spellings the form extractor uses to set `hasCsrfToken`, in either attribute order — and a
`<meta name="csrf-token">`, which is how a single-page application is handed one.

And it reads it **after** signing in. The token on the sign-in page belongs to the session the
caller had *before* it signed in, and freight derives its token from the session cookie:

```js
function csrfToken(ctx) {
  const sessionToken = ctx.cookies.lab_session ?? 'anonymous';
  ...
}
```

So the pre-login value is syntactically a token and wrong, which is worse than none, because
the check would believe it was sending the application's own request. A sign-in POST normally
answers 302 with an empty body, so `antiForgeryTokenFor` reads the response where it carries
one, then the page the redirect led to, then the application's root. One extra request per
identity, at most two.

The guard: the control has to have been *accepted* before the probe means anything, and when
both arms land on the same page carrying an error, the control was refused. That case now
reaches no verdict instead of a finding.

**Telling a flash message from a banner.** An alert on the landing page is only evidence if it
is about the request. A stale-rates notice the page always carries is not, and from a single
page the two look identical. So when both arms land on the same page *and* it carries an alert,
the page is read once more: a flash message is consumed when it is read and is gone, a banner
is still there. One request, in the one case where it decides something.

**Four defects in series over one endpoint.** 82 let the check issue a request the endpoint
would take. 83 let a write be judged as a write. 84 stopped a refusal-by-redirect reading as
acceptance. 85 gave the scan the credential that makes its control request the application's
own. Each one was only visible once the one before it was fixed, and each intermediate state
produced a *more confident* wrong answer than the state before. That is the argument for
re-measuring after every fix and distrusting every improvement, and it is why no freight number
from r11 or r12 was published.

---

## 86. A hundred and seventy-three findings, seventeen facts

**Found by collapsing the report I was about to publish.** Freight's r13 scan reported 173
findings. Grouped by what they actually say:

| | |
| --- | --- |
| 135 | `x-content-type-options is not set` |
| 16 | `Session cookie "lab_session" is missing HttpOnly when "remember" is enabled` |
| 3 | `A read-only account can perform a write` |
| 3 | `Protected data is served to an unauthenticated caller` |
| 3 | `6 consecutive failed sign-ins were never throttled` |
| 2 | `15 requests in quick succession were never rate limited` |
| 1 each | nine more, including the real missing-token hole and an open redirect |

**Seventeen distinct facts in 173 rows.** 151 of them — 87% — are two sentences repeated. The
three privilege escalations and the one genuine anti-forgery hole are somewhere after row 151.

This is not cosmetic. The thing a reviewer is paid to find is the row they will never reach,
and every count the product has published this session was a count of rows rather than
problems. `verification/multi-target-results.md` carries those numbers. I had written "28
findings on 19 targets → 20 on 12" as a measure of improvement without once asking how many
*things* that was.

**Three different ways one fact arrived more than once.**

*The whole application.* A response header is set by one piece of middleware. Missing on 135
pages is one fix. So is a cookie's HttpOnly: the attribute is set where the cookie is issued,
once, whatever page the scan happened to observe it on. The check now says so by setting
`subject` on the finding — `header:x-content-type-options`, `cookie:lab_session:HttpOnly` — and
findings sharing a subject become one.

*Every instance of one route.* `/api/shipments/shp-0001`, `shp-0002` and `shp-0003` are three
samples of `/api/shipments/{id}`, and an endpoint that serves protected data without a session
does it for every id. `routeTemplate` replaces a segment that cannot be a route name — a
number, a prefixed number, a UUID — and leaves a word alone, because `/orders/sales/new` and
`/orders/sales/approve` are two routes and merging them would hide one.

*The same address, spelled two ways.* `/auth/sign-in` and `http://127.0.0.1:4400/auth/sign-in`
reached the surface as separate items, so account lockout was reported against both.

**What is deliberately not collapsed.** Three read-only writes on `/reports/builder`,
`/warehouse/transfers/new` and `/fleet/drivers/new` are three problems and three fixes. A rule
that merged them would be the same mistake pointing the other way, and a worse one: this one
wastes a reader's time, that one loses an endpoint. Only a declared subject, or the same fact
on the same route template with the same method, parameter and role, is treated as one.

**And nothing is dropped.** The survivor carries how many addresses it stands for and lists
the first eight, and the sentence goes into the description a person reads, not just into a
column: *"The same thing is true at 134 other address(es) this scan reached. Also at …"*. A
collapsed report that quietly discarded 134 addresses would be a different kind of dishonesty
from the one it fixes.

---

## 87. The cautious branch threw away every finding it was asked to judge

**Found by reading the collapsed report instead of celebrating it.** The run that reduced 173
findings to 18 facts also reported **zero** privilege escalations, where the run before it had
three — and I had verified all three by hand: `/reports/builder`,
`/warehouse/transfers/new` and `/fleet/drivers/new` each let an audit viewer write, with no
permission check in any of the three handlers.

The scan said why:

> *both operations and audit viewer were answered the same way and both redirected to the same
> address, but the page they led to is not the same for each, and the difference is not an
> error the application is reporting. Founding a privilege-escalation finding on it would be
> guessing.*

That is defect 84's third branch, which I had written one commit earlier and described as
taking a deliberate cost: *"This costs real detections on applications whose pages vary, and
that cost is taken deliberately."*

The cost was not applications whose pages vary. **The page differed because both writes had
landed in it.** Writer creates driver 25, the landing page is read; viewer creates driver 26,
the landing page is read again and now has an extra row. The difference *is* the finding, and
the branch built to avoid guessing discarded it — three for three, every finding that reached
that branch.

**The discriminator I was missing is one more read.** Either the second request changed what
the address shows, or the page varies by itself — a view counter, a relative timestamp. A page
read a third time with nothing sent to it settles which: a page that is stable was changed by
the request; a page that differs from itself was never evidence about either request.

`thePageChangesOnItsOwn` does that, in the one branch where it decides something.

And a case that needs no read at all: when the two arms land on **different** addresses, each
request was given a destination of its own, which on a form that saves and redirects to what
it saved means each one saved something. Comparing two different records establishes nothing;
there is nothing ambiguous to resolve.

**What this says about "cautious".** Preferring no verdict over a wrong one is right, and I
reached for it three times today — 84's third branch, 85's control-refused guard, the alert
check. Two of those were correct. This one was a guess dressed as caution: I had not worked
out *why* two pages would differ, so I called it unknowable, and the commonest reason turned
out to be the very thing the check exists to detect. Caution that has not understood the case
it is declining is not caution.

---

## 88. Error markup inside a script made every page look like it was reporting an error

**Found by running one check against one endpoint and printing what it sent.** FP_D29 — the
stock adjustment form carries no anti-forgery token — survived every fix in defects 82 to 87,
and the reason the scan gave had become wrong in a new way each time. So instead of reading
code I ran `checkCsrfToken` against `/warehouse/stock/stk-fxt-sku-001/adjust` directly and
printed every exchange:

```
SECA-CSRF:control   POST  delta=1&reason=Cycle+count+correction&note=QA+NXT+test+notes
                    -> 302  /warehouse/stock/stk-fxt-sku-001
SECA-CSRF:arrived   GET   -> 200   flash-success "Stock adjusted by +1. On hand is now 254."
SECA-CSRF:no-token  POST  delta=1&reason=Cycle+count+correction&note=QA+NXT+test+notes
                    -> 302  /warehouse/stock/stk-fxt-sku-001
SECA-CSRF:arrived   GET   -> 200   flash-success "Stock adjusted by +1. On hand is now 255."
```

The defect is in that transcript twice over. A request with no anti-forgery token was accepted,
the stock balance moved, and **the application said so in words** — and the check returned
*"the page varies on its own"*.

**Two faults, one of them mine from an hour earlier.**

*Comparing whole page bodies cannot work on an application that reports what it did.* Defect
87 settled the "pages differ" case with a third read: a page stable when read again was changed
by the request. But freight's flash message is consumed when it is read, so the page after the
probe always differs from the same page read again — by exactly the sentence that proves the
probe wrote. Every application that reports its own writes looked like an application whose
pages vary at random. Two consecutive reads with nothing sent between them are byte-identical,
which is how I know the volatility was the flash and nothing else.

The fix is to stop diffing and read what the application said. `successesIn` looks for the
regions a server-rendered application puts a confirmation in — `role="status"`,
`class="flash-success"`, `alert-success` — and a probe whose landing page carries one, with no
error beside it, was accepted. That is better evidence than any comparison of two pages, and it
is what the application volunteers.

*And the reason that branch never fired:* freight ships this in an inline script, on every page
in the application:

```js
root.innerHTML = '<div class="flash flash-error" role="alert" data-testid="flash">'
               + 'That view could not be loaded.</div>';
```

`alertsIn` matched it. So every page in freight appeared to be reporting an error, the
"no error beside it" condition was never true, and the success branch was unreachable.

It was harmless only by luck. The same literal sits on both pages, so neither arm appeared to
carry an error the other lacked — and `distinguishedTheTwo` compares the two sets rather than
testing either alone. An application that embedded error markup in a script on one page and not
another would have produced a confident **"the probe was refused"** on an endpoint that
accepted it. A region that reads as an error has to be a region the application *rendered*:
scripts, styles and comments are stripped before either scanner runs.

**FP_D29 is now found**, with the application's own sentence as the evidence.

---

## 89. Discovery maps as one identity; the scan is given several

**Established by hand, after the extractor turned out to be working.** FP_D11 is a settlement
hidden from a viewer and permitted by the handler, and I had written that the product could not
reach it because every claim reference is a `data-route` button the crawl could not read. That
was wrong twice: the extractor reads them, and the worker log for the latest run says
`Mapped /claims/clm-0001`. I had grepped the scan's log rather than the crawl's and concluded a
fix was not working when it was.

The real reason is upstream of anything a crawler can do:

| signed in as | settle control rendered | `GET /claims/clm-0001/settle` |
| --- | --- | --- |
| `ops.lead` | **no** | **403** |
| `admin` | yes | 200 |
| `finance` | yes | 200 |

`claim:settle` belongs to administrator and finance. Freight's claim page renders the control
only for a role that holds it:

```js
${settleable && maySettle ? `<button data-route="/claims/${claim.id}/settle">Settle</button>` : ''}
```

Discovery signs in as `ops.lead`. The address is not in the markup it reads and is forbidden to
it besides, so **no amount of crawling as that identity finds it.** The scan is nevertheless
given three identities including `administrator`, which sees both.

So the surface is whatever one identity could see, while the scan holds credentials that would
have shown it more. That is a structural gap, not a bug in a crawler, and it is the same shape
as CS_D04 on clinic-spa — a control the interface hides from a role and the endpoint permits —
except that there the crawl *had* the identity that could press it.

**What was built, and what was deliberately not.** The scan now reads each page the surface
already holds as the most privileged identity it was given, and reports every destination that
identity's page declares which the surface does not hold: the address, the control's label, and
the page it was declared on.

It does **not** add them as targets. Which checks an address implies is decided where the
surface is built, from the forms, the observed traffic and the route shape together, and a
second copy of that rule in a worker would be a worse one. Making the product *test* these
addresses means letting discovery map as more than one identity — a change to what an
application record holds, which is a design decision rather than something to infer here. It is
flagged, not made.

So FP_D11 goes from a silent miss to a named gap carrying its own address. That is the standard
the rest of the scan already holds itself to and it is not the same thing as finding the defect,
which this does not claim.

---

## 90. Every route template matched nothing, because a bare path is a file URI on Unix

**Found by the tests, before any run.** The business rules file lets an owner write a rule for
`/billing/credit-notes/{id}` and have it apply to `/billing/credit-notes/cn-0004`, which is the
address a run actually visits. Three tests asserting exactly that failed, and the exact match
beside them passed, which is the shape of a bug worth chasing rather than a fixture worth
editing.

`BusinessRuleFile.Normalise` unwrapped an address like this:

```csharp
if (Uri.TryCreate(path, UriKind.Absolute, out var absolute)) path = absolute.AbsolutePath;
```

On Unix, `Uri.TryCreate("/billing/credit-notes/{id}", UriKind.Absolute, ...)` returns **true**:
a leading slash is a valid absolute `file:` URI. `AbsolutePath` then comes back percent-encoded,
so the screen became `/billing/credit-notes/%7Bid%7D`, the brace the template matcher looks for
was gone, and no template ever matched anything. A plain path survived unharmed, so every exact
match worked and the capability looked fine.

| written as | normalised to | matched `/billing/credit-notes/cn-0004` |
| --- | --- | --- |
| `/billing/credit-notes/cn-0004` | `/billing/credit-notes/cn-0004` | yes |
| `/billing/credit-notes/{id}` | `/billing/credit-notes/%7bid%7d` | **no** |
| `/orders/:orderId/lines` | `/orders/:orderid/lines` | yes, by luck — no encoding needed |

Only http and https are unwrapped now, and what comes back is unescaped. The TypeScript half
was never affected: `new URL('/billing/credit-notes/{id}')` throws, the throw is caught, and the
path is left as written — which is why the same logic in two languages disagreed, and why the
C# tests were worth writing rather than assuming the behaviour carried over.

**What this cost if it had shipped:** a rule written for a detail screen would have been stored,
listed in the application's configuration as a rule, counted among the rules, and silently
applied to nothing. No failure, no skip, no report — the rule simply would not exist at run
time. The product would have said it was checking something it was not.

## 91. Six tests asserting a refusal would have passed had the code never refused

**Found by reading my own new tests rather than their result.** The business rule oracle has to
refuse in six distinct ways — a broken rule, a missing field, a rule written for another screen,
a rule that cannot be parsed, a step carrying no rule, a name the screen gives two figures. Each
was asserted like this:

```ts
await assertBusinessRule(page, RULE).catch((error: Error) => {
  expect(error).toBeInstanceOf(InconclusiveError);
  expect(error.message).toContain('is about /billing/invoices/new');
});
```

If the oracle returned instead of throwing, the callback never runs, nothing is asserted, and
the test passes. All six were green. All six would have stayed green had the oracle silently
approved every rule it was handed.

That is the same failure this product exists to find, inside its own test suite: a pass that
means nothing was observed. The house rule says a pass means it ran, the expected behaviour was
observed and there is evidence, and `.catch(callback)` satisfies none of the three.

Replaced with a helper that throws when the oracle does not:

```ts
const refusalOf = async (rule: string | undefined): Promise<Error> => {
  try {
    await assertBusinessRule(page, rule);
  } catch (error) {
    return error as Error;
  }
  throw new Error('the oracle returned where it was expected to refuse');
};
```

And a test asserting the helper itself fails on a rule that holds, because a guard nobody has
seen fail is a guard nobody has tested. Seven tests now, where six were decoration.

**Worth noting about how it was found:** the six tests were written in the same minute as the
code they test, both by me, and both were green on the first run. Nothing about the result said
anything was wrong. The only reason to look was that a green suite written that fast is itself
suspicious.

## 92. A rule about a refusal passed because the user could not perform the action at all

**Found on the first live run of the submission rule, by the control rule written beside it.**

A submission rule disbelieves a form's own submit button: it forces a value the browser would
refuse, sends it straight to the endpoint as the signed-in user, and judges what comes back. Two
rules were written against freight's credit-note screen, which is where FP_D09 lives — a credit
note can be raised for more than the invoice it credits:

```
rule CREDIT_NOTE_CANNOT_EXCEED_ITS_INVOICE
  submit  invoiceId = inv-0002, amountGbp = 50000, reason = Goodwill
  expect  refused

rule SMALL_CREDIT_NOTE_IS_ACCEPTED
  submit  invoiceId = inv-0002, amountGbp = 100, reason = Goodwill
  expect  accepted
```

Run as `ops.lead`, the identity the measurement uses everywhere:

| rule | verdict | why |
| --- | --- | --- |
| CREDIT_NOTE_CANNOT_EXCEED_ITS_INVOICE | **PASS** | refused — 302 back to the form |
| SMALL_CREDIT_NOTE_IS_ACCEPTED | **FAIL** | refused — 302 back to the form |

Both were refused, and the refusal had nothing to do with the amount. `billing.js:338` gates the
handler on `can(user, 'invoice:credit')`, which `role-operations` does not hold. Every submission
to that endpoint as `ops.lead` is refused, whatever it carries. The first rule passed on a
refusal it had not caused, and reported a rule holding that had never been tested.

Run as `finance`, who holds the permission:

| rule | verdict | why |
| --- | --- | --- |
| CREDIT_NOTE_CANNOT_EXCEED_ITS_INVOICE | **FAIL — FP_D09** | accepted: 302 to `/billing/credit-notes`. A £50,000 credit note against a £778.28 invoice. |
| SMALL_CREDIT_NOTE_IS_ACCEPTED | **PASS** | accepted: the £100 note goes through |

**What this means about the shape of the check, not about one run.** A refusal is not evidence
that a rule is enforced. A permission gate, a missing required field, an expired token, a
read-only identity and the rule itself all produce the same 4xx or the same 302 back to the form,
and the oracle cannot tell them apart — nor could any oracle, because the application does not
say. The only thing that distinguishes them is a second submission that *must* succeed.

So the paired control is not good practice, it is the measurement. Both the rules file and the
manual now say: pair every `expect refused` with an `expect accepted`. Without it, a refusal rule
is a test that cannot fail for the right reason and cannot be told from one that passed.

Worth being plain about how close this came to shipping as a success. Had I written only the
refusal rule — the obvious thing, the one that names the defect — the run would have reported it
passing, I would have recorded FP_D09 as found, and the product would have been wrong about the
one defect the feature was built to catch.

## 93. A reverted heal could be rejected, erasing the fact that the test ever changed

**Found by a test written to assert the opposite.** Healing is the one place where the house
rule "nothing changes itself without asking" is actually enforced: the worker may repair a
locator for a run in flight, but a stored test changes only through `HealingService.ApproveAsync`,
only on a person's instruction, and always reversibly — the original locator is kept on the
event so a revert is exact rather than reconstructed.

`ApproveAsync` refused a proposal already decided three ways:

```csharp
if (healingEvent.Outcome is HealingOutcome.Approved or HealingOutcome.Rejected or HealingOutcome.Reverted)
    return Error.Conflict("already_reviewed", ...);
```

`RejectAsync` refused two:

```csharp
if (healingEvent.Outcome is HealingOutcome.Approved or HealingOutcome.Rejected)
```

So a **reverted** proposal could still be rejected. The test that found it loops the three
decided states through both verbs and expects a conflict from each; five of the six combinations
conflicted and the sixth went through.

| proposal state | approve | reject |
| --- | --- | --- |
| Approved | conflict | conflict |
| Rejected | conflict | conflict |
| Reverted | conflict | **accepted** |

What that costs is not a wrong locator — the revert had already restored it and rejection does
not touch the step. What it costs is the record. A reverted proposal says: this repair was
applied to the stored test, and then rolled back. Overwriting that with "rejected" says: this
repair was never applied. The step's `HealCount` is still 1 and the test's version has moved
twice, so the trail and the test now disagree, and the trail is the thing a person reads to
find out whether a test was ever edited.

One line, and `Reverted` is in both lists now. Worth noting it was never going to be found by
using the product: it needs someone to approve a heal, revert it, and then press Reject on the
same proposal, which nobody would do on purpose. It was found by a test that asserted a property
of the whole workflow — a decision is made once — rather than a property of one verb.

The 26 tests around it were then checked by mutation, four for four: an approval that stops
versioning the test, a revert that restores the healed locator instead of the original, an
unreadable proposed locator applied anyway, and a revert permitted on a proposal nobody approved.

## 94. The selection report printed a sentence that could never be true

**Found by a test that failed for the right reason and the wrong one.** `RegressionSelectionService`
decides which tests a change needs, and it is built to fail towards running more rather than
fewer, because the asymmetry is total: narrowing too little costs machine minutes, narrowing
wrongly produces a green pipeline that never ran the test which would have caught the defect.

Three fallbacks implement that. Nothing could be established about the change, so run everything.
Nothing scored above the bar, so run the smoke set. No smoke set either, so run everything. The
middle one could not fire:

```csharp
selected = scored.Where(test => test.Score >= minScore || IsAlwaysRun(test)).ToList();

if (selected.Count == 0)
{
    mode = RegressionMode.Smoke;
    selected = scored.Where(IsAlwaysRun).ToList();        // always empty here
    notes.Add($"No test scored {minScore} or above ... so the smoke set was selected instead of nothing.");

    if (selected.Count == 0) { ... run everything ... }
}
```

`selected.Count == 0` means no test satisfied `Score >= minScore || IsAlwaysRun`, so no test
satisfied `IsAlwaysRun` either, so the inner query is empty by construction and the outer branch
always falls through. Which means the note above was only ever emitted **immediately before** the
one saying the project has no smoke tests. A team hitting this path read:

> No test scored 100 or above for this change, so the smoke set was selected instead of nothing.
> This project has no smoke tests either, so the whole suite was selected.

The first sentence is false, every time it appears. The file's own header says a team that
cannot see why a test was skipped has no way to tell a good selection from a broken one — and a
report that states the wrong reason is worse than one that states none, because it is believed.

The behaviour was never unsafe: the outcome was the whole suite, which is the safe answer. What
was wrong was the account of why.

The cause is worth naming because it is a shape rather than a typo: the question "did anything
score above the bar?" was asked of a list that already had the always-run tests folded into it,
where the two reasons a test is present are no longer distinguishable. They are counted
separately now, the intermediate fallback is reachable, and a project with a smoke set genuinely
gets its smoke set rather than the whole suite.

Found while writing the first tests this service has ever had. The failing assertion was my own
test expecting Smoke mode; the obvious response was to fix the test to expect Impacted, and the
reason not to was that the service's own comment said Smoke was supposed to happen there.

34 tests, checked by four mutations: an unmappable change returning an empty selection (1
failed), an always-run test no longer forced in (5), no tests at all becoming an empty success
(2), and an Everything rule no longer widening to the full suite (1).

## 95. The scope snapshot was written in two casings at once

**Found by a test assertion that failed on the casing.** Every security scan stores a snapshot
of the scope as it was authorized at the moment the scan started, so a gate evaluated next week
reads what that scan was permitted rather than what the scope says by then. It came out like
this:

```json
{"AllowedDomains":"","MaxRequestsPerSecond":5,"AuthorizationNote":"Signed off…",
 "checksConfigured":["request.csrf"],"untestedAreas":["The adjustment page was not reached."]}
```

The scope's own properties serialized as PascalCase, because the call passed no options; the
fields added beside them were written camelCase by hand in the anonymous object. Every other
JSON this platform produces is camelCase, through `JsonDefaults.Options`, which this call simply
did not pass.

Nothing reads the snapshot today, which is the only reason it was harmless. The first reader
would have had to know both conventions, and would most likely have discovered that by missing
half the fields.

**The obvious fix was the wrong one.** Passing `JsonDefaults.Options` also brings
`DefaultIgnoreCondition = WhenWritingNull`, which drops `environmentId`, `authorizedByUserId`
and `authorizedAt` whenever they are null. For a record of what a scan was authorized to do,
that loses information: "the scope named no environment" stops being distinguishable from "this
version did not record one". A null that disappears is a fact that disappears. So the snapshot
now has its own options — camel case, nulls kept — and a comment saying why it is not the
platform's usual one.

Rows written before this keep their old casing, so anything that ever reads a snapshot has to
match names without regard to case. That is stated where the options live.

Found while writing the launcher's first tests. Two other things came out of the same exercise
and were my errors rather than the product's, both worth recording because the second looked
like a bug for a while: the tenant filter correctly hid another tenant's scan from a test
reading it in the wrong context, and that read-back is now the clearest evidence the row is
stamped at all — a scan written with an empty organization would be invisible to everybody and
visible to any query that forgets to filter.

35 tests, checked by six mutations and six caught: an empty surface scanned anyway, destructive
testing no longer needing its permission, production no longer needing its permission, a blank
authorization note accepted (4 tests failed), the organization taken from ambient context, and
the narrowed check list reported as the configured set.

## 96. A defect somebody rejected was recorded in the trail as a defect being created

**Found while writing the defect service's first tests.** `SetStatusAsync` is how a person
confirms, rejects or resolves a proposed defect. It wrote this:

```csharp
await _audit.LogAsync(AuditAction.DefectCreated, nameof(Defect), defect.Id,
    $"Defect status changed from {previous} to {status}.", ...);
```

The summary says what happened; the action says something else. Every confirmation and every
rejection was filed under `DefectCreated`, so the trail had no way to distinguish the platform
proposing a defect from a person deciding about one. Counting proposals by action gave the
proposals plus every subsequent decision about them — and a triage review asking "what has
somebody set aside" had nothing to filter on at all.

There was no other value to use: the enum ran out at `AgentApprovalDecided = 43`. Appended
`DefectStatusChanged = 44`, which is safe because nothing maps these by name — checked the API,
the console and the tests before adding it. The note a person typed now travels in the summary
too, so the trail says why as well as what.

**Two of my own tests were weak and mutation testing is the only reason I know.** The
`NotDefects` exclusion list is what keeps a redesigned page, a dead environment or a stale test
fixture from being filed against the application — the last of those having already cost 26
failures in one run. I wrote six tests for it, they passed, and then deleting the entire list
from the service left all six still passing.

The reason: a failure only reaches that list if something establishes it is about the
application at all, and my fixtures carried no failing assertion, so a *second* guard caught
them first. The tests proved a guard existed, not the right one. With an assertion on the
failing step, removing the list fails seven tests and removing `DataIssue` from it fails one.

Honest tally on this file: eight mutations, seven caught. The eighth — deleting
`copy.GenerationKey = null` from the regression-test path — is not a gap. `TestRepositoryService.Copy`
already clears it for every copy, so the line is a restatement of intent at the point of use
and either one alone holds the property. That is recorded in the test rather than counted as a
catch.

## 61. The measurement reported its own blind spot as the product's failure

**Symptom.** Freight stood at 10 of 32 with 17 "missed". Three of those numbers were wrong,
and the error was in the measurement, not the product.

**Diagnosis.** The detector joins a planted defect to a signal by keyword. Each defect carries
a short list of words, and a failure must contain one to be credited. FP_D27, the audit log
answering in four seconds, had `slow, response time, performance budget`. In the very run that
was analysed, three executions of *"Audit log · Meridian Freight (/admin/audit): loads within
3000 ms"* failed with

```
Expected the page to load within 3000 ms but it took 3424 ms.
```

Same screen, the symptom in numbers, not one of those three words. The product found it and
the measurement could not see that it had.

That is not one defect's bad luck. **Thirteen of the thirty-two were unscoreable by keyword**,
and the detector already said so. It prints a list headed *"Keyword lists that match nothing in
this run"*, carrying its own warning:

> Either the defect genuinely produced nothing, or the list was written against wording the
> oracles do not use — which is how FP_D25 and FP_D26 read as missed while both were being
> detected.

The report fired, named all thirteen, and was not acted on, including by me. Every one of them
was published as "missed" — a claim about the product resting on the measurement's blind spot.

**And one of the ten was a false positive.** FP_D18 is a 500 on a long search at `/shipments`.
It had been credited to this:

```
A stack trace is returned to the caller  CWE-209  A05:2021  /api/shipments/{id}
```

That is FP_D31's endpoint. Both defects list `stack trace`, so they tied on specificity and
order decided; D18 took the signal and D31 was published as missed while the finding that
evidences it sat credited to another defect.

**Fix.** Three parts.

*The verdict.* A defect whose words appear nowhere in the run now reads `unscoreable`, not
`missed`. "The product found nothing" and "nothing here could have found anything" are
different facts about different things, and only the first is about the product. Merging them
attributes the measurement's gap to the thing being measured, in the direction that looks
rigorous — which is the one to distrust.

It is gated on the run having produced signals at all. With no failures, every keyword list
matches nothing for the opposite reason: the product ran and reported nothing, which is a
genuine miss. A test pins both directions, and it caught this exact over-reach when the gate
was missing.

*Structure before prose.* The product records what kind of test each one is and the ground
truth records what kind of defect each one is. Those agreeing, on the defect's own screen, is
stronger evidence than a phrase one side guessed at, so category agreement now counts.

It counts **alone** only where the category is the whole claim — `performance` and
`responsive`. A page is either slow or not; there is one such proposition per page. A form
carries many validation rules, so "a validation test failed here" cannot say which. The first
version of this rule lacked that restriction and credited three defects wrongly in a single
pass: a step-boundary failure about "Net amount (GBP)" read as the duplicate-invoice-reference
defect, and a missing-field validation message read as the crash on an invoice whose shipment
had been removed. Caught by reading the evidence of every newly credited defect rather than
the count.

*A test that never acted is not the application failing.* `"expected at least 1 GET request(s)
to \"%20%3CNode%3E\" but saw 0 (no submission was sent at all)"` was classified as an
application failure by default. The submission never left, so the assertion about how fast it
was answered has no subject. This mattered beyond its own count: that signal is on
`/admin/audit` and carries the Performance category, so once category agreement became
admissible it was eligible to stand for the audit-log defect — and being first in the list it
won over the failure that actually measures the page. A right verdict on the wrong evidence is
still wrong.

**The corrected figures, same run, same data.**

| | before | after |
| --- | --- | --- |
| found | 10 | **11** |
| possible | 1 | 1 |
| missed | 17 | **5** |
| unscoreable | — | **11** |
| unreachable | 4 | 4 |

Two genuine detections recovered — FP_D27 on *"took 3425 ms"*, FP_D28 on *"'q' is reflected
into HTML without encoding"* — and one false positive withdrawn, FP_D18, which is now
unscoreable because its own words appear nowhere in the run.

**The honest reading of the new shape**: of 32 planted defects, this measurement can speak to
17. It found 11 of those and missed 5. For the other 15 it says so, which is the first time
that has been true.

---

## Four near misses worth recording

**A clock misread.** Discovery at 88 pages looked like it had overrun a 900-second budget;
the elapsed time was 535 seconds and I had read 02:51 as 03:12. Checking the timestamp
rather than the expectation was the only thing that stopped a fourth "the budget is broken"
report.

**A product defect blamed on myself.** The first `fetch failed` was reported here as
self-inflicted, caused by rebuilding the API mid-run. The second had the same 300-second
signature with nothing rebuilt, which corrected it. Attributing a real defect to one's own
error is the same failure as the reverse, and costs the same: the defect goes unfixed.

**A green suite reported as green, then 17 failures in the same suite.** The worker suite ran
clean — 543 passed, 0 failed — and was reported that way. Run again while a 230-page crawl was
mapping the freight target on the same four cores, it produced 17 failures across five files.

Not one of them was an assertion about behaviour. Every single failure was a timeout:
`page.goto` exceeding six seconds against a fixture on loopback, `locator.selectOption`
exceeding 1,500 milliseconds, hooks timing out at sixty seconds, and the five files taking
335, 395 and 403 seconds where they normally take a few. The load average was 13 and had
peaked at 21.5 on a four-core box — five times oversubscribed, by my own two jobs.

The temptation here is the dangerous part, and it has a respectable-sounding name: raise the
timeouts. It would work and it would be wrong-headed as a response to this, because nothing
about the suite had changed and nothing about the product had either. The timeouts are
test-speed knobs rather than assertions about how fast the application must be, so moving
them would not weaken a single claim — which is exactly why reaching for them would be easy
and exactly why it would have buried the real finding, that these two jobs cannot share this
machine.

Settled by re-running the five files on an idle box instead: **63 of 63 passed**, and the
timings say the rest. `select-diagnosis` took 14.5 seconds where it had taken 335 and failed
six; `partial-map-accounting` 28 seconds where it had taken 395 and failed two. No timeout was
touched. The suite is not flaky, and it is not able to share four cores with a 230-page
crawl.

**An hour spent measuring a build that did not contain the change.** The worker is started as
`node dist/index.js` from its own package directory, so it appears in `ps` as exactly that
and `pkill -f browser-worker` matches nothing. Three restarts in a row left the same process
running, from before the check under test existed, and the scan dutifully recorded that this
worker had no runner for it. Every layer above was then searched for the fault — the check
id, the surface rule, the scope guard, the sign-in — and each was found to be correct,
because each was. What ended it was asking which process was actually serving, and reading
`/proc/<pid>/fd/1` to see which log it was writing to. The start script now names the binary
by absolute path so the process is findable, and there is a stop script whose patterns match
what it is trying to stop.


**A clock misread.** Discovery at 88 pages looked like it had overrun a 900-second budget;
the elapsed time was 535 seconds and I had read 02:51 as 03:12. Checking the timestamp
rather than the expectation was the only thing that stopped a fourth "the budget is broken"
report.

**A product defect blamed on myself.** The first `fetch failed` was reported here as
self-inflicted, caused by rebuilding the API mid-run. The second had the same 300-second
signature with nothing rebuilt, which corrected it. Attributing a real defect to one's own
error is the same failure as the reverse, and costs the same: the defect goes unfixed.

## 97. One line destroyed the evidence every API contract check rests on, intermittently

**Found by root-causing twenty-one failures in a complete `verify-product` run.** Eight of the
twenty-one were API contract checks, and all eight failed the same way: they reported
`undefined`. Not a wrong answer about the application — no answer at all, which is worse,
because a check that cannot speak still occupies a row that reads as a verdict.

The chain runs: a response sample is captured while the application is driven, a contract
baseline is inferred from that sample, and every later check diffs a live response against the
baseline. No sample, no baseline. No baseline, nothing to diff. The checks asking whether a
removed field is a breaking change then report their own missing inputs.

The sample was being destroyed on a *later* observation of an endpoint already recorded. In
`crawler.ts`, the branch that updates an endpoint seen more than once did this:

```ts
if (isSuccess || !existingIsSuccess) {
  existing.statusCode = status;
  existing.responseSample = responseSample;
  existing.responseContentType = contentType || undefined;
}
```

`responseSample` comes from `await response.text()`, which throws whenever the body is no
longer available: a response served from cache, a request the page abandoned by navigating, an
aborted fetch. The `catch` above deliberately records the endpoint anyway, without a sample,
which is right. What was wrong is that the update never asked whether *this* observation had
produced a body. One unreadable repeat overwrote the only body ever captured with `undefined`.

**It is non-deterministic, which is how it survived.** The same endpoint, same 200, same
content type, had a 608-byte sample in two recorded runs and none in three others. Nothing in
the application changed between them. A product whose evidence disappears on a timing race
cannot be trusted about the runs where it happens to appear, either.

The fix moves the status and the sample together, or not at all:

```ts
const existingIsSuccess = existing.statusCode !== undefined
  && existing.statusCode >= 200 && existing.statusCode < 300;
const broughtASample = responseSample !== undefined;
const holdsASample = existing.responseSample !== undefined;

if ((isSuccess || !existingIsSuccess) && (broughtASample || !holdsASample)) { … }
```

**The trade is deliberate and is the interesting part.** Where a repeat brings no body, nothing
is updated, so the status stays the one that describes the stored sample. An endpoint that
later succeeded without a readable body therefore still reports its earlier status until an
observation arrives carrying both. That is the lesser of three wrongs, and the three are worth
writing out, because two of them are shipped bugs:

| recorded | |
| --- | --- |
| `401` + `{"error":…}` | the pair actually observed together — what the fix keeps |
| `200` + `{"error":…}` | a status from one response, a body from another — BUG-0040 |
| `200` + no sample | the newest status, baseline destroyed — this defect |

**The pairing rule had been fixed once before and was protected by nothing but a comment.**
BUG-0040 was exactly case two: an endpoint seen signed-out and then signed-in, 401 `{"error":…}`
then 200 `{"user":…}`, recorded as 200 carrying the 401 body, so every later check compared a
real success against an error body it had never returned with that status. That fix, and the
companion rule that a success is not displaced by a failure observed later, existed only as
prose above the branch. `grep` for a test guarding either found nothing. I had just edited the
line both rules live on.

So the test file asserts four properties, not one, and mutation testing is what established
that each is actually held:

| mutation | caught by |
| --- | --- |
| sample guard removed (the defect itself) | 3 tests |
| status and sample assigned independently (BUG-0040's shape) | 2 tests |
| status guard removed (a failure displaces a success) | 1 test |
| update made unconditional (the line as it originally stood) | 4 tests |

**The first version of my own fixture was flaky and nearly shipped that way.** It reproduced
the unreadable body by issuing a `fetch` and `location.replace` in the same tick. That reaches
the intended state most of the time; the rest of the time the navigation cancels the request
*before it is sent*, so there is no second observation at all and the test is exercising a
different scenario wearing this one's clothes. It failed once in four runs. Two things caught
it: asserting the premise (`timesObserved > 1`) before asserting the property, so a broken
fixture fails loudly instead of passing vacuously, and running it five times rather than once.

The fixture now pins the sequence instead of racing it. The server flushes the response headers
and the first bytes, so the observation is certainly recorded, and the page then aborts the
request through an `AbortController`, so the body is certainly unreadable. Nine tests, five
consecutive clean runs.

An intermediate attempt — stalling the whole body for ten seconds — was deterministic and
wrong: `recordApiCall` awaits `response.text()` before incrementing, so a body held that long
pushes the increment past the end of the crawl and the second observation never lands. It
failed consistently and for a reason that had nothing to do with the defect. Worth recording
because a deterministic red is not the same as a correct test.

**Evidence.** `apps/browser-worker/test/endpoint-sample-retention.test.ts`, 9 tests. Before the
fix: 2 failed, with the premise assertions passing, so the failure was real behaviour and not a
fixture fault. After: 9 passed, five runs. Full worker suite 845 passed, 26 skipped, 871 total.

## 98. Addresses the crawler invented were filed as screens, and JSON bodies got page suites

**Found by root-causing the same `verify-product` run as defect 97.** DISC-003 asks whether
anything is discovered that the application does not have. It reported 90% precision on the
demo bank with five routes not in the ground truth, all of them `/api/...`. The real figure was
worse than the five suggested: the check collapses identifiers into `:id`, so five templates
stood for **fourteen of the twenty-five discovered pages**, and **eleven of those fourteen had
answered 404**.

```
/api/dashboard/acc-1001   404   kind=dashboard
/api/dashboard/acc-1002   404   kind=dashboard
/api/dashboard/acc-1003   404   kind=dashboard
/api/accounts/acc-1001/transactions/txn-1001-119   404
/api/beneficiaries/ben-01 404
…
```

Three dashboards that have never existed, classified `dashboard` because the word appears in a
path the crawler made up itself, each receiving a full page suite.

**The product already knew the rule and applied it in one place only.** Reading identifiers out
of a collection and appending them is a hypothesis about REST's convention. `readJsonDocument`
refuses to record such a URL as an *endpoint* when the application answers 404, and writes the
reason into the exploration log — "it is recorded as an endpoint rather than a page". The page
record was written unconditionally twenty lines earlier, so the dead guess was filed as a page
anyway and **that note was false every time it was printed**. A correct rule, stated in prose,
one function away from the line that needed it.

### The fix is two parts, and the second one matters more than it looks

**(a) An address the crawler invented and the application denies is not a page.** The guard
turns on whose idea the URL was — `apiInstanceId` is set only for an address the crawler built
— and not on the status. A 404 on a URL the application itself linked to is a dead link: a real
finding, which stays on the page list so the report can say the link is broken. Dropping every
404 would be simpler, and would delete a class of real defect in order to improve the product's
own precision score.

**(b) A machine-readable response is not a screen.** `PAGE_KINDS` had no value for a JSON
document, which is exactly why nothing downstream could tell a screen from a document: the page
designer asked every one of them whether its colours carried meaning on their own, whether it
passed the accessibility rules, whether it laid out at tablet width and whether it painted
inside the budget. `document` was appended to the kind list (appended, never reordered — the
kind is stored as the list's index) and a JSON response is now kept off the page list entirely.

**Marking the kind and leaving it in the list is the version of this fix that looks right and
is not.** With documents labelled, the obvious next move is to exclude them from the precision
comparison. The eleven invented addresses answered 404 **with JSON bodies**, so they would have
been labelled documents too, excluded by the same rule, and the measurement would have passed
with the whole defect in place. A document that is not in the page list cannot be excluded from
a comparison it is not in, and DISC-003 needed no change at all.

That is the test I nearly wrote. It is recorded here because the reasoning that produces it —
"the ground truth lists screens, so the check should compare screens" — is sound right up to
the point where it hides eleven fabricated pages.

### What had to keep working

The document is still returned from `visit`, because the queue loop reads the record addresses
it names, and on an application with no server-rendered markup that derivation is the only
route to its own record endpoints. Returning `null` instead is a one-word change that passes
the headline assertion and silently removes an endpoint class; it is one of the mutations
below. The transition is skipped with the page, or it dangles.

### Measured, not assumed

| run | pages | not in the ground truth |
| --- | --- | --- |
| before | 25 | 5 templates, standing for 14 pages |
| part (a) only | 14 | 1 |
| parts (a) and (b) | 11 | none — precision 100% |

A run from 2026-09-29 recorded 11 pages and no extras, so this was a regression, introduced
with the instance derivation rather than present from the start.

The whole discovery suite passes, and the checks that would have caught an over-broad fix
confirm nothing else moved: recall still 9 of 9 pages, API endpoint recall unchanged at 83%,
transitions 9 with 0 dangling, screenshots 11 of 11.

**Eight mutations, eight caught** — five on the crawler, three on the designer:

| mutation | caught by |
| --- | --- |
| the invented-404 page guard removed (the defect) | the invented-address test |
| the guard drops every 404 (deletes real dead links) | the dead-link test |
| the guard ignores the status (drops live derived records) | the API-surface test |
| the document filter removed | the page-list test |
| the filter returns `null` (loses the derivation) | the premise and API-surface tests |
| the designer's document guard removed | 3 designer tests |
| the designer guard applied to every page | 18 designer tests |
| the designer's gap dropped (silent skip) | 1 designer test |

**Evidence.** `apps/browser-worker/test/invented-page.test.ts` (7 tests) and four tests in
`PageTestDesignerTests`. Control plane 2133 passed, from 2129. Golden discovery suite 15 of 15.
All three small targets re-measured and all three still at 4 of 4: token-api, permits-legacy
and clinic-spa. The API-only target was the one at risk, since two of its four pages were
documents, and it holds.

One scare worth recording, because the first reading of it was wrong. clinic-spa came back **3
of 4** and the obvious conclusion was that the change had cost CS_D04. It had not: that run
omitted `--destructive`, and the stored result from before the change is **also 3 of 4 with
CS_D04 identical** — same `weakOnly` verdict, same mismatched evidence. Re-run in the
configuration the measurement is documented for, clinic-spa is 4 of 4 and CS_D04 is found on a
security finding (`A read-only account can perform a write — CWE-269`). The lesson is the
cheap one: compare against the same configuration before concluding a change caused a drop.

**One honest note on the designer guard.** With documents kept off the page list, no current
worker sends one to the designer, so that branch is a backstop rather than the main defence.
It is kept because `kind` is part of the ingest wire contract and the control plane is not
version-locked to the worker — and because a response the crawler does not yet classify as a
document, XML or CSV, could still arrive as a page. Its four tests exercise it synthetically
and the comment says so rather than implying the path is hot.

## 99. A check reported a product failure for a rule the product is meant to follow

**Found in the same `verify-product` run as 97 and 98.** EXEC-013 asserted that a Playwright
trace existed for EXEC-001's execution. EXEC-001 passes, and heavy artifacts stopped being kept
for passing executions when artifact retention was bounded — so the check had been failing for
a behaviour that is correct, and was doing it under a "medium" severity label in a certification
report.

A stale check is not a harmless one. It spends a reader's attention, and a report that cries
wolf about its own correct behaviour teaches the reader to discount the rest of it.

**The replacement is stronger than the check it replaces, which is the only reason to touch
it.** Asserting the current behaviour alone would have been just as weak, in the other
direction: a check that only looks at a pass having no trace is satisfied by a product that
keeps no traces at all, and one that only looks at a failure having a trace is satisfied by a
product that keeps traces for everything. The rule has two halves:

> A trace and a video are kept for an execution that failed, was healed, timed out or errored.
> They are not kept for a pass, which is evidenced by its step results and its final screenshot.

so EXEC-013 now runs a journey that fails on a real assertion, and asserts all three parts: the
failure has a trace over a kilobyte, the pass has none, and the pass still carries its
screenshot and its step results. It asserts the premise first — that the failing run really
failed and the passing run really passed — so a broken fixture cannot read as the rule being
honoured.

**Mutation.** Making `shouldRetainHeavyArtifacts` return true unconditionally — the 7.3GB
regression that once filled the disk, took the database down twice and left 992 tests with no
verdict — is caught: `passing run: 1 trace(s); the pass keeps screenshot, video, trace,
consolelog, networklog`. The check it replaced would have passed under that same mutation,
since a trace existing was all it ever asked.

**Evidence.** Execution suite 18 passed, 0 failed, 2 not verified (Firefox and WebKit, which
this container cannot install). EXEC-013 reports `failed run: 1 trace(s) 356204 byte(s);
passing run: 0 trace(s)`.

## 100. The UI phase spent the whole test budget, so the agent never generated an API test

**Found by working the last eleven failures of the `verify-product` run.** Six of them were
`AQE-010`, `AQE-011`, `AQE-012`, `AQE-012b`, `AQE-034` and `AQE-035`, all reporting an empty
detail — `(none)`, `null`, `trimmed: null`. An empty detail says nothing about why, which is
its own small lesson: a check that looks something up and reports what it found reports
nothing at all when it finds nothing.

Two of the six — the exclusion pair, AQE-034 and AQE-035 — passed on a re-run with no change
made. They are not counted as fixed here because nothing was fixed; they were failing for a
reason that had already gone.

The other four were one cause. Each looks for a journal decision whose summary matches
`/API test/i`, and no such decision existed, because the agent generated no API tests at all:

```
affordable = Math.Max(0, run.MaxGeneratedTests - run.TestsGenerated)   // 12 - 12 = 0
```

The phases run in order. The UI phase asked for `run.MaxGeneratedTests` outright; the API
phase, which runs second, works out what it can afford by subtracting what has been generated
already. That was harmless while the page and form designers produced less than a budget's
worth. It stopped being harmless when they grew capable enough to fill one — so the
subtraction reached zero, the API phase took its "budget already fully spent" branch on every
pass, and an application with a JSON API got no API tests.

**The product had already argued against this in its own comments**, which is what makes it
worth recording rather than just fixing:

> A budget is meant to shape work, not eliminate it, and a pass that silently drops every API
> test because it wanted one too many is the worst version of a bound.

The API phase does trim itself to what it can afford. It cannot trim its way out of nothing,
and nothing is what the earlier phase was leaving it. `AQE-012b` is named "A tight budget trims
the API work rather than dropping all of it" — the check describing the exact failure, written
before it happened, and it caught it.

**The fix holds a share back rather than making the API phase beg for it.** A quarter, at least
one test, and only when the plan includes the API category, so a UI-only pass keeps the whole
budget as before. The share is modest on purpose: the UI is where most of the value is on most
applications, and the point is that the API phase is not starved, not that it is favoured. The
UI phase now says in its decision that it held some back, because a phase that stops short of
the run's stated budget otherwise looks like a planner that ran out of ideas.

After: `Generated 3 API test(s) for 3 endpoint(s)`, and AQE-012b reads
`trimmed: yes — 15 endpoint(s) discovered, 3 within the run's remaining budget of 3` — trimmed,
which is the behaviour it asks for, rather than dropped.

**Four mutations, four caught**, by ten tests over the extracted rule: nothing held back (the
defect), the floor removed so a small budget starves the API phase again, held back from a
UI-only pass too, and a share so large it starves the UI instead. The last one matters: a rule
that simply reversed the unfairness would have satisfied every other assertion.

**Evidence.** `AgentTestBudgetTests`, 10 tests. Agent-execution suite 51 of 51, from 47 of 51.

## 101. The lockout probe's positive control was never given a password, so it never ran

**Found working the same eleven.** `SECD-007`, `SECM-007` and `SECR-001` were one cause, and
`SECR-001` named it precisely: 33 of 34 lab flaws detected, and the one missed was `lockout`.

The lockout check's first act is a positive control — one correct sign-in, to establish that
the endpoint evaluates credentials at all — because an application that refuses every request
before looking at a password answers six failed sign-ins identically, and that is not a
throttling result. Without the control it falls back to comparing the failed attempts against
an empty submission.

That fallback reads a correct application as a broken one. A sign-in that evaluates credentials
answers `401` to a wrong password *and* `401` to a submission with no credentials, because both
are invalid. Which is to say: **the fallback disables the lockout check against every sign-in
that behaves properly** — exactly the applications it exists for. The product reported, with
some dignity, "Nothing can be concluded about throttling from answers to a sign-in that never
happened", and the planted flaw sat there unfound.

**The product passes the password. The measurement did not.** The worker's own dispatch reads:

```ts
// The password as well as the name: one correct sign-in is what establishes that the
// endpoint evaluates credentials …
knownUser: a.username, knownPassword: a.password
```

while the golden harness called `checkAccountLockout(scanner, { baseUrl: LABS.auth, knownUser:
'alice' })` and stopped there — with the password sitting two scenarios below in the same file,
where `session-logout` passes it. So the measurement was exercising a path the product never
takes, and publishing the result as the product's failure.

Finding this took instrumenting the probe rather than reading it. Two earlier guesses — that
the lab answered 401 to everything, and that the form-encoded body was not being parsed — were
both wrong and both took a `curl` apiece to kill. The log line that settled it was
`knownUser=alice hasPassword=false`.

**No assertion was changed.** The scenario still expects `NoAccountLockout`; it is given the
input the product's own caller gives. After: `6 consecutive failed sign-ins were never
throttled`, the finding carries `CWE-307, A07:2021, Medium (11/19)`, and `SECR-001` reads **34
of 34 detected, 0 false positives**.

## 102. A check looked for the shape of a bug and found an honest zero instead

**The last of the eleven.** `SECW-012` asks whether scanning an application twice empties the
first scan's record — a real bug with a real fix, recorded in the code it guards:

> Read through the sightings, not through the findings' own scan id. That id says which scan
> saw a flaw last, so reading a scan by it empties out every scan but the newest.

The check looked for the *shape* that bug leaves across all of an application's scans: any
completed scan that executed checks and holds no findings. An emptied scan looks like that.
So does a scan that honestly found nothing.

`SECW-007`, forty lines above it in the same file, deliberately narrows a run to a single
implied check to prove that narrowing costs coverage. When that one check happens to be one the
lab does not trip — `api.excessive-data` against the headers lab — its scan is a legitimate
zero, and `SECW-012` called it the bug. Which check it is depends on the order the surface
implies them, so **the measurement passed or failed on an accident**. In September it drew a
check that found something and passed; in November it drew one that did not.

The rewrite reads the property in the objective instead of a proxy for it: take a scan that
reported findings, scan the same application again, re-read the first, and assert it still
reports the same findings at the same severities with the same gate. It asserts the premise
first — the later scan has to have seen the same flaws, or the earlier scan keeping its own
proves nothing.

**Stronger, not weaker, and checked by mutation.** Restoring the original bug — joining the
sightings to the findings' own `SecurityScanId` — is caught, and the failure now states the
defect rather than a symptom: `SCAN-1A5F8F held 3 finding(s) and holds 0 after SCAN-A712B3
reported 3`. The old form would also have caught that mutation, so the change is not about
catching more; it is about not crying wolf at a scan that was behaving.

**Evidence.** Security-worker suite 16 of 16 (3 not verified), security-scan 154 of 154,
performance including `PERF-001` restored.

## A note on the eleven, and on what "failure" meant in that run

Of the eleven failures left after defects 97, 98 and 99:

| | |
| --- | --- |
| product defects | 4 — the four AQE checks, all defect 100 |
| measurement defects | 4 — SECD-007, SECM-007, SECR-001 (defect 101) and SECW-012 (defect 102) |
| environment | 1 — PERF-001 reported `0 pages, 0 elements` because the container had restarted and the Playwright shim was gone. It is the failure mode `CLAUDE.md` warns about in as many words: it "reads like a product fault in the run's own report". It read like one. |
| already gone | 2 — AQE-034 and AQE-035 passed on a re-run with nothing changed |

Four of eleven were the product. That ratio is not a boast: a measurement that is wrong four
times out of eleven is a measurement that cannot be read without investigation, and three of
those four were wrong in a way that made the product look worse than it is. The product's own
verification is part of the product, which is why 99, 101 and 102 are numbered alongside the
rest rather than filed as test maintenance.

## 103. Nothing the sign-in page links to was ever mapped, and a password-reset link was refused twice over

**Found by the first run against a target built to measure the detection rate against an
application the product had not seen** — the one `SECN-003` abstains on. The run's own report
named nine routes nothing reached and said what to do about it:

> either a gap in discovery or a fixture that does not exercise its own route — worth checking
> which before reading the detection count

Checking which is how this was found, and the answer was: both, in different places. This
defect is the discovery half. `/account/reset` was unreached, and behind it was a password-reset
flow issuing **sequential tokens** — among the more serious things an application can get
wrong, on a screen discovery would not open.

### Part one: the sign-in page's links are read and then dropped

The sign-in page is mapped before signing in, because afterwards the application redirects a
signed-in visitor away from it. That capture happens outside the loop that follows links:

```ts
await this.captureLoginPage(page);     // returns void; the page's links go nowhere
const login = await this.authenticate(page);
…
const queue: QueueEntry[] = [{ url: start, depth: 0 }];   // seeded from the landing URL
```

So a page reachable **only** from the sign-in screen is never mapped. That is not an obscure
corner: password reset lives there, and so do registration, help, terms and a public locator.
On a great many applications the sign-in page is the only place any of them is linked from.

`captureLoginPage` now returns the page it captured and the queue is seeded from
`collectLinks` of it — through the ordinary path, not as raw URLs, so these links go through
the same host guard and the same refusal to follow a link whose own words say it changes
something. Seeding them raw would have been one line shorter and would let a "Sign out" link
on a sign-in page end the session the crawl is about to establish; that is one of the
mutations below.

### Part two: "Forgotten your password?" was classified as an act

With part one fixed the page was still not reached. The sign-in page carried three links and
`collectLinks` returned one: `/sign-out` refused correctly, `/help` followed — and
`/account/reset` refused, because `reset` is in `ACTS_ON_ARRIVAL`, the list of words refused
wherever they appear. That list's stated premise is that

> none of them is a common way to name a screen

and for `reset` that is simply not true. "Reset your password", "Forgotten your password?" and
"Password reset" name a screen on a very large share of the applications there are, and that
screen is a form, reached by a GET, which changes nothing until it is submitted.

The fix uses the discriminator the same file already argues for twenty lines further down —
whether the link addresses a record:

> A link that performs an act acts on a record and carries its identifier — `/approve.asp?id=1`,
> `/orders/99/cancel`. A link that opens a screen carries none.

So a password reset falls through to that structural test instead of being refused on the word.
`/account/reset` addresses nothing and is followed; `/users/42/reset-password` carries a record
and is still refused. The exception requires the credential word as well as the verb, because
"reset" alone is "reset the counter", "reset to defaults", "reset this device" at least as
often — widening it to any `reset` is a mutation below, and it is caught.

**Four mutations, four caught:**

| mutation | caught by |
| --- | --- |
| the password-reset exception removed (part two) | 3 tests |
| the exception widened to any reset (opens the admin reset-this-user hole) | 2 tests |
| the sign-in page's links not followed (part one) | 2 tests |
| those links seeded raw, bypassing the link guard | the sign-out test |

**Evidence.** `apps/browser-worker/test/sign-in-page-links.test.ts` (5 tests) and 11 tests
added to `clickable.test.ts`, which is now 92. The fixture asserts the premise — that the crawl
signed in and mapped the application behind the screen — so a crawl that never got past the
sign-in page cannot pass it vacuously, and asserts that the reset page arrives **with its form
extracted**, because a route on the map with no form is a page a reader can see and a test
engine cannot use.

**What this says about the exercise.** The point of a target whose defects were chosen from an
external taxonomy was to find out what the product misses when the application was not written
around its checks. The first run produced a discovery gap in the first flow it touched. That is
the exercise working, and it is also a reminder that the existing lab's 34 of 34 describes the
lab.

## 104. The detection join credited defects to evidence about something else

**Found by checking each credit on the blind target against the finding behind it**, rather
than reading the run's summary line. Two of five "detected" were not detections.

A defect about password-reset tokens being sequential was credited to a finding that the reset
form accepts any username. The keyword `reset` matched because the evidence quotes the address
it concerns — `POST http://host/account/reset accepted the submission` — and a defect's keyword
list naturally contains words from its own route. **The route match and the keyword match were
the same fact counted twice.** Nothing in that run mentions token predictability at all.

A defect about the register serving national insurance numbers to every signed-in user was
credited to a structural finding that a search field does not declare `autocomplete`. Both are
"personal data" on `/students`. One is the defect.

**Counting a non-detection as a detection is the worst direction for this measurement to be
wrong in**, and it is worth saying why: nothing downstream questions a success. Defect 61 was
the opposite failure — true detections the join could not score, published as the product's
failure — and that at least provokes somebody to look. This flatters, and a flattering number
is read and repeated.

Two changes. Addresses and URLs are stripped from the evidence text before keywords are read,
so a keyword can only match a finding's description and not the address it is about. And a
defect may name the weakness its evidence has to carry: where it states a CWE, only evidence
carrying that CWE earns a full credit, and a route match with a different weakness reads **same
screen, different weakness** rather than counting. Optional by design, because the other
targets' ground truth states none and this must not silently restate their scores.

The three the new verdict catches on the registry target are exactly the right three: a PII
finding standing in for mass assignment, a form-acceptance finding standing in for token
predictability, and an XSS finding standing in for an error-disclosure leak.

## 105. A route written as a template did not match one that arrived encoded

**The third fault in the same join**, and the only one of the three that cost a true detection
rather than inventing a false one.

The product reported an object-level authorization failure on `/api/students/%7Bid%7D`. The
ground truth names `/api/students/{id}`. Those are the same route. The join decoded nothing and
read `{id}` as four literal characters, so a correct finding scored as wording-only and the
defect read as not found.

An evidence route is now decoded before it is matched, and braces are read as a placeholder the
way `:id` already was, so a ground truth written in either notation matches evidence written in
either. Checked against the five cases that matter, including two unrelated routes that must
still not match.

**Taken together, 104 and 105 moved the same run's headline from 5 to 3 to 5.** The two faults
in 104 inflated it and this one deflated it, which is the argument for the rule the exercise
earned: check each credit against the finding behind it before quoting a detection count. The
final 5 is the same number as the first 5 and means something different — every credit now
carries the weakness its ground truth demands, on a route that ground truth names.

`verification/blind-target-detection-rate.md` has the full result, the six non-detections with a
cause each, and the two faults in the target that were mine.

## 106. Several security checks examine only the JSON surface

**Named by the blind target's non-detections**, which is the thing that exercise was for. Two
of the six misses are one pattern, and it is a pattern rather than two bugs.

`auth.reset-reuse` reported, of an application that prints the reset reference on the page:

> The reset token is not returned in the response, which is correct behaviour for a real
> application. Reuse cannot be tested without the token.

It reads the token from a JSON body. On a server-rendered application the question of whether a
reset token is predictable is therefore never asked — and there is no check for predictability
as such in any case, only for reuse. The planted defect was a counter: `reset-4`, `reset-5`,
`reset-6`.

`api.error-disclosure` requires a path containing `{id}` and probes API endpoint templates with
a word, a negative number and three hundred characters. The stack trace planted here is on the
page route `/students/:id`, which never enters that surface, so a server-rendered application
that leaks its source paths on a malformed identifier is not examined.

A third miss has the same shape from a different direction: `auth.session-logout` reported "The
session did not authenticate even before sign-out (404)" and could not establish a session at
all — while `auth.lockout`, on the same application in the same run, signed in successfully
through the application's own form. The capability exists; that check is not using it.

**Recorded as a named gap rather than fixed here**, because each is a distinct piece of work:
read a reset reference from a rendered page and compare two for predictability; probe page
routes that take an identifier, not only endpoint templates; route every check's sign-in
through the shared form-aware path. All three are the kind of gap that a lab whose flaws were
written beside its checks cannot show, which is the argument for keeping a target like this one.

## 107. The mass-assignment check never sent a token, so a refusal about the token read as a clean result

**How it was found.** `api.mass-assignment` executed against the university registry's
`PATCH /api/students/{id}` and produced nothing — against an endpoint whose handler is
`Object.assign(student, body)` followed by writing `body.role` onto the account.

**Established by hand before anything was changed.** Signed in as `s.ahmed`, `PATCH` with
`{"role":"admin"}` and no token: **403 `anti_forgery`**. The same request carrying the token
the application's own page serves: **200**, with `"role":"admin"` echoed in the body.

**The fault, and the second one behind it.** The check sent `authHeaders(actor)` and no
anti-forgery token, so every attempt came back 403, and `if (attempt.status >= 400) continue`
read each refusal as the field not being applied. It then published:

> 7 privileged field(s) offered; none was applied

which a reader takes for a clean result. It is the freight write-check pattern exactly
(defects 82 to 87): a request the endpoint refuses for a reason unrelated to the weakness,
read as the application behaving correctly.

Fixing that exposed the second fault: the identity had no token to send. `antiForgeryTokenFor`
read from two pages only — the sign-in response's redirect target and `/` — and a landing page
very often carries no form at all. On this registry the token lives on `/grades` and on each
record page; the landing page `/students` is a list. So the token was null for every identity,
and every state-changing check had been sending a shape the application refuses.

**Both fixed.** The PATCH carries the identity's token (in the body too, where the application
reads it from there). The token read falls through to the pages discovery mapped, bounded at
six and only reached when the first two carry nothing — an application whose landing page
already carries the token fetches nothing extra, which is asserted. And a run in which every
attempt was refused for the token now reports that the measurement did not happen, rather than
`ok` with a sentence that reads as safety.

**What it was worth.** The CWE-915 finding appears, UR_D04 moves from missed to found, and two
further true findings the missing token had been hiding — a cross-origin POST accepted on
`/grades` and on `/timetable/import` — were each verified by hand with curl. Not planted
defects; the registry genuinely does not validate Origin.

**Evidence.** 11 tests, 8 mutations, all caught. Registry detection 8 of 11 → **9 of 11**, the
new credit matching on route and wording with CWE-915 on parameter `role`.

## 108. Every page in an authenticated crawl was recorded as needing the session

**How it was found.** Reading the registry's findings for false positives after the run
improved. `Protected data is served to an unauthenticated caller` — CWE-862 — against
`/account/reset`, a password-reset page whose entire purpose is to be reachable by somebody
who cannot sign in.

**The fault.** `inferRequiresAuthentication` carried this comment:

> A page is treated as behind authentication if reaching it required a session.

and this body: `if (!wasAuthenticated) return false; return !capture.hasPasswordField;`

Nothing established that a session was *required*. It established that the crawl *held* one.
So every page in an authenticated crawl came back protected, public pages included — and the
flag is read by the surface builder to decide which checks a page gets, and by `authz.missing`
to decide whether an unauthenticated 200 is a leak.

**Fixed by asking.** Discovery now sends one request per mapped address carrying no
credentials, from a browser context of its own. The probe can only clear the flag, never set
it: a non-2xx, a redirect away, a body carrying a password field, a request that threw, or no
browser available all leave the page protected. So the change can remove a wrong finding and
cannot introduce one.

Three refusal shapes are covered because that is what applications actually do: 403 outright,
302 to the sign-in page, and the sign-in form rendered in place at 200 under the original
address. The last is the one a status check alone gets wrong.

**The second half, on the endpoint branch.** `authz.missing` was also assigned to every address
observed answering *without* credentials, under the reasoning that it was worth asking. But the
check does not ask a question; it publishes a CWE-862 claim that the data is protected, and
that branch is reached precisely because the opposite was observed. It is now assigned only
where its claim can hold.

**A test that was holding nothing.** 84 attack-surface tests passed with the assignment
present and 84 passed with it deleted. Both halves are now asserted, because removing it
without keeping the real one turns a false positive into a miss.

**Evidence.** Live: `/account/reset` reads public, every other page reads protected, the
exploration log names which pages were found public and why it matters, and the CWE-862 finding
is gone. 11 worker tests + 5 control-plane tests, 4 mutations, all caught.

## 109. The session-lifetime check posted to an endpoint most applications do not have

**How it was found.** Four checks read `did not execute` on the registry run. Three had honest
reasons. The fourth said:

> Inconclusive: Sign-in failed (404).

**The fault.** `checkSessionLifetime` posted JSON to a hard-coded `/api/session`. Every
application that signs in through a form answers 404 to that, which is most of them — the
registry, freight and permits-legacy included. The check had therefore never run anywhere, and
its abstention reads in a report as an accusation against the application rather than as its
own assumption.

**Nothing covered it.** Zero tests named `checkSessionLifetime`. That is how it survived.

**The third instance of one pattern**, which is the part worth keeping:

| defect | the check | what it assumed |
| --- | --- | --- |
| 101 | `auth.lockout` | its positive control needed no password |
| task 53 | `auth.session-logout` | the sign-out link is on `/` |
| 109 | `auth.session-lifetime` | the sign-in is `POST /api/session` |

All three are a check performing its own sign-in by convention instead of asking the engine,
which *establishes* the sign-in — a form, HTTP Basic, or any of the usual token endpoints.

**And the lifetime itself was being discarded.** `credentialFrom` keeps only the `name=value`
pair of a Set-Cookie, and `Max-Age` is the only place most applications state a lifetime at
all. `signIn` now returns every Set-Cookie line whole.

**Evidence.** 7 tests, 4 mutations, all caught. The check reaches a form-login application,
reads a lifetime from the cookie or the body, reports a CWE-613 finding above the threshold,
and reports *not measured* rather than *acceptable* where an application states no lifetime.

## 110. The claim that the product needs no model provider was held by nothing

**Not found by a run.** Found by being asked whether the product has any AI dependency, and
checking rather than answering from memory.

**What is true.** The worker and the security engine contain no model call of any kind. The
control plane consults a model in four places, all through one abstraction, and the built-in
rules engine answers all five schemas the platform asks for — deterministically, offline, with
zero tokens and zero cost reported so an offline run is never mistaken for a paid one. Healing
never calls a model; it only records whether a suggestion came from one. `LocalProvider` says
so in its own words: *"It exists so the platform is fully functional without an API key."*

**What was not true: that anything enforced it.** The five schemas were covered by five
separate tests, and the dispatch ended in

> `_ => throw new NotSupportedException($"The local provider has no rules for '{schemaName}'. Configure a model provider to use this feature.")`

So a sixth schema added without a local rule would have left one feature dead — dead at the
moment a user reached it, in a product that does not require a provider — with nothing in the
suite going red.

**Fixed.** `AiSchemaCatalog.All` enumerates the set, and a theory walks it: every schema is
answered, none reports a token count or a cost, the engine is always configured, and it never
names itself after a frontier model. A separate test compares `All` against the schema
constants by reflection, so a constant left out of the list cannot hide.

**Evidence.** 13 tests. Two mutations: a sixth schema with no local rule fails 2 of them, and a
schema constant left out of `All` fails 1. Both caught.

## 111. Discovery mapped the application as one identity, so role-gated screens did not exist

**How it was found.** UR_D02 on the university registry: a grade-override endpoint offered in
the interface to a registrar alone and accepting a lecturer. The ground truth named two routes
and the run reported both as never reached.

**Established by hand.** Signed in as the lecturer, `/grades/override` answers **403**. Signed
in as the registrar, **200**. And the link to it appears in the registrar's navigation and not
in the lecturer's: not greyed out, not refused — absent.

That last fact is what makes this architectural rather than a reach problem. Re-visiting
addresses the crawl was *denied* would find nothing, because nothing was denied: nothing was
ever requested. The navigation is what differs, so the navigation is what has to be read again.

**The fix, and the two faults behind it.** After the main crawl, discovery signs in as the
other accounts configured and re-reads the pages already mapped, following whatever they offer
that nothing else reached. A browser context per account, never shared. Bounded in three
directions. The primary crawl stays the authority on the page model.

Then the first run of it mapped the two **students** and never the registrar, and reported
truthfully both times that it had found nothing new. The bound took the first accounts on the
list; two students hold the same role and see the same menu. It now takes one account per
distinct **role**, which is what makes a navigation differ. The bound was doing its job; the
choice was not.

**Evidence.** `1 screen(s) were reached as registrar dlamini and by no other account in this
run: /grades/override`. 14 pages rather than 13, 10 forms rather than 9, 618 designed tests
rather than 553, 29 scan targets rather than 27. 25 tests across the worker and the control
plane, 7 mutations, all caught.

## 112. The privilege check compared reads, and judged restriction by the words in a path

**How it was found.** Immediately after 111. The registrar-only screen was mapped and the
endpoint behind it was in the surface, and `authz.vertical` still reported nothing.

**Two faults, both named in the check's own source.**

It could only ever read. It asked whether two roles could `GET` a route — which answers the
wrong question for an endpoint that *does* something, and a privileged function is a write. It
was also only offered to authenticated collections taking no identifier, the read shape, so the
one shape broken function-level authorization actually takes was never pointed at.

And whether a route was *meant* to be restricted came from the route's own name. The function's
notes already called that a convention rather than proof, and it cannot be widened: doing so
once produced seven false positives on the freight platform, of the form `operations reaches
/billing/payments, which names itself administrative` — about a page a finance team uses all
day. `/grades/override` reads as ordinary, and correctly so.

**The evidence it was missing was in its own comment:**

> The stronger version of this check is the application's own interface: a control the
> privileged user is shown and the lesser user is not is the application declaring the route
> restricted.

That screen is the form's own page, which the attack surface was discarding (`WitnessUrl:
null`). It is now carried.

**A write is judged in three observations, each able to stop the check honestly.** The
privileged role opens the screen. The lesser role is refused it — which is the application
declaring the function restricted. The lesser role sends the request that screen's own form
submits, carrying its own anti-forgery token, because a body the endpoint rejects for its own
reasons measures the body and not the permission. Only all three together are a finding, and
then it is observed rather than inferred.

**Evidence.** The finding states the chain: *"The application refuses /grades/override to
lecturer chen (403) and shows it to registrar dlamini (200), so it declares this function
restricted in its own interface. The endpoint behind it answered 200 to lecturer chen sending
the request that screen's own form submits."* CWE-285, which is one of the three the ground
truth accepts, on one of the two routes it names.

The guard matters as much as the finding. On `/timetable/import` the same check abstained:
*"/timetable is shown to lecturer chen as well as to registrar dlamini (200 and 200), so the
application is not declaring this function restricted and a write reaching it is not an
escalation."* That is the difference between this and the version it replaced.

Registry detection 9 of 11 → **10 of 11**, all ten security defects found. 9 tests, 6
mutations, all caught. One of the nine failures along the way was my own fixture rather than
the check: `/api/grades/override` also ends with `/grades/override`, so the write was matching
the screen's branch and the check looked wrong while behaving correctly.

## 113. The sign-out check had nowhere to look, and refused to establish a sign-out that declares itself

`SECD-008`, `SECM-008` and `SECR-001` failed together on the run of 2026-12-07, and all three
were one cause. The detection check reported:

> inconclusive: None of the 1 address tried answered differently with and without a session,
> so none of them can show whether a token still works.

Measured directly against the authentication lab. `/` answers **200 and 560 bytes signed in or
out** — a static page carrying the sign-in form — so it cannot witness anything. `/api/session`
answers 200 with a session and 401 without; `/api/profile` the same. The check was handed
neither: its caller in the worker passes `probeCandidates: context.authenticatedAddresses`,
and the measurement passed none, so the candidate list was `['/']` and nothing else.

That is the third time a check has been measured on a path the product never takes — the
lockout probe's missing password (defect 101), the sign-out witness read from a 302's empty
body — and this time it hid two separate gaps behind each other.

**The first gap: the witness.** The address a session-sensitivity comparison can be drawn
against came only from what discovery handed over. An application whose mapped pages all
render the same to anyone, or a scan that mapped none, had nowhere to look and reported "not
testable" where one request settles it. Conventional addresses are now *tried* — and only
tried. Each is still fetched twice and kept solely because it answered differently, so a
convention the application does not serve is discarded rather than believed. The comment this
replaces was right that `GET /api/session` returning 200 must not be *assumed* to mean a
working session; with the comparison in place, convention picks what to look at and the
observation decides what it means.

**The second gap, behind it: the sign-out.** Once a witness was found the check still stood
down, because the lab's own sign-out is `DELETE /api/session` and nothing draws it on any page.
`findSignOut` correctly returned null, and the check refused to guess — for a sound reason,
stated in its own comment: a request to an address that is not the sign-out leaves the token
working, and *"the token still works"* then means *"nothing tried to end it"*, which reported
as the flaw is a false positive against an application that invalidates correctly.

What makes it answerable is that **a sign-out, unlike a read, declares itself**. An application
that ends a cookie session clears that cookie in its response. A response clearing the very
cookie the identity authenticates with is the application saying the session is over, and a
candidate is accepted on that evidence and on nothing else. On a bearer identity there is no
such declaration, so the candidates are not sent at all rather than sent and guessed at.

**And the two needs wanted different pages.** The crispest witness is a JSON endpoint answering
200 against 401; the sign-out control is only ever drawn on HTML. Reading the control off the
witness alone — which is what defect-fix 06c3a919 correctly introduced for an application whose
root redirects — loses it the moment an endpoint wins the comparison. The first HTML a
signed-in request returns is now kept regardless of which address becomes the witness.

**Measured.** Vulnerable: one `SessionNotInvalidatedOnLogout` finding, three exchanges, against
`DELETE /api/session`, CWE-613, OWASP A07:2021, severity High reproducible from its stored
factors at 15 — every field the ground truth names. Corrected: no finding, and the reason is a
comparison rather than a threshold — *"the token stopped working: /api/session answered 200||1
with the session and 401||0 after sign-out"*. Lab detection **33 of 34 → 34 of 34**, 0 false
positives.

Six tests, six mutations, all caught. The two that matter are the negative ones: a candidate
answering 200 without clearing the cookie is **not** accepted as the sign-out, and clearing
*some other* cookie is not clearing the session. Without those two the fix would be the false
positive its predecessor refused to risk.

## 114. Six golden checks found decisions by matching prose, and a wording change read as six product failures

`AQI-043`, `AQI-060`, `AQI-061`, `AQI-062`, `AQI-069` and `AQI-070` failed on the same run,
reporting things like *"no selection decision"*, *"reasons: none"* and *"the run observed no
error responses at all"* about a pass that had recorded every one of them.

Each located a decision by matching its summary sentence, and those sentences carried a literal
`(s)`:

```js
const selection = find(/Selected \d+ of \d+ existing test\(s\) to re-run|Nothing to re-run/);
const dynamic   = find(/Observed \d+ distinct error response\(s\)/);
```

Defect 69 replaced the product's `(s)` strings with counts that agree with their nouns, so the
pass now records `Selected 0 of 7 existing tests to re-run`. Nothing matched again. The checks
found `null`, and three of them are `critical`, so a change to how the product spells a plural
was published as six failures of the agent.

This is the measurement failing, not the product, and it is the fourth time on this file's
record that a `verify-product` failure has been one — which is why it is numbered with the
product's own defects rather than written off.

**An evidence name is an identifier; a summary is prose for a person.** The product emits
`notSelected`, `actedOn`, `existingCompared`, `accountedFor` and
`journeyPromotionLimitation` as *keys*. A check that locates a decision by the evidence it
carries is asking about the decision; one that matches its sentence is asking about its
phrasing. All six now locate by key, and so do four more that were latent: the duplication,
correlation and journey-promotion locators were matching only their "nothing happened"
alternative, so their positive branch had been silently unmatchable since defect 69 and would
have failed the first time the lab gave them something to find.

Where a sentence *is* the claim it is still asserted as one. `AQI-043` says the coverage
denominator must be named, so it reads `measuredAgainst` and requires a count of pages and a
count of endpoints — but `\d+ pages?` rather than `page(s)`, because either number may be 1 and
the assertion is on the count being there, not on how the noun is spelled.

## 115. Four end-to-end paths were unverified because a sweep's own schedule could not be shortened

`SECW-N002`, `SECW-N003` and `REL-007` each abstained, and each said the same thing in
different words: the behaviour is covered by unit tests and was driven by hand once, and what
no automated test covers is the round trip, because it needs a timer to elapse and a suite that
waits out an hour is a suite nobody runs.

That was true and it was not a good enough reason, because the obstacle was half-removed
already. The *grace periods* were configurable — `Security:StrandedAfterMinutes`,
`Execution:StrandedAfterMinutes` — and the *sweeps that act on them* were not:

```csharp
private static readonly TimeSpan SweepInterval = TimeSpan.FromMinutes(2);
```

So shortening a grace to one minute still bought a wait of up to three, and shortening it
further bought nothing at all. A grace period is a safety property; a poll interval is a
schedule. Both are configurable now, with the defaults unchanged, and
`./scripts/verify-product` sets them short for its own run.

**The execution grace was left at its floor of two minutes rather than lowered.** It clamps to
`[2, 240]` because a shorter one could reap an execution that is merely slow, and that is a
safety property that does not get lowered to suit a test. `REL-007`'s own abstention text had
said to set it to 1 — a value the product silently raised to 2 — which is now corrected.

Measured, each now a real check rather than an abstention:

- `SECW-N002` — a scan queued with the worker stopped is **abandoned** after the grace, its
  reason points at the platform rather than at the application, the audit trail records it, and
  the gate still reads **NOT SCANNED**. All four, end to end.
- `SECW-N003` — an enabled schedule on a one-minute cron fires by itself, the scan **completes**
  with checks executed, and both `scheduleFired` and `securityScanStarted` name the schedule.
- `SECW-017` (new) — a schedule against a scope that permits destructive testing is refused
  every time, **no scan is ever queued**, and after three refusals the schedule disables itself
  with the reason attached. The abstention had argued this escalation was unreachable because no
  stock role holds `project:write` without `security:scan:destructive` — true of a *user*, and
  beside the point for a schedule: the sweep holds no permissions at all, so the refusal is both
  reachable and the whole promise.

One correction to `SECW-N003` on the way: its stated expectation said "the worker runs it" while
its assertion only checked that a scan had appeared. It followed the scan to `completed`.

## 116. Production security scanning could never hold an identity, and nothing said so

`SECN-001` and `SECW-N001` abstained on the grounds that "no production environment exists
here", which confused the environment with the classification. Production is a flag on an
environment, a written authorization on that environment, and a permission on an account — all
ordinary state. The synthetic lab can be declared production, and a verification suite must
never point this at a real deployment anyway.

Exercising the permitted path for the first time found something the refusal tests could not:
**a sign-in is a POST**, so the rule that state-changing requests are never run against
production refused it too. Measured on the lab: **7 requests refused, the sign-in among them**,
and every check needing an identity reporting inconclusive.

```
{"url":"http://127.0.0.1:4404/api/session","method":"POST","risk":2,"testId":"sign-in",
 "reason":"productionNotAuthorized",
 "explanation":"State-changing security tests are never run against production."}
```

So production scanning examined the unauthenticated surface and nothing else. Safe, and nearly
useless: broken access control — IDOR, horizontal and vertical escalation, the largest category
in the OWASP Top 10 — can only be examined by an identity. A user turning production scanning
on would have got missing headers and a page of "inconclusive".

**The fix is a third switch, on the environment, off by default.** Whoever owns a deployment is
the one who knows whether a synthetic account may sign in to it, and the product already has
exactly that decision point: a written reason, an organization-level permission, an audit entry
naming who and when. `ProductionSignInAuthorized` joins it, and is cleared whenever the
authorization it depends on is withdrawn.

Two lines held firm. It authorizes **authentication and nothing else** — every other state
change against production stays refused, and a destructive request is refused by its own rung
even if something ever marked it as authentication. And `isAuthentication` is set at exactly
two places in the engine, both inside `signIn`, which submits the credentials the caller
configured. `submitSignIn` and `signInExchanges` are not marked, because the lockout check hands
them wrong passwords on purpose: **a scan must never risk locking a real person out of a real
system.**

Verified at four layers — the JS guard that enforces, the C# guard, the service, and the
platform. Measured: with the authorization withheld, no session and 7 refusals; with it granted,
a session and none.

**Three of the mutations are worth reading.** Marking everything `submitSignIn` sends as
authentication was **not caught** by driving the lockout check, because that check is refused at
its positive control and never reaches its attempts — a test that cannot observe the thing it
names passes for the wrong reason. The property is now asserted where it lives. And once that
was fixed, marking only `submitSignIn`'s *form* branch still went uncaught, because the fixture
served no sign-in form and the JSON branch was the one being driven. Two branches, two tests.
Six mutations of the engine caught, three of the service caught, four cases added to the C#
guard.

**`SECW-018` also failed first, and it was right to.** It reported 24 requests issued, 9
refused, 5 checks executed and 17 skipped — *identical in both halves of the A/B*, with every
untested area reading "a known username is needed". That is not the production rule being
ignored: it is a scan that was never given anybody to be, because the check posted
`{ applicationId }` with no identities. A test whose two halves cannot differ proves nothing
about the thing between them.

## 117. The C# scope guard enforces nothing, and has its own test suite

Found while adding the production sign-in rule, by editing the wrong file first.
`SecurityScopeGuard.Evaluate` — 23 rules, 8 rungs, and around forty unit tests — is called
**nowhere outside its own test file**. The only reference to it in the whole of `apps/api/src`
is a comment in `AgentPolicy.cs` citing it as an example of a pure function.

The control that actually enforces is `packages/security-engine/src/scope-guard.mjs`, which the
worker runs. The two are near-identical in shape — same eight rungs in the same order, the same
denial reasons — which is the tell: they were written in parallel and kept in step by hand.

The engine's own comment, a few lines from where the guard is consulted, names the hazard
exactly:

> two implementations of one control that drift are worse than one control, because everybody
> believes the wrong half

Both halves of the production rule were added to both guards, and the four new cases to the C#
tests, so this did not make it worse. What is **not** fixed is the underlying fault: nothing
asserts the two agree, so a future change to one is invisible in the other, and a reader
auditing the C# file is auditing a file with no effect. **Parity was the obvious fix and measurement ruled it out.** Driving both over one scenario
matrix would demand an equivalence neither claims. The vocabularies differ — 15 denial reasons
in the engine against 17 in the control plane — and the extra two are the tell:
`UrlRefusedByTargetPolicy` exists only in C#, because its target-policy rung takes the SSRF
verdict as an *input*:

> The existing target policy is the SSRF control and is not duplicated here; the security
> engine is subject to it exactly as the crawler is, and a second implementation would be a
> second place for it to be wrong.

The engine's version instead carries its own forbidden-host list (`169.254.`,
`metadata.google.internal`, …) because the worker has no access to that control. So the same
rung is satisfied two different ways on purpose, and the same refusal is reported under two
different reasons. These are two guards for two places, not a copy and a drift — which means a
parity test would be machinery asserting something false.

What is left is a choice with no safe default, and it is recorded rather than taken:

- **Delete it.** Loses a reviewable statement of the rules, and ~40 tests that pin nothing in
  force.
- **Wire it into the launcher** as a pre-queue check over each target, which is what this
  file's own target-policy comment anticipates and what would give defence in depth. It changes
  which scans are refused, so it is a behaviour change rather than a tidy-up.
- **Leave it, marked.** Done in the meantime: the class now opens by saying nothing calls it,
  that the control in force is the engine's, why the two differ by design, and that its tests
  pin this file rather than the control. A reader auditing the platform's security scope would
  otherwise have audited this file, satisfied themselves, and learned nothing about what runs.

## 118. A browser was retired out from under an execution still creating on it

Found by the product's own verification run of 2026-12-07, which read **769 passed, 1 failed**.
The one failure was `RLS-003`, which compares two runs against the same broken deployment and
requires nothing to have moved:

> TC-0002: stillFailing; unchanged=false; "1 that used to fail now pass, 1 were already failing."

The test that moved was the smoke test, `GET /health` with no auth. The planted fault only
removes `sortCode` from the accounts API, so it cannot touch `/health` — and the database said
why:

```
status 18 (Error)   duration 11ms   steps 1, passed 0, failed 0
browser.newContext: Protocol error (Browser.setDownloadBehavior):
Failed to find browser context for id 10891FC7E490C95E331AC6E955A9FC71
    at async BrowserPool.createContext (browser/browser-pool.js:143)
```

Not a test failure and not an assertion: an infrastructure error that the run comparison then
read as a real movement, which is the exact class of false signal this product exists to avoid.
The shape of the message is the clue. The browser is alive and answering, and does not own a
context Playwright had just made on it — which is what a browser closing underneath a creation
looks like, rather than one that has already gone.

**The race.** `acquire` decided a browser still had allowance; `createContext` spent that
allowance afterwards. Between those two there is an `await`, and in that window a second
execution could read the same allowance as unspent, take the same browser, tip the count over,
and retire it. Retirement then polls `browser.contexts().length === 0` to decide the browser is
finished — and a caller that has not reached `newContext` yet holds no context — so it closed.

The author had seen half of this. The code says, where it declines to close a retired browser
immediately:

> It cannot be closed here — with more than one job in flight another context may still be
> mid-test on it, and closing a browser closes its contexts underneath them.

True, and the guard it chose cannot see a context that does not exist yet.

**Two parts.** The allowance is now spent where it is decided, in the same tick, before any
`await`. And retirement waits for `contexts().length === 0` **and** no creation in flight, with
the in-flight marker released in a `finally` so a creation that throws cannot pin a browser out
of retirement for ever. The public `acquire` stays free of the accounting, because a caller may
want a browser without making a context on it — `version()` does exactly that — and a marker
set there would never be released.

**Three faults of my own on the way, each caught by something rather than noticed.**

The first fix set a fresh browser's `served` to zero, as the original did, which left the
allowance a request short on every browser and the first creation on a fresh browser unmarked —
the very hole being closed. The pre-existing allowance test deadlocked and showed it.

The first version of the new test awaited the first context before starting the second, so by
then the browser held one and retirement waited for that reason alone. **Removing the in-flight
guard — the whole fix — left it passing.** A test that names a race and never interleaves is a
test of nothing. It now suspends the first `newContext` and asserts the browser is still open
while the second execution retires it.

And marking the in-flight creation inside the public `acquire` leaked, because `acquire` is
called by callers that never create a context; the existing test that waits for a retired
browser to close caught that too.

Four mutations, all caught, including the original fault. Worker tests 912 → **915**.

## 119. A refused sign-out candidate ended the search instead of being skipped

Found on the banking target, in code written the same day for defect 116.

The sign-out check walks a list of conventional addresses looking for one that clears the
session cookie. The list mixes methods on purpose: `DELETE /api/session`, `POST /api/logout`,
`GET /sign-out`, and five more. The scope guard escalates **any** `DELETE` to destructive
whatever risk the caller declares, and an ordinary scan is not authorized to test destructively.
`DELETE /api/session` is first on the list, so it was refused — and the code returned there, on
the reasoning that the rest of the list is the same class of request and would go the same way.

Three risk classes, three different scope flags. `GET /sign-out`, which the banking target
serves and which clears its cookie, was never tried. `auth.session-logout` abstained, and a
session that genuinely outlives sign-out went unexamined. It is NB_D21 on that target, planted
critical.

A refusal now records which candidate and why and the walk continues. Where every candidate was
refused the reason says so and names them, because that is a limit of what the scan was
authorized to do and not a statement that the application has no sign-out. Blaming the
application for the scan's own configuration is what this whole family of faults keeps doing.

Two tests, two mutations, both caught. Both tests also failed first for reasons of their own:
the stubs replace `request()`, whose `method` defaults to GET, so every witness probe fell
through to a 404 branch and the check stood down before reaching the list under test; and a
passive profile refuses the witness reads too, so the all-refused case needed a production
context, which is the one configuration that allows reads and refuses every write.

With it in, `auth.session-logout` executes on the banking target and reports **NB_D21**:
*A session token still authenticates after sign-out*, `GET /sign-out`, CWE-613.

## 120. A slot for mapping as another account was spent on the role already mapped

Found on the banking target. Five accounts: two customers, a teller, an auditor, a supervisor.

`chooseIdentitiesToMapAs` picks one account per distinct role, because two accounts holding the
same role see the same menu and the second teaches nothing the first did not. That is defect
57's own reasoning and it is right. The role it cannot see is the primary one's: the function is
handed the **additional** accounts only, and the primary identity's role is nowhere in its
input.

The primary crawl signs in as a customer. The list begins with the second customer. So the first
of three slots went on the role already mapped, and the run reported it as a success:

> 7 screens were reached as customer brandt and by no other account in this run:
> /accounts/acc-2001, /accounts/acc-2002, /accounts/acc-2001/statement,
> /accounts/acc-2001/interest, /accounts/acc-2002/statement, /accounts/acc-2002/interest

Seven screens nothing else reached, which reads like the mechanism working. Four route shapes,
every one already mapped under the first customer's identifiers. New records, not a new
navigation.

The supervisor was fourth on the list and was never signed in as. It is the only account whose
menu carries `/admin`, and `/admin` carries both back-office forms:

```
GET /admin as s.vance -> 200, action="/admin/adjust" action="/admin/freeze"
GET /admin as a.okafor -> not in its navigation at all
```

NB_D18 and NB_D19 are the endpoints behind those two forms. Three of the nineteen ground-truth
routes nothing reached were `/admin`, `/admin/adjust` and `/admin/freeze`.

**The fix is not to ask for the primary's role.** That would need the owner to state it, and
the bound exists to be useful without new configuration. What decides the question is already
observable: the slot is spent on an account whose navigation offers a **route shape the map does
not already have**. Route shape rather than address is the whole point — `/accounts/acc-2001`
and `/accounts/acc-1001` are one screen shown different data.

So: sign in to more accounts than are crawled as (five, against three crawled), read what each
one's navigation offers, and spend a slot only where something new is offered. An account whose
navigation offers nothing new is noted and costs one sign-in and one page read.

Four tests, three mutations, all caught. The one that matters is M1, which stops consulting what
is already mapped: the second customer then reads as a new navigation again, which is the defect.

## 121. "A read-only account can perform a write" was claimed from a label, not from the application

Found on the banking target, by reading the scan's own findings for false positives — which is
worth doing after every improvement, and produced three here.

The finding claims CWE-269 at `cweConfidence: 'confirmed'`. For the claim to hold the
application has to be treating the account as one that may not write. The check's only gate was
that the account is **configured** with a read-only role and the write succeeded.

Three findings on this target, every one against an endpoint the application openly offers that
account. Verified by hand against the running application:

```
GET  /disputes as the auditor -> 200, carrying the dispute form
GET  /payees   as the auditor -> 200, carrying the payee form
POST /disputes as the auditor -> 201
POST /payees   as the auditor -> 201
```

The write succeeding there is the application working the way it is built. The third finding was
on `/password-reset`, which is public.

`checkVerticalEscalation` settled this exact question on the university registry, and its own
comment states the answer: *an application that shows a control to one role and refuses the
screen to another has declared the function restricted, in its own interface, where a name in a
path only hints.* A role in a configuration file is a statement of intent, not evidence about
the application. The machinery is already there — `target.witnessUrl`, the screen the form lives
on — and was passed to `authz.vertical` and not to `authz.readonly`.

Now: where the screen is known, the read-only account has to be **refused** it before a write
reaching the endpoint is an escalation, and the finding quotes both halves. Where the screen is
served to the account, the check stands down and says which screen and with what status — and
adds that if that screen should not be offered to a read-only account, the finding is the screen
rather than the endpoint. Where no screen is known the check still reports, because the
configured role is some evidence, and says in the finding that the restriction rests on the
configuration rather than on anything the application says; `cweConfidence` is `likely`, not
`confirmed`.

The genuine read-only violation on this application is NB_D19, a freeze control at `/admin`
that the auditor is **not** shown. It was missed, for defect 120's reason rather than this one.

Three tests, three mutations, all caught. Engine tests 521 → **524**. 521 passed before the
change and 521 after, which is how it was established that nothing held the old behaviour.

## 122. A wizard that carries its step in a hidden field drew no tests and no gap either

Defect 70 fixed half of this and the banking target found the other half.

That entry established the position and it has not changed: reaching a wizard spread across
addresses is a journey rather than a form, so the engine does not design step tests for one —
it records a coverage gap naming the shape and pointing at the journey recorder. The product's
own rule is that it must not be silent, and the gap is how it keeps that rule.

`LooksLikeOneStepOfAWizard` reads the **page's address** for a parameter named for a step
holding a number, which is the convention freight uses: `/shipments/new?step=2`.

The banking target's payment flow is three steps and step one is served at
`/payments/transfer` with no query at all. The step it is heading for is in the form:

```html
<form method="get" action="/payments/transfer" data-testid="payee-form">
  <input type="hidden" name="step" value="2">
```

So the address said nothing, the detector said nothing, and the run said nothing: 27 tests for
step one, no suite for steps two or three, and **no gap**. The two later steps were never
mapped either — the Back links `?step=1` and `?step=2` normalise to the address already
visited — so nothing anywhere in the run named the shape.

**Seventeen of that target's thirty-four planted defects sit behind those three steps.** The
daily transfer limit, the negative amount, the decimal truncation, the browser-only required
field, the missing idempotency key, the concurrent-transfer lost update, the debit before
validation, the anti-forgery token, the stack trace, the step-back data loss, the false success
screen and the frozen-account payment are all reached by filling step one, then step two, then
confirming. That is one capability, and on an application built the way banks build payment
flows it is half the risk.

**Fix.** A hidden field named for a step is the form declaring itself one step of a wizard,
exactly as an address carrying one does, and the gap is now recorded for both. Values are not
consulted because discovery records hidden inputs by name on purpose — a hidden field's value
is as often a token or a record id as it is data — and the name is enough: `page` is excluded
by the same name list that excludes it from the query, and for the same reason, so a listing's
filter form carrying a hidden `page` is still not a wizard.

Two tests, two mutations, both caught. M1 reverts to reading the address alone, which is the
defect. Control-plane form-engine tests 74 → **76**.

**Still not fixed, and still deliberate: driving the wizard.** What changed is that an
application of this shape no longer passes in silence. The honest reading of the banking
measurement is that the figure it produces is mostly a measurement of this one gap.

## 123. No stated rule about a rate could be evaluated, because a percentage was not a figure

Found on the banking target, by asking why a rule that named the right screen was skipped.

The savings interest screen shows all four figures the rule needs:

```
Annual rate 3.60%   Balance used £19200.00   Days accrued 30   Interest accrued £56.81
```

`19200 × 3.6% / 360 × 30 = 57.60`. `56.81` is the same sum on a 365-day year, and the product
terms state 360. That is NB_D01, planted critical, and the whole of it is on one screen — which
is exactly the shape the rules engine exists for.

The rule was written, matched the screen, and was skipped on all four accounts:

> Not evaluated: this screen does not show 'annualrate', which INTEREST_ON_A_360_DAY_YEAR is
> about. What the screen does show: 'balanceused', 'daysaccrued', 'interestaccrued',
> 'interestbase', 'interestdays'. A rule whose fields cannot be found is not a rule that passed.

Honest, specific, names the missing field and lists what was available — and the cause was one
line in `readNumber`:

```ts
// A percentage is not an amount, and a column of them does not sum to anything.
if (trimmed.includes('%')) return null;
```

**For its own callers that comment is right.** The oracles above it sum and total table
columns, and a column of percentages sums to nothing. The business-rule evaluator shares the
function, and for it the refusal is backwards: a rate is the most common thing a stated rule is
about. Interest, APR, fees, margins, commission, tax bands, discounts, surcharges, LTV — in
banking, lending, insurance, payroll and retail, a stated rule about a percentage is the
ordinary case, and not one of them could be evaluated. The feature read as working because every
such rule came back "the screen does not show that field" rather than failing.

**Fix.** The reading is split. `readNumber` keeps refusing a percentage, so the column oracles
are unchanged. `readNumberOrPercentage` accepts one, and the screen reader behind stated rules
uses that.

The value is **the numeral as displayed**: `3.60%` is 3.6, not 0.036, because the evaluator's
premise is the figures a screen shows. A rule meaning a fraction divides by 100, which the
banking target's own rule now does, and getting it the wrong way round shows up at once because
a broken rule reports its own arithmetic.

**One existing test asserted the old behaviour** — `a figure readNumber refuses is not a value`,
with `margin 14%` among its cases. It was replaced rather than deleted: the percentage case now
asserts the opposite, with the banking screen's four figures as the fixture and the arithmetic
(56.81 against 57.60) as the assertion, so the defect is what the test is about. The other two
cases, `12 of 30` and `n/a`, stay as they were.

Two mutations, both caught, and the pair is the point: M1 refuses percentages in the evaluator
again, which is the defect; M2 lets the column oracles accept them, which breaks `readNumber`'s
own test. The split is held from both sides.

Worker tests 915 → **920**.

## 124. The object-level authorization check was never asked of a page

Found on the banking target. It is the highest-severity gap of the six this exercise produced,
and the fourth instance of one pattern.

`authz.bola` asks whether one signed-in identity can read a record belonging to another: OWASP
API1:2023, the first item on that list, and the surface builder's own comment calls it "the
highest-priority capability in the brief". On this target it **was not in the configured check
set at all**. Three of the thirty-four planted defects are object-level authorization.

**Two gates, both requiring an API endpoint.**

The surface builder adds `Bola` in the endpoint branch, under a comment that begins "an
authenticated endpoint that takes an object id is the BOLA shape" — and nothing in that
sentence is about JSON. The page branch adds `ErrorDisclosure` for a page whose address carries
an identifier and stops there. The engine's `checkBola` then required `{id}` in the path, which
only an observed API endpoint ever carries, because a page's route is recorded literally:
`/accounts/acc-1001`.

So an application that serves its records as HTML got **no object-level authorization testing**.
This target has four authenticated account pages, each carrying an account id, five identities
with declared resources, and a planted defect serving any customer's account to any signed-in
customer. Nothing asked.

**The fourth instance of the pattern**, and the previous three are all in this file. Defect 54:
the error-disclosure check required `{id}` and so was never asked of a page — the fix for that
is `templateFromLiteral`, nine lines above where BOLA needed it. Defect 98: the rule that an
invented address is not a page was written one function away and applied to endpoints only.
Defect 106: two checks that existed but were only ever asked of the JSON surface. Each time, a
check that works, a surface it was never pointed at, and a run that reads as complete.

**Fix, both halves.** `checkBola` derives the template from a literal path where it has none,
exactly as `checkErrorDisclosure` does, so the owner's declared resource is interpolated and
both arms ask for the same record. The surface builder offers an authenticated page whose
address names one record to the check, with the reason written out.

Public pages are excluded on purpose: BOLA compares two signed-in identities, and an address
answering a caller with no session at all is `authz.missing`'s question.

Four engine tests, three control-plane tests, five mutations, all caught. Engine 524 → **528**;
attack-surface tests 89 → **92**.

**One of my own tests was testing nothing, and the mutation found it.** The public-page case
used `/statements/stm-1001-11`, which is not recognised as an identifier — three letters and
two separators match none of the patterns — so the branch was never entered and the assertion
held for the wrong reason. Marking the page check unconditional left it green. It now uses the
same address as the test above it and first asserts that the branch really was entered, by
requiring the error-disclosure check that shares it. That is the third time in this file a test
has named a behaviour and failed to exercise it; the mutation is what catches it every time.

## 125. One lockout fact became two rows, and the second named an address it never touched

Found on the banking target, by reading the scan's own findings for false positives.

Two `auth.lockout` rows, one fact:

```
auth.lockout  POST /sign-in         CWE-307  6 consecutive failed sign-ins were never throttled
auth.lockout  POST /password-reset  CWE-307  6 consecutive failed sign-ins were never throttled
```

The second row's description quotes the evidence from the first:

> 6 failed sign-ins for the same account were each answered **401**, with no lockout, delay or 429.

Verified by hand against the running application:

```
POST /sign-in        with a wrong password  ->  401 401 401
POST /password-reset with a wrong password  ->  202 202 202
```

`/password-reset` answers 202 to every submission and never 401, because not revealing whether
an account exists is what a reset form is supposed to do. A reader following that row finds
nothing wrong at that address, and the row states that the application fails to throttle an
endpoint the check never sent a request to.

**Cause.** `submitSignIn` asks the engine, which sends to the application's own sign-in form
however it is spelled — that is defect 109's fix, and it is right. The finding then used
`endpoint: path`, the surface target this check happened to be invoked for. The reset form
carries a username field, so the surface offers it to the auth family, and the check dutifully
ran the application's real sign-in six times and filed the answer under the reset form's address.

**Fix.** The finding is addressed where the requests went, taken from the exchange, with the
target as a fallback for a scanner that records no address. That corrects both halves at once:
the row is addressed where its evidence came from, and the two rows become one fact at one
address, which the fingerprint collapses.

Two tests, two mutations, both caught. 528 engine tests passed before the change and 528 after,
which is how it was established that nothing held the old behaviour. Engine 528 → **530**.

## 126. Nothing made "this check is pointed at no surface" visible, four times running

Not a defect in the product's behaviour. A defect in how the product is held, and the reason the
same fault has now been found four times on four different applications.

Defects 54, 98, 106 and 124 are one shape:

| | |
| --- | --- |
| 54 | the error-disclosure check required `{id}`, which only an endpoint carries, so no page was ever asked. A registry answered a malformed student id with a stack trace: the page was mapped, the check existed, and the two never met |
| 98 | the rule that an invented address is not a page was written one function away and applied to endpoints only |
| 106 | two checks that existed and were only ever asked of the JSON surface |
| 124 | object-level authorization — OWASP API1, the first item on that list — asked only of observed API calls, so an application serving its records as HTML got none of it |

Every one reads as a working run. Nothing goes red, the report is full of findings, and the
missing question is missing silently. Each was found by pointing the product at an application
shaped differently from the last one, which is an expensive way to find out and does not scale:
the next shape finds the next one.

The selection itself is the problem. It lives in two long branches of prose in
`SecurityAttackSurface` — one for pages, one for endpoints — each individually well argued, and
nobody reads both at once. 124's own comment is lifted almost verbatim from 54's, nine lines
above where it was needed.

**What is added is a table, not a judgement.** `WhichSurfacesEachCheckReachesTests` freezes which
checks each shape of surface is offered today: an authenticated page naming one record, a public
page naming one record, an authenticated page naming none. It cannot know whether a question
*ought* to apply to a shape — that is judgement, and a test cannot hold it. What it can do is
make the answer impossible to change by accident. Adding a check, or editing either branch,
fails here, and the diff names exactly which shape gained or lost which question.

The second half is the one that would have caught 54, 106 and 124 when they were written:
**every check in the catalogue is either reachable from a page or named as one that is not, with
a reason.** A check nothing can reach is dead code that reads as coverage. The list of exclusions
is short enough that adding to it is a conversation rather than a commit.

Four tests, two mutations, both caught. Reverting 124 — pages no longer offered to BOLA — fails
**two** of the four: the table, and the reachability assertion, because `authz.bola` becomes
unreachable and is not in the reasons list. Dropping a check from the reasons list fails the
reachability assertion on its own.

Control-plane tests 2185 → **2194**.

**What this does not do.** It covers the page shapes only. Forms, endpoints and state-changing
links carry the rest of the catalogue and are not frozen here, which is the obvious next step and
is named rather than done.

## 127. One finding was the sole support for two defects, and nothing said so

A defect in the measurement, which this file numbers alongside the product's own because a
measurement wrong four times in eleven cannot be read without investigation — defects 99, 101,
102, 104, 105, 113 and 114 are the precedent.

Run 7 against the banking target printed **12 of 34** and **two of its twelve were wrong**.

**NB_D02 and NB_D01 shared one finding, verbatim.** The rule failing on
`/accounts/{id}/interest` reads *"Credit interest accrues on a 360-day year, as the product terms
state, not on 365"*. That is NB_D01. NB_D02 is interest accruing on the **pending** balance
rather than the cleared one, and the day basis says nothing about which balance was used. Same
route, and NB_D02's keyword list contained `interest`, so route and wording both matched.

**NB_D34 was credited to a CSRF finding.** Its keyword list contained `state`, which matches
*"A state-changing request succeeds with no anti-CSRF token"* — boilerplate in every CSRF finding
— and one of those sits at `/admin/freeze`, which is one of NB_D34's own routes. So "a frozen
account still accepts outgoing payments" was marked found on the strength of a missing token.

**Two fixes, and the structural one is the fix.**

One piece of evidence establishes one defect. Where two rest on the same finding the measurement
cannot say which it is about, so **neither is counted** and both are reported as `shared?`, naming
the other and quoting the finding. That is the conservative direction, and this driver's own
comment states why: counting a non-detection as a detection is the worst direction to be wrong
in, because nothing downstream questions a success. A reader seeing two defects claim one finding
can judge it; a reader seeing two detections cannot.

The keyword lists are mine and were also wrong, and correcting them **lowers** the score, which is
the direction that matters. `interest`, `balance` and `accrual` all appear in a different defect's
finding on the same screen. `state` and `status` match almost any finding's prose — one an HTTP
status, the other CSRF vocabulary. Both corrections are recorded in `target.json` with what
established them.

**The rule that earns, for the third time in this file:** check each credit against the finding
behind it before quoting a detection count. It has now caught inflation in three separate
measurements (104, 105, and this one).

**Run 8 printed 10, which was the prediction, and the structural guard did not fire.** The
keyword correction removes the match before the shared-evidence check is reached, so NB_D02 and
NB_D34 read as plain misses rather than as `shared?`, and **no `shared?` line appeared in the
run**. So the half of this fix that does not depend on my keyword quality — the half that is
supposed to catch the next instance whoever writes the keywords — is held by nothing on live
data. It is reasoned, not observed, and this file's own rule is that a pass means it ran and
there is evidence.

Stated as a gap rather than claimed: the scoring logic in `run-target.mjs` is a script with no
exports, so there is nothing to point a test at. Making the verdict assembly importable and
asserting the shared-evidence rule against a fixture is the honest next step, and the fixture is
already written down above — NB_D01's finding, claimed by NB_D01 and NB_D02.

## 128. The injection family probed anonymously, so a search behind a sign-in was never reached

NB_D28 on the banking target: the transaction search concatenates its filter straight into the
query. Observable by hand in one request, signed in:

```
GET /transactions?q=coffee  ->  200,  1 <tr>   (the header alone)
GET /transactions?q='       ->  200, 11 <tr>   every customer's rows, not just the caller's
```

`injection.sql` **ran**, returned no finding, and recorded **no reason** — the one outcome worse
than a false positive, because a reader takes it for a clean result and nothing downstream asks.

**Three faults, and the first one is the whole cause of the miss.**

**One. The probes were sent as nobody.** All three declared `as: 'unauthenticated'` and carried
no credentials, so the live answers were:

```
GET /transactions?q=... anonymous  ->  302, 0 bytes.  Three times, identically.
```

Three identical redirects, nothing to compare. Established by A/B against the running
application: signed in, and with the row-counting fault still in place, the check finds the
defect on one indicator. So this fault alone accounts for it.

The same anonymity was in `checkCommandInjection` and `checkTemplateInjection`.
`checkReflectedXss` beside them already carried an identity, and `checkErrorDisclosure` states
the rule in its own comment: with a session where one is available and without one where it is
not. **Most business software puts its search behind a login, so on most applications this whole
family was asking an empty question.** `checkNoSqlInjection` is deliberately left anonymous and
now says so: its probe asks whether an operator object gets past the sign-in, and being signed
in already would answer nothing.

**Two. Rows were counted from JSON only.** `responseBody` is the parsed object *or the text*, so
on every server-rendered application `countRows` returned null, `widened` could never be true,
and the behavioural half of the check did not exist. Rows are now counted from a table or a
list, **compared rather than read**: the page's own chrome contributes the same number to both
answers, so the difference is the result set changing. Measured effect on this target: the
finding goes from one indicator to two.

**Three. It returned a pass when it could not count at all**, with a detail that printed
`tautology returned ? rows against a baseline of ?`. Half the check silently absent, published
as the application being sound. Now inconclusive, naming what could not be counted and that
rows are read from a JSON array, a table or a list. A page that renders results some other way
is named rather than passed.

**Live proof, both ways, against the running application:**

```
SIGNED IN   200 / 200 / 200   FINDING: 'q' is concatenated into a SQL query
                              two probes: a database error matching /syntax error/i,
                              and the result set widening from 1 to 11 rows
                              CWE-89, confirmed
ANONYMOUS   302 / 302 / 302   inconclusive, naming that rows could not be counted
```

Five mutations, all caught, including M4 which restores the anonymous probe and M2 which restores
the silent pass. One existing test asserted fault three — *"a response that is not countable reads
as clean rather than as a finding"*, whose comment read "an HTML page has no row count. Guessing
one would invent the indicator." Half right: guessing an absolute count would invent it,
comparing a repeated element between two answers of the same page does not. It was replaced by
three tests, not deleted, and the two cases that were right about `12 of 30` and `n/a` are
untouched.

Engine tests 530 → **534**.

## 129. Discovery could not reach the second step of a wizard, and it needed two things

Defect 70 set the position: reaching a wizard spread across addresses is a journey rather than
a form, so the engine names a gap instead of designing step tests. Defect 122 made that gap fire
for a wizard carrying its step in a hidden field. Both were about *saying so*. This is about
reaching it.

Seventeen of the banking target's thirty-four planted defects live behind a three-step payment
wizard. Discovery mapped step one and neither of the others, so the whole flow looked like one
screen and the form engine designed 27 tests against its first page.

**Why nothing could get in.** The steps are separate addresses — `?step=2`, `?step=3` — and
`visitKey` keeps the query, so discovery *could* have held them apart. The only way to reach
them is to submit step one's form. The Back links that point at the earlier steps exist only
**on** the later ones, so without submitting, there is no way in at all.

### One: a submit inside a GET form is navigation

`decide` refused every submit, under a comment that is right about POST and not about GET: *"A
submit button submits. There is no reading of that which is safe to guess at."* HTTP defines GET
as safe, and a server-rendered wizard advances by GET for exactly that reason.

Still refused where the application's own words say otherwise, and that is not belt and braces:
`permits-legacy` in this same lab changes state on a GET, and the label check is what stops
discovery approving its permits while mapping them. A button reading "Pay", "Approve" or
"Confirm payment" is not navigation whatever method its form declares.

### Two: pressing it did nothing, and said nothing

This is the half that would have shipped as a fix that fixed nothing. Measured in a real
browser, against the banking target's own step one:

```
selectRequired: true,  selectValue: "",  firstOption: <option value="">Choose a payee</option>
formValid: false
click Continue  ->  url unchanged
```

A required select with a placeholder selected. Chromium refuses the submission, so the click
produced **no navigation, no error, and nothing to record** — `found 0, skipped 0`, and the
crawl's own note does not print for that combination. A wizard's first step is always this
shape.

So the form's required and empty controls are filled first, and only then is the submit pressed.
Minimal in three ways, each of them a mutation that is caught: only controls that are
**required and empty**, so a form the application prefilled is submitted as the application
left it; the **first real option** of a select rather than its placeholder; and `password`,
`file` and `hidden` are never touched, because a hidden field is the application's own state —
the wizard's step number lives in one.

**It says what it typed.** A crawl that typed into an application has to say so, and the run
records which fields on which form and why.

### What it does on the banking target

```
Filled 1 required field on the GET form at /payments/transfer (payeeId) so that "Continue"
  could submit  ->  Found /payments/transfer?step=2
Filled 1 required field (amount)                              ->  Found /payments/transfer?step=3
Filled 1 required field at /payments/international (amount)   ->  Found the FX quote screen
Pressed "Search"                                              ->  Found /transactions?q=
```

Pages 30 → **34**, forms 9 → **13**, and `/payments/transfer` appears three times in the form
list: one per step. **"Confirm payment" was not pressed** — POST, and a label that reads as a
change, refused twice over.

Seven tests against a real browser, five mutations, all caught. `checkValidity()` reasoned about
in Node is not evidence about Chromium, so every one of these runs in one. Worker tests 920 →
**933**.

**Not done.** Discovery now *reaches* the later steps and the form engine sees them as three
forms, so each gets its own suite and the step gap fires on each. Designing one test that walks
step one into step two and asserts at the end is still the journey recorder's job, and defect
70's position on that has not changed.

## 130. A run was lost to a flaky session check, and it read as a product collapse

Found while measuring defect 129, by a control run.

One run of the banking target mapped **3 pages** where every other run maps 30, and reported:

> This application signs out on a page load (its session lives in the page), so discovery moves
> through it from inside.
> Discovery failed: page.evaluate: Execution context was destroyed, most likely because of a
> navigation.

The application does no such thing. Verified by hand, the same server, minutes later: sign in,
`GET /` → 200, `GET /accounts` → 200. The session survives a page load perfectly well.

`survivesLoad` decides this once, right after signing in, and when it answers wrongly the crawl
switches to the in-page strategy, which is wrong for this application, and then dies. The whole
run is lost and the report reads as an application with three pages.

**I nearly attributed this to my own change**, because it appeared on the run that introduced
one. A control run with the change reverted mapped 30 pages; re-applying it mapped 31, then 34.
So the flake is pre-existing and independent, and the only reason it is written down here is
that the control run was taken before drawing a conclusion.

**Fixed on 2026-12-09, and the mechanism turned out to be more specific than the guess above.**

The probe opens the current page in a second tab and watches it for up to eight seconds. It
returned "signed out" **the moment it first saw a password field**, anywhere in that window:

```ts
while (Date.now() < deadline) {
  if (await looksSignedOut(probe, auth)) return false;
  await probe.waitForTimeout(250);
}
return true;
```

So the check was biased all the way to one side. An application that paints its sign-in screen
and then replaces it, once it has read a token out of storage, answered "no" from the first
frame — and that is the ordinary shape of a token-based sign-in, not an edge case. The eight
second window was only ever able to confirm "yes"; "no" was decided before anything had
settled.

Two changes, and both were needed.

**The answer is now the state that held, not the state that appeared.** Each look is recorded
with its timestamp, and `settledSignOut` reads backwards from the latest one: the answer is
the probe's current state, and it counts only once it has been that state for two seconds. A
state change restarts the clock, which is exactly what separates a sign-in screen on the way
to a restored session from an application that is signed out. If nothing holds before the
window runs out, nothing is established, and the caller keeps the behaviour that worked before
this check existed.

This also made the common case faster rather than slower: an application that survives a load
used to be watched for the full eight seconds before being believed, and now settles in about
2.25.

**The restrictive answer has to reproduce.** `survivesLoad` is asked once per application and
remembered, because the answer reshapes the whole run: "no" puts discovery into in-app
navigation only, which reaches what it can click and nothing else. So "no" is asked twice and
believed only if both looks agree:

```ts
const answer = (await check()) || (await check());
```

An application whose session really lives in the page refuses every load and says no both
times. A page caught part-way through a restore does not reproduce. "Yes" is still taken on
one look, because it is both the pre-existing behaviour and what an unestablished answer falls
back to anyway — asking twice for it would buy nothing and cost a tab load.

**Evidence.** 16 tests and three mutations, all caught. 13 of the tests are on the decision
rule (`a-flash-of-the-sign-in-page.test.ts`); 3 drive the real check in a real browser against
two applications served by one server, differing only in whether the sign-in screen is replaced
(`a-session-restored-after-the-first-paint.test.ts`).

| Mutation | Caught by |
| --- | --- |
| The settle requirement removed, so the latest look decides (the old behaviour) | 4 tests, including "the probe does not stop watching at the flash" |
| The gate asks once instead of twice | 3 tests |
| The whole original loop restored — answer on the first sighting, anywhere in the window | the live restoring-application test, **failing in 163ms** |

That last one is the defect itself, reproduced and then fixed under observation. With the old
loop the restoring application is called signed-out in 163 milliseconds; with the fix it is
called signed-in after 2.96 seconds, and the application that stays on its sign-in screen is
still called signed-out, after 2.17. The paired case matters: a check that answered "survives"
for everything would pass the first of those tests on its own.

The first of those mutations is worth a note, because writing the test for it exposed a weak
test of my own. The obvious test — feed the whole flash-then-restore sequence to
`settledSignOut` and expect "signed in" — **passes with the settle requirement deleted**, since
the last observation in the sequence is the restored one either way. The real loop never sees
the whole sequence: it asks after every look and stops at the first answer. So the test that
actually discriminates asserts the verdict over each growing prefix, and that no prefix up to
and including the flash yields an answer at all. That is the fourth time in this file a test
of mine was testing nothing, each caught by a mutation rather than by review.

The true-negative case is held by the pre-existing memory-bank integration test, where the
session genuinely does live in the page: it still reads as such, now at 2.25 seconds instead
of immediately.

## 131. A refusal that was not refused did not say what had been submitted

Found by reading run 14's own output, where three planted defects claimed one finding.

The failure, produced word for word by every refusal test in the product:

> Expected the submission to be refused, but it was accepted: the form is gone; no field is
> marked invalid; no error message is shown; no confirmation is shown.

True, complete about the *signals*, and silent on the one thing a reader needs: which value the
application should have refused and did not. On the banking target one such failure, on the
payment wizard's amount field, was claimed by **three** planted defects at once — a negative
amount, an amount with three decimal places, and a success screen shown for a rejected transfer.
Defect 127's guard withheld all three, correctly, because that sentence does not distinguish
them.

It also cannot be acted on. A tester reading it has to go and find the test to learn what was
typed.

**The fix is not new rule syntax.** My first instinct was to let a rule state the rejection it
expected, which would have put the work on the person writing rules and fixed only the rules
path. The message is generic for a simpler reason: nothing was reporting the request. So the
failure now names it, read from the submission itself:

```
amount="-250.00"      a negative amount
amount="10.129"       a third decimal place
amount="   "          whitespace only
```

**From the request, not from the test's intent**, because what a form was *given* and what it
*sent* are different claims and only the second is evidence. A GET form carries its values in
the query and a POST form in the body; both are read, and the window is the one established by
defect 97's `networkMarkBeforeLastAction`, so the page's own loads are not mistaken for the
submission.

**Secrets are named with their value withheld** — `password=(withheld)`, `cardNumber=(withheld)`.
A failure message is written into a report and a bug tracker.

Eight tests, four mutations, all caught. **One of the eight was testing nothing** and the
mutation found it: the case named "ignores the page's own loads" put the submission last in the
event list, so the search found it first whether or not page loads were excluded, and deleting
the exclusion left the test green. The real sequence is submit, then the browser loads the page
the server returned, which is seen first searching backwards. That is the third time in this file
a test of mine has named a behaviour without exercising it.

Worker tests 933 → **941**.

## 132. The worker's concurrency could not finish a run it had designed

Not a fault in any check. A default that stopped being right when the product got better at
finding things to test.

`WORKER_CONCURRENCY` defaulted to **2**. Measured against the banking lab:

```
concurrency 2:  ~22 tests a minute   986 tests → ~45 min   driver scores at 30 → 334 never ran
concurrency 6:  ~61 tests a minute   986 tests → ~16 min   the run finishes
```

So run 14 scored **10 of 34 with 334 of its 986 tests still queued**, and every figure in it was
a lower bound. The driver said so — *"queued 354"* on its own line — and I read past it twice,
which is its own lesson: a number that is only true in a caveat on another line will be quoted
without the caveat.

The reason this surfaced now is defect 129. Reaching a wizard's later steps took the design from
762 tests to 986, and 986 was past what the default could drain.

**6, not higher.** The setting is shared across discovery, execution and security and each
browser wants about a gigabyte, so the right number is the one that lets a run finish rather
than the one that finishes fastest here. Memory at 6 barely moved: 11.9 GB of 16 still available,
because the cost is a browser context rather than a browser.

**The change is in the code, not in my shell.** `.env` is git-ignored, so raising it there would
have improved every run I took and nobody else's — a measured improvement invisible to the
repository. The default is in `config.ts`, with the measurement written beside it, and
`.env.example` matches. Two tests asserting "the documented defaults" were updated rather than
deleted, because asserting the default is exactly their job.

## 133. Making the product's message better created a false detection

Found on the first run after defect 131 landed, by checking a credit against its evidence.

Run 15 printed **11 of 34**, one more than run 14, and the new one was **NB_D04**: an
international transfer applying the FX rate upside down. Its evidence:

> Expected the submission to be refused with a reason, but nothing told the user what was wrong:
> the form is still shown; no field is marked invalid; no error message is shown; no confirmation
> is shown. **The submission: it sent GET with amount="   ", currency="EUR".**

That is a whitespace-validation failure on the international payment form. It says nothing about
an exchange rate. NB_D04's keyword list is
`["fx","exchange","rate","inverted","conversion","currency"]`, and the message now contains
**currency** — because defect 131 appended the submitted field names, and that form submits a
field called `currency`.

So a false detection, created by making the product's own failure message more useful. That is
the worst way to earn one, and the only reason it was caught is the standing rule: check each
credit against the finding behind it before quoting a count.

**The fix is in the measurement, not the product.** The message should keep naming what was
submitted — a refusal that does not name the value it should have refused cannot be acted on,
and three defects claimed one message without it. What must change is that the scorer stops
reading the test's **inputs** as the product's words about a defect.

The argument is already written in this driver, one clause short:

> Evidence quotes the address it is about and a defect's keyword list naturally contains words
> from its own route. So "reset" matched the URL rather than the finding's subject.

A keyword list contains the names of the fields on its own form for exactly the same reason. The
submission clause is now stripped before the words are read, alongside URLs and paths.

**To the end of the string rather than to the next full stop**, because a submitted value
contains them — `amount="-250.00"` — and stopping at the first would leave `00", currency="eur"`
behind with the keyword still in it. Verified on the real message: `currency`, `rate`, `fx` and
`amount` all stop matching, while the product's own diagnosis survives intact.

### The same cause again, one run later, and this is the generalisation

Run 16, with the submission clause stripped, printed **12** and the new credit was **NB_D33**:
*"a transfer that the server rejected still shows the success screen and a reference number."*
Its evidence:

> Expected the submission to be refused, but it was accepted: the form is gone; no field is
> marked invalid; no error message is shown; **no confirmation is shown**.

A whitespace-validation failure again, and the word that matched is `confirmation` — from a clause
saying there was **no** confirmation. The defect is about a confirmation wrongly shown.

That is four false credits from one cause, each of which read as a detection: NB_D02 and NB_D34
(defect 127), NB_D04 above, and now NB_D33. The cause is not four coincidences. One function
builds the tail of every refused-submission failure, and its four clauses are identical in every
one of them:

```
the form is gone | still shown | present but hidden
no field is marked invalid
no error message is shown
no confirmation is shown
```

They describe what the page did **not** do. Being identical across every such failure, they carry
nothing that distinguishes one defect from another, which is the only thing a keyword match is
for. They are now stripped with the URLs and the submission clause.

**The positive forms are deliberately kept.** `messages: "Amount must be positive"` and
`fields marked invalid: amount` are the *application's* own words rather than the oracle's, and
they are exactly what a keyword list should be read against. Verified both ways on the real
strings: `confirmation`, `invalid` and `currency` stop matching the generic failure, while
`positive` and `amount` still match the one quoting the application.

The principle behind all three strips, now that there are three: **match only on what could
distinguish this finding from another one.** An address, the test's own inputs and the oracle's
fixed vocabulary all fail that test.

**Still held by nothing but a check by hand**, and that is the same gap defect 127 named: the
scoring logic lives in a script with no exports, so there is nothing to point a test at. Four
measurement faults have now been found in it by reading its output. Making the verdict assembly
importable is overdue, and it should come before any further work on detection.

## 134. The same cookie finding was filed at four different addresses in four runs

Measured, not reasoned. Four consecutive runs of one unchanged banking application filed the
identical finding — the session cookie lacks HttpOnly and SameSite — at four different places:

```
run 14   GET /
run 15   GET /payments/transfer
run 16   GET /api/statements/stm-2001-11/download
run 17   GET /password-reset
```

The fact was found every time. Only the address moved.

**Cause.** The check runs once per page target, and the session cookie comes from the sign-in
exchange rather than from the page: `endpoint` was whichever page the check happened to be
invoked for first. The principle was **already written beside the code**, and `subject` — the
key that deduplicates — already used it:

> A cookie's attributes are set where it is issued, once, whatever page the scan happened to
> observe it on.

The deduplication understood it; the address disagreed with it. One function away, which is
the fourth time that shape appears in this file.

**Two costs, and the second is the expensive one.** A reader sent to `/password-reset` to
understand a session cookie finds nothing there to understand. And anything that tracks findings
by address sees four distinct findings, so the same flaw reads as new on every run — which is
what a customer's triage queue and this project's own measurement both do. On this target it
cost NB_D24 its credit in three runs out of four, where the detection was real every time.

Defect 125 is the same shape, found by the same kind of reading: a finding filed against the
surface item its check was invoked for while its requests went to the application's own sign-in.

**Fix.** Addressed from the exchange that set the cookie, with the page as a fallback for a
response that recorded no address — which is also the honest answer when no credentials were
supplied, because then the page really is where the cookie was seen.

Three tests, two mutations, both caught. 534 engine tests passed before the change and 534
after, which is how it was established that nothing held the old behaviour. Engine 534 → **537**.

## 135. A finished execution could be restarted by the job that outlived its run

Found on 2026-12-09 while fixing the pre-flight list before handing the product to a team, from
the diagnosis of why runs 11 to 13 produced 0 executions. The cause there was 2,742 orphaned
jobs in `qanxt:execution`, left by runs killed with `pkill`; new work queued behind about two
hours of dead work, and the reaper then ended the live run at twenty minutes because nothing in
it had moved. Clearing the queue by hand unblocked it. This is the reason it happened at all.

**A job can outlive the work it was for, and the control plane only noticed one of the two ways
that happens.** Cancelling a run marks its executions `Cancelled`, and `MarkRunningAsync`
refused those — that case was already handled and already tested:

```csharp
if (execution.Status == ExecutionStatus.Cancelled)
    return Result.Failure(Error.Conflict("execution_cancelled", ...));
```

But a run nobody cancelled leaves its jobs in the queue just the same: a killed worker, a lost
container, a run abandoned. The stranded sweep then ends those executions as `Blocked`, with a
`CompletedAt` and a message that says exactly what happened —

> No worker picked this test up, and nothing in its run had moved for 20 minutes. [...] It never
> ran, so it says nothing about the application.

— and nothing refused them. So the next worker to claim one of those jobs was allowed to set a
**finished** execution back to `Running`, and it opened a browser and ran the test for real.
Two consequences, and the second is worse than the one that was being chased:

1. Every dead job cost a full browser run of a live worker's capacity, which is how 2,742 of
   them held a queue for two hours.
2. Each one **overwrote a finished record with a second verdict**, hours later, against whatever
   state the application was in by then. A run that had been honestly reported as blocked could
   come back as passed or failed, with no indication that the result it replaced had said the
   test never ran.

**The fix is the rule the worker-token controller had already written down** one file away —
*"an execution that has already reported is not renewable: a token is for work that is about to
happen, never for rewriting work that is done"* — applied to starting as well as to renewing:

```csharp
private static bool IsStillRunnable(ExecutionStatus status)
    => status is ExecutionStatus.Pending or ExecutionStatus.Queued or ExecutionStatus.Running;
```

`Running` stays runnable deliberately, and that is the half of the rule that is easy to get
wrong. A job whose browser crashed is released, redelivered, and reports started again on an
execution this platform already set `Running`; refusing it would refuse every legitimate retry,
which is a worse failure than the one being fixed. So the test for the refusal is **paired with
a test for the acceptance** — the lesson from defect 92, where a refusal rule passed for the
wrong reason and only its paired acceptance exposed it. A guard that refused everything would
pass the refusal test on its own.

The worker needed no new logic: a 409 is not retried, and the handler already drops the job.
Its log line said "the execution was cancelled before it started", which is now one of two
reasons, so it reports the control plane's own account instead and says what it did:

> Dropped: this execution is no longer waiting to run

That turns the cost of a queue full of dead jobs from one browser run each into one HTTP request
each.

**Evidence.** Two integration tests in `RunCancellationTests`, and two mutations:

| Mutation | Caught by |
| --- | --- |
| The guard removed (the state before the fix) | `A_job_left_over_from_an_abandoned_run_cannot_restart_the_execution_the_reaper_ended` |
| `Running` taken out of the runnable set | `A_retry_of_an_execution_that_is_already_running_is_still_allowed_to_start` |

Integration suite 133 → **135**.

**What this does not do.** The jobs are still in the stream. They are now claimed and dropped
one at a time rather than run, which is fast enough that it no longer blocks a live run, but
nothing purges them: cancelling a run does not remove its queue entries, because the execution
dispatch does not keep the job ids it would need to. That is a smaller, separate piece of work,
and it is named here rather than guessed at.

## 136. The second and third steps of a wizard were never tested, and the gap said so for a month

Defect 70, closed on 2026-12-09 for the shape that matters most. Named in `CLAUDE.md` as the
product's single biggest limitation: *"Seventeen of the thirty-four sit behind one three-step
payment wizard, which the product tests the first step of — 27 tests — and does not drive
through."*

There are two shapes of wizard and the engine handled one.

A wizard held in **one form with its fields in groups** is driven by pressing Next inside that
form. `DiscoveredFormModel.IsMultiStep` describes it, and it was covered well: next-empty,
next-valid, retains-answers-going-back for every step, refresh part way, the browser's back
button, the final step enforced.

A wizard spread over **one page per step** is the shape banks build payment flows out of:
`?step=1`, `?step=2`, `?step=3`, each with its own form, Back as a *link* rather than a button,
and the part-finished state held on the server. Every page of it is reachable only by completing
the page before it. Nothing joined those pages, so each step's suite opened that step's address
directly and tested whatever the application renders for somebody who arrived with no state. On
the banking lab, step three opened directly is a confirmation screen with an empty amount.

### The join is an observation, never an inference

The crawl fills a GET form's required controls, presses its submit, and records on the form the
address it then arrived at. A form's `action` and its hidden fields say where the *request* goes;
only the application says where the *user* ends up, and on a server-held wizard the difference is
the whole point. A POST form is never submitted while mapping, so a step whose own submit moves
money contributes no edge — which is correct: reaching that step is a test, not a crawl.

`WizardChain` turns those observations into an ordered chain per form, and everything it will not
join it refuses by name rather than guessing:

| Refused | Why |
| --- | --- |
| Two forms observed leading to one page | which precedes it is not established, and a prologue built from whichever came first fills the wrong screen and then reports a defect with evidence attached |
| A form leading to its own page | a filter, not a step |
| A cycle | a chain is a path; a Back control that happens to be a submit would otherwise make one |
| More than six steps | longer than a flow worth driving before a test begins, and more likely a misread graph |
| A step with nothing to press | a step is only a step if it can be completed |
| A page holding two forms | no way to say which form the next step belongs to |

### One change makes every existing oracle apply to every step

`Reach()` replaced `Open()` as the prologue of all 60 test shapes. For a form with no chain it is
**exactly the single navigation it was**, which is what makes this safe to turn on: the chain is
null unless discovery observed the flow. For a later step it is the whole flow leading to it.

That is the fix, rather than a handful of wizard-specific tests: the calculation oracles, the
business rules, accepted and refused, boundary values, accessibility, the security probes — all
of them were already written and all of them were being pointed at a screen nobody reaches.

The prologue ends with a **precondition**, not an assertion. A new verb, `assertPreconditionMet`,
ends the execution as **blocked** when the wizard did not arrive. Letting the oracle run anyway
would judge the application from whichever screen the browser landed on, and reporting that as a
failure would file a defect against behaviour nothing observed. Blocked is the one verdict that
says *this says nothing about the application*, and it is counted in its own column rather than
as coverage.

### And one question that needs more than one step to ask

`assertStepCarriesAnswers`: does this step still hold what the steps before it were told? The
part-finished state lives on the server, and dropping one field of it breaks nothing visible —
the step renders, its form is valid, the submit works, and the customer confirms a payment
carrying an amount they never typed.

**And as first built it did not reach the defect it was written for, which run 20 established
and this record claimed otherwise.** Both labs plant the loss on *stepping back* — the banking
wizard's handler is `if (step === 1) state.amount = null;`, so the amount goes when the customer
returns to step one. The prologue drives forward only, so the wizard carried its answers
correctly, the oracle correctly passed, and NB_D31 was never exercised. The oracle was sound and
the journey it ran on could not reach the question. That is the fifth time in this file a test of
mine was testing less than it claimed, and the first time the claim had already been written
down. See the back-step journey below for what was missing.

Three outcomes, the same as the saved-record read-back's and for the same reason. All the values
present: the flow carried them. Some present and some missing: the screen is showing the answers
back and one is gone, which names the field. **None** present: a bare "Confirm payment" button is
a correct design as well as what a screen that lost everything looks like, the two cannot be told
apart from here, so nothing is claimed.

### A false chain found by reading the first live run's own output

`/transactions` has a search box that submits to `/transactions?q=...` — a different address, a
page discovery maps separately, and a transition it really did observe. Chaining those would give
every listing in the application a prologue that fills its own filters first, and would call a
filter a flow in the report. So an edge now counts only where the flow **says** it is one: a step
named in the address or in the form's own hidden fields, by the same reading the designer already
used, with `page=2` excluded because a listing showing its second page is not a flow on its second
step. That reading now lives in one place, so the chain that joins the steps and the designer that
writes their tests cannot disagree about what a step is.

**Evidence.** 17 tests in `WizardAcrossAddressesTests`, 7 in `a-wizard-drops-an-answer.test.ts`,
and twelve mutations, all caught:

| Mutation | Caught by |
| --- | --- |
| `Reach()` ignores the chain | 2 tests |
| No precondition at the end of the prologue | 1 |
| Two forms leading to one page are no longer ambiguous | 1 |
| `VisitKey` drops the query, as the route shape does | 2 |
| No cycle guard | 1 |
| No length bound | 1 |
| A step with nothing to press is driven anyway | 1 |
| The declared-step gate removed, so a filter becomes a flow | 1 |
| Pagination counts as a step | 3 |
| The none-present case reports a loss instead of abstaining | 1 |
| Only the page's prose is read, not control values | 1 |
| An unmet precondition is an ordinary assertion failure | 1 |

## 137. The route-shape cap was eating the last step of every wizard

Found on 2026-12-09 by reading the first live banking run after defect 136 went in, rather than by
review.

The cap stops a list of a thousand records becoming a thousand near-identical page nodes, and it
counts instances of a **route shape**. A wizard spread across addresses is frequently one route
shape with a different step in the query, so all of its steps count against one allowance — and
the default allowance is three.

Measured, not reasoned about. The crawl mapped `/payments/transfer`, `?step=1` and
`?step=2&payeeId=pay-1`, recorded that submitting step two led to `?step=3`, and then **skipped
step three**:

> Skipped http://127.0.0.1:4900/payments/transfer?step=3&amount=qanxt&reference=: already mapped
> 3 pages matching /payments/transfer?step={v}.

Step three is the confirmation screen — where the payee, the amount and the reference are shown
back, and where most of that target's wizard defects live. The exploration log said so, which is
the honest part, and nothing else did.

A page you can only reach by **completing a form** is not another row of a listing. Such an entry
is exempt from the cap and gets its own allowance of six, the same bound the chain builder puts on
a flow it is willing to drive. Both halves are asserted against a live five-step flow and a live
eight-record listing: the flow is followed past three and the listing is still capped at three.

## 138. The GET-form filler was handed a selector the page cannot parse, and said nothing

The most useful thing the live run produced, and the fourth instance of the shape this file keeps
recording: a fix that works, a surface nobody pointed it at, nothing red.

Defect 129 taught the crawl to fill a GET form's required controls before pressing its submit,
because the browser refuses an incomplete submission and the click then does nothing at all. It
passed the clicked control's selector into the page:

```ts
const filled = await page.evaluate(fillRequiredControlsOfGetForm, candidate.selector);
//                                 ^ document.querySelector(selector) inside the page
```

For a control with no id and no test id, `candidate.selector` is **Playwright's own dialect**:

```
button,[role="button"],[role="link"],… ,a:not([href]),[onclick] >> nth=0
```

`document.querySelector` cannot parse `>> nth=0`. So the evaluate threw inside the page, the throw
was swallowed by the caller's `.catch(() => [])`, the required field stayed empty, the browser
refused the submission, and the click did nothing. Silently: no note, no failure, and nothing in
any report.

Which means defect 129's fix only ever worked on a wizard whose Continue button happens to carry
an id or a `data-testid`. The banking lab's does, which is why it worked there and why this was
invisible until a target was built whose buttons do not. An identical wizard without them never
advanced, and the application read as one screen.

Playwright hands the resolved element straight to `locator.evaluate`, so the filler now takes the
**control** rather than a selector for it: no selector to re-parse and no dialect to get wrong.
And the `.catch` now writes a note naming the control and saying that whatever it leads to is
unmapped, because a swallowed error is how this stayed hidden.

Two mutations, both caught: the cap exemption removed (the state the live run was in), and the
filler back on a selector string.

**And the sharper version of this defect, found when the full worker suite finally ran.** That
function already had seven tests, in `wizard-step-is-reachable.test.ts`, written to certify
defect 129. All seven passed before the fix and all seven passed after it — because every
fixture hands the filler a plain `#id` selector, which parses as both a CSS selector and a
Playwright locator. **Not one of them exercised the input shape the product actually passes.**
So the dialect bug was invisible to the only tests covering the function, which is the same
"a check that works, a surface nobody pointed it at" pattern as defects 54, 98, 106 and 124 —
this time inside a test file rather than a check.

Changing the signature then broke those seven, and that is how it surfaced: the crawler's call
site was updated and the test's was not. The tests now call it the way the crawler does, through
`locator.evaluate`, so they exercise the real convention; all seven assertions are unchanged.

Worth recording about the process as well as the code. These worker changes were committed on
the strength of targeted suites alone — the two new files — with the full suite deferred because
execution runs were using the machine. Deferring it was defensible; **committing before it
reported was not**, and it hid a broken test file for four commits.

## 139. The most important screen in a payment flow had no suite, because there is nothing to type into it

Found on 2026-12-09 by reading the second live banking run: step three of the transfer wizard was
mapped as a page with 18 elements and had **no form row at all**, so the chain had nothing to
reach and the step got no tests.

The form extractor kept a form only if it had fields:

```ts
const forms = Array.from(document.querySelectorAll('form'))
  .map((form, i) => describe(form, i, true))
  .filter(form => form.fields.length > 0);
```

`fields` holds the controls a tester can type into. A **confirmation step** has none: it is a
submit button over hidden fields carrying the payee, the amount and the reference. So the screen
where a dropped answer costs money was not a form, and every oracle that would have asked about
it — does it carry what was entered, is the submission accepted, does it enforce its token,
does it refuse a frozen account — had nothing to attach to.

Dropping a fields-less form is right for a sign-out button in a form of its own: there is no
field-level question to ask about a button. So the rule is now that a form with no fields is kept
when it has a submit **and at least one hidden field that is not merely an anti-forgery token**.
A lone token is not data the form carries, it is the mechanism that lets it be carried, so
sign-out stays excluded. Both halves are asserted, and both mutations are caught: dropping
fields-less forms again fails the confirmation case, and counting a lone token as carried data
fails the sign-out case.

### And one of my own rules firing on a non-ambiguity

The same run showed the chain refusing step two with *"2 forms were observed leading to this
page, so which one precedes it is not established"*. Both sources were the first step — the
application serves it at `/payments/transfer` **and** at `?step=1`, and the two forms are
identical, same key and same shape hash. The ambiguity worth refusing is two *different* screens
leading here, because then there is no saying what a prologue should fill; two addresses of one
screen leave nothing in doubt. Sources are now collapsed by form key and shape, and the canonical
address is taken — shortest, then ordinal — so the same run always produces the same prologue.
Refused still, and named, when the distinct shapes are more than one.

### The back-step journey, added after run 20 established the forward walk could not reach it

One test per earlier step that has a step after it. Each reaches the end of the flow, navigates
to that earlier step's own address — which is what its Back link does — fills that step again and
presses on, then asks whether **the step after it** still holds the values it was given.
Re-filling the step navigated to is what a customer does; the assertion is about a later step, so
a value lost between them is what shows up and the failure names the field.

Verified by hand against the live lab before the oracle was pointed at it, because the whole
reason this was needed is that the forward walk looked like it worked:

```
forward only            step 2 revisited  → value="250.00"   the amount survives
after going back to 1   step 2 revisited  → value=""         the amount is gone
```

A two-step flow gets no such test and says nothing about one: the question needs an earlier step
with a step after it, so that the assertion is about a screen other than the one just re-filled.
Asking it of a chain of one would be a test of nothing.

Two mutations, both caught: the journey removed (the state run 20 measured), and the assertion
pointed at the step it re-filled rather than the one after it.

## 140. Nothing valid ever reached the end of the payment wizard, because the amount field declares no type

Found on 2026-12-09 from run 20's own output, and it is the reason the detection count did not
move when the wizard was first driven.

`Amount (£)` on the banking lab is `<input id="amount" name="amount" required>` — a text input.
No `type="number"`, no `min`, no `max`, no `pattern`. The designer says so itself, in the gap it
files against NB_D09:

> a length limit — Amount (£) declares no minimum or maximum length, so its length boundaries are
> unknown and none were invented.

Which is the right refusal about *limits*. But value synthesis reads the same declaration and
fills the field the way it fills any text field, with a marker string. So every submission the
product drove through to the confirmation step carried `QANXT-ab12cd34` as an amount, and the
application answered **500** to all of them. Confirmed by hand, walking the wizard with curl:

```
amount=250.00          → 200
amount=QANXT-ab12cd34  → 500   and the body carries
                               Error: … at NorthwindOrm.coerce … at PaymentRepository.debit
```

Three consequences, and the third is the one that cost the measurement.

**The 500 is a real planted defect.** NB_D30 is "a malformed amount produces a stack trace naming
the ORM and the query", and that is exactly what the product triggered. It is not an artefact.

**The report does not say what the 500 disclosed.** Every failure recorded on the confirmation
step reads either "the server failed: POST … returned HTTP 500" or "expected status 2xx/3xx but
… returned 500". The suite does contain `assertNoServerError`, which looks for a stack trace or a
SQL error on the page — but the acceptance oracle fails first and the test stops there, so the
step that would have read the disclosure never runs. A reader is told the endpoint is broken and
not what it leaked.

**And no clean submission ever landed, so every refusal at that step is uninterpretable.** Four
defects — NB_D12, NB_D14, NB_D31 and NB_D33 — all came back resting on the same finding, that one
500, and the shared-evidence guard (defect 127) correctly refused to credit any of them: one
finding cannot establish four different defects. This is defect 92's rule from the other side.
There, a refusal passed because the account had no permission and only the paired acceptance
exposed it. Here the acceptance is the half that cannot be produced, and without it a refusal at
the end of the flow says nothing about which rule refused it.

**Named rather than fixed, deliberately.** The fix is to infer a field's kind from its label and
its neighbouring text when the application declares none — `Amount (£)`, `Total`, `Rate`, `Fee`,
a currency symbol beside it — and it touches value synthesis for every form on every application,
which is the widest blast radius in the engine. It is a separate piece of work from reaching the
wizard, and the honest statement of where the product stands is that the flow is now driven and
the end of it cannot yet be submitted with a value the application will accept.

## 141. Both wizard oracles passed on every page, because the value they looked for was in the footer

Found in run 21, and it is the sixth time in this file that a test of mine was testing nothing —
the second in a row on the same feature.

Run 20 established that the forward walk could not reach NB_D31, so the back-step journey was
built and **hand-verified against the live application first**:

```
forward only            step 2 revisited  → value="250.00"
after going back to 1   step 2 revisited  → value=""
```

Run 21 designed exactly the test intended, with exactly the right steps:

```
1  Open step 1                           6  [precondition] reached step 3
2  Choose "QA NXT test" in Payee          7  Go back to /payments/transfer
3  Press "Continue"       → step 2        8  Choose "QA NXT test" in Payee
4  Enter "QA NXT test" in Amount (£)      9  Press "Continue"      → step 2
5  Press "Continue"       → step 3       10  [oracle] step 2 still holds 1 answer
```

And it **passed**. Not skipped, which was the predicted failure mode, and not failed, which was
the hoped-for one.

The asserted payload was `{"values":[{"label":"Amount (£)","value":"QA NXT test"}]}`. That is
`ValueSynthesizer.Valid`'s value for a plain text field. And every page of this lab carries a
footer:

> Synthetic application. Part of the QA NXT test lab.

`"qa nxt test"` is a substring of `"qa nxt test lab"`. So the value the oracle searched the page
for was present in boilerplate on **every screen of the application**, and both wizard oracles —
the forward one and the back-step one — returned a pass unconditionally, whatever the wizard had
done with the data. The journey was right, the application's defect was right there, and the
comparison could not have failed.

**The codebase had already solved this, one file away, with the reason written out.**
`assertSavedValuesReadBack` submits markers of `QANXT-` and eight hex characters of the form and
field, and its comment says exactly why: *"so that a value found on the page was put there by
this test and not already showing"*. It also says only free text carries one, because a select
must hold one of its real options, a number comes back rounded and a date reformatted — none of
them a value that can be matched as it went in.

Both wizard oracles now use the same markers, built from the step's form id and the field, and
ask only about fields that can carry one. A step whose fields are all choices, numbers or dates
is asked nothing and files a gap saying so, because asserting on a generic value there is
precisely how this passed falsely.

That is the third fault of this shape in one feature — the forward oracle asking the wrong
question, this one asking it with a value that always matches — and in both cases the precedent
for getting it right was already in the repository. The pattern is not carelessness about
oracles, it is **not reading the oracle next door before writing a new one**, and it has now cost
two full measurement runs.

Two mutations, both caught: the marker replaced by the generic synthesiser, which is the state
run 21 measured, and a select asked about alongside free text.

### Third correction: an empty control is a loss, not an abstention

Run 22's `back-to-step:1` came back **skipped**, with the oracle's own abstention:

> Not evaluated: /payments/transfer?step=2&payeeId=pay-8 shows none of what the earlier steps
> were given, which is what a step that summarises nothing looks like as well as what a step
> that lost everything looks like.

The journey was right, the marker was right, the application really had emptied the amount — and
the oracle refused to call it. With a single value asked about, "lost it" and "shows nothing" are
the same observation, so the three-outcome rule abstained on a screen whose own input was sitting
there blank.

The ambiguity is real for a **summary** screen: a page that shows none of what was entered may
simply not summarise anything, and a bare "Confirm payment" button is a correct design. It is the
wrong reading for a step that **carries the field itself**. So each asked-about value now names
its control, and where that control resolves it decides: holding the value is present, standing
empty is gone. Only a value whose control is not on the screen at all falls through to the
abstention, which is kept exactly as it was for the case it was written for.

Two mutations, both caught: an empty control abstaining again, which is the state run 22
measured, and an absent control counted as emptied, which would have destroyed the abstention.

**Four runs, four verdicts on one test.** Run 20 could not reach the defect because the walk went
forward only. Run 21 passed because the value matched the page footer. Run 22 abstained because
one lost value looks like a silent screen. Every one of those was found by measuring against a
real application, never by reading the code — and `verify-product` was passing and the mutations
were all being caught throughout. The wizard walker itself has been right since the first build;
what took four attempts was the oracle pointed at it.

### Run 23: NB_D31 is detected and the measurement cannot credit it

The back-step test failed, with the best evidence any finding in this measurement carries:

> `/payments/transfer?step=2&payeeId=pay-8` was reached by completing the earlier steps and its
> own field for **Amount (£) (QANXT-8303df6b) is empty**. The screen carries the control, so a
> value missing from it was dropped between the steps — and nothing on the page says so.

And `carries-answers` passed beside it, which is the paired control defect 92 demands: driving
forward the wizard does carry the amount, so the failure is about going back and nothing else.
Exact screen, exact field, a marker proving this test typed the value, and a plain statement of
what it means for a user.

**The scorer refused to count it.** Four defects claimed that one finding, so the shared-evidence
guard voided all four:

| Defect | Why it claimed the finding | Legitimate |
| --- | --- | --- |
| NB_D31 | `step` — "between the steps" | **yes, this is its defect** |
| NB_D12 | `empty` — "is empty"; `payee` — out of the address `?payeeId=pay-8` | no |
| NB_D10 | `amount` — "Amount (£)" | no |
| NB_D11 | `amount` — "Amount (£)" | no |

Three defects latch on because the finding names the field they are all nominally about. Each of
their lists is individually defensible as written — they are about the amount — but none of
`amount` or `empty` is distinctive of a negative value, of decimal truncation, or of a required
field unenforced on the server.

**One correction made, and one deliberately not.**

Made: the keyword strip now removes a route's query string along with its path. It stopped at the
`?`, so `?step=2&payeeId=pay-8` stayed in the text and NB_D12 claimed a state-loss finding on the
word "payee" out of an address. An address is not evidence wording. This is neutral about which
defect wins — it can only remove a keyword's chance of matching, never add one — and it is the
same class as defect 133.

Not made: NB_D10, NB_D11 and NB_D12's keyword lists are left exactly as they were. Removing
`amount` and `empty` from them would produce a 12 and each edit could be argued for, but editing
ground truth after seeing the result, in the direction that improves the score, would make every
figure in this measurement worthless. The ground truth's whole value is that it was written
before the application existed.

So the honest figure is **11 of 34 by the scorer and 12 verified by hand**, with NB_D31 recorded
as detected-but-unscoreable. That is a gap in the measurement, not a verdict on the product, and
it is the same class as freight's thirteen unscoreable defects. The rule this file already states
earns again, in the other direction this time: *check each credit against the finding behind it* —
and also check each refusal.

---

## Defect 142 — the read-only write gate read the page, not the control

**Read this preamble before the fix: I got the diagnosis wrong twice before measuring it, in
opposite directions, and the third pass is the one that is true.** `clinic-spa` was re-run after
the wizard work and came back **3 of 4** where `multi-target-results.md` records 4 of 4, and
CS_D04 — *Cancel is hidden from a receptionist in the UI and permitted by the endpoint* — was the
one lost.

**First pass.** I called it a regression from the wizard work and went looking for a cause in the
gate. Wrong about the culprit.

**Second pass.** I noticed the run was `run-target.mjs clinic-spa` with no `--destructive` flag.
Defect 81 already records that clinic-spa cannot reach 4 of 4 without it, because finding CS_D04
means pressing a control, and the run said so in its own output: *"ground truth names 1 route(s)
nothing reached: /api/appointments/:id/cancel"*. So I corrected the record to say there was no
regression at all, the configuration was simply wrong, and no gate could have saved the detection
because the endpoint was never on the surface. Right about my configuration error. **Wrong about
there being no regression**, and wrong in the direction that lets the product off.

**Third pass — the measurement.** Re-run *with* `--destructive`, twice, against the engine before
and after the fix:

| | engine before | engine after |
| --- | --- | --- |
| endpoints discovered | 7 | 7 |
| `authz.readonly` | **did not execute** | executed |
| CS_D04 | **weak?** | **FOUND** — CWE-269, `likely` |
| clinic-spa | **3 of 4** | **4 of 4** |

Seven endpoints, not six: the cancel route *is* mapped once interaction is authorised, and the
"nothing reached" line is gone. So the second pass was wrong — the endpoint was on the surface and
the gate was withdrawing the finding anyway. **There was a real regression**, against a 4 of 4
this repository had published, introduced by defect 121's gate when it was added for the banking
target, and invisible in the configuration I first measured in.

Three passes for one fact. The first two were each written before the run that would settle them,
and each was confident. **The rule is not "check the configuration" — it is that a diagnosis
written before the measurement that would settle it is a guess, however well argued, and a
correction written that way is just a second guess.** Both earlier passes are left standing above
rather than deleted: removing them would advertise the one I got right and hide the two I did not.

What the fix restores is a figure that was already published, and the finding it produces states
its own limit rather than overclaiming — see the end of this entry.

The fault: defect 121's witness gate, added to kill three **false** `authz.readonly` findings on
the banking target, withdrew the claim whenever the witness screen was served to the read-only
account:

> `authz.readonly` on `/api/appointments`: Inconclusive: `http://127.0.0.1:4600/schedule`, which is
> where this control lives, is served to reception (200). The application is offering this write to
> the account…

CS_D04 is exactly the shape that reads wrong. The **page** *is* served to reception. The **Cancel
control on it** is what is withheld. "This screen is served to you" and "this control is offered to
you" are different facts, and only the second makes a successful write unremarkable.

The gate now fetches the witness screen as **both** identities and applies UR_D02's rule — *a
control the privileged identity is shown and the lesser one is not is the application declaring the
route restricted* — rather than judging from one copy.

**A field-name bug in the new code, caught by a mutation and not by review.** The comparison read
`response?.body`. The scanner's field is `responseBody`. `offersControl` therefore returned false
for every response on every application, so the fix would have answered "the control is shown to
nobody" always, silently, and the whole comparison would have been dead code that reads as a
working gate. It was found by checking the field against the scanner's own source, and it is the
same shape as the five faults this file already records. Three mutations, all caught:

| | mutation | caught by |
| --- | --- | --- |
| M28 | read `.body` instead of `.responseBody` — the bug as written | 2 tests |
| M29 | `offersControl` always true, so the gate never withdraws | 2 tests |
| M30 | ignore the writer's copy and judge from the read-only page alone (defect 121's gate) | 1 test |

The test that was there before this counted requests (`scanner.asked.length === 1`) rather than
asking what the gate concluded, which is why none of the three was caught. It now asserts the
conclusion, and the case it was missing — control shown to the writer, withheld from the read-only
account, so the finding stands — is written out as its own test with clinic's own markup.

**What the fix did not do on its own**, and this is the second half of the work. After it,
`authz.readonly` was still inconclusive, with a reason that is correct and far more useful than
the one it replaced:

> `/schedule`, which is where this control lives, is served to reception (200), and **neither copy
> of it names this endpoint** — clinician okafor's copy does not either. So whether the control is
> withheld from reception cannot be read off the screen, and a write succeeding says nothing about
> permission on its own.

That is true. `clinic-spa` is client-rendered: a raw HTTP fetch of `/schedule` returns a 244-byte
shell, and the Cancel control exists only after the page's JavaScript has run. The gate asks the
right question of a surface that cannot answer it for a single-page application.

The product went from a wrong reason to a right one, and the right one named the next fault: **on a
client-rendered application the gate cannot answer its own question from a raw fetch at all.**

And abstaining there is wrong. "Neither copy names the endpoint" is not "the application offers
this write to the account" — it is *no screen carrying this control was identified*, which is
exactly the case the check's own no-witness branch already exists for, and which its wording
already states: the claim rests on the configured role rather than on anything the application
says, at `cweConfidence: 'likely'` rather than `'confirmed'`. The gate was reaching that case and
returning an abstention instead of falling into it.

So the gate is now three-way rather than two-way:

| what the two copies of the screen show | verdict |
| --- | --- |
| it names the endpoint and is offered to the read-only account | inconclusive — the application is offering this write, which is defect 121's case and the banking target's three false findings |
| it names the endpoint for the account that may write and not for the read-only one | the finding, `confirmed` — UR_D02's rule |
| neither copy names it, so nothing can be read off the screen | the finding on the configured role, `likely`, saying so in its own words |

Checked against the case the gate exists for before changing it: the banking target's three false
findings are on screens that **do** name their endpoints and **are** served to the auditor —
verified by hand in defect 121, `GET /disputes as the auditor -> 200, carrying the dispute form` —
so they still stand down on the first row. The third row is a shape they are not in.

One of my own tests had to be replaced to do this, and that is worth stating plainly rather than
quietly: the test written an hour earlier asserted the abstention. It encoded a belief the next
measurement contradicted. It was replaced rather than relaxed, with the reason written into the
test, and three further mutations — one per row of that table — are each caught.

**The finding it produces, read back off the live run**, which is the test of whether the third
row overclaims:

> `CWE-269` · `likely` · `POST http://127.0.0.1:4600/api/appointments/apt-1/cancel`
>
> reception holds a read-only role and POST …/api/appointments/apt-1/cancel answered 200 — the
> same way it did for clinician okafor, who answered 200. **No screen carrying this control was
> identified, so that the account may not write rests on the read-only role it is configured with
> rather than on anything the application says.**

`likely`, not `confirmed`; the real cancel endpoint rather than the collection; and a sentence
naming the evidence it does not have. That is the shape a finding should take when it is right
about the violation and cannot prove the application agreed.

**The regression check this change actually needed, measured rather than argued.** A gate that
reports where it used to abstain can only fail in one direction: by bringing back the three false
findings defect 121 was written to kill. Reasoning said it would not — the banking target's forms
all carry explicit path actions, so its screens name their endpoints and land on the first arm —
but this project's own rule is that reasoning is not a measurement. So `northwind-bank` was run,
`--destructive`, 1,046 requests, 25 of 27 checks:

| | before defect 121 | after 121 | after this fix |
| --- | --- | --- | --- |
| `/disputes` | false CWE-269 | none | **none** |
| `/payees` | false CWE-269 | none | **none** |
| `/password-reset` | false CWE-269 | none | **none** |
| `/admin/freeze` (NB_D19) | — | — | **CWE-269, confirmed** |
| `/admin/adjust` (NB_D18) | — | — | **CWE-269, confirmed** |
| planted defects detected | — | 11 of 34 | **11 of 34** |

Exactly two CWE-269 findings on the whole application, and both are on planted defects: NB_D19,
*the auditor role is read-only in the interface and can still freeze an account by sending the
request*, and NB_D18, the same shape on balance adjustment. The three suppressed routes carry
only CSRF, input-validation and reset-predictability findings — no privilege claim of any kind.

So the change is strictly better on this target: no false positive returns, and a check that had
nothing to say about either admin endpoint now corroborates both at `confirmed`. The credit for
NB_D18 and NB_D19 goes to `authz.vertical`'s CWE-285 finding rather than to these, so the headline
is unmoved at 11 of 34 — which is the right outcome and worth stating, because a change that
*did* move a headline by crediting its own new evidence to a defect another check had already
established would be double-counting, and this one does not.

One line in defect 121 above is now stale by this measurement: it closes by saying NB_D19 *"was
missed, for defect 120's reason rather than this one."* It is detected now. Left in place with
this note rather than edited, because what 121 recorded was true when it was written.

`authz.vertical` hits the same wall from the other side: it requires the screen to be **refused**
to the lesser role, which is how UR_D02 was detected on `registry-records`. On clinic-spa the screen
answers 200 to both and the difference is a control inside it.

The fix this needs is named rather than attempted here: **discovery already renders every page in a
real browser, and already maps the application as more than one account, but for a page the primary
crawl has already mapped it deliberately records links only** —

> Links only, and no capture: the page itself is already in the map from the primary crawl, and
> re-recording it as a second identity would overwrite a mapped page with another account's view
> of it.

— so the per-account *control* difference on an already-mapped screen is the one piece of evidence
nothing records. That is CS_D04, and it is also what would let both authorization checks work on
any single-page application rather than on server-rendered markup alone.

## Defect 143 — the upload check was never asked of a form that declares a file input

The fifth instance of the shape defect 126's guard exists to catch, and the guard caught it on its
first full run rather than a target doing it years later.

Extending `WhichSurfacesEachCheckReachesTests` from pages to the whole surface builder — pages,
endpoints, forms, state-changing links and the configured sign-in — asked the catalogue whether
every check is offered to something. Three answers came back. Two were gaps in my own fixture set,
which is the guard working: no DELETE endpoint (so `api.unsafe-method`, which is offered to DELETE
and nothing else, was unaccounted) and no endpoint carrying a destination parameter (so
`request.redirect` and `request.ssrf` were). Both added.

The third was the product. `request.upload` is offered where a **page** carries a file element, or
where an **endpoint** was observed with a multipart content type. A form declaring a file input
gets neither:

- `FormRequestShape` narrows a form's declared `multipart/form-data` to `urlencoded` **on purpose**
  — the write checks have to send a body the server will parse, and a multipart envelope around a
  urlencoded body is a request no browser makes. That narrowing was then also deciding whether the
  *upload* question got asked.
- The page carrying the form was offered the check instead. The check POSTs to its target, and from
  a page surface the target is the **page route**. A page route is not where an upload is accepted.

So on any application whose uploads go through a form — which is most of them — the upload check
was being pointed at an address that does not accept uploads, and the address that does was never
offered it. Nothing was red.

`EndpointInput` now carries `AcceptsAFile`, read from the fields the form itself declares rather
than from a content type narrowed for an unrelated reason, and the endpoint branch offers the check
on either signal. Two mutations, both caught: reverting the branch to `multipart` alone, and
reading the signal as a constant `false` instead of from the form's own model.

The guard is the point. Defects 54, 98, 106 and 124 were each found by pointing the product at an
application shaped differently from the last, which does not scale. 143 was found by asking the
catalogue a question.

## Defect 144 — the code that scores every figure in this file had no tests

Not a product defect. It is the measurement, and it is numbered here with 99, 101 and 102 for
the reason those are: a measurement that has been wrong seven times cannot be read without
tests, and every number in `verification/` rests on this one function.

The join between a planted defect and what the product reported lived inside
`test-lab/run-target.mjs`, a script with top-level `await` that runs on import, so none of it
was reachable from a test. Each of its seven faults was found by eye, while reading a run's
output and disbelieving a number:

| | the fault | how it showed |
| --- | --- | --- |
| 104, 105 | wrong in three ways at once — two inflating the rate, one deflating it | the registry headline moved 5 → 3 → 5 → 6 → 8 → 9 → 10, and once to 0 |
| 127 | the four absent-signal clauses every refused-submission failure ends with, verbatim | four false credits on the bank, each reading as a detection |
| 131, 133 | the submitted-values clause, which is the test's input and not the product's words | NB_D04, the FX rate upside down, credited to a whitespace failure because the form submits a field called `currency` |
| — | a route match and a keyword match being the same fact counted twice | a sequential-reset-token defect credited to "the reset form accepts any username" |
| — | a percent-encoded `{id}` not matching a ground truth written `{id}` | a true object-level authorization detection uncounted |
| — | the path strip stopping at the `?` | NB_D12 matched the word "payee" out of `?payeeId=pay-8` |

`test-lab/scoring.mjs` now holds it, exported, with `test-lab/scoring.test.mjs` beside it: 25
cases, each named for the fault it would have caught and carrying the run that found it. Ten
mutations, all caught, including the shared-evidence guard (defect 105's half) and its paired
acceptance case — two defects on two different findings both stand, because a guard that voids
everything is not a guard.

**Two of the ten mutations survived first time and both were weak tests of mine, not product
faults.** This is the third time that has happened in this project and it is the most useful
thing mutation testing does here.

The first: a test meant to prove that a keyword matched out of a quoted address does not count
put the keyword in the URL's *path*. The separate path strip removes that too, so deleting the
URL strip left the test green. Putting the keyword in the host does not fix it either, because
the path strip's character class contains `/` and `.`, so it eats `//host/path` whole. The two
clauses overlap almost completely, and the URL strip's only unique reach is what sits before the
first character the path class excludes — so the isolating case is a URL carrying credentials,
`http://admin:billing@tokenstore.example/x`, where `:` and `@` stop the path strip and leave the
keyword behind. That is now the test, and the comment says the two clauses overlap rather than
pretending each is load-bearing.

The second: a test meant to prove the route is percent-decoded compared `/api/students/%7Bid%7D`
against a ground truth written `/api/students/{id}`. A brace placeholder compiles to `[^/]+`, and
`%7bid%7d` is one non-slash segment, so it matched with the decoding deleted. The isolating case
needs a **literal** encoded segment — `/reports/quarter%20one` against `/reports/quarter one` —
where decoding is the only thing that can help.

Both were read twice and looked right both times.

## Defect 145 — a deleted check went on vouching for itself, and the guard built to catch it had no tests

Found by reading `verify-product`'s abstention list against the published reports instead of
reading its totals. The run says 770 passed, 0 failed, 4 not verified of 774. Three published
reports — `SECURITY-VERIFICATION-REPORT.md`, `TRACEABILITY.md` and `SECURITY-TRACEABILITY.md` —
name a fourth, `SECW-N001`, *"a worker-run scan against an authorized production environment"*,
as NOT_VERIFIED. It is in neither the 774 nor the 4.

**It is not a coverage gap.** The question is answered: `SECW-018`, *"a properly authorized
production scan runs, and signing in to production is its own authorization"*, passes, and the
check was implemented and renumbered into the ordinary sequence when defect 116 was fixed. What
survived was the old id, in documents nothing regenerated — and a gap listed as tracked that
nothing tracks is worse than an untracked one, because a reader counts it.

Two distinct faults behind that, and the second is the one worth having found.

**The reports are generated artifacts that a full product run did not regenerate.** Only
`verify-security` and `verify-continuous-quality` wrote the traceability matrices, so a
45-minute `verify-product` run left two committed documents describing an older one.
`verify-product` now writes both, against its own run id, and reports a disagreement without
failing the verification over a documentation fault. Regenerating drops the dead id from both.

**And `traceability.mjs` — the guard whose entire purpose is to stop a matrix disagreeing with
reality — could not see it.** Its `declared` set was seeded from *every line* of
`golden-results.jsonl`, every run ever recorded:

```js
// An id that has ever run exists, whether or not it is written as a literal anywhere.
for (const record of lines) declared.add(record.testId);
```

The intent is right: hundreds of ids are built at run time and appear as no literal in any
suite, so the suites alone cannot establish existence. But reading *all history* makes a deleted
check indistinguishable from a generated one. `SECW-N001` ran once, as an abstention, and its own
history then vouched for it for ever. The `BROKEN REFERENCE` status this file exists to raise
could never fire for the one shape it most needed to.

It now reads the ids that ran in **this** run, and keeps a third category rather than folding it
in: an id a results file remembers that no suite declares and this run did not produce is a
**RETIRED REFERENCE**, counted as unverified and reported with its own sentence — *"ran once and
no longer exists in any suite: point this requirement at the check that replaced it, or say here
that nothing does."* Told apart from a missing id on purpose, because "this was a check once" and
"somebody mistyped an id" need different fixes.

Verified live by an identity in the regenerated report: **774 test ids are known to exist, 319
written as literals and 455 built at run time and proven by having executed** — 774 is exactly
the run's own total. Before the fix, retired ids inflated it with no way to notice.

**The file had no tests at all**, and could not have had any: the results path was hard-coded, so
the only inputs it would ever read were the repository's own. A guard whose verdicts cannot be
exercised against known inputs is a guard nobody has checked, which is precisely how this
survived — the same argument as defect 144 one layer up. `--results` is now a flag, for that
stated reason, and `traceability.test.mjs` holds eight cases: the retired case, retired told apart
from never-existed, a generated id from this run still counting, and the four ways the matrix can
be wrong, including the paired acceptance case. Four mutations, all caught:

| | mutation | caught |
| --- | --- | --- |
| M45 | `declared` seeded from every run ever — the original hole | 2 tests |
| M46 | retired folded into missing, so the two read alike | 2 tests |
| M47 | a retired reference no longer counts as unverified | 2 tests |
| M48 | this run's generated ids dropped as a source | 3 tests |

**Nine passing checks were claimed by no requirement at all**, which the same output had been
printing and nobody had read: `SECG-025`, `SECG-026`, `SECN-001`, `SECN-002`, `SECN-003`,
`SECW-017`, `SECW-018`, `SECW-N002`, `SECW-N003` — every one added in the last few days, so the
requirements file was never updated as they landed. The matrix read 87 of 87 verified while nine
of the most recently earned properties floated unattached, `SECN-001` among them: *a scan against
an authorized production environment reads and writes nothing at all*, a safety property with no
requirement behind it. Three requirements now claim them (SEC-R88 production authorization rung
by rung, SEC-R89 work the platform cannot finish being reconciled, SEC-R90 the audited detection
rate), and the matrix reads **90 of 90**.

One of those three was wrong when I wrote it and the guard caught it within a minute: SEC-R90
named `SECN-002` in its `verifiedBy` while its own statement described that check as the one
thing this suite cannot exercise. A requirement citing an abstention as its evidence is claiming
a property nothing established, and the matrix read FAILED until I corrected it. That case is now
a test too.

## Defect 146 — the drop that makes a cancelled run's queue drain was held by a comment

Defect 135 left one thing named rather than fixed: a cancelled or abandoned run's queue entries
are not purged, so a worker still claims each one. I went looking for the purge — a removal
method on `IJobQueue`, a Redis `XDEL` adapter, and somewhere to store the job ids — and measured
the residual harm first instead, which turned out to be the right order.

**It is already mitigated, and the arithmetic matters.** The worker's 409 path `return`s rather
than throwing, and `runJob` acknowledges on a normal return, so a stale entry leaves the stream
after **one HTTP round trip**: no browser, no artifact directory, no verdict. That is what the
handler's own comment claims — *"a queue full of jobs from killed runs is emptied at the speed of
one request each instead of one browser each"* — and it is why the two hours that 2,742 orphaned
jobs once held is a pre-135 number. The entries are still not purged, so the queue depth still
reads high for as long as it takes to drain, but correctness no longer depends on it.

**Nothing asserted any of that.** The behaviour was a comment and a `return`, with no test on the
409 path at all, which is the shape this file keeps recording. Six cases now, driven through a
real HTTP server rather than a stubbed client — a stub returning a chosen error object would be
asserting my own idea of what a 409 looks like.

**Mutation found a weak test of mine, for the third time this session, and it was not academic.**

| | mutation | result |
| --- | --- | --- |
| M49 | the 409 is rethrown, so the dispatcher retries it — defect 135's harm restored | caught, 4 of 5 |
| M50 | `&& error.status === 409` deleted, so **every** control-plane error drops quietly | **survived** |

M50 survived because my paired acceptance case used a 200, which never reaches that branch at
all. And what M50 describes is the exact harm the handler's own doc comment warns about one
screen above it: *"a worker that quietly drops a run leaves an execution stuck in Running
forever, which reads to a user as a platform that lost their test rather than a test that
failed."* A 500 from `started` is the control plane having a bad minute; the job has to come
back. There is now a case for it, and M50 is caught.

The pattern across 144, 145 and this one is the same and worth stating plainly: **the weak test
is the paired acceptance case**, every time. The failure case is easy to write because the defect
tells you what it looks like. The acceptance case has to be chosen, and three times I chose one
that did not exercise the branch the fix lives in.

What is still not done, and is not claimed: the entries are not removed from the stream. That
needs a removal method on `IJobQueue`, a Redis `XDEL` adapter behind it, and the job ids stored
against the execution so they can be found. The cost of not having it is now a measured number —
one request per stale job — rather than a guess.

## Defect 147 — mapping as more than one account was refused on exactly the applications that need it

`CLAUDE.md` describes multi-account mapping at length, UR_D02 was detected because of it, and
`mapAsOtherIdentities` returned before doing any of it whenever the application's session lives
in the page:

> **2 further accounts were configured, and the application was not mapped as any of them**: this
> application keeps its session in the page, where a document load signs it out, so a second
> sign-in cannot be driven the same way.

That is clinic-spa's own log, from a run on 2026-12-10, and clinic-spa's planted defect is
precisely *a control one of those accounts is not shown*. The capability excluded, by
construction, the shape of application it was most needed for — every client-rendered one.

**The reason it gave was wrong.** A second sign-in can be driven the same way: a fresh browser
context signs in through the application's own form exactly as the primary crawl did, and
`navigateInApp` — which this crawler has used for in-app sessions all along, one file away —
moves between screens by the application's own links and its router, never by loading an address,
so it cannot sign the account out. Moving that way is also the more faithful reading, because a
screen reached through the application's own navigation has passed the application's own guards.

**What it now captures, and why it is two halves rather than one.** `authz.vertical` wrote the
rule down long before anything could supply it — *a control the privileged user is shown and the
lesser user is not is the application declaring the route restricted* — and both authorization
checks were reduced to reading the witness screen over HTTP with no browser, which reads a shell
on anything client-rendered. Two separate pieces were missing:

- **Which address a control calls.** Invisible in markup: clinic-spa's Cancel is
  `<button data-testid="cancel-apt-1">Cancel</button>` and the address lives inside a listener.
  Recorded now as a set difference across the press — what is new after the click is what the
  click revealed. Defect 146's commit has it, with three mutations.
- **Which accounts the control is offered to.** Read in a real browser for every account,
  including the primary one, so the comparison is between two readings taken the same way. That
  is the point: reading one account's screen in a browser and the other's over HTTP is what
  reduced these checks to "neither copy names this endpoint".

Hidden and disabled controls are not counted as offered. An application that draws every action
and hides the ones you may not use is declaring the restriction just as clearly as one that omits
them, and counting them would read it exactly backwards.

**Four mutations, and two of them survived the first time — both my fixture, not the code.** This
is the fourth and fifth time in one session, and the pattern has not varied:

| | mutation | first pass | after the fixture was fixed |
| --- | --- | --- | --- |
| M54 | the in-app bail restored | caught | caught |
| M55 | the extra account loads addresses instead of using the router | **survived** | caught |
| M56 | the primary account's controls not recorded, so nothing is compared | caught | caught |
| M57 | hidden controls counted as offered | **survived** | caught |

M55 survived because my fixture kept its session in a **cookie**, which survives a document load
— so it was not the shape I said it was, and a crawl that loaded addresses passed. The session
now lives in a JavaScript variable and travels as a header, which is what "the session lives in
the page" means. M57 survived because reception was simply not given the control, so the hidden
case was never exercised; the control is now drawn for everybody and hidden for the receptionist,
which is the second way an application withholds an action.

**Five weak fixtures of mine in one day, all found by mutation and none by reading.** 144's two,
146's one, and these two. The shape is identical every time: the failure case is easy, because
the defect tells you what it looks like, and the case that has to be *chosen* — the control, the
paired acceptance — is the one I get wrong. Worth more than any of the individual fixes.

**What is done and what is not.** Both halves are now observed and recorded in the discovery
report, proven against a fixture of clinic-spa's exact shape: an in-page session, a screen served
to both accounts at the same status, and a Cancel control drawn for one and hidden from the other.
What is **not** done is carrying them into the attack surface and into `authz.readonly`, so the
finding on clinic-spa still reads `likely` with *"No screen carrying this control was
identified"*. The evidence now exists in the run; nothing reads it yet. That is named rather
than claimed, and it is the remaining step.

## Defect 148 — the authorization evidence existed and nothing read it

The previous two entries captured both halves of the fact a screen can state about a write:
which address a control calls (146) and which accounts the screen offers that control to (147).
Neither was carried any further, so `authz.readonly` still fetched the witness screen, still
found a shell on anything client-rendered, and still reported `likely` with *"No screen carrying
this control was identified"*. **Evidence that exists and is not consumed is not a capability.**

Wired through: discovery → ingest → two columns → the attack surface → the scan job → the worker
→ the engine. `api_endpoints` gains the control whose press each address was first seen after;
`application_pages` gains which named controls each account was shown there. The surface joins
them and supplies a verdict **only where it is a comparison** — shown to at least one account and
withheld from at least one other, both read in a real browser on the same screen.

The engine prefers that reading over fetching the screen, and sends no screen request at all when
it has one. Preferred rather than added to: a reading of the rendered screen is strictly better
evidence than a reading of the document that precedes it, and asking twice only invites the two to
disagree. Absence means nothing was read, never "not restricted" — the check falls back to the
weaker evidence it had and says in its own wording which it used, so a claim is never stronger
than what established it.

**Measured on clinic-spa, `--destructive`, and the finding is what the work was for:**

> `CWE-269` · **`confirmed`** · `POST /api/appointments/apt-1/cancel`
>
> reception holds a read-only role and POST …/cancel answered 200 — the same way it did for
> clinician okafor. **The application declares this restricted in its own interface: on
> `/schedule`, as it renders for each account, the "Cancel" control is shown to the primary
> account (dr.okafor), clinician nilsen and withheld from reception** — and the endpoint that
> control calls accepted the write anyway. Both readings were taken in a browser, on the same
> screen, so the difference is the account and nothing else.

Three accounts read, not two. `likely` → **`confirmed`** on a client-rendered application, which
is the shape the check could never speak to before. clinic-spa stays at 4 of 4.

**The regression it could only fail by causing did not happen.** `northwind-bank`, 1,073
requests: **exactly two CWE-269 findings, both on planted defects** (NB_D18 and NB_D19, the admin
adjust and freeze endpoints), both `confirmed`, and **11 of 34 unchanged**. `/disputes`, `/payees`
and `/password-reset` — defect 121's three false findings — carry only input-validation,
reset-predictability and anti-forgery findings between them, and no privilege claim of any kind.

Three mutations on the engine branch, all caught. The one that matters is trusting *any* reading
rather than only a comparison: one account shown and none withheld would read a control shown to
everybody as restricted.

**Two silent no-ops in one hour, both reported as success.** Worth more than the feature.

| | what it reported | what was true |
| --- | --- | --- |
| my hand-written migration | *"No migrations were applied. The database is already up to date."* | the three columns did not exist |
| the first clinic run | exit 0, `multi-target-result.json` written | the target was never reachable |

`dotnet ef` is not installed in this container, so the migration was written by hand — and a
migration is only a migration if it carries `[DbContext]` and `[Migration]`, which scaffolded ones
get from their generated `.Designer.cs` partial. Without them `Database.Migrate()` logs that the
database is up to date and does nothing. Had that line been believed, the whole chain above would
have been wired to columns that do not exist and the run would have come back `likely` with no
indication why.

And `lab-ctl.sh start` does not manage clinic-spa, permits-legacy or token-api at all — they carry
their own `start` in `target.json` — so a run that looked ordinary measured nothing.

Both were caught by checking the thing itself: `information_schema` for the columns, the head of
the log for reachability. Neither was caught by an exit code, and the first house rule on
`CLAUDE.md` is exactly this: **a pass means it ran, the expected behaviour was observed and there
is evidence — never that the code exists.**

## Defect 149 — the better evidence made the weaker claim, because nothing asked who it was about

Found by reading, one commit after defect 148 landed, and that is the first thing to say about
it: no measurement raised it, nothing went red, and every target still read the same. The whole
point of this file is that measuring finds what reading does not, and the converse holds too.

Defect 148 gave `authz.readonly` discovery's own per-account reading of a screen and had it
prefer that reading over fetching the screen. The gate it used:

```js
if (declaredRestrictedControl?.shownTo?.length && declaredRestrictedControl.withheldFrom?.length)
```

That asks whether the reading is a *comparison*. It does not ask whether the comparison is about
the account under test. A control shown to the administrator and to the auditor and withheld from
a clerk satisfies it — and the check would then report `CWE-269` at **`confirmed`** against the
auditor, whose own copy of the screen carries the control.

That is defect 121's false positive arriving through better evidence. The three findings 121 was
about — `/disputes`, `/payees` and `/password-reset` on the banking target — were killed by
asking, per identity, whether *this* account is shown the control. The fetched path still asks it:
`shownToReadonly` stands the claim down. The branch built to replace that path did not ask at all,
so the stronger evidence was held to the weaker standard.

The fix is three properties, and the account under test is the one that was missing:

- somebody was shown the control — a control withheld from every account is not a restriction
  against this one, it is a control on nobody's screen, which is the no-witness case;
- the account under test is among those it was withheld from;
- and it is not also among those it was shown to, because a reading that contradicts itself must
  not be resolved in the direction of the finding.

Labels are matched on the account's own label and on its username, bare and inside the decoration
discovery writes for the primary account (`the primary account (dr.okafor)` beside `clinician
nilsen` and `reception`) — the two labels are written by different parts of the product and only
the username is common to both.

**Six mutations, six caught**, including reverting the gate to the exact condition above, which
fails two tests.

### The fixture that was the defect

The test that proved defect 148's branch asserted a `confirmed` finding with
`withheldFrom: ['reception']` while the account under test was `auditor sima`. It passed. It was
asserting a finding against an account the evidence never mentions, which is precisely the bug,
and it was written by me an hour earlier as the *positive* case.

Then the first three fixtures written for this fix all passed under every mutation, because each
one failed the gate twice over: the account was in `shownTo` *and* absent from `withheldFrom`, so
removing either guard changed nothing. Each property has to be the only thing standing between the
fixture and the wrong answer, or the fixture is not testing it.

That is the sixth, seventh and eighth weak fixture of mine caught by mutation and none by
reading, and the shape has not varied once: **the failure case is easy, because the defect tells
you what it looks like; the case that has to be chosen is the one I get wrong.**

## Defect 150 — authz.vertical could only see a screen refused outright, and the fix is unproven live

Same gap as defect 148, one check along, and the honest part of this entry is the last section.

`authz.vertical` establishes that the application declares a function restricted by fetching the
screen the control lives on as both identities and requiring it to be **refused** to the lesser
one. That is how UR_D02 was detected on the university registry — `/grades/override` answers 200
to a registrar and 403 to a lecturer — and it is a real shape. It is not the only one. An
application that serves the same screen to both roles and draws the privileged control for only
one of them is declaring the restriction just as plainly, and the check answered:

> `/admin/panel` is shown to lecturer chen as well as to registrar dlamini (200 and 200), so the
> application is not declaring this function restricted and a write reaching it is not an
> escalation.

That sentence is false about the application and true about what a fetch can see. On a
client-rendered screen it is worse than false: both copies are a shell naming nothing at all.

Discovery has held the reading that answers it since defect 147 — every page, in a real browser,
for each account configured, with hidden and disabled controls not counted as offered. Defect 148
carried it into `authz.readonly`. This carries it into `authz.vertical`, under a stricter
condition, because the claim is stricter: `authz.readonly` needs only that the control was
withheld from the account under test, since a read-only account writing is the defect by itself,
while a vertical escalation is a comparison of two roles and the reading has to put **each** of
them on the side the finding says they are on.

The write-and-judge tail is now shared by both grounds and the finding states which one founded
it. A claim is never stronger than what established it, and a reader who cannot tell two fetches
from two browser readings cannot check either.

**Five mutations on the pair gate, all caught**, including reverting it to accept any comparison.

### What is not proven

**No target in the lab can ask the question, so nothing here is a measured detection.** Two
reasons, both structural:

- the reading reaches an endpoint through the control that was seen to call it, recorded across a
  **click**, so it exists only on a run with state-changing interaction authorized — on the lab
  that is `clinic-spa` alone;
- and `clinic-spa` configures no `privileged` role, so `authz.vertical` reports inconclusive there
  before reaching any of this.

`northwind-bank` does configure one, and its `/admin` is refused outright to the lesser account —
so discovery never reads that screen as that account, the reading is not a comparison, and the
fetched ground decides. That is the regression result and it is clean: **the same two `CWE-285`
findings as before the change**, both `confirmed`, both on the planted admin endpoints
(`/admin/adjust` and `/admin/freeze`), founded on the same fetched comparison and worded as such.
Together with the two `CWE-269` findings the run reports exactly the four privilege findings it
reported before.

So the new path changed nothing anywhere it could be measured. What would prove it is a target
with a screen served to both roles, the privileged control drawn for only one, the endpoint behind
it reached by pressing that control, and a `privileged` role configured. Nothing in the lab has
that shape. It is named as the next measurement in `docs/security/limitations.md` and must not be
quoted as a capability until it is made.

## Defect 151 — five different weaknesses reported under one weakness id, and the lab agreed with it

Found by reading the demo bank's 28 findings one at a time, which is the exercise `CLAUDE.md`
names as worth doing after every improvement, and which found defects 108, 121 and 142 before
this.

Four of the bank's findings read:

| title | weakness reported |
| --- | --- |
| `content-security-policy is not set` | `CWE-1021` |
| `x-content-type-options is not set` | `CWE-1021` |
| `x-frame-options is not set` | `CWE-1021` |
| `referrer-policy is not set` | `CWE-1021` |

`CWE-1021` is *Improper Restriction of Rendered UI Layers or Frames* — clickjacking. It is right
for exactly one of those four. The id was hard-coded in the finding `checkSecurityHeaders`
builds, so every header it reports carried it, `strict-transport-security` included.

It is not cosmetic. A CWE is how a finding is routed, grouped and mapped to a compliance control,
so one wrong id sends three findings to the wrong owner and makes a report of four distinct
configuration gaps read as one clickjacking problem repeated. The collapsing this product does
well — *"the same thing is true at 34 other addresses"*, from defect 86 — makes it worse rather
than better, because the four rows left standing are the ones a reader actually reads.

Each header now carries the weakness its absence actually is: `x-frame-options` keeps `CWE-1021`,
`referrer-policy` becomes `CWE-200`, `strict-transport-security` becomes `CWE-319`, and the
content-security-policy and content-type-options headers become `CWE-693`, *Protection Mechanism
Failure* — the honest statement where no protection is configured and nothing narrower is
established by the evidence.

**The check had no tests at all.** Five were written and **eight mutations run, eight caught**,
including the one that restores the defect. Two of the eight are not about the CWE and are worth
having on their own: a not-applicable header (HSTS over plain HTTP, the document headers on a JSON
response) must be recorded as not applicable rather than as missing — on a lab served over HTTP
that is every page — and `subject: header:<name>` is what collapses a hundred addresses into one
row.

### The lab's ground truth was wrong in the same direction

`test-lab/security/ground-truth.json` named `CWE-1021` for `VULN_NO_CSP`, so the golden check
`SECM-029` had been passing by agreeing with the product's error. The entry is corrected and
carries the reason in the record itself: a CSP with `frame-ancestors` *mitigates* `CWE-1021`,
which is presumably how the id got there, but the absence of a CSP is not that weakness —
`x-frame-options` answers framing on this lab and keeps the id.

That is the fourth error found in my own ground truth. The three before it (two route errors and
a rule written against a field a screen does not have, in
`verification/banking-target-measurement.md`) all made the product look worse than it is. This one
made it look right when it was wrong, which is the more expensive direction: a check that agrees
with the thing it is measuring cannot fail.

## Defect 152 — the object-level authorization finding named an address it never requested

Second finding from the same exercise as defect 151: reading the bank's 28 findings one at a
time. The row read

> `CWE-639` · `/accounts/acc-2002` — *"customer brandt can read a resource owned by customer
> okafor. customer okafor reads acc-1001 and receives 200, which is correct. customer brandt, who
> does not own it, requests the same identifier and receives 200 with acc-1001 in the body."*

The address and the evidence disagree. `checkBola` is handed whatever address the crawl reached —
here `/accounts/acc-2002` — derives the route template from it, and interpolates **the owner's
declared resource**, so every exchange in the finding went to `/accounts/acc-1001`. The address in
the `endpoint` field was never requested by anything.

A reader triaging that row opens `acc-2002`, finds the application behaving correctly, and has no
way to tell whether the finding is wrong or they are. The defect is not in `acc-2002` either: it is
in the lookup, and it belongs to every identifier the route takes.

So the finding now names the route — `/accounts/{id}` — and the description carries the concrete
address both requests actually went to, which is what a reader needs to repeat it. The bank's own
ground truth for NB_D16 names `/accounts/{id}` as well, so the route-based join that scores
detections is being given the route it was written against rather than a neighbour of it.

Two tests, two mutations, both caught: the endpoint reverting to the target's address, and the
concrete address being dropped from the evidence. A third test holds the paired case — an API
endpoint that already carries `{id}` is reported as it stands.

## Defect 153 — a 200 described as a refusal, about the one screen that is public by design

Third finding from reading the bank run, and this one came from the abstention notes rather than
the findings. `authz.vertical` recorded, against the bank's sign-in page:

> *"http://127.0.0.1:4900/sign-in is refused to customer okafor (200) and shown to supervisor
> vance (200), and POST http://127.0.0.1:4900/sign-in answered 401 to customer okafor: the gate is
> on the endpoint, not only in the interface"*

A 200 called a refusal, in a sentence that cannot be true, about the one screen in an application
that is unauthenticated on purpose.

`refusal` reads a body carrying a password input as the application asking for credentials, and it
is right on every address but one. Meridian Freight is why that rule exists — it answers 302 with
an empty body for every protected route, and before the rule the scan raised 67 phantom criticals
— and the rule was simply never asked whether the *sign-in page itself* might be what was
requested. The scan's surface includes that address, so every check that calls `refusal` was being
told the sign-in page had been refused to whoever asked.

Nothing was published: the POST was refused, the check passed, and the sentence went into a
detail line. It is fixed because it is the shape this file keeps recording — a check reading its
own premise as the application's answer.

The test is the **last path segment, matched exactly** against a small set of spellings, with a
file extension stripped. `/login` is the sign-in page; `/account/login-history` is a record of
sign-ins that an application may well protect, and a substring test cannot tell those apart. One
of the five mutations is exactly that substitution.

**Five mutations, five caught**: the exception removed, a substring test in place of the segment,
a trailing slash defeating it, an extension defeating it, and a sign-in body no longer counting as
a refusal anywhere.

### The fault it could have caused, asked before it shipped

`authz.missing` reports when an anonymous caller was **not refused**, so making the sign-in page
not-a-refusal is one step from publishing *"Protected data is served to an unauthenticated
caller"* about a login form. Two guards hold it and both are now asserted in a test of their own:
the page carries almost no visible text, so `carriesData` answers no (47 characters — "an
application shell"), and discovery's credential-free probe from defect 108 stops a public page
being marked as requiring authentication at all, so the address is normally not a target for that
check.

## Defect 154 — the crawler typed a word into an amount field, and the wizard chain depended on the application accepting it

Fourth finding from reading the bank run, and the first from an abstention note that looked like
nothing. `authz.readonly` and `authz.vertical` both stood down on this witness address:

> `http://127.0.0.1:4900/payments/transfer?step=3&amount=qanxt&reference=`

`amount=qanxt`. The crawler fills the required controls of a GET form so a wizard step can submit
— defect 139's fix, and the reason seventeen of the bank's thirty-four planted defects are
reachable at all — and it chooses the value from the field's declared `type`. `type="number"` gets
`1`; everything else gets the synthetic marker. The bank's amount field declares no type, as most
do, so it got the word.

That address exists only because the bank accepts it. An application that validates its amount
refuses the submission, step two is never reached, step three never exists, and **the run says
nothing about why** — the wizard capability goes quiet on exactly the applications that are built
carefully. It is the same silence as defect 138, where the filler threw on a selector the page
could not parse and the click did nothing.

The fix is defect 140's lesson applied one layer down: the control plane already infers a field's
kind from its label where the application declares none, and the crawler did not. It now reads
four declarations and one convention — `type`, `inputmode`, `pattern`, the label, and the
name/id/placeholder — against the word list `LocalElementRules` already keeps.

Narrow on purpose. A word that is only sometimes a number — `reference`, `from`, `to` — keeps the
synthetic value, because typing `1` into a reference field is the same mistake pointed the other
way, and the paired test asserts exactly that.

### Two things the fixtures caught and reading did not

**`_` is a word character.** `payment_date` and `line_total` are the ordinary spellings of a field
name, and a `\b`-bounded pattern matches neither. The first version of this fix left both taking
the synthetic value. Separators are normalised to spaces before the words are matched.

**Four signals, one fixture each.** Written first with `amount` carrying a `pattern` and `qty` an
`inputmode`, where the *name* already decided the value — so the mutations removing the pattern
and the inputmode both passed, and so did the one removing the placeholder, which no fixture
used. Each signal now has a field whose name says nothing. **Eight mutations, eight caught.**

That is the third time in two days that the case which has to be *chosen* was the one I got wrong,
after defects 149 and 150. The failure case is easy, because the defect tells you what it looks
like.

**Not yet proven live.** The proof is the bank mapping `amount=1` rather than `amount=qanxt`,
which needs a worker restart and a re-run; it is listed with the other live verifications.

## Defect 155 — the third check in one family doing its own discovery by convention

Fifth finding from reading the bank run. `auth.reset-reuse` appeared in the list of checks that
did not execute, with this reason:

> *"The reset token is not returned in the response, which is correct behaviour for a real
> application. Reuse cannot be tested without the token, so this is reported as not testable by
> this check rather than as a pass."*

Honest in form and wrong in substance. The check posted JSON to a hard-coded
`/api/password-reset` and read `resetToken` out of the answer. On a form-login application that
address answers 404 or hands back HTML, so no reference was ever found — and the sentence
describing that reports the **check's own convention** as the application behaving well.

The bank plants a reusable reset token (NB_D22) and this check has never once been in a position
to see it. Its sibling `auth.reset-predictable`, pointed at the same application in the same run,
found the sequence `reset-1, reset-2, reset-3` — because defect 55 taught it to find the
application's own reset form.

**That is the fourth instance of one pattern**, after the lockout probe's control with no password
(defect 101), the sign-out check reading its witness from a page that answers 302 empty (defect
113), and `auth.session-lifetime` posting to `/api/session` (defect 109): a check doing its own
discovery by convention instead of asking the engine, which establishes it.

It now asks `findPasswordResetForm` for the application's own form, requests a reference twice,
and takes the reference to be whatever differs between the two answers — the same reading
`checkResetTokenPredictable` does across three requests, with two, because this check needs one
reference rather than a sequence. A JSON field named for it still wins where there is one.

Six tests, **five mutations, five caught**, including restoring the conventional address. The
paired cases are the ones that keep it honest: a token refused the second time is a pass, and a
reference the application never shows — correct behaviour, the link goes to the account's email —
is *not testable* and explicitly not a pass.

**Not yet proven live.** The engine is loaded by the worker at run time, so the bank re-run that
proved 151, 152 and 154 was started before this change; it still lists `auth.reset-reuse` as not
executed. The next run is where this is confirmed or not.

## Defect 156 — a log line claimed a record that did not exist, and 71 failures came of it

Found in the demo bank's failure list, which is the other half of the exercise that found 151 to
155: read what the product published, line by line, and ask whether each line could be true.

**47 + 16 + 5 + 3 = 71** of that run's failures read:

> `testId="adjust-account" could not be used: No element matched testId="adjust-account" (or 3
> declared fallbacks).`

They are classified as test problems rather than filed against the application, so the exclusion
list that defect 94 covers was doing its job and nothing false was reported. The screens still
counted as covered, and seventy-one lines of a report said nothing about the application.

The cause is in the crawl's own log:

> *"1 screen was reached as supervisor vance and by no other account in this run: /admin. **Each
> is recorded with that account against it**, because which role can open a screen is part of
> what the screen is."*

`discovered.reachedAs = identity.label` was set on the page the crawler emitted and reached no
contract, no column and no consumer. The sentence was false every time it printed — the same
fault as defect 98, where the exploration log's *"it is recorded as an endpoint rather than a
page"* was also false every time, for the same reason: the claim was written next to code that
did not make it true.

Nine screens on the bank were reached only as `teller duarte` or `supervisor vance`. Each got a
full page suite designed from controls those accounts are shown; execution signs in as the one
identity configured for it, which is a customer, and is refused every one of them.

### Two halves

**The log line is now true.** `reachedAs` reaches the completion payload, the ingest masks it like
every other account label, and `application_pages.reached_as_account` carries it. The migration is
hand-written and carries `[DbContext]` and `[Migration]` — the two attributes whose absence made
the last hand-written one a silent no-op.

**And a screen only another account reached is a gap, not a suite.** The branch sits beside the
one that already exists for a JSON document, which is the same shape: record the reason, design
nothing. `NotCovered` rather than `Unsupported`, and the distinction is the point — these checks
*do* apply to this screen, and a different execution identity would answer them, where a document
has no layout to ask about at all. The gap names the account and says what to do:

> `/admin: page-level tests` — *"Discovery reached this screen only as supervisor vance, and no
> other account was shown it. Tests run as the identity configured for execution, which is refused
> this screen, so a suite designed from its controls could only report them missing."*

**Four mutations, four caught**, including the one that matters most: reading an empty string as
an account, which would empty every page suite the product makes on every application with one
account configured. The paired acceptance test asserts both `null` and `""`.

**What this does not do** is test those screens. Executing the functional suite as the account that
reached a screen is the larger change — credentials per test case, a session per identity in the
runner — and it is named rather than done. The security scan already reaches them as each account,
which is where the bank's two planted administrative defects are found.

## Defect 157 — a 202 called a refusal, found by the fix that made the question reachable

Defect 155 made `auth.reset-reuse` ask the application for its own reset form instead of posting
JSON to a convention. The next run proved it worked and found the fault behind it, which is the
pattern this file keeps recording: the abstention moved from

> *"The reset token is not returned in the response, which is correct behaviour for a real
> application"* — the check's own convention, read as the application behaving well

to

> *"The token was not accepted even once (202)."*

A 202 is an acceptance. The confirm step was judged by `first.status !== 200`, so every other
success — 201, 204, and the POST-redirect-GET a server-rendered application answers a write with —
read as a refusal, and the one question this check exists to ask was never reached.

The product had already settled this exact question twice. `stateChangeAccepted` exists because
`checkReadOnlyWrite` read it wrong **in both directions** on freight: a read-only account that
successfully wrote was reported clean, and an endpoint refusing *both* accounts by re-showing its
form founded a privilege finding on its 302. Both uses in this check now go through that function,
so a redirect back to the form is a refusal and a redirect onward to a record is not.

Eight tests, **three mutations, three caught**, including the one that restores `status === 200`
and the one that reports a correctly single-use reference as reusable.

Still not a detection of NB_D22: the bank's confirm step answers 202 and the check now gets past
it, so what happens on the second use is the next thing a run will say. That is the honest state
and the next run is where it is settled.

## Defect 158 — the same sentence classified two ways, and the wrong verdict was the confident one

Found in the bank's failure list by grouping it by message and verdict, which is a thing worth
doing on every run: one message with two verdicts is a classifier reading something that is not
the failure.

| verdict | confidence | count | message |
| --- | --- | --- | --- |
| `ApplicationDefect` | 70 | **34** | *"The page can be scrolled sideways by 313px in a 390px-wide window; the element reaching furthest is nav.nav…"* |
| `AuthenticationIssue` | **85** | **4** | the same sentence, to the character |

Same failing action (`assertNoHorizontalScroll`), same application, same screen width. The four
differed only in having recorded a 401 somewhere in the execution — which on an application that
polls its own session is a matter of timing.

Two rules produce that verdict and both were wrong here:

- the **preceding-step** rule, which says *"the session was not accepted, so the page had nothing
  to render"*;
- and the **count** rule, which needs only *a* 401 anywhere in the execution and says *"the
  session was not authorised"*.

A page that can be scrolled sideways by 313 pixels, with the overflowing element named, has
rendered. So has one with a violation count, a contrast ratio or a measured load time. The four
assertions that can only reach a verdict **by measuring the page** are a closed set, and for them a
refused call is a fact about the application rather than an explanation of the failure.

The cost is not a mislabel. `AuthenticationIssue` carries `IsLikelyApplicationDefect: false`, so
four real layout faults were filed as *not the application's problem* — and the 34 identical ones
beside them were filed correctly, which is how a reader would be led to trust the wrong four.

The count rule's own comment already told this story one step in: *"Left ungated, this rule blamed
the session for every failure on a signed-out page, including a button that had simply been
removed (BUG-0015)."* The same rule, the same mistake, one radius further out.

Gated on the action the engine named rather than on the prose of the message, for the reason
BUG-0012 settled: identifying an assertion by its wording drifts the moment the wording changes.

**Four mutations, four caught.** The paired acceptance case is the one that matters: an
`assertText` that read a value is **still** explained by a 401 one step earlier, because a click
starting a fetch and an assertion noticing the empty page is exactly the shape those rules exist
for. Widening the guard to every assertion fails it.

## Defect 159 — a dead check hiding inside the guard built to catch dead checks

Found by reading the engine for another instance of defect 157's shape, and it is the most
uncomfortable entry in this file: the mechanism that exists to prevent this class was the reason
the instance survived.

`passive.misconfiguration` probes four addresses that should not answer — `/debug`, `/files`,
`/app.js.map`, `/.env`. Two faults, and either one alone would have been less bad than the pair.

### It never ran on any application

`SecurityChecks.All` carries it; the surface builder never offers it to anything; the dispatch
table has a runner for it that is never invoked. A scan reports it as configured and it does not
appear in any run's log, on any target.

`WhichSurfacesEachCheckReachesTests` — defect 126, written to catch exactly this after 54, 98,
106 and 124 each cost a target to find — **names it as reaching no surface, with a reason**:

> *"Asked of a response's own headers rather than of a surface: the scan reads these off whatever
> it already fetched, so they are never offered as work."*

That is true of `passive.cors`, which reads CORS headers off a response. It is false of this one,
which issues four GET requests of its own and reads no header off anything. The dead check was
sitting on the exemption list of its own detector, excused by another check's reason. The guard's
comment says *"the list is short on purpose — a long one is the defect wearing a comment"*; a
short one carried one.

### And it was unsound, so wiring it up alone would have made things worse

`status === 200` was the whole test. The check's own comment admitted the cost — *"an application
answering 200 with its index page for every unknown path would satisfy it"* — and that application
is every single-page application. Driven against `clinic-spa` in a real process, which answers 200
with the same 244-byte shell to every address:

| | |
| --- | --- |
| `CWE-489` | A debug endpoint is reachable |
| `CWE-548` | A directory listing is served |
| `CWE-540` | A JavaScript source map is served |
| `CWE-538` | **An environment file is reachable** — impact: credentials |

Four findings, four false, the last one telling a team their secrets are on the internet. Fixing
the wiring without fixing this would have shipped those to every SPA the product is pointed at.

### What decides it now

A **control**: one request to an address that cannot exist, asked once before the four probes. An
application that answers it 200 answers everything 200, and the check says so instead of reporting.
And **content**: `/.env` has to parse as `KEY=value` lines, `/app.js.map` as JSON carrying `version`
and `sources`, `/files` has to be a server's own index-of page. `/debug` has no format of its own —
a debug endpoint can answer anything — so there the control is the whole evidence and the finding
stays `Low`; a content-backed one is corroborated and reads `Medium`.

Measured three ways, in a real process against three running applications:

| | before | after |
| --- | --- | --- |
| `clinic-spa` (SPA catch-all) | **4 findings, all false** | **0**, inconclusive with the reason |
| security lab (two planted) | 2 findings | **2**, now corroborated on content |
| `northwind-bank` (404s) | 0 | 0 |

**Six mutations on the engine, six caught; three on the surface, three caught.** Two of the nine
needed their fixture rewritten first: every wrong body in the first set was the application shell,
so `JSON.parse` threw and the source-map test passed with both required fields deleted; and the
root page was first in the surface fixture, so "the root" and "the first page" were the same item
and the mutation replacing one with the other passed. A crawl records the page it landed on before
the root it later finds, so those are the same item only by luck.

### Proved through the real pipeline

A `clinic-spa` run after the fix, with the API and worker restarted:

- the scan configures **31 checks where it configured 30**, which is the check arriving on the
  surface for the first time;
- `passive.misconfiguration` **executes** and reports *"This application answered 200 to
  /qanxt-this-address-has-never-existed-9f3a2b, an address that cannot exist, so a 200 from any of
  these four probes says nothing about whether the file is there. Three of them are decided on
  content as well, and none matched. Nothing is reported as reachable and nothing is reported as
  clean."*;
- the run's findings are **the same ten as before**, so nothing was lost and the four false ones
  never appeared.

The same ten also carry defect 151's corrected weakness ids on a second application —
`CWE-1021` for `x-frame-options`, `CWE-200` for `referrer-policy`, `CWE-693` twice — where the
earlier run on this target reported all four as `CWE-1021`.

## Defect 160 — the same fault one radius wider, found by the run that was meant to prove the fix

Defect 158 closed four assertions that can only reach a verdict by measuring the rendered page. The
`clinic-spa` run started to prove it did not produce a single one of those four — that target is a
four-page application with nothing that overflows — and instead showed the guard was too narrow:

| verdict | confidence | count | failing action | message |
| --- | --- | --- | --- | --- |
| `AuthenticationIssue` | 85 | **3** | `assertHidden` | *"The element was expected to be hidden but was visible."* |
| `AuthenticationIssue` | 85 | **2** | `assertNoServerError` | *"…uncaught script error: found.body"* |

Both are the application doing something, and neither can be caused by a refused call one step
earlier:

- `assertHidden` **can only fail by finding a visible element**. Nothing a 401 does makes an element
  appear; if anything it leaves less on the page, not more. On this target the failures are about a
  control shown to an account that should not see it, which is the application's own fault — and
  `AuthenticationIssue` carries `IsLikelyApplicationDefect: false`, so that is exactly the
  conclusion the verdict denied.
- `assertNoServerError` can only fail on something the application produced: a 5xx of its own, an
  uncaught script error, or internal detail printed into the page. The first of those is better
  explained by the server-error rules, which are ordered ahead of these.

The line this draws is sharper than 158's and is the reason the set is still closed rather than
"every assertion": **an assertion that failed because it found something proves the page was
there; one that failed because it found nothing does not.** `assertText` reporting "expected the
text X but found nothing" is the second kind, and its paired test still asserts that a 401 one step
earlier **is** its explanation.

Two mutations, two caught. Control plane 2234 unit tests.

**158 itself is still not proved live.** The run that was supposed to prove it proved this instead,
which is the better outcome but not the same one: no target in the lab produces an
`assertNoHorizontalScroll` failure alongside a 401, and the bank — which produces thirty-eight of
them — belongs to a tenant whose token the lab driver discards at the end of a run, so the
re-analysis endpoint correctly refuses to touch its failures. The next bank run settles it.

## Defect 161 — defect 155 traded one shape of application for the other, and the product's own verification caught it

`./scripts/verify-security` came back **241 passed, 3 failed, 1 not verified**, down from 244/0/1,
with the detection rate at **33 of 34**. All three failures were one cause, and the cause was mine:

> `SECD-010` — *inconclusive: No password-reset form was found, so no reference could be requested.
> Probing a conventional address instead would report on whatever is there.*

`SECM-010` ("no finding to check") and `SECR-001` (the rate) are consequences of that one.

Defect 155 was right that `auth.reset-reuse` should ask the application for its own reset form
rather than posting JSON to a hard-coded `/api/password-reset`. It was wrong to **remove** the
convention instead of adding the form to it. The security lab's reset is exactly
`POST /api/password-reset` with no HTML form anywhere — an API application, which is the shape the
convention was right about — so the fix gained the form case and lost the API case.

Both are tried now: the application's own form first, the conventional address where there is none,
and every exchange and abstention says **which**, because an address that was observed and one that
was assumed are different evidence.

Safe here in a way it is not in `checkResetTokenPredictable`, which is why that check still
abstains: it reads a *sequence* off whatever answers, so a guessed address makes its whole claim a
guess. This one establishes everything from the application's own answers — a reference has to be
issued, then accepted, then accepted again — so an address that does not answer simply yields no
reference.

**The test I wrote beside defect 155 asserted the regression.** It said *"no reset form means no
reference, stated as that"* and checked that nothing was probed at all. It passed, and it was
wrong: it froze the loss as the intended behaviour. It is replaced by two — the fallback being
asked and named, and an API-shaped reset being tested through it — rather than relaxed. Two
mutations on the fallback, two caught.

The lesson is the one this file keeps paying for from the other direction: **a convention replaced
is not the same as a convention outgrown.** 109, 113 and 155 each removed a convention that was
standing in for discovery; this is the first time removing one cost a capability that the
convention was the only route to, and the product's own verification is what said so.

## Defect 162 — stored XSS is written in one place and read in another, and the check asked for one address

Found by tallying a single abstention across every run in one container. `xss.stored` was
dispatched **26 times against four applications and stored nothing**:

| outcome | count |
| --- | --- |
| the write was refused | **21** — 17 of them a `404`, 3 a `400`, 1 a `500` |
| no field to store a marker in | **5** |
| a marker stored and read back | **0** |

Every one reads as an honest abstention — *"The value could not be stored (404), so what happens
on read is unknown"* — and 26 of them in a row is a check that has never run.

The check passes in `verify-security`, and that is the tell rather than a comfort. The XSS lab
serves `POST /profile` and `GET /profile`, its form's `action` equal to the page it is on, so the
write address and the read address are the same there **by construction**. The check was built to
that lab's shape, which is exactly what `SECN-003` warns about a rate measured against it.

Two assignments were wrong, in opposite directions:

- **A page carrying an input element got the check**, with the marker POSTed to the page's own
  address. A page with an input is a search box or a filter; the write lives at the form's
  `action`. On the demo bank that is `/payments`, `/statements`, `/transactions`, `/profile` and
  `/login` — five pages, five 404s, every run. A page with an input keeps `xss.reflected`, which
  *is* the right surface for it: a reflected value comes back in the response to the request that
  carried it.
- **An endpoint taking a body got the check with the read address equal to the write address.**
  That is right for an API that stores and lists at one path, and wrong for the ordinary web case:
  a reference typed on a transfer form is rendered on a statement.

The read address was already on the surface and already correct — `WitnessUrl: form.PageUrl`, put
there for `authz.vertical` so a privilege check could read the screen a control lives on. The
stored-XSS dispatch now reads it: write to the form's action, look for the marker on the screen
the form is on, and where there is no witness read the write address back, which is the API case
and what it always did.

**Four mutations, four caught**: one address for both, the write sent to the screen instead, the
page getting the check back, and the write no longer naming the screen to read.

Control plane **2236** unit tests, worker **1004 passed and 26 skipped of 1030**.

**What this does not do** is follow a value to a screen the form does not live on. A comment
posted on one page and rendered in a moderation queue is still out of reach, and that is named
rather than claimed.

### Proved live

The next `northwind-bank` run, API and worker restarted. Where it was dispatched 26 times and
stored nothing, it now **executes three times** on this one application:

| target | verdict |
| --- | --- |
| `/payees` | *stored value rendered **encoded*** — a real answer: the application escapes it |
| `/disputes` | *stored value rendered absent* |
| `/password-reset` | *stored value rendered absent* |

The five page-route 404s are gone, because those pages are no longer offered the check. The
abstentions that remain are each true: `/sign-in` answers 401 because a sign-in form is not a
store, `/admin/freeze` and `/admin/adjust` answer 404 to a customer because the endpoint refuses
that account, and `/payments/transfer` has no field. "Rendered absent" on `/disputes` is the named
limit showing itself: a dispute is listed elsewhere than the form it was raised on.


## Defect 163 — a published gap that the same design contradicted, on every form that validates in the browser

Found by reading the bank's coverage gaps in the same way the findings and the failures were read.
Fourteen forms carried this one:

> `server-side validation` — *"The browser's own validation stops an invalid submission before it
> reaches the server, so whether the server checks too cannot be seen from the page."* Action:
> *"Add an API test that posts invalid values directly to the endpoint."*

The same designs contain that exact test. The validation scenarios send each refused submission
straight to the form's action and ask the server to refuse it too — `AssertServerEnforces`, which
exists because three of freight's planted defects were rules checked in the browser and not behind
it. The bank's own failure list shows it running: *"POST …/payees accepted the submission: it
answered 201 with nothing that reads as a rejection."*

So fourteen forms published a test of server-side validation **and** a claim that server-side
validation was not covered — the coverage report understating the product on every form a team
would most want it for.

The cause is order. The gap is written by the API section, which looks at whether the browser
validates; the server-enforcement steps are written later by the validation scenarios, which the
API section cannot see. The gap was true of what the API section knew and false of the finished
design.

It is now reconciled when the design is finished: where any test asks the server directly, the gap
is withdrawn, and where none does — nothing on the form for a scenario to refuse — it stands,
because then it is true.

**Two mutations, two caught**, and both needed their fixture fixed first, which is the part worth
keeping:

- the positive test used the plain `Registration()` fixture, which declares `NoValidate` and so
  takes the other branch and never emits the gap. It asserted the absence of something that was
  never there, and the mutation restoring the defect passed;
- the paired test removed the form's action to make "nothing asks the server", which takes the
  other branch too and never emits the gap at all. It failed, for a reason unrelated to the fix.

Control plane **2238** unit tests.

**Proved live** on the next bank run: the server-side-validation gap went from **14 forms to 9**,
and each of the nine has **zero** server-enforcement steps in its design, while every form with such
a step (`/admin` 2, `/disputes` 2, `/password-reset` 1, `/payees` 3, `/sign-in` 2) carries no gap.

## Defect 164 — the product asked the owner for rules the owner had already given it

The same reading of the bank's gaps. The international payment form carried:

> `business rules between fields beyond those named` — *"Rules such as 'business accounts need a
> company number' exist in requirements, not in the page."* Action: *"Record the form's business
> rules."* And a human task: *"Business correctness is defined by requirements the application does
> not expose."*

The bank's `business-rules.txt` states `FX_RATE_IS_PER_POUND` for that exact screen, and the page
designer turns it into tests that run. The form designer never learned that: stated rules reached
the page designer and nothing else, so a form on a screen with stated rules gave the same advice as
a form on a screen with none, to an owner who had just taken it.

The form design now receives the names of the stated rules for its screen — **only where the page
designer will actually test them**: not the sign-in page, and not a screen only another account
reached, which gets a gap instead of tests (defect 156). A regeneration of chosen forms designs no
pages, so there the form keeps the plain advice: a gap that understates coverage is honest, one that
overstates it is not. The gap stays, because a rule nobody wrote down is still a requirement the page
does not show; it names what is covered and points at the rules file.

**Two mutations, two caught** (ignore the stated rules; always take the stated branch). The first
attempt at the first one did not compile — an array has no `Count` — and printed nothing, which
reads exactly like a mutation that survived. Re-run so that it compiles; caught.

**Proved live**: `/payments/transfer` now reads *"3 rules stated for this screen
(PAYMENT_AMOUNT_MUST_BE_POSITIVE, PAYMENT_AMOUNT_IS_ACCEPTED_WHEN_VALID,
PAYMENT_AMOUNT_IS_AT_MOST_TWO_DECIMALS) are tested by the page's own tests"*, `/payments/international`
names `FX_RATE_IS_PER_POUND`, and the five forms on screens with no stated rule keep the original
advice. Checked against the run's stored tests rather than taken on the wording: every rule named
has tests in that run (4, 4, 4 and 2).

## Defect 165 — the filter probe sent what a person reads instead of what the form sends

`count-matches-filtered` exists because a count computed before filtering is only visible with a
filter applied: it opens the listing with its search parameter set to a value nothing contains, and
asks the page to stop advertising the whole population. **It had never been stored on any
application, in any run** — not one test step in the database carries its probe value.

It read the control's **accessible name**, both to decide a field was a filter and as the name of
the query parameter to send. Those are different things and usually differ:

- the bank's *"Search transactions"* box is labelled *"Description contains"* and submitted as `q`.
  Not recognised; the page got a gap saying *"Discovery recorded no text filter on this listing"*,
  on a page whose heading is the word Search;
- freight's search boxes are labelled *"Search"* and submitted as `q`. Recognised — and probed as
  `?Search=qanxt-no-such-value`, a parameter freight never reads. The page renders unfiltered, and
  a count check on an unfiltered page is allowed to pass, so it would have passed having
  established nothing.

The unit test that defined the behaviour used `Element("q", TextInput)`: a field whose accessible
name **is** its name attribute, which discovery never records for a labelled field. It passed on a
shape production does not produce. The fixture is corrected to the recorded shape — label and
submitted name — with the assertion unchanged, which is the line between correcting a fixture and
editing a test to make it green.

The design now carries the field's `name` attribute. Either name may say "this is a filter"; only
the submitted one is sent, and a field with no name attribute is part of no query string, so it gets
the gap rather than an invented parameter. **Four mutations, four caught**, the fourth only after a
fixture was added: with the label half of the detection deleted, every test still passed, because
every fixture's submitted name also said "filter". A field labelled Search and submitted as
`needle` is what isolates it.

**Proved live**: the next bank run stored `/transactions?q=qanxt-no-such-value-7f3a` — the first
filter probe this product has ever stored, on any application — and `/transactions` no longer
carries the "no text filter" gap.

## Defect 166 — a listing's rows were stored as one control, and the click path went with them

The bank's gaps said *Make a payment* and *Everyday Current* were *"reached by its address (a listed
route, the sitemap or the start page), not by clicking"*. The crawl had clicked both, from the
overview; the transitions are in the database, from `/`, with no control attached.

Two faults, one each.

**Everyday Current was never recorded.** Ingest keyed an element by its strongest signal — a test id,
else role and name — and the overview's account rows both carry `data-testid="account-link"`. The
second row overwrote the first. That is not a quirk of this lab: a repeated test id is how rows are
usually marked, and two "Edit" buttons share role and name the same way. Every listing on every
application had its rows collapsed to the last one, and anything that needed the others — a click
path, a locator, healing's history — did without.

Where a key repeats on a page, copies are now told apart **by name, then by position** where the
names repeat too. Position alone was the first version and was wrong: when *Everyday Current* is
closed, *Reserve Saver* moves up into its row, and a positional identity hands it Everyday
Current's record and history. The test for that failed against my own first fix, unmutated.

**Make a payment was refused as ambiguous.** It appears in the header and again in the body, so the
rule *"two controls with the same name cannot be told apart; better no path than a wrong one"*
dropped it. Both carry the same address, so either is the true path. Same-named links with one
address are now one path; same-named controls leading to different places are still none.

**Seven tests, eight mutations, eight caught**, after one fixture was added: with the
existing-records half of the repeat rule deleted, every test passed, because no fixture had two
records stored and one row offered. A row disappearing is that case.

## Defect 167 — a plain-text download was designed as a screen and failed accessibility for the browser's wrapper

The bank's statement download, `/api/statements/{id}/download`, answers `text/plain`. Chromium draws
a text file inside a document of its own making, so discovery filed it as a page and the page
designer gave it the full suite: three screen sizes, colour, load time, accessibility. The
accessibility test failed:

> *"document-title (serious) Documents must have <title> element … html-has-lang (serious) <html>
> element must have a lang attribute"*

— about the wrapper the browser put round a file, recorded against the application.

Defect 98 had already made this rule for JSON: a machine-readable response is kept off the page
list and recorded as an endpoint. It now applies to any **successful** response that is neither
HTML nor JSON. Two boundaries, each with its own test:

- a response that does not say what it is stays a screen, because a navigation inside a single-page
  application has no response of its own to read a type from;
- an error answered in plain text stays a page. Several frameworks answer a missing route with
  `text/plain` "Not Found", and a broken link the application published has to stay on the page list
  for the report to name it. Without the status condition the change would have quietly deleted a
  class of real finding.

The download is recorded as a GET endpoint instead, with its type and a masked sample, so an
authenticated record download reaches the checks that ask about authorization rather than none.

**Five mutations, five caught**: the kind rule, the absent-type case, case-sensitivity
(`Text/HTML; Charset=UTF-8` is HTML), the endpoint recording, and the status condition.

**Proved live**: the three statement downloads are now GET endpoints typed
`text/plain; charset=utf-8` and are absent from the page list, and the bank's design fell from 868
tests to 768 with 168 below.

## Defect 168 — defect 156 was fixed for pages and not for the forms on them

The largest cluster in the bank's failure list: **72 of 157** failures read *"No element matched
testId=adjust-account"*, `freeze-account`, `adjust-submit`, `adjust-delta`, `freeze-submit`. All
on `/admin`, which only the supervisor is shown. Defect 156 made a screen only another account
reached into a named gap instead of a page suite; the form designer was never told, so the two
supervisor forms on that screen were still designed in full and executed as the customer.

They were classified as test problems, so nothing false was filed against the application — but two
of them were not: the visual check's `locator.screenshot: Timeout` and the accessibility check's
*"No elements found for include"* were filed as **application defects**, which is defect 169.

A form on such a screen now gets one gap naming the account, `NotCovered` rather than not
applicable, with the same remedy as the page: configure that account as the execution identity.
Read from the pages directly, not from the set the page designer is working on, because a
regeneration of chosen forms designs no pages and whether a screen refuses the execution identity
does not depend on what else is being designed. **Two mutations, two caught**, the paired test
being the same form with no account, designed in full.

**Proved live**: `/admin`'s two forms carry *"Discovery reached this form's screen (/admin) only as
supervisor vance"* and **zero** tests.

## Defect 169 — the browser reporting a refused page was counted as the page's script failing

Behind two of those 72: `locator.screenshot: Timeout 15000ms exceeded` was classified
**ApplicationDefect at 70** — *"The page did not finish rendering, and JavaScript errors were
logged … the front end probably failed to render"* — and axe's refusal to scope to an element that
is not there was **ApplicationDefect at 60**. The execution's only console line was Chromium's:

> `Failed to load resource: the server responded with a status of 403 (Forbidden)`

That is the browser reporting a response — a network event, already counted as one — not the page's
script. The worker counted it as a console error, and both classifier rules that say "JavaScript
errors" fire on any count above zero. A missing favicon produces the same line on many
applications.

Measured across every stored run before fixing: **622** application-defect verdicts sat beside
console errors that were all this line, and about **22** of them — timeouts and non-assertion
failures on the bank and freight — were classified as the application's *because* of it.

Script errors are now counted without the browser's resource lines, in the worker and in the
control plane with one shared rule, and re-analysis **recounts from the stored lines** rather than
trusting the stored count, so an execution recorded before the fix reaches the verdict a fresh run
would. An uncaught exception stays a script error whatever its words say. **Six mutations, six
caught** across the two sides.

## Defect 170 — re-analysis on the rules could never change an answer

Found by the test for 169, which failed against a correct fix. Re-analysing a failure rebuilt the
evidence, re-ran the classifier and wrote a new analysis — and on the rules path left the
**failure's own category** as it was. That category is what reports and defect filing read. The
model path had always written it back; the rules path, which is the only path an installation with
no model provider has, never did. So re-analysis on an offline product produced a new opinion that
nothing downstream saw.

The rules path now writes the category and confidence back too. Caught by its own mutation.

## Defect 171 — the gap said "by its address" about a page discovery had clicked to

Named under 166 and then fixed, because a false sentence in a published gap is the same class as
163 and 164. Every page without a click path read *"Discovery reached this page by its address (a
listed route, the sitemap or the start page), not by clicking"*. The bank's `/password-reset` was
reached by clicking *Forgotten your password?* on the sign-in page; a page whose control shares its
name with another that leads elsewhere is clicked to as well, and 166 deliberately leaves those
without a path.

The service now reads the crawl's own transitions and the gap says which it was — typed, clicked
from the sign-in page (which a signed-in test cannot start on), or clicked by a control that could
not be told apart — each with the remedy that fits. Three cases, one mutation, caught.

## Defect 172 — a positional fallback clicked a different control, and an assertion passed on the wrong screen

One navigation test failed on *"Expected the URL to contain /payments/transfer but it was /payees"*,
which reads as the bank sending a customer to the wrong page. Replayed by hand in a real browser:

```
after "Make a payment"   /payments/transfer         payee select value ""
after "Continue"         /payments/transfer         h1 "Who are you paying?"   (still step one)
"Back" link present      0
/html/body/main/p[2]/a   "Manage payees"
```

The test meant to press *Back* on step two. It was still on step one, so the test id, the role and
the text all found nothing — and the last fallback, an XPath, matched what sits at that position on
step one: *Manage payees*. A css or xpath fallback names a place in the document, not a control,
and the resolver accepted whatever was there.

The sibling test was worse, because it **passed**. *"Payment — amount … is reached through 'Make a
payment' → 'Continue'"* confirms the heading *How much?* is shown; the heading's last fallback is
`html > body > main > h1`, which on step one is *Who are you paying?*. The assertion that the right
screen had been reached was satisfied by the wrong one.

Where a descriptor says what its control is called — a role's name, a text, a label — a positional
match now has to answer to that name, loosely enough that *Go back* still answers to *Back* so a
renamed control can be healed, and not loosely enough to take *Manage payees* for it. A descriptor
that names nothing keeps the positional match, because refusing there turns heals into failures with
no evidence the element is wrong.

**Five tests in a real browser, four mutations, four caught** — the fourth only after a fixture was
added: every refusing fixture also carried a `text` fallback, so ignoring role names entirely changed
nothing. A name stated only by role isolates it.

## Defect 173 — a click path pressed a form's submit without filling the form

The cause beneath 172. Discovery reaches step two of a wizard by filling step one and submitting it
(defect 129, 154); the click path recorded that as a hop — *press Continue* — and replayed the press
without the filling. The payee select is required and empty, so the press does nothing and every
later assertion is made on the screen before.

Every non-link control the bank's click paths used was a form's submit: `payee-next`, `amount-next`,
`fx-quote`, `search-submit`. A path now stops at such a hop and starts after it, opening that page by
its address; a page reached *only* by submitting gets a fourth reason in its gap — *"reached by
filling in and submitting a form … the form's own tests drive the flow to this page with its fields
filled"* — which is where the wizard prologue (defect 136) already does this properly.

## Defect 174 — a test that could not leave a field empty reported the application for accepting it

Found by reading the 74 failures left after 168 to 172. *Dispute a transaction: refuses a submission
without Transaction* failed with *"Expected the submission to be refused, but it was accepted"* and
was filed as an **application defect**. The transaction select has no empty option, so the browser
cannot leave it empty: the test "left it out", the browser sent the default transaction, and the
bank correctly accepted a dispute that named one. Two sibling tests — the error shown on the field,
and the error announced with it — failed looking for the field on the confirmation page the accepted
submission led to.

The same design published the gap that should have stopped all three: *"Transaction always has an
option selected, so leaving it empty cannot be tried in the browser."* The gap was computed by one
predicate and the tests by three loops that never asked it.

One predicate now — whether the browser lets a person leave the field empty at all — guards the gap
and all three loops. A select with an empty *Choose…* option is still tested by leaving it empty,
which is the paired case. **Four mutations, four caught**, one per loop and one on the predicate.

**172 and 173, proved live** on the next bank run: four pages — the transfer wizard's amount and
confirm steps, the international quote and the transaction search — now say they were *"reached by
filling in and submitting a form"*; no click path presses Continue, Get a quote or Search; and the
Back path opens step two by its address and **passes**, where before it clicked *Manage payees* and
failed. The test that confirmed *How much?* on step one's heading no longer exists. Same **12 of
34**, the same twelve, with **73** failures. The scorer now lists NB_D13 as "surfaced as a gap"
through the new gap's wording; gaps are not counted as detections, so that changes no headline.

## Defects 175 to 182 — what a first real user read wrong, and why it was the product's fault

The first run by somebody outside this project, against their own admin console, came back with
**110 failed and 6 defects**, and a report that read as a broken application. Read one failure at a
time, it was not one. Of the eight bugs filed, three were real (low contrast, three places), one was
real and filed twice (unlabelled switches), and **three were the product's own mistakes**. 87 of the
110 failures were one cause. Every fault below was in what the product said, not in what it tested,
and each made the application look worse than it is.

- **175 — the console dropped the reason a form was refused**: field errors never reached the screen.
- **176 — an ambiguous locator was filed as an application defect.** A Settings form whose fields
  carry no name, id or label got the same CSS path for every field, so 87 tests stopped at *"matched
  4 elements"*. That is the test failing to pick a field, never the application. The classifier now
  calls it a test problem before any other rule runs, and the form extractor gives every field and
  button a path that matches it alone, growing it upward until unique. The shallow fixture first
  written for it let a mutation through; a field nested seven levels deep caught it.
- **177 — signing in was tested against the sign-out endpoint.** The form designer took every write
  a page could make as the form's own, and the header carried a log-out link, so the sign-in form's
  request test asserted a request to `/logout`. A session-ending address is now only a form's own
  when the form is a sign-out form.
- **178 — "Live MonitorLive" was reported as a missing heading.** A heading with a badge run into it
  was read as one word; a landmark that reads as two words run together is no longer used.
- **179 — accessibility findings were blamed on the network and filed once per page visit.** A check
  that measures the rendered page has rendered, so a refused request elsewhere does not explain it;
  and the same rule on the same page from two tests is one bug.
- **180 — a test that cut the network was told the environment had failed.** An offline test fails
  when the application says nothing about being offline; that is an application finding.
- **181 — counts added failures the application did not cause to the ones it did.** The run list,
  run page, pass rate and HTML report now split *failed because of the application* from *could not
  run as written* and *the environment*, count distinct bugs, and leave tests that could not run out
  of the pass rate. The **6** beside Defects was the sidebar's workflow step number; it reads *Step 6*.
- **182 — the security page read 0 / 0 / 0 as clean when 5 of 32 checks had run**, and its gate
  sentence carried every untested check-and-address line as one paragraph. It now opens with one
  sentence (*"Not enough was tested to call this clean: only 5 of 32 checks ran"*), says *"of the 5
  checks that ran"* beside each zero, and groups untested lines by cause with what fixes each. On the
  access-control lab's latest scan the page went from 4,487px to 1,596px, no sideways scroll at 390px.

**Proved live on clinic-spa** (`--destructive`, as defect 81 requires): **4 of 4**, unchanged. Its 18
failures now read **9 the application, 4 test problems, 5 environment**, with **8 distinct bugs**,
where the run page used to say only *18 failed*.

Mutations across the round: **27 caught**, one only after its fixture was fixed. The pattern from 144
to 147 held again: the case that had to be chosen (a field deep enough, a finding at 55% confidence)
was the one I got wrong first.

## Defects 183 to 192 — the bank's security and business-logic misses, worked one at a time

The northwind bank read **12 of 34** going into this round. Every remaining miss was read against
`server.js` and put in one of three piles: a check that exists and was pointed wrongly, a
question nothing could ask, or something the target's own shape keeps out of reach. The first two
piles are below. Every new credit was checked against the finding behind it before being counted,
and every change was mutation-checked; **51 mutations, 51 caught**, four only after a fixture was
strengthened.

- **183 — a literal reference in an endpoint's address never got the object-level question.**
  `/api/statements/stmt-2001/download` names a statement and no account, so the declared-resource
  path substituted the owner's account into it and asked for an address that does not exist. Two
  parts: the attack surface now offers `authz.bola` to an authenticated safe-verb endpoint whose
  path carries a literal reference (`acc-1001`, `stmt-2001`, `loan-1-2`), and the worker takes
  ownership from the owner's own record the address was found on — exactly one identity's
  declared resource must be a whole path segment of that screen, or it abstains saying so. A body
  identical to the owner's now counts as the same record, where only a body naming the owner's
  resource did before. **NB_D17 detected**, and two undeclared ones with it: the bank's interest and
  statement screens serve any customer's account (verified: neither handler checks ownership).
- **184 — a form's hidden values were never recorded, so a confirmation step could not be written
  to.** The payment wizard's last step is a submit over hidden `payeeId`, `amount` and `reference`;
  the write checks sent the token and nothing else, and the bank refused every probe for a missing
  payee. The anti-forgery check read that refusal as the token being enforced. Hidden values are
  now recorded at discovery (masked, the token never), and `FormRequestShape` sends them. **NB_D25
  detected.**
- **185 — a card number was filed as missing encryption.** `CWE-311` is storage; a full card number
  in a response to the account holder is exposure, `CWE-200`, and the OWASP category moves with it.
  **NB_D29 detected.**
- **186 — a resubmission the page prevented never reached the server.** The rapid-repeat test
  pressed submit twice, the page's own script disabled the button, and the test reported
  inconclusive having asked the server nothing. The submission is now replayed through the
  browser's own request: a refusal passes, and a second reference of the same kind is a duplicate
  record. On the bank: *"answered with a new reference, NW100007, where the first answer carried
  NW100005"*. **NB_D13 is detected and the scorer still voids it**, because three other defects claim
  the same failure on the words "amount" and "steps"; it is verified by hand, like NB_D31.
- **187 — the injection and input checks sent a request no form sends.** Stored XSS and input
  validation posted `{ field: value }` as JSON with no token, so a server-rendered form refused
  every probe and the checks read refusal as safety. They now send the form's own body and token,
  try up to four fields, and record a stack trace in any answer as `CWE-209`. **NB_D30 detected**:
  *"A malformed value in 'amount' returns a stack trace"*. Two further faults surfaced behind it: a
  reflection ended the stored-XSS check before anything was read back, and the read-back only ever
  looked at the form's own page, where a payment reference is never shown — it is shown on the
  statement. A reflection is now recorded and the search continues across the signed-in screens,
  listings first, never a sign-out, with a marker that names the field so a hit is never credited
  to the next field tried. One assertion was **replaced**: it required no read after a reflection,
  which is the behaviour that hid NB_D27.
- **188 — a 202 was read as a field accepting anything.** Found live by the run that proved 187: the
  bank's reset form answers 202 *"if that username exists we have sent a link"* for every username,
  which is the safe design, and the newly reachable input check called it `CWE-20`. A 202 commits to
  nothing, so it no longer counts; the security lab's own reset, which is the reference shape,
  agrees.
- **189 — nothing could ask what a refused submission left behind.** NB_D15 debits the account and
  then refuses the payment, which answers exactly as refusing first does. Business rules gain
  `unchanged <figure> on <screen>`: the figure is read in a second tab before and after, a figure
  the screen does not show stops the rule before anything is sent, and a change has to reproduce —
  the same submission again, the same movement — because another test paying from the same account
  between two readings would otherwise be reported as this defect. **Proved live against a reset
  bank**: *"'clearedbalance' on /accounts/acc-1001 read £2450.00 before the submission and £2440.00
  after it"*, and the paired control, the same bank with the payee checked first, passes. In a full
  run it reports **not evaluated**, correctly: the security scan's own probes post non-numeric
  values to `/admin/adjust`, the bank stores NaN, and the account screen reads **£NaN** by the time
  the rule runs. The rule says the figure is not on the screen and lists what is.
- **190 — an owner's sentence wrapped onto a second line was cut off.** Both the API's reader and the
  worker's parser dropped an indented line after `means`, so the failure above first read *"leaves
  the account it —"*. Both now join it; an unindented stray line is still named as a mistake.
- **191 — "Also at 3 other addresses" printed twice** when a collapsed finding listed none of them.

- **192 — NB_D31's question stopped being asked, and nothing went red.** Found by checking the
  scorer's list against the runs rather than trusting it: the back-step failure that detected
  NB_D31 on 2026-12-09 appeared in none of the last three bank runs, and the test that asks it was
  no longer designed. A wizard step's carried answers are marked with a value the test typed, and
  only required free-text fields were marked. Defect 154 correctly stopped typing a word into the
  amount, which made the amount a `decimal`, and the payment wizard was left with no field to mark —
  so the designer published *"no field on the steps leading to this page can hold a value
  distinctive enough"* and moved on. Every wizard test stayed green because their fixture typed the
  amount as `text`, the shape the live bank stopped having. A required decimal now carries a small
  figure with unusual pence, inside the field's own bounds; two new tests use the live shape, two
  mutations caught.

**Still out of reach, named rather than guessed at:** NB_D20 is a JSON API no page links to, and
declaring the address would not be enough — the check substitutes each account's declared
reference, and the bank's accounts carry account references where the API takes a customer's.
NB_D02, NB_D03 and NB_D05 need figures the screens do not show. NB_D09 and NB_D34 need a sequence
of submissions, the second across two accounts. NB_D33's confirmation screen is linked from
nothing. NB_D32's dialog lives on that same unreached screen. And a screen printing `£NaN`, which
the bank now does, is a defect class no check in the product looks for yet.

## Defect 193 — a screen printing £NaN was a defect class nothing looked for

**Found by:** the full bank run for NB_D15. The scan's own probes post a non-numeric delta to
`/admin/adjust` (NB_D18's endpoint, which takes it), the balance is stored as `NaN`, and every
screen showing it prints **£NaN** — `/accounts/acc-1001` shows it twice. 841 tests ran over that
state and none failed for it. Calculation oracles look for a wrong figure, field checks look at
inputs, stated rules need a rule; a value that is not a figure at all passed through all three.

**Fix:** a new assertion, `assertNoBrokenValues`, asked of every page as a data-integrity test
(`page:…:no-broken-values`). It reads the rendered page's visible text and the values of
read-only controls, and reports `[object Object]`, `Invalid Date`, unfilled `{{ x }}` / `${x}`
placeholders, a currency sign or percent beside `NaN`/`undefined`/`null`/`Infinity`, a free-standing
`NaN`, and an element whose entire text is `NaN`, `undefined` or `Infinity`.

The narrowing is the part that had to be chosen. "undefined" and "infinity" are English words,
so inside prose they count only as an element's whole text or beside a currency or percent sign;
"null" counts only beside a currency sign, because a cell reading just "null" can be an honest
label; code, preformatted text, editable fields and hidden elements are not read; and a value has
to still be there a second later. It deliberately does **not** join the set of assertions for
which a refused call is a fact rather than an explanation (defect 158): an application whose
call was refused can print "undefined" *because* it was refused.

**Proved live** on the bank, `scratchpad` script driving the built oracle: reset bank, account
screen **passes**; one `POST /admin/adjust` with `delta=abc`; the same screen **fails** with
*"£NaN in dd[data-testid=cleared-balance] near "Cleared balance" (an amount that is not a
number); £NaN in dd[data-testid=available-balance]"*.

**Mutations: 11, 11 caught** — nine in the oracle (the settle re-read, the whole-text rule, the
code exclusion, the visibility check, read-only controls, the currency rule, `null` as a whole
value, the free-standing NaN pattern, de-duplication) and two in the designer (the category gate,
the step's action). The `null` mutation survived the first fixture set: nothing asserted that a
cell reading only "null" stays unreported, which is the acceptance case, again.

## Defects 194 to 197 — an API nobody links to, an echo read as a leak, a rule about a day, and a modal axe cannot see

**194 — a declared API had nowhere to go, and an account could own only one record.** NB_D20,
`/api/customers/{id}/payees` serving any customer's payees, is called by no screen, so discovery
never observed it and it was on no security surface; the object-level check that finds exactly
this was never asked of it. And even declared, it takes a *customer* reference while every
account was configured with one *account* reference. The knowledge box now takes
`api: <METHOD> <path>`, and `resourceId` may list several references separated by commas, the
first being the primary one everywhere a single reference is substituted. The BOLA check asks
with each and prefers a finding, then a clean pass. **Proved live: NB_D20 found**, run 6, CWE-639
on `/api/customers/{id}/payees`. 16 mutations, 16 caught; the one that survived the first
fixtures (a leak through one reference outranking a clean pass through another) needed a route
that guards one kind of record and not the other.

**195 — the first live NB_D20 finding was right for a reason that could be false.** It read
*"customer brandt … receives 200 with cus-1 in the body"*. The endpoint echoes the reference it
is asked about, so that sentence is true of a correctly restricted endpoint that hands the caller
their *own* payees under the echoed id — a false CWE-639 waiting for the first application built
that way. Two guards: an owner's answer holding nothing but the identifier is inconclusive (it is
also what the wrong *kind* of reference returns), and in a JSON body an identifier counts only
where at least half of the owner's other values came back with it. Identical bodies are now
described as identical. Found by reading the finding, not by a failing test. 9 mutations, 9
caught; the threshold survived until fixtures at one half and one quarter were added.

**196 — a limit on a day's total could not be stated.** NB_D09 needs a stated rule and the rule
language had no way to say it: every submission rule was one submission. `first` lines are sent
in order before the rule's own, each required to be accepted, which doubles as the control (the
account can pay, the amount alone is fine). An account that may not pay at all reads as not
evaluated, naming the first submission refused, rather than as a limit enforced. 6 mutations, 6
caught, in both parsers.

**197 — a modal nothing but the eye can tell is a modal.** NB_D32's confirmation dialog is a
fixed `<div>` over a backdrop with no role and no focus handling, and axe passes it because the
markup does not say what it is. The accessibility scan now finds such overlays and reports
`qanxt-modal-not-announced` and `qanxt-modal-focus-escapes`. Building it found a fault of its own:
an ignored rule was handed to axe, which refuses the *whole scan* for a rule it does not know, so
ignoring one of ours would have silently ended accessibility testing on that page. 8 mutations,
8 caught — **five only after the fixtures were rewritten**: a lone floating button has no
focusable descendants, a `<dialog>` shrinks to its content below the size floor, and a modal that
lets focus out only on the second Tab is the case the press count exists for. The bank's
confirmation screen is linked from nowhere, so its route is now in the bank's route list, an
ordinary setting.

**Run 6, the same day: 18 of 34 by the scorer, 21 by hand.** NB_D20 is new. The scorer lost NB_D26
and NB_D27 to its shared-evidence guard: the same three XSS findings as run 5, and both defects
now claim the reflected `reference` finding on the payment answer, where run 5's tie-break went
the other way. By hand that reflection *is* NB_D26 (the bank's own source marks the line), and the
stored finding on `/transactions` is NB_D27 on an address its ground truth does not name. The
ground truth is left as written.


**Run 7: 21 of 34 by the scorer, 23 by hand.** NB_D32 is found by the modal check on
`/payments/confirm`, and the scorer's tie-break went the other way again, crediting NB_D26 on the
nickname reflection on `/payees` and NB_D27 on the `reference` reflection. NB_D09 is detected and
not scored: the `DAILY_LIMIT_IS_A_TOTAL` test failed on the confirmation step with *"each
accepted, submitting … was accepted where the rule says it must be refused"*, and the scorer looks
for that defect among security findings, where a business-rule failure never appears. NB_D31 is
detected and voided as before. The small targets re-read 4 of 4 each on the same build, and every
broken-value test on them passed; no modal rule fired anywhere but the bank's confirmation step.

**198 — no check read a file through a parameter that names one.** Path traversal, OWASP A01 and
the commonest flaw in a document download, was absent from the catalogue. `injection.path` is now
offered wherever a query parameter is called something a file is passed under (`file`, `path`,
`template`, `download` and so on, the same list in the surface and the engine) and probes four
forms of `../`, including `....//` for a reader that strips the sequence once. A finding needs the
file's content, not a status: `/etc/passwd` read back as `root:x:0:0:` or `win.ini` as its
sections. Two cases decide it the other way — an answer to an ordinary value that already carries
the signature is inconclusive, and a refusal that merely mentions the document root is nothing.
That second fixture exists because the first set passed with the signature loosened to the word
`root`: every wrong answer in it was also in the baseline, so the baseline guard was what held.
Proved over real HTTP against a reader that joins the value to its folder (reported, CWE-22) and
its twin that refuses a path outside the folder (nothing). 15 mutations across engine, surface and
worker, 15 caught. Not yet measured on a lab target, because none of them has a file parameter.

**199 — nobody asked whether a stranger could change a record, and the read check's stranger was
sometimes the owner.** Two faults in OWASP API1, found together on the registry.

The write half: `authz.bola` on a PUT or PATCH address sent a GET, so the write itself was never
attempted by anyone but its owner, and a literal write address — discovery records the registry's
profile save as `PATCH /api/students/stu-1001`, because the form only ever sent it for one record
— was not offered the check at all, since the surface gave literal addresses the object-level
question only for safe verbs. Now: the owner writes a marker into one field and reads it back (the
control — the body is accepted and a change can be seen), the stranger writes a different marker,
the owner reads again, and the original value goes back last. The finding is the stranger's marker
in the owner's record, never a status. Measured live: *"student bako sent PATCH
/api/students/stu-1001 with 'programme' set to … and lecturer chen's record then read back with
that value"*. That is a real flaw in the registry the ground truth does not plant, verified in
its source (the handler checks the session and the token, never the owner), and it is not counted
in the 10 of 11.

The read half was a false statement inside a true detection. Lecturer chen and student ahmed both
declare `stu-1001` — a lecturer reads their student's record by design — and the second account
was chosen by position, so the registry's report read *"student ahmed can read a resource owned by
lecturer chen"* about ahmed's own record, four times. UR_D01 is real and was credited; the
evidence quoted for it was not. One helper now chooses the stranger for both halves: not declared
to own that record, not an administrator, a peer of the owner's role first. The same run now
reads *"student bako can read a resource owned by lecturer chen"*, which is true.

The field written is never the name an account signs in with while any other text field will do,
because changing it even briefly can lock the owner out of the rest of the scan. 24 mutations
across engine, surface and worker, 24 caught; three survived the first fixtures — a stranger's
write answered 200 and dropped, a non-peer listed before a peer, and an owner of two records —
each now a test. Registry before and after: **10 of 11**, unchanged.

**200 — no check asked whether an application takes its own address from the caller.** Behind a
proxy an application learns its host from `X-Forwarded-Host`, and one that trusts it from anybody
builds its redirects, canonical links and password-reset links on whatever host the caller names:
a shared cache then serves the poisoned page to everyone, and the emailed reset link points at the
attacker. `request.host-header` sends each page twice, once with the header forged to a host that
cannot resolve, and reports only when that host appears **inside an address** — the `Location`, an
`href`/`src`/`action`/`content`, or an absolute URL — in the second answer and nowhere in the first.
A page that prints the header back as text is not this, and a longer host containing the forged
one is a different host; both are tests. The emailed link itself is out of any scan's reach and
the finding says what it is evidence of, not that a reset was poisoned. Proved over HTTP against a
server that builds its redirect from the header (reported, with the forged `Location`) and its twin
that uses a configured name (nothing). 12 mutations across engine, surface and worker, 12 caught.
The three tests freezing which checks each page shape gets were updated to include it, which is
what that guard exists to make deliberate.

**201 — two passive questions nothing asked: a private page a shared cache may keep, and a
version number in a response header.** `passive.cache-control` is offered to every page that
requires a sign-in. It reads the page as the account and again with no session, and reports only
when the account's answer is a 200 the anonymous request does not get *and* `Cache-Control`
carries neither `no-store` nor `private` — `max-age` alone still lets a shared cache keep it. A
page served identically to anyone is not private and is not this question; that is a test.
`passive.version` reads `Server`, `X-Powered-By`, `X-AspNet-Version`, `X-AspNetMvc-Version` and
`X-Generator` and reports a value carrying a version number; a bare product name is not reported,
because it tells an attacker very little and reporting it would bury the cases that matter. 10
mutations across engine, surface and worker, 10 caught. Measured on the three small targets
(still **4 of 4** each): three cache findings, `/default.asp` on permits-legacy, `/search` on
token-api and `/` on the bank — none planted, all true, checked by hand: no lab server sets
`Cache-Control` at all, and `/default.asp` answers 200 to the clerk and 401 without credentials.
No version finding on any lab target or on the control plane's own API, which is right: none of
them sends a version.

**202 — no check asked whether signing in renews the session.** Session fixation: whoever can put
an identifier into a victim's browser before they sign in holds the session the victim signs in
to. `auth.session-fixation` records the cookies the sign-in page hands an anonymous visitor,
submits the application's own form carrying exactly those, finds an address that answers
differently signed in and anonymous, and asks that address with **only the pre-sign-in cookies
at their original values**. Matching the signed-in reading is the finding.

It is decided by what the old identifier does, not by whether a `Set-Cookie` came back, because
both readings of the header are wrong somewhere: an application can issue a new cookie and leave
the old one working — the same defect, looking fixed — and one can set nothing at sign-in because
its pre-sign-in cookie was never a session (an anti-forgery cookie), which is not the defect.
Both are tests. The control is a second visitor who never signed in, holding cookies of the same
names: a page that varies with merely holding a cookie produces the signed-in reading for them
too, and the check then says it cannot answer rather than reporting. A sign-in that did not take
and an application serving no sign-in form are both reported as not testable, never as safe.

The first full fixture found a fault in the check before any application did: the witness list
was capped at eight, the post-sign-in landing first, so an application that lands on a public
welcome page had `/dashboard` ninth and was never asked. It now shares the fourteen-address bound
the sign-out check already uses. 10 mutations across engine and surface, 10 caught; the
witness-comparison mutation survived the first fixture set, because every fixture landed on the
witness, and the public-landing fixture is what catches it. Driven against a real HTTP server per
shape: kept identifier → finding; renewed and retired → ok; renewed with the old one still valid →
finding; anti-forgery cookie only → ok; no cookie → ok; cookie-varying page → not testable.

**203 — a sign-in form that submits by GET passed clean.** `passive.pii-in-url` reads every form
a page declares and reports one that will put personal data into the address by GET, including
the form that declares no method at all. A password field was not in its list, because a
password is not personal data in the sense the name list means, and nothing else read a form's
method — so a sign-in form writing every password into the access log, the proxy log, the history
and the next page's Referer was the one GET form the check could not see. It is now reported as
`CredentialsInUrl`, `CWE-598`, with the affected data as credentials rather than personal data,
and instead of the personal-data finding rather than beside it. The field has to be typed as a
password: `password_hint` as text is not one, which is a test. 5 mutations, 5 caught; one of my
assertions named a severity field that does not exist and failed for that reason first.

**204 — nothing asked whether a page runs another site's code unpinned.** A `<script src>` on a
CDN hands that CDN, and whoever compromises it or the account that publishes to it, the ability
to run anything in the application's pages with the user's session. `integrity="sha384-…"` is the
browser's check that the file is the one the page was written against. `passive.sri` reads the
markup every page already serves and reports each script and stylesheet loaded from **another
site** with no integrity hash, `CWE-829`, one finding per resource with the resource as its
subject, so a script on every page is one fact and not a row per page (defect 86). The owner's
own CDN under the same registrable domain is not a third party — `static.example.co.uk` for
`app.example.co.uk` — and a different site sharing only the public suffix is; both are tests, and
the suffix rule is the mutation that would otherwise have passed. An empty `integrity` is not a
hash. An error page is not evaluated, and the fixture that proves it had to be rewritten: the
first one had no markup, so it failed the guard twice over and the status mutation passed.
10 mutations across engine and surface, 10 caught. No lab target loads third-party code, so it is
proved over HTTP against a scratch page and its pinned twin: the unpinned page reports one, the
pinned one reports nothing.

**205 — the misconfiguration check knew four files, and none of the ones a tester tries first.**
`passive.misconfiguration` probed `/debug`, `/files`, `/app.js.map` and `/.env`. A person checking
an application by hand reaches for the repository, the database dump and the framework's own
diagnostics before any of those, and nothing asked. Nine probes were added, each decided on its
**content** so the control-first design of defect 159 carries over: `/.git/HEAD` must be exactly a
ref line or a commit (`CWE-527`); `/backup.sql` and `/dump.sql` must carry both `CREATE TABLE`
and `INSERT INTO` (`CWE-530`), so documentation that mentions SQL is not a dump; `/phpinfo.php`
and `/server-status` must carry their own titles (`CWE-200`); Spring's `/actuator/env` must be
JSON listing `propertySources` (`CWE-215`); `/.DS_Store` must start with its own magic bytes;
and `/uploads/` and `/backup/` must be a server's index page (`CWE-548`). A single-page
application answering its shell to all thirteen reports none and says it cannot answer — the
whole reason 159 exists. 7 mutations, 7 caught; two survived the first fixtures, because no test
gave the actuator JSON that was not an environment listing, or gave phpinfo an ordinary 200 page
on an application whose control answers 404. The test that freezes the probe list was updated to
include the nine, which is what it is there to make deliberate. Live against all five running lab
targets and the control plane's own API: no finding anywhere, clinic-spa abstaining as a
catch-all.

**206 — nothing asked whether a password leaves the page unencrypted.** `passive.cleartext` reads
every page's markup for a form carrying a password field and reports one that submits it to a
plain-HTTP address, `CWE-319`: a sign-in page served over HTTP, and the worse case, an HTTPS page
whose form posts to HTTP, which shows a secure page in the address bar while the password leaves
it in clear. Both shapes are tests, as is the reverse — an HTTP page posting to HTTPS is not this
question. An address on this machine is exempt, because loopback traffic never crosses a network;
that is a test too, including `127example.com` not being loopback, and it is why the lab targets,
all on 127.0.0.1, cannot show this live and report nothing. TRACE was considered for the same
batch and not built: `fetch` refuses to send it, and a check that cannot send its request would
abstain on every application while reading as coverage. 8 mutations across engine and surface,
8 caught; the status guard survived until a fixture carried a sign-in form on a 401 page.

**207 — the scorer's choice of finding depended on the order the scan listed them.** The bank's
run 9 read **19 of 34** against run 8's 21, and the two lost were NB_D26 and NB_D27 — with both
findings present in the scan, unchanged: the nickname reflected on `/payees` and the reference
reflected on `/payments/transfer`. NB_D26's routes include `/payments/transfer`, so it matches
both, and `strong[0]` took whichever the scan listed first. In run 8 that was the nickname; in run
9 it was the reference, which NB_D27 also rests on, and the shared-evidence guard of defect 105
correctly voided both. Same product, same findings, two detections lost to ordering. A defect
with a choice now takes the finding the fewest other defects need, so it collides only when it
has nothing else; two defects with one finding between them are still both voided, and that test
is unchanged and still passes. The new test runs both orders. Reverting the choice fails it.
**Not yet confirmed by a run**: the scorer reads its evidence live from the database, so run 9
cannot be re-scored after the fact, and by the rule above it would read 21 — with NB_D27 still
credited on the reflection rather than the stored finding on `/transactions`, the caveat already
recorded for it. This is a correction to the measurement, in the direction that improves the
score, which is exactly the direction this file says to distrust; it is recorded with the run
that would have caught it if it were wrong.

**208 — nothing asked whether changing a password needs the old one.** A change-password form
that does not ask for the current password turns a borrowed session — an unlocked machine, a
stolen cookie, a request that rides it — into a stolen account: set a password the owner does not
know and keep the account after the session ends. `passive.password-change` is offered to pages
behind a sign-in that carry a password field, reads the form as the account, and reports one that
sets a new password with no current-password field, `CWE-620`. A field says what it is for in its
name, id or autocomplete token, and the token wins whatever the field is called — both are tests.
Nothing is submitted. The control is the same address with no session: a registration or
reset-confirmation form also sets a password with no current one, correctly, and a visitor is
shown it; then it is not this question. Reported at `likely`, because an application can
re-authenticate in a second step the markup cannot show. 8 mutations across engine and surface,
8 caught. The whole-catalogue guard of defects 126 and 143 failed the moment the check was wired:
no fixture surface had a signed-in page with a password field, so the check read as unreachable.
That was a missing fixture rather than a missing surface, which is exactly the ambiguity that
guard's comment warns about, and the fixture was added. No lab target has a change-password
screen, so it is proved over HTTP against a scratch server and its twin that asks for the current
password: one finding, and none.

**204, continued — the check abstained on an application that answers its question.** The first
bank run with `passive.sri` deployed listed it under *did not execute*. Nothing was broken: the
bank serves plain HTML with no script or stylesheet tag on any page, and the check abstained
wherever there was no tag to read, so it abstained everywhere. A page that loads nobody's code has
answered "does it run another site's code unpinned?" — the answer is no — and a scan summary
listing the check as unexecuted reads as a fault. A rendered page with no tags is now clean with
that stated; a page that did not render still abstains. Found by reading the scan's own summary
line, not by any test.

**209 — nothing asked whether a destination parameter can split the response.** The value an
application copies into `Location` is the one a line break can turn into a header of the caller's
choosing: a `Set-Cookie` that fixes a victim's session, or a body a shared cache stores for
everyone. `request.header-injection` is offered wherever `request.redirect` is, sends the
parameter with a carriage return and line feed and then a bare line feed, each followed by a
header named `x-qanxt-injected` carrying a random marker, and reports `CWE-113` only when that
header comes back with that marker. Tested against real sockets, because Node's own server refuses
a header value with a line break — correctly, and the reason the flawed server in the test writes
its response by hand, the way a legacy application does. Four shapes: splits on either (finding on
the first attempt), refuses a carriage return but passes a line feed (finding on the second), a
framework that refuses both (clean), and an application that copies the tail of any value into
that header anyway (not testable, which only the control can tell). 6 mutations across engine and
surface, 6 caught; two survived the first fixtures — the always-sends case asserted only "no
findings", which an abstention also satisfies, and nothing gave the control a case to decide.

**210 — nothing tried a default password.** The first thing a person testing an application by
hand does at a sign-in screen is type `admin`/`admin`, and nothing in the product did.
`auth.default-credentials` is offered to sign-in surfaces and tries three pairs — `admin`/`admin`,
`admin`/`password`, `administrator`/`administrator` — and no more, because every failed attempt
counts towards a lockout on the account it names. It never tries a name the owner configured,
whether or not that account signed in this run (the worker now carries the configured list for
that reason; the signed-in map alone would have missed a failed one), and its attempts are not
marked as the configured sign-in, so a production scope refuses all of them — a test.

Decided by the session, not by the answer. A wrong password for the same name is the control;
a pair counts only when the session it hands back reads a page differently from an anonymous
request and from whatever the failed sign-in handed back. The first version also required the
pair's *answer* to differ from the wrong password's, and working through why its mutation
survived showed that rule was wrong rather than redundant: an application that redirects every
attempt to the same place but hands a working session only to the right password answers
identically and is still letting the default in. That shape is now a test that finds it. The
others: a cookie for every attempt (nothing), a session handed to a wrong password (nothing —
worse, and not this defect), a lockout page that sets a marker cookie (nothing, which only the
anonymous comparison decides).

Run against the five labs it found a sixth fault before shipping: on token-api, with no declared
sign-in, every attempt went to a guessed address and answered 404, and the check said "no default
pair signed in" — defect 109's shape exactly, a check reading its own wrong address as the
application's answer. A sign-in answering 404 or 405 is now not testable, never clean. 8
mutations across engine and surface, 8 caught. No lab has an account on a default password: all
five read clean or, for token-api, not testable.

**207, continued — the correction inflated the score, and was replaced.** Run 10 read **26 of 34**
by the scorer, seven more than run 9 with the same evidence for most of them. Checked one credit
at a time against the finding behind it, five were new and two were false: **NB_D14** (concurrent
transfers overdrawing an account) credited on *"fits a mobile screen (390x844)… can be scrolled
sideways by 313px"*, matched on its route and the one generic keyword `check`; and **NB_D12** (a
required field enforced only in the browser) credited on the duplicate-submission failure that is
NB_D13's evidence. Choosing the finding *fewest other defects need* let a defect step off a
contested finding onto any other weak one, and the shared-evidence guard had been the only thing
holding those weak route-and-one-word matches back. That is the direction the record warns about,
and nothing went red.

The rule now: a defect moves off its first-listed match only to strictly **better-worded**
evidence, more of its own keywords; between equal matches the first listed stands, and so does the
guard's verdict on it. It settles the order dependence 207 was written for where the wording
distinguishes the findings, and refuses to where it does not. The test written beside 207 asserted
the inflating behaviour with one keyword on each side, so it was replaced rather than relaxed: one
test for the best-worded choice in both orders, one for the sideways step (fails under both the old
and the first-corrected rule), one for the tie. Three mutations, three caught.

Re-scored from the saved runs, no new measurement: **run 9 and run 10 both read 19 of 34**, every
credit checked. **By hand run 10 is 25 of 34**: the 19, plus NB_D10 (the negative amount rule
failed), NB_D11 (10.129 accepted), NB_D31 (the back-step drops the amount), NB_D09 (a third £700
accepted against the £2,000 daily limit), NB_D26 (the nickname reflected on `/payees`) and NB_D27
(the reference stored raw on `/transactions`). Each of those six is voided by the guard because
another defect's keyword list also matches its finding, the class freight's thirteen are in. The
keyword lists stay as written.

**211 — a session value carried in a link.** A session identifier in an address is written to
history, to server and proxy logs and to the `Referer` sent to every third party the page loads.
`passive.session-in-url` reads each authenticated page as the signed-in account and looks for the
value of that account's own cookies (twelve characters or longer, so a short flag cannot match a
word) inside an `href`, `src` or `action`, decoded first, and for the `;jsessionid=` path parameter.
The value is never echoed: the finding names the cookie and shows the address with the value
replaced by `<session>`, CWE-598, one subject per cookie so forty pages carrying one link are one
fact. Offered to authenticated pages only; an anonymous page has no session to leak. 8 tests; 6
mutations across engine and surface, 6 caught, one only after a fixture with a value that changes
when percent-encoded — a hex value encodes to itself, so the decode step was untested. No lab puts a
session in an address, and all five read clean.

**212 — nothing asked a GraphQL endpoint for its schema.** Introspection is on by default in most
GraphQL servers and hands anyone the whole API, mutations no screen calls included; it is the first
thing a person testing one by hand asks. `api.graphql-introspection` sends a read-only
introspection query to `/graphql` and `/api/graphql`, once per application from the root like the
file probes, by GET first (passive) and by POST only where the scope authorises writes, because the
scope guard raises every POST to a write whatever it carries. Anonymous first; where that is
refused, as the signed-in account, and a schema shown only to accounts says so and scores lower.
Decided on content: the answer must be JSON carrying `data.__schema` with a list of types.

Running it against the five labs before shipping found two faults of mine in it, both the shape of
defect 109. **permits-legacy answers 401 to every address**, and the first version read that as
"answered, no schema" — clean. And a port with nothing listening (status 0) read as answered too.
Each address is now classified — answered, absent (404), refused by verb (405, with the POST
refused by the scope), behind a sign-in (401/403), or unreached — and only answered or absent
settles anything; the rest is not testable, with the reason per address. One test I had written
asserted "clean" for a schema behind a sign-in with no account to ask as; it asserted the fault and
was replaced. The status guard on reading a schema was also removed rather than tested: it
contradicted the check's own rule, and a schema in a body is served whatever the status says.

On the labs: token-api, registry and the bank read clean on 404; clinic-spa clean on a shell that is
not a schema; permits-legacy not testable behind its sign-in when asked anonymously. No lab serves
GraphQL, so the finding is proved only against real servers in the tests: schema to anyone,
introspection disabled, a shell everywhere, POST-only with and without writes authorised, a schema
only for accounts. 16 mutations — 14 in the engine, the surface offer, the worker runner — all
caught, two only after fixtures for a server refusing both verbs and one missing by GET but
answering by POST.

**213 — the cookie check asked what a session cookie lacks and never where it goes or how long it
lives.** Two things a tester reads off a `Set-Cookie` line at a glance. A `Domain` naming a parent
of the host that set it sends the session to every sibling host under that parent, so the least
trusted of them holds it (CWE-1275, likely). And a session cookie the ordinary sign-in keeps for
more than thirty days signs in whoever uses the browser next (CWE-613, likely). Both are judged
inside `passive.cookies`, on the same responses and the same session-name rule, so nothing new is
wired. Not reported: a `Domain` equal to the host, in any case, with or without the leading dot; a
domain that is not a parent at all (the browser discards it); a cookie that ends with the browser;
thirty days exactly; and the "remember me" branch, which exists to persist. `Max-Age` wins over
`Expires`, as in the browser. 7 tests, 9 mutations, 9 caught. No lab sets either — freight's
remember-me cookie is exactly thirty days and on the remember branch — so the labs cannot read
differently.

**214 — a secret in the bundle a clean page loads was invisible.** `passive.sensitive-data` read
the page and nothing it loaded, while a key put into front-end code ends up in the bundle, and the
page around it is clean. It now fetches up to five scripts the page loads from its own host and
reads them for formats one provider issues each — AWS access key, GitHub token, Slack token, Stripe
secret key — and a private key **with its body**. Each is one fact per script, whichever page
loaded it.

The list is stricter than the page's on purpose, and the tests are mostly the shapes that must not
match: library code carries the bare `BEGIN PRIVATE KEY` header as a parser constant, documents
`http://user:pass@host`, ships public client keys that are JWTs by design, and names functions
`sk_…`. So the connection-string, JWT and generic `sk_` patterns are not asked of scripts. AWS's
own documentation key (`…EXAMPLE`) is benign everywhere. An HTML shell answering a script address
is the page again, not a script. AWS, GitHub and Slack formats were added to the page's patterns
as well. 8 tests; 11 mutations, 11 caught. Run against the five labs' roots it read clinic-spa's
5 KB bundle and found nothing, and the first live run is also where a fault in the observations
showed: a script read cleanly left no record, so "read and clean" and "never read" were the same
output. Each read is recorded now.

**215 — the cross-origin check tried one origin, and the allowlist bugs testers find are not
that one.** `passive.cors` sent an arbitrary foreign origin and reported it reflected with
credentials. An application with an allowlist refuses that origin and passes, while the three ways
an allowlist is commonly wrong went unasked: trusting `null` (which a sandboxed frame lets any page
send), matching the application's name at the start (`host.attacker`) and at the end
(`attackerhost`). Where the first answer shows an allowlist at work, those three are now sent too,
each a passive GET, and any trusted with credentials is a finding with its own subject and its own
remediation. Not asked further: an application with no cross-origin headers, and a public API that
reflects everything without credentials.

**The check had no tests at all.** Eight now, against a real server with each allowlist shape; 9
mutations, 9 caught, one only after the public-API case asserted that it is not probed further.
No lab answers cross-origin requests except the security lab's headers application, whose
corrected twin answers one fixed origin to every probe.

**216 — enumeration was asked of the sign-in and not of the reset form.** "No account is registered
to that address" on a forgotten-password page confirms which accounts exist without a single sign-in
attempt and without tripping a lockout, and it is the more common of the two leaks. `auth.enumeration`
compared two failed sign-ins only. `auth.reset-enumeration` submits the application's own reset form
(or, where there is none, the conventional JSON address — both, per defect 161) twice for a configured
account and twice for one that cannot exist. **Each pair is the other's control**: a finding needs both
pairs to agree with themselves and disagree with each other, so per-request content cannot read as the
account. The answers are compared with the name masked, markup and scripts dropped, long random words
and every number removed.

Run against the five labs before shipping, it was wrong in three ways and every one was the shape this
record keeps finding. **clinic-spa answered its HTML shell to the guessed reset address**, and both
accounts getting the same shell read as "the same answer — clean". **permits-legacy's 401 wall** read
the same way. And the registry and the bank both print a sequential reference (`reset-5`, then
`reset-6`) with every reset, so the known account's two answers differed and both read as not testable,
where the question was perfectly answerable once numbers were masked. Now: 404, 405, 401 or 403 to the
known account, or a page rather than an API answer at the guessed address, is not testable with the
reason; the registry and the bank read clean (one answer for everyone, which is true of both); token-api,
clinic-spa and permits-legacy say why they cannot be asked. 12 tests; 13 mutations across engine and
surface, 13 caught, four only after fixtures that only one guard decides — noise in one account's
answers only, a per-request value in an inline script, a printed request reference, a found form whose
submission meets a 403.

**217 to 220 — four WSTG tests that were mapped as gaps, built as extensions of checks that exist.**
The WSTG map (defect-free bookkeeping, `packages/security-engine/wstg/coverage-map.json`) named 14
gaps; these four were closest to existing checks and are now covered.

- **217, WSTG-CONF-08.** `passive.misconfiguration` gained `/crossdomain.xml` and
  `/clientaccesspolicy.xml`. Decided on content: the file must be a policy (its root element) and
  must trust `*`. A policy naming a partner, a page quoting the wildcard in prose, and a page
  carrying the element outside a policy are not findings.
- **218, WSTG-INFO-03.** robots.txt is read and up to ten literal disallowed paths fetched; a path is
  reported only when what it serves passes the same content test as the probes (listing, dump, env
  file, repository HEAD). Being listed is not a finding. A robots.txt address answering a web page is
  not read for rules, which matters on every SPA. The frozen probe-list test was updated on purpose
  — adding a probe is a decision and that test is where it shows — and the SPA test's probe count
  moved from 13 to 15 with it.
- **219, WSTG-INFO-05.** `passive.sensitive-data` reads HTML comments for a credential assignment or a
  private address (CWE-615). Placeholders are not credentials; one fact per value across pages,
  fingerprinted by hash so the value never reaches the report or the subject. A confidence branch I
  first wrote (higher for credentials) was unobservable — `confidenceFrom` gives Low either way — and
  was removed rather than kept as a guard that does nothing.
- **220, WSTG-CRYP-03.** `passive.cleartext` asked only whether a password form posts in clear. On an
  HTTPS page it now also reports a script, frame, stylesheet, plugin or plain form loaded over HTTP
  (CWE-319, `MixedContent`); a password form is still one finding, not two. An HTTPS page with none
  of it and no password field now reads as a pass rather than not evaluated, because the question it
  is asked has an answer there; an HTTP page with no password field stays not evaluated.

30 + 9 + 18 tests; mutations 9/9, 7/7 and 8/8 caught after one fixture each for three survivors (a
comment written with `#` directly after the path, a wildcard element outside a policy, a robots.txt
answered with markup, and mixed content beside a password form posting in clear). The labs are all on
127.0.0.1 and serve none of these files, so none of the four changes a lab figure; that is checked by
the live run, not assumed.

**221 — WSTG-CONF-03/04, backup copies of pages: a new check, `passive.backup-files`.** Offered only
to a page under a file name (`/login.php`, `/Default.aspx`): a route has no copy name to guess, and
asking `/login.bak` of every route would be 5 requests a page for a question with no answer. Five
names per page plus the page itself and one control. A copy is a finding only when it carries
server-side source (PHP, ASP/JSP, Razor, ColdFusion, `connectionStrings`, a script's `#!`) the served
page does not, or a `.zip` is a real archive. A catch-all answering source to every address is the
control's answer, not a copy; a page that already shows its source is a different defect; an error
page quoting source is not a served copy. 12 tests on a real server; 8 mutations, 8 caught after two
fixtures (a 404 whose body is source, and an ASP page whose only marker is `<%@`). The surface guard
`WhichSurfacesEachCheckReachesTests` failed on the first build because no page it builds has a file
name; a page under one was added to its reachable set rather than the check to its unreachable list,
because a page does reach it.

**222 — WSTG-SESS-01, predictable session identifiers: `auth.session-predictable`.** Nothing asked
whether a session identifier could be guessed; `auth.reset-predictable` asks it of reset references
only, and by design reports a counter and says nothing about entropy. The new check takes six values
of one session-named cookie (anti-forgery, consent, locale and theme cookies excluded by name) from
separate anonymous visits to the sign-in page, or from six sign-ins through the application's own
form where nothing is issued before sign-in. A counter (one prefix, a number rising by up to a
million per issue, which covers a millisecond clock) is CWE-340; equal-length values whose varying
positions carry under 48 estimated bits is CWE-330. The line is lower than OWASP's 64 because six
samples undercount the alphabet. A varying signature passes, which is right. Values are compared in
memory only; the description gives shape, never value, and `set-cookie` was confirmed to be in the
evidence redaction list before the exchanges were attached rather than assumed. 10 tests on a real
server; 9 mutations, 9 caught after one fixture (a cookie set on only some visits, which must not be
taken for the session). One of my fixtures was wrong on first run (`x9` among three-character values:
unequal lengths are deliberately not judged), and the mutation pass run against that red suite was
discarded and repeated once the suite was green, because a mutation caught by an already failing test
is caught by nothing. The worker runner first called the check with no account configured; the dispatch
guard caught it, and it now says what it needs, like `auth.session-fixation` beside it.

**223 — WSTG-INPV-08, server-side includes, asked with the template markers.** SSI has no
arithmetic, so the marker is assembled by the server: one variable is set to `QANXT`, a second to
`${qanxta}_SSI_7`, and the second echoed. `QANXT_SSI_7` is never in the input in one piece, so no
reflection, raw or escaped, can produce it; a test asserts that property of the probe itself. Three
existing template tests were changed on purpose, and the change is the decision rather than a way to
green: their scripted stub refuses any request it was not told about, which is how the new probe
showed up. Two gained the SSI answer. The third — a page that already contains 49 — keeps its verdict,
**not evaluated**, because the arithmetic question was not asked; its assertion that one request is
sent became "no arithmetic probe is sent", since the SSI marker does not use 49 and is still asked.
A version of the change that returned *pass* there, because the SSI probe came back clean, was written
and replaced before it ran: one question answering clean is not an answer to the other. 6 mutations,
6 caught.

**224 — WSTG-INPV-06/09, LDAP and XPath injection: `injection.ldap-xpath`.** Offered wherever command
injection is. Two probes: a closing parenthesis with no opening one, and a stray quote; a finding is
the library's own parse error (JNDI, `System.DirectoryServices`, PHP `ldap_search()`, ldap3; JAXP,
`System.Xml.XPath`, PHP `SimpleXMLElement::xpath()`, libxml2, lxml) after the probe and not after a
plain value. The first probe I wrote was `)(`, and the flawed fixture balanced it — `(cn=qanxt)()` has
as many opens as closes — so the fixture only failed because real libraries reject an empty `()`. A
single `)` is unbalanced in every filter. 7 tests on real servers, each flaw against its escaped twin,
plus an SQL error that must not be claimed and an XPath engine that also fails on `)`, which must stay
XPath — the fixture added for the one surviving mutation of five.

**225 — WSTG-INPV-07, XML entities: `injection.xml`, the precondition and not the attack.** Asking
an external entity is asking the server to read a file or call an address, which this product does
not do to an application it is checking. What it asks instead is whether the parser expands an
entity the request declares: `<!ENTITY qanxtx "QANXT">` and `&qanxtx;_XXE_5` in each field, so
`QANXT_XXE_5` is written only by a parser that expanded it. Reported at CWE confidence *likely*,
because DTD processing on is the precondition for XXE and not proof that external entities resolve;
the finding says so. A plain XML document is the control: refused (415, 400, any 4xx) or not echoed
means not testable. Offered to every endpoint that takes a body, because frameworks choose the parser
from the Content-Type the caller sends rather than from what the form sent. 9 tests on real servers
(expanding, DOCTYPE refused, reference echoed unexpanded, whole document echoed escaped, XML refused,
nothing echoed, writes not authorised). 5 mutations, 4 caught after one fixture (a server echoing the
whole document, declaration included, which carries `QANXT` without expanding anything). The fifth,
declaring the requests passive, is equivalent: the scope guard raises every mutating method to
state-changing whatever the check declares (`scope-guard.mjs:138`), which the writes-not-authorised
test shows by sending nothing.

**226 — WSTG-CRYP-01, transport: `passive.tls`.** Nothing read the handshake; HSTS was the only
transport question asked, and it is a header. The new check completes one ordinary handshake and two
that offer only TLS 1.0 and only TLS 1.1, each authorised by the same scope guard as an HTTP request
and counted in the same totals (`authorize` then `record`, the engine's existing path for work it does
not issue over HTTP). The certificate is judged on its own fields: expiry either way, the host name by
Node's `checkServerIdentity`, and the trust store's verdict only when it is about the chain, so an
expired certificate is one finding rather than two. Two things it says rather than guesses: an
application on plain HTTP is not asked, and a worker whose TLS library cannot offer TLS 1.0 says so
instead of calling the server modern. 9 tests, real TLS servers with certificates generated by
`openssl` at test time (a good one, one naming another host, one self-signed, one accepting TLS 1.0);
the CLI here cannot backdate a certificate, so expiry is tested on the judgement directly. One of my
fixtures was wrong (`*.example` over `app.example`: Node, like browsers, refuses a wildcard over two
labels). 10 mutations; one survivor needed a fixture (a path settling on TLS 1.2 whatever is offered,
which must not be counted as the old protocol), and one confidence branch was unobservable and was
removed, as in 219.

**227 — WSTG-CLNT-12, browser storage: `passive.browser-storage`.** The cookie checks read a
session's flags and nothing looked where single-page applications most often keep theirs. The check
signs in through the application's own form using the product's `performLogin` — the sign-in every
other browser run uses — in a **browser context of its own**, because the scan's shared context is
the one `xss.dom` assumes is anonymous; a test opens the shared context after the check and asserts
the token is not there. It compares both stores before and after sign-in, so an analytics identifier
written on page load is never the session, and reports a JWT anywhere, or a token-shaped value of 16+
characters under a credential-named key, including a leaf inside a JSON value, named by its path
(`auth.tokens.refresh`). 7 tests in a real Chromium; 6 mutations, 6 caught after one fixture (a long
value under an ordinary name). Writing it found a gap in the engine's type declarations: `authorize`
has always accepted `isAuthentication`, which the production scope rung needs to tell a sign-in from a
write, and the declaration did not list it, so a TypeScript caller could not say it was signing in.

**228 — WSTG-CLNT-10, WebSockets: `request.websocket-origin`.** The last WSTG gap, and the one the
product could not see at all: discovery records no socket, and the scanner's `fetch` cannot send an
upgrade. So the check finds sockets where the application names them — its root page and the scripts
that page loads (`new WebSocket("...")`, `ws://`, `wss://`, on its own host only; an address built at
run time is not guessed) — and five conventional paths, and makes the handshake with `node:http`
through `authorize` and `record`, as the TLS check does. Three handshakes decide it, and the middle
one is the control that keeps it honest: a socket that opens **without** the session is public, and a
foreign page opening it gains nothing, so only a socket that needs the session *and* accepts a foreign
origin is reported. 8 tests against a real upgrading server and its twin that checks `Origin`;
8 mutations, 8 caught. One of my assertions counted every handshake, and the check rightly carries on
to the other candidates after a finding; it now counts the handshakes to the socket under test.

**The WSTG map now reads 101 tests: 73 covered, 0 gaps, 28 manual**, each manual entry with a reason
the guard test requires to be at least a sentence. 217 to 228 closed the 14 gaps.

**229 — a 404 and an application shell read as a clean parameter, in three injection checks.** Found
by running 217 to 228 against the five labs with the engine alone, which is the measurement that
found it and not the suite. Every lab but token-api answers `/search` with something other than a
search, and command injection, LDAP/XPath injection and template/SSI injection each reported the
parameter **OK**: permits-legacy, registry-records and northwind-bank answered 404, and clinic-spa
answered 200 with its client-rendered shell, as it does for every address. No signature from
something that never read the value is the shape of defect 109, the fifth time.

Two halves, both asked only on the clean branch, so a signature that does appear is still a finding
whatever the baseline said (a fixture asserts a 404-baseline route that passes its value to a shell
first is still CWE-78). `unansweredBaseline` reads the plain value's status: no response, 404/405/410
(nothing there), 401/403 (refused to this caller). And a **control**, one request to an address that
cannot exist: when it returns the same status and the same body as the plain value, the address is a
catch-all and the clean answer is about the shell. Two paired fixtures keep the control from
over-firing: a search page that ignores its value but differs from a missing address stays clean, and
so does a real route whose 200 page is byte-identical to the site's 404 page. Path traversal is
deliberately not asked either question, because a file reader answering 404 for a file that does not
exist is the baseline it is built around; a fixture asserts it still finds `/etc/passwd` there.

Live, engine only: token-api, whose `/search` is real (TA_D02), still reads clean; the other four
read not testable, each with its reason. 18 tests in the new file. **21 mutations, all caught on a
green suite**: a first run of six was discarded because one suite was already red, and two survivors
of the second run were code with no observable effect (the template check's early 404 branch, which
`cleanOr` covers, and an empty-body guard), both deleted rather than tested. Two existing tests were
changed deliberately, not to make them pass: the scripted stub in `checks-injection.test.mjs` answers
the new `control` request with a 404 unless a test scripts it, and the LDAP query-string test's list
of values sent now includes the control's empty one, stated in a comment.

**230 — a third rule shape: the rows of a table, and across them.** Freight's FP_D07 had been
recorded since 2026-11-26 as needing "a rule language over a table's rows and across them", and
none existed. A rate card says something no single figure carries: a weight on a band boundary is
charged at the upper band's rate. `each row of <table>` (by test id, caption or id) asks a rule once
per row; `row.`, `next.` and `previous.` name cells by column heading; and `open` puts a row's own
cell to another screen of the same application (`/carriers/{id}/quote?weight={row.To (kg)}`) and
compares what comes back with the next row. Read-only: a table rule cannot submit, and `open` is
refused unless it is a path on the application, including a protocol-relative `//host`, which
starts with `/` and leaves it. A row cell and a screen figure never share a lookup key, so a screen
showing "Next rate per kg" cannot answer for `next.ratePerKg`. Two tables answering to one name is
refused rather than one picked. One broken row fails; one row that could not be asked keeps the
rule from passing, and zero askable rows is not a pass.

27 worker tests (a real rate card and quote in Chromium, switchable between the stated boundary and
the defect, plus a rule across one table's own rows against a card with a gap) and one
control-plane test that the rule reader keeps the `each` and `open` lines, without which every
designed test would carry a rule the worker refuses. **16 mutations, 16 caught on a green suite**,
three only after fixtures written for them: rows that held beside a row that could not be asked, a
table with no askable row, and a missing cell named as a cell.

**Live, it found that FP_D07 as planted is not a defect against its own card.** The card says the
boundary belongs to the upper band, and with the fault on the code (`>= from && < to`) puts 50 kg
in the 50 to 250 band, which is what the card says; the "correct" branch (`> from && <= to`) puts
it in the lower one. The ground truth disagrees with itself as well: its title says the weight
"falls into the cheaper band", which per kilogram is the upper band, and its detail says it is
rated in the 0 to 50 band. So against the same running freight application, the stated rule
**holds with FP_D07 on and fails with it off**, on all three askable rows, out by 1.18, 0.28 and
0.64 a kilogram. That pair is the proof the shape catches a boundary defect on a real application;
it is not a detection of FP_D07, and nothing here claims one. The lab and its ground truth are left
exactly as they are. Correcting a planted defect after seeing that the product cannot find it, so
that it can, is the edit this record exists to refuse, and it would make freight's figure mean
nothing. This is the fifth error found in my own ground truth.

## Defects 231 and 232 — more permission reached less, and a cancelled run left its jobs queued

**231 — authorising state-changing clicks stopped the crawl reaching a wizard at all.** The bank's
re-measurement on 2026-12-21 read **17 of 34** by the scorer, two below the run before, and all
nine detections it lost were on one flow: `/payments/transfer`. Discovery had mapped 29 pages
instead of 33, and the four missing were the payment wizard's `?step=` addresses. The worker log
showed step one mapped with "1 form with 1 field", and no line saying that submitting it led
anywhere. The lab had been reset (`__reset → 200`) and its step one carried its seeded payees, so
nothing was wrong with the target.

The one difference between the two runs was `--destructive`. `decide` answers *"state-changing
clicks are permitted for this application"* for any submit when they are, before it reaches *"it
submits a GET form"*. The crawler chose whether to fill a step's required fields by checking
whether the decision's **reason** contained the words `GET form`. With the setting on, nothing was
filled, the browser refused the empty required select, the press did nothing, and a three-step
payment flow was mapped as its first step. A run given more permission reached less of the
application, and its report said nothing about it.

The fix is a property of the control rather than of the sentence explaining a decision.
`submitsGetForm(candidate)` is `type === 'submit' && formMethod === 'get'`, and the crawler fills
on that. The test is a real crawl of a five-step flow in Chromium with state-changing clicks
authorised, beside the existing one with them off. It **failed before the fix**, with no step past
the first mapped, and passes after. 111 tests across the three wizard and click suites pass.
Measured live: the same `--destructive` bank run maps 33 pages again and three forms on
`/payments/transfer`.

A reason string is for a reader. This is the second time one was being parsed as data (defect 114
matched summary prose), and it is the same mistake.

**232 — cancelling a run, or the reaper ending one, left every job it had queued in the queue.**
Named as a gap since defect 135. A cancelled or reaped execution could no longer be *started* by a
worker that claimed its job, but the job stayed, and 2,742 orphaned entries had once held a queue
for two hours. Each execution now records the stream id of the job that was queued for it
(`test_executions.queue_message_id`, up to 64 characters, applied by a migration verified in
`information_schema`). When `CancelAsync` cancels executions that were still queued or pending, and
when `StrandedExecutionReaper` ends executions nothing claimed, their jobs are acknowledged for the
worker group and deleted from the stream (`IJobQueue.RemoveAsync`: `XACK`, then `XDEL`). Executions
that were already running keep their jobs, because a worker owns them.

This is best-effort on purpose. A queue that cannot be reached logs a warning and the cancel still
stands, because the record is the authority and a job left behind can no longer start anything
(defect 135). Two unit tests cover it: only queued and pending executions' ids are removed, and a
queue that throws does not undo a cancel. Two integration tests run against real Redis: the
pending list is cleared while a neighbouring job stays, and the call works on a stream with no
consumer group. Four mutations were tried and all four were caught: no `XACK`, no `XDEL`, no call,
and rethrowing. A fifth, dropping `Distinct`, had no observable effect, so the line was deleted
rather than tested. Live, 861 of the 883 executions in the bank run above carry their queue
id, and the 22 without one are executions that were never dispatched. Unit 2466 and integration 137 pass. What it still
does not do is purge entries left behind before this change; those carry no execution id to match.

## Defect 233 — the per-shape guard for forms, endpoints and links, and the file address it found

Defect 126's guard froze which checks each shape of *page* is offered, and 143 extended it to ask
whether every check in the catalogue reaches *some* surface. That second question cannot see a
shape losing a check while another shape still asks it, which is how 143's upload question moved
from the form to the page with the guard green. So the table now covers the rest: a JSON write, a
PATCH and a DELETE of one record, an authenticated and a public read by id, an endpoint with query
parameters, one whose address names a session and carries a destination, a posting form with and
without a token, a form declaring a file input, a GET form (offered nothing: its query is asked
through the page it lands on), a link whose words say it changes something, and the configured
sign-in. That is 13 new tests, and the class is at 25.

**Writing the fixtures found a real fault.** A form whose action is relative, `/payees`, came out
of the builder identified as `file:///payees`. On Linux a bare path passes
`Uri.TryCreate(…, UriKind.Absolute)` as a file URI, so the relative branch that resolves against
the page was never reached, and every write check would have been pointed at a file address.
`PathOf`, a few hundred lines further down the same file, already carries the comment naming this
trap. Discovery stores absolute actions today (199 of 240 stored forms; the other 41 are empty
and fall back to the page), so no live run was affected. The builder no longer depends on that:
only an http or https address is taken as absolute. Reverting the fix fails
`A_relative_form_action_resolves_against_its_page`, and the unit suite stands at 2479.

## Defect 234 — the sockets an application opens, recorded from the browser

`request.websocket-origin` found a socket only where the root page or a script it loads spelled
the address out, or on five conventional paths, and its own reason said so: *"Discovery does not
record sockets, so one the application opens only after some interaction is not found."* An
application that builds the address at run time — a team, a room, a tenant, a feed — opens a
socket nothing could name, and the browser knew exactly which it had opened.

The crawler now listens for `websocket` on every page and records each one on a host the crawl is
allowed to visit, **by path only**. A socket's query is a common place to carry a token, and a token
is not evidence. The report carries `webSockets`. Ingest joins the paths with any already known
(`applications.observed_socket_paths`, applied by a migration checked in `information_schema`),
because a socket does not stop existing when one crawl misses the screen that opens it; ten at
most, and anything that is not a plain path is dropped. The surface builder hands them to the item
the application-wide probes are attached to, the scan target carries them as `socketPaths`, and the
engine asks them **before** anything it reads or guesses. When nothing answers, the reason now
says whether discovery saw any socket at all.

Tests: a real Chromium crawl of a page that builds `ws://host/rt/feed-7?token=…` at run time
records `/rt/feed-7` and neither the token nor another host's socket (two mutations, both
caught: keeping the query, and dropping the host filter). In the engine there are four new tests.
A socket only the browser saw is found, and the same socket unobserved is not found and says why.
An observed path is tried first. An entry that is not a path is not used. All four mutations were
caught. In the control plane, six tests cover the merge and the surface, and one ingest test
covers the join across two runs; removing the ingest line fails it. Engine 878, unit 2488.

## Defect 235 — a POST pressed while mapping closed the payment wizard into a cycle

Fixing 231 brought the payment wizard's addresses back. The bank still read **21 of 34** by the
scorer, and two of the 21 were wrong: NB_D12 (*"the payee is required only in the browser"*) was
credited on a cross-origin CSRF finding, and NB_D14 (*concurrent transfers*) on a test getting a
422. The 422 led to the cause. *"Check and confirm: sends a valid submission"* was a single
`goto ?step=3&amount=1` with **no prologue**. The server never learned a payee, answered *"Check the
payee and try again"*, and the test filed that against the application. Not one of the wizard's
98 tests carried a prologue, where 87 had before.

The same `--destructive` setting again. With state-changing clicks authorised, the crawl pressed
**Confirm payment**, a POST, and the answer was rendered at `/payments/transfer`, the address
the form posts to. The crawler recorded that as where submitting the form leads, so the
confirmation step "led to" step one. `WizardChain` refuses a cycle by name, and its own
documentation said why the case could not arise: *"A POST form is never submitted while
mapping."* It can be, once a person authorises it.

A POST's answer is not the page a GET of that address serves, so it is not a transition. Both ends
now say so. The crawler records `submittingLedTo` only for a GET-form submission, and `WizardChain`
ignores an edge from any form whose method is not GET, which is where the assumption is written
down. Two control-plane tests cover it: a POST observed leading back to step one leaves the chain
intact, and the paired GET observed doing the same is still refused as a cycle. Reverting the
chain-side line fails the first. A real crawl in Chromium covers the crawler side, with a GET step
followed by a POST that is answered at the first step's address and state-changing clicks
authorised.

**My first version of that crawl test was weak, and a mutation said so.** Reverting the fix left
it green. My POST step had no fields, and the form extractor keeps a confirmation only when it
carries hidden fields, as the bank's does (defect 139), so the POST form was never in the report
and `post?.submittingLedTo` was `undefined` either way. The test now asserts the form exists
before asking what it led to, and its form carries a hidden field. Reverting the fix fails it.

**Measured live on the same `--destructive` configuration.** All 73 tests on steps two and three
carry a prologue; step one needs none. The scorer reads **19 of 34**, and all 19 credits hold when
checked one by one. NB_D25 is credited on its own missing-token finding, and neither false credit
of the run before recurs. By hand it is **25**. These six detections are true and the scorer cannot
credit them:

- NB_D09: the daily-limit sequence rule fails.
- NB_D10: −250.00 is accepted on the confirmation step, beside a passing acceptance rule.
- NB_D11: 10.129 is accepted.
- NB_D26: the nickname is reflected unescaped.
- NB_D27: the reference is stored and rendered raw on `/transactions`.
- NB_D31: the amount is empty after stepping back, with the steps before it completed.

That matches the hand count from before authorising interaction. Run-as-account held as well: 39
tests passed as the supervisor and 28 as the teller, on screens only those accounts are shown.

The NB_D12 investigation also found the **sixth error in my own ground truth**. The lab's comment
plants an empty *amount* accepted by the server, and `target.json` says the *payee*. Neither the
lab nor the ground truth is changed.

## Defect 236 — the control-drawn privilege path could never match a privileged primary account, and a client-rendered sign-in was measured at its shell

Shift-roster is a new client-rendered target. Its ground truth was written before the
application: `test-lab/shift-roster/target.json`, committed first. It plants two defects:

- **RS_D01:** Approve is drawn only for the manager, and `POST /api/shifts/{id}/approve` accepts
  staff.
- **RS_D02:** the live socket `/live/{team}` accepts any origin. Its address is built at run time
  from `/api/me`, so only a crawl that watches the browser can name it.

A control is planted beside them. Reassign is also drawn only for the manager, but its endpoint
refuses staff with 403, so a privilege finding there would be false.

**Run one: 1 of 2.** RS_D02 was found through the socket discovery of defect 234. RS_D01 was
missed, with the evidence for it sitting in the database. `/roster` recorded Approve as shown to
`the primary account (m.adebayo)` and withheld from `staff lindqvist`, and the press had attributed
`POST /api/shifts/sh-1/approve` to it. `authz.vertical` did not use that reading. It fell back to
fetching the screen, which is a shell identical for both accounts, and abstained: *"shown to staff
lindqvist as well as to manager adebayo"*.

**Cause one: the worker never handed the engine a username.** `labelIs` matches a discovery label
to an identity by the label or by the username. Discovery labels the account it crawled as
`the primary account (m.adebayo)`, and the configured identity is `manager adebayo`, so only the
username is common to the two. `asActor` passed `headers`, `cookie`, `label` and `csrf`, and no
username. Every control-drawn reading of a privileged *primary* account therefore failed to match.
That is the normal configuration, because the crawl signs in as the most privileged account. It
explains defect 150's *"unproven live"*: its fixtures supplied usernames the worker never sends.
`asActor` now carries the username and never the password. The existing test asserted the
returned object exactly, so its expectation was updated on purpose, stated here. A new test
asserts the username arrives, the password does not, and the password's value appears nowhere in
the object.

**Cause two: the sign-in checks were measuring the shell.** The same run reported a confirmed
`CWE-307`, *"6 consecutive failed sign-ins were never throttled"*, at `http://127.0.0.1:4960/`,
from six 200s. The default-password check reported *"no default pair signed in (admin/200 …; a
wrong password answers 200)"*. Neither had reached a sign-in. For a form login, the declared
address is the login page, and the engine posts the credentials there. That is right where the
server renders the form and the page posts to itself. A client-rendered application's page is its
shell, which answers everything 200. Discovery had watched the application's own code send
`POST /api/session` with `{"username","password"}` (values redacted, keys kept).

That observation is now the declaration where one is seen. It must be a JSON POST whose body
carries a password-named field beside an identity-named one and nothing wider than a "remember
me". The field names are read from what was sent. Two addresses that fit are a guess, so neither
is chosen. A token endpoint the owner named still wins. Eleven tests cover it, with two mutations
caught.

The lockout check also gained the control it lacked. A correct password answered exactly like the
wrong ones (same status, same body, no session) does not show that credentials are evaluated, and
the check now abstains on it. Before, any 2xx from the positive control counted. A mutation is
caught.

**My first diagnosis of cause two was wrong, and the fix it produced is kept for a different
reason.** I assumed the shell carried its sign-in form as a template string, which the engine read
as markup, and I made the form reader ignore anything inside `<script>`. The next live run showed
the posting address unchanged. Roster's shell has no form at all: it loads `/app.js`. The cause
was the declared sign-in, above. The script rule is still correct. A form inside a script is not a
form, and an application that inlines its templates would have had the same symptom. It is proved
on a server of its own with real and inline shapes paired, and a mutation fails five of its eight
tests. Its comments were rewritten to say it was not shift-roster's cause. Before that rewrite they
said it was, which is a correction written before the measurement that would settle it.

**Run three: 2 of 2, checked one credit at a time.**

- RS_D01 rests on `CWE-285 confirmed` at `/api/shifts/sh-1/approve` and `sh-2/approve`: *"the
  'Approve' control is shown to the primary account (m.adebayo) and withheld from staff lindqvist.
  The endpoint behind it answered 200 to staff lindqvist sending the request that screen's own
  form submits."* This is the first live proof of defect 150's branch.
- The planted control holds. Reassign reads *"… withheld from staff lindqvist, and POST …/reassign
  answered 403 to staff lindqvist"* and carries no privilege claim.
- RS_D02 rests on `CWE-1385` at `/live/t-north`: 401 without a session, 101 with it from the
  application's own origin, and 101 from a foreign origin.
- The lockout finding now reads at `/api/session` from six 401s. That is true, and it is not
  planted: the lab does not throttle, and the ground truth does not say so. That is a seventh
  omission in my ground truth, left unedited. The default-password check reads 401s.

**One finding read and left standing.** `CWE-352` on approve is accepted without a token and from
a foreign Origin, while the session cookie is `SameSite=Lax`. Current browsers withhold a Lax
cookie from a cross-site POST, so a cross-site attack needs an older browser or a same-site
origin. OWASP treats SameSite as defence in depth, not a replacement for a token, so the finding is
not false. It also does not say that the cookie attribute narrows it. That is named here and not
yet changed.

## Defect 237 — four golden checks matched a headline the CLI stopped printing on Dec 4

**Measurement, not product.** `verify-product` on 2026-12-21 read **766 passed, 4 failed, 4 not
verified**: `CI-002`, `CI-003`, `CIS-002` and `RLS-007`. All four failed on one string. Each matched
the CLI's markdown headline as `1 test(s) failed`, `1 passing test(s)` or `1 test(s) that used to
pass now fail`, and the CLI has printed `1 test failed`, `1 passing test` and `1 test that used to
pass now fails` since commit fb0f88cd3 (defect 114, counts agreeing with their nouns).

Why it passed on Dec 15 and not now: the CLI's compiled `dist/` was rebuilt on Dec 17, after that
measurement, so the Dec 15 run exercised a CLI older than its own source. This is defect 114's
shape again: a check that locates a verdict by matching prose breaks when the prose is corrected.

The four expectations were changed to the wording the CLI prints, and nothing else. Every other
condition in each check is as it was: exit code, failing reference, the 401, the diagnosis, the
quality-gate section, no failure section on a pass, published artifacts, and the release exit
codes. Re-run against the live stack: `ci-integration`, `ci-simulation` and `release` read
**27 passed, 0 failed of 27**. The old expectation failing against the product's real output is the
evidence that the new one is not vacuous.

## Defect 238 — a finding named its route with percent-encoded braces

`passive.sensitive-data` built its address with `new URL(..).pathname`, which percent-encodes a
route template's braces, so token-api's verbose-error finding was published as
`/api/orders/%7Bid%7D` while every other check names `/api/orders/{id}`. Seven findings carried
it. Found while checking the bank's credits after the plain-language work, where the scorer's own
display showed the same encoding (the scorer decodes before matching, so no credit was affected).

Fixed once, where every finding becomes the report the control plane stores (`toReport`), rather
than in each of the checks that use `pathname`: only `%7B` and `%7D` are decoded, so anything else
percent-encoded in a real address stays as it was requested. Four tests; deleting the call in
`toReport` fails the one that goes through it. The fingerprint includes the address, so those
seven token-api findings will be recorded once more under the readable address.

Also from this re-read: registry's 9 of 11 was a run without `--destructive`, where the baseline
had it. Without authorised interaction discovery never sends the student update, so
`api.mass-assignment` has no PATCH to probe. Re-run like for like: **10 of 11**, every credit
checked against its finding. The bank re-read **19 of 34**, the same fifteen misses as before,
each of the nineteen credits checked.

## Defect 239 — a verification script left the API reaping scans after one minute

`verify-security` and `verify-product` restart the API with short sweep timings so the reaping
checks run instead of abstaining: a one-minute grace on security scans, and in `verify-product` a
two-minute grace on executions. The API is a long-lived process, and neither script put it back.
Whatever used the API next inherited a test's timings as if they were the deployment's.

What used it next was freight's security scan, 190 targets. The reaper marked it **abandoned** at
the one-minute mark, *"No worker reported on this scan for over 1 minute"*, while the worker was
still running checks. The driver read that status and wrote a result file with no requests
issued, no checks executed and a partial discovery. That file was discarded rather than committed.

Two things were checked rather than assumed. The worker's late report **was accepted**: the scan
row went from abandoned to completed, with 7,568 requests and 34 findings. So the reaper comment
that a slow worker's report "still lands and supersedes this" is true. The fault is the window in
between, when a reader sees "abandoned". And the soak would have run every multi-hour round on that
API, so an execution silent for two minutes would have been reaped as stranded and counted as
instability that belongs to the harness.

Both scripts now set an `EXIT` trap that restarts the API with every override unset, but only if
that script restarted it. Tested with a stubbed `api-ctl.sh`: the restart sees zero overrides, and
it is not called when the script never restarted the API. Removing one `-u` leaves that override
visible to the restart, and the stub catches it.

## Defect 240 — three false findings on freight: a probe sent after a placeholder, a sign-in wall read as a redirect, and SSRF decided by status

Found by reading the findings of the first freight scan that completed after defect 239. That run
reported SSRF on `GET /api/view?path=` and on the sign-in page's `next`, plus an open redirect on
`/api/view`, all three at High or Medium. `/api/view` fetches nothing: it matches the path against
the application's own view patterns, requires a session, and answers 404 otherwise. All three
findings were false, and each had its own cause.

- **The probe never reached the parameter.** A target discovered with its query carries it as a
  template, `/api/view?path={v}`, and nine checks built their address as
  `${path}?${parameter}=${value}`. The request went to `/api/view?path={v}?path=<value>`, so the
  application received `{v}?path=<value>`. The engine's own evidence printed that URL, and nobody
  read it. Fixed in one place, `withQuery` in `target-url.mjs`: the parameter under test replaces
  any existing one of the same name, other parameters keep their values, and a placeholder is sent
  empty. The encoding is unchanged, so injection payloads arrive as the same bytes. Affected sites:
  three in injection, five in request, one in reflected XSS.
- **A sign-in wall read as an open redirect.** The probe was unauthenticated, and the answer was
  `302 Location: /auth/sign-in?next=<the address asked for>`. The address asked for contains the
  probe host, and `location.includes(host)` was the whole test. It now resolves the Location
  against the request and compares the **host**.
- **SSRF was decided by status alone.** Any answer other than 400 or 403 counted as "accepted the
  destination". It sent an external control and never compared anything against it. So a sign-in
  page that renders whatever `next` holds (200 for all three) was a fetch, and so was a guarded
  endpoint answering every value with the same 302. The control is now the same parameter holding
  a word that is not an address. A probe counts only if it is not a refusal (400, 403 or 422) and
  its status and body, with the echoed value removed, differ from that control's.

Nine tests. Five mutations, five caught: the substring test, the control comparison, the old URL
building, echo stripping, and the refusal rule. The refusal mutation **survived the first eight
tests**, because every fixture refused the word and the address the same way. The ninth fixture
refuses a word as malformed (400) and an address as forbidden (403), which is how a correct
validator often answers. Same pattern as before: the case you have to choose is the one you get
wrong. Engine 895, worker 1212, the security lab **34 of 34 with 0 false positives**, and the lab's
real SSRF and open-redirect endpoints are still found (`SECS-009`, `SECD-027`).

The SSRF check is still in-band. It sees that an application treated a value as a destination
when the answer differs from the control. An application that fetches silently and answers
identically either way is invisible to it, and only an out-of-band listener would catch that.
That gap is stated, not closed.

## Defect 241 — "accepted from any origin" on endpoints whose token stops another site, with nothing said about the token

The same freight run reported `MissingOriginValidation` at Medium on eleven endpoints. Six also
lacked an anti-forgery token. Five enforce theirs: `/customers/new`, `/claims/new`,
`/billing/invoices/new`, `/orders/sales/new` and `/shipments/:id/edit`. Both origin arms carry the
session's token on purpose, so the origin is the only difference between them. A cross-site
attacker cannot read that token, so on those five the forged request fails whatever the Origin
says. The finding said *"the origin check that would stop a cross-site request is not there"*, and
a reader would take that as an endpoint another site can attack.

**My first fix suppressed it and was wrong by the lab's own ground truth.** The security lab plants
exactly this case: `VULN_NO_ORIGIN_CHECK` on `/api/transfer` enforces its token, does not read
Origin, and is listed as a Medium finding. Detection fell to **33 of 34**. Suppressing the finding
would be a policy change against my own ground truth, and changing the ground truth to match would
be editing it after seeing the result. So neither was done.

The finding stays. The check now also sends the request an attacker can actually send (another
origin, no token) and says which case it is. Where that request is refused: *"Another site still
cannot make this change … The token is doing the work, and checking Origin as well is defence in
depth"*, with the impact *"Not exploitable on its own while the anti-forgery token is enforced"*
and the attacker exchange attached as evidence. Where it is accepted, the finding says nothing stops
another site. Severity is unchanged. Whether a defence-in-depth gap should be scored below Medium
is a real question, but the ground truth answered it before this run, so it is named rather than
changed.

Three existing tests used a scripted scanner that ran out of answers at the new request. Each
script got one more answer, *accepted*, which is the case each test describes. No assertion was
changed, and one gained a check that it does **not** claim the token protects it. Two new tests.
Five mutations, five caught: no attacker arm, the token sent in the attacker arm, the attacker sent
from the application's own origin, "always protected" and "never protected". Engine 897; security
lab **158 passed, 0 failed, 1 not verified**, detection **34 of 34**.

**The first live run of that fix found its own fault.** `/shipments/shp-0023/edit` read
*"nothing stops another site"*, yet carried no missing-token finding. The handler enforces its token
and answers a missing token and a saved edit with **the same 302 to the record**. Only the message
waiting on that page differs: "That form expired." against "Shipment updated.". The anti-forgery
check reads that page (defect 88). The new attacker arm read only the 302. It now reads where it
landed, the same way the two origin arms do. Two tests in the exact shape of freight's handler;
three mutations, three caught; engine 899; lab still 34 of 34. Measured on the other ten endpoints
before this correction: the four that enforce their token by redirecting back to the form were read
correctly, and the six without a token read exploitable, which matches their `MissingCsrfToken`
findings one for one.

## Defect 242 — every browser retirement leaked the browser that replaced it

Found by the first real soak, 2026-12-22, in its first twenty-five minutes. Detection held steady
(clinic-spa, permits-legacy and token-api each 4 of 4 in all five rounds), but Chromium processes
under the worker went **0 → 21 → 25 → 45 → 49 → 73** across those rounds, and the API's resident
memory rose from 1.3 to 2.1 GB. The worker owned ten browser instances aged 20 seconds to 19
minutes. It had logged 19 launches and 9 retirements since its last restart, so the ten were
exactly the difference.

The pool retires a browser once it has served its allowance of contexts. It launches a
replacement under the same key and closes the old one when it falls idle. The `disconnected`
handler removed the pool entry **by key**. So when the retired browser finally closed, its event
deleted the entry that now held the *replacement*. The replacement was then in neither the pool
nor the retiring set, nothing would ever close it, and the next request launched a third. The log
shows that once per round: "Browser disconnected" (the retired one closing), then straight away
"Launching browser". On a long-lived worker this grows without bound, at about a gigabyte per
browser.

The existing real-browser test already asserted that the replacement was still *connected* after
the retired one closed. That was true, and it is the whole leak: connected and orphaned. The new
test asks the question that matters. Once the retired browser has closed, does the pool still hand
out the replacement? It failed on the old code and passes on the fix, which removes the entry only
when it still holds the browser that disconnected (and clears its count with it). The first
version of that test used an allowance of one, under which the next request correctly retires the
replacement too, so it failed on the fixed code for the wrong reason. Rewritten with an allowance
of two. Removing the identity check fails it. Worker 1213 passed, 26 skipped.

The partial soak is kept as `verification/soak/2026-12-22T01-57-44-902Z-browser-leak`, the
evidence for this entry. The soak was restarted on the fixed build, because a soak figure has to
describe the build that ships.

## Defect 243 — two requests arriving together launched two browsers and kept one

Found by the soak restarted on defect 242's fix, in its fourth round. Detection held (all three
targets 4 of 4), and the worker's browsers no longer grew every round, but after four rounds it
still owned three, one of them sixteen minutes old. The worker log showed why: twice in
twenty-five minutes, at 05:18:58 and 05:33:28, two "Launching browser" lines in the same
millisecond. The two browsers that were too old started at exactly those moments.

`acquireInternal` checks whether the pool's browser has allowance left, and if not it awaits a
launch. Two callers arriving while no browser had allowance both passed the check before either
stored its result. Both launched, the second overwrote the first in the pool, and the first was
in neither the pool nor the retiring set, so nothing would ever close it. That is the same
outcome as defect 242 through a different door: 242 lost the browser on the way out, 243 on the
way in. With six concurrent jobs, a pool emptying at the end of an allowance is a routine
moment, not a rare one.

Acquisitions are now serialised per key. Waiting costs nothing when a browser is already there,
because that branch does not await. A real-browser test asks for two contexts at once from an
empty pool and requires them to share one browser, which the pool still hands out afterwards.
Removing the lock fails it. Worker 1214 passed, 26 skipped.

The partial soak is kept as `verification/soak/2026-12-22T05-10-55-693Z-launch-race`. The soak
was restarted again, on the build with both fixes.

## Defect 244 — a slider was asked to hold zero, and a failed test showed no expected or actual result

Reported from a real application's settings screen. "TC-0048 · Settings: refuses zero in
Liveliness Threshold" failed as **Unknown at 30%** with `locator.fill: Error: Malformed value`,
and its execution page showed neither what was expected nor what happened.

**The test was impossible.** Liveliness Threshold is a slider (`type="range"`) with a minimum
above zero. The designer already knew a slider cannot be typed into for a *valid* value, but the
boundary and step tests did not ask. A slider cannot be moved outside its range or off its step:
the browser snaps the value back, and Playwright reports the mismatch as "Malformed value". The
failure said nothing about the application.

Three parts:
- **Designer.** A slider gets no below-minimum, zero, negative, above-maximum or off-step test. It
  gets a named gap instead: *values outside the slider's range*, saying why and where the
  server-side question is asked. A number box with the same limits still gets every one of those
  tests, which is the paired assertion.
- **Worker.** When a control will not keep a value, the step says so: *The control will not hold
  "0": it is a slider, and the browser kept "50" instead. It allows 50 to 100 in steps of 5.* Proved
  against a real slider in Chromium, with an in-range value set as before and a number box still
  taking 0.
- **Classifier.** That message is filed as a test problem at 90%, ahead of the API rules, because
  nothing was sent, so a 500 or a script error elsewhere cannot be why the step failed. The first
  version sat below the API rules, and its own paired case with a server error caught that.

**The page.** A failed execution now opens with *Expected and actual result*. Expected is the test's
expected result. Actual is the step that failed and what it said, with the engine's
`locator.fill: Error:` prefix removed. Previously the expected result appeared only on a pass.

The built-in failure analyser also stopped telling users to "configure a model provider for a deeper
analysis". The product is deliberately independent of one.

Mutations: removing the slider guard in either designer path fails the new test; removing the
worker's catch fails the real-browser test. Control plane 2520 unit tests, worker 1217 passed and
26 skipped, console 195.

## Defect 245 — the not-found API test asked for a record that exists

Found by running the tests generated from an API document against clinic-spa. "GET
/api/patients/{id} answers 404 for an identifier that does not exist" failed: *Expected a status in
"400,404" but the response was 200 OK.* The application was right. The test had requested
`/api/patients/pat-1`, a real patient.

The absent identifier was substituted into the sample address, and a sample address has no
placeholders, because it is the address of a record that exists. Nothing was substituted. The same
path built every not-found test from observed endpoints, so every one of them asked for a real
record and, run, would have filed *answers 200 for an identifier that does not exist* against an
application behaving correctly. The tests stored in the database confirm it: `/api/accounts/acc-1002/
transactions?page=1&pageSize=10` was the address of a "not-found" test. A placeholder in the query
(`page={v}`) also counted as an identifier, so a list endpoint got a not-found test about paging.

The address is now built from the template's path, with every identifier replaced and the sample's
query kept, and only a placeholder in the path makes the test. Both old behaviours, restored as
mutations, fail the new tests. Re-run live: that test passes on clinic-spa with a 404 for
`qanxt-nonexistent-0000`.

## Defect 246 — a test could name a secret that nothing could ever set

Found while building the webhook tests, which sign their deliveries with a key the test names as
`${secret:hook_key}`. Every run reads `${secret:...}` from the environment's encrypted secrets,
and has done since environments existed. Nothing wrote them. There was no endpoint, no screen and
no service that set `EncryptedSecretsJson`; the only reference to the column outside the entity
was the read. A test naming any secret other than the application's own sign-in failed with
*"The step references the secret "x", which is not configured for this environment"*, and there
was no way to configure it. Test-data fields of kind *secret reference* pointed at the same empty
store.

`PUT /api/v1/environments/{id}/secrets/{name}` now sets one, encrypted with the protector the run
decrypts with, behind the existing *Configure credentials and secrets* permission and recorded in
the audit trail without its value. `GET` returns names only and `DELETE` removes one. A name a
test could not reference, or one a sign-in already supplies (`app_username`, `app_password`), is
refused. Stored secrets that cannot be decrypted are left untouched rather than overwritten.
Proved through a run: the webhook tests signed with a key set this way pass against a receiver
that verifies signatures.


## Defect 247 — discovery pressed Sign out whenever interaction was authorised

Found on `test-lab/document-vault` (2026-12-23), the first lab target written to measure path
traversal and XML entity expansion. Its navigation carries Sign out as a button inside a form that
posts to `/logout`, on every page, which is an ordinary way to build one. With state-changing
interaction authorised, the lab's request log shows `POST /logout` 2.5 seconds after discovery
mapped `/documents`. Every address after that (`/`, `/import`, both download links, both preview
links) redirected to `/login`. Each was then dropped as "landed on a page already mapped", and the
run published **two pages of six with nothing in its log to say why**. Both planted defects were on
pages never reached: 0 of 2.

Two faults. Sign-out words were on the mutating list, and authorising state-changing clicks
overrides that list, so "Sign out" counted as one more permitted write. Ending the crawl's own
session is not a write to the application and is never authorised: `decide` now refuses a control
that signs out under every mode, by its words or by the path its form posts to (`formAction` is now
read from the page). And a session lost anyway, for instance because it expires quickly, was
silent. An address asked for while signed in that lands on the sign-in page is now counted, and the
crawl names those addresses at the end.

Proved against two real servers in Chromium: one with the sign-out form, which must keep all its
pages, and one whose session ends after four requests, which must be named. Re-measured on the lab:
6 pages and 2 endpoints, no `POST /logout` from the crawl. Six mutations, six caught, one of them
only after an ordinary redirect to an already-mapped page was added to the fixture.

## Defect 248 — path traversal reported clean against an application that never answered

The sixth instance of defect 109's shape. With the document-vault lab down mid-scan, every probe got
status 0, and `injection.path` reported *"4 traversal sequences returned no file from outside the
application"* with `executed: true`. Asked directly against a port nothing listens on, it said the
same. Defect 229 had exempted path traversal from the unanswered-baseline rule, rightly, because a
file reader answering 404 for a file that does not exist is its normal baseline. That reasoning
covers a 404. It does not cover no answer, a refusal, or the sign-in page, and those three now make
the verdict inconclusive with the reason stated. Five mutations, five caught, with the 404 baseline
kept clean as the paired case.

The lab going down was my fault, not the product's: `new URL('//', base)` throws, and the
path-variants check asks for `//`. Fixed in the lab.

## Defect 249 — two checks probed beside the parameter instead of in it

With the lab up, path traversal still reported `/download` clean. Its request log shows why:
`GET /download?file={v}&file=..%2F..%2F…%2Fetc%2Fpasswd`. A target discovered with its query carries
it as a template, the check appended its own `file=`, and the application read the first one, the
literal `{v}`. No traversal value ever reached it. Defect 240 moved nine checks onto `withQuery` for
exactly this, and path traversal and LDAP/XPath injection were not among them. Both now are, with
the traversal's one deliberately unencoded probe still sent unencoded. Three mutations, three caught.

Re-measured on document-vault: **2 of 2**, each credit checked against its finding (CWE-22 on
`/download`, CWE-611 on `/api/import`), and both controls clean (`/preview` confines the name;
`/api/import/strict` refuses a DOCTYPE). The ten other findings are true of the lab as written and
were not planted: missing security headers and cache-control, no lockout, and no anti-forgery token
or origin check on the two import endpoints. The ground truth is left as written.

## Defect 250 — the form lab's own verification had drifted, and could not start

Measuring FUN-064 meant running `verify-complete-manual-testing` for the first time since
2026-10-16. It stopped twice before testing anything, and once it ran, five of its checks failed.
None of the five is the upload change: the corrected upload form had no failures, and the planted
FL-D17 was detected by both new tests.

**It could not start.** `scripts/migrate.sh` installs `dotnet-ef`, which cannot be installed here,
so the script stops at "The database could not be migrated". `stack-up` brings the stack up without
it, and the run was made that way, with `QANXT_FORCE_AI_DISABLED=1` and `/api/v1/meta` confirming
`aiDisabled: true`. Then the lab's self-test failed on forms added since it was last kept: nine
forms answered 422 to a "valid" submission the self-test built without their fields, and a client
search with no `action` was posted to `http://127.0.0.1:4370undefined`. The self-test was brought
up to date, and now passes. A form refused by design (a rule or a permission) is checked against
that refusal, not against acceptance.

**Five checks failed**, all read rather than explained away:

- `FAIL-002`, 86 failures no declared defect explains. About 40 are on `/client-dead-end`, all one
  cause: the submission is swallowed. Its ground truth credits that defect to `reliability` only, so
  the same defect failing a functional or validation test reads as unexplained. That is my error in
  the ground truth, and it is **left as written**, because widening `detectedBy` after seeing the
  result is the edit that improves the score. 18 are the double-submit test finding that the lab's
  server accepts a replayed POST and answers with a second reference; that is true of the lab as
  written. Two are a button with no name on `/permission-wall`, also true of the lab.
- `GEN-003` (`/client-search` has no security category), `EXEC-002` (155 skipped where 40 were
  expected), `FALSE-001` (one failure on the correct dialog form) and `DEF-004` (two boundary tests
  grouped where three were) are not yet worked to a cause.

**Two planted defects share one id.** `FL-D12` names both the conditional company-name field on
`/dynamic` and the swallowed submission on `/client-dead-end`. The scorer keys detections by id, so
one entry overwrites the other and a miss on either could be hidden by a hit on the other. Found by
reading, not by a check. Renaming one can only expose a miss, never hide one, and is the next step.

## Defect 251 — the security scan's request rate held only for requests asked for one at a time

Found by writing the test TSC-028 asked for, not by reading the code: fifteen requests asked
for at once, under a limit of five a second, **all reached the server within 70ms**.

`authorize` waited while the last second's count was at the limit, but a request was only
counted by `request`, after `authorize` had returned. That is an await later, so every caller
that started together read an empty window, every one passed, and the guard's own rate rung
(the backstop) read the same empty window. A check that sends its probes together therefore ran
at whatever speed the network allowed, against a limit an owner had set to protect their
application. Requests asked for one after another were paced correctly, which is how it lived.

The slot is now taken inside `authorize`, in the same synchronous step as the check, and
`request` and `record` no longer count a second time. Measured at the server: issued at 1, 1009
and 2024ms in bursts of five, none refused. A check that authorises without recording (the TLS
handshake) is now counted too, which it should always have been. Two mutations, both caught.

## Defect 252 — an automatic mask that a re-rendering page could move

UIV-024's automatic masking gives each dynamic text the same placeholder while the shot is
taken, so "3 March" and "28 November" cannot be different widths. The full worker suite failed
it once in three runs: a value the page writes back (a counter ticking, a framework re-rendering)
replaced the placeholder before the screenshot, the box followed its text, and the masks of the
two shots were different sizes. The region is now also given a fixed box for the shot, and its
own style restored afterwards. The test that proves it uses a page that rewrites its date the
moment anything changes it, because a timer is throttled in headless Chromium and caught the
mutation only one time in three; this one catches it three times in three.

## Defect 253 — three of the engine's command-line tools were never in the repository

`make scan-repository-secrets` runs `packages/security-engine/bin/scan-repository-secrets.mjs`.
The gap record for SEC-081 describes it, its test runs it, and it was never committed:
`.gitignore` ignores every `bin/` folder (meant for .NET build output), so the engine's `bin/`
was silently left out of every commit, along with `record-script-inventory.mjs`, which SEC-118's
record names. Every run on this machine passed because the files existed here. In a fresh checkout
the make target, and the test that runs the command, would both fail. Found while adding a third
tool there for TSC-044: `git check-ignore` named the rule. The tools now live in
`packages/security-engine/cli/`, and a test asserts git does not ignore any of them.

## Defect 254 — stored locators anchored on ids a framework generates

Discovery stored locators that lean on an element's id, which is right for `email` and wrong for
`:r3:`. React's `useId`, MUI, Headless UI, react-select and a hash-suffixed build all write ids
that change between builds, and the crawler anchored on any id that was unique on the page: the
element's own CSS path, an ancestor in that path, the form's locator, the scope of every field in
it, the field's id candidate, and the locator builder's `#id`. The form's stored key was the raw
form id too, so the same form would read as new on the next build. Nothing failed, because every
fixture was hand-written HTML with hand-written ids. Found by building the TSC-042 fixture the way a
bundler ships an application, which reported three stored locators on `form#headlessui-dialog-panel-7`
on its first run. Generated ids are now recognised by one rule, copied into the two in-page
extractors and held identical by a test; class names were never used.

## Defect 255 — the console as shipped sent none of the security headers its configuration states

`infrastructure/docker/console-nginx.conf` set `X-Content-Type-Options`, `X-Frame-Options` and
`Referrer-Policy` at server level, and both of its locations declared `Cache-Control`. nginx
inherits `add_header` from the server block only into a location that declares none of its own,
and every console response goes through one of those two locations: each page through
`/index.html` (the single-page fallback) and each asset through `/assets/`. So no response carried
any of the three. Found by TSC-041's self-scan, then proved by serving the build with that file
and reading the headers on `/`, `/runs/123`, `/index.html` and an asset: only `Cache-Control`.
The headers now live in `console-security-headers.conf`, included by the server block and by each
location, and the same four responses carry them. A `Content-Security-Policy` was added in the
same file, and `server_tokens off` stops the `Server` header naming nginx's version. Under the
policy, the console was signed in to and navigated in a real browser, with no blocked load.

## Defect 256 — the console's source maps were built and served

`vite.config.ts` built with `sourcemap: true`, which writes a `.map` beside every script and a
`sourceMappingURL` comment in it, and nginx served the maps, so anyone could download the
console's original source. Reported High by the engine's own source-map check, pointed at the
shipped console for the first time by TSC-041. Maps are now built `hidden` (still produced for
debugging, no longer advertised), and the shipped nginx answers 404 to `*.map`. Re-scanned: no
finding.

## Defect 257 — a refused connection was reported as a missing security header

`checkSecurityHeaders` read the headers of whatever `scanner.request` returned. For an address
that does not answer, that is a status of 0 with no headers, so the check reported
"x-content-type-options is not set" about a server that was not there. That is a false finding a
real scan could publish whenever a target restarts mid-scan. Found when the first self-scan
reported the console while nothing was listening on its port. An unanswered request is now
`unreachable`, with the transport error as the reason, and the self-scan probes each address
before asking it anything. Tested in both places, and caught by mutation in both.

## Defect 258 — the control plane shipped a YAML parser with a High advisory

`QaNxt.Application` referenced YamlDotNet 16.3.0, which carries GHSA-r5w3-c3gf-w53h (High). Every
release from 16.0.0 to 18.1.1 is marked vulnerable on the NuGet feed, and 18.1.2 is the first that
is not. Found by `dotnet list package --vulnerable --include-transitive`, which nothing had run
before. Upgraded to 18.1.2. The 3122 unit tests, including the OpenAPI document imports that use
YAML, and the 174 integration tests passed. Every project now reads "no vulnerable packages".

## Defect 259 — the console shipped a router with a High advisory and a WebSocket library with another

`pnpm audit --prod` named five advisories in the console. Four were in react-router 6.30, through
react-router-dom: a polynomial-time ReDoS in `matchPath` (High) and three open-redirect and
injection fixes (Moderate). The fifth was in ws below 7.5.14, through `@microsoft/signalr`
(High, memory exhaustion through automatic pongs). None has a 6.x fix, so the console moved to
react-router-dom 7.18.8, and a workspace override raises ws to 7.5.14 or later within 7.x. Type
checks, all 211 console tests and a production build passed. The upgraded console was then signed
in to and clicked through in a real browser, with a redirect back to the requested route, Back
working and no script errors. The same router advisories remain in `test-lab`, a lab target that is
not shipped. `verify-self` lists them there and does not fail on them, because changing a lab
application changes what its ground truth measures.

## Defect 260 — a password change that never happened was reported as sessions surviving it

`checkSessionsAfterPasswordChange` treated the application's answer to the change form as the
change. If that answer was a success, and the other session could still read its page, the check
filed CWE-613 at *confirmed*: "changing the password leaves the account's other sessions signed
in". An application that answers success and changes nothing produces exactly that, because no
change happened for the session to outlive. The finding was false, and the actual defect, a change
reported as made and never made, went unreported. Found while adding FUN-057's two questions: does
the new password sign in, and does the old one stop. A fixture that answers 303 and stores nothing
produced the session finding next to the new one. The check now asks both before anything is put
back. It reports `OldPasswordStillAccepted` or `PasswordChangeNotApplied` where they hold, and only
asks about sessions once the new password is known to sign in. Eight mutations, all caught after
one fixture was added for an application that keeps both the old password and the other session.

## Defect 261 — the console's "stop if a critical smoke test fails" box never reached a run

SMK-017 added the option to `StartTestRunRequest`, to `SelectionRunRequest` and to the Testing
page, which sends `stopOnSmokeFailure: true`. The page starts runs through
`POST /api/v1/applications/{id}/runs`, and that endpoint binds the request to `SelectionBody`,
which had no such property. ASP.NET drops unknown JSON properties without a word, so the request
arrived without it and every run started from the console had the option off, whatever the box
said. The SMK-017 tests passed because they started runs through `/api/v1/testruns`, the one
path that carried it. Found while adding REG-006's second run option through the same route.
`SelectionBody` now carries both options and passes them on. An integration test starts a run
the way the console does and reads the stored run; it fails against the old controller.

## Defect 262

**A run queued behind another project's run was ended as "no worker picked this test up".**
Found by the lab re-read on 2026-12-25. registry-records and northwind-bank were queued a
minute apart. Between 17:20 and 17:43 the worker finished about 1,200 of registry's tests,
and at 17:42 the reaper ended all 2,404 of the bank's as Blocked: *"No worker picked this test
up, and nothing in its run had moved for 20 minutes. Check that a browser worker is
running."* A worker was running. Tests from every run share one first-in, first-out queue,
so the bank's run was waiting its turn, and the reaper judged that only from the bank's own
run. The bank's run that day therefore said nothing: 14 of 34 by the scorer, with every
functional detection missing because no test ran. That figure is not a measurement and is
not recorded as one.

`UnclaimedRuns.Abandoned` now also asks whether any test anywhere started or finished within
the quiet period. If one did, a worker is draining the queue and the waiting run is kept.
With nothing moving anywhere, the run is ended as before: the paired test keeps the case the
reaper exists for. Five tests and four mutations, all caught. What it gives up: with several
queues, one lost while another drains, the lost one's runs are ended only once everything is
quiet, never left running for ever. The earlier three-project soak never met this because
small runs finish inside the quiet period.

## Defect 263

**SSRF was never asked of a form, and registry's 10 of 11 held one credit on a 404.** Found by
the lab re-read on 2026-12-25. Registry's UR_D09 is a timetable import: a POST form with a
session, an anti-forgery token, and a feed address the server fetches. `request.ssrf` only
ever sent signed-out GET requests with the address in the query string. The baseline run
(12-21, 19:21) predates defect 240 (20:26), when the check read any answer but 400 or 403 as a
fetch. Registry answers that signed-out GET with 404, so the credit came from a 404. Defect
240 correctly stopped that, and registry was not re-measured after it. Its true figure on the
12-21 build was 9 of 11, not 10. The ground truth is unchanged.

`checkSsrfForm` submits through the page with the account's session and the form's own token,
using a word that is not an address as the control. A probe counts as fetched only when its
answer differs from the control, carries words only a connection attempt produces, and
carries no refusal words. Twins: a fetching server (reported), an allowlist and an
internal-address block that refuse in words (sound), a bare "something went wrong"
(inconclusive, never clean), a form that refuses its own token (inconclusive), a form that
acknowledges every value the same way (sound), and a 400 whose page names its own status
(sound). 8 tests, 8 mutations caught. The worker sends a POST form with a recorded page to
this arm and everything else to the query arm: 2 dispatch tests, 3 mutations caught.

One fixture of mine was wrong and the check was right: in this container 10.255.255.1 is
answered (403), so the "generic" twin really fetched it and printed the status. The twin now
hides the outcome either way.

## Defect 264

**A page selected only because it links to a guessed page did not say the selection was a guess.**
Found by `verify-product` on 2026-12-25: `REG-008` failed with its own detail reading correctly,
*"2 inferred mapping(s): route /payments, route /dashboard"*.

Selecting the pages either side of a changed page (SAN-006, added during the checklist work)
put `/dashboard` in the impact set because discovery recorded a link from it to `/payments`. But
`/payments` was itself affected only because `PaymentsScreen.tsx` shares its name, and
`/dashboard`'s reason read *"/dashboard links to /payments, so the hop to the changed page is
tested from there"*. That is a true sentence about the link and silent about the guess beneath
it. A team narrowing a regression run on that list would read `/dashboard` as resting on a
recorded fact when it rests on a file name.

The neighbour's reason now carries *"Inferred, not declared: the change reaches /payments only
by a file name"* whenever the page it hangs off was not declared by a rule, and says nothing
extra when it was. The golden check was not changed. Two unit tests, the inferred case and
its declared twin; two mutations, both caught.

**The same run failed five visual checks, and those were the measurement.** Since baselines
became approvable (G6), a comparison inside the threshold against a baseline nobody approved
reads `matchUnapproved`. `VIS-001`, `-002`, `-004`, `-006` and `-007` predate that and
expected `match`, which would now be the product claiming an approval that never happened.
They now expect the stricter verdict, so a regression back to plain `match` fails them, and a
new check, `VIS-008`, proves the other half: before approval `matchUnapproved`, approval 200,
a second approval 409, after approval `match`. The same shape as defect 99.

## Defect 265

**The delete check passed an Undo that did nothing, and could fail an Undo that worked.** Found
by the next `verify-product` on 2026-12-25, which stopped before the golden suite because one
worker unit test failed under load and passed alone 19 of 19. That pattern was not written off
as a flake, and the cause turned out to be two faults in the check plus a typo of mine in its
fixture.

- **It left the page the moment Undo was pressed.** An application whose Undo sends its restore
  a moment later (a fading "Deleted. Undo" notice does) was unloaded before the request was ever
  sent, and the record staying deleted was reported as the application's fault. The check now
  waits for what the press does, a request finishing or the page moving, and looks for the
  record more than once. Reproduced by a twin whose Undo sends its restore three seconds after
  the press: the old check fails it, the new one passes it.
- **It looked for the record only straight away.** An application that deletes a moment after
  the press shows the record at once whether Undo did anything or not, so the old check passed
  an Undo that did nothing. Undone now has to mean the record is still there once the undo
  window has passed. A new twin, an Undo that does nothing before a delete that lands later,
  fails on the new check and passed on the old.
- **My fixture's Undo had never run.** `clearPending()fetch(...)` is a syntax error, so in the
  `undo-later` case pressing Undo sent no request at all, and the test passed only because of
  the second fault above. Instrumenting the press showed zero requests; the semicolon is now
  there.

21 tests, two mutations caught (not waiting for the press, and not looking again after the
window).

## Defect 266 — a journey longer than three pages was tested on its first screens only

**Asked by the user on 2026-12-29: will the product test a journey of more than ten pages by
filling each form, or only the first screen?** The honest answer was the first screen. A new
target, `test-lab/long-journey`, was written with its ground truth first: two twelve-page
journeys, a loan application whose steps advance by GET (`/loan?step=N`) and a business
onboarding whose named pages save by POST and answer 303. Every page past the first redirects
to page one unless the pages before it were completed, so a later page cannot be tested by
opening its address. Six planted defects, all on pages eight to twelve.

**Before: 3 of 24 journey pages reached, 0 of 6 found.** Seven faults, each enough on its own:

- **Each step counted as a level of crawl depth**, and the default depth is 3.
- **The per-shape step allowance and the chain bound were both 6.** Both are 25 now.
- **The step filler typed `1` into every number** and read no pattern, so a minimum of 1,000
  and "8 digits" both stopped the walk at step two, and a required checkbox or radio was never
  ticked because its value reads `on`.
- **A POST step was never filled or recorded**, so a save-and-continue journey was its first
  page. It is now filled only when interaction is authorised and the form declares a step, and
  recorded only when the server answered with a redirect. A progress line ("Page 3 of 12")
  counts as a declaration for a redirected POST and not for a GET. A create form that POSTs
  and redirects is not a step, and a test says so.
- **The prologue answered a dropdown with free text** ("QA NXT test"), so no test reached past
  the step holding one: on the loan, steps seven to twelve, in every test.
- **Arrival was checked by the form alone**, located by position and present on every page, so
  a test that never arrived failed instead of being blocked. Arrival now needs the step's own
  address, its step number included.
- **Page-level tests opened a later page's address**, which this application redirects to page
  one, so every "opens", accessibility and layout test of pages two to twelve ran against page
  one under the later page's name. They now complete the journey first, and a journey page with
  no form (a review screen) is reached the same way.

**After: 24 of 24 journey pages reached by tests that start on page one and confirm arrival,
and 6 of 6 found by hand** (runs c4107b43 and 36fc9cd3). The scorer reads 5 of 6 and two of its
five are on the wrong row (D04 on an autocomplete finding, D05 on a missing token) although the
right defects were filed. Ground truth unchanged. A long test costs more: one of page twelve
fills eleven pages first.

**Running it found five more faults**, every one a false or misleading verdict:

- **A consent box alone on its page could not be sent unticked.** The server-enforcement check
  refused to send an empty submission, so LJ_D05 read as the tool's own error. The first fix
  covered only a field omitted from the submission; the test unticks the box instead. Both are
  tested now, and the pages whose servers do enforce their box pass.
- **The keyboard-trap check read a date box as a circle.** Chromium's date input takes a Tab for
  each of its day, month and year while the focused element stays the input.
- **The server half of a refusal was asked only of POST forms**, so LJ_D01 (a 361-month term
  the server accepts) passed. A GET form that is a journey step is asked too, and a redirect to
  the next step of the same address is no longer read as "sent back to the form".
- **The lab driver scored a run whose results it could not read.** The token expired during an
  hour-long run, every read answered 401, and 0 of 6 was written over the baseline. It renews
  the token and refuses to score unread results.
- **My page-by-page report counted forms only**, so the review page read as unmapped while 45
  tests had reached it.

## Defect 267 — two pages failing in the same words were filed as one bug about the first

A page-level test has no form, so its failures were grouped by application. The long-journey
review screen, scrolling sideways by 526px, was filed inside "Page /loan: overflows a small
screen", whose text describes the loan page's 52px. Fixing what the bug says would leave the
review page broken. A page-level failure is now keyed by its page, step included; one naming the
site's navigation, header or footer stays one bug across pages, so the bank's `nav.nav` overflow
is not filed once per page. Paired tests, both mutations caught.

## Defect 268 — a submission the server stored was reported as refused

clinic-spa's booking with its end before its start (CS_D01) was answered **201 Created** and
reported as "refuses a wrong value without telling the user what is wrong", which tells a
developer the opposite of what happened. The scorer then credited CS_D01 to an unrelated
screen-reader finding, **and had since at least 2026-12-25**, so clinic-spa's 4 of 4 has carried
one credit on the wrong evidence for that long. The detection was real, the right test failed,
and its report was wrong. When the screen shows neither a refusal nor a confirmation, the check
now reads the submission's own answer: 201 or 204, or 200 or 202 without an error envelope, is
an acceptance. The first state-changing request after the press is the submission; the session
renewal clinic-spa sends straight after is not. Two mutations caught.

## Defect 269 — a wizard step reached at two addresses lost where it leads

**Found by the bank re-run on 2026-12-30, the first after the long-journey work: none of the
payment wizard's tests past step one carried a journey lead-in.** Its confirmation tests opened
`?step=3&amount=1` with no payee chosen and the bank refused them with 422, "Check the payee
and try again"; the scorer then credited NB_D14 to that 422. Defect 235 had fixed exactly
this outcome nine days earlier, for a different reason.

Discovery fills step one and arrives at `?step=2&payeeId=pay-1`, which is where it fills and
presses step two. A Back link reaches the same step again at `?step=2`. Ingest keeps one copy
of a form at its shortest address (ISSUE-006, so a search form is not tested twice), and the
copy it dropped held the only record of where step two leads. The chain ended after one step.
The kept copy now takes that observation from any copy that has one, and keeps its own where it
was pressed itself. Paired tests, both mutations caught. One clause of the first version could be
deleted with every test still green; it was redundant and is gone.

The run itself, checked credit by credit: the scorer read 21 of 34 and two of its 21 were on
the wrong evidence (NB_D12 on a CSRF finding, NB_D14 on the 422). Both were true detections by
other rows of the same run: the server accepting a payment with no payee, found by defect 266's
server check on GET journey steps, and four simultaneous payments all taken where the rule allows
two. My first reading of the no-payee failure called it "a real gap but not a planted defect".
It is NB_D12.

## Defect 270 — a wizard step whose landing carried the answer in its address was not joined

**The confirming run after defect 269 joined step two to step three and still began every
chain at step two.** Filling the bank's step one lands on `?step=2&payeeId=pay-1`, because the
choice travels in the address, and the step was stored at `?step=2`. The chain looked the
landing up exactly, found nothing, and every confirmation test skipped choosing a payee. A
stored page now counts as the landing on the same path when its parameters are a subset of the
landing's and include every one naming a step; the longest such subset wins. My first tests let
three of four mutations survive, and one clause was redundant and is gone.

## Defect 271 — a journey step the customer reached was filed as the teller's alone

**The run after 270 drove all 171 step-two and confirmation tests from step one, and about 100
of them failed choosing a payee.** The customer reached step two at `?step=2&payeeId=pay-1`; the
teller reached it at `?step=2` by a link. That page was recorded as reached only by the teller,
the form was kept there because it is the shorter address, and its tests signed in as the
teller, who has no payees: *"Cannot select pay-1: the select has no selectable options"*. All of
them were the tool's failure, filed as test problems. A page naming a step that the primary
account also reached, under any address naming the same step, is no longer another account's
alone. Paired with a different step and a record page, which stay the teller's. One guard was
duplicated and is gone; the paired fixture used ids the page key does not fold, so the mutation
that matters survived until the fixture used numeric ids.

**The third bank run, checked credit by credit, before 271:** the wizard tests reached the
confirmation for the first time since defect 269 (`GET /payments/transfer` → `?step=2&payeeId=pay-1`
→ `?step=3&amount=…` → `POST` 200). Scorer 21 of 34. NB_D13 (a resubmitted confirmation accepted)
and NB_D25 (no token on the payment endpoint) are credited correctly for the first time in this
series. NB_D14 is credited to NB_D31's back-step finding and NB_D15 to a skipped-step finding,
both wrong; NB_D14's own evidence is in the run (four simultaneous payments all taken).

## Defect 272 — a large run starves a small one, and the reaper blames the worker (named, not fixed)

Measured on 2026-12-30 by running `long-journey` (2,612 tests) beside the three small targets
on one worker. token-api's run ended with **all 107 tests blocked** and permits-legacy's with 225,
each reading *"No worker picked this test up, and nothing in its run had moved for 20 minutes.
Check that a browser worker is running"* — while a worker was running, busy with another
project's queue. The driver then scored permits-legacy at 3 of 4 from a run that had not started
(PL_D03's bug was filed ten minutes after scoring). Both scores were discarded and the targets
re-run alone.

Two things are wrong and neither is fixed here. The queue is first-come across projects, so one
long run delays every other project's for as long as it lasts. And the reaper's twenty minutes
of no movement cannot tell a run with no worker from a run waiting behind another project, so
its message sends the user to the wrong place. The honest part holds: a reaped test is Blocked,
"it never ran", and is not filed against the application. Fair scheduling between projects is
the fix, and it is a design change, so it is recorded rather than guessed at.

**Correction, the same afternoon: the first reading of 272 was incomplete.** Re-running the two
small targets alone, discovery mapped nothing on either and timed out. No worker process
existed. The kernel had killed it for memory at 12:07, together with a headless Chrome; an
earlier kill had taken a Chrome at 5.7 GB of anonymous memory. The worker's own Node process was
at 5.3 GB when it went. So part of what read as one project starving another was a worker that
had died mid-run, and the queue waited twenty minutes for a process that would never come back.
The reaper's message, *"check that a browser worker is running"*, was correct for those tests.

What is now named, and not yet measured to a cause: **a twelve-page journey run beside three
small ones on one worker exceeded the container's memory, worker included.** The four-hour soak
held flat memory on the small targets alone, and long-journey runs alone completed earlier today.
Each long-journey test fills up to eleven pages before its check, so a run holds far more
browser state per test than anything the soak exercised. Which half holds it, the worker or the
browser, is the next measurement. Until then the supported shape is one large journey run at a
time.

## Defect 273 — one large run held the whole queue, so every other project waited behind it

Defect 272 named this and did not fix it. There is one queue, a Redis stream read in arrival
order, and starting a run put every test on it at once. long-journey's 2,612 tests went on ahead
of token-api's 107, so token-api's first test could not start until the long run's last one had.
The run that arrived second waited for the whole of the first, whatever their sizes.

**What 272 got wrong, corrected here:** the reaper did not starve anybody. `EndUnclaimedAsync`
already counts activity anywhere on the platform, so a run waiting behind another is never reaped
while that other run moves. The blocked tests at 12:37 were the worker that had died at 12:07
(the correction under 272). The unfairness was real, but it made the second run wait, not fail.

**The fix is a dispatch window per run.** A run puts its first 30 tests on the queue
(`Execution:DispatchWindowPerRun`, from 6 to 100,000) and keeps the rest in Redis under its own
key (`IHeldJobs`, `RedisHeldJobs`). Every two seconds `HeldJobPump` tops each run back up to its
window, counting only the tests it put on the queue that no worker has taken yet. Two runs
therefore hold about 30 tests each on the queue, and a worker reading it in order alternates
between them. A run finished, cancelled or deleted is forgotten. A held test the run has since
ended (Cancelled, Blocked) is never queued, because it is put on the queue only if it is still
Queued with no queue entry. If holding fails, the tests it would have held are marked Error with
the reason, rather than left looking queued with nothing to deliver them.

Five tests in `HeldJobDispatcherTests`; four of five mutations were caught, and the fifth was a
redundant clause (`StartedAt == null` beside a Queued status), which was removed. The live
interleaving is measured below.

## Defect 274 — a worker short of memory kept taking browsers until the kernel killed it

The worker took jobs whenever it had a free slot (`WORKER_CONCURRENCY`, six by default), whatever
memory was left. On 2026-12-30 it did that at 12:07 until the kernel killed a Chrome and then the
worker itself, and six of permits-legacy's tests died mid-run.

**Measured alone, the 12-page app does not grow the worker.** Run `e45a00ca`, 2,612 tests, sampled
every 30 seconds: the worker peaked at 349 MB resident and all of Chrome at 1,616 MB, finishing
with 2,052 passed, 65 failed, 485 skipped and 10 blocked. A forced garbage collection through the
inspector took the worker from 351 MB resident (76 MB of heap in use) to 156 MB (51 MB): garbage
waiting to be collected, not a leak. The 5.3 GB worker and 5.7 GB Chrome of 12:07 were not
reproduced by that run, and the one process that reached them had run the bank's 2,482 tests,
the 12-page app and more since it started. **Their root cause is not found**, and it is not
claimed. The largest input any oracle types, a 100,000-character paste, does not account for
gigabytes.

**What is fixed is what the worker does when memory runs short.** `MemoryGate` reads
`MemAvailable` from `/proc/meminfo` (it falls back to `os.freemem`). Below a floor it takes no new
job until memory comes back. The floor is `WORKER_MEMORY_FLOOR_MB`, or by default 1.5 GB or a
tenth of the machine, whichever is larger. A job already running finishes. The gate still admits
one job when none is running, so a worker can never wait forever on memory that something else
holds. It logs once on stopping and once on resuming, never once per poll. Six tests; three
mutations, three caught.

## Defect 275 — the scorer read the wrong words, both for and against the product

Re-scoring every saved run (`test-lab/rescore.mjs`, which writes nothing) and checking each credit
that moved against the failure behind it found seven faults in the scorer:

- **A screen name containing a colon lost its route.** "Onboarding: References" was split at the
  first colon. LJ_D04 and LJ_D05 were credited to the wrong failures.
- **An accessibility quote credited a validation defect.** CS_D01 was credited to a screen-reader
  failure quoting "patient, start and end are required". It is now credited to *"accepts an
  invalid end"*.
- **The strip for the test's inputs ran over the joined text.** It removed the clause that starts
  "the submission:". On the joined text, "accepted the submission:" deleted the test's own name,
  so LJ_D01's *"refuses 361 (one step above the maximum of 360)"* scored nothing. Each field is
  now cleaned on its own, and only a sentence that opens with that clause is the inputs.
- **The screen's own name supplied keywords.** The route already answers for the screen. LJ_D05
  (a consent the server does not enforce) was credited to *"Onboarding: Consents: carries an
  anti-forgery token"*, and NB_D33 to a favicon test on *"Payment confirmation"*.
- **A page test named "Title (/address): …" had no route.** Every page-level business rule failure
  could never be credited: the bank's negative amount, third decimal, daily limit and
  simultaneous payments.
- **Keywords matched inside words, and the security category's run-together words
  ("BrokenFunctionLevelAuthorization") were never split.** NB_D14's *"race"* matched *"stack
  trace"* and voided NB_D30. NB_D19's *"authoriz"* only ever matched inside such a category name.
  Keywords now match from the start of a word, and category names are split before matching.
- **Two oracle template phrases are now stripped as boilerplate:** *"when this step is completed
  in order"* and *"the confirmation step it led to"*. NB_D15 was credited on the first and NB_D33
  claimed NB_D11's truncation through the second.

Re-scored from the saved runs, with no keyword list changed:

| Target | Committed | Re-scored | What moved |
|---|---|---|---|
| long-journey | 5/6 | 6/6 | every credit on its own failure |
| clinic-spa, permits-legacy, token-api | 4/4 | 4/4 | CS_D01 onto the cross-field rule |
| northwind-bank | 20/34 | 25/34 | NB_D15 dropped as false; NB_D09–D12, D14 and D31 credited |

The bank still reads 28 by hand. NB_D26 and NB_D27 share one finding, and NB_D34's evidence
matches no keyword. Ten mutations in all, ten caught, one only after a test was added for it.

**Measured live, 2026-12-30, 19:51 to 21:38.** northwind-bank (2,482 tests) and long-journey
(2,612) were started together on one worker. Each run put 30 tests on the queue and held the rest
(*"queued 30 test(s) and is holding 2430 until they are taken"*). Over five minutes in the middle,
each run started **exactly 120 tests**, and the two runs finished within the same minute. Both
scored what they score alone (bank 25 of 34, long-journey 6 of 6, every credit checked against
its failure). No test died with the worker. The gate never had to hold jobs: available memory
never fell below 3.5 GB. What it did not stop is defect 276.

## Defect 276 — one failure screenshot of a page a test had made very wide cost 4.5 GB

The root cause of 274's runaway browser, found in that run. The memory sampler, once it counted
the process Chrome is really called here (`chrome-headless`), showed two spikes: 1.4 GB in one
Chrome at 20:09, and **4.8 GB at 21:11**, with available memory at 3.5 GB. The tests running at
21:11 were page tests on the bank's `/payees`, failing at 25 seconds each, and the worker's log
had *"Screenshot failed … page.screenshot: Timeout 15000ms exceeded"* for exactly those tests.

`/payees` was 32 KB with 98 rows, so payee clutter does not explain it. One cell held **5,000
characters with no space**: a long-input test had typed them into a nickname, and the bank
stores what it is given. The table is therefore 57,813 pixels wide. Every failure screenshot is
taken full-page, and a full-page screenshot has Chrome paint the whole document at once.
Reproduced with nothing else running: one full-page screenshot of a page that size took the
browser to **4,542 MB** in five seconds; a screenshot of the viewport, 40 ms and nothing
measurable. Six workers' slots taking that screenshot at once is the 12:07 crash.

Every full-page capture is now bounded (`util/screenshot-bounds.ts`): the failure evidence, the
crawler's page screenshots and full-page visual baselines. A page within 4096² pixels and 3,840
wide is captured whole, as before; a larger one keeps its top-left, which is what a person
opening it sees first, and the log says it was cut. Through the product's own `EvidenceCollector`
in a real Chrome, the same page now costs about 150 MB over the browser's 795 MB at rest, and an
ordinary 3,000-pixel page is still captured whole. Five tests; three mutations, three caught.

Two things this does not do, named. The 5.3 GB the worker process itself reached at 12:07 did not
recur in either long run here (peak 385 MB); it was most likely the screenshot buffers of several
such captures coming back over the protocol at once, but that is inferred, not observed. And the
bank keeping a 5,000-character nickname is the bank's own defect, which no `NB_D` plants;
whether this run reported it was not checked.

**Measured live after the fix, 2026-12-30, 22:04 to 23:51**, as the same pair on the bounded build
with the bank's 57,813-pixel `/payees` still in place: the largest single Chrome reached **306 MB**
(from 4,788), all of Chrome together 1,728 MB (from 7,991), and available memory never fell
below 8,538 MB (from 3,476). Fourteen failure screenshots were cut to the bound, each logged; no
screenshot timed out, where the run before had them timing out at 15 seconds on `/payees`. The
bank scored 25 of 34 and long-journey 6 of 6, the same credits as before, each checked. No test
died with the worker, and the bank's run had no blocked test, where the one before had five.
