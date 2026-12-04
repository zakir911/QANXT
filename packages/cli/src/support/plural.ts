/** Wording for the counts the CLI prints. See the worker's copy for why. */
export function plural(count: number, singular: string, pluralForm?: string): string {
  return `${count.toLocaleString('en-US')} ${word(count, singular, pluralForm)}`;
}

/** The noun alone, agreeing with the count. */
export function word(count: number, singular: string, pluralForm?: string): string {
  return count === 1 ? singular : (pluralForm ?? `${singular}s`);
}
