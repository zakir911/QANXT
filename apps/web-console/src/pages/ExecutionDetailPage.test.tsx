import { describe, expect, test } from 'vitest';
import { actualResult, type ExecutionDetail } from './ExecutionDetailPage';

const base = {
  id: 'e', testRunId: 'r', testCaseId: 't', reference: 'TC-0048', name: 'Settings: refuses zero in Liveliness Threshold',
  objective: 'Liveliness Threshold refuses zero.', expectedResults: 'The form is not accepted.', status: 'failed',
  durationMs: 1, attempt: 1, testCaseVersion: 1, browser: 'chromium', correlationId: 'c',
  stepsTotal: 3, stepsPassed: 2, stepsFailed: 1, stepsHealed: 0, consoleErrorCount: 0, networkErrorCount: 0,
  actions: [], artifacts: [], healingEvents: []
} as unknown as ExecutionDetail;

const action = (order: number, status: string, description: string, errorMessage?: string) =>
  ({ id: String(order), order, action: 'fill', description, status, startedAt: '', durationMs: 1, wasHealed: false, errorMessage });

/** A user's report: a failed execution showed neither what was expected nor what happened. */
describe('the actual result beside the expected one', () => {
  test('a failure names the step that failed and what it said, without the engine\'s prefix', () => {
    const result = actualResult({ ...base, actions: [
      action(1, 'passed', 'Open Settings'),
      action(2, 'failed', 'Enter "0" in Liveliness Threshold', 'locator.fill: Error: Malformed value')
    ] } as ExecutionDetail);
    expect(result.tone).toBe('bad');
    expect(result.text).toBe('Step 2, "Enter "0" in Liveliness Threshold", failed: Malformed value');
  });

  test('with no failed step recorded, the execution\'s own message is used', () => {
    expect(actualResult({ ...base, errorMessage: 'Expected the text "Saved" but it read "Error"' } as ExecutionDetail).text)
      .toBe('The test failed: Expected the text "Saved" but it read "Error"');
  });

  test('a pass and a test that never ran each say so, and neither reads as a failure', () => {
    expect(actualResult({ ...base, status: 'passed' } as ExecutionDetail)).toEqual({ text: 'As expected: every step and check passed.', tone: 'good' });
    expect(actualResult({ ...base, status: 'blocked' } as ExecutionDetail).tone).toBe('neutral');
  });
});
