# QA NXT

AI-powered autonomous testing for web applications. .NET 8 control plane, Node 22 browser
worker, React console, PostgreSQL and Redis.

| | |
| --- | --- |
| Start everything | `make dev` |
| Run every test suite | `make test` |
| Prove the product | `./scripts/verify-product` (~40 min, writes reports and a certification) |
| One area only | `make verify-security`, `make verify-continuous-quality`, `make verify-autonomous-qa` |
| The tool's own security, before a release | `make verify-self` (advisories, its package, its own checks at the API and the shipped console) |
| Form-level testing, AI disabled | `./scripts/verify-complete-manual-testing` (~30 min, writes `verification/manual-testing-coverage-report.md`) |
| What each command does | `make help` |
| One target, end to end | `node test-lab/run-target.mjs clinic-spa permits-legacy token-api` |

`verification/multi-target-results.md` is what the product found on four applications of
different shapes. All three small targets are at 4 of 4, from one run in one configuration
with interaction authorised. That it is one configuration is recent: clinic-spa needs the
authorisation, because finding its defect means pressing a control, and the same
authorisation used to cost permits-legacy a defect by approving permits while mapping.
Defect 81 has it.

The large one is at **11 of the 17 its measurement can speak to**, with 5 missed, 11
unscoreable and 4 on screens nothing reached. It read as 10 of 32 with 17 missed until the
join was examined: thirteen defects had keyword lists the oracles' own wording never matches,
so the measurement could not score them either way and published them as the product's
failure. One of the ten was also a misattribution. Defect 61 has the arithmetic. An
unscoreable defect is a gap in the measurement, not a verdict on the product, and the two are
no longer added together.

A security finding count is a count of **facts, not report rows**, and was not until
2026-11-26: freight reported 173 rows holding 17 distinct facts, 151 of them one missing
response header and one cookie attribute repeated once per page looked at. Defect 86. The
small targets' finding figures in `multi-target-results.md` were corrected with it, from
19/23/13 to 11/7/10.

**Freight's write checks were wrong in six ways and four of them were in series**, found on
2026-11-26 by re-measuring after each fix and refusing to believe an improvement. Giving the
anti-forgery check a body the endpoint would accept exposed three further faults behind it,
and each intermediate state was more confidently wrong than the silence it replaced: one run
reported forty findings, most of them false, against endpoints that enforce their tokens
properly. Defects 82 to 87. The product now reports three true write findings on freight that
are **not planted defects** — `/fleet/drivers/new`, `/orders/purchase/new` and
`/routes/planner`, each verified by hand — and on `/routes/planner`, which enforces its
permission and not its token, it reports the missing token and no privilege escalation.

On freight's own security scan, **13 endpoints with no effective anti-forgery check are
reported and all 13 are right** (re-measured 2026-12-21 as r18: 11 routes in 13 rows, checked
against the handlers). r17's "11 of them also reporting a read-only write" no longer holds, on
purpose: freight draws each of those forms for the read-only account, and since defects 121 and
142 a write the application offers to an account is not reported as a privilege violation. The
check stands down and names the screen. r18 also fixed three false findings (defect 240) and says
on every origin finding whether the token stops another site (defect 241). At the default
900-second budget, discovery now reaches 141 pages where r17 reached 219, so FP_D29 needs
`--budget 1800`, where the map completes at 214. Three administrative pages an
operations user reaches were verified by hand at 200 with their content. FP_D29 is found;
FP_D11 is **named as a gap carrying its own address and not found**, because discovery maps as
one identity and the control is invisible and 403 to that one. Defects 88 and 89, and
`multi-target-results.md` has the run history — including that the default 160-page budget
does not reach the adjustment page and the run says so.

**Business rules an owner states are now checked**, which closes the one class nothing else
reaches: an invoice whose fuel surcharge goes on the gross when the rule says the net breaks no
field, raises no error and ties out internally. The owner writes a `business-rules.txt`; the
designer makes one test per rule; the worker parses and evaluates it — never `eval`. Two shapes: a rule
about the figures a screen shows, and a rule about what a submission must be refused (which
sends a request, because the form disabling its own submit button is what is being disbelieved).

Proved live on freight: **four of the five rule-dependent defects found** — FP_D06 and FP_D08 by
calculation, FP_D05 and FP_D09 by submission, each with a paired control that passes. FP_D07 is
**not** found and is not claimed: it compares one row of a rate card against another row's rate,
which needs a third rule shape over a table and across it.

Two things this cost, both worth knowing. Three calculation rules were written and deleted
because they were my assumptions rather than stated policy, and all three failed confidently
against behaviour the application never claimed. And a refusal rule **passed because `ops.lead`
has no `invoice:credit` permission**, so every submission to that endpoint is refused whatever it
carries — only the paired acceptance rule exposed it, and without it FP_D09 would have been
recorded as found. Pair every `expect refused` with an `expect accepted`. Defects 90, 91 and 92.
`docs/user-manual.md` section 5 has the format.

**Coverage is being raised by consequence, not by size**, and every suite is checked by mutation
rather than trusted for being green. Eight services that were at zero now have tests: the quality
gate (37), the application's own settings (64), the healing approval workflow (26), regression
selection (34), failure recording (27), the security scan launcher (35), defect correlation (35)
and the discovery boundary (31). **Forty-two mutations, forty caught**, one unobservable because the property is
held in two places, and **two that exposed weak tests of mine rather than product faults** —
six tests of the exclusion list that keeps test problems from being filed against the
application all passed with the entire list deleted, because their fixtures tripped an earlier
guard. Four defects came out of the exercise: 93, 94, 95 and 96.

**Discovery was filing addresses it invented as screens.** On the demo bank, 14 of 25 pages
were `/api/...` documents and 11 of those had answered 404 — three of them `/api/dashboard/{id}`
addresses that have never existed, classified `dashboard` on the word in a path the crawler made
up, each getting a full page suite. The rule was already written one function away and applied
to endpoints only, so the exploration log's "it is recorded as an endpoint rather than a page"
was false every time it printed. Two parts: an invented address the application denies is not a
page (a dead link the application itself declares still is, so broken links stay reportable),
and a JSON response is kept off the page list rather than labelled — labelling invites the
precision check to exclude documents, and those 11 invented 404s carried JSON bodies, so the
measurement would have passed with the defect in place. Page precision 25/5 extra → 11/0.
Defect 98 has the arithmetic and the eight mutations.

A check was also reporting a product failure for a rule the product is meant to follow: EXEC-013
asserted a trace existed for an execution that passes, which stopped being true when artifact
retention was bounded. Its replacement asserts both halves of the rule and is caught by the
regression that keeps traces for everything. Defect 99.

**There is now a detection rate against an application the product was not built around: 10 of
11.** `SECN-003` abstained because every flaw in the security lab was written beside the check
that finds it, so `test-lab/registry-records` was built the other way: eleven defects chosen by
walking the OWASP Top 10 2021 categories, written into `target.json` before a line of the
application, then implemented to contain exactly those. The lab's own figure is 34 of 34. This
is the first number that is not that, and `verification/blind-target-detection-rate.md` has it
with a cause for every miss. All ten security defects are found; the eleventh needs a stated
business rule, which the ground truth says.

It began at 5 of 11, and the six misses are the most useful part of the exercise: **five were
real product gaps and three were errors in my own ground truth**, two defects being in both
sets. Every one of the three errors made the product look worse than it is. The gaps: no check
for a predictable reset token at all; **two checks that existed but were only ever asked of the
JSON surface** (defect 106); the mass-assignment check, which ran and found nothing because it
sent no anti-forgery token and read the 403 as the field not being applied (defect 107, and the
token was missing from every state-changing check); and UR_D02, which took three fixes in
series and is the one worth reading twice.

**UR_D02 — three fixes, each exposing the next.** Discovery mapped as one identity, so a
registrar-only screen was never seen: not refused, not greyed out, absent from the lecturer's
navigation. Mapping as more accounts then found the two *students* first, because the bound
took the first on the list rather than one per role, and two students see an identical menu —
the bound was doing its job, the choice was not. And once the registrar's screen was mapped,
`authz.vertical` still could not use it: it compared *reads* where a privileged function is a
write, and judged whether a route was restricted from the words in its path. `/grades/override`
reads as ordinary by name, correctly, because widening that list once produced seven false
positives on freight. The check's own comment had already named the right evidence — *a control
the privileged user is shown and the lesser user is not is the application declaring the route
restricted* — and discovery now supplies exactly that. The finding states the whole chain: the
screen is refused to the lecturer (403) and shown to the registrar (200), and the endpoint
behind it answered 200 to the lecturer sending that screen's own form.

It is still not a blind test and must never be quoted as one. I have read these checks and fixed
several; `test-lab/registry-records/METHOD.md` states what that does and does not leave intact.

The headline moved **5 → 3 → 5 → 6 → 8 → 9 → 10**, and once to **0**, which is the part worth
remembering. The join that scores detections was wrong in three ways — two inflating it, one
deflating it (defects 104 and 105). And two new findings carried `severity: 'High'` where the
worker's reporter requires a `severityFactors` object: the scan threw in `toReport`, the job
retried five times, and **29 of 29 checks did not execute** with nothing wrong in any check's
logic, while every unit test stayed green because a stub scanner never runs the reporter. The
contract is now asserted with its required fields derived from the reporter's own source. The
rule that earns: **check each credit against the finding behind it before quoting a detection
count.**

**Discovery maps the application as more than one account.** A crawl holds one identity and what
an application shows depends on who is asking. After the main walk it signs in as the other
accounts configured, in a browser context of its own each time — evidence attributed to the
wrong account is worse than no evidence — re-reads the pages already mapped, and follows
whatever they offer that nothing else reached. Screens found this way carry the account that
reached them. Bounded in three directions, and which accounts, when more are configured than the
bound allows, is decided by **role** rather than position. The primary crawl stays the authority
on the page model, so a run with no extra accounts maps what it mapped before.

**Two projects at once was measured for the first time on 2026-12-02**, because every figure
in this file had been taken from a run with the machine to itself. `clinic-spa` and
`permits-legacy` ran concurrently and each detected 4 of 4, the same as alone, with no
cross-contamination in either direction. What that does *not* establish is a ceiling.
`WORKER_CONCURRENCY` is shared across discovery, execution and security, and each browser wants
about a gigabyte. It now defaults to **6** (an earlier version of this line said 2). Three
projects ran in parallel on 2026-12-21, each at 4 of 4, peaking at 8.3 GB. Storage
is measured rather than guessed — 1,431 MB holds 346 application runs, so roughly **4 MB per
run** of database. **A four-hour soak ran on 2026-12-22: 40 rounds, 120 application runs, 4 of 4
on all three small targets in every round.** API and worker memory stayed flat, the API's health
check never failed, and the worker owned one browser at the end of every round. It took three
attempts. The first two found two leaks in the browser pool, both invisible to detection and
both a gigabyte at a time: a retired browser's cleanup evicting its replacement (defect 242), and
two simultaneous requests each launching a browser, of which the pool kept one (defect 243).
Disk grows by about 10 MB per run including evidence. No multi-day run has ever been observed.
`multi-target-results.md` has it.

**The product has no dependency on a model provider, and that is now enforced rather than
hoped for.** The worker and the security engine contain no model call of any kind; the control
plane consults one in four places, all behind a single abstraction; healing never calls a model
and only records whether a suggestion came from one. The built-in rules engine answers all five
schemas the platform asks for, offline, reporting zero tokens and zero cost so an offline run
is never mistaken for a paid one. What was *not* true is that anything held the claim: five
schemas, five separate tests, and a dispatch ending in "configure a model provider to use this
feature", so a sixth schema added without a local rule would have left one feature dead at the
moment a user reached it with nothing going red. A theory now walks `AiSchemaCatalog.All`, and
reflection checks the list against the schema constants so one left out cannot hide. Defect 110.

**Three further faults came out of reading the registry's own findings for false positives**,
which is worth doing after every improvement. `requiresAuthentication` was true for every page
in an authenticated crawl — its comment said a page was treated as behind authentication if
reaching it *required* a session, and the code established only that the crawl *held* one — so
a password-reset page that is public by design was reported as leaking protected data. Discovery
now asks, one credential-free request per mapped address, and the probe can only ever clear the
flag, never set it. `authz.missing` was also being assigned to addresses observed answering
*without* credentials, where its CWE-862 claim cannot hold. 84 attack-surface tests passed with
that assignment present and 84 passed with it deleted, so the behaviour was held by nothing.
Defect 108.

And `auth.session-lifetime` had never run on any application: it posted JSON to a hard-coded
`/api/session`, so every form-login application answered 404 and the check reported "Sign-in
failed (404)" — its own assumption, read as the application's fault. Zero tests covered it.
**That is the third check lost to one pattern** — the lockout probe's control had no password,
the sign-out check read its witness from a page that answers 302 empty — each a check doing its
own sign-in by convention instead of asking the engine, which establishes it. Defect 109.

**Two faults that would have met a new user first were fixed on 2026-12-09, before handing the
product to anyone to test.** Both were known and named rather than measured, and both turned out
to have a sharper cause than the guess.

The session probe answered **on sight**: it opened the current page in a second tab, watched for
eight seconds, and returned "this application signs out on a page load" the moment it first saw a
password field. An application that paints its sign-in screen and then replaces it once it has
read a token out of storage — the ordinary shape of a token sign-in, not an edge case — therefore
answered no from the first frame, discovery stopped loading addresses for the rest of the run, and
roughly one run in ten published a whole application as **three pages**. The answer is now the
state that *held* for two seconds rather than the state that appeared, and the restrictive answer
has to reproduce before it is cached. Proved in a real browser against two applications differing
in one thing: restoring reads as signed-in at 2.96s, staying on the sign-in screen reads as
signed-out at 2.17s, and the old loop calls the restoring one signed-out in **163ms**. The common
case also got faster, from eight seconds to about 2.25. Defect 130.

And a **finished execution could be restarted by the job that outlived its run**. Cancelling a run
was refused; a run that was killed or abandoned was not. The reaper ends those executions as
Blocked, recording "it never ran, so it says nothing about the application", and nothing stopped
the next worker to claim one of their queue entries from setting that finished execution back to
Running and testing for real — hours later, overwriting an honest record with a second verdict.
That is why 2,742 orphaned jobs held a queue for two hours and got a live run reaped at twenty
minutes. The rule the worker-token controller had already written down one file away now applies
to starting as well as renewing, and `Running` stays startable on purpose, because a redelivered
job after a browser crash reports started again: the refusal test is **paired with an acceptance
test**, per defect 92. Defect 135. What it does not do is purge the queue, which is named rather
than guessed at.

**`./scripts/verify-product` is at 770 passed, 0 failed, 4 not verified of 774, overall PASS,
and the certification reads CERTIFIED on 10 of 10 questions** (re-measured 2026-12-15, 2758s,
after the whole 149–161 chain). All eight gates pass: Functional, Discovery, AI, Self-healing,
Security, Reliability, Failure detection, Evidence. `./scripts/verify-security` reads **244
passed, 0 failed, 1 not verified of 245**, detection **34 of 34** with 0 false positives,
traceability **90 of 90**, and all 18 constraints mapped to a requirement and to tests that
passed.

**That re-measurement is also where defect 161 came from, and it is the point of running it.**
`verify-security` first came back **241 passed, 3 failed** with detection at 33 of 34, and all
three failures were one cause and the cause was mine: defect 155 *removed* the conventional
`/api/password-reset` rather than adding the application's own form to it, and the security lab's
reset is exactly that address with no HTML form anywhere. The fix gained the form shape and lost
the API shape. Both are tried now and the result says which answered. The test I wrote beside 155
had asserted the regression — *"no reset form means no reference, stated as that"* — and passed,
freezing the loss as intended behaviour. **A convention replaced is not the same as a convention
outgrown.**

Five of the nine earlier abstentions became passes because the work behind each was done, and
each was checked against its own evidence line rather than taken on the count moving in a
pleasant direction. The four that remain each carry a reason: no hosted model provider (which
is deliberate), Firefox and WebKit uninstallable here, and DOM XSS from a suite that drives the
engine directly where the engine holds no browser.

**A gap listed as tracked that nothing tracks is worse than an untracked one**, and three
published reports carried one: `SECW-N001` was named NOT_VERIFIED in all three while existing in
no suite — its question is answered by `SECW-018`, which passes. Two faults behind it. The
traceability matrices are generated artifacts that a full product run never regenerated, so a
45-minute run left two documents describing an older one; `verify-product` now writes both. And
`traceability.mjs`, whose whole purpose is to stop a matrix disagreeing with reality, seeded its
"this id exists" set from **every run ever recorded** — making a deleted check indistinguishable
from one built at run time, so the dead id's own history vouched for it and the BROKEN REFERENCE
this file exists to raise could never fire. It now reads the current run, with a RETIRED
REFERENCE category kept apart from a typo because the two need different fixes. It had no tests
and could not have had any — the results path was hard-coded — so `--results` is a flag for that
stated reason. Nine passing checks were also claimed by no requirement at all, `SECN-001` among
them (*a scan against authorized production reads and writes nothing*), which the same output had
been printing unread. Defect 145.

And two sweep checks had **never run under the script named security**: `verify-security` set no
intervals, so `SECW-N002` and `SECW-N003` abstained every time, each printing the exact fix in its
own text. It now sets them and restarts the API rather than starting it, which is the bug
`verify-product`'s own comment warns about. 242/0/3 became 244/0/1.

It read 752 passed / 9 failed / 10 not verified / FAILED earlier the same day, and **all nine
failures were the measurement rather than the product** — which is why the rule on this file
holds: a failing check is a question, not a verdict. Three were the sign-out check having no
address it could draw a session comparison against and refusing to establish a sign-out that
declares itself (defect 113, and the lab rate went 33 of 34 to **34 of 34**). Six were golden
checks that located a decision by matching its summary prose, where agreeing the product's
counts with its nouns had left nothing to match (defect 114). The count is 762 rather than 761
because `SECN-003` now answers instead of abstaining.

The nine not verified are abstentions with a reason each and must not be read as passes.

Two of them have since changed meaning, and the distinction is worth keeping straight.
`GEN-016` abstained because no hosted model provider is configured. The product is
deliberately independent of one, so that is no longer a gap: the suite above it measures the
rules engine, which *is* the product rather than a fallback.

`SECN-003` **no longer abstains**, and it is the ninth abstention rather than the tenth. It
used to say the question was not measurable, which was right about the security lab — every
flaw there was written alongside the check that finds it, so a rate measured there describes
the lab, and `SECR-001` still says exactly that. It was stale about the product:
`test-lab/registry-records` was specified the other way round and gives **10 of 11**.

The check now reads that measurement and **audits it rather than quoting it**, because the
join that scores detections was wrong in three ways once before (defects 104 and 105, two of
them inflating the rate). It recomputes the headline from the per-defect verdicts, requires
every claimed detection to carry a route and a message, and requires the verdict list to cover
exactly the defects `target.json` declares — a record scoring ten of its own choosing is not a
rate. Four mutations of the record, all caught; the one that matters credits the real miss with
no evidence, and the audit holds the count at 10 and marks the record unsound. What the check
states in its own detail is what it did **not** do: it did not re-measure, and the target is
not blind.

The rest are the environment or a deliberate default. Firefox and WebKit cannot be installed
here because the Playwright CDN is blocked. Production security scanning and the schedule and
sweep paths are off by default. That line used to say the permitted paths were exercised
nowhere, and it is stale: `verify-security` runs all three permitted paths (`SECW-018` for
production, `SECW-N003` for the schedule, `SECW-N002` for the sweep) and they pass, as do
`SCH-001` to `SCH-007`.

**An earlier eleven `verify-product` failures were worked to a cause each, and four of the
eleven were the product.** The agent generated no API tests at all, on any application, because
the UI phase asked for the whole test budget and the API phase works out what it can afford by
subtraction: once the page and form designers grew able to fill a budget, that subtraction
reached zero. A quarter is now held back when the plan includes API testing. Defect 100. Four
were the measurement: the lockout probe's positive control was never given a password, so it
never ran, so the check fell back to a heuristic that reads every correctly-behaving sign-in as
an endpoint that is not listening — the security detection rate is **34 of 34** rather than 33,
and the missing one was never the product's (defect 101); and a scan check looked for the shape
of a bug rather than the property, and caught an honest zero (defect 102). One was the
environment — `PERF-001` read `0 pages` because the container had restarted without the
Playwright shim, the exact failure this file warns reads like a product fault. Two had already
stopped failing. A measurement wrong four times in eleven cannot be read without investigation,
which is why 99, 101 and 102 are numbered with the product's own defects.

One line in the crawler was destroying the evidence every API contract check rests on, on a
timing race: a repeat observation that could not read its body overwrote the only sample ever
captured, so eight checks in `verify-product` reported `undefined` rather than an answer. The
status and the sample now move together or not at all. The pairing rule had been fixed once
before (BUG-0040) and was held by nothing but a comment; it is now four asserted properties,
each confirmed by a mutation. Defect 97 has the three-way trade and the flaky fixture that
nearly shipped with it.

Control plane: **2266 unit tests and 135 integration tests**, from 1839. Worker: **1021 passed and 26
skipped** of 1047, from 861. Security engine: **575**; the last coverage
measurement, at 861, read **66.5% of lines and 85.6% of functions**, from 63.6% of lines, and
coverage was re-measured at 878 tests and read **65.28% of lines and 83.74% of functions**, slightly below the earlier figure rather than above it. Two things the percentages do not say. The
*decisions* already lived in pure classes that were well covered (the failure classifier at 72%, regression scoring
at 96%, the bug-report renderer at 88%) and it was the *orchestration* around them that had
nothing; and the worker's four largest remaining gaps — `page-extractor`, `form-extractor`,
`visual-runner`, `accessibility-runner` — run inside the browser page, where V8 coverage in the
Node process cannot attribute them. They are tested; the instrument cannot see it.

**A retail banking application was built to measure a domain the product was not built around**,
34 defects chosen and written into `target.json` before a line of the application existed. It
found **10 of 34**, and the number is worth less than the breakdown. The driver's strict scorer
also printed 10 and **two of its ten were wrong** — one finding credited to two defects, and a
CSRF finding credited to a frozen-account defect — while two true detections it could not score
were a cookie finding whose address drifts between runs and an XSS finding whose wording my own
keyword list never matches. Same number, a different ten, and the rule earns again: check each
credit against the finding behind it.

Five of the ten are things a scanner finds. **Four are not**: three are arithmetic that balances
internally and breaks a stated policy (`rebateapplied == interestnotyetcharged` → **0 ==
374.79**), and one is an authorization chain that needed the application mapped as four accounts
before the question could be asked at all.

**Seventeen of the thirty-four sat behind one three-step payment wizard**, which the product
tested the first step of — 27 tests — and did not drive through. That was the single biggest
named limitation, recorded as defect 70, and it is **closed for the shape that matters** as of
2026-12-09.

There are two shapes of wizard and the engine handled one. A wizard held in one form with its
fields in groups was covered well. A wizard spread over **one page per step** — `?step=1`,
`?step=2`, `?step=3`, each its own form, Back as a link, the part-finished state on the server —
is the shape banks build payment flows out of, and every page of it is reachable only by
completing the page before it. Nothing joined those pages, so each step's suite opened that
step's address directly and tested whatever the application renders for someone who arrived with
no state: on this target, step three opened directly is a confirmation screen with an empty
amount.

Discovery now records, as an **observation**, the address it arrived at after filling a step's
form and pressing its submit — a form's action says where the request goes, and only the
application says where the user ends up. `WizardChain` joins those into a chain and refuses by
name everything it will not join: two different forms leading to one page, a form leading to its
own page, a cycle, more than six steps, a step with nothing to press. An edge only counts where
the flow says it is one, so a search box submitting to its own query is not called a flow.

The fix is **one change, not a handful of wizard tests**: the prologue of all 60 test shapes
drives the flow to the step under test, so the calculation oracles, the stated business rules,
accepted and refused, boundary values, accessibility and the security probes — all already
written, all being pointed at a screen nobody reaches — now apply to every step. For a form with
no chain the prologue is exactly the single navigation it always was, which is what makes it safe
to turn on. A prologue that does not arrive reports **blocked**, not failed: judging the
application from whichever screen the browser landed on would be inventing a defect.

One new question needed more than one step to ask. `assertStepCarriesAnswers`: does this step
still hold what the earlier steps were told? Three outcomes, including no verdict for a step that
summarises nothing, because a bare "Confirm payment" button is a correct design as well as what a
screen that lost everything looks like.

Measured on the target it was named against. The wizard's four addresses are all mapped, the
chain is complete, and the tests across it went from **27 on the first step and nothing past it**
to **141**: 27 + 27 on the two addresses of step one, 66 on step two, 21 on the confirmation
step that previously had none. **87 of them carry a prologue** that drives the flow rather than
opening an address that renders an empty screen.

**NB_D31 is now detected, and the scorer still cannot credit it.** The back-step test fails with
the best evidence in this measurement — *"its own field for Amount (£) (QANXT-8303df6b) is empty.
The screen carries the control, so a value missing from it was dropped between the steps"* — and
a passing paired control beside it, so the failure is about going back and nothing else. Four
defects then claimed that one finding and the shared-evidence guard voided all four: NB_D31
legitimately, on "steps", and NB_D10, NB_D11 and NB_D12 on "amount" and "empty", which are not
distinctive of a negative value, of decimal truncation, or of a required field unenforced on the
server. Their lists are left exactly as written. Editing ground truth after seeing the result, in
the direction that improves the score, would make every figure here worthless. So the bank reads
**11 of 34 by the scorer and 12 verified by hand**, with NB_D31 recorded as
detected-but-unscoreable — the same class as freight's thirteen.

**The oracle took four runs and four verdicts**, which is the more useful fact about this work
than the count. Run 20 could not reach the defect because the walk went forward only. Run 21
passed because the asserted value, the synthesiser's "QA NXT test", is a substring of that lab's
own page footer. Run 22 abstained because one lost value is indistinguishable from a screen that
summarises nothing. Run 23 failed, correctly. Every one of those was found by measuring against a
real application and none by reading the code, while `verify-product` kept passing and all 23
mutations kept being caught. The walker itself was right from the first build. Defects 136 to 141.

**Four further faults came out of running it rather than reviewing it**, and they are the
useful part. The **route-shape cap was eating the last step of every wizard** — a wizard's steps
are instances of one route shape, the default allowance is three, and `?step=3` was skipped with
the log saying so and nothing else (defect 137). The **GET-form filler was handed a Playwright
selector the page cannot parse**, so it threw, the throw was swallowed, the required field stayed
empty and the click did nothing — meaning defect 129's fix only ever worked where the Continue
button carried an id or a test id, silently (defect 138). And a **confirmation step is a submit
over hidden fields with nothing to type into**, so the form extractor dropped it and the most
important screen in a payment flow got no suite at all (defect 139). And one of my own new rules
fired on a non-ambiguity: the application serves step one at two addresses, so two forms really
did lead to step two, and they were the same form — collapsed now by key and shape, with the
canonical address taken so the prologue is the same every run. Defects 136 to 139 have each with
its evidence.

**Seven product defects came out of it, 119 to 125, and an eighth guard.** Two were whole
capability classes silently absent: **no stated rule about a rate could be evaluated at all**,
because a percentage was not read as a figure (interest, APR, fees, margins, tax bands — the
ordinary case in finance), and **object-level authorization, OWASP API1, was never asked of a
page**, so an application serving its records as HTML got none of it. Four false positives were
found and named, three of them `authz.readonly` claiming a privilege violation at *confirmed*
confidence from a configuration label with no evidence the application restricted anything.

Defect 124 was the **fourth** instance of one shape — a check that works, a surface nobody
pointed it at, nothing red, a report that reads as complete — after 54, 98 and 106. Each was
found by pointing the product at an application shaped differently from the last, which does not
scale. Defect 126 is the answer: `WhichSurfacesEachCheckReachesTests` freezes which checks each
shape of page surface is offered, and asserts that **every check in the catalogue is either
reachable from a page or named as one that is not, with a reason**. Reverting 124 fails two of
its four tests. It covers the page shapes only; forms, endpoints and links are the next step and
are named rather than done.

Three of my own errors are in `verification/banking-target-measurement.md` beside the product's,
because they are the difference between a 10 and a lower number: two ground-truth route errors,
and one rule written against a field the screen does not have. The product's refusal said exactly
which field was missing and listed what was there, which is the model for what it should do when
it cannot answer.

**Two more checks were pointed at the wrong thing, and one of my own diagnoses was wrong.**
`authz.readonly` withdrew its claim whenever the witness screen was served to the read-only
account — but *"this screen is served to you"* and *"this control is offered to you"* are
different facts, and only the second makes a successful write unremarkable. It now reads the
screen as both identities. The fix as first written read `response.body` where the scanner's field
is `responseBody`, so it would have answered "shown to nobody" on every application, silently; a
mutation caught it and the old test could not, because it counted requests instead of asking what
the gate concluded. And `request.upload` had **never been asked of a form that declares a file
input** on any application: a form's multipart enctype is narrowed to urlencoded on purpose so the
write checks send a parseable body, and that narrowing was also deciding whether the upload
question got asked. The page got the check instead, and the check POSTs to its target — a page
route, which is not where an upload is accepted. Defects 142 and 143.

143 is the first of that class **found by asking a question rather than by meeting a differently
shaped application**: defect 126's guard, extended from pages to the whole surface builder, asks
whether every check in the catalogue is offered to some surface or named as one that is not. 54,
98, 106 and 124 each cost a target to find. It also found two holes in my own fixture set, which
is the guard working.

The correction matters more than either fix, and **I got it wrong twice in opposite directions**.
clinic-spa came back 3 of 4; I called it a regression. First correction: there was no regression,
the run had no `--destructive` flag, and defect 81 already records that clinic-spa cannot reach
4 of 4 without it. True — and it went on to say the endpoint was never discovered so no gate could
have saved the detection. Re-running *with* the flag disproved that: 7 endpoints instead of 6, the
"nothing reached" line gone, the cancel route mapped, and `authz.readonly` still not executing. The
gate was independently costing the detection all along. Both halves were true and I asserted each
in turn as the whole story. **The lesson is not "check the configuration" — it is that a correction
written before the measurement that would settle it is just another guess.** Both are left standing
in the defect record, the over-correction in front of its own correction, because deleting it would
hide the second mistake while advertising the first.

The right refusal then named the next fault. On a **client-rendered** application neither copy of
the screen can name the endpoint — the response is a shell and the control is drawn afterwards — and
abstaining there is wrong: that is *no screen carrying this control was identified*, which the
check's own no-witness branch already exists for and already reports at `likely` rather than
`confirmed`. The gate is now three-way: the screen offers the control to the read-only account
(inconclusive, defect 121's case); it offers it to the writer and not to them (the finding,
confirmed); or nothing can be read off it (the finding on the configured role, likely). Checked
against the bank's three false findings before changing it — their screens do name their endpoints
and are served to the auditor, so they still stand down. One of my own tests, written an hour
earlier, asserted the abstention and had to be replaced rather than relaxed.

Measured both ways, which is the only reason it is in this file. clinic-spa goes **3 of 4 → 4 of 4**
on the same `--destructive` configuration, engine before versus after, with the finding reading
`likely` and saying *"No screen carrying this control was identified, so that the account may not
write rests on the read-only role it is configured with rather than on anything the application
says."* And the regression it could only fail by causing — bringing back defect 121's three false
findings — did not happen: `northwind-bank` reports **exactly two CWE-269 findings on the whole
application and both are planted defects** (NB_D19 and NB_D18, the admin freeze and adjust
endpoints, both `confirmed`), while `/disputes`, `/payees` and `/password-reset` carry no privilege
claim at all. The headline stays 11 of 34, correctly: the credit for those two already belonged to
`authz.vertical`, so this corroborates rather than double-counts. All three small targets re-read
**4 of 4**.

**The evidence that would make it `confirmed` now exists, and nothing reads it yet.** That
sentence used to say the per-account control difference was the one thing nothing captured. It is
captured, in two halves, both proven against a fixture of clinic-spa's exact shape:

- **Which address a control calls**, which is invisible in markup — clinic-spa's Cancel is a
  button whose endpoint lives inside a click handler. Recorded as a set difference across the
  press: what is new after the click is what the click revealed. An address the page fetched on
  its own is not attributed, because an attribution that might be wrong is worse than none when a
  privilege claim rests on it. Defect 146.
- **Which accounts a screen offers it to**, read in a real browser for every account including the
  primary one, so the comparison is between two readings taken the same way. Hidden and disabled
  controls are not counted as offered: an application that draws every action and hides the ones
  you may not use is declaring the restriction just as clearly, and counting them reads it
  backwards. Defect 147.

147 is the one worth reading. Mapping as more than one account — described at length above, and
the reason UR_D02 was detected — **returned before doing anything whenever the session lived in
the page**. clinic-spa's own log: *"2 further accounts were configured, and the application was
not mapped as any of them"*, and clinic-spa's planted defect is precisely a control one of those
accounts is not shown. The capability excluded, by construction, the shape of application it was
most needed for. The reason it gave was wrong: `navigateInApp` moves by the application's own
links and router, never by a document load, and this crawler had used it for in-app sessions all
along, one file away.

**Both halves are now carried into `authz.readonly`, and clinic-spa's finding reads `confirmed`.**
Discovery → ingest → two columns → the attack surface → the scan job → the worker → the engine.
The surface supplies a verdict only where it is a *comparison* — shown to at least one account and
withheld from at least one other, both read in a browser on the same screen — and the engine
prefers it over fetching the screen, sending no screen request at all when it has one. Absence
means nothing was read, never "not restricted": the check falls back to the weaker evidence and
says which it used, so a claim is never stronger than what established it. Defect 148.

> `CWE-269` · **`confirmed`** · `POST /api/appointments/apt-1/cancel` — *"The application declares
> this restricted in its own interface: on `/schedule`, as it renders for each account, the
> "Cancel" control is shown to the primary account (dr.okafor), clinician nilsen and withheld from
> reception — and the endpoint that control calls accepted the write anyway. Both readings were
> taken in a browser, on the same screen, so the difference is the account and nothing else."*

The regression it could only fail by causing did not happen: `northwind-bank` reports **exactly
two CWE-269 findings, both planted defects**, 11 of 34 unchanged, and defect 121's three false
routes carry no privilege claim of any kind.

**Then the same evidence was held to a weaker standard than the fetch it replaced.** A set
difference over the accounts says the control is restricted to *somebody*; it does not say it is
restricted from the account under test. A control shown to the administrator and to the auditor
and withheld from a clerk satisfied the gate, so the auditor — who is shown the control — would
have carried a `confirmed` CWE-269: defect 121's false positive arriving through better evidence.
The fetched path had always asked this per identity. Found by reading, one commit after 148, with
nothing red and every target unchanged. **Six mutations, six caught**, and the fixture that proved
148 was itself the bug: it asserted a confirmed finding about `reception` while the account under
test was `auditor sima`, and passed. Then the first three fixtures written for the fix passed
under every mutation, because each failed the gate twice over. Defect 149.

**`authz.vertical` now reads the same evidence, and that half is unproven live and must not be
quoted.** The fetched comparison can only see a screen refused outright to the lesser role, which
is how UR_D02 was found; a screen served to both roles with the privileged control drawn for one
of them is the same declaration and was invisible. The branch is wired under a stricter condition
— each identity on the side the finding says — with five mutations caught. What holds it is only
fixtures: the reading reaches an endpoint through a control attributed across a *click*, which on
the lab means `clinic-spa` alone, and clinic-spa configures no `privileged` role. On
`northwind-bank`, which does, `/admin` is refused outright so the fetched ground decides and the
run reports **the same four privilege findings as before**. The new path changed nothing anywhere
it could be measured. Defect 150 names the target shape that would prove it.

**Reading the demo bank's 28 findings one at a time found five more faults**, which is the
exercise this file names as worth doing after every improvement and which found 108, 121 and 142
before. All five were in what the product *published*, not in whether it detects:

- **Five different weaknesses under one weakness id.** `checkSecurityHeaders` hard-coded
  `CWE-1021`, clickjacking, for every header it reports, so a missing script-source policy,
  unprevented MIME sniffing and referrer leakage all arrived as clickjacking. A CWE is how a
  finding is routed, grouped and mapped to a compliance control. The lab's own ground truth
  carried the same error, so the golden check had been passing by agreeing with it — the fourth
  error found in my ground truth and the first in the direction that makes the product look right.
  The check had no tests; eight mutations, eight caught. Defect 151.
- **A finding that named an address it never requested.** `authz.bola` is handed whatever address
  the crawl reached and probes the owner's declared resource, so a finding about
  `/accounts/acc-1001` was filed against `/accounts/acc-2002`. It now names the route,
  `/accounts/{id}`, which is also what the ground truth names. Defect 152.
- **A 200 described as a refusal**, about the one screen that is public by design: `refusal`
  reads a password field as "credentials please" and was never asked whether the sign-in page
  itself was what was requested. Defect 153.
- **The crawler typed a word into an amount field.** The bank's payment wizard mapped as
  `?step=3&amount=qanxt`, which exists only because the bank accepts it; an application that
  validates its amount never reaches step two and the run says nothing about why. Defect 154.
- **The third check in one family doing its own discovery by convention**, after 101, 113 and 109:
  `auth.reset-reuse` posted JSON to a hard-coded `/api/password-reset` and reported *"the reset
  token is not returned in the response, which is correct behaviour for a real application"* — its
  own convention, read as the application behaving well. Defect 155.

**All five are proved live**, across two bank runs. The headers report `CWE-1021`, `CWE-200` and
`CWE-693` twice; the BOLA finding reads `/accounts/{id}`; the wizard maps `amount=1`; and
`authz.vertical`'s note on the sign-in page went from *"is refused to customer okafor (200) and
shown to supervisor vance (200)"* to the correct *"is shown to customer okafor as well as to
supervisor vance (200 and 200), so the application is not declaring this function restricted"*.
Same 28 findings otherwise, **11 of 34 unchanged**.

**Reading the same run's failure list found three more**, and the first two are the same lesson
pointed at the test suite rather than the scan.

**Defect 156 — a log line claimed a record that did not exist.** `71` of the bank's failures read
*"No element matched testId=adjust-account"*. The crawl's own log says *"1 screen was reached as
supervisor vance and by no other account in this run: /admin. **Each is recorded with that account
against it**"* — and `reachedAs` reached no contract, no column and no consumer, the same false log
line as defect 98. Nine screens reached only as a teller or a supervisor got full page suites
designed from controls those accounts are shown, and execution signs in as the one identity
configured for it, a customer, which is refused all of them. They were classified as test problems
rather than filed against the application, so nothing false was reported — and the screens counted
as covered while 71 report lines said nothing. The column now exists and a screen only another
account reached is a **named gap carrying the account**, beside the branch that already does this
for a JSON document. Proved live: 960 designed tests became **868**, with nine gaps naming
`teller duarte` and `supervisor vance`. Testing those screens as that account is the larger change
and is named rather than done.

**Defect 157 — a 202 called a refusal**, found by the fix that made the question reachable.
155's next run moved the abstention from *"the reset token is not returned in the response, which
is correct behaviour for a real application"* to *"the token was not accepted even once (202)"*. A
202 is an acceptance; `status !== 200` called every other success a refusal, the
POST-redirect-GET an application rendered on the server included. Both uses now go through
`stateChangeAccepted`, which exists because `checkReadOnlyWrite` read this wrong **in both
directions** on freight.

**Defect 158 — the same sentence classified two ways, and the wrong verdict was the confident
one.** *"The page can be scrolled sideways by 313px in a 390px-wide window; the element reaching
furthest is nav.nav"* was `ApplicationDefect` at confidence 70 **thirty-four times** and
`AuthenticationIssue` at confidence 85 **four times** — same action, same screen, same application.
The four had recorded a 401 somewhere in the execution, which on an application that polls its
session is a matter of timing. `AuthenticationIssue` carries `IsLikelyApplicationDefect: false`, so
four real layout faults were filed as not the application's problem next to 34 filed correctly. A
page that can be scrolled sideways by 313 pixels has rendered, so the four assertions that reach a
verdict only by *measuring* the page are a closed set for which a refused call is a fact rather
than an explanation. The count rule's own comment had told this story one radius in (BUG-0015).
Four mutations, four caught, and the paired case is the point: an `assertText` that read a value
**is** still explained by a 401 one step earlier.

**Defect 159 is the most uncomfortable entry in the record: a dead check hiding inside the guard
built to catch dead checks.** `passive.misconfiguration` probes `/debug`, `/files`, `/app.js.map`
and `/.env`. It reached no surface and **never ran on any application** — and
`WhichSurfacesEachCheckReachesTests`, written after 54, 98, 106, 124 and 143 each cost a target to
find, listed it as reaching nothing with the reason *"asked of a response's own headers rather than
of a surface"*. True of `passive.cors`; false of this one, which issues four GET requests of its own
and reads no header off anything. The guard's own comment says *"the list is short on purpose — a
long one is the defect wearing a comment"*; a short one carried one.

It was also unsound, so wiring it up alone would have made things worse. `status === 200` was the
whole test, and its own comment admitted the cost: *"an application answering 200 with its index
page for every unknown path would satisfy it"* — which is every SPA. Driven against `clinic-spa` in
a real process it reported **four findings, all false**, including `CWE-538` *"An environment file
is reachable"* with credentials as its impact. A **control** (one request to an address that cannot
exist) and a **content test** per artefact now decide it. Measured against three running
applications: clinic-spa **4 false → 0** with the reason stated, the security lab **2 planted → 2**
now corroborated, the bank 0 → 0. Nine mutations, nine caught, two of them only after the fixture
was rewritten — every wrong body in the first set was the application shell, so `JSON.parse` threw
and the source-map test passed with both required fields deleted.

**Two silent no-ops came out of building it, both reported as success, and they are worth more
than the feature.** A hand-written migration logged *"No migrations were applied. The database is
already up to date"* and created nothing — `dotnet ef` is not installed here, and a migration is
only a migration if it carries `[DbContext]` and `[Migration]`, which scaffolded ones get from a
generated Designer partial. And `lab-ctl.sh` does not manage clinic-spa, permits-legacy or
token-api at all — they carry their own `start` in `target.json` — so a run that looked ordinary
measured nothing and still wrote a result file. Both caught by checking the thing itself,
`information_schema` and the head of the log, never by an exit code.

**Five weak fixtures of mine in one day, every one found by mutation and none by reading** — two
in 144, one in 146, two in 147. The shape never varied: the failure case is easy, because the
defect tells you what it looks like; the case that has to be *chosen*, the control or the paired
acceptance, is the one I got wrong. Among them a fixture that kept its session in a cookie while
the test claimed to be about a session living in the page, so the branch under test was never
exercised and the mutation passed. That pattern is worth more than any of the individual fixes.

**Reading the bank's gaps and failure list again found eleven more, 164 to 174, and every one was
the product misreporting rather than missing a detection** — the headline stayed **12 of 34**
throughout, the same twelve each run. What changed is what a reader of the report is told: the
bank's failures fell from **157 to 74**, and what remains reads as the application.

- **Three published gaps contradicted their own design** (163 to 165's pattern): a form told to
  "record its business rules" that the owner had already stated and the page tests check (164); a
  filter probe that read what a person sees beside a field instead of the name the form sends it
  under, so it had **never been stored on any application** — the bank's search went unrecognised
  and freight's would have been probed as `?Search=`, which it ignores, and passed proving nothing
  (165); and a gap saying a page was reached "by its address" when discovery had clicked to it (171).
- **A listing's rows were stored as one control** (166): ingest keyed elements by test id alone,
  and rows share theirs, so every row but the last vanished along with the click paths through
  them. Told apart by name, then position — position alone was the first version and handed a
  closed account's record to the row that moved up.
- **Two kinds of screen were tested that could not be.** A plain-text download got a page suite and
  failed accessibility for the wrapper Chromium draws round a text file (167); and the supervisor's
  two forms on a screen only the supervisor is shown got **72** tests, run as the customer — the
  form-side half of defect 156, which had only been fixed for pages (168).
- **Two failures were blamed on the application by evidence that was not about it.** Chromium's
  own *"Failed to load resource: 403"* was counted as a script error, so a screenshot timeout on a
  refused screen read *"the front end probably failed to render"* (169); and re-analysis on the
  rules path never wrote its verdict back, so on an offline installation it could not change an
  answer (170).
- **And the one most worth reading: a passing test that had checked the wrong screen** (172, 173). A
  navigation path pressed a wizard's *Continue* without filling the form, stayed on step one, and
  its *"How much?"* heading assertion passed on step one's heading through a positional fallback —
  `main > h1` is a place, not a heading. Its sibling clicked *Manage payees* where *Back* should
  have been and blamed the bank for the URL. A positional fallback must now answer to the name the
  test expects, and a click path stops at a form's submit. Last, a test that could not leave a
  select empty reported the bank for accepting the default — as an application defect, beside a gap
  in the same design saying it could not be tried (174).

**The bank's remaining misses were then worked one at a time, and it reads 19 of 34 by the scorer
and 20 by hand** (2026-12-20, defects 183 to 192). Seven new detections, each checked against its
finding: an object-level read through a literal address found on the owner's own record (NB_D17),
the payment's anti-forgery check reaching the confirmation step once hidden fields are sent
(NB_D25), a card number filed as exposure rather than encryption (NB_D29), a resubmission replayed
through the browser's own request and answered with a second reference (NB_D13), a stack trace from
a malformed amount (NB_D30), and a reference reflected on the payment answer and stored raw on
`/transactions` (NB_D26, NB_D27 — the scorer credits NB_D27 on the reflection, which is the wrong
finding; the right one is in the same scan on an address the ground truth does not name).

Two things worth remembering from it. **NB_D31 had silently stopped being asked**: defect 154
correctly stopped typing a word into an amount, which left the payment wizard with no field to mark,
and every wizard test stayed green because their fixture still typed the amount as text — the shape
the live bank no longer had (defect 192). It was found by checking the scorer's list against the
runs. And **business rules gained `unchanged <figure> on <screen>`**, so a refused submission is
checked for what it left behind; a change has to reproduce before it counts, because another test
paying from the same account would otherwise read as the defect. NB_D15 is proved against a reset
bank with a passing control, and reads not evaluated in a full run because the scan's own probes
leave the balance at £NaN first. A screen printing £NaN was a defect class nothing in the product
looked for; every page is now asked for values its code failed to produce, and that screen fails
on it while a reset bank passes (defect 193, 11 mutations caught).

Two runs later it reads **21 of 34 by the scorer and 23 by hand** (defects 194 to 198): an API the
owner declares in the knowledge box is now on the attack surface (NB_D20), a daily limit can be
stated as a sequence of submissions (NB_D09, which the scorer cannot credit because it reads only
security findings for it), and a modal drawn as a plain `<div>` over a backdrop is reported when it
is not announced or lets focus out (NB_D32). Path traversal joined the catalogue as `injection.path`,
proved over HTTP against a flawed reader and its corrected twin, and not yet measured on a lab
target because none has a file parameter. The three small targets re-read 4 of 4 on that build.

**Object-level authorization is now asked of writes, and the stranger is always a stranger**
(defect 199). A PUT or PATCH address is asked whether another account can change the record, with
the owner's own write read back first as the control and the original value put back after; on the
registry it found bako changing chen's record through `PATCH /api/students/{id}`, a real flaw the
ground truth does not plant. The same work found the read check casting student ahmed as reading
"lecturer chen's" `stu-1001`, which is ahmed's own record: two accounts declared it and the second
was chosen by position. Every target re-read unchanged (registry 10 of 11, small targets 4 of 4,
bank 21 of 34). **Host header injection** joined the catalogue as `request.host-header` (defect
200): an absolute address built from a forged `X-Forwarded-Host`, proved over HTTP against a
trusting server and its twin.

**Fourteen checks a tester runs by hand were added on 2026-12-20, 201 to 214**, each decided by a
control and proved against a real server and its corrected twin: session fixation, default
passwords (three pairs, never a configured name), a password sent by GET, subresource integrity,
nine more files that should not be served (each decided on content), a password sent in clear, a
change-password form without the old password, response splitting, a session value in a link,
GraphQL introspection, a session cookie on a parent domain or kept for months, and credentials in
the page's own scripts. **Three of them were wrong on first contact with the labs and every one was
defect 109's shape** — a refusal or a missing endpoint read as the application's answer: default
passwords read token-api's 404 as clean, GraphQL read permits-legacy's 401 wall and a dead port as
"no schema". No lab reads differently for any of them; the small targets re-read 4 of 4.

**The bank figure fell, correctly, and it is the part worth remembering.** Defect 207 changed which
finding the scorer credits so an order of listing could not void two true detections, and the next
run read **26 of 34**. Checked credit by credit, two were false — a concurrency defect credited on a
page that scrolls sideways on a phone, and a validation defect on another defect's evidence. The
correction had let a defect step off a contested finding onto any equally weak one. It now moves
only to strictly better-worded evidence. Re-scored from the saved runs: **19 of 34 by the scorer, 25
by hand**, the six between them true detections the shared-evidence guard voids because another
defect's keywords also match. Keyword lists unchanged.

**Every OWASP WSTG v4.2 test is now covered, manual with a reason, or nothing: 101 tests, 77
covered, 0 gaps, 24 manual** (73 and 28 on 2026-12-21, defects 215 to 228; WSTG-CONF-10 moved
to partly covered on 2026-12-25 with `passive.dangling-dns`). `packages/security-engine/wstg/coverage-map.json`
holds the map and `test/wstg-coverage.test.mjs` fails on a gap, an unknown check id, or a manual
entry whose reason is not a sentence. Manual is not a gap closed by wording: JWT tampering, business
logic, CAPTCHA and the like need a person, and the map says so test by test. Fourteen gaps were
closed: the cross-origin allowlist shapes (`null`, prefix and suffix matching), enumeration through
the reset form, `crossdomain.xml`, paths `robots.txt` hides, credentials in HTML comments, mixed
content, backup copies of pages, predictable session values, server-side includes, LDAP and XPath,
the XML entity precondition, the TLS handshake (legacy protocol versions and the certificate),
tokens in browser storage, and WebSocket origin checks. Each is decided by a control and proved
against a real server and its corrected twin. The five labs read no false positive for any of them.

**Running those against the labs found defect 229**, the fifth instance of defect 109's shape:
command, LDAP/XPath and template injection reported `/search` clean on four labs where nothing reads
the value. Three answered 404, and clinic-spa answered its app shell at every address. A clean
answer now requires the plain value to have reached something, and an address that answers like
one that cannot exist is a catch-all. Engine: **874 tests**.

**The pending list was worked through on 2026-12-21, defects 230 to 236.**

- **Screens only another account reaches are now tested as that account.** On the bank, 39
  supervisor tests passed and 10 failed, with real readings: a double POST to `/admin/adjust` and
  `/admin/freeze`, and a server accepting a missing reason. 28 teller tests passed.
- **Orphaned queue jobs are purged.** An execution remembers its queue entry, and cancelling it or
  reaping it removes that entry (defect 232). 861 of 883 live executions carry one; the 22 without
  one were never dispatched.
- **The per-shape coverage guard covers forms, endpoints and links as well as pages** (defect 233,
  13 frozen shapes). It found a relative form action being read as `file:///payees`.
- **The crawl records the WebSockets the browser opens**, and the origin check is asked of them
  (defect 234).
- **A POST answer is no longer read as a wizard step.** Authorising interaction had pressed the
  bank's *Confirm payment*, closed the wizard into a cycle, and left 0 of 98 wizard tests with a
  prologue (defect 235). Authorised clicks also stopped filling GET forms (defect 231).

The bank, re-run with interaction authorised, reads **19 of 34 by the scorer**, each credit checked.
By hand it is **25**: D09, D10, D11, D26, D27 and D31 are true detections the scorer cannot credit.
The previous run's 21 had two false credits.

**A sixth target, `test-lab/shift-roster`**, is client-rendered. Its ground truth was written
first, and it plants a privileged control drawn only for the manager, a live socket whose address
is built at run time, and a 403 control. It reads **2 of 2**. The privilege finding is the
first live proof of the control-drawn path in `authz.vertical`. That path had never matched a
privileged *primary* account, because the worker sent the engine no username, and only the
username is common to `the primary account (m.adebayo)` and `manager adebayo` (defect 236). The
same run found the sign-in checks measuring the SPA shell. A form login's declared address is its
page, so a confirmed CWE-307 came from six 200s. The sign-in discovery watched the application make
is now the declaration. My first diagnosis of that was wrong, and the record says so.

Two more errors were found in my own ground truth, both left unedited. FP_D07 was planted
backwards. Shift-roster's ground truth omits a missing lockout that the product correctly reports.

**Journeys longer than three pages are now tested to their last page** (2026-12-30, defects 266
to 271). Asked whether a journey of more than ten pages is tested page by page or only on its
first screen, the honest answer was the first screen: on `test-lab/long-journey`, two
twelve-page journeys whose later pages redirect to page one unless the earlier ones are done,
**3 of 24 pages were reached and 0 of 6 planted defects found**. Seven faults stopped it, each
enough on its own, from each step counting as a level of crawl depth (the default is three) to
page tests opening a later page's address and testing page one under its name. Now **24 of 24
pages are reached by tests that start on page one and confirm arrival, and 6 of 6 are found by
hand**. The scorer read 6 of 6 with two on the wrong row (an autocomplete note, a missing
token); since defect 275 all six are credited to their own failures.

Re-measuring the bank found that the same work had **broken its payment wizard three ways in
series**, each fix exposing the next, which is why this was measured rather than reasoned
about: a merged form dropped where step two leads (269), step one's landing carried the payee in
its address and matched no stored page (270), and the bare step-two address was filed as the
teller's alone, so ~100 tests signed in as an account with no payees (271). After all three the
wizard is driven end to end, and the bank reads **20 of 34 by the scorer and 28 by hand**, from
25: NB_D15's credit is wrong, and D09, D10, D11, D12, D14, D26, D27, D31 and D34 are true
detections the scorer could not credit then. Defect 275 corrected the scorer: **25 by the scorer**,
the same 28 by hand.

Two reporting faults came out of it. A submission the server stored (201) and the screen said
nothing about was reported as a refusal — clinic-spa's CS_D01 had been credited to a
screen-reader finding since at least 2026-12-25, and is now filed as *"accepts an invalid end"*
(268). And page-level failures were grouped by application, so the review page's overflow was
filed inside `/loan`'s bug (267).

**The worker running out of memory had one cause, and it was a screenshot** (defects 272 to
276). A long-input test left a 5,000-character unbroken nickname on the bank's `/payees`, which
made the page 57,813 pixels wide, and every failure screenshot is full-page: one of them took a
browser to **4.5 GB**, reproduced alone, and a few at once killed the worker at 12:07. Full-page
captures now keep the top-left 4096² pixels and say so — the same capture costs about 150 MB.
The worker also takes no new job while the machine is short of memory, and still takes one when
it holds none. Measured alone first: the 12-page app's 2,612 tests peaked the worker at 349 MB,
and a forced collection showed garbage rather than a leak.

**Projects now share the queue fairly.** It used to be first-come, so a 2,612-test run made
every other project wait for all of it. Each run now puts 30 tests on the queue and holds the
rest, and a pump tops each back up every two seconds. The bank and the 12-page app run together
started **exactly 120 tests each** over five minutes, finished in the same minute and scored what
they score alone. One correction to 272: the reaper never starved a waiting run; the tests it
ended at 12:37 belonged to the worker that had died.

Re-run as the same pair on the bounded build: the largest single browser reached **306 MB**
(from 4,788), all of Chrome 1,728 MB (from 7,991), the machine never had less than 8.5 GB free
(from 3.5), 14 screenshots were cut to the bound and none timed out, and both targets scored
exactly what they score alone. That is two runs of two large targets together, not a ceiling.

**The scorer read the wrong words both ways, seven times** (defect 275), found by re-scoring
saved runs with `test-lab/rescore.mjs` and checking every credit that moved. It took keywords
from the screen's own name, matched "race" inside "stack trace", cut a test's name off at "the
submission:", and could not route a page test named by its title. Re-scored with no keyword list
touched: long-journey **6 of 6** on the right failures, the small targets **4 of 4**, and the bank
**25 of 34 by the scorer and 28 by hand**, NB_D15's false credit gone and six true ones counted.

Counts: control plane **3845 unit** tests, worker **2281 passed and 26 skipped**, engine **886**.

`verification/defects-found-by-measuring.md` is the product's own defects, each with the
evidence that established it.

Read `docs/architecture.md` first, then `docs/user-manual.md` for what the product does from a
user's side. `docs/agent.md` covers the autonomous agent specifically, and `docs/form-testing.md`
the deterministic form-level test engine, coverage and the testing taxonomy.

**Two house rules the code is built around.** A pass means it ran, the expected behaviour was
observed and there is evidence — never that the code exists. And nothing changes itself
without asking: the agent proposes, healing is a suggestion until approved, and a test is
never edited to make it green.

## gstack

Use the **`/browse` skill from gstack for all web browsing.** Never use the
`mcp__claude-in-chrome__*` tools.

Available skills:

`/office-hours` · `/plan-ceo-review` · `/plan-eng-review` · `/plan-design-review` ·
`/design-consultation` · `/design-shotgun` · `/design-html` · `/review` ·
`/deslop-shared-libs` · `/ship` · `/land-and-deploy` · `/canary` · `/benchmark` · `/browse` ·
`/connect-chrome` · `/qa` · `/qa-only` · `/design-review` · `/scrape` ·
`/setup-browser-cookies` · `/setup-deploy` · `/setup-gbrain` · `/retro` · `/investigate` ·
`/document-release` · `/document-generate` · `/codex` · `/cso` · `/autoplan` ·
`/plan-devex-review` · `/devex-review` · `/careful` · `/freeze` · `/guard` · `/unfreeze` ·
`/gstack-upgrade` · `/learn`

### Browser support in this container

gstack's Chromium bootstrap cannot run here: the environment's network policy blocks the
Playwright CDN, which is the same reason `EXEC-015` and `EXEC-016` report Firefox and WebKit
as **not verified** rather than passed.

The browser skills work anyway, against the Chromium this container already ships
(`/opt/pw-browsers`). The pinned Playwright asks for a revision the container does not have
under that name, so the revision it asks for is made a view onto the one that is there,
carrying the directory and binary names it looks for. Verified working: `browse goto`
reaches a page and `browse text` reads it back.

**Run `./scripts/shim-playwright` after a container restart.** The links live outside the
repository and a restart loses them; without them discovery fails with "the browser
Playwright needs is not installed on this worker", which reads like a product fault in the
run's own report. The script reads the pinned revision from the worker's own dependency
rather than hard-coding it, does nothing when the revision already matches, and is safe to
run repeatedly.

Treat that as a local accommodation rather than a supported configuration. It pairs a
Playwright client with a Chromium about ten releases older than the one it pins, so a browser
skill failing in an odd way is worth suspecting here before it is treated as a defect. The
supported fix is a network path to the Playwright CDN and a plain `./setup`.

Headed mode is not available — there is no display — so `GSTACK_CHROMIUM_PATH` has no effect;
gstack's headless path always resolves through the Playwright cache.

## Skill routing

When the user's request matches an available skill, invoke it via the Skill tool. Route only to skills in the session's available-skills list; answer directly for quick questions or small scoped edits.

Key routing rules:
- Product ideas/brainstorming → invoke /office-hours
- Strategy/scope → invoke /plan-ceo-review
- Architecture → invoke /plan-eng-review
- Design system/plan review → invoke /design-consultation or /plan-design-review
- Full review pipeline → invoke /autoplan
- Bugs/errors → invoke /investigate
- QA/testing site behavior → invoke /qa or /qa-only
- Code review/diff check → invoke /review
- Visual polish → invoke /design-review
- Ship/deploy/PR → invoke /ship or /land-and-deploy
- Save progress → invoke /context-save
- Resume context → invoke /context-restore
- Author a backlog-ready spec/issue → invoke /spec

## Design System
Read DESIGN.md before visual or UI work: it defines the fonts, colors, spacing, and
aesthetic direction. Ask the user before departing from it. When reviewing or QA-ing
UI, flag code that doesn't match DESIGN.md.
