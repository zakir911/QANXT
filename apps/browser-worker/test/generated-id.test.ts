import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { GENERATED_ID_PATTERNS, looksGenerated } from '../src/browser/generated-id.js';

/** TSC-042: ids a framework generated are recognised, and hand-written ones are not. */
describe('generated ids', () => {
  test.each([':r1:', ':R2a:', '«r5»', 'radix-:r7:-trigger', 'mui-12', 'ember345', 'ext-gen1043', 'ext-comp-1001', 'yui_3_18_1_1_1',
    'headlessui-menu-button-3', 'react-select-4-input', 'downshift-0-menu', 'rc_select_2', 'rc-tabs-0-tab-1',
    'field-3f9a1c2b', 'a1b2c3d4e5', 'input-1734512345'])('%s is generated', id => expect(looksGenerated(id)).toBe(true));
  test.each(['email', 'save-order', 'main', 'nav-accounts', 'q', 'step-2', 'card-number', 'addressLine1', 'deadbeef', 'facade', 'invoice-2026'])(
    '%s is kept', id => expect(looksGenerated(id)).toBe(false));

  /** The extractors run inside the page and hold copies; a copy that drifts is a silent difference. */
  test.each(['src/discovery/page-extractor.ts', 'src/discovery/form-extractor.ts'])('the copy in %s matches', file => {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    const copies = [...source.matchAll(/const GENERATED_ID_PATTERNS = \[\n([\s\S]*?)\n\s*\];/g)];
    expect(copies.length).toBeGreaterThan(0);
    for (const copy of copies) {
      const patterns = copy[1]!.split('\n').map(line => line.trim().replace(/,$/, ''))
        .map(literal => literal.slice(1, literal.lastIndexOf('/')));
      expect(patterns).toEqual(GENERATED_ID_PATTERNS.map(p => p.source));
    }
  });
});
