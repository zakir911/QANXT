# Northwind Retail Bank — method, and what this measurement is worth

## Why this target exists

Every detection figure this product publishes, bar one, comes from an application whose
defects were chosen by someone who knew which checks existed. Those numbers describe the labs.
The one exception is `test-lab/registry-records` at 10 of 11.

This is the second exception, and it is built to be harder in a specific way: **the defect list
was drawn from retail banking risk, not from QA NXT's check list, and it deliberately includes
classes the product was not expected to find.** Nine of the thirty-four are money-correctness
faults that no generic oracle can see. Three are integrity faults — idempotency, a concurrency
race, a success screen shown after a rejected payment — that nothing in the product looks for.

A defect list drawn from what a tool already checks measures nothing a buyer cares about. The
point of including the misses is to make the resulting number usable for a go-to-market
decision rather than for a slide.

## Order of work, which is the whole guarantee

1. `target.json` — all 34 defects, with statements, routes and keywords. **Written first.**
2. This file, with the per-class predictions below. **Written second, before any app code.**
3. `data.js` and `server.js` — the application, implemented to contain exactly those defects
   and no others known to me.
4. `business-rules.txt` — the stated rules, for the classes that need them.
5. The run, then the score.

Nothing in steps 1 and 2 was revised after step 3 began, except to correct a factually wrong
ground-truth entry, which is recorded in place with `groundTruthNote` where it happened.

## Predictions, recorded before the first run

Written now so the result cannot be rationalised afterwards. On the registry target three of
six misses turned out to be errors in my own ground truth, every one of which made the product
look worse than it was — so a prediction that proves wrong is as useful as one that proves
right, in either direction.

| Expected | Defects | Why |
| --- | --- | --- |
| **FOUND**, no configuration | D10, D12, D16–D30 (17) | Each has a check built for its shape. The authorization five are the shape the registry's UR_D02 took; the session and injection families are the security engine's core. |
| **FOUND**, but only with a stated business rule | D01–D05, D07, D08, D09 (8) | Money correctness. The figures tie out internally and break no field: a screen showing the wrong interest is a valid screen. The rules engine evaluates a stated rule against what a screen shows, or against what a submission must be refused. |
| **MISS**, even with a rule | D06 (1) | The amortisation total is a sum down a table and across its rows. Freight's FP_D07 was the same shape and is still not found; a third rule shape would be needed. |
| **MISS** | D11, D13, D14, D15, D33 (5) | D13 needs the same state-changing request sent twice and compared. D14 needs two in flight at once. D15 and D33 need the screen compared against the account afterwards. D11 may fall to a boundary oracle; leaning miss. |
| **UNCERTAIN** | D31, D32, D34 (3) | D31 and D32 are the shapes of freight's FP_D15 and FP_D24, both of which needed interaction. D34 should fall to the state-transition oracle. |

**Headline prediction: 17 of 34 with no configuration, 25 of 34 with the business rules
written.** If the product beats that, the gap is worth understanding before believing it. If it
falls short, the shortfall is the product's and goes in the defect record.

## What this is not

**It is not a blind test and must never be quoted as one.** The same person wrote the
application, the ground truth and several of the checks being measured, in the same session.
Choosing defects from banking risk rather than from the check list removes one bias and leaves
others I cannot audit from the inside:

- Which banking risks felt worth including at all.
- How each flaw was shaped in code — a route named `/admin/adjust` is easier to recognise as
  privileged than one named `/ops/reconcile`, and I chose the names.
- That the application is a single Node process with server-rendered HTML and a cookie
  session. A real bank's app is a SPA against a gateway, behind SSO, and this product cannot
  sign in to SSO at all.

**The last point bounds everything here.** This target uses form login because that is what the
product supports. A real retail bank would stop it at the front door, and no number measured
here speaks to that.
