/**
 * The security engine's public surface.
 *
 * A barrel exists so consumers name the engine rather than its files: the worker imports
 * `@qa-nxt/security-engine`, the golden suites import the same modules by path, and neither
 * depends on where a particular check happens to live today.
 */
export { SecurityScanner } from './engine.mjs';
export {
  DENIAL, SECURITY_PROFILE, SECURITY_RISK,
  evaluateScope, labScope, matchesAllowlist, pathMatches
} from './scope-guard.mjs';
export { MAX_SCORE, SEVERITY_BANDS, CONFIDENCE_LEVELS, SeverityFactors, confidenceFrom } from './severity.mjs';
export {
  REDACTED, redactBody, redactHeaders, redactText, writeFindingEvidence
} from './evidence.mjs';
export {
  CONFIDENCE_ORDER, DEFAULT_POLICY, OUTCOME, OUTCOME_NAME, SEVERITY_ORDER,
  evaluateSecurityGate
} from './gate.mjs';
export {
  TRIAGE_STATUSES, compareToBaseline, fingerprint, suppressionApplies, triage
} from './regression.mjs';

// The URL rule every check uses, exported so a caller building a probe URL — the worker's
// own scan handler does — resolves it the same way rather than concatenating a second time.
export { at, pathOf } from './target-url.mjs';
export { authHeaders, isSignedIn, credentialFrom } from './credentials.mjs';
export { findPersonalData } from './personal-data.mjs';

export * as authz from './checks-authz.mjs';
export * as auth from './checks-auth.mjs';
export * as api from './checks-api.mjs';
export * as xss from './checks-xss.mjs';
export * as injection from './checks-injection.mjs';
export * as request from './checks-request.mjs';
export * as passive from './checks-passive.mjs';
export * as transport from './checks-tls.mjs';
export * as dnsRecords from './checks-dns.mjs';
export * as websocket from './checks-websocket.mjs';
export * as variants from './checks-variants.mjs';
export * as limits from './checks-limits.mjs';
export * as logic from './checks-logic.mjs';
export * as oauth from './checks-oauth.mjs';
export * as scripts from './checks-scripts.mjs';
export * as review from './checks-review.mjs';
export * as pollution from './checks-pollution.mjs';
export * as consistency from './checks-consistency.mjs';
export * as inbox from './inbox.mjs';
