import type { Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { refuseNonHtml } from './focus-oracles.js';

/**
 * ACC-001, WCAG 1.1.1: a text alternative that says nothing.
 *
 * axe-core reports an image with no alternative. It cannot read one, so an `alt="IMG_2041.jpg"`,
 * an `alt="image"`, or an icon button named "icon" passes it while telling a screen-reader user
 * nothing (failure F30). Only alternatives that cannot be a description are reported: a file
 * name, a camera's file name, the image's own file name, or a placeholder word on its own. An
 * empty alt is how an image says it is decoration, and is left alone; a missing one is axe's.
 */
const PLACEHOLDER = /^(image|img|picture|pic|photo|photograph|graphic|icon|spacer|blank|untitled|placeholder|alt|alt text|null|undefined|none|logo image|banner|thumbnail|button|btn|link|click here|click|submit image)$/i;
const FILE_NAME = /\.(png|jpe?g|gif|svg|webp|bmp|ico|avif)$/i;
const CAMERA = /^(img|dsc|dscn|pic|photo|image|screenshot|screen shot)[-_ ]?\d{2,}/i;

export async function assertMeaningfulAlternatives(page: Page): Promise<void> {
  await settlePage(page);
  await refuseNonHtml(page);
  const found = await page.evaluate(() => {
    const visible = (el: Element) => { const r = el.getBoundingClientRect(); return r.width >= 8 && r.height >= 8 && getComputedStyle(el).visibility !== 'hidden'; };
    const byIds = (el: Element) => (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)
      .map(id => document.getElementById(id)?.textContent ?? '').join(' ').trim();
    const out: Array<{ kind: string; name: string; src: string }> = [];
    for (const el of Array.from(document.querySelectorAll('img, input[type="image"], [role="img"], svg[aria-label], area[alt]'))) {
      if (!visible(el) && el.tagName !== 'AREA') continue;
      if (el.closest('[aria-hidden="true"]')) continue;
      const name = (byIds(el) || el.getAttribute('aria-label') || el.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
      if (!name) continue;
      const src = ((el.getAttribute('src') ?? '').split(/[?#]/)[0] ?? '').split('/').pop() ?? '';
      out.push({ kind: el.tagName === 'INPUT' ? 'image button' : 'image', name, src });
    }
    // A button or link with no text of its own is named by what is inside it, usually an icon.
    for (const el of Array.from(document.querySelectorAll('button, a[href], [role="button"]'))) {
      if (!visible(el) || el.closest('[aria-hidden="true"]')) continue;
      const own = (el as HTMLElement).innerText.replace(/\s+/g, ' ').trim();
      if (own.length > 1) continue;
      const name = (byIds(el) || el.getAttribute('aria-label') || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
      if (name) out.push({ kind: el.tagName === 'A' ? 'icon link' : 'icon button', name, src: '' });
    }
    return out;
  });
  const meaningless = found.filter(f => FILE_NAME.test(f.name) || CAMERA.test(f.name) || PLACEHOLDER.test(f.name)
    || (f.src.length > 0 && f.name.toLowerCase() === f.src.toLowerCase()) || /^(fa|glyphicon|icon|bi|mdi)[-_][\w-]+$/i.test(f.name));
  if (found.length === 0) throw new InconclusiveError('The page has no image or icon-only control with a text alternative to read.');
  if (meaningless.length > 0) {
    throw new OracleError(`${meaningless.length} of ${found.length} text alternatives say nothing about what they stand for: `
      + `${meaningless.slice(0, 6).map(m => `${m.kind} "${m.name}"`).join(', ')}${meaningless.length > 6 ? `, and ${meaningless.length - 6} more` : ''}. `
      + 'A file name or a word like "image" is what a screen reader reads out in place of the picture (WCAG 1.1.1, F30).');
  }
}

/**
 * ACC-003, WCAG 1.3.1: what looks like structure is coded as structure.
 *
 * axe-core checks that headings, lists and tables are coded correctly where they are coded at
 * all; it cannot see a heading drawn with a large bold `<div>`, or a list typed as paragraphs
 * that start with "•". A screen-reader user moving by heading or by list never finds either
 * (failures F2 and the list half of H48). Chosen narrowly: text at least 1.4 times the page's
 * body size and bold, short, made of words rather than figures, followed by content, and not
 * inside a header, navigation, footer, link, button or label; and three or more consecutive
 * lines starting with a bullet or a number, outside any list.
 */
export async function assertStructureCoded(page: Page): Promise<void> {
  await settlePage(page);
  await refuseNonHtml(page);
  const read = await page.evaluate(() => {
    const bodySize = parseFloat(getComputedStyle(document.body).fontSize) || 16;
    const fakeHeadings: string[] = [];
    const excluded = 'h1,h2,h3,h4,h5,h6,[role="heading"],header,nav,footer,[role="banner"],[role="navigation"],[role="contentinfo"],a,button,label,legend,caption,th,summary,[role="button"],[role="link"],table,dialog,[role="dialog"]';
    let headings = 0;
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>('div, p, span, strong, b, font, section > *'))) {
      if (el.closest(excluded)) continue;
      const own = Array.from(el.childNodes).filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent ?? '').join(' ').replace(/\s+/g, ' ').trim();
      if (own.length < 3 || own.length > 80) continue;
      // Words, not figures: a statistic tile ("1,204 shipments", "£1,204.50") is drawn large and
      // bold beside its label and is not a heading, so any text carrying a digit is left out.
      if (!/[A-Za-z\u00C0-\u024F]{2,}/.test(own) || /\d/.test(own)) continue;
      const style = getComputedStyle(el);
      if (parseFloat(style.fontSize) < bodySize * 1.4 || Number(style.fontWeight) < 600) continue;
      if (style.display === 'inline' && el.parentElement && (el.parentElement.innerText ?? '').trim().length > own.length + 3) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      // Followed by content: a heading introduces something.
      let next: Element | null = el.nextElementSibling ?? el.parentElement?.nextElementSibling ?? null;
      while (next && !(next as HTMLElement).innerText?.trim()) next = next.nextElementSibling;
      if (!next) continue;
      fakeHeadings.push(own);
    }
    headings = document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]').length;
    const fakeLists: string[] = [];
    const bullet = /^\s*([•·▪◦‣●○■□–\-*]|\d{1,2}[.)])\s+\S/;
    const seen = new Set<Element>();
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>('p, div, span'))) {
      if (seen.has(el) || el.closest('ul, ol, li, [role="list"], pre, code, table, nav')) continue;
      // Lines separated by <br> inside one element.
      const lines = el.innerText.split('\n').map(l => l.trim()).filter(Boolean);
      if (el.querySelector('br') && el.children.length === el.querySelectorAll('br').length && lines.filter(l => bullet.test(l)).length >= 3) {
        fakeLists.push(lines.find(l => bullet.test(l))!.slice(0, 50));
        seen.add(el);
        continue;
      }
      // Or consecutive siblings each a line.
      const run: HTMLElement[] = [];
      for (let s: Element | null = el; s && s.tagName === el.tagName && bullet.test((s as HTMLElement).innerText ?? '') && (s as HTMLElement).innerText.split('\n').filter(Boolean).length === 1; s = s.nextElementSibling) run.push(s as HTMLElement);
      if (run.length >= 3) { fakeLists.push((run[0]?.innerText ?? '').trim().slice(0, 50)); run.forEach(r => seen.add(r)); }
    }
    return { fakeHeadings: Array.from(new Set(fakeHeadings)), fakeLists, headings };
  });
  const problems: string[] = [];
  if (read.fakeHeadings.length > 0) problems.push(`${read.fakeHeadings.length} piece${read.fakeHeadings.length === 1 ? '' : 's'} of text drawn as a heading but not coded as one: ${read.fakeHeadings.slice(0, 5).map(h => `"${h}"`).join(', ')} (the page codes ${read.headings} real heading${read.headings === 1 ? '' : 's'})`);
  if (read.fakeLists.length > 0) problems.push(`${read.fakeLists.length} list${read.fakeLists.length === 1 ? '' : 's'} typed as lines rather than coded as a list, starting ${read.fakeLists.slice(0, 3).map(l => `"${l}"`).join(', ')}`);
  if (problems.length > 0) throw new OracleError(`${problems.join('; and ')}. A screen-reader user moving by heading or by list does not find ${problems.length === 1 && read.fakeLists.length > 0 ? 'it' : 'them'} (WCAG 1.3.1).`);
}

/**
 * ACC-015, WCAG 2.4.3: the order Tab visits controls makes sense.
 *
 * Whether an order is logical is a judgement, and most of it is left to the person checks. Two
 * things are not a judgement. A positive `tabindex` takes a control out of the page's order and
 * puts it first, which is almost never what the page means (F44). And controls drawn side by
 * side on one line that Tab visits from right to left, in a left-to-right page, are in an order
 * the reader cannot follow; that is what `flex-direction: row-reverse` or `order` does when the
 * markup was not changed with it.
 */
export async function assertFocusOrderFollowsLayout(page: Page, maxStops = 60): Promise<void> {
  await settlePage(page);
  await refuseNonHtml(page);
  const positive = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('[tabindex]'))
    .filter(el => el.tabIndex > 0 && el.getClientRects().length > 0)
    .map(el => `${(el.getAttribute('aria-label') || el.innerText || el.getAttribute('name') || el.tagName.toLowerCase()).replace(/\s+/g, ' ').trim().slice(0, 30)} (tabindex=${el.tabIndex})`));
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur?.(); window.scrollTo(0, 0); });
  const stops: Array<{ id: string; name: string; x: number; y: number; h: number; rtl: boolean }> = [];
  for (let i = 0; i < maxStops; i++) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      el.dataset.qanxtOrder = el.dataset.qanxtOrder ?? String(Math.random()).slice(2);
      const r = el.getBoundingClientRect();
      return { id: el.dataset.qanxtOrder, name: (el.getAttribute('aria-label') || el.innerText || el.getAttribute('name') || el.tagName.toLowerCase()).replace(/\s+/g, ' ').trim().slice(0, 30),
        x: r.left + window.scrollX, y: r.top + window.scrollY, h: r.height, rtl: getComputedStyle(el).direction === 'rtl' };
    });
    if (!at || stops.some(s => s.id === at.id)) break;
    stops.push(at);
  }
  if (stops.length < 2 && positive.length === 0) throw new InconclusiveError('Tab reached fewer than two controls, so there was no order to read.');
  const reversed: string[] = [];
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1]!, b = stops[i]!;
    const sameLine = Math.abs(a.y - b.y) < Math.min(a.h, b.h) / 2;
    if (sameLine && !a.rtl && b.x < a.x - 4) reversed.push(`"${a.name}" then "${b.name}"`);
  }
  // One step back on a line is how a row of controls ends and the next begins when the rows are
  // laid out side by side; two or more in a row is a line read backwards.
  const problems: string[] = [];
  if (positive.length > 0) problems.push(`${positive.length} control${positive.length === 1 ? '' : 's'} jump${positive.length === 1 ? 's' : ''} the queue with a positive tabindex: ${positive.slice(0, 4).join(', ')} (F44)`);
  if (reversed.length >= 2) problems.push(`Tab moves right to left across controls drawn side by side: ${reversed.slice(0, 4).join(', ')}`);
  if (problems.length > 0) throw new OracleError(`${problems.join('; and ')}. The order Tab visits controls does not follow the order they are drawn in (WCAG 2.4.3).`);
}
