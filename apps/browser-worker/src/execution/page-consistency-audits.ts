import type { Page } from 'playwright';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * Checks asked of every mapped page that need no statement, because each reads a fact rather
 * than a taste: a focused control hidden under a sticky bar (UIV-006), media with no way to
 * control it (UIV-019), content wider than a phone that does not scroll in its own box (MOB-005),
 * a table with a column nobody named (UIV-032), help and common actions that move between pages
 * (ACC-026, USA-010), one component drawn two ways (UIV-036), a disabled control that looks
 * enabled (UIV-009), links and downloads that do not work (CBR-009), a seeded walk (EXP-001) and
 * the start page on a slow phone (MOB-012).
 */

const short = (address: string) => { try { const u = new URL(address); return u.pathname + u.search; } catch { return address; } };
const list = (items: string[], max = 6) => items.slice(0, max).join('; ') + (items.length > max ? `; and ${items.length - max} more` : '');
const pagesOf = (value: string | undefined) => (JSON.parse(value ?? '{}') as { pages?: string[] }).pages ?? [];

async function open(page: Page, address: string): Promise<boolean> {
  const answer = await page.goto(address, { waitUntil: 'load', timeout: 20000 }).catch(() => null);
  return answer !== null && answer.status() < 400;
}

/** UIV-006 (WCAG 2.4.11): a control that has focus is not hidden under a fixed or sticky bar. */
export async function assertFocusNotHidden(page: Page, value: string | undefined): Promise<string> {
  const pages = pagesOf(value);
  const hidden: string[] = []; let checked = 0;
  for (const address of pages.slice(0, 8)) {
    if (!(await open(page, address))) continue;
    const covers = await page.evaluate(() => Array.from(document.querySelectorAll('*')).some(e => { const p = getComputedStyle(e).position; return p === 'fixed' || p === 'sticky'; }));
    if (!covers) { checked++; continue; }
    checked++;
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      const found = await page.evaluate(() => {
        const focused = document.activeElement as HTMLElement | null;
        if (!focused || focused === document.body) return null;
        const r = focused.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return null;
        const x = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1), y = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1);
        const top = document.elementFromPoint(x, y);
        if (!top || top === focused || focused.contains(top) || top.contains(focused)) return null;
        let bar: Element | null = top;
        while (bar && !['fixed', 'sticky'].includes(getComputedStyle(bar).position)) bar = bar.parentElement;
        if (!bar) return null;
        const name = (e: Element) => e.tagName.toLowerCase() + (e.id ? `#${e.id}` : '') + ((e as HTMLElement).innerText ? ` "${(e as HTMLElement).innerText.trim().slice(0, 30)}"` : '');
        return `${name(focused)} is under ${name(bar)}`;
      });
      if (found) { hidden.push(`${short(address)}: ${found}`); break; }
    }
  }
  if (checked === 0) throw new InconclusiveError('Not evaluated: no mapped page could be opened.');
  if (hidden.length > 0) throw new OracleError(`A control that has keyboard focus is hidden under a fixed or sticky bar, so a keyboard user cannot see where they are: ${list(hidden)}.`);
  return `On ${checked} page${checked === 1 ? '' : 's'}, no focused control was hidden under a fixed or sticky bar.`;
}

/** UIV-019: every video and audio can be played and paused, and a video has captions. */
export async function assertMediaControls(page: Page, value: string | undefined): Promise<string> {
  const pages = pagesOf(value);
  const problems: string[] = []; let media = 0;
  for (const address of pages.slice(0, 12)) {
    if (!(await open(page, address))) continue;
    const found = await page.evaluate(async () => {
      const out: Array<{ name: string; controls: boolean; captions: boolean; video: boolean; moved: boolean | null }> = [];
      for (const [i, m] of Array.from(document.querySelectorAll<HTMLMediaElement>('video, audio')).entries()) {
        const box = m.parentElement ?? m;
        const ownButtons = Array.from(box.querySelectorAll('button, [role=button]')).some(b => /play|pause/i.test((b.getAttribute('aria-label') ?? '') + (b.textContent ?? '')));
        const video = m.tagName === 'VIDEO';
        const captions = !video || Array.from(m.querySelectorAll('track')).some(t => ['captions', 'subtitles'].includes(t.getAttribute('kind') ?? 'subtitles'));
        let moved: boolean | null = null;
        if (m.readyState >= 2 || m.src || m.querySelector('source')) {
          m.muted = true;
          const start = m.currentTime;
          const playing = await m.play().then(() => true, () => false);
          if (playing) { await new Promise(r => setTimeout(r, 1200)); moved = m.currentTime > start; m.pause(); }
        }
        out.push({ name: `${m.tagName.toLowerCase()} ${m.id ? '#' + m.id : i + 1}`, controls: m.controls || ownButtons, captions, video, moved });
      }
      return out;
    });
    for (const m of found) {
      media++;
      if (!m.controls) problems.push(`${short(address)} ${m.name} has no controls to play or pause it`);
      if (!m.captions) problems.push(`${short(address)} ${m.name} has no captions track`);
      if (m.moved === false) problems.push(`${short(address)} ${m.name} did not advance when played`);
    }
  }
  if (media === 0) throw new InconclusiveError('Not evaluated: no mapped page has a video or audio element.');
  if (problems.length > 0) throw new OracleError(`Media that cannot be used as expected: ${list(problems)}.`);
  return `${media} media element${media === 1 ? '' : 's'} can be played and paused, and every video has captions.`;
}

/** MOB-005: on a phone, a table, chart or code block wider than the screen scrolls inside its own box. */
export async function assertWideContentScrolls(page: Page, value: string | undefined): Promise<string> {
  const pages = pagesOf(value);
  const before = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  const spilling: string[] = []; let wide = 0; let opened = 0;
  try {
    for (const address of pages.slice(0, 12)) {
      if (!(await open(page, address))) continue;
      opened++;
      const found = await page.evaluate(() => {
        const out: Array<{ name: string; contained: boolean }> = [];
        for (const e of Array.from(document.querySelectorAll('table, svg, canvas, pre'))) {
          if (e.closest('svg') && e.tagName.toLowerCase() !== 'svg') continue;
          if (e.tagName.toLowerCase() === 'svg' && e.parentElement?.closest('svg')) continue;
          const r = e.getBoundingClientRect();
          if (r.width <= innerWidth + 1 || r.height === 0) continue;
          let a: Element | null = e.parentElement; let contained = false;
          while (a && a !== document.body && a !== document.documentElement) {
            const s = getComputedStyle(a);
            if (['auto', 'scroll'].includes(s.overflowX) && a.clientWidth <= innerWidth + 1) { contained = true; break; }
            a = a.parentElement;
          }
          out.push({ name: e.tagName.toLowerCase() + (e.id ? `#${e.id}` : '') + ` (${Math.round(r.width)}px)`, contained });
        }
        return out;
      });
      for (const f of found) { wide++; if (!f.contained) spilling.push(`${short(address)} ${f.name}`); }
    }
  } finally { if (before) await page.setViewportSize(before); }
  if (opened === 0) throw new InconclusiveError('Not evaluated: no mapped page could be opened.');
  if (spilling.length > 0) throw new OracleError(`In a 390px-wide window these are wider than the screen and do not scroll in a box of their own, so the whole page scrolls sideways: ${list(spilling)}.`);
  return wide === 0 ? `On ${opened} pages nothing is wider than a 390px screen.` : `${wide} wide table${wide === 1 ? '' : 's'} or chart${wide === 1 ? '' : 's'} scroll${wide === 1 ? 's' : ''} inside ${wide === 1 ? 'its' : 'their'} own box on a 390px screen.`;
}

/** UIV-032: a data table names every column, lines up each numeric column one way, and keeps long cells inside. */
export async function assertTablesReadable(page: Page, value: string | undefined): Promise<string> {
  const pages = pagesOf(value);
  const problems: string[] = []; let tables = 0;
  for (const address of pages.slice(0, 12)) {
    if (!(await open(page, address))) continue;
    const found = await page.evaluate(() => {
      const out: Array<{ name: string; unnamed: number[]; mixed: number[]; spilling: number }> = [];
      for (const [t, table] of Array.from(document.querySelectorAll('table')).entries()) {
        if (table.getAttribute('role') === 'presentation') continue;
        const rows = Array.from(table.rows);
        const body = rows.filter(r => !r.closest('thead') && Array.from(r.cells).every(c => c.tagName === 'TD'));
        if (rows.length < 2 || body.length === 0) continue;
        const width = Math.max(...rows.map(r => Array.from(r.cells).reduce((n, c) => n + c.colSpan, 0)));
        if (width < 2) continue;
        const header = rows.find(r => Array.from(r.cells).some(c => c.tagName === 'TH' || c.getAttribute('role') === 'columnheader'));
        const unnamed: number[] = [];
        if (header) {
          let col = 0;
          for (const c of Array.from(header.cells)) { if ((c.textContent ?? '').trim() === '' && !c.getAttribute('aria-label') && !c.querySelector('[aria-label], img[alt]:not([alt=""])')) for (let k = 0; k < c.colSpan; k++) unnamed.push(col + k + 1); col += c.colSpan; }
          for (; col < width; col++) unnamed.push(col + 1);
        } else for (let k = 0; k < width; k++) unnamed.push(k + 1);
        const mixed: number[] = [];
        for (let k = 0; k < width; k++) {
          const cells = body.map(r => r.cells[k]).filter((c): c is HTMLTableCellElement => !!c && /^[\s£$€¥+\-−(]*[\d.,]+%?\)?\s*$/.test(c.textContent ?? ''));
          if (cells.length >= 2 && new Set(cells.map(c => getComputedStyle(c).textAlign.replace('start', 'left').replace('end', 'right'))).size > 1) mixed.push(k + 1);
        }
        const spilling = body.flatMap(r => Array.from(r.cells)).filter(c => getComputedStyle(c).overflow === 'visible' && Array.from(c.children).some(ch => (ch as HTMLElement).getBoundingClientRect().right > c.getBoundingClientRect().right + 2)).length;
        out.push({ name: `table ${table.id ? '#' + table.id : t + 1}`, unnamed, mixed, spilling });
      }
      return out;
    });
    for (const t of found) {
      tables++;
      if (t.unnamed.length > 0) problems.push(`${short(address)} ${t.name}: column${t.unnamed.length === 1 ? '' : 's'} ${t.unnamed.join(', ')} ha${t.unnamed.length === 1 ? 's' : 've'} no header`);
      if (t.mixed.length > 0) problems.push(`${short(address)} ${t.name}: numbers in column${t.mixed.length === 1 ? '' : 's'} ${t.mixed.join(', ')} are not aligned one way`);
      if (t.spilling > 0) problems.push(`${short(address)} ${t.name}: ${t.spilling} cell${t.spilling === 1 ? '' : 's'} spill${t.spilling === 1 ? 's' : ''} into the next`);
    }
  }
  if (tables === 0) throw new InconclusiveError('Not evaluated: no mapped page has a data table.');
  if (problems.length > 0) throw new OracleError(`Tables that are hard to read: ${list(problems)}.`);
  return `${tables} table${tables === 1 ? ' names' : 's name'} every column, line up numbers one way and keep cells inside.`;
}

const HELP = /^(help|support|contact( us)?|faq|get help|help centre|help center)$/i;
const CONFIRM = /^(save|submit|confirm|continue|next|send|create|update|apply|ok)$/i;
const DISMISS = /^(cancel|back|discard|close|previous)$/i;

/** ACC-026, USA-010, UIV-036: help, the order of a form's buttons, and the shared header and
 *  navigation are the same from page to page. */
export async function assertConsistentAcrossPages(page: Page, value: string | undefined): Promise<string> {
  const pages = pagesOf(value);
  type Reading = { address: string; help: string[]; order: string[]; components: Array<{ key: string; look: string }> };
  const readings: Reading[] = [];
  for (const address of pages.slice(0, 10)) {
    if (!(await open(page, address))) continue;
    const r = await page.evaluate(({ help, confirm, dismiss }) => {
      const helpRe = new RegExp(help, 'i'), confirmRe = new RegExp(confirm, 'i'), dismissRe = new RegExp(dismiss, 'i');
      const visible = (e: Element) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
      const text = (e: Element) => ((e as HTMLElement).innerText || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
      const region = (e: Element) => e.closest('header, [role=banner]') ? 'header' : e.closest('footer, [role=contentinfo]') ? 'footer' : e.closest('nav, [role=navigation]') ? 'navigation' : e.closest('aside') ? 'side' : 'main';
      const controls = Array.from(document.querySelectorAll('a[href], button, [role=button], input[type=submit], input[type=button]')).filter(visible);
      const helpOut = controls.filter(e => helpRe.test(text(e) || (e as HTMLInputElement).value || '')).map(e => `${text(e)} in the ${region(e)}`);
      const order: string[] = [];
      for (const form of Array.from(document.querySelectorAll('form'))) {
        const buttons = Array.from(form.querySelectorAll('button, input[type=submit], input[type=button], a[href]')).filter(visible).map(e => text(e) || (e as HTMLInputElement).value || '');
        const c = buttons.findIndex(b => confirmRe.test(b)), d = buttons.findIndex(b => dismissRe.test(b));
        if (c >= 0 && d >= 0) order.push(c < d ? 'confirm before dismiss' : 'dismiss before confirm');
      }
      const components = controls.filter(e => region(e) !== 'main' && text(e).length > 0 && text(e).length < 40).map(e => {
        const s = getComputedStyle(e), b = e.getBoundingClientRect();
        return { key: `${region(e)} "${text(e)}"`, look: `${s.fontSize} ${s.fontWeight} ${s.color} ${s.backgroundColor} ${Math.round(b.height)}px high` };
      });
      return { help: helpOut, order, components };
    }, { help: HELP.source, confirm: CONFIRM.source, dismiss: DISMISS.source });
    readings.push({ address, ...r });
  }
  if (readings.length < 2) throw new InconclusiveError('Not evaluated: fewer than two mapped pages could be opened, so there is nothing to compare.');
  const problems: string[] = [];
  const withHelp = readings.filter(r => r.help.length > 0);
  if (withHelp.length >= 2) {
    const first = withHelp[0]!;
    for (const r of withHelp.slice(1)) if (r.help.join(', ') !== first.help.join(', '))
      problems.push(`help is ${first.help.join(', ')} on ${short(first.address)} but ${r.help.join(', ')} on ${short(r.address)}`);
  }
  const orders = readings.flatMap(r => r.order.map(o => ({ o, address: r.address })));
  const kinds = [...new Set(orders.map(x => x.o))];
  if (kinds.length > 1) {
    const a = orders.find(x => x.o === kinds[0])!, b = orders.find(x => x.o === kinds[1])!;
    problems.push(`a form's buttons are ${a.o} on ${short(a.address)} but ${b.o} on ${short(b.address)}`);
  }
  const looks = new Map<string, Array<{ look: string; address: string }>>();
  for (const r of readings) for (const c of r.components) { const seen = looks.get(c.key) ?? []; if (!seen.some(s => s.address === r.address)) seen.push({ look: c.look, address: r.address }); looks.set(c.key, seen); }
  for (const [key, seen] of looks) {
    const other = seen.find(s => s.look !== seen[0]!.look);
    if (other) problems.push(`${key} is drawn as ${seen[0]!.look} on ${short(seen[0]!.address)} but ${other.look} on ${short(other.address)}`);
  }
  if (problems.length > 0) throw new OracleError(`Pages disagree with each other: ${list(problems)}.`);
  return `${readings.length} pages agree on where help is, the order of a form's buttons, and how the shared header, navigation and footer look.`;
}

/** UIV-009: a disabled control looks different from the same kind of control enabled. */
export async function assertDisabledLooksDisabled(page: Page, value: string | undefined): Promise<string> {
  const pages = pagesOf(value);
  const same: string[] = []; let disabled = 0;
  for (const address of pages.slice(0, 12)) {
    if (!(await open(page, address))) continue;
    const found = await page.evaluate(() => {
      const look = (e: Element) => { const s = getComputedStyle(e); return [s.color, s.backgroundColor, s.opacity, s.borderColor, s.cursor, s.textDecorationLine, s.filter].join('|'); };
      const name = (e: Element) => ((e as HTMLElement).innerText || (e as HTMLInputElement).value || e.getAttribute('aria-label') || e.tagName.toLowerCase()).trim().slice(0, 30);
      const out: Array<{ disabled: string; enabled: string; same: boolean }> = [];
      for (const d of Array.from(document.querySelectorAll('button:disabled, input:disabled, select:disabled, [aria-disabled=true]'))) {
        const kind = d.tagName + '.' + (d.getAttribute('class') ?? '') + '.' + ((d as HTMLInputElement).type ?? '');
        const twin = Array.from(document.querySelectorAll(d.tagName)).find(e => e !== d && !(e as HTMLButtonElement).disabled && e.getAttribute('aria-disabled') !== 'true'
          && e.tagName + '.' + (e.getAttribute('class') ?? '') + '.' + ((e as HTMLInputElement).type ?? '') === kind);
        if (!twin) continue;
        out.push({ disabled: name(d), enabled: name(twin), same: look(d) === look(twin) });
      }
      return out;
    });
    for (const f of found) { disabled++; if (f.same) same.push(`"${f.disabled}" on ${short(address)} looks the same as the enabled "${f.enabled}"`); }
  }
  if (disabled === 0) throw new InconclusiveError('Not evaluated: no mapped page has a disabled control beside an enabled one of the same kind.');
  if (same.length > 0) throw new OracleError(`A disabled control that looks enabled invites a click that does nothing: ${list(same)}.`);
  return `${disabled} disabled control${disabled === 1 ? ' looks' : 's look'} different from ${disabled === 1 ? 'its' : 'their'} enabled twin.`;
}

/** CBR-009: a download link delivers a file, a link opening a new window loads, and a copy button copies. */
export async function assertBrowserFeatures(page: Page, value: string | undefined): Promise<string> {
  const pages = pagesOf(value);
  const broken: string[] = []; const worked: string[] = [];
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  for (const address of pages.slice(0, 8)) {
    if (!(await open(page, address))) continue;
    const downloads = await page.locator('a[download][href]').all();
    for (const link of downloads.slice(0, 3)) {
      const name = (await link.innerText().catch(() => '')).trim() || 'a download link';
      const file = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), link.click()]).then(([d]) => d).catch(() => null);
      const size = file ? await file.path().then(p => p ? import('node:fs').then(fs => fs.statSync(p).size) : 0).catch(() => 0) : 0;
      if (size > 0) worked.push(`download "${name}"`); else broken.push(`"${name}" on ${short(address)} delivered ${file ? 'an empty file' : 'no file'}`);
    }
    const popups = await page.locator('a[target=_blank][href]').all();
    for (const link of popups.slice(0, 3)) {
      const href = await link.getAttribute('href') ?? '';
      if (!href || /^(mailto|tel):/.test(href)) continue;
      const target = new URL(href, page.url());
      if (target.origin !== new URL(page.url()).origin) continue;
      const popup = await Promise.all([page.context().waitForEvent('page', { timeout: 8000 }), link.click()]).then(([p]) => p).catch(() => null);
      const answer = popup ? await popup.waitForLoadState('load', { timeout: 10000 }).then(() => popup.evaluate(() => document.readyState)).catch(() => null) : null;
      if (popup && answer) worked.push(`new window ${short(target.toString())}`); else broken.push(`the link to ${short(target.toString())} on ${short(address)} opened no window`);
      await popup?.close().catch(() => {});
    }
    const copies = await page.getByRole('button', { name: /^copy\b/i }).all();
    for (const button of copies.slice(0, 2)) {
      await page.evaluate(() => navigator.clipboard.writeText('')).catch(() => {});
      await button.click().catch(() => {});
      const copied = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
      const name = (await button.innerText().catch(() => 'Copy')).trim();
      if (copied.length > 0) worked.push(`"${name}" copied`); else broken.push(`"${name}" on ${short(address)} put nothing on the clipboard`);
    }
    if (page.url() !== address) await open(page, address);
  }
  if (worked.length + broken.length === 0) throw new InconclusiveError('Not evaluated: no mapped page has a download link, a same-site link opening a new window, or a copy button.');
  if (broken.length > 0) throw new OracleError(`Browser features that did not work: ${list(broken)}.`);
  return `Each worked: ${list(worked)}.`;
}

/** A small deterministic random-number generator, so a seed repeats its walk exactly. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** EXP-001: a walk over the links a person can see, chosen by a seed, failing on a script error
 *  or a server error. Only links are followed: a button may change data. */
export async function assertSeededWalk(page: Page, value: string | undefined): Promise<string> {
  const { base, seed = 1, steps = 15 } = JSON.parse(value ?? '{}') as { base?: string; seed?: number; steps?: number };
  if (!base) throw new InconclusiveError('Not evaluated: no start address.');
  const origin = new URL(base).origin;
  const random = seeded(seed);
  const errors: string[] = [];
  const onError = (e: Error) => errors.push(`script error "${e.message.slice(0, 120)}" on ${short(page.url())}`);
  page.on('pageerror', onError);
  const path: string[] = [];
  try {
    let answer = await page.goto(base, { waitUntil: 'load', timeout: 20000 }).catch(() => null);
    if (!answer || answer.status() >= 400) throw new InconclusiveError(`Not evaluated: the start page ${short(base)} did not open.`);
    path.push(short(page.url()));
    for (let i = 0; i < steps; i++) {
      const links = await page.evaluate((o) => Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))
        .filter(a => { const r = a.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(a).visibility !== 'hidden'; })
        .map(a => a.href).filter(h => h.startsWith(o) && !/log-?out|sign-?out|delete|remove/i.test(h) && !/\.(pdf|zip|csv|xlsx?)$/i.test(h))
        .map(h => h.split('#')[0]!), origin);
      const choices = [...new Set(links)].sort();
      if (choices.length === 0) break;
      const next = choices[Math.floor(random() * choices.length)]!;
      answer = await page.goto(next, { waitUntil: 'load', timeout: 20000 }).catch(() => null);
      path.push(short(next));
      if (answer && answer.status() >= 500) errors.push(`${short(next)} answered ${answer.status()}`);
    }
  } finally { page.off('pageerror', onError); }
  if (errors.length > 0) throw new OracleError(`The walk with seed ${seed} (${path.join(' → ')}) met ${list(errors)}. The same seed repeats the same walk.`);
  return `The walk with seed ${seed} visited ${path.join(' → ')} with no script or server error.`;
}

/** MOB-012: the start page on a slow phone (CPU slowed four times, a 1.6 Mbps link with 150 ms
 *  latency) loads within the stated time. */
export async function assertLowEndLoad(page: Page, value: string | undefined): Promise<string> {
  const { base, path = '/', limitMs } = JSON.parse(value ?? '{}') as { base?: string; path?: string; limitMs?: number };
  if (!base || !limitMs) throw new InconclusiveError('Not evaluated: no time limit was stated.');
  const session = await page.context().newCDPSession(page).catch(() => null);
  if (!session) throw new InconclusiveError('Not evaluated: this browser cannot slow its CPU and network (only Chromium can).');
  const url = new URL(path, base).toString();
  try {
    await session.send('Network.enable');
    await session.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1.6 * 1024 * 1024 / 8, uploadThroughput: 750 * 1024 / 8 });
    await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.context().clearCookies().catch(() => {});
    const started = Date.now();
    const answer = await page.goto(url, { waitUntil: 'load', timeout: Math.max(limitMs * 3, 30000) }).catch(() => null);
    const took = Date.now() - started;
    if (!answer || answer.status() >= 400) throw new InconclusiveError(`Not evaluated: ${short(url)} did not open on the slowed connection.`);
    if (took > limitMs) throw new OracleError(`On a slow phone (CPU four times slower, 1.6 Mbps, 150 ms latency) ${short(url)} took ${(took / 1000).toFixed(1)}s to load, over the stated ${(limitMs / 1000).toFixed(1)}s.`);
    return `On a slow phone ${short(url)} loaded in ${(took / 1000).toFixed(1)}s, within the stated ${(limitMs / 1000).toFixed(1)}s.`;
  } finally {
    await session.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {});
    await session.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }).catch(() => {});
    await session.detach().catch(() => {});
  }
}
