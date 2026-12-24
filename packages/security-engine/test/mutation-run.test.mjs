import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OPERATORS, apply, isCode, sitesIn, spread } from '../../../scripts/mutation-run.mjs';

/**
 * TSC-019: the mutation runner's own decisions. Where it mutates decides what a release's kill
 * rate means, so the rules are held here: code lines only, never text inside quotes, one
 * occurrence at a time, and the same sites every run.
 */
test('comments and blank lines are never mutated', () => {
  assert.equal(isCode('  // if (a === b) return true;'), false);
  assert.equal(isCode('   * a === b'), false);
  assert.equal(isCode('/* x && y */'), false);
  assert.equal(isCode('   '), false);
  assert.equal(isCode('  if (a === b) return true;'), true);
});

test('each operator finds what it is for and nothing it is not', () => {
  const ops = source => sitesIn(source).map(s => s.op.name);
  assert.deepEqual(ops('if (a === b) x();'), ['strict-equal-flipped']);
  assert.deepEqual(ops('if (a !== b) x();'), ['strict-unequal-flipped']);
  assert.deepEqual(ops('const f = (a) => a >= 3;'), ['boundary-ge-to-gt']);
  assert.deepEqual(ops('if (n <= 2) x();'), ['boundary-le-to-lt']);
  assert.deepEqual(ops('if (a && b || c) x();'), ['and-to-or', 'or-to-and']);
  assert.deepEqual(ops('  return true;'), ['return-true-to-false']);
  assert.deepEqual(ops('  return false;'), ['return-false-to-true']);
  assert.deepEqual(ops('  findings.push({ a: 1 });'), ['finding-dropped']);
  assert.deepEqual(ops('  if (!result.allowed) return;'), ['negation-removed']);
  assert.deepEqual(ops('const g = a => b;'), [], 'an arrow is not a comparison');
  assert.deepEqual(ops('if (a == b) x();'), [], 'loose equality is not strict equality');
  assert.deepEqual(ops('mask >>= 1; bits <<= 2;'), [], 'a shift-assignment is not a comparison');
});

test('text inside quotes is a message, not logic', () => {
  assert.deepEqual(sitesIn("const s = 'a && b === c';"), []);
  assert.deepEqual(sitesIn('const s = "if (!x) return true";'), []);
  assert.deepEqual(sitesIn('const s = `a || b` + (x && y);').map(s => s.op.name), ['and-to-or']);
});

test('one occurrence is mutated at a time, at its own column', () => {
  const source = 'if (a === b && c === d) go();';
  const sites = sitesIn(source).filter(s => s.op.name === 'strict-equal-flipped');
  assert.equal(sites.length, 2);
  assert.equal(apply(source, sites[0]), 'if (a !== b && c === d) go();');
  assert.equal(apply(source, sites[1]), 'if (a === b && c !== d) go();');
  assert.equal(apply('x\n  findings.push(1);\ny', sitesIn('x\n  findings.push(1);\ny')[0]), 'x\n  void (1);\ny');
});

test('sites are spread through the file, and the same ones every run', () => {
  const sites = Array.from({ length: 100 }, (_, i) => ({ line: i }));
  const picked = spread(sites, 5).map(s => s.line);
  assert.deepEqual(picked, [10, 30, 50, 70, 90]);
  assert.deepEqual(spread(sites, 5).map(s => s.line), picked);
  assert.equal(spread(sites.slice(0, 3), 5).length, 3, 'fewer sites than asked means all of them');
  assert.equal(OPERATORS.length, 10);
});

test('a run killed with a mutant in place is undone by the next run, before anything else', async () => {
  const { mkdtempSync, readFileSync, writeFileSync, existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { mutate, restore, recover } = await import('../../../scripts/mutation-run.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'mutation-journal-'));
  const file = join(dir, 'check.mjs');
  const journal = join(dir, 'journal.json');
  writeFileSync(file, 'if (a === b) x();');

  mutate(file, 'if (a === b) x();', 'if (a !== b) x();', journal);
  assert.equal(readFileSync(file, 'utf8'), 'if (a !== b) x();');
  // The process dies here: no finally, no signal handler.
  assert.equal(recover(journal), file);
  assert.equal(readFileSync(file, 'utf8'), 'if (a === b) x();');
  assert.equal(existsSync(journal), false);
  assert.equal(recover(journal), null, 'nothing to recover on a clean start');

  mutate(file, 'if (a === b) x();', 'if (a !== b) x();', journal);
  restore(file, 'if (a === b) x();', journal);
  assert.equal(existsSync(journal), false, 'a mutant put back normally leaves no journal behind');
});
