import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SeverityFactors, cvssBaseScore } from '../src/severity.mjs';

/** The same table is pinned in the control plane's SecuritySeverityTests, so the two cannot drift. */
export const CVSS_CASES = [
  [['straightforward', 'severe', 'none', 'credentials', 'public'], 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:N', 9.1],
  [['straightforward', 'serious', 'none', 'personalData', 'public'], 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:L/A:N', 8.2],
  [['straightforward', 'limited', 'authenticatedUser', 'nonSensitive', 'authenticatedUsers'], 'CVSS:3.1/AV:N/AC:L/PR:L/UI:N/S:U/C:L/I:N/A:N', 4.3],
  [['difficult', 'serious', 'none', 'personalData', 'public'], 'CVSS:3.1/AV:N/AC:H/PR:N/UI:N/S:U/C:H/I:L/A:N', 6.5],
  [['straightforward', 'serious', 'none', 'nonSensitive', 'public', true], 'CVSS:3.1/AV:N/AC:H/PR:N/UI:N/S:U/C:L/I:L/A:N', 4.8],
  [['trivial', 'severe', 'administrator', 'credentials', 'internalOnly'], 'CVSS:3.1/AV:A/AC:L/PR:H/UI:N/S:U/C:H/I:H/A:N', 6.1],
  // Personal data reached with limited impact is a partial loss of confidentiality, not a total one.
  [['straightforward', 'limited', 'none', 'personalData', 'public'], 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:L/I:N/A:N', 5.3],
  [['theoretical', 'minimal', 'authenticatedUser', 'none', 'authenticatedUsers'], 'CVSS:3.1/AV:N/AC:H/PR:L/UI:N/S:U/C:N/I:N/A:N', 0]
];

test('each set of factors derives the vector and score the table pins', () => {
  for (const [factors, vector, score] of CVSS_CASES) {
    const f = new SeverityFactors(...factors);
    assert.equal(f.cvssVector, vector, factors.join(','));
    assert.equal(f.cvssScore, score, vector);
  }
});

test('the score follows the specification for vectors published with their scores', () => {
  // Scores from the FIRST CVSS 3.1 calculator.
  assert.equal(cvssBaseScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H'), 9.8);
  assert.equal(cvssBaseScore('CVSS:3.1/AV:N/AC:L/PR:L/UI:N/S:U/C:H/I:N/A:N'), 6.5);
  assert.equal(cvssBaseScore('CVSS:3.1/AV:N/AC:H/PR:N/UI:R/S:U/C:L/I:L/A:N'), 4.2);
  assert.equal(cvssBaseScore('CVSS:3.1/AV:L/AC:L/PR:L/UI:N/S:U/C:H/I:H/A:H'), 7.8);
});

test('the factors JSON carries both, so a stored finding keeps them', () => {
  const json = JSON.parse(JSON.stringify(new SeverityFactors('straightforward', 'severe', 'none', 'credentials', 'public')));
  assert.equal(json.cvssVector, 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:N');
  assert.equal(json.cvssScore, 9.1);
});
