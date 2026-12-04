/**
 * Wording for the counts a security finding puts in front of a person.
 *
 * A finding is read on a screen, pasted into a ticket and attached to a release pack, so
 * "3 probe(s) accepted" is a note the programmer left for somebody else to finish.
 */
export function plural(count, singular, pluralForm) {
  return `${Number(count).toLocaleString('en-US')} ${word(count, singular, pluralForm)}`;
}

/** The noun alone, agreeing with the count. */
export function word(count, singular, pluralForm) {
  return count === 1 ? singular : (pluralForm ?? `${singular}s`);
}

/** The verb that goes with a count: `verb(1, 'was', 'were')`. */
export function verb(count, singular, pluralForm) {
  return count === 1 ? singular : pluralForm;
}
