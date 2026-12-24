# The tool's own security

Run 2026-12-24T08:30:39Z on commit 6cd0e9d3d.

## 1. Control-plane packages (NuGet)

- QaNxt.Api: no vulnerable packages.
- QaNxt.Application: no vulnerable packages.
- QaNxt.Domain: no vulnerable packages.
- QaNxt.Infrastructure: no vulnerable packages.
- QaNxt.IntegrationTests: no vulnerable packages.
- QaNxt.UnitTests: no vulnerable packages.

## 2. Workspace packages (npm, production dependencies)

- moderate react-router 6.30.6: React Router: Open redirect via backslash in <Link> and useNavigate (CVE-2025-68470 bypass). Fixed in >=7.18.0. Only in a lab target or test harness: test-lab.
- moderate react-router 6.30.6: React Router: Arbitrary Constructor Injection via deserializeErrors() in React Router SSR Hydration. Fixed in >=7.18.0. Only in a lab target or test harness: test-lab.
- moderate react-router 6.30.6: React Router: Open redirect via tab character in redirect() paths — bypass of the CVE-2026-53669 / CVE-2026-40181 normalization. Fixed in >=7.18.3. Only in a lab target or test harness: test-lab.
- high react-router 6.30.6: React Router: Polynomial-time ReDoS in matchPath and matchRoutes trailing-slash handling. Fixed in >=7.18.3. Only in a lab target or test harness: test-lab.


## 3. Keys, passwords and customer data in the package

- 0 finding(s) in 633 shipped files; 4 reviewed and explained.

## 4. The tool's own passive checks, at the API and the shipped console

    ran headers on the api (http://localhost:5080)
    ran headers on the console (http://127.0.0.1:8080/)
    ran cors on the api (http://localhost:5080)
    ran misconfiguration on the api (http://localhost:5080)
    ran misconfiguration on the console (http://127.0.0.1:8080/): This application answered 200 to /qanxt-this-address-has-never-existed-9f3a2b, an address that cannot exist, so a 200 from any of these 29 probes says nothing about whether the file is there. 28 of them are decided on content as well, and none matched. Nothing is reported as reachable and nothing is reported as clean.
    ran version-disclosure on the api (http://localhost:5080)
    ran version-disclosure on the console (http://127.0.0.1:8080/)
    ran source-maps on the console (http://127.0.0.1:8080/)
    ran backup-files on the console (http://127.0.0.1:8080/)
    ran cleartext-credentials on the console (http://127.0.0.1:8080/): Not evaluated: http://127.0.0.1:8080/ answered 200 with no password field to read.
    ran subresource-integrity on the console (http://127.0.0.1:8080/)
    ran graphql-introspection on the api (http://localhost:5080)
    
    0 finding(s), 0 at High or Critical; 12 of 12 checks ran.

What this does not cover: the write, injection and authorization checks need an account and change
data, so they are never pointed at an installation by this script. The engine's own suites and
`verify-security` measure those against the labs.

**PASS**
