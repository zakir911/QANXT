# Northwind Retail Bank — what the product found, and what that is worth

A retail banking application built for one purpose: to find out what this product does against a
domain it was not built around, in a shape it had not been measured on. 34 defects were chosen and
written into `target.json` **before a line of the application existed**, then the application was
built to contain exactly those. `test-lab/northwind-bank/METHOD.md` has the predictions, made
before the first run.

**It is not a blind test.** I wrote the application, the ground truth and several of the checks
involved. What it is good for is finding out where the product is silent, and it did that.

## The headline, and why one number will not do

The driver's own strict scorer prints **a count it can defend by route and wording**. That number
is not the same as the number of defects the product actually found, and the gap between them is
mostly my ground truth rather than the product. So both are given, and every credit and every miss
below was checked against the evidence behind it by hand.

## Final state: 11 of 34 by the scorer, 12 verified by hand, on a run that finished

Run 18, with everything below in and the machine to itself:

```
986 execution(s) — failed 177, passed 763, skipped 46, queued 0
11/34 detected on evidence, 4 surfaced as a gap, 2 resting on evidence another defect claims
```

The eleven are **NB_D01, D06, D07, D08, D16, D18, D19, D21, D23, D24, D28**, and each was
checked against the finding behind it by hand during this session. The twelfth is **NB_D26**,
a real detection — the form engine reports *"input was written back into the page as live
markup"* and `POST /payees` verifiably returns a probe element raw — which the scorer cannot
credit because my keyword list says `reflected` and `escape` while the product says *"does not
encode what it reflects"*. That is a fault in my ground truth, not in the product.

**The run history is part of the result and the number moved for the wrong reasons twice.**
Runs 15 and 16 printed 11 and 12, and one credit in each was false: NB_D04 crediting an FX
defect to a whitespace-validation failure because defect 131 had just added `currency="EUR"` to
the message, and NB_D33 crediting a false-success defect to the same failure because the oracle
prints *"no confirmation is shown"*. Both are defect 133. Four such credits have now been found
on this target, every one reading as a detection until its evidence was read.

**Six measurement faults in one session, all found by reading output.** Four false credits and
two true detections the scorer could not hold (NB_D24's drifting address, now defect 134, and
NB_D26's wording). The scoring logic is a script with no exports, so nothing can be pointed at
it. Making the verdict assembly importable and testable is worth more than the next two
detections, and that is the recommendation this measurement ends on.

### How the earlier runs read

Final state, after eighteen runs and sixteen product fixes:

| | |
| --- | --- |
| The driver's strict scorer | **11 of 34** (run 18) |
| Found, each verified against its evidence by hand | **12 of 34** — the eleven above, plus NB_D26 |
| Found in part | 1 (NB_D29 — the card number, not the date of birth) |
| Behind a multi-step wizard the product names and does not drive | **16** |
| Reachable only through a JSON API discovery never mapped | 1 (NB_D20) |
| A check's own documented limitation | 2 (NB_D22, NB_D17) |
| Not expressible as a rule about one screen | 2 (NB_D02, NB_D03) |
| Still being diagnosed | 1 (NB_D28) |

The ten the scorer credits are NB_D01, D06, D07, D08, D16, D18, D19, D21, D23 and D24. The
eleventh is **NB_D26**, a real detection — the form engine reports *"Input was written back into
the page as live markup"* and `POST /payees` verifiably returns a probe element raw — which the
scorer cannot credit because my keyword list says `reflected` and `escape` while the product says
*"does not encode what it reflects"*. That is freight's defect 61 reproduced in my own ground
truth, and the honest reading is that the measurement is short by one, not the product.

**It took eight runs to get to a number worth quoting, and the history is the point.** 2 (the lab
crashed), 5, 6, 10, 12, 10. The 12 was inflated: one finding credited to two defects, and a CSRF
finding credited to a frozen-account defect. Both are recorded as defect 127. A measurement that
has been wrong in both directions cannot be read without an audit, which is why every credit
above was checked against the finding behind it by hand.

**The single most important figure is the 16.** Seventeen of the thirty-four planted defects sit
behind a three-step payment wizard; sixteen of them are still there after the audit. The product
tests the first step thoroughly — 27 tests against it — and does not continue through the flow.
That is one capability, it was already known and recorded (defect 70), and on an application built
the way banks build payment flows it is half the risk. Before this run the product was also
**silent** about it; that is now a named gap (defect 123).

That concentration is a property of my ground truth, not of banking. A reader deciding whether to
buy should read the 16 as "this product does not test multi-step flows end to end, and you must
know whether that matters to you", not as a detection rate.

## What it found, with the evidence

| | what it is | how it was found |
| --- | --- | --- |
| **NB_D06** | A loan schedule that does not reconcile | stated business rule: `totalrepayable == monthlyinstalment * instalments` → 12920.65 against the stated total |
| **NB_D07** | Early settlement rebates nothing | stated rule: `rebateapplied == interestnotyetcharged` → **0 == 374.79** |
| **NB_D08** | A statement that does not tie out | stated rule, on two accounts independently |
| **NB_D18** | Balance adjustment accepts a customer and a teller | `authz.vertical`. Hand-verified: `/admin` is **403** to customer, auditor and teller and **200** to the supervisor; `POST /admin/adjust` answers **200** to the customer and the teller |
| **NB_D19** | A read-only auditor can freeze an account | `authz.readonly` and `authz.vertical`. Hand-verified: `/admin` 403 to the auditor, `POST /admin/freeze` **200** to the auditor |
| **NB_D21** | A session outlives sign-out | `auth.session-logout`, CWE-613, at `GET /sign-out` |
| **NB_D23** | No lockout on repeated failures | `auth.lockout`, CWE-307, six failures at `POST /sign-in` |
| **NB_D24** | Session cookie without HttpOnly or SameSite | `passive.cookies`, CWE-1004 |
| **NB_D26** | A payee nickname reflected unescaped | the form engine: *"Input was written back into the page as live markup."* Hand-verified: `POST /payees` returns `<qanxt-probe-test>` raw |

Five of the nine are things a scanner finds. **Four are not**: three are arithmetic that balances
internally and breaks a stated policy, and one is an authorization chain that needed the
application mapped as four accounts before the question could be asked at all.

### Found without being planted

Four facts the product reported that are true and were not on the list. One was deliberate — the
reset reference is sequential (`reset-${++counter}`), left off the planted list to see whether the
product would notice, and it did. The other three are real faults of my own application I had not
recorded: three write endpoints emit an anti-forgery field and never check it.

## Three of my own errors, which the product's own messages exposed

Worth stating plainly, because they are the difference between a 9 and a lower number, and the
product's refusals are what made them findable.

**Two route errors in my ground truth.** NB_D26 is planted in `POST /payees` and I listed only the
wizard screens. NB_D29's card-number half is served by the account *page* — `server.js:299` renders
the number in full while `server.js:981` masks the same number on `/cards`, so the application
itself knows to — and I listed only the API. Both are recorded as corrections in `target.json`
with the evidence.

**One rule I wrote wrongly**, and the skip message said so exactly:

> Not evaluated: this screen does not show 'annualrate'... What the screen does show:
> 'balanceused', 'daysaccrued', 'interestaccrued', 'interestbase', 'interestdays'. A rule whose
> fields cannot be found is not a rule that passed.

That turned out to be a product defect rather than a rule error (123), but the message is the model
for what this product should do when it cannot answer: name the missing field, list what is there,
and refuse to call it a pass.

## Six product defects, all found by measuring, all fixed

| | what was wrong |
| --- | --- |
| **119** | A refused sign-out candidate ended the search instead of being skipped. `DELETE` is escalated to destructive and refused, and the walk stopped there, never reaching the `GET /sign-out` this application serves. Cost: NB_D21 |
| **120** | A slot for mapping as another account was spent on the role already mapped, because the chooser is handed the additional accounts and cannot see the primary's role. Cost: the supervisor was never signed in as, and NB_D18 and NB_D19 with it |
| **121** | "A read-only account can perform a write" was claimed at *confirmed* confidence from a configuration label, with no evidence the application restricted anything. Three false findings on endpoints this application openly offers that account |
| **122** | A wizard carrying its step in a hidden field drew no tests **and no gap either** |
| **123** | No stated rule about a rate could be evaluated, because a percentage was not read as a figure. Interest, APR, fees, margins, tax bands — the ordinary case in finance, and the feature read as working because every such rule came back "the screen does not show that field" |
| **124** | The object-level authorization check — OWASP API1, the first item on that list — was never asked of a page. An application serving its records as HTML got none of it |

Each has tests and mutations; `verification/defects-found-by-measuring.md` has the full account.
124 is the fourth instance of one pattern in that file: a check that works, a surface nobody
pointed it at, and a run that reads as complete.

## False positives, all four

Counted and named, because a tool that cries wolf costs more than one that is quiet.

- **Three** `authz.readonly` findings at *confirmed* confidence against `/disputes`, `/payees` and
  `/password-reset` — all endpoints the application offers that account. Defect 121. Gone after
  the fix, and the two that remain are the real ones.
- **One** `auth.lockout` row addressed at `/password-reset`, carrying `/sign-in`'s 401 evidence.
  `/password-reset` answers 202 and never 401. One fact, two rows, the second misattributed. **Not
  yet fixed.**

## What this does not establish

- It is not blind. I wrote the application, the ground truth and several of the checks.
- Half the planted defects sit behind one multi-step flow, so the figure says more about that one
  capability than about banking.
- `0 endpoints` were discovered, on an application with a JSON API beside its pages, because
  endpoints are recorded from observed traffic and these pages make no XHR calls. A whole class of
  defect was unreachable and the run says so.
- No soak test, no concurrency beyond two projects, no production use of any kind.

## A named gap, found after the fixes and deliberately not rushed

`authz.bola` now reaches pages (defect 124) and found **NB_D16** on the first run that had the
fix, as one fact covering all four account pages. Verified by hand:

```
GET /accounts/acc-1001 as okafor  ->  200   (their own)
GET /accounts/acc-1001 as brandt  ->  200   with acc-1001 in the body
```

**NB_D17 is the same flaw one level deeper and was not found.** `/accounts/acc-1001/statement`
answers brandt **200** with another customer's statement, and the check declined to call it a
leak because its rule is that the intruder's body must contain the owner's resource id — and
that page does not echo the id, only the figures. The rule is right in general and its comment
says why: *"A 200 carrying an empty list is not a leak, and calling it one is how a scanner loses
its reader."*

The stronger test is to compare the two bodies: two different identities receiving the same body
from a record address is a leak whether or not the id appears in it. That needs care, because two
identities both receiving an empty 200 also compare equal, and that is the exact false positive
the id check was put there to prevent. The machinery to tell a real body from the application's
shell already exists in the engine. **Not done, named, and costed: one planted defect.**

## Three runs lost to a queue backlog, and two wrong diagnoses before the right one

Three consecutive runs of this target concluded **0 defects** with 960 of 986 executions marked
Blocked, carrying the reaper's message: *"No worker picked this test up, and nothing in its run
had moved for 20 minutes."*

**First explanation, wrong.** I had been running browser-based mutation cycles on the same
machine and assumed I had starved the worker. The next run, with the machine to itself, came back
identical.

**Second explanation, also wrong.** The obvious suspect was the change in that build, which had
raised the designed test count from 762 to 986. But the first of the three bad runs carried only
half that change and 809 tests, and the run before it, at 762, completed normally.

**The cause.** I had killed several driver processes with `pkill` while diagnosing. Each
abandoned run leaves its jobs in the execution stream:

```
Redis stream qanxt:execution:   2,742 jobs
Live queued executions in the database:  33
```

Roughly 2,700 orphans. The worker takes two at a time at about 25 a minute, so a new run's jobs
queued behind about two hours of dead work, and the reaper then marked the **live** run Blocked
at twenty minutes while the orphans ran ahead of it.

That is mine, from my own kills. It also names a real product characteristic, and it is written
here rather than asserted as a defect because it comes after two wrong explanations and deserves
its own measurement: a cancelled run leaves its jobs queued, there is no per-run prioritisation,
and the reaper destroys the newest run rather than the dead work. Users cancel runs.

## What those runs still established

Run 12 printed **7 of 34** and run 13 printed **6**, against run 8's 10. Neither is a
regression: every calculation detection (NB_D01, D02, D06, D07, D08) is produced in the execution
phase, which in both runs did not happen, so those figures compare a run with half a run.

Discovery and the security scan complete before the execution queue matters, so what they
establish stands:

- **NB_D28 is FOUND in a real end-to-end run**, not only in the direct probe used to verify the
  fix. The transaction search's concatenated filter is reported with CWE-89.
- The wizard walker reaches the steps: **34 pages, 13 forms**, `/payments/transfer` three times.
- And the cost of that is real: **986 tests designed, against 762 before**, a 29% increase from
  four more pages and four more forms. A run that took about 45 minutes now takes longer, and on
  a larger application that scaling is the thing to watch.

## Run 14, on an empty queue: the best measurement taken, and still not a complete one

**10 of 34 by the strict scorer, 12 verified by hand.** The execution phase ran (39 defects
concluded), and the run scored with **334 of its 986 tests still queued** — so this is the best
run available and not a finished one.

Against run 8, the previous clean run, also 10:

| | |
| --- | --- |
| **Gained** | **NB_D28**, the SQL injection fix, now credited in the full pipeline rather than only in the direct probe |
| **Lost** | **NB_D24**, the cookie finding, reported this run at `/api/statements/stm-2001-11/download` — a third different address across runs, after `/` and `/payments/transfer`. The fact is found every time; the scorer cannot match a drifting address against a fixed route list |

So the net is one real gain and one measurement loss, and the twelve hand-verified detections are
the ten above plus **NB_D24** (address drift) and **NB_D26** (the product says *"written back into
the page as live markup"*, my keywords say `reflected` and `escape`).

### The shared-evidence guard fired, and it was unproven until now

Defect 127 added a rule that two defects resting on one finding are both withheld. I recorded
explicitly that run 8 did not exercise it, because the keyword correction removed the match
first, so the half of the fix that does not depend on my keyword quality was *reasoned, not
observed.* This run observes it:

```
shared? NB_D10  one finding, also claimed by NB_D11 and NB_D33, so neither is counted:
                "Expected the submission to be refused, but it was accepted..."
shared? NB_D11  ... also claimed by NB_D10 and NB_D33
shared? NB_D33  ... also claimed by NB_D10 and NB_D11
```

One test result, three planted defects claiming it: a negative amount, an amount with three
decimals, and a success screen shown for a rejected transfer. The measurement cannot say which,
so it credits none and names all three. That is the rule working on live data.

### What that says about the wizard walker

Those three are **wizard defects**, and before this they were a gap or a plain miss. They now
produce evidence, because the walker reached the steps and the submission rules ran against them.
No credit, and the reason is exactly right: *"Expected the submission to be refused, but it was
accepted"* does not distinguish a negative amount from a third decimal place.

So the walker did what it was built for — the forms are reachable and tested — and the next piece
is visible and specific: a submission rule has to assert **which** rejection it expected, not
merely that one was expected. That is a change to the rule format and its oracle, not to
discovery.

### The cost, and the thing to fix before the next measurement

986 tests against 762, from four more pages and four more forms. The driver scores when its
budget expires, and at this volume 334 tests had not run. Every figure here is therefore a lower
bound. Raising `WORKER_CONCURRENCY` above its default of 2, or giving the driver a longer wait,
is a precondition for the next honest measurement rather than an optimisation.


---

## Run 23, 2026-12-09: the wizard driven, and what that changed

**11 of 34 by the scorer, 12 verified by hand.** The same headline as run 18, and the structure
under it is different.

The three-step transfer wizard is now driven. All four of its addresses are mapped where three
were (the route-shape cap was taking the fourth), its confirmation step has a form where it had
none (a submit over hidden fields was not kept), and the tests across it went from **27 on the
first step and nothing past it to 141**, 87 of which drive the flow to reach the screen they test.

**NB_D31 is detected.** The back-step test fails with the most specific evidence in this
measurement:

> `/payments/transfer?step=2&payeeId=pay-8` was reached by completing the earlier steps and its
> own field for Amount (£) (QANXT-8303df6b) is empty. The screen carries the control, so a value
> missing from it was dropped between the steps — and nothing on the page says so.

with `carries-answers` passing beside it: driving forward the wizard does carry the amount, so
the failure is about going back and nothing else.

**The scorer voided it**, because NB_D10, NB_D11 and NB_D12 claimed the same finding on "amount"
and "empty" and one finding cannot establish four defects. Their keyword lists are left exactly
as written — see `defects-found-by-measuring.md`, defect 141, for why editing them would be the
wrong kind of improvement.

**What did not change, and why.** Nothing valid reaches the end of the flow. `Amount (£)` is a
bare required text input with no declared type, so synthesis fills it with a marker and every
submission to the confirmation step answers 500 — which is itself the planted NB_D30, a stack
trace naming the ORM, confirmed by hand. Without an accepted submission, every refusal at that
step is uninterpretable, which is why NB_D12, NB_D14 and NB_D33 remain uncredited. Defect 140
has it, named rather than fixed: inferring a field's kind from its label touches value synthesis
for every form on every application.

**Four runs produced four verdicts on one test** — unreachable, falsely passing, abstaining,
failing — each found by measuring rather than by review. That is the more useful number from this
exercise than 11 or 12.

## The project's domain (2026-12-22): 20 of 34 by the scorer

A project now names its business domain, and the form designer adds what a tester from that
business checks without being told (`DomainKnowledge`). Run with `--domain banking`, on the same
build otherwise, the bank designed three such tests:

| Test | Result |
| --- | --- |
| How much?: refuses a negative amount in Amount (£) (Banking) | **failed, correctly**: `amount=-50` reached step three of the payment wizard. This is NB_D10. |
| Send money abroad: refuses a negative amount in Amount to send (£) (Banking) | failed: the quote screen shows nothing at all for -50, no quote and no message |
| Send money abroad: refuses a payment of zero in Amount to send (£) (Banking) | failed, the same for 0 |

**NB_D10 is credited, and the credit was checked against its finding**: *"How much?: accepts an
invalid amount (domain-negative-amount)"*. It had been contested on every earlier run, sharing
one wizard finding with NB_D11 and NB_D33. Compared defect by defect with the previous run:
nothing lost, NB_D10 gained, 19 → 20.

The two FX failures are not planted defects and are not false either: `/payments/international`
computes a quote only for `amount > 0` and otherwise renders the empty form with no message, so
a customer who types -50 and presses *Get a quote* is told nothing. That is what every refusal
test in the product reports when an application refuses silently.

The amount box is a plain text input with nothing in it. The first version recognised a figure
only in a number box or a text box already holding a number, and would have designed nothing
here; the bank is what showed that the field's own words are the signal.
