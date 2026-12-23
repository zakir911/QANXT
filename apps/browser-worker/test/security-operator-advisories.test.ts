import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fresh = async () => { vi.resetModules(); return (await import('../src/security/security-handler.js')).operatorAdvisories; };
const file = (content: unknown) => { const f = join(mkdtempSync(join(tmpdir(), 'adv-')), 'a.json'); writeFileSync(f, JSON.stringify(content)); return f; };

describe('the operator advisory feed', () => {
  it('reads advisories in the engine shape, lower-casing the component', async () => {
    expect((await fresh())(file([{ component: 'Kestrel', from: '7.0.0', to: '7.0.4', id: 'INTERNAL-1', summary: 'x' }])))
      .toEqual([{ component: 'kestrel', from: '7.0.0', to: '7.0.4', id: 'INTERNAL-1', summary: 'x' }]);
  });

  it('drops entries missing a field and says so, rather than matching on half an advisory', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await fresh())(file([{ component: 'nginx', from: '1.0' }, { component: 'nginx', from: '1.0', to: '1.1', id: 'A', summary: 's' }]))).toHaveLength(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/1 advisories were not in the expected shape/);
    warn.mockRestore();
  });

  it('an unreadable file is reported and leaves only the built-in list', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await fresh())('/nonexistent/advisories.json')).toEqual([]);
    expect(String(warn.mock.calls[0][0])).toMatch(/could not be read/);
    warn.mockRestore();
  });

  it('a script inventory reads the same way, and none configured is null rather than empty', async () => {
    vi.resetModules();
    const { operatorScriptInventory } = await import('../src/security/security-handler.js');
    expect(operatorScriptInventory(undefined)).toBeNull();
    expect(operatorScriptInventory(file([{ page: '/checkout', script: 'inline', sha256: 'sha256-x' }, { page: '/checkout' }]))).toHaveLength(1);
  });

  it('no file configured means none', async () => {
    expect((await fresh())(undefined)).toEqual([]);
  });
});
