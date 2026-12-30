#!/usr/bin/env node
// Whether every page of a target's declared journeys was tested by tests that **arrived** at it.
//
// `node test-lab/journey-coverage.mjs <target-key> [run-id]`
//
// A page counts as tested only when a form test of that page started where the journey starts,
// completed every page before it, and passed the check that it arrived. Opening a later page's
// address does not count: on a journey that enforces its order, that address redirects to the
// first page, and a test run there tests the first page under another name.
//
// Read from the lab's own database, because what decides arrival is a step result, and the
// question is about every test rather than a sample.
//
// Each page reads one of:
//   reached   — tests designed with a prologue from the journey's first page, and at least one
//               of them ran past its arrival check (passed or failed on its own question)
//   blocked   — tests were designed, and none of them arrived
//   no chain  — the page has tests, but they open its address rather than drive the journey
//   unmapped  — no form was mapped on that page at all
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';

const [key, runArg] = process.argv.slice(2);
if (!key) { console.error('usage: journey-coverage.mjs <target-key> [run-id]'); process.exit(2); }
const target = JSON.parse(await readFile(new URL(`./${key}/target.json`, import.meta.url), 'utf8'));
if (!target.journeys?.length) { console.error(`${key} declares no journeys`); process.exit(2); }

const sql = (query) => execFileSync('psql', ['-h', 'localhost', '-U', 'qanxt', '-d', 'qanxt', '-At', '-c', query],
  { env: { ...process.env, PGPASSWORD: 'qanxt' }, encoding: 'utf8' }).trim();
const json = (query) => JSON.parse(sql(`select coalesce(json_agg(t), '[]') from (${query}) t`));
const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;

const origin = new URL(target.baseUrl).origin;
const result = runArg ? null : JSON.parse(await readFile(new URL(`./${key}/run-result.json`, import.meta.url), 'utf8'));
const applicationId = result?.application?.id ?? result?.applicationId
  ?? sql(`select a.id from applications a where a.base_url like ${quote(origin + '%')} order by a.created_at desc limit 1`);
const runId = runArg ?? result?.stages?.run?.runId;
if (!applicationId || !runId) { console.error('no application or run to read'); process.exit(2); }

const visitKey = (raw) => {
  const url = new URL(raw, origin);
  const pairs = [...url.searchParams].map(([k, v]) => `${k}=${v}`).sort();
  return `${url.pathname.replace(/\/$/, '') || '/'}${pairs.length ? `?${pairs.join('&')}` : ''}`;
};

const forms = json(`select id, page_url, method from application_forms where application_id = ${quote(applicationId)} and is_present`);
// Per test of a form: where its first navigation goes, where its arrival check sits, and how the
// test's execution in this run went.
const tests = json(`
  select tc.id, tc.application_form_id as form,
         (select s.url from test_steps s where s.test_case_id = tc.id and s.action = 0 order by s."order" limit 1) as first_url,
         (select count(*) from test_steps s where s.test_case_id = tc.id
            and s."order" <= (select min(p."order") from test_steps p where p.test_case_id = tc.id and p.action = 72)) as arrival_at,
         (select p.url from test_steps p where p.test_case_id = tc.id and p.action = 72 and p.url is not null order by p."order" limit 1) as arrival_url,
         e.status, e.steps_passed
  from test_cases tc
  left join test_executions e on e.test_case_id = tc.id and e.test_run_id = ${quote(runId)}
  where tc.application_id = ${quote(applicationId)} and tc.deleted_at is null`);

// ExecutionStatus as stored: Passed 10, Failed 11, Healed 14, Flaky 15 ran their question;
// Skipped 12 and Blocked 13 did not.
const RAN = new Set([10, 11, 14, 15]);
const ran = (t) => t.status !== null && RAN.has(Number(t.status));

let pages = 0, reached = 0;
const rows = [];
for (const journey of target.journeys) {
  const first = visitKey(journey.pages[0]);
  console.log(`\n  ${journey.name}`);
  journey.pages.forEach((page, index) => {
    pages++;
    const at = visitKey(page);
    const onPage = forms.filter(f => visitKey(f.page_url) === at);
    // A page's tests: those of its forms, and page-level tests whose arrival check names it. A
    // journey's review page has no form, and its tests arrive by completing the pages before it.
    const own = tests.filter(t => onPage.some(f => f.id === t.form)
      || (t.arrival_url && visitKey(t.arrival_url) === at && !t.form));
    let verdict, detail;
    if (own.length === 0) {
      verdict = 'unmapped'; detail = 'no test was designed for this page';
    } else if (index === 0) {
      const done = own.filter(ran);
      verdict = done.length ? 'reached' : 'blocked';
      detail = `${own.length} tests, ${done.length} ran (first page: opened directly)`;
    } else {
      const driven = own.filter(t => t.first_url && visitKey(t.first_url) === first && Number(t.arrival_at) > 0);
      const arrived = driven.filter(t => ran(t) && Number(t.steps_passed) >= Number(t.arrival_at));
      if (driven.length === 0) { verdict = own.length ? 'no chain' : 'unmapped'; detail = `${own.length} tests open the page's own address`; }
      else {
        verdict = arrived.length ? 'reached' : 'blocked';
        detail = `${driven.length} of ${own.length} tests drive the journey from page 1; ${arrived.length} arrived`;
      }
    }
    if (verdict === 'reached') reached++;
    rows.push({ journey: journey.name, page, step: index + 1, verdict, detail });
    console.log(`    ${String(index + 1).padStart(2)}  ${verdict.padEnd(9)} ${page.padEnd(22)} ${detail}`);
  });
}
console.log(`\n  ${reached} of ${pages} journey pages reached and tested by tests that arrived at them`);
if (process.argv.includes('--json')) console.log(JSON.stringify({ key, runId, applicationId, reached, pages, rows }));
process.exitCode = reached === pages ? 0 : 1;
