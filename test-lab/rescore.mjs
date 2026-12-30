#!/usr/bin/env node
/**
 * Re-scores a target's last run without running it again.
 *
 *   node test-lab/rescore.mjs northwind-bank clinic-spa ...
 *
 * The join between planted defects and what the product reported has been wrong seven times,
 * and each fix was a change to how evidence is read. A change like that has to be measured
 * against every saved run before it is trusted, in both directions: credits it gains and
 * credits it loses. This reads the same API the driver reads, for the newest application
 * registered under the target's name, builds the evidence with the same code
 * (`conclusionsFrom`, `evidenceOf`) and prints each verdict beside the one the committed
 * `run-result.json` holds. It writes nothing.
 *
 * Lab only: it finds the application's tenant in the local database and signs in with the
 * password every lab tenant is registered with.
 */
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { request } from '../verification/golden-tests/platform.mjs';
import { routeFromName, screenFromName, scoreDefects, conclusionsFrom, evidenceOf } from './scoring.mjs';

const LAB_PASSWORD = 'Str0ngPassphrase!2026';

function sql(query, ...params) {
  const args = ['-h', 'localhost', '-U', 'qanxt', '-d', 'qanxt', '-At', '-F', '\t', '-c', query];
  params.forEach((value, index) => args.push('-v', `p${index}=${value}`));
  return execFileSync('psql', args, { env: { ...process.env, PGPASSWORD: 'qanxt' }, encoding: 'utf8' })
    .trim().split('\n').filter(Boolean).map(row => row.split('\t'));
}

async function rescore(key) {
  const target = JSON.parse(await readFile(new URL(`./${key}/target.json`, import.meta.url), 'utf8'));
  const committed = JSON.parse(await readFile(new URL(`./${key}/run-result.json`, import.meta.url), 'utf8'));
  // The name is matched with a quoted literal rather than psql variables, which -c does not
  // expand; target names are written by us and carry no quote.
  if (target.name.includes("'")) throw new Error('target name carries a quote');
  const [row] = sql(`select a.id, a.project_id, u.email from applications a join users u on u.organization_id = a.organization_id
    where a.name = '${target.name}' order by a.created_at desc, u.created_at limit 1`);
  if (!row) throw new Error(`no application is registered as "${target.name}"`);
  const [applicationId, projectId, email] = row;
  const login = await request('/api/v1/auth/login', { method: 'POST', body: { email, password: LAB_PASSWORD } });
  if (!login.ok) throw new Error(`could not sign in as the target's tenant: ${login.status}`);
  const token = login.json.accessToken;

  const [run] = sql(`select id from test_runs where project_id = '${projectId}' order by created_at desc limit 1`);
  const get = async path => {
    const response = await request(path, { token });
    if (!response.ok) throw new Error(`${path} answered ${response.status}`);
    return response.json?.items ?? response.json ?? [];
  };
  const screens = (await get(`/api/v1/applications/${applicationId}/forms`))
    .map(f => ({ id: f.id, route: f.route, name: f.name }));
  const rows = run ? await get(`/api/v1/testruns/${run[0]}/executions?pageSize=5000`) : [];
  const failures = rows.filter(r => String(r.status).toLowerCase() === 'failed').map(f => ({
    name: f.testCaseName ?? f.name,
    route: routeFromName(f.testCaseName ?? f.name, screens),
    screen: screenFromName(f.testCaseName ?? f.name, screens)?.name ?? null,
    message: (f.errorMessage ?? f.failureMessage ?? f.message ?? '').slice(0, 400)
  }));
  const coverage = await request(`/api/v1/applications/${applicationId}/coverage`, { token });
  if (!coverage.ok) throw new Error(`coverage answered ${coverage.status}`);
  const conclusions = conclusionsFrom({
    defectList: await get(`/api/v1/defects?projectId=${projectId}&applicationId=${applicationId}`),
    findingList: await get(`/api/v1/applications/${applicationId}/form-findings`),
    securityList: await get(`/api/v1/security/findings?applicationId=${applicationId}`),
    gapList: coverage.json?.gaps ?? [],
    screens
  });
  const { evidence, gapEvidence } = evidenceOf(failures, conclusions);
  const verdicts = scoreDefects(target.defects, evidence, gapEvidence);

  const before = new Map((committed.detection?.verdicts ?? []).map(v => [v.id, v]));
  console.log(`\n${key}: application ${applicationId.slice(0, 8)}, run ${run?.[0]?.slice(0, 8) ?? 'none'}, ${failures.length} failure(s)`);
  for (const v of verdicts) {
    const was = before.get(v.id);
    const moved = !was || was.detected !== v.detected || was.evidence?.message !== v.evidence?.message;
    console.log(`  ${moved ? '*' : ' '} ${v.detected ? 'FOUND ' : v.contestedWith ? 'shared' : 'missed'} ${v.id}  ${v.evidence ? `${v.evidence.kind}: ${v.evidence.message.slice(0, 150)}` : ''}`);
    if (moved && was) console.log(`      was ${was.detected ? 'FOUND ' : was.contestedWith ? 'shared' : 'missed'}: ${was.evidence ? `${was.evidence.kind}: ${was.evidence.message.slice(0, 150)}` : ''}`);
  }
  console.log(`  ${verdicts.filter(v => v.detected).length}/${verdicts.length} now, ${committed.detection?.detected ?? '?'}/${verdicts.length} committed`);
}

const keys = process.argv.slice(2).filter(a => !a.startsWith('--'));
for (const key of keys) {
  try { await rescore(key); } catch (error) { console.log(`\n${key}: ${error.message}`); }
}
