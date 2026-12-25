import type { Page } from 'playwright';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * Three more checks asked of every mapped page: repeated items that do not line up (UIV-005), a
 * word spelled one way once and another way everywhere else (UIV-012), and charts with no name,
 * no legend for several series, or nothing drawn and nothing said (UIV-033).
 */

const short = (address: string) => { try { const u = new URL(address); return u.pathname + u.search; } catch { return address; } };
const list = (items: string[], max = 6) => items.slice(0, max).join('; ') + (items.length > max ? `; and ${items.length - max} more` : '');
const pagesOf = (value: string | undefined) => (JSON.parse(value ?? '{}') as { pages?: string[] }).pages ?? [];

async function open(page: Page, address: string): Promise<boolean> {
  const answer = await page.goto(address, { waitUntil: 'load', timeout: 20000 }).catch(() => null);
  return answer !== null && answer.status() < 400;
}

/**
 * UIV-005: siblings that repeat (three or more children of one parent with the same tag and class:
 * rows, cards, fields) line up within 2px. A stacked list shares its left edge and width; items
 * side by side share their top and height and keep one gap between them. An item off by more names
 * itself and the measurement its siblings agree on.
 */
export async function assertRepeatedItemsAligned(page: Page, value: string | undefined): Promise<string> {
  const pages = pagesOf(value);
  const problems: string[] = []; let groups = 0;
  for (const address of pages.slice(0, 8)) {
    if (!(await open(page, address))) continue;
    const found = await page.evaluate(() => {
      const mode = (values: number[]) => {
        const counts = new Map<number, number>();
        for (const v of values) counts.set(Math.round(v), (counts.get(Math.round(v)) ?? 0) + 1);
        return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]![0];
      };
      const name = (e: Element) => e.tagName.toLowerCase() + (e.id ? `#${e.id}` : '') + (e.classList.length ? `.${Array.from(e.classList).slice(0, 2).join('.')}` : '');
      const out: Array<{ group: string; problems: string[] }> = [];
      for (const parent of Array.from(document.querySelectorAll('body *'))) {
        const kids = Array.from(parent.children).filter(c => {
          const r = c.getBoundingClientRect(); const s = getComputedStyle(c);
          return r.width > 0 && r.height > 0 && s.position !== 'absolute' && s.position !== 'fixed' && !['SCRIPT', 'STYLE', 'BR', 'HR'].includes(c.tagName);
        });
        const byKind = new Map<string, Element[]>();
        for (const k of kids) { const key = k.tagName + '|' + k.className; byKind.set(key, [...(byKind.get(key) ?? []), k]); }
        for (const items of byKind.values()) {
          if (items.length < 3) continue;
          const boxes = items.map(i => i.getBoundingClientRect());
          const rows = new Map<number, number[]>();
          boxes.forEach((b, i) => { const key = [...rows.keys()].find(t => Math.abs(t - b.top) <= 2) ?? b.top; rows.set(key, [...(rows.get(key) ?? []), i]); });
          const issues: string[] = [];
          if (rows.size === items.length) {
            // Stacked: one left edge and one width.
            const left = mode(boxes.map(b => b.left)), width = mode(boxes.map(b => b.width));
            boxes.forEach((b, i) => {
              if (Math.abs(b.left - left) > 2) issues.push(`item ${i + 1} starts at ${Math.round(b.left)}px where the others start at ${left}px`);
              else if (Math.abs(b.width - width) > 2 && i < boxes.length - 1) issues.push(`item ${i + 1} is ${Math.round(b.width)}px wide where the others are ${width}px`);
            });
          } else {
            // Side by side, perhaps wrapping: within each row, one top and one gap.
            const gaps: number[] = [];
            for (const indexes of rows.values()) {
              const ordered = indexes.map(i => boxes[i]!).sort((a, b) => a.left - b.left);
              for (let i = 1; i < ordered.length; i++) gaps.push(ordered[i]!.left - ordered[i - 1]!.right);
            }
            const gap = gaps.length ? mode(gaps) : 0, height = mode(boxes.map(b => b.height));
            for (const indexes of rows.values()) {
              const ordered = indexes.map(i => ({ i, b: boxes[i]! })).sort((a, b) => a.b.left - b.b.left);
              for (let k = 1; k < ordered.length; k++) {
                const g = ordered[k]!.b.left - ordered[k - 1]!.b.right;
                if (Math.abs(g - gap) > 2) issues.push(`the gap before item ${ordered[k]!.i + 1} is ${Math.round(g)}px where the others are ${gap}px`);
              }
              for (const { i, b } of ordered) if (Math.abs(b.height - height) > 2 && rows.size === 1) issues.push(`item ${i + 1} is ${Math.round(b.height)}px tall where the others are ${height}px`);
            }
          }
          out.push({ group: `${name(items[0]!)} ×${items.length} in ${name(parent)}`, problems: issues });
        }
      }
      return out;
    });
    groups += found.length;
    for (const g of found) for (const p of g.problems.slice(0, 2)) problems.push(`${short(address)} ${g.group}: ${p}`);
  }
  if (groups === 0) throw new InconclusiveError('Not evaluated: no page has three or more repeated items side by side or stacked.');
  if (problems.length > 0) throw new OracleError(`Repeated items that do not line up (2px allowed): ${list(problems)}.`);
  return `${groups} group${groups === 1 ? '' : 's'} of repeated items line up within 2px.`;
}

/** Damerau-Levenshtein distance, capped: only "is it exactly one edit?" is ever asked. */
export function oneEditApart(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const diff: number[] = [];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff.push(i);
    if (diff.length === 1) return true;
    return diff.length === 2 && diff[1] === diff[0]! + 1 && a[diff[0]!] === b[diff[1]!] && a[diff[1]!] === b[diff[0]!];
  }
  const [longer, shorter] = a.length > b.length ? [a, b] : [b, a];
  for (let i = 0; i < longer.length; i++) if (longer.slice(0, i) + longer.slice(i + 1) === shorter) return true;
  return false;
}

/** A word and its plural or tense are not a misspelling of each other. */
const inflection = (a: string, b: string) => {
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  return l === s + 's' || l === s + 'd' || l === s + 'r' || (s.endsWith('e') && l === s.slice(0, -1) + 'y');
};

/**
 * The words that look like misspellings of a word the application itself spells correctly more
 * often: seen at most twice, one edit (a letter changed, added, dropped or two swapped) from a word
 * seen at least three times and three times as often, starting with the same letter, not an
 * inflection of it, and not on the owner's approved list. A word nobody spells right anywhere is
 * not found this way, which is the limit of having no dictionary.
 */
export function likelyMisspellings(counts: Map<string, number>, approved: Iterable<string> = []): Array<{ word: string; seen: number; like: string; likeSeen: number }> {
  const allowed = new Set([...approved].map(w => w.toLowerCase()));
  const common = [...counts.entries()].filter(([, n]) => n >= 3);
  const out: Array<{ word: string; seen: number; like: string; likeSeen: number }> = [];
  for (const [word, seen] of counts) {
    if (seen > 2 || word.length < 5 || allowed.has(word)) continue;
    const match = common.filter(([w, n]) => n >= 3 * seen && w[0] === word[0] && oneEditApart(w, word) && !inflection(w, word))
      .sort((a, b) => b[1] - a[1])[0];
    if (match) out.push({ word, seen, like: match[0], likeSeen: match[1] });
  }
  return out.sort((a, b) => a.word.localeCompare(b.word));
}

/** UIV-012: labels, buttons, headings and messages carry no word spelled differently from the
 * way the application spells it everywhere else. */
export async function assertSpellingConsistent(page: Page, value: string | undefined): Promise<string> {
  const parsed = JSON.parse(value ?? '{}') as { pages?: string[]; approved?: string[] };
  const counts = new Map<string, number>(); const where = new Map<string, string>(); let total = 0;
  for (const address of (parsed.pages ?? []).slice(0, 12)) {
    if (!(await open(page, address))) continue;
    const words = await page.evaluate(() => {
      const texts: string[] = [];
      for (const e of Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6,label,button,a,p,li,td,th,legend,option,summary,caption,[role=alert],[role=status]'))) {
        const own = Array.from(e.childNodes).filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent ?? '').join(' ');
        if (own.trim()) texts.push(own);
      }
      for (const e of Array.from(document.querySelectorAll('input[placeholder],textarea[placeholder]'))) texts.push((e as HTMLInputElement).placeholder);
      return texts.join(' ').match(/\p{L}+(?:'\p{L}+)?/gu) ?? [];
    });
    for (const w of words) {
      const word = w.toLowerCase(); total++;
      counts.set(word, (counts.get(word) ?? 0) + 1);
      if (!where.has(word)) where.set(word, short(address));
    }
  }
  if (total < 100) throw new InconclusiveError(`Not evaluated: the pages carry ${total} words, too few to tell a slip from a word used once.`);
  const slips = likelyMisspellings(counts, parsed.approved ?? []);
  if (slips.length > 0)
    throw new OracleError(`Words spelled differently from the way the application spells them elsewhere: ${list(slips.map(s => `"${s.word}" on ${where.get(s.word)} (${s.seen}×) beside "${s.like}" (${s.likeSeen}×)`))}. Add a word to the approved list if it is meant.`);
  return `${counts.size} distinct words read across the pages (${total} in all); none is a one-letter variant of a word spelled differently elsewhere.`;
}

/**
 * UIV-033: each chart (an svg or canvas over 100px wide that says it is a chart, or an svg drawn
 * as an image) has a name a screen reader announces; an svg chart drawing two or more series in
 * different colours has a legend; and a chart that draws nothing says why instead of showing an
 * empty frame. Whether its values match the source figures is a `figures` statement's question.
 */
export async function assertChartsReadable(page: Page, value: string | undefined): Promise<string> {
  const pages = pagesOf(value);
  const problems: string[] = []; let charts = 0;
  for (const address of pages.slice(0, 8)) {
    if (!(await open(page, address))) continue;
    const found = await page.evaluate(() => {
      const isChart = (e: Element) => {
        const r = e.getBoundingClientRect();
        if (r.width < 100 || r.height < 60) return false;
        const said = `${e.id} ${e.getAttribute('class') ?? ''} ${e.parentElement?.getAttribute('class') ?? ''} ${e.getAttribute('aria-roledescription') ?? ''}`;
        return /chart|graph|plot/i.test(said) || (e.tagName === 'svg' && e.getAttribute('role') === 'img');
      };
      const nameOf = (e: Element) => {
        const labelled = (e.getAttribute('aria-labelledby') ?? '').split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ');
        const title = e.tagName === 'svg' ? e.querySelector(':scope > title')?.textContent ?? '' : '';
        const caption = e.closest('figure')?.querySelector('figcaption')?.textContent ?? '';
        return (e.getAttribute('aria-label') ?? '') + labelled + title + caption + (e.textContent && e.tagName === 'CANVAS' ? e.textContent : '');
      };
      const out: Array<{ chart: string; problems: string[] }> = [];
      for (const e of Array.from(document.querySelectorAll('svg, canvas')).filter(isChart)) {
        const issues: string[] = [];
        if (!nameOf(e).trim()) issues.push('has no name for a screen reader (aria-label, a title, or a figure caption)');
        if (e.tagName === 'svg') {
          const marks = Array.from(e.querySelectorAll('rect, path, circle, polyline, line')).filter(m => { const b = m.getBoundingClientRect(); return b.width > 1 || b.height > 1; });
          const colours = new Set(marks.map(m => getComputedStyle(m).fill !== 'none' ? getComputedStyle(m).fill : getComputedStyle(m).stroke).filter(c => c && c !== 'none' && !/rgb\((\d+), \1, \1\)/.test(c)));
          const container = e.closest('figure') ?? e.parentElement ?? e;
          const legend = container.querySelector('[class*=legend], [id*=legend], [aria-label*=legend i]') !== null;
          if (colours.size >= 2 && !legend) issues.push(`draws ${colours.size} series in different colours and has no legend`);
          const said = (container.textContent ?? '').trim();
          if (marks.length === 0 && !/no (data|results|figures)|nothing to show|empty/i.test(said)) issues.push('draws nothing and says nothing about why');
        }
        const id = e.id ? `#${e.id}` : (e.getAttribute('class') ? `.${(e.getAttribute('class') ?? '').split(/\s+/)[0]}` : '');
        out.push({ chart: `${e.tagName.toLowerCase()}${id}`, problems: issues });
      }
      return out;
    });
    charts += found.length;
    for (const c of found) for (const p of c.problems) problems.push(`${short(address)} ${c.chart} ${p}`);
  }
  if (charts === 0) throw new InconclusiveError('Not evaluated: no page draws a chart.');
  if (problems.length > 0) throw new OracleError(`Charts that cannot be read as they should: ${list(problems)}.`);
  return `${charts} chart${charts === 1 ? '' : 's'}: each is named, each with several series has a legend, and none is an empty frame.`;
}
