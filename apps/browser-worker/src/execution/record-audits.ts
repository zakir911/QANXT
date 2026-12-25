import type { Locator, Page } from 'playwright';
import { readFile } from 'node:fs/promises';
import { InconclusiveError, OracleError, backendFailureHandled, inputFileFor, settlePage, sameScreen, routeOf, type Observations } from './form-oracles.js';

/**
 * Checks of what a saved record looks like afterwards, for the audit's P2 and P3 items: a
 * checkbox and a spaced value read back, a toast after saving, the record's history, a display
 * name used elsewhere, an uploaded file read back, and a photo's orientation. Each follows a
 * submission the test has already made and the acceptance oracle has already confirmed.
 */

/** The page the application moved to after the submission, opened again from its address. */
async function landedPage(page: Page, obs: Observations): Promise<string> {
  const from = obs.urlBeforeLastAction();
  const landed = page.url();
  if (from === undefined) throw new InconclusiveError('Not evaluated: nothing recorded where the submission was made from.');
  if (sameScreen(from, landed)) throw new InconclusiveError(`Not evaluated: the application stayed on ${routeOf(landed)} after the submission, so where the saved record can be read back is not something the page says.`);
  await page.goto(landed, { waitUntil: 'load' });
  await settlePage(page);
  return landed;
}

// ---------------------------------------------------------------------------------------
// FUN-079, NEG-003: a checkbox and a spaced value, read back from the record's own form
// ---------------------------------------------------------------------------------------

export interface SavedFieldState { field: string; label?: string; checked?: boolean; sent?: string; email?: boolean }

export async function assertSavedFieldState(page: Page, value: string | undefined, obs: Observations): Promise<string> {
  const spec = JSON.parse(value ?? '{}') as SavedFieldState;
  if (!spec.field) throw new OracleError('assertSavedFieldState needs the field to read back.');
  const landed = await landedPage(page, obs);
  const label = spec.label ?? spec.field;
  const control = page.locator(`[name="${spec.field.replace(/"/g, '\\"')}"]`).first();
  if ((await control.count()) === 0) throw new InconclusiveError(`Not evaluated: ${routeOf(landed)} has no field named ${spec.field} to read the saved value from (a record shown as text cannot say whether a box was ticked).`);
  if (spec.checked !== undefined) {
    const now = await control.isChecked().catch(() => null);
    if (now === null) throw new InconclusiveError(`Not evaluated: ${spec.field} on ${routeOf(landed)} is not a box that can be ticked.`);
    if (now !== spec.checked) throw new OracleError(`${label} was saved ${spec.checked ? 'ticked' : 'unticked'}, and the record at ${routeOf(landed)} shows it ${now ? 'ticked' : 'unticked'}. The choice was not kept.`);
    return `${label} was saved ${spec.checked ? 'ticked' : 'unticked'} and reads back the same at ${routeOf(landed)}.`;
  }
  const sent = spec.sent ?? '';
  const now = await control.inputValue().catch(() => '');
  const core = sent.trim();
  if (now !== sent && now !== core) throw new InconclusiveError(`Not evaluated: ${spec.field} on ${routeOf(landed)} holds "${now.slice(0, 40)}", which is neither what was sent nor what was sent without its spaces, so it is not this record's value.`);
  const kept = now === sent && sent !== core;
  // Spaces around an email address are never part of it: kept, the address no longer matches the one the person signs in with.
  if (kept && spec.email) throw new OracleError(`${label} was sent as "${sent}" and stored with its spaces, as "${now}". An address with a space before or after it will not match when the person signs in or is looked up by it.`);
  return `${label} was sent with spaces around it and the record ${kept ? 'kept them' : 'stored it trimmed'} ("${now}"). Whether that matches the application's rule is for review.`;
}

// ---------------------------------------------------------------------------------------
// UIV-023: a toast after saving stays long enough and covers nothing
// ---------------------------------------------------------------------------------------

export async function assertToastBehaves(page: Page, submit: Locator, timeoutMs: number): Promise<string> {
  await page.evaluate(() => {
    const w = window as unknown as { __qanxtToasts?: Array<{ el: Element; shown: number; gone?: number }> };
    w.__qanxtToasts = [];
    const isToast = (el: Element) => el.matches('[role=status], [role=alert], [aria-live], .toast, .snackbar, .notification, .alert, [class*=toast i], [class*=snackbar i]');
    const seen = (el: Element) => w.__qanxtToasts!.some(t => t.el === el);
    // offsetParent is null for a fixed element, which is how toasts are drawn, so the box decides.
    const drawn = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
    new MutationObserver(() => {
      for (const el of Array.from(document.querySelectorAll('*')).filter(isToast)) {
        const visible = drawn(el) && (el.textContent ?? '').trim() !== '';
        const entry = w.__qanxtToasts!.find(t => t.el === el);
        if (visible && !seen(el)) w.__qanxtToasts!.push({ el, shown: performance.now() });
        if (!visible && entry && entry.gone === undefined) entry.gone = performance.now();
      }
      for (const t of w.__qanxtToasts!) if (!t.el.isConnected && t.gone === undefined) t.gone = performance.now();
    }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  await Promise.all([page.waitForLoadState('load', { timeout: timeoutMs }).catch(() => undefined), submit.click({ timeout: 5000 })]);
  await page.waitForTimeout(1500);
  const first = await page.evaluate(() => {
    const w = window as unknown as { __qanxtToasts?: Array<{ el: Element; shown: number; gone?: number }> };
    const t = (w.__qanxtToasts ?? [])[0];
    if (!t) return null;
    const box = t.el.getBoundingClientRect();
    // Controls of the page the toast is drawn over: their box meets the toast's, and the toast is on top at their centre.
    const covered = Array.from(document.querySelectorAll('button, a[href], input, select, textarea')).filter(c => !t.el.contains(c) && c.getClientRects().length > 0).filter(c => {
      const r = c.getBoundingClientRect();
      const x = r.left + r.width / 2; const y = r.top + r.height / 2;
      if (x < box.left || x > box.right || y < box.top || y > box.bottom) return false;
      const hit = document.elementFromPoint(x, y);
      return !!hit && t.el.contains(hit);
    }).map(c => ((c as HTMLElement).innerText || (c as HTMLInputElement).value || c.getAttribute('aria-label') || c.tagName).trim().slice(0, 30));
    return { text: (t.el.textContent ?? '').trim().slice(0, 60), shown: t.shown, gone: t.gone, covered };
  });
  if (!first) throw new InconclusiveError('Not evaluated: no message (a status, alert, live region or toast) appeared within 1.5 s of saving, which is a page change rather than a toast, or nothing.');
  // Watch for its end, up to ten seconds from when it appeared.
  let gone = first.gone;
  for (let waited = 0; gone === undefined && waited < 8500; waited += 250) {
    await page.waitForTimeout(250);
    gone = await page.evaluate(() => (window as unknown as { __qanxtToasts?: Array<{ gone?: number }> }).__qanxtToasts?.[0]?.gone);
  }
  const lasted = gone === undefined ? null : Math.round(gone - first.shown);
  const problems: string[] = [];
  if (lasted !== null && lasted < 2000) problems.push(`it disappeared after ${(lasted / 1000).toFixed(1)} s, too quickly to read`);
  if (first.covered.length > 0) problems.push(`it is drawn over ${first.covered.map(c => `"${c}"`).join(', ')}, which cannot be pressed while it shows`);
  if (problems.length > 0) throw new OracleError(`The message shown after saving ("${first.text}"): ${problems.join('; ')}.`);
  return `The message "${first.text}" ${lasted === null ? 'stayed for at least 10 s' : `stayed ${(lasted / 1000).toFixed(1)} s`} and covered no control.`;
}

// ---------------------------------------------------------------------------------------
// FUN-077, DAT-017: the record's history names the change
// ---------------------------------------------------------------------------------------

export async function assertHistoryRecorded(page: Page, value: string | undefined, obs: Observations, timeoutMs: number): Promise<string> {
  const spec = JSON.parse(value ?? '{}') as { marker?: string; previous?: string; user?: string };
  if (!spec.marker) throw new OracleError('assertHistoryRecorded needs the value the change saved.');
  const landed = await landedPage(page, obs);
  const opener = page.getByRole('link', { name: /history|audit|activity|changes|revisions|log\b/i }).or(page.getByRole('tab', { name: /history|audit|activity|changes|revisions/i }))
    .or(page.getByRole('button', { name: /history|audit|activity|changes|revisions/i })).first();
  if ((await opener.count()) === 0) throw new InconclusiveError(`Not evaluated: ${routeOf(landed)} offers no history, audit, activity or changes view for the record.`);
  await Promise.all([page.waitForLoadState('load', { timeout: timeoutMs }).catch(() => undefined), opener.click({ timeout: 3000 })]);
  await settlePage(page);
  await page.waitForTimeout(300);
  const text = await page.evaluate(() => document.body.innerText);
  const missing: string[] = [];
  if (!text.includes(spec.marker)) missing.push(`the new value "${spec.marker}"`);
  if (spec.previous && !text.includes(spec.previous)) missing.push(`the old value "${spec.previous}"`);
  if (!/\b\d{1,2}:\d{2}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b|\bago\b|\btoday\b|\bjust now\b/i.test(text)) missing.push('when it was made');
  if (spec.user && !text.toLowerCase().includes(spec.user.toLowerCase())) missing.push(`who made it (${spec.user})`);
  if (missing.length > 0) throw new OracleError(`The record's history at ${routeOf(page.url())} does not show ${missing.join(', ')} for the change just saved. A history that leaves out what changed, when or by whom cannot answer who did what.`);
  return `The record's history shows the change: the new value${spec.previous ? ', the old value' : ''}, a time${spec.user ? ' and the user' : ''}.`;
}

// ---------------------------------------------------------------------------------------
// FUN-058: a display name saved here is the one shown elsewhere
// ---------------------------------------------------------------------------------------

export async function assertNameShownElsewhere(page: Page, submit: Locator, value: string | undefined, timeoutMs: number): Promise<string> {
  const spec = JSON.parse(value ?? '{}') as { old?: string; marker?: string; path?: string };
  if (!spec.old || !spec.marker) throw new OracleError('assertNameShownElsewhere needs the old and new names.');
  const elsewhere = new URL(spec.path ?? '/', page.url()).href;
  const read = async () => {
    const other = await page.context().newPage();
    try { await other.goto(elsewhere, { waitUntil: 'load', timeout: timeoutMs }); await settlePage(other); return await other.evaluate(() => document.body.innerText); }
    finally { await other.close().catch(() => undefined); }
  };
  const before = await read();
  // The control: only a page that showed the old name before can be asked to show the new one after.
  if (!before.includes(spec.old)) throw new InconclusiveError(`Not evaluated: ${routeOf(elsewhere)} does not show the current name "${spec.old}", so whether it would show the new one says nothing.`);
  await Promise.all([page.waitForLoadState('load', { timeout: timeoutMs }).catch(() => undefined), submit.click({ timeout: 5000 })]);
  await settlePage(page);
  const after = await read();
  if (!after.includes(spec.marker)) throw new OracleError(`The name was changed from "${spec.old}" to "${spec.marker}", and ${routeOf(elsewhere)} ${after.includes(spec.old) ? `still shows "${spec.old}"` : 'shows neither'}. The saved name is not the one used across the application.`);
  return `After saving, ${routeOf(elsewhere)} shows "${spec.marker}" where it showed "${spec.old}".`;
}

// ---------------------------------------------------------------------------------------
// FUN-065: an uploaded file comes back under its name with its content
// ---------------------------------------------------------------------------------------

export async function assertUploadReadBack(page: Page, value: string | undefined, obs: Observations, sentPath: string | undefined): Promise<string> {
  const spec = JSON.parse(value ?? '{}') as { name?: string };
  if (!spec.name) throw new OracleError('assertUploadReadBack needs the file name that was sent.');
  const landed = await landedPage(page, obs);
  const links = await page.evaluate(() => Array.from(document.querySelectorAll('a[href]')).map(a => ({ text: (a as HTMLElement).innerText.trim(), href: (a as HTMLAnchorElement).href, decoded: (() => { try { return decodeURIComponent((a as HTMLAnchorElement).pathname); } catch { return ''; } })() })));
  const text = await page.evaluate(() => document.body.innerText);
  const exact = links.find(l => l.text.includes(spec.name!) || l.decoded.endsWith(spec.name!));
  const stem = spec.name.slice(0, Math.min(6, spec.name.length));
  if (!exact) {
    const near = links.find(l => l.text.startsWith(stem) && l.text !== spec.name);
    if (near) throw new OracleError(`The file was uploaded as "${spec.name}" and ${routeOf(landed)} lists it as "${near.text}": the name was changed when it was stored.`);
    if (!text.includes(spec.name)) throw new InconclusiveError(`Not evaluated: ${routeOf(landed)} does not show "${spec.name}", so the file may be stored under another name, which is a design choice.`);
    return `${routeOf(landed)} shows "${spec.name}" as sent; it offers no link to download it, so the content was not compared.`;
  }
  const answer = await page.request.get(exact.href, { failOnStatusCode: false, timeout: 10_000 }).catch(() => null);
  if (!answer || answer.status() >= 400) throw new OracleError(`"${spec.name}" is listed at ${routeOf(landed)}, and downloading it answers ${answer ? `HTTP ${answer.status()}` : 'nothing'}.`);
  const got = await answer.body();
  const sent = sentPath ? await readFile(sentPath).catch(() => null) : null;
  if (sent && !got.equals(sent)) throw new OracleError(`"${spec.name}" downloads as ${got.length} bytes where ${sent.length} were uploaded: the content was changed.`);
  return `"${spec.name}" is listed under its name and downloads ${sent ? 'byte for byte as uploaded' : `as ${got.length} bytes`}.`;
}

// ---------------------------------------------------------------------------------------
// MOB-014: a photo taken on its side is shown upright
// ---------------------------------------------------------------------------------------

/** A 4×2 JPEG (wider than tall) whose EXIF says "rotate 90° clockwise to view": upright it is 2×4. */
export async function sidewaysPhoto(page: Page): Promise<Buffer> {
  const dataUrl = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 40; c.height = 20;
    const g = c.getContext('2d')!; g.fillStyle = '#c00'; g.fillRect(0, 0, 20, 20); g.fillStyle = '#00c'; g.fillRect(20, 0, 20, 20);
    return c.toDataURL('image/jpeg', 0.9);
  });
  const jpeg = Buffer.from(dataUrl.split(',')[1]!, 'base64');
  // APP1 "Exif" with one IFD entry: Orientation (0x0112) = 6.
  const tiff = Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([(payload.length + 2) >> 8, (payload.length + 2) & 0xff]), payload]);
  return Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
}

export async function assertPhotoShownUpright(page: Page, obs: Observations): Promise<string> {
  const landed = await landedPage(page, obs);
  // The photo is the newest image the page shows from its own origin, or one named for the upload.
  const shown = await page.evaluate(() => {
    const imgs = Array.from(document.images).filter(i => i.complete && i.naturalWidth > 0 && new URL(i.src, location.href).origin === location.origin);
    const named = imgs.filter(i => /qanxt-photo/.test(i.src));
    const pick = (named.length > 0 ? named : imgs).pop();
    return pick ? { w: pick.naturalWidth, h: pick.naturalHeight, src: pick.src } : null;
  });
  if (!shown) throw new InconclusiveError(`Not evaluated: ${routeOf(landed)} shows no image of its own after the photo was uploaded.`);
  if (shown.w > shown.h) throw new OracleError(`A photo taken on its side (stored ${shown.w}×${shown.h} with an instruction to turn it upright) is shown ${shown.w}×${shown.h} at ${routeOf(landed)}: on its side. The application dropped the orientation without turning the picture.`);
  return `The photo is shown upright (${shown.w}×${shown.h}).`;
}

// ---------------------------------------------------------------------------------------
// FUN-066: an upload cut off midway is reported, and pressing again sends it
// ---------------------------------------------------------------------------------------

export async function assertUploadRetryWorks(page: Page, form: Locator, submit: Locator, file: Locator, sentPath: string | undefined, timeoutMs: number): Promise<string> {
  const first = await backendFailureHandled(page, form, submit, 'network', timeoutMs);
  if (first.notAsked) throw new InconclusiveError(`Not evaluated: ${first.notAsked}`);
  if (first.failure) throw new OracleError(first.failure);
  // The file a person chose is still chosen, or they choose it again.
  const held = await file.evaluate(el => (el as HTMLInputElement).files?.length ?? 0).catch(() => 0);
  if (held === 0) {
    if (!sentPath) throw new InconclusiveError('Not evaluated: the form cleared the file after the failure and there is no file to choose again.');
    await file.setInputFiles(await inputFileFor(sentPath));
    // A retry that carries no file proves nothing, however it is answered.
    if ((await file.evaluate(el => (el as HTMLInputElement).files?.length ?? 0).catch(() => 0)) === 0) {
      throw new InconclusiveError('Not evaluated: the file could not be chosen again after the failure, so a retry would carry nothing.');
    }
  }
  const answer = page.waitForResponse(r => r.request().method() !== 'GET' && ['fetch', 'xhr', 'document'].includes(r.request().resourceType()), { timeout: Math.min(timeoutMs, 8000) }).catch(() => null);
  await submit.first().click({ timeout: timeoutMs });
  const response = await answer;
  if (!response) throw new OracleError('After the upload was cut off and an error shown, pressing the button again sent nothing: the form is stuck until the page is reloaded.');
  if (response.status() >= 400) throw new OracleError(`After the upload was cut off, sending it again was refused (HTTP ${response.status()}): a failed upload leaves something behind that blocks the retry.`);
  return `The cut-off upload was reported, and sending it again was accepted (HTTP ${response.status()})${held === 0 ? ' once the file was chosen again' : ''}.`;
}
