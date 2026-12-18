# QA report: QA NXT console, regression + permits-legacy, 2026-12-18

Scope (chosen): recheck the 22 console pages against the 2026-12-17 baseline, then run a
differently built lab application end to end and QA what the product reports for it.
permits-legacy is a server-rendered app with HTTP Basic sign-in, no anti-forgery tokens and
state changes through GET links. Tier: Standard.

## Regression against 2026-12-17

All 22 pages load with no script errors. The six fixes from the last run held: dashboard
split, proposed-bug count, repository layout, failure verdicts, and single form records.

## Issues

| ID | Severity | What a user saw | Status |
| --- | --- | --- | --- |
| ISSUE-008 | High | permits-legacy: six "is not shown to a signed-out visitor" tests filed as one **Critical security bug**. The page was shown because the browser never signed out: Chromium caches Basic credentials, and clearing cookies, dropping credentials and stripping the header all left it signed in (measured: 200 each vs 401 without credentials). These tests are now blocked with the reason, not filed against the app. | Fixed, verified live |
| ISSUE-007 | Medium | One run, two pass rates: 90.9% (169 of 186) on the dashboard vs 94.4% (169 of 179) on its run page. "Failed: the application 10" also said "17 new". | Fixed, verified in browser |
| ISSUE-009 | Medium | ISSUE-008's reason read "HTTP Basic \*\*\*REDACTED\*\*\*": the secret masker took the wording for a credential. Reworded; a test checks it survives masking. | Fixed, verified live |
| ISSUE-010 | Low-medium | Runs list "8 could not run" (blocked) vs dashboard tile "Could not run 0" (test and environment failures only). Tile renamed "Failed: test or environment". | Fixed, verified in browser |

Commits: 2f70d6eae (007), 7d64fc383 (008), e4a6453ee (009), 64aa4cad3 (010).

## Live: permits-legacy, before and after

| | Before | After |
| --- | --- | --- |
| Failed | 30 (28 application, 2 test) | 22 |
| Blocked, with the reason | 0 | 8 |
| Bugs proposed | 13 (one Critical, false) | 12 |
| Planted defects found | 4 of 4 | 4 of 4 |
| Run page vs dashboard pass rate | could disagree | 87.5% on both |

The remaining 12 bugs were read one by one: the XSS, the fee total, the missing
anti-forgery token, double submission, and accessibility and small-screen findings. The
planted ones match; none of the others was obviously false on reading.

## Not fixed, and why

- **Whether a Basic-auth page refuses a signed-out visitor is now unanswered by these
  tests.** The right way to ask is a request sent without credentials (the security scan's
  credential-free probe already does this per address). Wiring those tests to it is a larger
  change, so it is named rather than done.
- Carried over: `.env.example`'s empty `PLAYWRIGHT_BROWSERS_PATH` (in TODOS).
- Not a product issue, but worth knowing: `run-target.mjs` does not start permits-legacy and
  writes a result file saying "unreachable"; the file was restored each time.

## Environment notes

The session's worker restarted twice and took Postgres, Redis, the API, worker, console and
lab servers down each time. Each time the stack was restarted and the interrupted run
discarded rather than read. Uncommitted work survived both restarts.

## Tests

.NET unit 2296 passed; .NET integration 135 passed; worker 1030 passed, 26 skipped;
console 173 passed. Every fix has a regression test that was red before the fix (or with the
fix mutated out) and a paired test for what must not change.
