#!/usr/bin/env node
/**
 * A mutation run over the product's checks (TSC-019): break each check on purpose, in small
 * ways, and see whether its tests notice.
 *
 *   node scripts/mutation-run.mjs [--suite engine|worker|all] [--per-file N] [--min 0.75] [--files a,b]
 *
 * A green suite says the checks pass; it does not say the tests would fail if a check were
 * wrong. Every gap closed in this repository was mutation-checked by hand, a few mutants at a
 * time. This does the same thing for every check file at once, each release, with the same
 * fixed operators, so a test that stops guarding its check shows up as a survivor rather than
 * as nothing.
 *
 * For each file it collects every site one of the operators applies to, takes N of them spread
 * evenly through the file (the same N every run, so two releases are comparable), and for each
 * one writes the mutated file, runs the tests related to it, and puts the original back. A
 * mutant is "killed" when the tests fail or time out, and "survived" when they pass. A survivor
 * is a question, not a verdict: some mutants change nothing observable, and the report lists
 * each with its line so a person can tell which.
 *
 * The original is always restored: after every mutant, on an interrupt, and checked byte for
 * byte at the end. A file with uncommitted changes is refused rather than risked. And because a
 * process can be killed outright, with no handler to run, the original is also written to a
 * journal before each mutant goes in; the next run restores whatever the journal holds before
 * it does anything else. Without that, a killed run leaves a broken check in the tree.
 *
 * Writes verification/mutation-report.md. Exits 1 when the overall kill rate is below --min.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, existsSync, unlinkSync } from 'node:fs';
import { join, relative, basename } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
export const JOURNAL = join(ROOT, '.mutation-run.journal.json');

/** Puts back a file a killed run left mutated. Returns the path restored, or null. */
export function recover(journal = JOURNAL) {
  if (!existsSync(journal)) return null;
  const { path, source } = JSON.parse(readFileSync(journal, 'utf8'));
  writeFileSync(path, source);
  unlinkSync(journal);
  return path;
}

/** Writes the mutant, having first recorded how to undo it. */
export function mutate(path, source, mutant, journal = JOURNAL) {
  writeFileSync(journal, JSON.stringify({ path, source }));
  writeFileSync(path, mutant);
}

export function restore(path, source, journal = JOURNAL) {
  writeFileSync(path, source);
  if (existsSync(journal)) unlinkSync(journal);
}

/** The operators. Each replaces one occurrence on a line of code. */
export const OPERATORS = [
  { name: 'strict-equal-flipped', find: /===/g, to: '!==' },
  { name: 'strict-unequal-flipped', find: /!==/g, to: '===' },
  // Not a shift-assignment (>>=, <<=), which only looks like a comparison.
  { name: 'boundary-ge-to-gt', find: /(?<![=>])>=/g, to: '>' },
  { name: 'boundary-le-to-lt', find: /(?<![=<])<=/g, to: '<' },
  { name: 'and-to-or', find: /&&/g, to: '||' },
  { name: 'or-to-and', find: /\|\|/g, to: '&&' },
  { name: 'return-true-to-false', find: /\breturn true\b/g, to: 'return false' },
  { name: 'return-false-to-true', find: /\breturn false\b/g, to: 'return true' },
  { name: 'finding-dropped', find: /\bfindings\.push\(/g, to: 'void (' },
  { name: 'negation-removed', find: /\bif \(!(?=[A-Za-z_(])/g, to: 'if (' }
];

/** A line worth mutating: code, not a comment. */
export function isCode(line) {
  const t = line.trim();
  return t.length > 0 && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
}

/** Every site an operator applies to, in file order. */
export function sitesIn(source) {
  const lines = source.split('\n');
  const sites = [];
  lines.forEach((line, index) => {
    if (!isCode(line)) return;
    // Text inside quotes is a message, not logic: an "&&" in a sentence changes nothing.
    const code = line.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, m => ' '.repeat(m.length));
    for (const op of OPERATORS) {
      for (const match of code.matchAll(op.find)) {
        sites.push({ line: index, column: match.index, length: match[0].length, op });
      }
    }
  });
  return sites;
}

/** N sites spread evenly through the list, the same N every time for the same source. */
export function spread(sites, n) {
  if (sites.length <= n) return sites;
  const step = sites.length / n;
  return Array.from({ length: n }, (_, i) => sites[Math.floor(i * step + step / 2)]);
}

export function apply(source, site) {
  const lines = source.split('\n');
  const line = lines[site.line];
  lines[site.line] = line.slice(0, site.column) + site.op.to + line.slice(site.column + site.length);
  return lines.join('\n');
}

const SUITES = {
  engine: {
    root: join(ROOT, 'packages/security-engine'),
    files: () => readdirSync(join(ROOT, 'packages/security-engine/src')).filter(f => /^checks-.*\.mjs$/.test(f)).map(f => `src/${f}`),
    testsFor(file) {
      const dir = join(this.root, 'test');
      const name = basename(file);
      const related = readdirSync(dir).filter(t => t.endsWith('.test.mjs') && readFileSync(join(dir, t), 'utf8').includes(name));
      return related.length > 0 ? related.map(t => `test/${t}`) : readdirSync(dir).filter(t => t.endsWith('.test.mjs')).map(t => `test/${t}`);
    },
    run(tests) { return spawnSync('node', ['--test', ...tests], { cwd: this.root, timeout: 180_000, encoding: 'utf8' }); }
  },
  worker: {
    root: join(ROOT, 'apps/browser-worker'),
    files: () => readdirSync(join(ROOT, 'apps/browser-worker/src/execution')).filter(f => /oracle.*\.ts$/.test(f)).map(f => `src/execution/${f}`),
    // The test files that name the oracle. `vitest related` follows imports transitively and
    // pulled in the browser suites, which made one mutant cost over two minutes.
    testsFor(file) {
      const dir = join(this.root, 'test');
      const name = basename(file, '.ts');
      const related = readdirSync(dir).filter(t => t.endsWith('.test.ts') && readFileSync(join(dir, t), 'utf8').includes(`/${name}.js`));
      // An oracle no test file names is reached only through another module's tests: those are
      // found the slow way, by following imports, rather than reported as having none.
      return related.length > 0 ? related.map(t => `test/${t}`) : [`--related:${file}`];
    },
    run(tests) {
      const related = tests[0]?.startsWith('--related:') ? tests[0].slice('--related:'.length) : null;
      return spawnSync('npx', related ? ['vitest', 'related', '--run', related] : ['vitest', 'run', ...tests],
        { cwd: this.root, timeout: 600_000, encoding: 'utf8' });
    }
  }
};

function args() {
  const a = process.argv.slice(2);
  const get = (flag, fallback) => { const i = a.indexOf(flag); return i >= 0 ? a[i + 1] : fallback; };
  return {
    suite: get('--suite', 'engine'),
    perFile: Number(get('--per-file', '6')),
    min: Number(get('--min', '0.75')),
    files: get('--files', null)?.split(',').filter(Boolean) ?? null,
    report: get('--report', join(ROOT, 'verification/mutation-report.md'))
  };
}

async function main() {
  const options = args();
  const recovered = recover();
  if (recovered) console.log(`Restored ${relative(ROOT, recovered)}, which an earlier run was killed while mutating.`);
  const suites = options.suite === 'all' ? Object.keys(SUITES) : [options.suite];
  const results = [];
  let restoring = null;
  const undo = () => { if (restoring) restore(restoring.path, restoring.source); };
  process.on('SIGINT', () => { undo(); process.exit(130); });
  process.on('SIGTERM', () => { undo(); process.exit(143); });

  for (const name of suites) {
    const suite = SUITES[name];
    if (!suite) throw new Error(`Unknown suite ${name}: engine, worker or all.`);
    const files = options.files ?? suite.files();
    for (const file of files) {
      const path = join(suite.root, file);
      const dirty = execFileSync('git', ['status', '--porcelain', '--', path], { cwd: ROOT, encoding: 'utf8' }).trim();
      if (dirty) { results.push({ suite: name, file, refused: 'it has uncommitted changes, so it was not mutated' }); continue; }
      const source = readFileSync(path, 'utf8');
      const tests = suite.testsFor(file);
      const baseline = suite.run(tests);
      if (baseline.status !== 0) { results.push({ suite: name, file, refused: 'its tests do not pass unmutated, so a failure would say nothing' }); continue; }
      const mutants = [];
      for (const site of spread(sitesIn(source), options.perFile)) {
        restoring = { path, source };
        mutate(path, source, apply(source, site));
        let outcome;
        try {
          const run = suite.run(tests);
          outcome = run.error?.code === 'ETIMEDOUT' || run.signal ? 'killed (timed out)' : run.status === 0 ? 'survived' : 'killed';
        } finally {
          restore(path, source);
          restoring = null;
        }
        mutants.push({ line: site.line + 1, operator: site.op.name, code: source.split('\n')[site.line].trim().slice(0, 140), outcome });
        process.stdout.write(`${name} ${file}:${site.line + 1} ${site.op.name} ${outcome}\n`);
      }
      if (readFileSync(path, 'utf8') !== source) throw new Error(`${file} was not restored exactly. Restore it from git before doing anything else.`);
      results.push({ suite: name, file, tests: tests.length, mutants });
    }
  }

  const all = results.flatMap(r => r.mutants ?? []);
  const killed = all.filter(m => m.outcome.startsWith('killed')).length;
  const rate = all.length ? killed / all.length : 0;
  const lines = [
    '# Mutation run over the checks', '',
    `Run ${new Date().toISOString()} on commit ${execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()}, `
      + `${options.perFile} mutants per file, operators: ${OPERATORS.map(o => o.name).join(', ')}.`, '',
    `**${killed} of ${all.length} mutants killed (${(rate * 100).toFixed(1)}%)**; the release minimum is ${(options.min * 100).toFixed(0)}%.`, '',
    'A survivor is a question, not a verdict: it is either a test that would not notice the check going wrong, or a mutant that changes nothing observable. Each is listed so a person can tell which.', '',
    '| File | Killed | Survivors |', '| --- | --- | --- |',
    ...results.map(r => r.refused
      ? `| ${r.suite}: ${r.file} | not run | ${r.refused} |`
      : `| ${r.suite}: ${r.file} | ${r.mutants.filter(m => m.outcome.startsWith('killed')).length} of ${r.mutants.length} | ${r.mutants.filter(m => m.outcome === 'survived').map(m => `line ${m.line} ${m.operator}: \`${m.code.replace(/\|/g, '\\|').replace(/`/g, "'")}\``).join('<br>') || 'none'} |`),
    ''
  ];
  writeFileSync(options.report, lines.join('\n'));
  console.log(`\n${killed} of ${all.length} killed (${(rate * 100).toFixed(1)}%). Report: ${relative(ROOT, options.report)}`);
  const refused = results.filter(r => r.refused).length;
  process.exit(rate >= options.min && refused === 0 ? 0 : 1);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) await main();
