/**
 * Wording for the counts the worker puts in front of a person.
 *
 * Failure messages, discovery notes and security findings all get read on a screen and
 * pasted into tickets. "(s)" is a note the programmer left for the reader to finish, and
 * "expected at least 1 GET request(s)" was reaching the dashboard.
 */
export function plural(count: number, singular: string, pluralForm?: string): string {
  return `${count.toLocaleString('en-US')} ${word(count, singular, pluralForm)}`;
}

/** The noun alone, agreeing with the count. */
export function word(count: number, singular: string, pluralForm?: string): string {
  return count === 1 ? singular : (pluralForm ?? `${singular}s`);
}

/** The verb that goes with a count: `verb(1, 'was', 'were')`. */
export function verb(count: number, singular: string, pluralForm: string): string {
  return count === 1 ? singular : pluralForm;
}
