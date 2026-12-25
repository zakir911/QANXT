/**
 * Keys, passwords and customer data inside the tool's own package (TSC-044).
 *
 * The folders below are what a customer installs. Test folders inside them are skipped: they
 * do not ship, and their stand-in values are reviewed where they live. A finding is either
 * reviewed here, with the reason it is not a secret or a person, or it fails the audit.
 */
import { join } from 'node:path';
import { scanFolderForSecrets } from './repository-secrets.mjs';

export const SHIPPED_FOLDERS = ['apps/api/src', 'apps/browser-worker/src', 'apps/web-console/src', 'apps/browser-extension',
  'packages/security-engine/src', 'packages/security-engine/cli', 'packages/shared-types/src', 'packages/cli/src', 'infrastructure'];

/** Each entry names the file and the fingerprint, so a new value on the same line is not covered. */
export const REVIEWED = [
  { file: 'apps/browser-worker/src/execution/page-behaviour-audits.ts', fingerprint: '03d248c87c74',
    reason: 'a made-up value the autofill check types into a password field it never submits; it is no account\'s password' },
  { file: 'packages/security-engine/src/checks-variants.mjs', fingerprint: 'c528957cabb8',
    reason: 'a deliberately wrong password the sign-in probes send, so a refusal can be told from an endpoint that is not there' },
  { file: 'packages/security-engine/src/engine.mjs', fingerprint: 'f3de9dd75ddd',
    reason: "the security lab's documented default password, used only when a caller names no password" },
  { file: 'apps/api/src/QaNxt.Application/Forms/DomainKnowledge.cs', fingerprint: '6bb126f7ecb6',
    reason: "GS1's published example barcode (a GTIN), which also happens to pass Luhn" },
];

export function auditPackage(root, { folders = SHIPPED_FOLDERS, reviewed = REVIEWED } = {}) {
  const unexplained = []; const explained = []; let filesRead = 0;
  for (const folder of folders) {
    const r = scanFolderForSecrets(join(root, folder), { customerData: true });
    filesRead += r.filesRead;
    for (const f of r.findings.filter(x => !x.inTests)) {
      const file = `${folder}/${f.file}`;
      const why = reviewed.find(e => e.file === file && e.fingerprint === f.fingerprint);
      (why ? explained : unexplained).push({ ...f, file, ...(why ? { reason: why.reason } : {}) });
    }
  }
  return { unexplained, reviewed: explained, filesRead };
}
