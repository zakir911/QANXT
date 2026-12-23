/**
 * Money a form sends that the server should have decided, and money it keeps less exactly
 * than it was given.
 *
 * - SEC-014: a hidden field carrying a price, total, fee or discount. The person never types
 *   it, so the server has every reason to work it out itself; an application that takes it
 *   from the request lets anyone set their own price. The form is submitted once as the page
 *   gives it (the control), and once with that field changed to a penny. A finding needs the
 *   penny to come back on the screen the submission leads to, where the control's did not.
 * - SEC-015: an amount typed with pence, read back without them. The form is submitted with
 *   12.34 in the amount and the screen it leads to is read: 12.34 there is right; 12 there and
 *   12.34 nowhere is the pence thrown away.
 *
 * Both submit the application's own form, read fresh each time so a one-shot token is
 * current, and both write a record when the application accepts. They are state-changing.
 */

import { SECURITY_RISK } from './scope-guard.mjs';
import { SeverityFactors, confidenceFrom } from './severity.mjs';
import { at } from './target-url.mjs';
import { authHeaders } from './credentials.mjs';
import { stateChangeAccepted } from './checks-request.mjs';

const attr = (tag, name) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
};

/** The POST forms on a page: where each goes, every field it sends, and which are hidden. */
export function readPostForms(html, pageUrl) {
  const out = [];
  for (const form of String(html ?? '').match(/<form\b[\s\S]*?<\/form>/gi) ?? []) {
    const open = /<form\b[^>]*>/i.exec(form)[0];
    if ((attr(open, 'method') ?? 'get').toLowerCase() !== 'post') continue;
    const fields = {}; const hidden = new Set(); const types = {};
    for (const input of form.match(/<input\b[^>]*>/gi) ?? []) {
      const name = attr(input, 'name');
      if (!name) continue;
      const type = (attr(input, 'type') ?? 'text').toLowerCase();
      if (['submit', 'button', 'image', 'reset', 'file'].includes(type)) continue;
      if ((type === 'checkbox' || type === 'radio') && !/\bchecked\b/i.test(input)) continue;
      let value = attr(input, 'value') ?? '';
      if (value === '' && /\brequired\b/i.test(input)) value = type === 'number' ? '1' : type === 'email' ? 'qa@example.test' : 'QA NXT';
      fields[name] = value; types[name] = type;
      if (type === 'hidden') hidden.add(name);
    }
    for (const select of form.match(/<select\b[\s\S]*?<\/select>/gi) ?? []) {
      const name = attr(/<select\b[^>]*>/i.exec(select)[0], 'name');
      if (!name) continue;
      const chosen = /<option\b[^>]*\bselected\b[^>]*>/i.exec(select)?.[0] ?? /<option\b[^>]*>/i.exec(select)?.[0];
      fields[name] = chosen ? (attr(chosen, 'value') ?? '') : ''; types[name] = 'select';
    }
    for (const area of form.match(/<textarea\b[\s\S]*?<\/textarea>/gi) ?? []) {
      const name = attr(/<textarea\b[^>]*>/i.exec(area)[0], 'name');
      if (name) { fields[name] = area.replace(/^<textarea\b[^>]*>|<\/textarea>$/gi, '') || 'QA NXT'; types[name] = 'textarea'; }
    }
    let action;
    try { action = new URL(attr(open, 'action') || pageUrl, pageUrl).toString(); } catch { continue; }
    out.push({ action, fields, hidden, types });
  }
  return out;
}

const MONEY_NAME = /price|total|amount|cost|fee|discount|subtotal|charge|rate|premium/i;
const numberIn = v => (/^-?\d+(\.\d+)?$/.test(String(v).trim()) ? Number(v) : null);
const mentions = (text, figure) => new RegExp(`(^|[^\\d.,])${figure.replace('.', '\\.')}(?![\\d])`).test(String(text ?? ''));

async function submitAndRead(scanner, { baseUrl, page, actor, pick, override, testId, note }) {
  const headers = actor ? authHeaders(actor) : {};
  const as = actor?.label ?? 'unauthenticated';
  const fresh = await scanner.request({ url: at(baseUrl, page), risk: SECURITY_RISK.PASSIVE, headers, as, testId: `${testId}-form`, note: 'the page, for a current form' });
  if (!fresh.allowed) return { refusedByScope: fresh };
  const form = pick(readPostForms(fresh.responseText, at(baseUrl, page)));
  if (!form) return { noForm: true };
  const fields = { ...form.fields, ...override(form) };
  const sent = await scanner.request({ url: form.action, method: 'POST', risk: SECURITY_RISK.STATE_CHANGING,
    headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString(),
    as, testId, note });
  if (!sent.allowed) return { refusedByScope: sent };
  const verdict = stateChangeAccepted(sent, new URL(form.action).pathname);
  let shown = sent.responseText ?? '';
  let after = null;
  const location = sent.headers?.get?.('location') ?? sent.responseHeaders?.location;
  if (verdict.accepted && location) {
    after = await scanner.request({ url: new URL(location, form.action).toString(), risk: SECURITY_RISK.PASSIVE, headers, as,
      testId: `${testId}-after`, note: 'the screen the submission led to' });
    if (after.allowed) shown = after.responseText ?? '';
  }
  return { form, fields, sent, after, verdict, shown };
}

/**
 * SEC-014: a hidden money field the server takes from the request.
 */
export async function checkClientDecidedPrice(scanner, { baseUrl, page, actor = null, testId = 'SECA-CLIENT-PRICE' }) {
  const headers = actor ? authHeaders(actor) : {};
  const first = await scanner.request({ url: at(baseUrl, page), risk: SECURITY_RISK.PASSIVE, headers, as: actor?.label ?? 'unauthenticated',
    testId: `${testId}:page`, note: 'the page, for its forms' });
  if (!first.allowed) return { skipped: true, decision: first.decision, findings: [] };
  const candidates = readPostForms(first.responseText, at(baseUrl, page))
    .flatMap(f => [...f.hidden].filter(n => MONEY_NAME.test(n) && numberIn(f.fields[n]) !== null && numberIn(f.fields[n]) > 0.02).map(n => ({ action: f.action, name: n, value: f.fields[n] })));
  if (candidates.length === 0) {
    return { skipped: false, findings: [], inconclusive: true, reason: `${page} carries no form with a hidden price, total, fee or discount to change.` };
  }
  const { action, name, value } = candidates[0];
  const pick = forms => forms.find(f => f.action === action && f.hidden.has(name)) ?? null;
  const control = await submitAndRead(scanner, { baseUrl, page, actor, pick, override: () => ({}), testId: `${testId}:control`,
    note: 'the form as the page gives it' });
  if (control.refusedByScope) return { skipped: true, decision: control.refusedByScope.decision, findings: [] };
  if (control.noForm || !control.verdict.accepted) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `The form at ${page} was not accepted as the page gives it (${control.verdict?.how ?? 'no form on a second read'}), so a refusal of a changed ${name} would say nothing.` };
  }
  const penny = '0.01';
  if (mentions(control.shown, penny)) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `The screen after an ordinary submission already shows ${penny}, so a penny there afterwards could not be attributed to the change.` };
  }
  const changed = await submitAndRead(scanner, { baseUrl, page, actor, pick, override: () => ({ [name]: penny }), testId: `${testId}:changed`,
    note: `the same form with the hidden ${name} changed from ${value} to ${penny}` });
  if (changed.refusedByScope) return { skipped: true, decision: changed.refusedByScope.decision, findings: [] };
  if (changed.noForm) return { skipped: false, findings: [], inconclusive: true, reason: `The form at ${page} was not there on a third read.` };
  if (!changed.verdict.accepted) {
    return { skipped: false, findings: [], ok: true, detail: `the hidden ${name} changed to ${penny} was refused (${changed.verdict.how})` };
  }
  // Figures the ordinary order showed, less the field's own value: a page repeating what it was
  // sent changes with it and proves nothing.
  const controlFigures = [...new Set(String(control.shown).match(/\d+\.\d{2}(?!\d)/g) ?? [])]
    .filter(x => Number(x) !== Number(value));
  // The penny itself, or one of those figures scaled by the same factor: a total of two items at
  // a penny each reads 0.02 where the control's read 50.00.
  const factor = Number(penny) / Number(value);
  const scaled = controlFigures
    .map(x => ({ from: x, to: (Number(x) * factor).toFixed(2) }))
    .filter(p => Number(p.to) > 0 && p.to !== p.from && mentions(changed.shown, p.to) && !mentions(changed.shown, p.from) && !mentions(control.shown, p.to));
  // And for the penny, something the ordinary order showed has to have gone: a screen that echoes
  // "you sent 0.01" beside the same £50.00 total used its own price.
  const moved = controlFigures.some(x => !mentions(changed.shown, x));
  const shownPenny = mentions(changed.shown, penny) && moved;
  if (!shownPenny && scaled.length === 0) {
    return { skipped: false, findings: [], ok: true,
             detail: `the hidden ${name} changed to ${penny} was accepted (${changed.verdict.how}) and the screen it led to does not show ${penny}: the server set its own figure` };
  }
  return { skipped: false, findings: [{
    category: 'ClientDecidedPrice', subject: `client-price:${new URL(action).pathname}:${name}`,
    title: `The ${name} is taken from the request, so the caller sets it`,
    endpoint: new URL(action).pathname, httpMethod: 'POST', parameter: name, observedAsRole: actor?.label ?? 'unauthenticated',
    description: `The form on ${page} sends ${name} as a hidden field (${value}). Submitted as the page gives it, it was accepted and the screen `
      + `that followed did not show ${penny}. Submitted with ${name} changed to ${penny}, it was accepted again (${changed.verdict.how}) and the screen that followed `
      + (shownPenny ? `shows ${penny}.` : `shows ${scaled[0].to} where the ordinary submission's showed ${scaled[0].from}: the figure moved in proportion to the field.`),
    impact: 'Anyone can pay, charge or be credited whatever figure they choose by editing one field.',
    remediation: `Work out ${name} on the server from the item and quantity, and ignore any value the request carries for it.`,
    cwe: 'CWE-472', cweConfidence: 'confirmed', owaspApiCategory: 'API6:2023', owaspWebCategory: 'A04:2021',
    severityFactors: new SeverityFactors('trivial', 'severe', actor ? 'authenticatedUser' : 'none', 'personalData', 'public'),
    confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
    exchanges: [control.sent, control.after, changed.sent, changed.after].filter(Boolean)
  }] };
}

const AMOUNT_NAME = /amount|price|total|value|sum|payment/i;

/**
 * SEC-015: an amount typed with pence, kept without them.
 */
export async function checkDecimalsKept(scanner, { baseUrl, page, actor = null, testId = 'SECA-DECIMALS' }) {
  const headers = actor ? authHeaders(actor) : {};
  const first = await scanner.request({ url: at(baseUrl, page), risk: SECURITY_RISK.PASSIVE, headers, as: actor?.label ?? 'unauthenticated',
    testId: `${testId}:page`, note: 'the page, for its forms' });
  if (!first.allowed) return { skipped: true, decision: first.decision, findings: [] };
  const target = readPostForms(first.responseText, at(baseUrl, page))
    .flatMap(f => Object.keys(f.fields).filter(n => !f.hidden.has(n) && AMOUNT_NAME.test(n) && ['text', 'number', 'tel'].includes(f.types[n])).map(n => ({ action: f.action, name: n })))[0];
  if (!target) return { skipped: false, findings: [], inconclusive: true, reason: `${page} carries no form with an amount a person types.` };
  const figure = '12.34';
  const pick = forms => forms.find(f => f.action === target.action && target.name in f.fields) ?? null;
  const r = await submitAndRead(scanner, { baseUrl, page, actor, pick, override: () => ({ [target.name]: figure }), testId,
    note: `the form with ${target.name} = ${figure}` });
  if (r.refusedByScope) return { skipped: true, decision: r.refusedByScope.decision, findings: [] };
  if (r.noForm || !r.verdict.accepted) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${figure} in ${target.name} was not accepted (${r.verdict?.how ?? 'no form'}), so what is kept of it could not be read.` };
  }
  if (mentions(r.shown, figure) || mentions(r.shown, '12.340')) {
    return { skipped: false, findings: [], ok: true, detail: `${figure} in ${target.name} was accepted and shown back as ${figure}` };
  }
  // A money-shaped figure only: after a currency mark or code, or alone in a cell. A bare "12"
  // anywhere on the page (a date, a count) is not evidence of what was kept.
  const asMoney = f => new RegExp(`(?:[£$€]|\\b(?:GBP|USD|EUR|INR)\\s)\\s?${f.replace('.', '\\.')}(?![\\d.])|>\\s*${f.replace('.', '\\.')}\\s*<`).test(String(r.shown ?? ''));
  const truncated = asMoney('12.00') || asMoney('12') ? '12' : asMoney('12.30') || asMoney('12.3') ? '12.3' : null;
  if (!truncated) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${figure} in ${target.name} was accepted and the screen it led to shows neither it nor a shortened form of it, so what was kept could not be read.` };
  }
  return { skipped: false, findings: [{
    category: 'PrecisionLoss', subject: `decimals:${new URL(target.action).pathname}:${target.name}`,
    title: `Pence typed into ${target.name} are thrown away`,
    endpoint: new URL(target.action).pathname, httpMethod: 'POST', parameter: target.name, observedAsRole: actor?.label ?? 'unauthenticated',
    description: `${figure} was entered in ${target.name} and accepted (${r.verdict.how}). The screen that followed shows ${truncated} and nowhere shows ${figure}.`,
    impact: 'Amounts are recorded differently from what the person entered, so balances, invoices and reconciliations drift.',
    remediation: 'Store money as a decimal or in minor units, never parse it as a whole number, and refuse an amount the field cannot hold rather than shortening it.',
    cwe: 'CWE-681', cweConfidence: 'likely', owaspApiCategory: 'API6:2023', owaspWebCategory: 'A04:2021',
    severityFactors: new SeverityFactors('trivial', 'limited', actor ? 'authenticatedUser' : 'none', 'personalData', 'authenticatedUsers'),
    confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
    exchanges: [r.sent, r.after].filter(Boolean)
  }] };
}
