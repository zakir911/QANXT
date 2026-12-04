/** Presentation helpers. Kept in one place so the same value never renders two ways. */

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
  });
}

export function formatRelative(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';

  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 2_592_000) return `${Math.floor(seconds / 86_400)}d ago`;
  return formatDateTime(value);
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return `${value.toFixed(value % 1 === 0 ? 0 : 1)}%`;
}

/**
 * Turns a camelCase enum value into something a person reads.
 *
 * Sentence case, not title case: "Application defect" is a label, and Title Case On Every
 * Word reads like a headline rather than a state.
 */
export function humanize(value: string | null | undefined): string {
  if (!value) return '—';
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/^./, c => c.toUpperCase());
}

/**
 * A whole number with its thousands separated.
 *
 * One screen was showing `7774` for total tests next to `348 passed` and `85.9%`, which is
 * three number formats in one row of tiles. A four-digit count read as a part number rather
 * than a quantity.
 */
export function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return value.toLocaleString();
}

/**
 * `1 failure`, `3 failures`. Replaces the `(s)` suffix, which is a note the programmer left
 * for the reader to finish — "0 proposal(s) awaiting review" asks somebody reading a
 * dashboard to do agreement in their head.
 */
export function plural(
  count: number | null | undefined,
  singular: string,
  pluralForm?: string
): string {
  // A missing count takes the plural word, because "— check" reads as one unknown check
  // rather than as an unknown number of them.
  const word = count === 1 ? singular : (pluralForm ?? `${singular}s`);
  return `${formatCount(count)} ${word}`;
}
