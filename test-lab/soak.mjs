#!/usr/bin/env node
/**
 * A soak: the same small targets run again and again for hours, with the machine sampled every
 * minute, so what only shows up over time has a chance to show up — memory that grows and does
 * not come back, a queue that fills, executions left Running, storage per run, rounds that get
 * slower, and a detection figure that drifts.
 *
 *   node test-lab/soak.mjs --hours 4 [--targets clinic-spa,permits-legacy,token-api] [--sample 60]
 *
 * Each round runs every target at once through run-target.mjs (so concurrency is exercised as
 * well as duration) with --destructive, the configuration the small targets are measured in.
 * Writes verification/soak/<started>/ : rounds.jsonl (one line per round, per-target detection),
 * samples.jsonl (one line per sample) and summary.json, and restores the committed
 * run-result.json files at the end so the soak does not rewrite the published per-target results.
 *
 * A round's detection is copied from run-result.json, not re-derived; a round that errors is
 * recorded as an error rather than skipped, and the soak goes on.
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, appendFileSync, writeFileSync, readFileSync, copyFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i === -1 ? fallback : process.argv[i + 1]; };
const hours = Number(arg('hours', '4'));
const targets = arg('targets', 'clinic-spa,permits-legacy,token-api').split(',');
const sampleEvery = Number(arg('sample', '60')) * 1000;
const started = new Date();
const out = join(root, 'verification', 'soak', started.toISOString().replace(/[:.]/g, '-'));
mkdirSync(out, { recursive: true });
const deadline = started.getTime() + hours * 3600_000;

const sh = (cmd, args, env) => { try { return execFileSync(cmd, args, { encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
const pgPassword = (readFileSync(join(root, 'apps/api/src/QaNxt.Api/appsettings.json'), 'utf8').match(/Host=localhost[^"]*?Password=([^;"]*)/) || [])[1];
const sql = q => sh('psql', ['-h', 'localhost', '-U', 'qanxt', '-d', 'qanxt', '-tAc', q], { PGPASSWORD: pgPassword });

function meminfo() {
  const m = Object.fromEntries(readFileSync('/proc/meminfo', 'utf8').split('\n').filter(Boolean)
    .map(l => { const [k, v] = l.split(':'); return [k, Number.parseInt(v, 10) / 1024]; }));
  return { totalMb: Math.round(m.MemTotal), availableMb: Math.round(m.MemAvailable) };
}

/** Resident memory by process family, read from /proc so no command line is printed anywhere. */
function processes() {
  const families = { api: 0, worker: 0, chromium: 0, labs: 0 };
  const counts = { chromium: 0 };
  for (const pid of readdirSync('/proc').filter(p => /^\d+$/.test(p))) {
    try {
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ');
      const rss = Number((readFileSync(`/proc/${pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/) || [])[1] || 0) / 1024;
      if (/QaNxt\.Api/.test(cmd)) families.api += rss;
      else if (/browser-worker/.test(cmd) && /node/.test(cmd)) families.worker += rss;
      else if (/chrom(e|ium)/i.test(cmd)) { families.chromium += rss; counts.chromium++; }
      else if (/test-lab\/[a-z-]+\/server/.test(cmd)) families.labs += rss;
    } catch { /* process ended while being read */ }
  }
  return { ...Object.fromEntries(Object.entries(families).map(([k, v]) => [`${k}RssMb`, Math.round(v)])), chromiumProcesses: counts.chromium };
}

function queues() {
  const q = {};
  for (const stream of ['execution', 'discovery', 'security']) {
    const len = Number(sh('redis-cli', ['xlen', `qanxt:${stream}`]) ?? -1);
    const info = sh('redis-cli', ['xinfo', 'groups', `qanxt:${stream}`]) ?? '';
    const pending = Number((info.match(/pending\n(\d+)/) || [])[1] ?? -1);
    const dead = Number(sh('redis-cli', ['xlen', `qanxt:${stream}:dead`]) ?? -1);
    q[stream] = { length: len, pending, dead };
  }
  return q;
}

function storageMb() {
  let bytes = 0;
  const walk = dir => { for (const name of readdirSync(dir)) { const p = join(dir, name); const s = statSync(p); s.isDirectory() ? walk(p) : (bytes += s.size); } };
  for (const dir of [join(root, 'storage'), join(root, 'apps/api/src/QaNxt.Api/storage')]) if (existsSync(dir)) walk(dir);
  return Math.round(bytes / 1048576);
}

async function apiLatencyMs() {
  const t = Date.now();
  try { const r = await fetch('http://localhost:5080/health'); return r.ok ? Date.now() - t : -r.status; } catch { return -1; }
}

async function sample(round) {
  const line = {
    at: new Date().toISOString(), round, ...meminfo(), ...processes(), queues: queues(),
    executionsQueuedOrRunning: Number(sql("select count(*) from test_executions where status in (1, 2)") ?? -1),
    executionsTotal: Number(sql('select count(*) from test_executions') ?? -1),
    dbMb: Math.round(Number(sql("select pg_database_size('qanxt')") ?? 0) / 1048576),
    storageMb: storageMb(), apiHealthMs: await apiLatencyMs()
  };
  appendFileSync(join(out, 'samples.jsonl'), JSON.stringify(line) + '\n');
  return line;
}

function runRound(round) {
  return new Promise(resolve => {
    const t = Date.now();
    const log = join(out, `round-${String(round).padStart(3, '0')}.log`);
    const child = spawn('node', [join(here, 'run-target.mjs'), ...targets, '--destructive'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', d => { text += d; });
    child.stderr.on('data', d => { text += d; });
    child.on('close', code => {
      writeFileSync(log, text);
      const perTarget = {};
      for (const key of targets) {
        const file = join(here, key, 'run-result.json');
        try {
          const r = JSON.parse(readFileSync(file, 'utf8'));
          // A result file from before this round is not this round's result.
          const fresh = Date.parse(r.ranAt) >= t;
          perTarget[key] = fresh
            ? { detected: r.detection?.detected, planted: r.detection?.planted, missed: r.detection?.verdicts?.filter(v => !v.detected).map(v => v.id) ?? [] }
            : { error: 'no result written this round' };
          if (fresh) copyFileSync(file, join(out, `round-${String(round).padStart(3, '0')}-${key}.json`));
        } catch (e) { perTarget[key] = { error: String(e.message ?? e) }; }
      }
      resolve({ round, startedAt: new Date(t).toISOString(), seconds: Math.round((Date.now() - t) / 1000), exit: code, targets: perTarget });
    });
  });
}

// The targets themselves. clinic-spa, permits-legacy and token-api are not managed by lab-ctl.sh:
// each carries its own `start` in target.json, and `run-target.mjs` only reports a target it cannot
// reach. The first version of this harness assumed something else had started them, and spun through
// 217 rounds in 90 seconds, each one "not reachable", each one written to disk as a round. So the soak
// starts each target it was given, restarts one that has died before every round, and records that.
const servers = {};
function ensureTargets(round) {
  for (const key of targets) {
    const live = servers[key];
    if (live && live.exitCode === null && !live.killed) continue;
    const spec = JSON.parse(readFileSync(join(here, key, 'target.json'), 'utf8'));
    if (!spec.start) continue;
    const [cmd, ...args] = spec.start.split(' ');
    const child = spawn(cmd, args, { cwd: root, stdio: 'ignore', detached: false });
    servers[key] = child;
    appendFileSync(join(out, 'targets.jsonl'),
      JSON.stringify({ at: new Date().toISOString(), round, target: key, started: spec.start, restarted: !!live }) + '\n');
  }
}
process.on('exit', () => { for (const c of Object.values(servers)) { try { c.kill(); } catch { /* gone */ } } });

// The committed per-target results, put back at the end.
const committed = Object.fromEntries(targets.map(k => [k, readFileSync(join(here, k, 'run-result.json'), 'utf8')]));

let round = 0;
let current = 0;
const sampler = setInterval(() => { sample(current).catch(() => {}); }, sampleEvery);
await sample(0);
const rounds = [];
let instantFailures = 0;
let abandoned = null;
while (Date.now() < deadline) {
  round++; current = round;
  ensureTargets(round);
  if (round === 1) await new Promise(r => setTimeout(r, 3000));
  const r = await runRound(round);
  rounds.push(r);
  appendFileSync(join(out, 'rounds.jsonl'), JSON.stringify(r) + '\n');
  console.log(`round ${round}: ${r.seconds}s exit ${r.exit} ` + targets.map(k => `${k} ${r.targets[k].error ? 'ERROR' : `${r.targets[k].detected}/${r.targets[k].planted}`}`).join(', '));
  // A round that fails every target in under half a minute measured nothing. Three in a row is the
  // harness or the stack, not a soak result, and spinning on it only writes noise to disk.
  const allFailed = targets.every(k => r.targets[k].error);
  instantFailures = allFailed && r.seconds < 30 ? instantFailures + 1 : 0;
  if (instantFailures >= 3) {
    abandoned = `stopped after round ${round}: three consecutive rounds failed every target in under 30 seconds`;
    console.log(abandoned);
    break;
  }
}
clearInterval(sampler);
const last = await sample(round);
for (const [k, text] of Object.entries(committed)) writeFileSync(join(here, k, 'run-result.json'), text);

const samples = readFileSync(join(out, 'samples.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
const first = samples[0];
const series = key => samples.map(s => s[key]).filter(v => typeof v === 'number' && v >= 0);
const summary = {
  startedAt: started.toISOString(), finishedAt: new Date().toISOString(), hours, targets, rounds: rounds.length,
  abandoned,
  roundSeconds: { first: rounds[0]?.seconds, last: rounds.at(-1)?.seconds, min: Math.min(...rounds.map(r => r.seconds)), max: Math.max(...rounds.map(r => r.seconds)) },
  roundsWithAnError: rounds.filter(r => r.exit !== 0 || Object.values(r.targets).some(t => t.error)).map(r => r.round),
  detection: Object.fromEntries(targets.map(k => [k, rounds.map(r => r.targets[k].error ? 'E' : `${r.targets[k].detected}/${r.targets[k].planted}`)])),
  memory: {
    availableMbFirst: first.availableMb, availableMbLast: last.availableMb, availableMbMin: Math.min(...series('availableMb')),
    apiRssMbFirst: first.apiRssMb, apiRssMbLast: last.apiRssMb, apiRssMbMax: Math.max(...series('apiRssMb')),
    workerRssMbFirst: first.workerRssMb, workerRssMbLast: last.workerRssMb, workerRssMbMax: Math.max(...series('workerRssMb')),
    chromiumProcessesLast: last.chromiumProcesses, chromiumProcessesMax: Math.max(...series('chromiumProcesses'))
  },
  queuesLast: last.queues, executionsQueuedOrRunningLast: last.executionsQueuedOrRunning,
  storage: { mbFirst: first.storageMb, mbLast: last.storageMb, dbMbFirst: first.dbMb, dbMbLast: last.dbMb },
  apiHealthMsMax: Math.max(...series('apiHealthMs')), apiHealthFailures: samples.filter(s => s.apiHealthMs < 0).length,
  samples: samples.length
};
writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 2));
console.log(`written: ${out}`);
process.exit(0);
