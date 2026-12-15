# Security testing — requirements and the tests that verify them

Each requirement names the golden tests that verify it, and traceability.mjs checks this file against what actually ran: a requirement with no test, a test id that does not exist, and a named test that did not pass are all failures.

Two requirements are deliberately not on this list because nothing here verifies them, and adding a row that points at no evidence would be worse than the gap. Detection against an application QA NXT has not seen is not measurable in a lab whose flaws were written alongside the checks (SECN-003). Browser-driven DOM XSS is not implemented (SECN-002). Both are recorded as NOT VERIFIED in the golden results rather than omitted.

SEC-R43 to SEC-R49 are about QA NXT itself rather than the applications it tests. A security testing tool that is not itself secure is a liability, and its own tenancy, credential handling and target policy are verified by the same kind of test as everything else here.

Reclaiming a scan no worker reported is verified by unit tests rather than golden ones (SecurityScanReaperTests, AbandonedSecurityScanTests), and is deliberately not listed as a requirement here: every row in this file names a golden test, and a row pointing at something traceability.mjs cannot check would make the matrix look complete while proving less. The behaviour needs a grace period to elapse, and a golden suite that waited out a timer is one nobody runs. SECW-N002 records that gap in the golden results.

The controls on a scheduled security scan are verified by unit tests rather than golden ones, for two reasons that are worth stating. A firing needs at least a minute of real time, and a suite that waits out a cron is one nobody runs. And the escalation the service check guards — project:write without security:scan — has no path through the default role matrix, because no stock role holds the first without the second; the check is defence in depth against a customised role, and SecurityScheduleTests exercises it directly. SECW-N003 records both gaps in the golden results.

One more thing verified by unit test rather than a golden one, and worth naming because it went unseen for so long: an act performed outside an HTTP request used to leave no audit record at all. The logger resolved the organization from the signed-in user, a background sweep has no user, and the entry was logged as a warning and discarded — scheduled runs and abandoned scans alike. It now falls back to the tenant the work is being done for, and AuditLoggerTests pins all four cases including the one where nothing can answer. A golden test cannot reach it without waiting out a cron; the firing was driven by hand against a running stack and both entries reached the database.

The check-name agreement has four sides, and only three were held. The attack surface, the selector and the scan record share one C# constant, and SECPL-027 holds that against the engine's roster. The worker's runner map is the fourth: its keys are string literals and they are what a scan dispatches on. A name that drifts there is reported honestly — as a check that did not execute — which makes it worse rather than better, because coverage drops by one for ever and nothing fails. Three vitest tests in the worker now hold its runner list against the C# that defines the names, in both directions and on size; a one-character typo fails two of them.

Checked against golden run `SEC-2026-12-15T05-57-56Z`.

**88 of 90 requirements verified.** 2 unverified.

| Requirement | Verified by | Status |
| --- | --- | --- |
| **SEC-R01** Security testing runs only against an application somebody has explicitly authorized in writing. | SECG-001, SECG-003, SECG-002 | VERIFIED |
| **SEC-R02** Security scope is never unrestricted: an empty allowlist permits nothing and an unlisted host is refused. | SECG-004, SECG-005 | VERIFIED |
| **SEC-R03** Arbitrary URLs are never testable, and cloud metadata and link-local addresses are refused whatever the scope says. | SECG-005, SECG-006, SECG-007, SECG-008, SECG-022 | VERIFIED |
| **SEC-R04** A security check cannot bypass the scope guard; the declared risk can be raised by the HTTP verb and never lowered. | SECG-013, SECG-012, SECE-003 | VERIFIED |
| **SEC-R05** Destructive testing is off by default and needs both a scope that permits it and a caller who may run it. | SECG-012, SECF-008, SECF-012 | VERIFIED |
| **SEC-R06** Security scanning never performs a load or denial-of-service test; every volume probe is bounded and says so. | SECD-007, SECD-014, SECD-025 | VERIFIED |
| **SEC-R07** Production security testing is disabled by default and refused unless authorized for that run. | SECG-016, SECG-017, SECG-018 | VERIFIED |
| **SEC-R08** The security lab uses only synthetic identities and synthetic data; no real credential is used anywhere. | SECD-001, SECD-006, SECE-002 | VERIFIED |
| **SEC-R09** Secrets never appear in the evidence a report links to, and redaction does not destroy the evidence. | SECE-002, SECE-004 | VERIFIED |
| **SEC-R10** No vulnerability is reported without a reproducible request/response exchange behind it. | SECE-001, SECQ-009 | VERIFIED |
| **SEC-R11** A finding's severity is computed from stored factors and is reproducible, never assigned by a model. | SECM-001, SECM-018, SECM-034 | VERIFIED |
| **SEC-R12** Broken object level authorization is detected, with a control proving the owner can read what the intruder cannot. | SECD-001, SECP-001, SECM-001 | VERIFIED |
| **SEC-R13** Broken function level authorization and privilege escalation are detected. | SECD-002, SECD-003, SECP-002, SECP-003 | VERIFIED |
| **SEC-R14** Missing authorization and unverified tokens are detected. | SECD-004, SECD-005, SECP-004, SECP-005 | VERIFIED |
| **SEC-R15** Authentication weaknesses are detected: user enumeration, missing lockout, session survival after sign-out, excessive session lifetime and reset-token reuse. | SECD-006, SECD-007, SECD-008, SECD-009, **SECD-010 FAIL** | **FAILED** |
| **SEC-R16** API security flaws are detected: mass assignment, missing input validation, unsafe methods, missing rate limiting and excessive data exposure. | SECD-011, SECD-012, SECD-013, SECD-014, SECD-015 | VERIFIED |
| **SEC-R17** Reflected and stored XSS are detected, and reflection alone is never reported as XSS. | SECD-016, SECD-017, SECS-003, SECS-004 | VERIFIED |
| **SEC-R18** SQL, NoSQL, command and template injection are detected by indicator, with nothing extracted or executed. | SECD-018, SECD-019, SECD-020, SECD-021 | VERIFIED |
| **SEC-R19** CSRF and missing origin validation are detected, with a control that the legitimate request succeeds. | SECD-022, SECD-023, SECP-022, SECP-023 | VERIFIED |
| **SEC-R20** File upload restrictions are tested without uploading anything executable, and path traversal in a filename is detected. | SECD-024, SECD-025, SECD-026 | VERIFIED |
| **SEC-R21** Open redirect is detected by reading the Location header and never by following it. | SECD-027, SECP-027 | VERIFIED |
| **SEC-R22** SSRF is detected without probing cloud metadata by default. | SECD-028, SECP-028, SECS-009 | VERIFIED |
| **SEC-R23** Passive checks detect missing security headers, insecure cookie attributes, dangerous CORS, directory listings, exposed source maps and verbose errors. | SECD-029, SECD-030, SECD-031, SECD-032, SECD-033, SECD-034 | VERIFIED |
| **SEC-R24** A permissive CORS policy without credentials is not reported as a vulnerability. | SECS-007 | VERIFIED |
| **SEC-R25** Every detector is silent against the corrected application; false positives are measured, not assumed. | **SECR-001 FAIL**, SECP-001, SECP-016, SECP-029 | **FAILED** |
| **SEC-R26** Endpoints that behave correctly produce no finding even while the rest of the application is vulnerable. | SECS-001, SECS-002, SECS-005, SECS-006, SECS-008 | VERIFIED |
| **SEC-R27** Scan profiles bound what a scan will do, and each profile refuses the risk levels above it. | SECF-002, SECF-008, SECF-010, SECF-011 | VERIFIED |
| **SEC-R28** What a scan was refused is recorded, so coverage can be read from what it did not do. | SECE-003, SECQ-005 | VERIFIED |
| **SEC-R29** Areas a scan cannot decide are reported as untested, never as clean. | SECX-001, SECQ-010 | VERIFIED |
| **SEC-R30** A build with no security scan is never reported as passing a security gate. | SECQ-001 | VERIFIED |
| **SEC-R31** A partial scan does not pass a security gate however clean its findings were. | SECQ-004, SECQ-005 | VERIFIED |
| **SEC-R32** New findings at or above the configured severity block a build; the gate can also pass. | SECQ-002, SECQ-011 | VERIFIED |
| **SEC-R33** A security regression fails the gate at any severity. | SECQ-007, SECB-004 | VERIFIED |
| **SEC-R34** A suppressed finding with no written justification and no named decision-maker is counted as open. | SECQ-006, SECT-001, SECT-002, SECT-003, SECT-004, SECT-005 | VERIFIED |
| **SEC-R35** A finding's status history is appended to, never overwritten, so the decisions form an audit trail. | SECT-006 | VERIFIED |
| **SEC-R36** A false positive suppresses one finding and never the same class elsewhere. | SECT-007 | VERIFIED |
| **SEC-R37** Nothing automated can mark a security finding resolved or suppressed; self-healing cannot hide a regression. | SECT-008, SECB-002, SECB-003 | VERIFIED |
| **SEC-R38** A finding absent from a scan is never recorded as fixed on absence alone. | SECB-002, SECB-003 | VERIFIED |
| **SEC-R39** Findings have a stable identity across runs that survives rewording and severity revision. | SECB-001, SECB-005 | VERIFIED |
| **SEC-R40** No report claims an application is secure or that it has zero vulnerabilities. | SECQ-003, SECQ-010 | VERIFIED |
| **SEC-R41** A low-confidence finding goes to review rather than stopping a release. | SECQ-008 | VERIFIED |
| **SEC-R42** Security scanning, triage and authorization are permission-gated in the API and in the console, and none is available to a read-only user. | SECG-015, SECG-011 | VERIFIED |
| **SEC-R43** QA NXT's own API refuses unauthenticated and forged-token requests on every data endpoint. | SEC-G01, SEC-G02 | VERIFIED |
| **SEC-R44** QA NXT isolates tenants: one organization cannot read or act inside another's data by knowing an identifier. | SEC-G03, SEC-G04 | VERIFIED |
| **SEC-R45** QA NXT stores injection payloads as data and never executes them. | SEC-G05 | VERIFIED |
| **SEC-R46** QA NXT refuses to point its own crawler or scanner at targets that are never legitimate. | SEC-G06, SEC-G11 | VERIFIED |
| **SEC-R47** Credentials QA NXT stores for an application under test are never returned by its API. | SEC-G07 | VERIFIED |
| **SEC-R48** QA NXT's own artifact paths cannot be turned into a traversal, and arbitrary script execution needs an explicit opt-in. | SEC-G08, SEC-G09 | VERIFIED |
| **SEC-R49** QA NXT sets the browser security headers it claims to. | SEC-G10 | VERIFIED |
| **SEC-R50** The security controls permit an authorized scan as well as refusing an unauthorized one; they are not a refusal of everything. | SECG-024, SECF-001, SECF-005, SECQ-011 | VERIFIED |
| **SEC-R51** A security scope is stored with the written authorization, the person who gave it and when, and cannot be enabled without one. | SECPL-001, SECPL-002, SECPL-003, SECPL-005 | VERIFIED |
| **SEC-R52** Destructive testing and production can never be authorized together, refused where somebody configures it rather than one request at a time. | SECPL-004 | VERIFIED |
| **SEC-R53** A scan cannot be recorded against an application with no enabled scope, and a finding with no evidence is refused rather than stored. | SECPL-006, SECPL-014 | VERIFIED |
| **SEC-R54** A stored finding's first sighting is Potential; reproduction across scans is what makes it Confirmed. | SECPL-007, SECPL-008 | VERIFIED |
| **SEC-R55** Stored findings have a stable identity: the same flaw reported again updates its row and keeps the new severity. | SECPL-008 | VERIFIED |
| **SEC-R56** Triage through the API refuses a suppression with no justification or one too short to be one, and records the decision in the audit log. | SECPL-009, SECPL-010, SECPL-011 | VERIFIED |
| **SEC-R57** A resolved finding detected again becomes a regression, its disposition does not survive, and the stored scan's gate reads FAIL. | SECPL-012, SECPL-013 | VERIFIED |
| **SEC-R58** Security findings, scans and scopes are invisible to another tenant. | SECPL-015 | VERIFIED |
| **SEC-R59** The platform's security gate and the JavaScript mirror produce the same decision and the same words; two implementations of one control do not drift. | SECPL-016 | VERIFIED |
| **SEC-R60** A finding a scan could not reproduce goes to NeedsReview with the reason, and is never resolved on absence alone. | SECPL-020 | VERIFIED |
| **SEC-R61** A finding reproduced after a scan missed it returns to Confirmed and the stale not-reproduced note is cleared. | SECPL-021 | VERIFIED |
| **SEC-R62** A security trend carries the coverage each point was measured at, and flags a scan that covered materially less than the one before it. | SECPL-017, SECPL-018 | VERIFIED |
| **SEC-R63** An application with no recorded scan is described as untested, never as clean. | SECPL-019 | VERIFIED |
| **SEC-R64** A security attack surface is derived from the knowledge graph: which endpoints take an object identifier, change state, take a file or carry a destination parameter, each naming the checks it implies. | SECPL-022, SECPL-023 | VERIFIED |
| **SEC-R65** An attack surface always carries the caveat that it describes what discovery walked rather than the application. | SECPL-023, SECPL-022 | VERIFIED |
| **SEC-R66** A change selects the security checks covering the surface it reaches, and a change matching nothing selects nothing rather than implying safety. | SECPL-024, SECPL-025 | VERIFIED |
| **SEC-R67** A narrowed security selection reports the full implied set as configured, so it cannot buy a passing gate. | SECPL-025 | VERIFIED |
| **SEC-R68** A check covering a currently open finding stays selected whatever the change touched. | SECPL-024 | VERIFIED |
| **SEC-R69** A release assessment always carries a security posture, and a build nobody scanned reads as NOT SECURITY TESTED rather than being omitted. | SECPL-026 | VERIFIED |
| **SEC-R70** The platform and the engine name every security check identically. | SECPL-027 | VERIFIED |
| **SEC-R71** A new Critical finding and a security regression each notify whoever is configured to care, at Problem severity, carrying no evidence, payload or response value — and a Critical resting on a single unreproduced indicator does not, matching what the gate weighs. | SECPL-028, SECPL-029 | VERIFIED |
| **SEC-R72** The main dashboard always carries a security section, and a project nobody has scanned reads as untested rather than having no section at all. | SECPL-030, SECPL-031 | VERIFIED |
| **SEC-R73** The dashboard names how many applications are unauthorized and how many are authorized but never scanned, so coverage gaps are visible rather than inferred from an absence. | SECPL-030 | VERIFIED |
| **SEC-R74** QA NXT runs a security scan itself: starting one queues a job carrying the scope as authorized, a worker consumes it and issues the requests, and what it did is recorded against the scan that was started. The worker never looks a scope up and cannot widen the one it is given. | SECW-003, SECW-004 | VERIFIED |
| **SEC-R75** A scan cannot be started against an application with no enabled scope carrying a written authorization, nor against one discovery has not walked — a scan with no targets would issue no requests and still be stored as a scan, which reads as a clean result. | SECW-001, SECW-002 | VERIFIED |
| **SEC-R76** A scan that has been queued but not run reports NOT SCANNED rather than a clean result, and its gate does not pass on the strength of having found nothing yet. | SECW-003 | VERIFIED |
| **SEC-R77** Coverage is read from what the worker executed rather than from what was asked for: a check that was refused, threw, found nothing to point at or has no runner is reported as untested, and a narrowed run keeps the full implied set as its denominator so it cannot pass the gate on partial coverage. | SECW-006, SECW-007, SECW-008 | VERIFIED |
| **SEC-R78** Every finding crossing from the worker to the platform carries a severity and a confidence from the shared vocabulary, and the engine's ordering and the platform's enums are checked against each other rather than assumed to agree. Every finding the engine can emit declares a confidence. | SECW-005, SECW-010, SECE-005 | VERIFIED |
| **SEC-R79** A scan's record of what it found is its own and does not empty out when a later scan sees the same flaws. A finding is a flaw and outlives the scans that see it, so an emptied scan would read as a run that found nothing rather than as a record to look elsewhere for. | SECW-012 | VERIFIED |
| **SEC-R80** Starting a scan is audited as its own act, distinct from recording one: it is the moment authorization is spent, and a scan that starts and never reports leaves only that line behind. | SECW-009 | VERIFIED |
| **SEC-R81** A scan's targets come from what discovery walked, and the surface they are built from carries that as its first caveat — so a coverage fraction is never read as a fraction of the application. | SECW-011 | VERIFIED |
| **SEC-R82** DOM-based XSS is decided by driving a real browser at the page and observing whether an inert marker executed, not by inferring it from a sink appearing in the response. A response-only scan still reports it as not testable rather than as absent. | SECW-013, SECX-001 | VERIFIED |
| **SEC-R83** The browser-driven check reports nothing against the same page with its sink corrected: the finding rests on the payload having run, not on the sink being present in the source. | SECW-014 | VERIFIED |
| **SEC-R84** A check that needs a browser counts as executed coverage when one was available, and is reported as an untested area when one was not — never as a page that was examined and found safe. | SECW-015, SECW-008 | VERIFIED |
| **SEC-R85** Browser-driven work goes through the same scope guard, the same rate pacing and the same refusal ledger as an HTTP request. A second scope check living next to the browser is how the two drift, and a drift in that direction means a browser pointed somewhere nobody authorized. | SECW-013 | VERIFIED |
| **SEC-R86** A security scan can be scheduled against one named application, and a schedule with no application to scan is refused — one that fires for ever and starts nothing reads in a list exactly like one that is working. | SECW-016 | VERIFIED |
| **SEC-R87** The attack surface and the change-impact selection are reachable by the people who need them — the surface on the console's security page with its caveats above the list, and the selection as a CLI command a pipeline can pipe a diff into. A capability nothing surfaces is one nobody can act on, however well it is tested. | SECPL-022, SECPL-023, SECPL-024 | VERIFIED |
| **SEC-R88** Security testing against an environment declared production reads and writes nothing, and each rung of that is authorized separately: the scope guard permits a read only once production is authorized on the environment and the account carries the permission, it refuses every state-changing request however well authorized the caller is, and signing in to production is its own authorization because a sign-in is itself a POST. A scan that refused everything would be an outage and a scan that wrote would be dangerous, so both halves are measured rather than reasoned about. | SECG-025, SECG-026, SECN-001, SECW-018 | VERIFIED |
| **SEC-R89** Work the platform started and cannot finish is reconciled rather than left to read as clean. A scan no worker ever reports is ended as abandoned with its reason naming the platform rather than the application, and its gate still reads NOT SCANNED — an authorized scan that never ran must never read as a clean one. A schedule fires a scan by itself and the audit trail says which schedule did, and a schedule cannot be used as a route to destructive testing: it refuses, disables itself, and records why. | SECW-N002, SECW-N003, SECW-017 | VERIFIED |
| **SEC-R90** The detection rate is measured against an application whose defects were chosen and written down before a line of it existed, and the measurement is audited rather than quoted — the headline is recomputed from the per-defect verdicts, every claimed detection has to carry a route and a message, and the verdict list has to cover exactly the defects the ground truth declares. A rate measured against a lab whose flaws were written beside the checks that find them describes the lab, not the product. Browser-driven DOM XSS is the one detection this suite cannot exercise, because it drives the engine directly and the engine holds no browser: SECN-002 abstains and says so, and it is deliberately NOT named below — a requirement that cites an abstention as its evidence is claiming a property nothing established. | SECN-003 | VERIFIED |

## Unverified

- **SEC-R15** — FAILED. Failed: SECD-010.
- **SEC-R25** — FAILED. Failed: SECR-001.

## Tests claimed by no requirement

287 test(s). A test nobody can connect to a requirement is either verifying something undocumented or verifying nothing. This is reported rather than failed, because a test can legitimately exist to cover a defect no requirement anticipated. 286 of them belong to suites this matrix does not cover — they are the product certification's, not this document's — and 1 are continuous-quality tests that no requirement above names.

465 test id(s) are known to exist: 319 written as literals in a suite, 146 built at run time and proven by having executed.

```
ACC-001  ACC-002  ACC-003  ACC-004  ACC-005  ACC-006  AIF-006  AIF-007  AIF-008  AIF-009  API-001  API-002
API-003  API-004  API-005  API-006  API-007  API-008  API-009  API-010  API-011  API-012  API-013  API-014
AQF-014  AQF-025  AQF-026  AQF-027  AQN-041  AQN-042  AQN-043  AQN-044  AQN-045  AQP-019  AQP-020  AQP-021
AQP-022  AQX-016  AQX-017  AQX-018  ASRT-001  ASRT-002  ASRT-003  ASRT-004  ASRT-005  ASRT-006  ASRT-007  ASRT-008
ASRT-009  ASRT-010  AUD-001  AUD-002  AUD-003  AUD-004  AUD-005  AUD-006  AUD-007  AUD-008  CI-001  CI-002
CI-003  CI-004  CI-005  CI-006  CI-007  CI-008  CIS-001  CIS-002  CIS-003  CIS-004  CIS-005  CIS-006
CIS-007  CIS-008  CIS-009  CIS-010  CIS-011  CIS-012  CON-001  CON-002  CON-003  CON-004  CON-005  CON-006
CON-007  CON-008  CON-009  CON-010  CON-011  CON-012  CON-013  CON-014  COR-001  COR-002  COR-003  COR-004
COR-005  COR-006  COR-007  DAT-001  DAT-002  DAT-003  DAT-004  DAT-005  DAT-006  DAT-007  DAT-008  DET-012
DISC-001  DISC-002  DISC-003  DISC-004  DISC-005  DISC-010  DISC-011  DISC-012  DISC-013  DISC-014  DISC-015  EXEC-001
EXEC-009  EXEC-010  EXEC-011  EXEC-012  EXEC-013  EXEC-014  EXEC-017  EXEC-018  EXEC-019  EXEC-020  FA-001  FA-012
FA-013  FA-014  FA-015  FA-016  GEN-006  GEN-007  GEN-008  GEN-009  GEN-010  GEN-011  GEN-012  GEN-013
GEN-014  GEN-015  GEN-016  HEAL-G01  HEAL-G02  HEAL-G03  HEAL-G04  HEAL-G05  HEAL-G06  HEAL-G07  HEAL-G08  HEAL-M01
HEAL-M02  ISO-001  ISO-002  ISO-003  ISO-004  ISO-005  ISO-006  ISO-007  NOT-001  NOT-002  NOT-003  NOT-004
NOT-005  NOT-006  NOT-007  NOT-008  OBS-001  OBS-002  OBS-003  OBS-004  OBS-005  PERF-001  PERF-002  PERF-003
REG-001  REG-002  REG-003  REG-004  REG-005  REG-006  REG-007  REG-008  REG-009  REG-010  REG-011  REG-012
REL-001  REL-002  REL-003  REL-004  REL-005  REL-006  REL-007  RLS-001  RLS-002  RLS-003  RLS-004  RLS-005
RLS-006  RLS-007  SCH-001  SCH-002  SCH-003  SCH-004  SCH-005  SCH-006  SCH-007  SECF-003  SECF-004  SECF-006
SECF-007  SECF-009  SECG-009  SECG-010  SECG-014  SECG-019  SECG-020  SECG-021  SECG-023  SECM-002  SECM-003  SECM-004
SECM-005  SECM-006  SECM-007  SECM-008  SECM-009  SECM-010  SECM-011  SECM-012  SECM-013  SECM-014  SECM-015  SECM-016
SECM-017  SECM-019  SECM-020  SECM-021  SECM-022  SECM-023  SECM-024  SECM-025  SECM-026  SECM-027  SECM-028  SECM-029
SECM-030  SECM-031  SECM-032  SECM-033  SECN-002  SECP-006  SECP-007  SECP-008  SECP-009  SECP-010  SECP-011  SECP-012
SECP-013  SECP-014  SECP-015  SECP-017  SECP-018  SECP-019  SECP-020  SECP-021  SECP-024  SECP-025  SECP-026  SECP-030
SECP-031  SECP-032  SECP-033  SECP-034  VIS-001  VIS-002  VIS-003  VIS-004  VIS-005  VIS-006  VIS-007
```

