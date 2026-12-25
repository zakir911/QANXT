import type { Page } from 'playwright';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * More checks against something the owner stated: how plainly the instructions are written
 * (USA-007), which units the application uses (LOC-012), whether its own scripts are shipped
 * minified (SEC-109), and how the test environment differs from production (E2E-010).
 */

const short = (address: string) => { try { const u = new URL(address); return u.pathname + u.search; } catch { return address; } };
const list = (items: string[], max = 6) => items.slice(0, max).join('; ') + (items.length > max ? `; and ${items.length - max} more` : '');

async function open(page: Page, address: string): Promise<boolean> {
  const answer = await page.goto(address, { waitUntil: 'load', timeout: 20000 }).catch(() => null);
  return answer !== null && answer.status() < 400;
}

/** Syllables in an English word, counted by vowel groups: the estimate readability formulas use. */
export function syllables(word: string): number {
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (w.length === 0) return 0;
  const trimmed = w.replace(/(?:[^laeiouy]es|[^laeiouy]ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  const groups = trimmed.match(/[aeiouy]+/g)?.length ?? 0;
  return Math.max(1, groups);
}

/** The Flesch-Kincaid grade of a text: the school year a reader needs to follow it. */
export function readingGrade(text: string): { grade: number; words: number; hardest: string } {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(s => /[a-z]/i.test(s));
  const words = sentences.flatMap(s => s.split(/\s+/).filter(w => /[a-z]/i.test(w)));
  if (sentences.length === 0 || words.length === 0) return { grade: 0, words: 0, hardest: '' };
  const total = words.reduce((n, w) => n + syllables(w), 0);
  const grade = 0.39 * (words.length / sentences.length) + 11.8 * (total / words.length) - 15.59;
  const score = (s: string) => { const ws = s.split(/\s+/).filter(w => /[a-z]/i.test(w)); return ws.length === 0 ? 0 : 0.39 * ws.length + 11.8 * ws.reduce((n, w) => n + syllables(w), 0) / ws.length; };
  const hardest = [...sentences].sort((a, b) => score(b) - score(a))[0] ?? '';
  return { grade: Math.round(grade * 10) / 10, words: words.length, hardest };
}

/** USA-007: the instructions on each page against the reading grade the owner agreed. */
export async function assertReadingLevel(page: Page, value: string | undefined): Promise<string> {
  const { pages = [], maxGrade } = JSON.parse(value ?? '{}') as { pages?: string[]; maxGrade?: number };
  if (pages.length === 0 || maxGrade === undefined) throw new InconclusiveError('Not evaluated: no page or no reading grade was stated.');
  const over: string[] = []; const read: string[] = [];
  for (const address of pages.slice(0, 12)) {
    if (!(await open(page, address))) continue;
    // Prose a person reads to follow the screen: paragraphs, list items, help and hints. Labels
    // and buttons are a word or two and say nothing about how plainly the screen is written.
    const text = await page.evaluate(() => {
      const visible = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
      return Array.from(document.querySelectorAll('main p, main li, p, li, [role=note], .help, .hint, small, [id$="-help"], [id$="-hint"]'))
        .filter(e => visible(e) && !e.closest('nav, header, footer') && !e.querySelector('p, li'))
        .map(e => (e.textContent ?? '').replace(/\s+/g, ' ').trim()).filter(t => t.split(' ').length >= 4)
        .filter((t, i, all) => all.indexOf(t) === i).join('\n');
    });
    const { grade, words, hardest } = readingGrade(text);
    if (words < 30) continue;
    read.push(`${short(address)} ${grade}`);
    if (grade > maxGrade) over.push(`${short(address)} reads at grade ${grade}; its hardest sentence is "${hardest.slice(0, 160)}"`);
  }
  if (read.length === 0) throw new InconclusiveError('Not evaluated: no page had 30 words of instructions or explanation to measure.');
  if (over.length > 0) throw new OracleError(`Above the agreed reading grade of ${maxGrade}: ${list(over, 4)}.`);
  return `Every page measured reads at grade ${maxGrade} or below (${list(read)}).`;
}

const IMPERIAL = /(?<![\w.])\d+(?:[.,]\d+)?\s?(lbs?|oz|ounces?|miles?|mi|mph|ft|feet|foot|inch(?:es)?|in\.|yards?|yd|°\s?F|fahrenheit|gallons?|gal|stone)(?![\w])/gi;
const METRIC = /(?<![\w.])\d+(?:[.,]\d+)?\s?(kg|kilos?|kilograms?|grams?|km|kilometres?|kilometers?|cm|mm|metres?|meters?|°\s?C|celsius|litres?|liters?|ml|km\/h|kph)(?![\w])/gi;

/** LOC-012: no quantity on any page in the other system of units than the one stated. */
export async function assertUnits(page: Page, value: string | undefined): Promise<string> {
  const { pages = [], system } = JSON.parse(value ?? '{}') as { pages?: string[]; system?: 'metric' | 'imperial' };
  if (pages.length === 0 || (system !== 'metric' && system !== 'imperial')) throw new InconclusiveError('Not evaluated: no page or no system of units was stated.');
  const wrong = system === 'metric' ? IMPERIAL : METRIC;
  const found: string[] = []; let readCount = 0;
  for (const address of pages.slice(0, 12)) {
    if (!(await open(page, address))) continue;
    readCount++;
    const text = await page.evaluate(() => {
      const parts: string[] = [document.body?.innerText ?? ''];
      for (const input of Array.from(document.querySelectorAll<HTMLInputElement>('input:not([type=hidden]), select'))) parts.push(input.value ?? '');
      return parts.join('\n');
    });
    for (const m of text.matchAll(wrong)) found.push(`"${m[0].trim()}" on ${short(address)}`);
  }
  if (readCount === 0) throw new InconclusiveError('Not evaluated: no stated page could be opened.');
  const unique = [...new Set(found)];
  if (unique.length > 0) throw new OracleError(`The application is stated to use ${system} units, but shows ${list(unique)}.`);
  return `${readCount} page${readCount === 1 ? ' shows' : 's show'} only ${system} quantities.`;
}

/** Whether a script's text has been minified: long lines, little whitespace. A readable script
 *  has short lines and indentation; a minified one is a few very long lines. */
export function looksMinified(source: string): boolean {
  const lines = source.split('\n').filter(l => l.trim().length > 0);
  if (lines.length === 0) return true;
  const average = source.length / lines.length;
  const whitespace = (source.match(/\s/g)?.length ?? 0) / source.length;
  return average > 200 || whitespace < 0.08;
}

/** SEC-109: the application's own scripts are shipped minified, and their source maps are not served. */
export async function assertScriptsMinified(page: Page, value: string | undefined): Promise<string> {
  const { pages = [] } = JSON.parse(value ?? '{}') as { pages?: string[] };
  if (pages.length === 0) throw new InconclusiveError('Not evaluated: no page was mapped.');
  const seen = new Map<string, string>();
  // The application's origin, from the address it was mapped at: page.url() is about:blank
  // until the first page has loaded, which is exactly when its scripts arrive.
  const origin = new URL(pages[0]!).origin;
  // Bodies are read as they arrive, and every read is awaited before judging: a handler still
  // reading when the page reports "loaded" would otherwise leave its script out.
  const reading: Array<Promise<void>> = [];
  const collect = (response: import('playwright').Response) => {
    if (response.request().resourceType() !== 'script' || response.status() >= 400) return;
    const url = response.url();
    if (seen.has(url) || new URL(url).origin !== origin) return;
    seen.set(url, '');
    reading.push(response.text().then(t => { seen.set(url, t); }, () => {}));
  };
  page.on('response', collect);
  try { for (const address of pages.slice(0, 8)) await open(page, address); } finally { page.off('response', collect); }
  await Promise.all(reading);
  const own = [...seen].filter(([, source]) => source.length >= 2048);
  if (own.length === 0) throw new InconclusiveError('Not evaluated: the pages load none of the application\'s own scripts larger than 2 KB.');
  const readable: string[] = []; const maps: string[] = [];
  for (const [url, source] of own) {
    if (!looksMinified(source)) readable.push(short(url));
    const map = /\/\/[#@]\s*sourceMappingURL=(\S+)\s*$/m.exec(source)?.[1];
    if (map && !map.startsWith('data:')) {
      const mapUrl = new URL(map, url).toString();
      const answer = await page.request.get(mapUrl, { failOnStatusCode: false, timeout: 10000 }).catch(() => null);
      const body = answer && answer.status() < 400 ? await answer.text().catch(() => '') : '';
      if (/"sources"\s*:/.test(body) && /"mappings"\s*:/.test(body)) maps.push(short(mapUrl));
    }
  }
  const problems = [
    ...(readable.length > 0 ? [`shipped readable, not minified: ${list(readable)}`] : []),
    ...(maps.length > 0 ? [`source maps served to anyone, which give the original code back: ${list(maps)}`] : [])
  ];
  if (problems.length > 0) throw new OracleError(`The application's own scripts are ${problems.join('; and ')}.`);
  return `${own.length} script${own.length === 1 ? ' is' : 's are'} minified and no source map is served.`;
}

const SETTINGS = ['strict-transport-security', 'content-security-policy', 'x-frame-options', 'x-content-type-options', 'referrer-policy', 'permissions-policy', 'cross-origin-opener-policy', 'cache-control', 'server', 'x-powered-by'];

/** E2E-010: the response settings of the environment under test, against production's, path by path. */
export async function assertMatchesProduction(page: Page, value: string | undefined): Promise<string> {
  const { base, production, paths = ['/'] } = JSON.parse(value ?? '{}') as { base?: string; production?: string; paths?: string[] };
  if (!base || !production) throw new InconclusiveError('Not evaluated: no production address was stated.');
  const read = async (origin: string, path: string) => {
    const answer = await page.request.get(new URL(path, origin).toString(), { failOnStatusCode: false, timeout: 15000, maxRedirects: 0 }).catch(() => null);
    if (!answer) return null;
    const headers = answer.headers();
    const cookies = answer.headersArray().filter(h => h.name.toLowerCase() === 'set-cookie').map(h => {
      const [pair = '', ...attributes] = h.value.split(';').map(s => s.trim());
      const flags = attributes.map(a => a.split('=')[0]!.toLowerCase()).filter(a => ['secure', 'httponly', 'samesite'].includes(a));
      const sameSite = attributes.find(a => /^samesite=/i.test(a))?.split('=')[1]?.toLowerCase();
      return [pair.split('=')[0]!, [...flags.filter(f => f !== 'samesite'), ...(sameSite ? [`samesite=${sameSite}`] : [])].sort().join(' ') || 'no flags'] as const;
    });
    return { status: answer.status(), settings: new Map(SETTINGS.map(name => [name, headers[name] ?? ''])), cookies: new Map(cookies) };
  };
  const differences: string[] = [];
  for (const path of paths.slice(0, 8)) {
    const [here, there] = [await read(base, path), await read(production, path)];
    if (!there) throw new InconclusiveError(`Not evaluated: production did not answer for ${path}, so nothing could be compared.`);
    if (!here) throw new InconclusiveError(`Not evaluated: the environment under test did not answer for ${path}.`);
    if (here.status !== there.status) differences.push(`${path} answers ${here.status} here and ${there.status} in production`);
    for (const name of SETTINGS) {
      const a = here.settings.get(name) ?? '', b = there.settings.get(name) ?? '';
      if (a !== b) differences.push(`${path} ${name}: ${a ? `"${a}"` : 'not sent'} here, ${b ? `"${b}"` : 'not sent'} in production`);
    }
    for (const [cookie, flags] of there.cookies) {
      const mine = here.cookies.get(cookie);
      if (mine !== undefined && mine !== flags) differences.push(`${path} cookie ${cookie}: ${mine} here, ${flags} in production`);
    }
  }
  if (differences.length > 0) throw new OracleError(`This environment differs from production in ${differences.length} setting${differences.length === 1 ? '' : 's'}: ${list(differences, 10)}.`);
  return `The response settings match production on ${Math.min(paths.length, 8)} address${paths.length === 1 ? '' : 'es'}.`;
}
