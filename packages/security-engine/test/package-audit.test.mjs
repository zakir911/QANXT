import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { customerDataIn, cardShaped, luhn } from '../src/repository-secrets.mjs';
import { auditPackage, SHIPPED_FOLDERS, REVIEWED } from '../src/package-audit.mjs';

const repo = join(import.meta.dirname, '..', '..', '..');
const kinds = line => customerDataIn(line).map(f => f.kind);

test('an address at a real domain is customer data; the domains reserved for examples are not', () => {
  assert.deepEqual(kinds('contact: priya.sharma@gmail.com'), ['an email address at a real domain']);
  assert.deepEqual(kinds('owner@acme-logistics.co.in wrote'), ['an email address at a real domain']);
  for (const reserved of ['a@example.com', 'b@example.org', 'c@mail.eu.example.test', 'd@host.invalid', 'e@box.localhost', 'f@lab.example'])
    assert.deepEqual(kinds(reserved), [], reserved);
});

test('a card number that passes Luhn at an issuer length is customer data; published test cards are not', () => {
  assert.deepEqual(kinds('card 4539 1488 0343 6467'), ['a payment card number']);
  assert.deepEqual(kinds('amex 371449635398431'), [], 'a published American Express test card');
  assert.deepEqual(kinds('4111111111111111 and 5555555555554444'), [], 'the schemes publish these for testing');
  assert.deepEqual(kinds('card 4539148803436468'), [], 'fails Luhn');
  assert.deepEqual(kinds('0000 0000 0000 0000'), [], 'one repeated digit passes Luhn, and no issuer starts with 0');
});

test('a timestamp that passes Luhn by chance is not a card: no issuer uses that prefix at that length', () => {
  assert.equal(luhn('20261222140000'), true, 'the control: it does pass Luhn');
  assert.equal(cardShaped('20261222140000'), false);
  assert.deepEqual(kinds('[Migration("20261222140000_AddRunStopOnSmokeFailure")]'), []);
  assert.equal(cardShaped('4539148803436467'), true);
  assert.equal(cardShaped('453914880343646'), false, 'Visa is 13, 16 or 19 digits');
  assert.equal(cardShaped('2221000000000009'), true, 'Mastercard 2-series');
  assert.equal(cardShaped('371449635398431'), true, 'American Express is 15');
});

test('an Indian PAN is customer data; a word in capitals is not', () => {
  assert.deepEqual(kinds('PAN: ABCPK1234F'), ['an Indian PAN']);
  assert.deepEqual(kinds('ABCXK1234F'), [], 'the fourth letter names the holder type, and X is none');
  assert.deepEqual(kinds('HELLO WORLD'), []);
});

test('no finding carries the value it found', () => {
  const found = customerDataIn('priya.sharma@gmail.com 4539 1488 0343 6467 ABCPK1234F');
  assert.equal(found.length, 3);
  assert.ok(!JSON.stringify(found).includes('priya') && !JSON.stringify(found).includes('4539') && !JSON.stringify(found).includes('ABCPK'));
});

test('a planted key, password and customer in a shipped folder fail the audit; a test folder and a reviewed value do not', () => {
  const root = mkdtempSync(join(tmpdir(), 'qanxt-package-'));
  mkdirSync(join(root, 'app/src/tests'), { recursive: true });
  writeFileSync(join(root, 'app/src/config.js'), "const apiKey = 'q8Zr2LmX0pTn7Vw4';\n");
  writeFileSync(join(root, 'app/src/seed.js'), "export const owner = 'priya.sharma@gmail.com';\n");
  writeFileSync(join(root, 'app/src/probe.js'), "const password = 'deliberately-wrong-9';\n");
  const addSecondValue = () => writeFileSync(join(root, 'app/src/probe.js'), "const password = 'deliberately-wrong-9';\nconst secret = 'Hq7rT2vX9mZ4';\n");
  writeFileSync(join(root, 'app/src/tests/fixture.js'), "export const owner = 'someone@gmail.com';\n");
  const probe = auditPackage(root, { folders: ['app/src'], reviewed: [] }).unexplained.find(f => f.file === 'app/src/probe.js');
  const r = auditPackage(root, { folders: ['app/src'], reviewed: [{ file: 'app/src/probe.js', fingerprint: probe.fingerprint, reason: 'a wrong password a probe sends' }] });
  assert.deepEqual(r.unexplained.map(f => [f.file, f.cwe]).sort(), [['app/src/config.js', 'CWE-798'], ['app/src/seed.js', 'CWE-359']]);
  assert.deepEqual(r.reviewed.map(f => f.file), ['app/src/probe.js']);

  addSecondValue();
  const again = auditPackage(root, { folders: ['app/src'], reviewed: [{ file: 'app/src/probe.js', fingerprint: probe.fingerprint, reason: 'a wrong password a probe sends' }] });
  assert.deepEqual(again.unexplained.filter(f => f.file === 'app/src/probe.js').map(f => f.line), [2], 'a review covers one value, not the file it sits in');
});

test("the tool's own package holds no key, password or customer data that is not reviewed", () => {
  const r = auditPackage(repo);
  assert.ok(r.filesRead > 500, `read ${r.filesRead} files; the shipped folders were not found`);
  assert.deepEqual(r.unexplained.map(f => `${f.file}:${f.line} ${f.kind}`), []);
  for (const entry of REVIEWED) assert.match(entry.reason, /^[a-zA-Z"'].{20,}/, 'each reviewed value says why it is not a secret');
  assert.ok(REVIEWED.every(e => r.reviewed.some(f => f.file === e.file && f.fingerprint === e.fingerprint)), 'a reviewed entry that matches nothing is stale');
});

test('the shipped settings carry no database password, and every shipped folder is in git', () => {
  const settings = JSON.parse(readFileSync(join(repo, 'apps/api/src/QaNxt.Api/appsettings.json'), 'utf8'));
  assert.equal(settings.ConnectionStrings.Database, '');
  for (const f of SHIPPED_FOLDERS) assert.ok(existsSync(join(repo, f)), f);
  for (const cli of ['audit-package.mjs', 'scan-repository-secrets.mjs', 'record-script-inventory.mjs'])
    assert.throws(() => execFileSync('git', ['-C', repo, 'check-ignore', '-q', `packages/security-engine/cli/${cli}`]), `${cli} must not be ignored by git`);
});
