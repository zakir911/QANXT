# Continuous quality — requirements and the tests that verify them

Each requirement names the golden tests that verify it. traceability.mjs checks this file against what actually ran: a requirement with no test, a test id that does not exist, and a named test that did not pass are all failures. A table nobody checks is a table that rots.

Checked against golden run `2026-12-25T21-05-39Z`.

**30 of 34 requirements verified.** 4 unverified.

| Requirement | Verified by | Status |
| --- | --- | --- |
| **CQ-R01** A pipeline can run QA NXT from a command line and act on the result without parsing output. | CI-001, CI-006, CIS-001 | VERIFIED |
| **CQ-R02** Every documented exit code can actually be produced, and each distinguishes who should look at the failure. | CIS-001, CIS-002, CIS-003, CIS-004, CIS-005, CIS-006, CIS-007, CIS-008, CIS-010, CIS-012, CI-005 | VERIFIED |
| **CQ-R03** A run publishes evidence whether it passed or failed. | CI-001, CIS-002, **VIS-004 FAIL** | **FAILED** |
| **CQ-R04** A failure is reported with enough context to act on without opening the platform. | CI-002, ACC-004, COR-001, COR-003 | VERIFIED |
| **CQ-R05** A run records where it came from, so a failure can be traced to the commit and the deployment that produced it. | CI-007, CIS-009 | VERIFIED |
| **CQ-R06** API endpoints can be tested as first-class test cases, in the same engine as UI tests. | API-001, API-002, API-004, API-013 | VERIFIED |
| **CQ-R07** An API contract change is detected against a stored baseline and classified by how badly it breaks callers. | CON-001, CON-002, CON-003, CON-005, CON-006 | VERIFIED |
| **CQ-R08** A UI failure caused by an API call is explained as such, rather than as a broken locator. | COR-001, COR-002, COR-003 | VERIFIED |
| **CQ-R09** A change selects the tests it reaches, and says why each was or was not selected. | REG-001, REG-002, **REG-008 FAIL**, REG-009 | **FAILED** |
| **CQ-R10** Regression runs happen on a schedule without anybody asking, and a schedule that stops running says so. | SCH-001, SCH-002, SCH-003, SCH-004, SCH-005 | VERIFIED |
| **CQ-R11** A quality gate produces PASS, FAIL or REVIEW, and REVIEW survives to the pipeline as its own answer. | CIS-003, CIS-010, CIS-011, CI-004 | VERIFIED |
| **CQ-R12** A quality gate rule whose metric this run could not measure is reported as unmeasured, never as satisfied. | ACC-005, VIS-005 | VERIFIED |
| **CQ-R13** A release decision can be made from what changed, not only from what is broken. | RLS-001, RLS-002, RLS-003, RLS-005, RLS-007 | VERIFIED |
| **CQ-R14** Coverage that stops being exercised is visible rather than silently dropped. | RLS-004 | VERIFIED |
| **CQ-R15** A failure is told to whoever configured a channel, and whether they were told is recorded. | NOT-001, NOT-002, NOT-006 | VERIFIED |
| **CQ-R16** Notifications never carry a credential, checked against the bytes sent. | NOT-005, NOT-007 | VERIFIED |
| **CQ-R17** Test data is reproducible from a seed, so a failure can be reproduced. | DAT-002 | VERIFIED |
| **CQ-R18** A credential is never stored as a literal in test data, and is never returned by any read. | DAT-003, DAT-004, DAT-005 | VERIFIED |
| **CQ-R19** Accessibility is measured against named rules, and a clean result is not reported as a clearance. | ACC-001, ACC-002, ACC-006 | VERIFIED |
| **CQ-R20** A team can measure accessibility before enforcing it. | ACC-003 | VERIFIED |
| **CQ-R21** Visual changes are detected against a baseline, with a noise floor that does not produce false differences. | **VIS-001 FAIL**, **VIS-002 FAIL**, **VIS-006 FAIL** | **FAILED** |
| **CQ-R22** A visual difference asks for a person by default rather than failing the build, and what was masked is on the record. | VIS-003, **VIS-006 FAIL** | **FAILED** |
| **CQ-R23** QA NXT never tests outside its configured authorization boundary, and production is refused without an explicit written authorization. | CIS-008, SCH-005, API-008, NOT-008 | VERIFIED |
| **CQ-R24** A security refusal is reported distinctly from a permissions failure, so nobody resolves it by widening access. | CIS-005, CIS-008 | VERIFIED |
| **CQ-R25** A run is never silently finished twice, and one occurrence of a schedule starts exactly one run. | SCH-003, NOT-002 | VERIFIED |
| **CQ-R26** Every continuous-quality surface is scoped to one tenant, and a denial is accompanied by the owner's successful read. | ISO-001, ISO-002, ISO-003, ISO-004, ISO-005, ISO-006 | VERIFIED |
| **CQ-R27** The audit trail can be read through the product, is scoped to one organization, and no parameter widens it. | ISO-007, AUD-005, AUD-006 | VERIFIED |
| **CQ-R28** Actions that change what the platform will permit — authorizing production, changing a schedule, changing a quality gate — are recorded with who asked and why. | AUD-001, AUD-002, AUD-003 | VERIFIED |
| **CQ-R29** A failed or refused action is recorded as such rather than omitted, and never carries the credential that was attempted. | AUD-004, AUD-007, AUD-008 | VERIFIED |
| **CQ-R30** One correlation id follows a request from the caller through the API and the queue to the execution and the audit record, and a caller cannot abuse it. | OBS-001, OBS-002, OBS-003, OBS-005 | VERIFIED |
| **CQ-R31** Liveness and readiness are separable, so a dependency outage does not present as a dead process. | OBS-004 | VERIFIED |
| **CQ-R32** A model provider that fails — by timing out, erroring, or answering unusably — fails the request visibly and never causes a fabricated result. | AIF-001, AIF-002, AIF-003, AIF-004, AIF-005 | VERIFIED |
| **CQ-R33** Model output is data and never instruction: schema-valid output carrying injected commands reaches no test as an action. | AIF-006 | VERIFIED |
| **CQ-R34** Deterministic execution is independent of the model: a provider outage does not stop a test run, and every model failure is recorded with its reason. | AIF-007, AIF-008 | VERIFIED |

## Unverified

- **CQ-R03** — FAILED. Failed: VIS-004.
- **CQ-R09** — FAILED. Failed: REG-008.
- **CQ-R21** — FAILED. Failed: VIS-001, VIS-002, VIS-006.
- **CQ-R22** — FAILED. Failed: VIS-006.

## Tests claimed by no requirement

678 test(s). A test nobody can connect to a requirement is either verifying something undocumented or verifying nothing. This is reported rather than failed, because a test can legitimately exist to cover a defect no requirement anticipated. 636 of them belong to suites this matrix does not cover — they are the product certification's, not this document's — and 42 are continuous-quality tests that no requirement above names.

774 test id(s) are known to exist: 319 written as literals in a suite, 455 built at run time and proven by having executed.

```
AIF-009  API-003  API-005  API-006  API-007  API-009  API-010  API-011  API-012  API-014  AQE-001  AQE-002
AQE-003  AQE-004  AQE-005  AQE-006  AQE-007  AQE-008  AQE-009  AQE-010  AQE-011  AQE-012  AQE-012b  AQE-013
AQE-014  AQE-015  AQE-016  AQE-017  AQE-018  AQE-019  AQE-020  AQE-021  AQE-022  AQE-023  AQE-024  AQE-025
AQE-026  AQE-027  AQE-028  AQE-029  AQE-030  AQE-031  AQE-032  AQE-033  AQE-034  AQE-035  AQE-036  AQE-037
AQE-038  AQE-039  AQE-040  AQE-041  AQE-042  AQE-043  AQE-044  AQE-045  AQE-046  AQE-047  AQE-048  AQE-049
AQE-050  AQF-001  AQF-002  AQF-003  AQF-004  AQF-005  AQF-006  AQF-007  AQF-008  AQF-009  AQF-010  AQF-011
AQF-012  AQF-013  AQF-014  AQF-015  AQF-016  AQF-017  AQF-018  AQF-019  AQF-020  AQF-021  AQF-022  AQF-023
AQF-024  AQF-025  AQF-026  AQF-027  AQF-028  AQF-029  AQF-030  AQI-001  AQI-002  AQI-003  AQI-004  AQI-005
AQI-006  AQI-007  AQI-008  AQI-009  AQI-010  AQI-011  AQI-012  AQI-013  AQI-014  AQI-015  AQI-016  AQI-017
AQI-018  AQI-019  AQI-020  AQI-021  AQI-022  AQI-023  AQI-024  AQI-025  AQI-026  AQI-027  AQI-028  AQI-029
AQI-030  AQI-031  AQI-032  AQI-033  AQI-034  AQI-035  AQI-036  AQI-037  AQI-038  AQI-039  AQI-040  AQI-041
AQI-042  AQI-043  AQI-044  AQI-045  AQI-046  AQI-047  AQI-048  AQI-049  AQI-050  AQI-051  AQI-052  AQI-053
AQI-054  AQI-055  AQI-056  AQI-057  AQI-058  AQI-059  AQI-060  AQI-061  AQI-062  AQI-063  AQI-064  AQI-065
AQI-066  AQI-067  AQI-068  AQI-069  AQI-070  AQI-071  AQI-072  AQI-073  AQI-074  AQI-075  AQN-001  AQN-002
AQN-003  AQN-004  AQN-005  AQN-006  AQN-007  AQN-008  AQN-009  AQN-010  AQN-011  AQN-012  AQN-013  AQN-014
AQN-015  AQN-016  AQN-017  AQN-018  AQN-019  AQN-020  AQN-021  AQN-022  AQN-023  AQN-024  AQN-025  AQN-026
AQN-027  AQN-028  AQN-029  AQN-030  AQN-031  AQN-032  AQN-033  AQN-034  AQN-035  AQN-036  AQN-037  AQN-038
AQN-039  AQN-040  AQN-041  AQN-042  AQN-043  AQN-044  AQN-045  AQP-001  AQP-002  AQP-003  AQP-004  AQP-005
AQP-006  AQP-007  AQP-008  AQP-009  AQP-010  AQP-011  AQP-012  AQP-013  AQP-014  AQP-015  AQP-016  AQP-017
AQP-018  AQP-019  AQP-020  AQP-021  AQP-022  AQP-023  AQP-024  AQP-025  AQP-026  AQP-027  AQP-028  AQP-029
AQP-030  AQP-031  AQP-032  AQP-033  AQP-034  AQP-035  AQP-036  AQP-037  AQP-038  AQP-039  AQP-040  AQP-041
AQP-042  AQP-043  AQP-044  AQP-045  AQX-001  AQX-002  AQX-003  AQX-004  AQX-005  AQX-006  AQX-007  AQX-008
AQX-009  AQX-010  AQX-011  AQX-012  AQX-013  AQX-014  AQX-015  AQX-016  AQX-017  AQX-018  AQX-019  AQX-020
AQX-021  AQX-022  AQX-023  AQX-024  AQX-025  ASRT-001  ASRT-002  ASRT-003  ASRT-004  ASRT-005  ASRT-006  ASRT-007
ASRT-008  ASRT-009  ASRT-010  CI-003  CI-008  CON-004  CON-007  CON-008  CON-009  CON-010  CON-011  CON-012
CON-013  CON-014  COR-004  COR-005  COR-006  COR-007  DAT-001  DAT-006  DAT-007  DAT-008  DET-001  DET-002
DET-003  DET-004  DET-005  DET-006  DET-007  DET-008  DET-009  DET-010  DET-011  DET-012  DISC-001  DISC-002
DISC-003  DISC-004  DISC-005  DISC-006  DISC-007  DISC-008  DISC-009  DISC-010  DISC-011  DISC-012  DISC-013  DISC-014
DISC-015  EXEC-001  EXEC-002  EXEC-003  EXEC-004  EXEC-005  EXEC-006  EXEC-007  EXEC-008  EXEC-009  EXEC-010  EXEC-011
EXEC-012  EXEC-013  EXEC-014  EXEC-015  EXEC-016  EXEC-017  EXEC-018  EXEC-019  EXEC-020  FA-001  FA-002  FA-003
FA-004  FA-005  FA-006  FA-007  FA-008  FA-009  FA-010  FA-011  FA-012  FA-013  FA-014  FA-015
FA-016  GEN-001  GEN-002  GEN-003  GEN-004  GEN-005  GEN-006  GEN-007  GEN-008  GEN-009  GEN-010  GEN-011
GEN-012  GEN-013  GEN-014  GEN-015  GEN-016  HEAL-G01  HEAL-G02  HEAL-G03  HEAL-G04  HEAL-G05  HEAL-G06  HEAL-G07
HEAL-G08  HEAL-M01  HEAL-M02  HEAL-N01  HEAL-N02  HEAL-N03  HEAL-N04  HEAL-N05  HEAL-N06  HEAL-N07  HEAL-N08  HEAL-N09
HEAL-N10  NOT-003  NOT-004  PERF-001  PERF-002  PERF-003  REG-003  REG-004  REG-005  REG-006  REG-007  REG-010
REG-011  REG-012  REL-001  REL-002  REL-003  REL-004  REL-005  REL-006  REL-007  RLS-006  SCH-006  SCH-007
SEC-G01  SEC-G02  SEC-G03  SEC-G04  SEC-G05  SEC-G06  SEC-G07  SEC-G08  SEC-G09  SEC-G10  SEC-G11  SECB-001
SECB-002  SECB-003  SECB-004  SECB-005  SECD-001  SECD-002  SECD-003  SECD-004  SECD-005  SECD-006  SECD-007  SECD-008
SECD-009  SECD-010  SECD-011  SECD-012  SECD-013  SECD-014  SECD-015  SECD-016  SECD-017  SECD-018  SECD-019  SECD-020
SECD-021  SECD-022  SECD-023  SECD-024  SECD-025  SECD-026  SECD-027  SECD-028  SECD-029  SECD-030  SECD-031  SECD-032
SECD-033  SECD-034  SECE-001  SECE-002  SECE-003  SECE-004  SECE-005  SECF-001  SECF-002  SECF-003  SECF-004  SECF-005
SECF-006  SECF-007  SECF-008  SECF-009  SECF-010  SECF-011  SECF-012  SECG-001  SECG-002  SECG-003  SECG-004  SECG-005
SECG-006  SECG-007  SECG-008  SECG-009  SECG-010  SECG-011  SECG-012  SECG-013  SECG-014  SECG-015  SECG-016  SECG-017
SECG-018  SECG-019  SECG-020  SECG-021  SECG-022  SECG-023  SECG-024  SECG-025  SECG-026  SECM-001  SECM-002  SECM-003
SECM-004  SECM-005  SECM-006  SECM-007  SECM-008  SECM-009  SECM-010  SECM-011  SECM-012  SECM-013  SECM-014  SECM-015
SECM-016  SECM-017  SECM-018  SECM-019  SECM-020  SECM-021  SECM-022  SECM-023  SECM-024  SECM-025  SECM-026  SECM-027
SECM-028  SECM-029  SECM-030  SECM-031  SECM-032  SECM-033  SECM-034  SECN-001  SECN-002  SECN-003  SECP-001  SECP-002
SECP-003  SECP-004  SECP-005  SECP-006  SECP-007  SECP-008  SECP-009  SECP-010  SECP-011  SECP-012  SECP-013  SECP-014
SECP-015  SECP-016  SECP-017  SECP-018  SECP-019  SECP-020  SECP-021  SECP-022  SECP-023  SECP-024  SECP-025  SECP-026
SECP-027  SECP-028  SECP-029  SECP-030  SECP-031  SECP-032  SECP-033  SECP-034  SECPL-001  SECPL-002  SECPL-003  SECPL-004
SECPL-005  SECPL-006  SECPL-007  SECPL-008  SECPL-009  SECPL-010  SECPL-011  SECPL-012  SECPL-013  SECPL-014  SECPL-015  SECPL-016
SECPL-017  SECPL-018  SECPL-019  SECPL-020  SECPL-021  SECPL-022  SECPL-023  SECPL-024  SECPL-025  SECPL-026  SECPL-027  SECPL-028
SECPL-029  SECPL-030  SECPL-031  SECQ-001  SECQ-002  SECQ-003  SECQ-004  SECQ-005  SECQ-006  SECQ-007  SECQ-008  SECQ-009
SECQ-010  SECQ-011  SECR-001  SECS-001  SECS-002  SECS-003  SECS-004  SECS-005  SECS-006  SECS-007  SECS-008  SECS-009
SECT-001  SECT-002  SECT-003  SECT-004  SECT-005  SECT-006  SECT-007  SECT-008  SECW-001  SECW-002  SECW-003  SECW-004
SECW-005  SECW-006  SECW-007  SECW-008  SECW-009  SECW-010  SECW-011  SECW-012  SECW-013  SECW-014  SECW-015  SECW-016
SECW-017  SECW-018  SECW-N002  SECW-N003  SECX-001  VIS-007
```

