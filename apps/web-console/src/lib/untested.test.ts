import { describe, expect, it } from 'vitest';
import { gateSummaryWithoutUntested, groupUntested, parseUntested, securityVerdict } from './untested';

describe('parseUntested', () => {
  it('reads the check, the address and the reason, keeping a URL in the address whole', () => {
    expect(parseUntested('passive.cors on http://app.test/a: Refused by the scope guard: x.'))
      .toEqual({ check: 'passive.cors', target: 'http://app.test/a', note: 'Refused by the scope guard: x.' });
    expect(parseUntested('upload.unrestricted: nothing in the discovered surface implied it, so it was not attempted.'))
      .toEqual({ check: 'upload.unrestricted', target: null, note: 'nothing in the discovered surface implied it, so it was not attempted.' });
  });
});

describe('groupUntested', () => {
  const lines = [
    'authz.bola on /orders/{id}: Not evaluated: the owning and intruding identities are the same one.',
    'injection.sql on /search: Refused by the scope guard: The scope does not permit active testing..',
    'injection.xss on /search: Refused by the scope guard: The scope does not permit active testing..',
    'injection.sql on /login: Refused by the scope guard: The scope does not permit active testing..',
    'upload.unrestricted: nothing in the discovered surface implied it, so it was not attempted.',
    'auth.reset-reuse on /reset: The response already contains 49 for reasons unrelated to the probe.'
  ];

  it('puts every line in exactly one group, with the settings a person can change first', () => {
    const groups = groupUntested(lines);
    expect(groups.map(g => g.key)).toEqual(['active', 'accounts', 'surface', 'inconclusive']);
    expect(groups.reduce((n, g) => n + g.lines.length, 0)).toBe(lines.length);
  });

  it('counts a check once however many addresses it was refused at', () => {
    const active = groupUntested(lines).find(g => g.key === 'active')!;
    expect(active.checks).toEqual(['injection.sql', 'injection.xss']);
    expect(active.lines).toHaveLength(3);
    expect(active.fix).toMatch(/permit active testing/);
  });

  it('keeps a line no rule recognises, in its own words, rather than dropping it', () => {
    const other = groupUntested(['something odd happened']).at(0)!;
    expect(other.key).toBe('inconclusive');
    expect(other.lines[0]?.note).toBe('something odd happened');
  });
});

describe('securityVerdict', () => {
  const base = { scanned: true, checksRun: 5, checksConfigured: 32, coverageEnough: false, open: 0, critical: 0, high: 0 };

  it('never reads zero findings from a partial scan as clean', () => {
    const verdict = securityVerdict(base);
    expect(verdict.headline).toBe('Not enough was tested to call this clean: only 5 of 32 checks ran.');
    expect(verdict.tone).toBe('warn');
  });

  it('says a full scan found nothing without calling the application secure', () => {
    const verdict = securityVerdict({ ...base, checksRun: 30, coverageEnough: true });
    expect(verdict.headline).toMatch(/^Nothing found in what was tested: 30 of 32 checks ran\. That is not a statement/);
    expect(verdict.tone).toBe('good');
  });

  it('leads with findings, and says there may be more when the scan was partial', () => {
    expect(securityVerdict({ ...base, open: 3, critical: 1, high: 1 }).headline)
      .toBe('3 open findings (1 critical, 1 high), and only 5 of 32 checks ran, so there may be more.');
    expect(securityVerdict({ ...base, open: 3, critical: 1, high: 1 }).tone).toBe('bad');
  });

  it('says nothing is known when there has been no scan', () => {
    expect(securityVerdict({ ...base, scanned: false }).headline).toMatch(/^Not scanned yet/);
  });
});

describe('gateSummaryWithoutUntested', () => {
  it('keeps the verdict and drops only the list the page shows grouped', () => {
    expect(gateSummaryWithoutUntested('NEEDS REVIEW. 0 open findings. Untested: a on /x: y; b: z.'))
      .toBe('NEEDS REVIEW. 0 open findings. What was not tested is listed by cause on this page.');
    expect(gateSummaryWithoutUntested('PASSED. 0 open findings.')).toBe('PASSED. 0 open findings.');
  });
});
