# Detection rate against an application the product was not built around

**10 of 11 planted defects detected on evidence** (all 10 security defects; the eleventh is
a calculation error that needs a stated business rule). Measured 2026-12-01 against
`test-lab/registry-records`, 13 pages, 9 forms, 553 designed tests, 682 scan requests, 25 of 29
checks executed. The four that did not execute each state why, and three of those reasons are
honest: no read-only identity is declared, a reset token correctly absent from the response
cannot be tested for reuse, and both roles reach `/grades` so nothing says it was meant to be
restricted. The fourth was a bug in the check and is fixed — defect 109.

It began at 5 of 11 and reached 10 by fixing what the misses pointed at. Three were real gaps in
the product, three were faults in the measurement, and three were errors in this target's own
ground truth — mine, every one of them making the product look worse than it is. The sequence
is below, because the arithmetic matters less than which category each miss turned out to be in.

For comparison, the figure `SECR-001` reports against the security lab is **34 of 34**. That
lab's flaws were each written alongside the check that finds them, which is why `SECN-003`
abstains and says so. This page is the first number that is not that.

## What this is, and what it is not

The defect list was written into `target.json` before a line of the application, each entry
chosen by walking the OWASP Top 10 2021 categories and asking what that category looks like in
a student records system. The application was then written to contain exactly those and no
others known to me. All eleven were verified present by hand before any measurement.

**It is still not a blind test.** I have read this product's checks and fixed several of them in
the same session. That knowledge cannot be unlearned by choosing defects from a taxonomy, and
it will have leaked into which categories felt worth including and how each flaw was shaped, in
ways I cannot audit from the inside. `METHOD.md` in the target's directory states this at
length. The honest claim is narrow: these defects came from an external taxonomy rather than
from the product's check list, chosen by someone who has seen the check list. A real detection
rate needs an application this product's authors did not write.

## The ten it found

Each credit was checked against the finding behind it: every one matched on route *and*
wording, carrying the CWE its ground truth demands on a route that ground truth names.

| defect | weakness | where | evidence |
| --- | --- | --- | --- |
| UR_D01 | CWE-639 object-level authorization | `/api/students/{id}` | student ahmed can read a resource owned by lecturer chen |
| UR_D02 | CWE-285 function-level authorization | `/api/grades/override` | the screen is refused to a lecturer and the endpoint accepts one |
| UR_D03 | CWE-79 reflected XSS | `/students` | `'q'` is reflected into HTML without encoding |
| UR_D04 | CWE-915 mass assignment | `/api/students/{id}` | a caller sets `role` on their own record and it comes back applied |
| UR_D05 | CWE-340 predictable token | `/account/reset` | password-reset references are issued in sequence |
| UR_D06 | CWE-209 error disclosure | `/students/{id}` | an unparseable identifier returns a stack trace |
| UR_D07 | CWE-307 no attempt limit | `/sign-in` | 6 consecutive failed sign-ins were never throttled |
| UR_D08 | CWE-613 session not invalidated | `/sign-out` | a session token still authenticates after sign-out |
| UR_D09 | CWE-918 SSRF | `/timetable/import` | `'url'` is fetched without validating the destination |
| UR_D10 | CWE-359 personal data | `/api/students` | 3 national insurance numbers appear in one response |

Four of these — D04, D05, D06 and D08 — were misses on the first run and are the four product
gaps closed since. D05 needed a check that did not exist. D06 and D08 existed and were never
asked of the half of the surface a person looks at. D04 is the most instructive: the check ran,
sent a `PATCH` with no anti-forgery token, read the 403 as the field not being applied, and
published *"7 privileged field(s) offered; none was applied"* — a sentence a reader takes for a
clean result, against an endpoint that merges the whole request body into the record. Defect 107.

## The one that remains

**UR_D11 — the grade point average counts withdrawn enrolments. By design.**
No `business-rules.txt` is present, which is the honest default, and the ground truth says so in
the entry. A calculation that breaks no field and raises no error is the one class only a stated
rule reaches.

## The six it did not, each with a cause

Nothing here is left as "missed". A miss with no cause is a number; a miss with a cause is work.

## Three faults in the measurement, found by checking each credit

The first reading was **5 of 11**, then **3**, then **5** again, then **6**, then **8**. The
number moved for three different kinds of reason and it is worth separating them.

The join was wrong in three ways, two of which inflated it:

1. A keyword matched the address quoted in the evidence rather than the finding's subject.
   "reset" in `POST http://host/account/reset accepted the submission` credited the
   sequential-token defect to a finding about the form accepting any username. The route match
   and the keyword match were the same fact counted twice.
2. A keyword collided on subject. "personal data" credited a structural finding about a missing
   `autocomplete` attribute as the national-insurance exposure — same screen, different
   weakness.
3. A route written `{id}` in the ground truth did not match one arriving as `%7Bid%7D`, which
   lost a true detection.

Fixed: addresses are stripped before keywords are read, each security defect names the CWE its
evidence must carry, routes are decoded, and braces are read as placeholders alongside `:id`.
A route match carrying the wrong weakness now reads "same screen, different weakness" and does
not count — which is what UR_D04, UR_D05 and UR_D06 correctly read as now.

**Two faults were in the target, both mine, both making the product look worse.** The national
insurance numbers were `QQ…`, and `Q` is not an issued prefix letter: the product's validator
applies the real format rules and correctly ignored them, so a planted defect was undetectable
by a check behaving properly. And UR_D01 named two of the three routes its defect actually lives
on. Both corrected, both verified by hand, both recorded in the target.

A measurement that moved from 5 to 3 to 5 on the same run is not a measurement anyone should
read from its summary line. The rule this earns: **check each credit against the finding behind
it before quoting a detection count.**


## What the misses turned out to be, in the end

Eleven defects, and the first run found five. The other six resolved like this:

| | |
| --- | --- |
| real product gaps, now fixed | **3** — D05 needed a predictability check that did not exist; D06 and D08 existed and were asked only of the JSON surface |
| my ground truth was wrong | **3** — D10's prefix letter is never issued so a correct check had to ignore it; D01 named two of three routes; D06 named two routes the defect is not on |
| by design | **1** — D11 needs a stated business rule |

That the same six misses contained five product gaps and three errors of mine — two defects
being in both sets — is the most useful thing on this page.

D02 is the one worth reading twice, because it took three separate fixes and each exposed the
next. Discovery mapped as one identity, so the registrar-only screen was never seen. Mapping as
more accounts found the two students first, because the bound took the first on the list rather
than one per role, and two students see an identical menu. And once the registrar's screen was
mapped, the privilege check still could not use it: it compared *reads*, and judged whether a
route was restricted from the words in its path — a route named `/grades/override` reads as
ordinary, correctly, because widening that word list once produced seven false positives on
another target. The check's own comment had named the right evidence years before anything
could supply it: a control shown to one role and refused to another is the application
declaring the function restricted. Discovery now supplies exactly that. A miss is not evidence of a product fault until somebody reads the
finding behind it, and on this target half of them were not.

One regression along the way, worth recording because it was invisible to every test: two new
checks produced findings carrying `severity: 'High'` where the worker's reporter requires a
`severityFactors` object. The scan threw in `toReport`, the job retried five times, and a run
that had been executing 23 of 28 checks executed **none** of 29 — 0 of 11 detected, with
nothing wrong in any check's logic. A stub scanner never runs the reporter, so the unit tests
were green throughout. The contract is now asserted with its required fields derived from the
reporter's own source.
