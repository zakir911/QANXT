/**
 * The severity model, in JavaScript.
 *
 * Mirrors `SeverityFactors` in the Application layer, including the weights and the band
 * boundaries, so a finding produced by a golden suite and one produced by the platform read
 * the same. The C# side has the thirteen tests that pin real vulnerability classes; the
 * parity test in the security suite asserts these two agree, which is what stops them
 * drifting into two different opinions wearing the same word.
 */
const EXPLOITABILITY = { theoretical: 0, difficult: 1, straightforward: 2, trivial: 3 };
const IMPACT = { minimal: 0, limited: 1, serious: 2, severe: 3 };
const PRIVILEGE = { administrator: 0, authenticatedUser: 1, none: 2 };
const DATA = { none: 0, nonSensitive: 1, personalData: 2, credentials: 3 };
const EXPOSURE = { internalOnly: 0, authenticatedUsers: 1, public: 2 };

/** 3×2 + 3×2 + 2 + 3 + 2. Named because getting it wrong once already moved every band. */
export const MAX_SCORE = 19;

/**
 * The severity bands, weakest first, and the confidence levels alongside them.
 *
 * Named here rather than living only inside the getter below, because anything that maps this
 * vocabulary onto another one — the control plane's enums, a report, a gate threshold — needs
 * something to check itself against. A copy of these strings elsewhere that drifts out of step
 * does not fail; it quietly reports a Critical as whatever its fallback is.
 */
export const SEVERITY_BANDS = Object.freeze(['Informational', 'Low', 'Medium', 'High', 'Critical']);

/** Confidence levels, weakest first. A different question from severity, computed differently. */
export const CONFIDENCE_LEVELS = Object.freeze(['Low', 'Medium', 'High']);

export class SeverityFactors {
  constructor(exploitability, impact, privilegeRequired, affectedData, exposure,
              requiresUnusualConditions = false) {
    for (const [name, value, table] of [
      ['exploitability', exploitability, EXPLOITABILITY], ['impact', impact, IMPACT],
      ['privilegeRequired', privilegeRequired, PRIVILEGE], ['affectedData', affectedData, DATA],
      ['exposure', exposure, EXPOSURE]
    ]) {
      if (!(value in table)) {
        throw new Error(`${name}="${value}" is not one of ${Object.keys(table).join(', ')}`);
      }
    }
    this.exploitability = exploitability;
    this.impact = impact;
    this.privilegeRequired = privilegeRequired;
    this.affectedData = affectedData;
    this.exposure = exposure;
    this.requiresUnusualConditions = requiresUnusualConditions;
  }

  get score() {
    const score = EXPLOITABILITY[this.exploitability] * 2
                + IMPACT[this.impact] * 2
                + PRIVILEGE[this.privilegeRequired]
                + DATA[this.affectedData]
                + EXPOSURE[this.exposure]
                - (this.requiresUnusualConditions ? 3 : 0);
    return Math.max(0, score);
  }

  get severity() {
    const s = this.score;
    if (s >= 16) return 'Critical';
    if (s >= 12) return 'High';
    if (s >= 8) return 'Medium';
    if (s >= 4) return 'Low';
    return 'Informational';
  }

  explain() {
    const privilege = { none: 'no account needed', authenticatedUser: 'any signed-in user', administrator: 'administrator only' }[this.privilegeRequired];
    const data = { none: 'no data', nonSensitive: 'non-sensitive data', personalData: 'personal data', credentials: 'credentials' }[this.affectedData];
    const exposure = { public: 'publicly reachable', authenticatedUsers: 'reachable by signed-in users', internalOnly: 'internal only' }[this.exposure];
    return `${this.severity} (${this.score}/${MAX_SCORE}): ${this.exploitability} to exploit, `
      + `${this.impact} impact, ${privilege}, reaches ${data}, ${exposure}`
      + (this.requiresUnusualConditions ? ', but needs conditions the attacker does not control' : '')
      + '.';
  }

  /**
   * A CVSS 3.1 base vector derived from the same factors (SEC-103), so a finding can be compared
   * with a scanner or a ticket that speaks CVSS. Derived, not assessed: the factors carry no
   * availability or scope, so A is N and S is U, and user interaction is folded into attack
   * complexity through `requiresUnusualConditions`. The mapping is stated here and mirrored
   * exactly in the control plane.
   */
  get cvssVector() {
    const av = this.exposure === 'internalOnly' ? 'A' : 'N';
    const ac = this.requiresUnusualConditions || EXPLOITABILITY[this.exploitability] <= 1 ? 'H' : 'L';
    const pr = { none: 'N', authenticatedUser: 'L', administrator: 'H' }[this.privilegeRequired];
    const sensitive = this.affectedData === 'personalData' || this.affectedData === 'credentials';
    const c = this.affectedData === 'none' ? 'N' : sensitive && IMPACT[this.impact] >= 2 ? 'H' : 'L';
    const i = this.impact === 'severe' ? 'H' : this.impact === 'serious' ? 'L' : 'N';
    return `CVSS:3.1/AV:${av}/AC:${ac}/PR:${pr}/UI:N/S:U/C:${c}/I:${i}/A:N`;
  }

  /** The CVSS 3.1 base score of that vector, by the specification's own formula and rounding. */
  get cvssScore() { return cvssBaseScore(this.cvssVector); }

  toJSON() {
    return {
      cvssVector: this.cvssVector, cvssScore: this.cvssScore,
      exploitability: this.exploitability, impact: this.impact,
      privilegeRequired: this.privilegeRequired, affectedData: this.affectedData,
      exposure: this.exposure, requiresUnusualConditions: this.requiresUnusualConditions,
      score: this.score, maxScore: MAX_SCORE, severity: this.severity, explanation: this.explain()
    };
  }
}

/**
 * Confidence, which is a different question from severity and is computed from different
 * things: was it reproduced, did a second signal agree, does the evidence admit another
 * reading. A single unreproduced indicator is Low however alarming it looks.
 */
export function confidenceFrom({ reproduced = false, corroborated = false, unambiguous = false }) {
  if (reproduced && unambiguous) return 'High';
  if (reproduced || corroborated) return 'Medium';
  return 'Low';
}

/** CVSS 3.1 base score for a vector with S:U, by the specification's formula and its Roundup. */
export function cvssBaseScore(vector) {
  const m = Object.fromEntries(String(vector).split('/').slice(1).map(p => p.split(':')));
  const cia = { H: 0.56, L: 0.22, N: 0 };
  const iss = 1 - (1 - cia[m.C]) * (1 - cia[m.I]) * (1 - cia[m.A]);
  const impact = 6.42 * iss;
  const exploitability = 8.22 * { N: 0.85, A: 0.62, L: 0.55, P: 0.2 }[m.AV] * { L: 0.77, H: 0.44 }[m.AC]
    * { N: 0.85, L: 0.62, H: 0.27 }[m.PR] * { N: 0.85, R: 0.62 }[m.UI];
  if (impact <= 0) return 0;
  const raw = Math.min(impact + exploitability, 10);
  const int = Math.round(raw * 100000);
  return int % 10000 === 0 ? int / 100000 : (Math.floor(int / 10000) + 1) / 10;
}
