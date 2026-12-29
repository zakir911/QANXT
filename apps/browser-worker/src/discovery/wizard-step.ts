import type { DiscoveredForm } from '@qa-nxt/shared-types';

/**
 * Whether a form says it is one step of a flow, read the way the control plane's
 * `WizardChain.DeclaresAStep` reads it, so the crawl and the chain builder agree on what a
 * step is.
 *
 * The flow has to say so. Submitting a form and arriving somewhere else is not by itself a
 * wizard: a search box submits to its own results, a "create" form posts and redirects to the
 * record it made. So the application's own words are required — a numbered step in the
 * address (`?step=3`), a hidden field carrying one, or a progress line on the page.
 *
 * A progress line reading "Page 3 of 12" is enough only for a POST answered with a redirect.
 * Under a listing that wording is pagination, and a listing's search is a GET; a GET has to
 * say "step", "stage" or "phase".
 */
export function declaresStep(
  form: Pick<DiscoveredForm, 'hiddenFieldNames' | 'stepIndicatorText'>,
  pageUrl: string,
  by: 'get' | 'post-redirect'
): boolean {
  if (namesAStepInItsQuery(pageUrl)) return true;
  if ((form.hiddenFieldNames ?? []).some(namesAStep)) return true;
  return indicatorDeclaresAStep(form.stepIndicatorText, by);
}

export function indicatorDeclaresAStep(text: string | null | undefined, by: 'get' | 'post-redirect'): boolean {
  if (!text) return false;
  const match = /\b(step|stage|phase|part|page)\s+(\d{1,2})\s*(?:of|\/)\s*(\d{1,2})\b/i.exec(text);
  if (!match) return false;
  const [, word = '', at = '0', of = '0'] = match;
  if (Number(at) < 1 || Number(at) > Number(of)) return false;
  if (by === 'get' && /^(page|part)$/i.test(word)) return false;
  return true;
}

export function namesAStepInItsQuery(pageUrl: string): boolean {
  let url: URL;
  try { url = new URL(pageUrl); } catch { return false; }
  for (const [name, value] of url.searchParams) {
    if (namesAStep(name) && /^\d+$/.test(value) && Number(value) >= 1) return true;
  }
  return false;
}

export function namesAStep(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const name = raw.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  return name === 'step' || name === 'stage' || name === 'phase' || name === 'wizardstep' || name === 'currentstep';
}
