# Detection rate against an application the product was not built around

**5 of 11 planted defects detected on evidence** (5 of the 10 security defects; the eleventh
is a calculation error that needs a stated business rule). Measured 2026-12-01 against
`test-lab/registry-records`, 13 pages, 9 forms, 553 designed tests, 631 scan requests, 23 of 28
checks executed.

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

## The five it found

Each credit was checked against the finding behind it, and each carries the weakness the ground
truth demands on a route the ground truth names.

| defect | weakness | where | evidence |
| --- | --- | --- | --- |
| UR_D01 | CWE-639 object-level authorization | `/api/students/{id}` | student ahmed can read a resource owned by lecturer chen |
| UR_D03 | CWE-79 reflected XSS | `/students` | `'q'` is reflected into HTML without encoding |
| UR_D07 | CWE-307 no attempt limit | `/sign-in` | 6 consecutive failed sign-ins were never throttled |
| UR_D09 | CWE-918 SSRF | `/timetable/import` | `'url'` is fetched without validating the destination |
| UR_D10 | CWE-359 personal data | `/api/students` | 3 national insurance numbers appear in one response |

## The six it did not, each with a cause

Nothing here is left as "missed". A miss with no cause is a number; a miss with a cause is work.

**UR_D05 — password-reset tokens are sequential. A real gap.**
`auth.reset-reuse` reported "The reset token is not returned in the response, which is correct
behaviour for a real application." It is not correct behaviour for this one: the reference is
printed on the page. The check reads the token from a JSON body, so on a server-rendered
application the whole question of token predictability goes unasked — and there is no check for
predictability as such, only for reuse.

**UR_D06 — a malformed id returns a stack trace. A real gap, same family.**
`api.error-disclosure` exists, executed, and requires a path containing `{id}`. It probes API
endpoint templates. The stack trace here is on the page route `/students/:id`, which never
enters that surface, so a server-rendered application that leaks its source paths on a bad
identifier is not examined.

Those two together name one pattern worth stating plainly: **several checks examine only the
JSON surface, so the equivalent defect on a server-rendered page is invisible to them.** That is
the most useful single thing this exercise produced.

**UR_D08 — a session token still works after sign-out. A real gap.**
`auth.session-logout` reported "The session did not authenticate even before sign-out (404)" —
it could not establish a session on this application at all, so it reported inconclusive
instead of testing. The lockout check signs in successfully here through the application's own
form, so the capability exists and this check is not using it.

**UR_D04 — updating a student accepts a `role` field. A real gap.**
`api.mass-assignment` executed and produced nothing against the `PATCH` endpoint. Not yet
root-caused beyond that.

**UR_D02 — the override endpoint accepts a lecturer. A known class, already named.**
The screen is registrar-only and correct; the endpoint behind it is not. Discovery crawls as one
identity, a lecturer, so nothing links to the registrar-only screen and nothing reached the
endpoint. This is the same shape as freight's FP_D11, which is recorded as a named gap carrying
its own address rather than as a claim.

**UR_D11 — the grade point average counts withdrawn enrolments. By design.**
No `business-rules.txt` is present, which is the honest default. The ground truth says so in
the entry. A calculation that breaks no field and raises no error is the one class only a stated
rule reaches.

## Three faults in the measurement, found by checking each credit

The first reading of this run was **5 of 11**, the second **3 of 11**, and the third **5 of 11**
again. The number moved because the join was wrong in three separate ways, two of which
inflated it:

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
