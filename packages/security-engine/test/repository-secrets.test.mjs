import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { scanFolderForSecrets } from '../src/repository-secrets.mjs';

// Built at run time so this file holds no string any scanner would read as a credential.
const AWS = ['AKIA', 'Q3EGRBXN', '5ZJ7TW4K'].join('');
const STRIPE = ['sk_', 'live_', '4eC39HqLyjWDarjtT1zdp7dc'].join('');

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), 'repo-'));
  for (const [path, content] of Object.entries(files)) { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), content); }
  return root;
}

test('provider keys and a hard-coded password are found, by file and line, and never printed', () => {
  const root = tree({
    'src/config.js': `const aws = "${AWS}";\nconst db = { password: "Tr0ub4dor&3x" };\n`,
    'src/pay.py': `STRIPE = "${STRIPE}"\n`,
    '.env': 'API_KEY=9f8e7d6c5b4a39281706\n'
  });
  const r = scanFolderForSecrets(root);
  assert.deepEqual(r.findings.map(f => `${f.file}:${f.line} ${f.kind}`).sort(), [
    '.env:1 an environment file holding secrets is in the tree',
    'src/config.js:1 AWS access key', 'src/config.js:2 value assigned to password', 'src/pay.py:1 Stripe secret key'].sort());
  assert.ok(!JSON.stringify(r).includes('Tr0ub4dor'), 'the value itself is never in the result');
  assert.ok(!JSON.stringify(r).includes(AWS));
});

test('placeholders, environment lookups, examples, dependencies and lock files are not secrets', () => {
  const root = tree({
    'src/a.js': 'const password = process.env.DB_PASSWORD || "fallback-value-123";\nconst secret = "${SECRET}";\nconst apiKey = "your-api-key-here";\nconst token = "changeme";\nconst pwd = "********";',
    'docs/aws.md': 'Use AKIAIOSFODNN7EXAMPLE as in the AWS docs.',
    '.env.example': 'API_KEY=put-your-key-here-please',
    'node_modules/lib/index.js': `const k = "${AWS}";`,
    'package-lock.json': `{"integrity":"${STRIPE}"}`,
    'img/logo.png': `${AWS}`
  });
  assert.deepEqual(scanFolderForSecrets(root).findings, []);
});

test('a secret in a test folder is reported but marked, and the command exits 1 only for the rest', () => {
  const inTests = tree({ 'test/fixtures/keys.js': `const k = "${AWS}";` });
  const r = scanFolderForSecrets(inTests);
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].inTests, true);
  const cli = new URL('../cli/scan-repository-secrets.mjs', import.meta.url).pathname;
  assert.equal(execFileSync('node', [cli, inTests]).toString().includes('0 finding(s)'), true);
  const real = tree({ 'src/k.js': `const k = "${AWS}";` });
  let code = 0; let out = '';
  try { execFileSync('node', [cli, real]); } catch (e) { code = e.status; out = e.stdout.toString(); }
  assert.equal(code, 1);
  assert.match(out, /src\/k\.js:1 {2}AWS access key/);
  assert.ok(!out.includes(AWS));
});

test('the working tree is read and the report says history was not', () => {
  assert.match(scanFolderForSecrets(tree({ 'a.txt': 'x' })).note, /not a git checkout, so every file in it was read; history was not/);
});

test('a quoted default beside an environment lookup is still a committed secret', () => {
  const r = scanFolderForSecrets(tree({ 'src/db.js': 'const cfg = { password: "Pr0d-db-pass!", host: process.env.DB_HOST };' }));
  assert.deepEqual(r.findings.map(f => f.kind), ['value assigned to password']);
});

test('in a git checkout, what git tracks is the repository: an ignored file is not read', () => {
  const root = tree({ '.gitignore': 'storage/\n', 'src/k.js': `const k = "${AWS}";`, 'storage/run/evidence.txt': `password: "Tr0ub4dor&3x-run"`,
    // Committed dependencies and lock files are tracked and still not the project's own code.
    'vendor/lib/k.js': `const k = "${AWS}";`, 'package-lock.json': `{"k":"${STRIPE}"}` });
  execFileSync('git', ['-C', root, 'init', '-q']);
  execFileSync('git', ['-C', root, 'add', '.']);
  const r = scanFolderForSecrets(root);
  assert.deepEqual(r.findings.map(f => f.file), ['src/k.js']);
  assert.equal(r.read, 'tracked files');
});

test('a constant naming a check, and a ternary of autocomplete values, are not passwords', () => {
  const r = scanFolderForSecrets(tree({
    'src/Checks.cs': 'public const string SensitiveChangeWithoutPassword = "auth.reauth-sensitive";',
    'src/Login.tsx': "<input autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />",
    'src/real.js': "const adminPassword = 'lab-password';"
  }));
  assert.deepEqual(r.findings.map(f => f.file), ['src/real.js'], 'a lower-case password with no dot is still a password');
});
