import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHECKS } from '../../../verification/golden-tests/security/scenarios.mjs';

/**
 * The coverage map against the OWASP Web Security Testing Guide is held, not hoped for.
 *
 * A gap listed as tracked that nothing tracks is worse than an untracked one (defect 145), so:
 * every covered entry names checks that exist; a gap whose planned check now exists must be
 * marked covered; a manual entry carries a reason a reader can act on.
 */
const map = JSON.parse(readFileSync(new URL('../wstg/coverage-map.json', import.meta.url), 'utf8'));
const known = new Set(CHECKS);

test('every WSTG test is covered, a named gap, or manual with a reason', () => {
  for (const t of map.tests) {
    assert.match(t.id, /^WSTG-[A-Z]{4}-\d{2}$/, t.id);
    assert.ok(['covered', 'gap', 'manual'].includes(t.status), `${t.id}: ${t.status}`);
    if (t.status === 'covered') {
      assert.ok(t.checks?.length > 0, `${t.id} is covered by nothing`);
      for (const c of t.checks) assert.ok(known.has(c), `${t.id} names ${c}, which is not in the catalogue`);
    }
    if (t.status === 'manual') assert.ok((t.reason ?? '').length >= 30, `${t.id} needs a reason`);
    if (t.status === 'gap') assert.ok(t.planned, `${t.id} is a gap with no planned check`);
  }
});

test('a gap whose planned check exists, and whose entry says it is not merely extended, is stale', () => {
  // A gap planned onto an existing check (an extension of it) carries "extends": true until the
  // extension lands, and is then marked covered by hand. Any other planned check that exists in
  // the catalogue means the entry was not updated when the check shipped.
  const stale = map.tests.filter(t => t.status === 'gap' && known.has(t.planned) && !t.extends).map(t => t.id);
  assert.deepEqual(stale, []);
});

test('no WSTG id appears twice', () => {
  const ids = map.tests.map(t => t.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('the gaps left, printed so the count is never a guess', (t) => {
  const gaps = map.tests.filter(x => x.status === 'gap').map(x => `${x.id} -> ${x.planned}`);
  t.diagnostic(`${map.tests.length} tests: ${map.tests.filter(x => x.status === 'covered').length} covered, `
    + `${gaps.length} gaps, ${map.tests.filter(x => x.status === 'manual').length} manual`);
  for (const g of gaps) t.diagnostic(g);
});
