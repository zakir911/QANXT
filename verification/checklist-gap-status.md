# Testing checklist v4: where each P1 gap stands

The audit of `Testing_Tool_Checklist_v4.xlsx` listed **332 P1 items** (88 not covered, 113 partly
covered, the rest other forms). This file says, for each one worked on, what was done and how it
was proved. It also lists the items that cannot be closed from inside this product, each with the
reason. A row counts as closed only when the code exists, it ran, and a test shows it can fail.

## Closed or narrowed in code (76 items)

| Items | What now happens | Proof |
| --- | --- | --- |
| SMK-007, SMK-011, SMK-013, SAN-009, FUN-060 | The owner states, in the business-rules file, each account's landing page, which screens each account may open and which controls it is offered, a search on known data, and the critical flow. Each line becomes a test run as that account. A refusal is tested only when another account is stated to be allowed. Anything not stated is listed as needs review | 8 designer tests, 17 browser tests, 18 mutations; live on northwind-bank: 10 true statements passed; four wrong on purpose failed with the reason (a landing, a 403 on a screen stated open, a control stated offered and one stated withheld); an unpaired refusal was not designed and was named; unstated kinds read needs review. Generation itself is held by the live runs, not an integration test |
| FUN-007, MOB-006 (swipe and pinch) | Once the owner states the policy (`concurrent /edit-screen "Field" refused` or `last-wins`), the record is saved from two tabs opened together and the stored value read back: a silent overwrite, or a refusal nobody was told about, fails. Once the owner states a gesture (`swipe left on /gallery "Photo 1" shows "Photo 2"`, `pinch out on /map "Map"`), real touch input is sent through Chromium and the screen read; the browser zooming the whole page is not counted as the application zooming the target. Not stated, the two-tab policy reads needs review | 4 designer tests, 13 browser tests, 18 mutations; live, a correct app passes all three and its flawed twin fails all three with the reason. The first live run caught a false failure (the pinch touched a 29px navigation link named "Map"), fixed before commit |
| SMK-001, SMK-002 | A page that opens must answer 2xx and load its own scripts, styles, fonts and images | flawed page and twin; mutations |
| SMK-004 | Plain HTTP must redirect to HTTPS (`passive.https-redirect`) | flawed server and twin |
| SEC-018, NEG-029 | Fields the owner states must be given together are refused apart | rule tests |
| SEC-020 | An approver approving their own record (`authz.self-approval`) | flawed server and twin |
| UIV-025, UIV-001 (partly) | Visual baselines have an approval step; a match against an unapproved one says so | integration test; console test |
| UIV-002, UIV-003, UIV-031, UIV-021 | Overlapping, covered, cut-off and clipped controls; spinners that never end | 16 browser tests, 17 mutations |
| UIV-014, LOC-001 | Raw message keys and missing translations shown in place of text | browser tests |
| CMP-014, CMP-008, CMP-017 | Pre-ticked marketing consent; tracking or personal data sent before consent | browser tests |
| CMP-001, CBR-014 (partly) | Reports state WCAG 2.2 AA and that results are evidence, not certification | renderer tests |
| MOB-008 | Phone keyboards: email, phone, code and amount fields | browser tests; lab sweep found 4 true cases |
| ACC-019, ACC-030 | Moving content must be pausable (WCAG 2.2.2) | browser tests |
| SEC-106 | Security reports say what a person still has to test | report test |
| NEG-004, NEG-010, NEG-012, NEG-013, NEG-019, NEG-022, NEG-042 | Form tests type number formats and limits, right-to-left text, combining accents, entities, plus-tagged and subdomain email, `javascript:` and `data:` web addresses | 7 designer tests, 3 mutations |
| API-011, API-025 | A 2xx whose body reports a failure (GraphQL `errors`, `success: false`, `error`) | 13 worker tests, 15 control-plane tests |
| API-005, API-008, API-017 | Each field left out; the body sent as `text/plain`; PUT and DELETE sent twice | 6 mutations, 1 equivalent |
| SEC-082 | Client libraries at a version a published advisory covers (`passive.vulnerable-libraries`) | page and twin; 6 mutations |
| SEC-110 | Checked, not changed: the script secrets search matches token shapes, which minification leaves intact | reading the patterns |
| FUN-036, FUN-055 | A value used only once, and an email registered twice under different case, as an owner's rule with `{unique}` and `{UNIQUE}` | 4 browser tests, 2 mutations |
| PER-001, PER-002, PER-008 | LCP, CLS and INP measured on every page; past "poor" on two loads fails | 9 browser tests, 7 mutations; 27 lab pages measured |
| INT-005, REC-005 | Other sites refused: the page's own content must still show | browser tests |
| MOB-001 | One test checks the layout at 320, 360, 390, 430, 768, 1024, 1366 and 1920px | 3 browser tests, 3 mutations; labs: true sideways scrolling on three of five |
| MOB-003 | A phone turned mid-form, and back; every typed value is read at both orientations | 2 designer tests, 1 mutation |
| SEC-009 | Serialised objects in cookies, hidden fields and links, by format header; nothing altered is sent (`passive.serialised-objects`) | twin servers; 5 mutations, 1 only after an off-site link case |
| SEC-079 | Linked storage buckets asked for a listing without credentials, inside the scope only (`passive.storage-listing`) | twin buckets; WSTG-CONF-11 now partly covered |
| REG-007 | The run's retry limit is honoured for timeouts, network, environment and third-party failures only; both attempts kept, a pass on retry is flaky, totals and the gate read the latest attempt | 3 integration tests through the worker endpoints (144 integration tests in all at that commit, not 147 as its message says), 18 policy tests; 5 mutations, 1 only after the test read the gate's metrics, which also found "new failures" counting the superseded attempt |
| Jira and Azure DevOps | A confirmed defect is sent, on a person's request, to Jira (REST v2) or Azure DevOps (JSON Patch work item), and the key and link the tracker returns are kept on the defect and shown on the Defects page. Proposed, rejected and duplicate defects are refused; a second send answers with the stored key. Before this both kinds existed as integration types and nothing sent to either | 16 unit tests pinning each request (address, auth header, content type, fields) through a stub handler, and the export rules against an in-memory database; 4 integration tests (configuration refusals; a loopback tracker refused by the target policy). 7 of 8 mutations caught; the eighth (ignoring the success flag) cannot be observed, because a failed result never carries a key. Live through the dev API against loopback fakes that check auth and fields as each API documents them: Jira ACME-12 and work item 42 created, repeat not resent, proposed refused, wrong token shown as the tracker's 401 reason, in the API and in the console. Not tried against a real Jira or Azure DevOps account, which this environment does not have |
| API-024 | `api.graphql-limits`: a GraphQL endpoint answering, in full and without error, a query 30 levels deep along a relation its own schema names, 500 aliases in one query, or 50 queries batched in one POST, each after a small control was answered (CWE-770, API4:2023). Depth needs the schema, batching needs writes authorised; each says when it was not asked | 7 engine tests against a real server that limits all three (truncating aliases, capping a batch partway) and its twin that limits none; 8 mutations caught, two only after the limited server was made to answer partially rather than refuse outright. The five labs: no finding; four have no endpoint and permits-legacy's sign-in wall reads inconclusive, not clean |
| API-001 | Import OpenAPI 3 (JSON or YAML), Swagger 2 or a Postman v2 collection; every operation is tested from the document alone (status, JSON, example fields, refusal without credentials, not-found) or named with the reason it was skipped | 17 parser and comparison unit tests, 3 integration tests; 9 of 10 mutations caught at first, the tenth after a lowest-success-code case was added; QA NXT's own Swagger parses to 194 operations, matching an independent count; live on clinic-spa, 12 tests from an owner-style document: 9 pass, and the 3 failures are all on the one documented operation the application does not have. GraphQL (SDL or introspection) and WSDL 1.1 are read too: 13 unit and 2 integration tests, 12 of 12 mutations; live, the tests generated from a schema and a WSDL pass on a correct service (which refuses a SOAP call without its SOAPAction) and fail on its flawed twin, one on a GraphQL errors answer and one on a 200 SOAP fault |
| API-002 | Compare a document with the endpoints discovery observed: documented and reached, documented and never reached, observed and undocumented, HTML pages left out | Same tests; live on clinic-spa's recorded endpoints, the one left out of the document (POST /api/appointments/{id}/cancel) is the one undocumented endpoint, and the one invented in it is the one never reached |
| NEG-015 | A date typed as text, in the order its placeholder, label or hint states, is asked to refuse 29 February in a common year and 31 April and to accept the leap day; a date control is asked to accept the 29 February inside its range. A text date whose order is not stated is a named gap, never a guess, and gets no length boundaries | 12 designer and synthesizer unit tests; 10 mutations, all caught, one only after a range starting on 1 March of a leap year was added. Live on a loopback booking form: 5 of 5 pass against a server that validates its dates |
| NEG-017 | The order is asked with a day above 12, which can be read only one way: 13 April written in the stated order is accepted, written the other way round it is refused. This replaces "read 03/04 back and review it", which needs a person | Same tests. Live against a twin that reads dates month first: "refuses 13 April 2028 written MM/DD/YYYY" **fails** with *"it was accepted: … Your visit is booked."*; the twin's refusals of the leap day and of 13/04 read **not evaluated**, because a valid-looking value refused for a rule the form does not declare is never filed as a bug |
| LOC-009 | Every page is opened again in en-US, de-DE, ja-JP and hi-IN, each with its own time zone and the test's session, and fails only on what a locale added: a value its code failed to produce (Invalid Date, £NaN) or a script error the default reading of the same page does not show. How a date should look is the owner's call and is not judged; the dates each locale shows are listed in the verdict for review. A session that cannot be carried to a second context is inconclusive | 9 worker tests against real pages in Chromium (a date parsed back from the reader's format, arithmetic on a decimal comma, a script that throws for German only, a page broken for everyone, a cookie session, a session in the page); 6 mutations caught, the last after the cookie-session page was added. 30 mapped pages across the five labs: 30 pass, 0 false failures. The dates listed on a pass are in the step's message, which the run does not keep; only a failure's message is stored |
| INT-013 | A webhook the owner describes (path, payload with `{{event}}`/`{{resource}}`, where its effect is read) is delivered twice with the same event id: the read after the repeat must equal the read after the first, and the first must have changed something. Event ids are made new on every run (`${unique:name}`) | 3 integration tests for the generator; 8 mutations caught across generator and worker. Live: passes against a receiver that deduplicates, twice in a row; fails against a twin that does not with *"Expected "total" to be 10 but it was 20"* |
| INT-014 | Two events about one record delivered in reverse must leave it as the same two leave another record delivered in order | Live: passes against a receiver that orders by sequence; fails against a last-arrival-wins twin with *"Expected "status" to be shipped but it was paid"* |
| INT-015 | A delivery with a well-formed wrong signature (HMAC SHA-256/1/512, hex or base64, any prefix, computed by the worker at run time over the exact body) must be refused and change nothing; the same delivery correctly signed must then be accepted. The key is an environment secret the test only names. Environment secrets could not be set at all before this: there is now a write-only endpoint that returns names only (defect 246) | 4 worker tests including RFC 4231's HMAC vector; 7 validator tests; 3 secret-store integration tests. Live: passes against a receiver that verifies, fails against a twin that does not with *"Expected a status in "400,401,403" but the response was 200 OK"* |
| Excel export | Runs and security scans as .xlsx (buttons and endpoints), written with no dependency: a summary sheet and a row per attempt or per finding, numbers as numbers, text never a formula, header frozen and filtered, every attempt listed with the one that counts marked | 12 writer and workbook unit tests and 1 integration test; 8 mutations caught; openpyxl reads a sample back with the right types, no formula cells and no warnings |
| SARIF export | A scan as SARIF 2.1.0 (button and endpoint): a rule per check, a result per finding, level and GitHub security-severity from the severity, a fingerprint, a location relative to the application, suppressions for set-aside findings, resolved findings left out, checks run and skipped | 12 unit tests; 7 of 8 mutations caught at first, the eighth after a same-host case was added; the output validates against the published schema with 0 errors, and a control with a bad level fails it |
| MOB-006 (narrowed) | Hover menus must be reachable by touch: a tap in a touch-screen context of the same size and session must open each hover menu, or its link must lead to a page offering the same links. Swipe and pinch gestures are not tested | 5 browser tests (link heading with and without a listing page, CSS hover, mouse-only script, no menu); 4 of 5 mutations caught, the fifth equivalent (the next hover moves the mouse anyway); no lab has a hover menu, so live runs on all five show only that there are no false positives |
| REG-004 | Repeat a run with the same tests and settings (button and endpoint); the existing comparison lists what moved | 2 integration tests, including a repeat whose earlier failure passes and reads as fixed; 2 mutations caught, 1 only after the original was given a build reference |
| FUN-031 | Edit forms (two or more filled fields): change one text field, save, reopen, every other field must be unchanged; old value restored; refusals, unsaved edits and other tests' values are no verdict | 7 browser tests against a real server (sound, clears a field, refuses, drops the save, another test, a one-read flicker); 6 oracle and 4 designer mutations caught; live on registry-records' student form: pass, record restored |
| LOC-010 | Every page: an amount in a named currency must show ISO 4217's decimals for it (zero for JPY/KRW, three for KWD/BHD, two for the rest); rounded amounts, unit prices and rates are not judged | 6 browser tests with a corrected twin and a loading-frame case; 6 mutations caught, 1 only after a plain `$12` fixture, 1 equivalent (`¥` excluded twice); 26 lab pages, no false findings |
| SMK-017 | A run set to stop ends its not-yet-started tests as blocked, naming the critical smoke test that failed for good; a smoke failure being retried stops nothing yet | 3 integration tests (and the run without the option, as a control), 5 unit tests; 4 mutations caught. Off by default |
| TSC-014 | Already met for the browser: every execution records its version and the run report prints it (38,803 stored executions carry one). The product's own build version is not recorded | checked in the database, not changed |
| FUN-044, FUN-045 | Sortable columns sort; Next and Previous move through the rows correctly | 12 browser tests, 7 mutations |

## Cannot be closed from inside this product

Each of these needs something the product does not and should not have. A tool that claimed one
of them would be inventing a result.

**Control of the application's servers or infrastructure.** REC-001 (restart the app server
during use), REC-002 (stop the database, cache or queue), REC-004 (stop one server in a group),
REC-006 (restore a backup), REC-007 (recovery time and data loss), REC-008 (fail over to standby),
PER-016 (server CPU, memory and connection pool), SEC-089 (make the permission check itself fail),
INT-021 (restart a batch job), DAT-012 (schema upgrade and rollback), DEP-003 (roll back an
upgrade). These need the owner's operations team or a chaos tool with that authority. The scan's
scope is the application's public surface.

**Access to storage, code or logs.** SEC-071 (password storage), SEC-072 (encryption at rest and
in backups), SEC-092 (security events are logged), SEC-093 (logs hold no secrets). From outside
the application these are unobservable. A report that said "passed" here would be false.

**A load generator and a stated target.** PER-006, PER-007, PER-009, PER-010, PER-019. Load
testing is a different tool, and a pass needs a target the owner states. The product times single
requests. It does not generate load.

**A person's judgement.** UAT-012 (formally accepting known issues), ACC-002 (captions and
transcripts are accurate), LOC-004 (right-to-left layout reads correctly; the input side is now
typed, see NEG-022), DEP-001 (deploying from the written instructions), CMP-011 (whether test
data is real personal data). The product can list what to check. It cannot sign the check off.

**Browsers or devices this container cannot install.** CBR-001 and CBR-006 (Firefox and WebKit:
the Playwright CDN is blocked here, which is also why `EXEC-015` and `EXEC-016` read not
verified), CBR-003 (real Safari needs macOS), MOB-016 (real phones need a device cloud). The
engine already accepts Firefox and WebKit. It is the environment that lacks them.

**Needs the owner to state expected behaviour first.** DAT-007 (what a delete should cascade to),
PER-009 (throughput target). With the rule stated, the business-rules format can check it.

**Release engineering, not testing.** TSC-046 (signed installers), TSC-047 (self-test on the
protected build) apply once a signed, protected release pipeline exists.

**Kept manual on purpose.** SEC-087 (altering a signed cookie's signature) belongs with the
token-tampering checks (SEC-038, WSTG-SESS-10), which stay with a person.

**Infrastructure scanning outside the declared scope.** SEC-078 (open ports). The scope guard
permits requests to the declared application only. A port scan needs its own written
authorisation and a network scanner. WSTG-CONF-01 is marked manual for the same reason.

## Still open and buildable

**225 of the audit's 332 P1 gaps have not been worked yet.** This file covers 107 of them: the
76 closed or narrowed above, and the ones listed as impossible from inside the product. Every gap
this file names is in one of those two lists. The other 225 are not. By area: security 43,
functional 32, test-case design 25, integration 15, negative 12, end to end 11, data 11,
accessibility 11, acceptance 8, UI 7, API 7, compatibility 6, usability 5, mobile 5, sanity 4,
performance 4, exploratory 4, deployment 4, regression 3, recovery 3, localisation 2, browser 2,
smoke 1 (SMK-015). They are in `AUDIT-REPORT.md` in the audit folder, in the order the audit
ranked them.
