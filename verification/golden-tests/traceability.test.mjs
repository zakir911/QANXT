/**
 * The traceability guard, checked against known inputs.
 *
 * This file existed for months with no tests, which is how the hole it now covers survived:
 * `declared` was seeded from **every** line of the results file — every run ever recorded — so
 * an id that ran once counted as existing for ever. `SECW-N001`, "a worker-run scan against an
 * authorized production environment", abstained for weeks, was then implemented and renumbered
 * to `SECW-018`, and its id lived on in two matrices. It was in no suite and in no current run,
 * and the BROKEN REFERENCE this guard exists to raise never fired, because the id's own history
 * vouched for it.
 *
 * A guard nobody can exercise against known inputs is a guard nobody has checked. That is the
 * same argument as defect 144, one layer up: the scoring that produces every figure in
 * verification/ had no tests either, and had been wrong seven times.
 *
 *   node --test verification/golden-tests/traceability.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, relative } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
const VERIFICATION = resolve(ROOT, 'verification');
const SCRIPT = resolve(VERIFICATION, 'golden-tests/traceability.mjs');

/**
 * Runs the real script over fixture requirements and fixture results.
 *
 * `--requirements`, `--results` and `--out` all resolve against verification/, so the fixtures
 * are written into a temp directory and referred to by a relative path from there. The suites
 * it scans are the repository's real ones, which is why every fixture id below is invented:
 * a real id would be declared by a suite and the fixture would stop testing what it means to.
 */
function run(requirements, resultLines, { runId = 'RUN-1' } = {}) {
  const dir = mkdtempSync(resolve(tmpdir(), 'qanxt-trace-'));
  const reqPath = resolve(dir, 'requirements.json');
  const resPath = resolve(dir, 'results.jsonl');
  const outPath = resolve(dir, 'out.md');
  writeFileSync(reqPath, JSON.stringify({
    title: 'Fixture matrix', note: 'a fixture', suites: ['nothing-real'], requirements
  }));
  writeFileSync(resPath, resultLines.map(r => JSON.stringify(r)).join('\n') + '\n');

  let stdout = '';
  let status = 0;
  try {
    stdout = execFileSync(process.execPath, [
      SCRIPT,
      '--requirements', relative(VERIFICATION, reqPath),
      '--results', relative(VERIFICATION, resPath),
      '--out', relative(VERIFICATION, outPath),
      '--run', runId
    ], { cwd: ROOT, encoding: 'utf8' });
  } catch (error) {
    stdout = `${error.stdout ?? ''}${error.stderr ?? ''}`;
    status = error.status ?? 1;
  }
  // Colour codes would make every assertion below depend on a terminal.
  return { status, out: stdout.replace(/\u001b\[[0-9;]*m/g, ''),
           document: readFileSync(outPath, 'utf8') };
}

const ran = (id, result = 'PASS', runId = 'RUN-1') =>
  ({ runId, testId: id, result, suite: 'nothing-real' });

// ----------------------------------------------------------- the hole this file exists for

test('an id that ran only in an EARLIER run is a retired reference, not a pass', () => {
  // SECW-N001's exact shape: it ran once, the check was then deleted, and no suite declares
  // it. Before the fix this read VERIFIED, because `declared` was built from the whole file.
  const { status, out, document } = run(
    [{ id: 'R1', statement: 'something', verifiedBy: ['QANXT-GONE-01'] }],
    [ran('QANXT-GONE-01', 'NOT_VERIFIED', 'RUN-0'), ran('QANXT-LIVE-01')],
    { runId: 'RUN-1' });

  assert.match(out, /RETIRED REFERENCE/, out);
  assert.notEqual(status, 0, 'a requirement resting on a deleted check must not exit clean');
  assert.match(document, /Ran once and no longer exists in any suite: QANXT-GONE-01/);
});

test('a retired reference is told apart from an id that never existed', () => {
  // Different fixes: one is "point this at the check that replaced it", the other is a typo.
  // Collapsing them would mean the retired case reads as a mistyped id — or, as it did before,
  // as fine.
  const retired = run(
    [{ id: 'R1', statement: 'x', verifiedBy: ['QANXT-GONE-02'] }],
    [ran('QANXT-GONE-02', 'PASS', 'RUN-0'), ran('QANXT-LIVE-02')]);
  const neverExisted = run(
    [{ id: 'R1', statement: 'x', verifiedBy: ['QANXT-TYPO-02'] }],
    [ran('QANXT-LIVE-02')]);

  assert.match(retired.out, /RETIRED REFERENCE/);
  assert.match(neverExisted.out, /BROKEN REFERENCE/);
  assert.doesNotMatch(neverExisted.out, /RETIRED REFERENCE/);
});

test('an id built at run time and produced by THIS run still counts as existing', () => {
  // The legitimate case the history-wide read was there to serve, and the reason the fix
  // narrows to this run rather than dropping results as a source altogether. Hundreds of ids
  // are built at run time and appear as no literal in any suite.
  const { status, out } = run(
    [{ id: 'R1', statement: 'x', verifiedBy: ['QANXT-GEN-03'] }],
    [ran('QANXT-GEN-03')]);

  assert.equal(status, 0, out);
  assert.match(out, /1\/1 requirements verified/);
});

// --------------------------------------------------------------- the four ways it can be wrong

test('a requirement naming nothing is NO TEST, not silently verified', () => {
  const { status, out } = run([{ id: 'R1', statement: 'x', verifiedBy: [] }], [ran('QANXT-X-04')]);
  assert.match(out, /NO TEST/);
  assert.notEqual(status, 0);
});

test('a requirement whose test failed is FAILED', () => {
  const { status, out } = run(
    [{ id: 'R1', statement: 'x', verifiedBy: ['QANXT-FAIL-05'] }],
    [ran('QANXT-FAIL-05', 'FAIL')]);
  assert.match(out, /FAILED/);
  assert.notEqual(status, 0);
});

test('a requirement whose test abstained does not count as verified', () => {
  // The error this guard caught in its own matrix within a minute of my writing it: SEC-R90
  // named SECN-002, which abstains, as its evidence. A requirement citing an abstention is
  // claiming a property nothing established.
  const { status, out } = run(
    [{ id: 'R1', statement: 'x', verifiedBy: ['QANXT-ABST-06'] }],
    [ran('QANXT-ABST-06', 'NOT_VERIFIED')]);
  assert.notEqual(status, 0, out);
  assert.doesNotMatch(out, /1\/1 requirements verified/);
});

test('a requirement whose test exists but did not run in this run is NOT RUN, not failed', () => {
  // Reported separately on purpose: "this invocation did not cover it" is a different
  // statement from "it does not hold", and conflating them would make a partial run look
  // like a broken product.
  const { out, document } = run(
    [{ id: 'R1', statement: 'x', verifiedBy: ['DISC-001'] }],   // a real id, declared in a suite
    [ran('QANXT-OTHER-07')]);
  assert.match(out + document, /not run/i);
  assert.doesNotMatch(out, /BROKEN REFERENCE|RETIRED REFERENCE/);
});

test('a requirement whose test passed in this run is verified, and exits clean', () => {
  // The paired acceptance case, per defect 92: a guard that fails everything is not a guard.
  const { status, out } = run(
    [{ id: 'R1', statement: 'x', verifiedBy: ['QANXT-OK-08'] }],
    [ran('QANXT-OK-08')]);
  assert.equal(status, 0, out);
  assert.match(out, /1\/1 requirements verified/);
});
