# QA report: QA NXT console, 2026-12-17

Target: the whole QA NXT console (http://localhost:5173) against a local API, worker,
Postgres and Redis, with the clinic-spa lab application as the thing under test.
Tier: Standard (critical, high and medium fixed). Branch `claude/blissful-pasteur-qtbzbs`.

## Health

| | Before | After |
| --- | --- | --- |
| Console pages loading without a script error | 22 of 22 | 22 of 22 |
| Issues found | 6 | 0 open |
| Dashboard figures that contradicted another page | 3 | 0 |
| Failures blamed on the environment on the live run | 6 of 17 | 0 of 13 |
| Bugs proposed twice for one problem | 1 pair per run | 0 |

Pages walked: Dashboard, Projects, Applications, Discovery, Testing, Test runs, run detail,
Defects, Human checks, Coverage, Test cases, Failures, Repository, Security, Audit,
Verification, Reports, Schedules, Healing, and a not-found address.

## Issues

| ID | Severity | Where | What a user saw | Status |
| --- | --- | --- | --- | --- |
| ISSUE-001 | High | Failure diagnosis | "Tells the user when the network is down" filed as the environment's network, though the test cut the network itself. The earlier fix only worked for a payload shape the worker never sends. | Fixed, verified live |
| ISSUE-004 | High | Failure diagnosis | "Copes with the session disappearing": the app crashed (`found.body.map is not a function`) and it was filed as an authentication issue, not the application's problem, because of the 401 the test itself caused. | Fixed, verified live |
| ISSUE-006 | High | Discovery | A search form that submits to its own page was stored twice (`/patients` and `/patients?q=`), so its 37 tests were designed twice and each bug was proposed twice (DEF-0001 and DEF-0002). | Fixed, verified live |
| ISSUE-002 | Medium | Dashboard | "Failed 15" counted test and environment problems with the application's; "Open defects" appeared twice. | Fixed, verified in browser |
| ISSUE-003 | Medium | Dashboard | 8 bugs waiting for review, while the dashboard said "Open defects 0" and "Defects: none open". | Fixed, verified in browser |
| ISSUE-005 | Medium | Test repository | Test names squeezed to about 12 characters per line (4 to 6 lines each); Source showed the raw value "RuleGenerated". | Fixed, verified in browser |

Commits: 2fab3b03b (001), d7f0a903a (002, 003), b8fa5f1d6 (004), 788f76642 (005),
08d8f4ad2 (006). Each server fix has a regression test that failed before the fix and a
paired test for the case that must not change; each was also checked by reverting or
mutating the fix and watching the test go red.

## Live verification

clinic-spa end to end (`node test-lab/run-target.mjs clinic-spa --destructive`), before and
after, same configuration:

| | Before (run 99454e1e) | After |
| --- | --- | --- |
| Forms mapped | 4 | 3 |
| Tests designed | 200 | 163 (the duplicated Patients suite is gone) |
| Failed | 17 | 13 |
| Of those, blamed on the environment | 6 (4 network, 2 sign-in) | 0 |
| Of those, the application's | 10 | 12 |
| Of those, the test's | 1 | 1 (TC-0035, locator change) |
| XSS bug "writes input from q back into the page" | proposed twice | proposed once |
| Planted defects found | 4 of 4 | 4 of 4 |

The network-down tests (TC-0016, TC-0053, TC-0099) and the session test (TC-0070) now read as
application defects at confidence 75. Dashboard and repository fixes were rechecked in the
browser: "Failed: the application 10", "Could not run 7 (1 test, 6 environment; not bugs)",
"Defects: 8 to review", and test names on two lines with Source "Rule generated".

## Not fixed, and why

- **Setup: `.env.example` sets `PLAYWRIGHT_BROWSERS_PATH=` empty.** When the worker script
  loads `.env`, the empty value overrides the container's own setting, and discovery maps 0
  pages with "the browser Playwright needs is not installed". Fixed locally in `.env` (not
  committed, it is a local file). Deferred: changing the example affects every install and
  needs a decision on the default.
- **A console newer than its API renders "NaN".** Seen once, during this session's own
  deploy order (new console, old API). Not a product bug once both ship together.
- **DEF-0005's title is engine wording** ("The element was expected to be hidden but was
  visible"). Low; Standard tier does not fix low.
- **TC-0018 failed once as an application defect on a missing sign-in form** after going
  back, and passed on the next run. Not reproduced, so not changed.

## Process notes

- The 15-minute browser exploration budget expired at 19:50 UTC; exploration after that was
  limited to rechecking fixes and the four pages the first walk had missed.
- The session's worker was restarted mid-run and Postgres went down with it; the run in
  flight was stopped and re-run from a clean start rather than read.

## Tests

- .NET unit: 2295 passed, 0 failed (was 2289 at the start of the session).
- .NET integration: 135 passed, 0 failed.
- Console (vitest): 173 passed; typecheck clean.
