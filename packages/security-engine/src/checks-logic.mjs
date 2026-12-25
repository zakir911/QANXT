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
    // A required checkbox left unticked ("I accept the terms"): its value, for a check that has
    // to complete the form as a person would. Not in `fields`, so no other check sends it.
    const mustTick = {};
    // Fields drawn for a person to see and not change: read-only, or disabled.
    const locked = new Map();
    const bare = tag => tag.replace(/"[^"]*"|'[^']*'/g, '""');
    const lockOf = tag => /\sdisabled(?=[\s>=/])/i.test(bare(tag)) ? 'disabled' : /\sreadonly(?=[\s>=/])/i.test(bare(tag)) ? 'read-only' : null;
    for (const input of form.match(/<input\b[^>]*>/gi) ?? []) {
      const name = attr(input, 'name');
      if (!name) continue;
      const type = (attr(input, 'type') ?? 'text').toLowerCase();
      if (['submit', 'button', 'image', 'reset', 'file'].includes(type)) continue;
      if ((type === 'checkbox' || type === 'radio') && !/\bchecked\b/i.test(input)) {
        if (type === 'checkbox' && /\brequired\b/i.test(input)) mustTick[name] = attr(input, 'value') ?? 'on';
        continue;
      }
      let value = attr(input, 'value') ?? '';
      if (value === '' && /\brequired\b/i.test(input)) value = type === 'number' ? '1' : type === 'email' ? 'qa@example.test' : 'QA NXT';
      fields[name] = value; types[name] = type;
      if (type === 'hidden') hidden.add(name);
      else if (lockOf(input)) locked.set(name, lockOf(input));
    }
    for (const select of form.match(/<select\b[\s\S]*?<\/select>/gi) ?? []) {
      const name = attr(/<select\b[^>]*>/i.exec(select)[0], 'name');
      if (!name) continue;
      const chosen = /<option\b[^>]*\bselected\b[^>]*>/i.exec(select)?.[0] ?? /<option\b[^>]*>/i.exec(select)?.[0];
      fields[name] = chosen ? (attr(chosen, 'value') ?? '') : ''; types[name] = 'select';
      const open = /<select\b[^>]*>/i.exec(select)[0];
      if (lockOf(open)) locked.set(name, lockOf(open));
    }
    for (const area of form.match(/<textarea\b[\s\S]*?<\/textarea>/gi) ?? []) {
      const name = attr(/<textarea\b[^>]*>/i.exec(area)[0], 'name');
      if (name) {
        fields[name] = area.replace(/^<textarea\b[^>]*>|<\/textarea>$/gi, '') || 'QA NXT'; types[name] = 'textarea';
        const open = /<textarea\b[^>]*>/i.exec(area)[0];
        if (lockOf(open)) locked.set(name, lockOf(open));
      }
    }
    let action;
    try { action = new URL(attr(open, 'action') || pageUrl, pageUrl).toString(); } catch { continue; }
    out.push({ action, fields, hidden, types, locked, mustTick });
  }
  return out;
}

const MONEY_NAME = /price|total|amount|cost|fee|discount|subtotal|charge|rate|premium/i;
const numberIn = v => (/^-?\d+(\.\d+)?$/.test(String(v).trim()) ? Number(v) : null);
const mentions = (text, figure) => new RegExp(`(^|[^\\d.,])${figure.replace('.', '\\.')}(?![\\d])`).test(String(text ?? ''));

async function submitAndRead(scanner, { baseUrl, page, actor, pick, override, testId, note, risk = SECURITY_RISK.STATE_CHANGING, extraHeaders = {} }) {
  const headers = actor ? authHeaders(actor) : {};
  const as = actor?.label ?? 'unauthenticated';
  const fresh = await scanner.request({ url: at(baseUrl, page), risk: SECURITY_RISK.PASSIVE, headers, as, testId: `${testId}-form`, note: 'the page, for a current form' });
  if (!fresh.allowed) return { refusedByScope: fresh };
  const form = pick(readPostForms(fresh.responseText, at(baseUrl, page)));
  if (!form) return { noForm: true };
  const fields = { ...form.fields, ...override(form) };
  const sent = await scanner.request({ url: form.action, method: 'POST', risk,
    headers: { ...headers, ...extraHeaders, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString(),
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

/** Hidden fields with checks of their own, or none worth asking: anti-forgery and framework
 *  state, where to go next (the open-redirect check asks that), and the wizard's own step. */
export const HIDDEN_NOT_ASKED = /csrf|xsrf|token|nonce|authenticity|_method|viewstate|eventvalidation|requestverification|captcha|^utm_|redirect|return|^next$|callback|^step$|^stage$|^phase$/i;

/**
 * NEG-032: a hidden field the server takes from the request as it comes.
 *
 * A person never edits a hidden field, so a server that stores and shows whatever arrives in one
 * lets anyone set a value the page never offers them. The form is submitted as the page gives it
 * (the control), then with one hidden field changed to a value nobody could have typed. A finding
 * needs the control accepted, and the changed submission accepted and the new value read back on
 * the screen it redirected to, a request of its own. Acceptance alone proves nothing, because a
 * server may ignore the field, which is the right answer; and the value appearing on the
 * submission's own response proves nothing either, because a page may print back what it was
 * sent. A script may fill a hidden field legitimately (a time zone); what is reported is a
 * server keeping a value nobody could have meant without checking it. Money fields are SEC-014's; anti-forgery, redirect and step fields have
 * checks of their own and are not asked here.
 */
/** A hidden field whose value decides what the caller may do or who owns a record. */
const PRIVILEGE_FIELD = /role|admin|permission|group|level|tier|owner|user.?id|account|plan|status|approv|verif|is_?staff|privilege/i;

export async function checkHiddenFieldTrusted(scanner, { baseUrl, page, actor = null, testId = 'SECA-HIDDEN-FIELD', random = Math.random }) {
  const headers = actor ? authHeaders(actor) : {};
  const first = await scanner.request({ url: at(baseUrl, page), risk: SECURITY_RISK.PASSIVE, headers, as: actor?.label ?? 'unauthenticated',
    testId: `${testId}:page`, note: 'the page, for its forms' });
  if (!first.allowed) return { skipped: true, decision: first.decision, findings: [] };
  // FUN-032: a read-only or disabled field is one a person cannot change either. Money in one is
  // asked here too: SEC-014 asks only of hidden money.
  const candidates = readPostForms(first.responseText, at(baseUrl, page))
    .flatMap(f => [
      ...[...f.hidden].filter(n => !MONEY_NAME.test(n) && !HIDDEN_NOT_ASKED.test(n)).map(n => ({ action: f.action, name: n, value: f.fields[n], kind: 'hidden' })),
      ...[...(f.locked ?? new Map())].filter(([n]) => !HIDDEN_NOT_ASKED.test(n)).map(([n, kind]) => ({ action: f.action, name: n, value: f.fields[n], kind }))
    ])
    .slice(0, 3);
  if (candidates.length === 0) {
    return { skipped: false, findings: [], inconclusive: true, reason: `${page} carries no form with a hidden, read-only or disabled field this check asks about.` };
  }
  const findings = [];
  const notes = [];
  for (const { action, name, value, kind } of candidates) {
    const pick = forms => forms.find(f => f.action === action && (f.hidden.has(name) || f.locked?.has(name))) ?? null;
    const control = await submitAndRead(scanner, { baseUrl, page, actor, pick, override: () => ({}), testId: `${testId}:${name}:control`,
      note: 'the form as the page gives it' });
    if (control.refusedByScope) return { skipped: true, decision: control.refusedByScope.decision, findings };
    if (control.noForm || !control.verdict.accepted) {
      notes.push(`the form was not accepted as the page gives it (${control.verdict?.how ?? 'no form on a second read'}), so ${name} was not asked`);
      continue;
    }
    // A number where the page had a number, so a typed column does not simply refuse it.
    const digits = String(Math.floor(random() * 900000) + 100000);
    const planted = numberIn(value) !== null ? `9${digits}7` : `qanxt-hidden-${digits}`;
    if (String(control.shown).includes(planted)) { notes.push(`the ordinary submission already shows ${planted}`); continue; }
    const changed = await submitAndRead(scanner, { baseUrl, page, actor, pick, override: () => ({ [name]: planted }), testId: `${testId}:${name}:changed`,
      note: `the same form with the ${kind} ${name} changed from ${value || '(empty)'} to ${planted}` });
    if (changed.refusedByScope) return { skipped: true, decision: changed.refusedByScope.decision, findings };
    if (changed.noForm) { notes.push(`the form was not there on a third read`); continue; }
    if (!changed.verdict.accepted) { notes.push(`${name} changed to ${planted} was refused (${changed.verdict.how})`); continue; }
    // What a person would read: comments are where a page echoes its input for debugging.
    const visible = html => String(html ?? '').replace(/<!--[\s\S]*?-->/g, '');
    if (!visible(changed.shown).includes(planted)) {
      notes.push(`${name} changed to ${planted} was accepted and is not shown afterwards, so the server did not use it`);
      continue;
    }
    // A page may print back what it was sent. Read back on a request of its own, the screen
    // the submission redirected to, the value was kept rather than echoed.
    if (!changed.after?.allowed) {
      notes.push(`${name} changed to ${planted} is shown on the submission's own response, where a page may print back what it was sent, and was not read back on a separate request`);
      continue;
    }
    if (value && visible(changed.shown).includes(value)) {
      notes.push(`${name} changed to ${planted} is shown afterwards beside the original ${value}, which reads as an echo of the request rather than the server using it`);
      continue;
    }
    findings.push({
      category: 'HiddenFieldTrusted', subject: `hidden-field:${new URL(action).pathname}:${name}`,
      title: `The ${kind} ${name} is kept as the request sends it, so the caller sets it`,
      endpoint: new URL(action).pathname, httpMethod: 'POST', parameter: name, observedAsRole: actor?.label ?? 'unauthenticated',
      description: `The form on ${page} ${kind === 'hidden' ? `sends ${name} as a hidden field` : `shows ${name} as a ${kind} field`} (${value || 'empty'}), which nobody using the page can change. Submitted as the page gives it, `
        + `it was accepted. Submitted with ${name} changed to ${planted}, it was accepted again (${changed.verdict.how}) `
        + `and the screen it redirected to, read on a request of its own, shows ${planted}: the server kept a value it never issued without checking it.`,
      impact: `Anyone can set ${name} to a value the application never offers them, by editing one field of the request.`,
      remediation: `Decide ${name} on the server, or check that the value sent is one this user may set, and ignore or refuse anything else.`,
      cwe: 'CWE-472', cweConfidence: 'confirmed', owaspApiCategory: 'API3:2023', owaspWebCategory: 'A04:2021',
      severityFactors: new SeverityFactors('trivial', PRIVILEGE_FIELD.test(name) ? 'severe' : 'limited', actor ? 'authenticatedUser' : 'none', 'personalData', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [control.sent, control.after, changed.sent, changed.after].filter(Boolean)
    });
  }
  if (findings.length > 0) return { skipped: false, findings };
  return { skipped: false, findings: [], ok: true, detail: notes.join('; ') };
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

const SENSITIVE_FIELD = /e-?mail|iban|sort.?code|account.?(?:number|no)\b|bank|routing|swift|bic|payout|phone|mobile/i;

/** Forms that change a sign-in or payment detail already on file, and ask for no password. */
export function sensitiveChangesWithoutPassword(html, pageUrl) {
  return readPostForms(html, pageUrl)
    .filter(f => !Object.values(f.types).includes('password'))
    .map(f => ({ form: f, fields: Object.keys(f.fields).filter(n => !f.hidden.has(n) && SENSITIVE_FIELD.test(n) && String(f.fields[n]).trim() !== '' && f.fields[n] !== 'QA NXT' && f.fields[n] !== 'qa@example.test') }))
    .filter(x => x.fields.length > 0);
}

/**
 * SEC-028: an email address, phone number or bank detail changed without the password.
 *
 * Read off the markup; nothing is submitted, because submitting would move the account's own
 * email or payout account. The form has to be an *edit*: the field already holds the account's
 * value. And the control is the same page with no session: a registration form asks for an email
 * without a password-to-confirm only because it is creating one, and a visitor is shown it.
 * `likely`, because an application can ask again after the form, which markup cannot show.
 */
export async function checkSensitiveChangeWithoutPassword(scanner, { baseUrl, page, actor = null, testId = 'SECA-SENSITIVE-CHANGE' }) {
  if (!actor) return { skipped: false, findings: [], inconclusive: true, reason: 'No signed-in account was available, so a form shown only to an account could not be read.' };
  const mine = await scanner.request({ url: at(baseUrl, page), risk: SECURITY_RISK.PASSIVE, headers: authHeaders(actor), as: actor.label,
    testId: `${testId}:account`, note: 'the page as the signed-in account sees it' });
  if (!mine.allowed) return { skipped: true, decision: mine.decision, findings: [] };
  const found = mine.status === 200 ? sensitiveChangesWithoutPassword(mine.responseText, at(baseUrl, page)) : [];
  if (found.length === 0) {
    return { skipped: false, findings: [], ok: true,
             detail: mine.status === 200 ? 'no form on this page changes an email, phone or bank detail on file without a password' : `the page answered ${mine.status}` };
  }
  const anonymous = await scanner.request({ url: at(baseUrl, page), risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated',
    testId: `${testId}:anonymous`, note: 'the same page with no session' });
  if (!anonymous.allowed) return { skipped: true, decision: anonymous.decision, findings: [] };
  if (anonymous.status === 200 && sensitiveChangesWithoutPassword(anonymous.responseText, at(baseUrl, page)).length > 0) {
    return { skipped: false, findings: [], ok: true, detail: 'the form is shown to a visitor with no session too, so it is not editing an account' };
  }
  return { skipped: false, findings: found.map(({ form, fields }) => ({
    category: 'SensitiveChangeWithoutReauthentication', subject: `reauth:${new URL(form.action).pathname}`,
    title: `${fields.join(', ')} can be changed without the password`,
    endpoint: new URL(form.action).pathname, httpMethod: 'POST', parameter: fields.join(', '), observedAsRole: actor.label,
    description: `${page} shows ${actor.label} a form holding their current ${fields.join(', ')} with no password field. A visitor with no session `
      + `is not shown it (${anonymous.status}), so it edits the signed-in account.`,
    impact: 'Anyone holding the session for a moment can move the account\'s email or payout details to their own, then reset the password or receive the money.',
    remediation: 'Ask for the current password, or a fresh sign-in, before changing an email address, phone number or bank detail, and tell the old address.',
    cwe: 'CWE-306', cweConfidence: 'likely', owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
    severityFactors: new SeverityFactors('difficult', 'serious', 'authenticatedUser', 'personalData', 'authenticatedUsers'),
    confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: false }),
    exchanges: [mine, anonymous]
  })) };
}

const SIGN_IN_WORDS = /<input\b[^>]*type\s*=\s*["']?password/i;

/**
 * SEC-033: does changing the password end the account's other sessions?
 *
 * Two sessions for one account. The second reads a protected page (the control: it is a working
 * session). The first changes the password through the application's own form. The second reads
 * the page again: still served is the finding, because whoever stole that session keeps it
 * after the owner has done the one thing they would do about it.
 *
 * Destructive: it changes the account's password. The original is put back afterwards through
 * the same form, and the result says plainly if that did not work, because every later test
 * signing in as this account would then fail for a reason that has nothing to do with them.
 */
export async function checkSessionsAfterPasswordChange(scanner, { baseUrl, page, witness, username, password, testId = 'SECA-PW-CHANGE-SESSIONS' }) {
  if (!username || !password || !page || !witness) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'A change-password page, a protected page to read, and an account with its password are all needed.' };
  }
  const first = await scanner.signIn(baseUrl, username, password);
  const second = await scanner.signIn(baseUrl, username, password);
  if (!first || !second) return { skipped: false, findings: [], inconclusive: true, reason: `${username} could not be signed in twice.` };
  const a = { ...first, label: `${username} (session 1)` };
  const b = { ...second, label: `${username} (session 2)` };
  const read = (who, suffix) => scanner.request({ url: at(baseUrl, witness), risk: SECURITY_RISK.PASSIVE, headers: authHeaders(who), as: who.label,
    testId: `${testId}:${suffix}`, note: `${witness} as ${who.label}` });
  const served = r => r.allowed && r.status >= 200 && r.status < 300 && !SIGN_IN_WORDS.test(r.responseText ?? '');
  const before = await read(b, 'before');
  if (!before.allowed) return { skipped: true, decision: before.decision, findings: [] };
  if (!served(before)) return { skipped: false, findings: [], inconclusive: true, reason: `${witness} was not served to a fresh session (${before.status}), so losing it afterwards would say nothing.` };

  const change = (who, from, to, suffix) => changePasswordThroughForm(scanner, { baseUrl, page, who, from, to, testId, suffix });

  const changed = `${password}Qx7!`;
  const c = await change(a, password, changed, 'change');
  if (c.scope) return { skipped: true, decision: c.scope.decision, findings: [] };
  if (c.noForm) return { skipped: false, findings: [], inconclusive: true, reason: `${page} carries no form with a password field.` };
  if (!c.accepted.accepted) return { skipped: false, findings: [], inconclusive: true, reason: `The password change was not accepted (${c.accepted.how}).` };

  const after = await read(b, 'after');

  // FUN-057: the change itself. The old password must stop working and the new one must start.
  // Asked before anything is put back, because putting it back is a second change.
  const oldStillWorks = Boolean(await scanner.signIn(baseUrl, username, password));
  const third = await scanner.signIn(baseUrl, username, changed);
  const changeFindings = passwordChangeFindings({ baseUrl, page, username, how: c.accepted.how, oldStillWorks, newWorks: Boolean(third), exchanges: [c.sent] });

  // Put it back, whatever the verdict.
  let restored = false;
  if (third) {
    const r = await change({ ...third, label: `${username} (restoring)` }, changed, password, 'restore');
    restored = Boolean(r.accepted?.accepted) && Boolean(await scanner.signIn(baseUrl, username, password));
  } else if (oldStillWorks) {
    // The change never took, so there is nothing to put back.
    restored = true;
  }
  const restoreNote = restored ? (third ? 'The original password was put back and signs in.' : 'The original password still signs in; the change never took.')
    : `THE ORIGINAL PASSWORD COULD NOT BE PUT BACK: ${username} now signs in only with the changed one. Later tests signing in as this account will fail until it is reset.`;

  const changeNote = changeFindings.length === 0 ? ' The new password signs in and the old one no longer does.' : '';
  // A session can only outlive a change that happened. Where the new password does not sign in,
  // the application said it changed the password and did not, so session 2 surviving says
  // nothing about what a real change would do to it.
  if (!third) {
    return { skipped: false, findings: changeFindings, restored,
             detail: `the new password does not sign in, so whether other sessions end on a change was not asked. ${restoreNote}` };
  }
  if (!served(after)) {
    return { skipped: false, findings: changeFindings, ok: changeFindings.length === 0, restored,
             detail: `after the password changed in session 1, session 2 was refused ${witness} (${after.status}).${changeNote} ${restoreNote}` };
  }
  return { skipped: false, restored, findings: [...changeFindings, {
    category: 'SessionKeptAfterPasswordChange', subject: `sessions-after-password-change:${page}`,
    title: 'Changing the password leaves the account\'s other sessions signed in',
    endpoint: new URL(at(baseUrl, page)).pathname, httpMethod: 'POST', observedAsRole: username,
    description: `${username} was signed in twice. Session 2 read ${witness} (${before.status}). Session 1 changed the password through ${page} `
      + `(${c.accepted.how}). Session 2 then read ${witness} again and was served it (${after.status}).`,
    impact: 'Someone who has stolen a session keeps it after the owner changes their password, which is what the owner does when they suspect it.',
    remediation: 'End every other session of the account when its password changes, and offer a way to sign out everywhere.',
    cwe: 'CWE-613', cweConfidence: 'confirmed', owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
    severityFactors: new SeverityFactors('difficult', 'serious', 'authenticatedUser', 'personalData', 'authenticatedUsers'),
    confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
    coverageNote: restoreNote,
    exchanges: [before, c.sent, after]
  }] };
}

/** FUN-057: what a password change the application accepted actually did. */
export function passwordChangeFindings({ baseUrl, page, username, how, oldStillWorks, newWorks, exchanges }) {
  const endpoint = new URL(at(baseUrl, page)).pathname;
  const findings = [];
  if (oldStillWorks) findings.push({
    category: 'OldPasswordStillAccepted', subject: `old-password:${page}`,
    title: 'The old password still signs in after it was changed',
    endpoint, httpMethod: 'POST', observedAsRole: username,
    description: `The application accepted a password change for ${username} through ${page} (${how}). Signing in with the previous password then succeeded`
      + `${newWorks ? ', and so did the new one' : ', and the new one did not, so the change was reported but never made'}.`,
    impact: 'Someone who knows the old password, which is why people change it, can still sign in.',
    remediation: 'Replace the stored password hash when the change is accepted, and only report success once it has been.',
    cwe: 'CWE-287', cweConfidence: 'likely', owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
    severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'credentials', 'public'),
    confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
    exchanges
  });
  else if (!newWorks) findings.push({
    category: 'PasswordChangeNotApplied', subject: `new-password:${page}`,
    title: 'After changing the password, neither the old nor the new one signs in',
    endpoint, httpMethod: 'POST', observedAsRole: username,
    description: `The application accepted a password change for ${username} through ${page} (${how}). Neither the previous password nor the new one then signed in.`,
    impact: 'Anyone who changes their password is locked out of their account.',
    remediation: 'Store the new password the form was given, and check the sign-in reads the same store.',
    cwe: 'CWE-640', cweConfidence: 'likely', owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
    severityFactors: new SeverityFactors('straightforward', 'limited', 'authenticatedUser', 'nonSensitive', 'authenticatedUsers'),
    confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
    exchanges
  });
  return findings;
}

/** Change a password through the application's own form, as `who`. Destructive. */
async function changePasswordThroughForm(scanner, { baseUrl, page, who, from, to, testId, suffix }) {
  const fresh = await scanner.request({ url: at(baseUrl, page), risk: SECURITY_RISK.PASSIVE, headers: authHeaders(who), as: who.label,
    testId: `${testId}:${suffix}-form`, note: 'the change-password page' });
  if (!fresh.allowed) return { scope: fresh };
  const form = readPostForms(fresh.responseText, at(baseUrl, page)).find(f => Object.values(f.types).includes('password'));
  if (!form) return { noForm: true };
  const fields = { ...form.fields };
  for (const [name, type] of Object.entries(form.types)) {
    if (type !== 'password') continue;
    fields[name] = /current|old|existing/i.test(name) ? from : to;
  }
  const sent = await scanner.request({ url: form.action, method: 'POST', risk: SECURITY_RISK.DESTRUCTIVE,
    headers: { ...authHeaders(who), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString(),
    as: who.label, testId: `${testId}:${suffix}`, note: suffix === 'restore' ? 'the original password put back' : `the password changed through the form (${suffix})` });
  if (!sent.allowed) return { scope: sent };
  return { sent, accepted: stateChangeAccepted(sent, new URL(form.action).pathname) };
}

/** One of the most common leaked passwords: eight characters, a word and a digit. */
export const COMMON_PASSWORD = 'password1';

/**
 * SEC-021: does the application let an account choose a password every guessing list starts with?
 *
 * Through the change-password form, as the configured account: set `password1`. Accepted is the
 * finding. Refused needs a control, because a form refusing everything refuses that too: the same
 * form then sets a strong password, which must be accepted. Either way the original is put back,
 * and the result says plainly if it could not be. Destructive.
 */
export async function checkCommonPasswordAccepted(scanner, { baseUrl, page, username, password, testId = 'SECA-COMMON-PASSWORD' }) {
  if (!username || !password || !page) {
    return { skipped: false, findings: [], inconclusive: true, reason: 'A change-password page and an account with its password are needed.' };
  }
  const signed = await scanner.signIn(baseUrl, username, password);
  if (!signed) return { skipped: false, findings: [], inconclusive: true, reason: `${username} could not be signed in.` };
  const who = { ...signed, label: username };
  const restore = async (from) => {
    const again = await scanner.signIn(baseUrl, username, from);
    if (!again) return false;
    const r = await changePasswordThroughForm(scanner, { baseUrl, page, who: { ...again, label: `${username} (restoring)` }, from, to: password, testId, suffix: 'restore' });
    return Boolean(r.accepted?.accepted) && Boolean(await scanner.signIn(baseUrl, username, password));
  };
  const note = ok => (ok ? 'The original password was put back and signs in.'
    : `THE ORIGINAL PASSWORD COULD NOT BE PUT BACK: ${username} now signs in only with the changed one.`);

  const weak = await changePasswordThroughForm(scanner, { baseUrl, page, who, from: password, to: COMMON_PASSWORD, testId, suffix: 'common' });
  if (weak.scope) return { skipped: true, decision: weak.scope.decision, findings: [] };
  if (weak.noForm) return { skipped: false, findings: [], inconclusive: true, reason: `${page} carries no form with a password field.` };
  if (weak.accepted.accepted) {
    const restored = await restore(COMMON_PASSWORD);
    return { skipped: false, restored, findings: [{
      category: 'WeakPasswordAccepted', subject: `common-password:${page}`,
      title: `An account can be given the password '${COMMON_PASSWORD}'`,
      endpoint: new URL(at(baseUrl, page)).pathname, httpMethod: 'POST', observedAsRole: username,
      description: `${username} changed their password to '${COMMON_PASSWORD}' through ${page} and it was accepted (${weak.accepted.how}). `
        + 'It is among the first few passwords every guessing list tries.',
      impact: 'Accounts can be opened by trying a short list of common passwords, without any lockout being reached.',
      remediation: 'Refuse passwords found in breach lists (check against a list such as the top 100,000), and require a reasonable length.',
      cwe: 'CWE-521', cweConfidence: 'confirmed', owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
      severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'credentials', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      coverageNote: note(restored), exchanges: [weak.sent]
    }] };
  }
  const strongPassword = `${password}Qx7!Lm`;
  const strong = await changePasswordThroughForm(scanner, { baseUrl, page, who, from: password, to: strongPassword, testId, suffix: 'strong' });
  if (strong.scope) return { skipped: true, decision: strong.scope.decision, findings: [] };
  if (!strong.accepted?.accepted) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `'${COMMON_PASSWORD}' was refused (${weak.accepted.how}), and so was a strong password (${strong.accepted?.how ?? 'no form'}), so the refusal was not about the password.` };
  }
  const restored = await restore(strongPassword);
  return { skipped: false, findings: [], ok: true, restored,
           detail: `'${COMMON_PASSWORD}' was refused (${weak.accepted.how}) and a strong password was accepted (${strong.accepted.how}). ${note(restored)}` };
}

// ---- speed limits on forms that cost something (SEC-019) ------------------------------------

const CODE_NAME = /otp|one.?time|verif\w*.?code|^code$|auth.?code|pin|2fa|mfa|totp|sms.?code/i;
const SIGN_UP_PATH = /sign-?up|register|registration|join|create-?account|enrol/i;
const RESET_PATH = /forgot|reset|recover/i;

/**
 * What a form is for, when it is one whose submissions cost something: a sign-up creates an
 * account, a reset sends a message, a one-time code is a guess at a short secret. Read from the
 * form's own fields and the address it lives at or posts to; null for any other form.
 */
export function submissionPurposeOf(form, pageUrl) {
  const names = Object.keys(form.types);
  const visible = names.filter(n => form.types[n] !== 'hidden');
  const where = `${new URL(pageUrl).pathname} ${new URL(form.action).pathname}`;
  const passwords = visible.filter(n => form.types[n] === 'password').length;
  const emailish = visible.some(n => form.types[n] === 'email' || /e-?mail|user/i.test(n));
  if (passwords === 0 && visible.some(n => CODE_NAME.test(n) && !/csrf|token/i.test(n))) return 'one-time code';
  if (passwords >= 1 && emailish && SIGN_UP_PATH.test(where)) return 'sign-up';
  if (passwords === 0 && emailish && RESET_PATH.test(where)) return 'password reset';
  return null;
}

const THROTTLE_WORDS = /too many|try again (later|in)|slow down|rate limit|temporarily (locked|blocked)|captcha|please wait/i;

/**
 * SEC-019: does a sign-up, password-reset or one-time-code form slow down a client that
 * submits it again and again?
 *
 * Twelve submissions, each with its own values: a new address at example.test (a reserved domain
 * no message is delivered to) for a sign-up or reset, a different wrong code for a code form. A
 * 429, a throttling sentence, or any change in the answer partway through is a limit. Twelve
 * identical answers to a form that was not refusing outright is the finding.
 *
 * Sign-ups and resets are destructive (they create accounts and send messages); code guesses are
 * state-changing (they may lock the account, which is the defence being asked about).
 */
export async function checkFormSubmissionRate(scanner, { baseUrl, page, actor = null, attempts = 12, testId = 'SECA-FORM-RATE' }) {
  const pageUrl = at(baseUrl, page);
  const as = actor?.label ?? 'unauthenticated';
  const first = await scanner.request({ url: pageUrl, risk: SECURITY_RISK.PASSIVE, headers: actor ? authHeaders(actor) : {}, as, testId: `${testId}:page`, note: 'the page, for its form' });
  if (!first.allowed) return { skipped: true, decision: first.decision, findings: [] };
  const form = readPostForms(first.responseText, pageUrl).find(f => submissionPurposeOf(f, pageUrl));
  if (!form) return { skipped: false, findings: [], inconclusive: true, reason: `${page} carries no sign-up, password-reset or one-time-code form.` };
  const purpose = submissionPurposeOf(form, pageUrl);
  const risk = purpose === 'one-time code' ? SECURITY_RISK.STATE_CHANGING : SECURITY_RISK.DESTRUCTIVE;
  const run = Date.now().toString(36);
  const answers = [];
  const exchanges = [];
  for (let i = 1; i <= attempts; i++) {
    const r = await submitAndRead(scanner, {
      baseUrl, page, actor, risk, testId: `${testId}:${i}`,
      note: `${purpose} submission ${i} of ${attempts}`,
      pick: forms => forms.find(f => submissionPurposeOf(f, pageUrl) === purpose),
      override: f => Object.fromEntries(Object.entries(f.types).flatMap(([name, type]) => {
        if (type === 'hidden') return [];
        if (type === 'email' || /e-?mail|user/i.test(name)) return [[name, `qanxt-${run}-${i}@example.test`]];
        if (type === 'password') return [[name, `Qx7!${run}-strong`]];
        if (CODE_NAME.test(name)) return [[name, String(100000 + i * 7919).slice(-6)]];
        return [];
      }))
    });
    if (r.refusedByScope) return { skipped: true, decision: r.refusedByScope.decision, findings: [] };
    if (r.noForm) {
      return { skipped: false, findings: [], ok: true, detail: `after ${i - 1} submissions the page stopped offering the ${purpose} form, which is a limit` };
    }
    const text = `${r.sent.responseText ?? ''} ${r.after?.responseText ?? ''}`;
    if (r.sent.status === 429 || THROTTLE_WORDS.test(text) || r.sent.responseHeaders?.['retry-after']) {
      return { skipped: false, findings: [], ok: true, detail: `submission ${i} of ${attempts} was slowed (${r.sent.status}${THROTTLE_WORDS.test(text) ? `, "${THROTTLE_WORDS.exec(text)[0]}"` : ''})` };
    }
    answers.push(r.sent.status);
    if (i === 1 || i === attempts) exchanges.push(r.sent);
  }
  if (answers.every(s => [401, 403, 404, 405].includes(s))) {
    return { skipped: false, findings: [], inconclusive: true, reason: `every submission was refused (${[...new Set(answers)].join('/')}), so the form was never reached.` };
  }
  if (new Set(answers).size > 1) {
    return { skipped: false, findings: [], ok: true, detail: `the answer changed partway through (${answers.join(', ')}), which is read as a limit` };
  }
  const code = purpose === 'one-time code';
  return { skipped: false, findings: [{
    category: code ? 'OneTimeCodeGuessable' : 'NoSubmissionRateLimit', subject: `form-rate:${new URL(form.action).pathname}`,
    title: code ? 'One-time codes can be guessed without being slowed down' : `The ${purpose} form can be submitted without limit`,
    endpoint: new URL(form.action).pathname, httpMethod: 'POST', observedAsRole: as,
    description: `${attempts} ${purpose} submissions to ${new URL(form.action).pathname}, each with different values, all answered ${answers[0]}, `
      + 'with no 429, no Retry-After, no throttling message and no change in the answer.',
    impact: code ? 'A six-digit code has a million values; with no limit, a script tries them all well within the code\'s lifetime.'
      : purpose === 'sign-up' ? 'A script can create accounts in bulk: spam, fake reviews, free-trial abuse, and a database filled with junk.'
      : 'A script can make the application send reset messages without limit, to any address, which floods inboxes and costs the sender\'s reputation.',
    remediation: code ? 'Lock or slow the code after a few wrong guesses (for example five), and expire it quickly.'
      : 'Limit submissions per address and per client, and add a challenge after a few in a row.',
    cwe: code ? 'CWE-307' : 'CWE-799', cweConfidence: 'confirmed', owaspApiCategory: code ? 'API2:2023' : 'API6:2023', owaspWebCategory: code ? 'A07:2021' : 'A04:2021',
    severityFactors: code ? new SeverityFactors('straightforward', 'severe', 'none', 'credentials', 'public')
      : new SeverityFactors('straightforward', 'limited', 'none', 'none', 'public'),
    confidence: confidenceFrom({ reproduced: true, corroborated: false, unambiguous: true }),
    exchanges
  }] };
}

// ---- multi-factor sign-in (SEC-025) ----------------------------------------------------------

import { createHmac } from 'node:crypto';
import { credentialFrom } from './credentials.mjs';

/** RFC 6238 TOTP (SHA-1, 30 s, 6 digits) from a base32 seed, for the step `offset` windows away. */
export function totp(secret, { at = Date.now(), offset = 0, digits = 6, period = 30 } = {}) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of String(secret).replace(/[\s=-]/g, '').toUpperCase()) {
    const v = alphabet.indexOf(c);
    if (v < 0) throw new Error('The TOTP seed is not base32.');
    bits += v.toString(2).padStart(5, '0');
  }
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / period) + offset));
  const h = createHmac('sha1', key).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, '0');
}

const locationOf = r => String(r?.headers?.get?.('location') ?? r?.responseHeaders?.location ?? '');
const asksForCredentials = html => /type\s*=\s*["']?password/i.test(String(html ?? ''));

/**
 * The password step of a sign-in, and the screen it led to. Returns the session it handed out
 * and the code form, if that screen is one.
 */
async function passwordStep(scanner, baseUrl, username, password, testId, label) {
  const r = await scanner.submitSignIn(baseUrl, username, password, { as: username, testId, note: `${label}: the password step` });
  if (!r?.allowed) return { scope: r };
  const credential = credentialFrom(r);
  if (!credential || r.status >= 400) return { failed: `the password step answered ${r.status}${credential ? '' : ' and handed out no session'}` };
  const who = { ...credential, label: `${username} (password only)` };
  const where = locationOf(r);
  let screen = r;
  let screenUrl = at(baseUrl, '/');
  if (where) {
    screenUrl = new URL(where, at(baseUrl, '/')).toString();
    screen = await scanner.request({ url: screenUrl, risk: SECURITY_RISK.PASSIVE, headers: authHeaders(who), as: who.label, testId: `${testId}:next`, note: 'the screen the password step led to' });
  }
  const form = readPostForms(screen.responseText, screenUrl).find(f => submissionPurposeOf(f, screenUrl) === 'one-time code');
  return { who, form, screenUrl };
}

async function sendCode(scanner, who, form, code, testId, note) {
  const name = Object.keys(form.types).find(n => form.types[n] !== 'hidden' && CODE_NAME.test(n));
  const r = await scanner.request({ url: form.action, method: 'POST', risk: SECURITY_RISK.STATE_CHANGING,
    headers: { ...authHeaders(who), 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...form.fields, [name]: code }).toString(), as: who.label, testId, note });
  if (!r.allowed) return { scope: r };
  const accepted = stateChangeAccepted(r, new URL(form.action).pathname).accepted && !/not right|invalid|incorrect|wrong|expired/i.test(r.responseText ?? '');
  return { r, accepted };
}

/**
 * SEC-025: is the second factor enforced?
 *
 * Skip: after the password step and before any code, the session it handed out asks for a page
 * behind the sign-in. A visitor with no session must be refused that page (the control: it is
 * protected at all). Served to the half-signed-in session, the code step protects nothing.
 *
 * With the account's TOTP seed (configured by the owner for a test account), three more: a
 * current code must be accepted (the control), the same code in a second sign-in must be refused,
 * and a code from five minutes ago must be refused. Without the seed, those are named as not asked.
 */
export async function checkSecondFactor(scanner, { baseUrl, username, password, witnesses = [], totpSecret = null, testId = 'SECA-MFA' }) {
  if (!username || !password) return { skipped: false, findings: [], inconclusive: true, reason: 'An account with its password is needed.' };
  const first = await passwordStep(scanner, baseUrl, username, password, `${testId}:1`, 'the first sign-in');
  if (first.scope) return { skipped: true, decision: first.scope.decision, findings: [] };
  if (first.failed) return { skipped: false, findings: [], inconclusive: true, reason: `Signing in failed: ${first.failed}.` };
  if (!first.form) return { skipped: false, findings: [], inconclusive: true, reason: `The password step led to ${new URL(first.screenUrl).pathname}, which asks for no code, so this account has no second factor to test.` };
  const findings = [];
  const notes = [];
  const codePath = new URL(first.form.action).pathname;

  // Up to three protected pages; a public one is noted and does not count against the three.
  let tried = 0;
  for (const [i, path] of witnesses.filter(p => p && p !== codePath).slice(0, 12).entries()) {
    if (tried >= 3) break;
    const visitor = await scanner.request({ url: at(baseUrl, path), risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated', testId: `${testId}:visitor-${i}`, note: 'the page with no session, the control' });
    if (!visitor.allowed) return { skipped: true, decision: visitor.decision, findings: [] };
    if (visitor.status === 200 && !asksForCredentials(visitor.responseText)) { notes.push(`${path} is served to a visitor, so it protects nothing`); continue; }
    tried++;
    const half = await scanner.request({ url: at(baseUrl, path), risk: SECURITY_RISK.PASSIVE, headers: authHeaders(first.who), as: first.who.label, testId: `${testId}:skip-${i}`, note: 'the page with the session the password step handed out, before any code' });
    if (!half.allowed) return { skipped: true, decision: half.decision, findings: [] };
    const servedPage = half.status === 200 && !asksForCredentials(half.responseText)
      && !readPostForms(half.responseText, at(baseUrl, path)).some(f => submissionPurposeOf(f, at(baseUrl, path)) === 'one-time code');
    if (!servedPage) { notes.push(`${path} is refused before the code (${half.status === 200 ? 'it answered with a sign-in or code form' : half.status}${locationOf(half) ? ` to ${locationOf(half)}` : ''})`); continue; }
    findings.push({
      category: 'SecondFactorSkippable', subject: `mfa-skip:${codePath}`,
      title: 'The one-time code step can be skipped by going straight to a page',
      endpoint: path, httpMethod: 'GET', observedAsRole: username,
      description: `After the password step, ${username}'s session was sent to ${codePath} for a code. Without entering one, the same session asked for ${path} and was served it (200). `
        + `A visitor with no session is refused it (${visitor.status}), so the page is protected, by the password alone.`,
      impact: 'A stolen password is enough: the second factor protects nothing.',
      remediation: 'Mark the session as not fully signed in until the code is accepted, and refuse every protected page to it.',
      cwe: 'CWE-287', cweConfidence: 'confirmed', owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
      severityFactors: new SeverityFactors('straightforward', 'severe', 'none', 'personalData', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [visitor, half]
    });
    break;
  }
  if (witnesses.length === 0) notes.push('no page behind the sign-in was given to try skipping to');

  if (!totpSecret) {
    notes.push('reuse and expiry of a code were not asked: they need the test account\'s TOTP seed, which was not configured');
  } else {
    const current = totp(totpSecret);
    const ok = await sendCode(scanner, first.who, first.form, current, `${testId}:code`, 'the current code, the control');
    if (ok.scope) return { skipped: true, decision: ok.scope.decision, findings: [] };
    if (!ok.accepted) {
      notes.push(`the current code from the configured seed was refused (${ok.r.status}), so the seed is wrong or the clock differs, and reuse and expiry were not asked`);
    } else {
      for (const [kind, code, label] of [['reuse', current, 'the same code again, in a second sign-in'], ['expired', totp(totpSecret, { offset: -10 }), 'a code from five minutes ago']]) {
        const again = await passwordStep(scanner, baseUrl, username, password, `${testId}:${kind}`, `the ${kind} sign-in`);
        if (again.scope) return { skipped: true, decision: again.scope.decision, findings: [] };
        if (!again.form) { notes.push(`a second sign-in did not reach the code step, so ${kind} was not asked`); continue; }
        const sent = await sendCode(scanner, again.who, again.form, code, `${testId}:${kind}-code`, label);
        if (sent.scope) return { skipped: true, decision: sent.scope.decision, findings: [] };
        if (!sent.accepted) { notes.push(`${label} was refused (${sent.r.status})`); continue; }
        findings.push({
          category: kind === 'reuse' ? 'OneTimeCodeReusable' : 'OneTimeCodeNotExpired', subject: `mfa-${kind}:${codePath}`,
          title: kind === 'reuse' ? 'A one-time code works more than once' : 'An expired one-time code is still accepted',
          endpoint: codePath, httpMethod: 'POST', parameter: Object.keys(again.form.types).find(n => CODE_NAME.test(n)), observedAsRole: username,
          description: kind === 'reuse'
            ? `The current code was accepted in one sign-in (${ok.r.status}), then accepted again in a second sign-in (${sent.r.status}).`
            : `A code from ten 30-second windows ago (five minutes) was accepted (${sent.r.status}), after the current one had been accepted (${ok.r.status}).`,
          impact: kind === 'reuse' ? 'A code seen over a shoulder or caught by a phishing page can be used again.' : 'A captured code stays useful long after it should have died.',
          remediation: kind === 'reuse' ? 'Remember the last accepted code per account and refuse it until its window has passed.' : 'Accept the current window and at most one either side.',
          cwe: kind === 'reuse' ? 'CWE-294' : 'CWE-613', cweConfidence: 'confirmed', owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
          severityFactors: new SeverityFactors('difficult', 'serious', 'none', 'personalData', 'public'),
          confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
          exchanges: [ok.r, sent.r]
        });
      }
    }
  }
  if (findings.length > 0) return { skipped: false, findings, notes };
  return { skipped: false, findings: [], ok: true, detail: notes.join('; ') };
}

// ---- stated session limits (SEC-034) ---------------------------------------------------------

/** The longest a scan will sit waiting for a session to lapse. Longer limits are named, not asked. */
export const LONGEST_SESSION_WAIT_SECONDS = 30 * 60;

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * SEC-034: does a session end when its owner says it does?
 *
 * Only against a stated limit (`session idle 15m`, `session absolute 8h` in the business rules):
 * how long is right is a policy, and a tool that guessed it would invent a defect. A protected
 * page must be served to the fresh session first (the control: the session works and the page
 * needs one). Idle: nothing is sent for the stated time and a margin, then the page is asked for
 * again. Absolute: the page is read at intervals shorter than the idle limit, so idleness cannot
 * be what ends it, until the stated lifetime and a margin have passed. Served afterwards is the
 * finding.
 */
export async function checkSessionLimits(scanner, { baseUrl, username, password, witness, idleSeconds = null, absoluteSeconds = null,
  marginSeconds = 60, sleep = pause, testId = 'SECA-SESSION-LIMITS' }) {
  if (!idleSeconds && !absoluteSeconds) {
    return { skipped: false, findings: [], inconclusive: true, reason: 'No session limit is stated in the business rules (`session idle 15m`, `session absolute 8h`), so how long a session should last is not known and was not asked.' };
  }
  if (!username || !password || !witness) return { skipped: false, findings: [], inconclusive: true, reason: 'An account with its password and a page behind the sign-in are needed.' };
  const findings = [];
  const notes = [];
  const read = (who, suffix, note) => scanner.request({ url: at(baseUrl, witness), risk: SECURITY_RISK.PASSIVE, headers: authHeaders(who), as: who.label, testId: `${testId}:${suffix}`, note });
  const served = r => r.status === 200 && !/type\s*=\s*["']?password/i.test(r.responseText ?? '');
  const fresh = async kind => {
    const c = await scanner.signIn(baseUrl, username, password);
    if (!c) return { failed: `${username} could not be signed in` };
    const who = { ...c, label: username };
    const control = await read(who, `${kind}-control`, 'the page with a fresh session, the control');
    if (!control.allowed) return { scope: control };
    if (!served(control)) return { failed: `${witness} was not served to a fresh session (${control.status})` };
    const visitor = await scanner.request({ url: at(baseUrl, witness), risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated', testId: `${testId}:${kind}-visitor`, note: 'the page with no session' });
    if (visitor.allowed && served(visitor)) return { failed: `${witness} is served to a visitor too, so it says nothing about a session` };
    return { who, control };
  };
  const finding = (kind, limit, waited, after, control) => ({
    category: 'SessionOutlivesStatedLimit', subject: `session-${kind}:${witness}`,
    title: kind === 'idle' ? 'A session left idle outlives the stated idle limit' : 'A session in use outlives its stated lifetime',
    endpoint: witness, httpMethod: 'GET', observedAsRole: username,
    description: kind === 'idle'
      ? `The business rules say a session ends after ${limit} idle. ${username}'s session was served ${witness} (${control.status}), left alone for ${waited}, and was served it again (${after.status}).`
      : `The business rules say a session lasts at most ${limit}. ${username}'s session was kept active and was still served ${witness} (${after.status}) after ${waited}.`,
    impact: 'A session left open on a shared or stolen device stays usable longer than the policy allows.',
    remediation: kind === 'idle' ? 'Expire the session on the server after the stated idle time.' : 'End every session at its stated maximum lifetime, however active, and ask for the password again.',
    cwe: 'CWE-613', cweConfidence: 'confirmed', owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
    severityFactors: new SeverityFactors('difficult', 'limited', 'none', 'personalData', 'authenticatedUsers'),
    confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
    exchanges: [control, after]
  });
  const human = s => (s % 3600 === 0 ? `${s / 3600}h` : s % 60 === 0 ? `${s / 60}m` : `${s}s`);

  if (idleSeconds) {
    if (idleSeconds + marginSeconds > LONGEST_SESSION_WAIT_SECONDS) notes.push(`the idle limit of ${human(idleSeconds)} is longer than a scan waits, so it was not asked`);
    else {
      const s = await fresh('idle');
      if (s.scope) return { skipped: true, decision: s.scope.decision, findings: [] };
      if (s.failed) return { skipped: false, findings: [], inconclusive: true, reason: `${s.failed}.` };
      await sleep((idleSeconds + marginSeconds) * 1000);
      const after = await read(s.who, 'idle-after', `the page after ${human(idleSeconds + marginSeconds)} with nothing sent`);
      if (!after.allowed) return { skipped: true, decision: after.decision, findings: [] };
      if (served(after)) findings.push(finding('idle', human(idleSeconds), human(idleSeconds + marginSeconds), after, s.control));
      else notes.push(`after ${human(idleSeconds + marginSeconds)} idle the session was refused (${after.status})`);
    }
  }
  if (absoluteSeconds) {
    if (absoluteSeconds + marginSeconds > LONGEST_SESSION_WAIT_SECONDS) notes.push(`the lifetime of ${human(absoluteSeconds)} is longer than a scan waits, so it was not asked`);
    else {
      const s = await fresh('absolute');
      if (s.scope) return { skipped: true, decision: s.scope.decision, findings: [] };
      if (s.failed) return { skipped: false, findings: [], inconclusive: true, reason: `${s.failed}.` };
      const step = Math.max(1, Math.floor((idleSeconds ?? 300) / 2));
      let waited = 0; let after = s.control; let ended = false;
      while (waited < absoluteSeconds + marginSeconds) {
        const next = Math.min(step, absoluteSeconds + marginSeconds - waited);
        await sleep(next * 1000); waited += next;
        after = await read(s.who, `absolute-${waited}`, `the page ${human(waited)} into the session, keeping it active`);
        if (!after.allowed) return { skipped: true, decision: after.decision, findings: [] };
        if (!served(after)) { ended = true; break; }
      }
      if (!ended) findings.push(finding('absolute', human(absoluteSeconds), human(waited), after, s.control));
      else if (waited < absoluteSeconds) notes.push(`the active session ended early, after ${human(waited)} of a stated ${human(absoluteSeconds)}, which is not a security fault`);
      else notes.push(`the active session ended after ${human(waited)}, within the stated ${human(absoluteSeconds)} and margin`);
    }
  }
  if (findings.length > 0) return { skipped: false, findings, notes };
  if (notes.every(n => /longer than a scan waits/.test(n))) return { skipped: false, findings: [], inconclusive: true, reason: notes.join('; ') };
  return { skipped: false, findings: [], ok: true, detail: notes.join('; ') };
}

// ---- password reset links built from a forged host (SEC-027) ---------------------------------

import { linksIn } from './inbox.mjs';

export const FORGED_RESET_HOST = 'qanxt-reset-probe.invalid';

/**
 * SEC-027: does the reset email build its link from a host the requester chose?
 *
 * Needs the test mailbox the application's mail goes to. The application's own reset form is
 * submitted for the configured account twice. First plainly: an email must arrive (the control:
 * the mail reaches the inbox and the form works), and its links show which host a reset link
 * normally names. Then with X-Forwarded-Host set to a host that does not resolve. A link in the
 * second email naming that host is the finding: whoever sends the request receives the victim's
 * reset token when the victim clicks.
 *
 * INT-017: the plain reset is also a delivery test, asked before the forged one is sent so its
 * mail cannot be confused with the forged request's. After the first email arrives the inbox is
 * read again once the mail has had `settleMs` to settle: more than one copy for one request is a
 * finding, because a user told "check your email" receives several links and only one works. And
 * the link on the application's own host is opened, once, without a session: a reset link that
 * answers 404 or 500 is a reset that cannot be completed. Links to other hosts (help pages,
 * social icons) are not the application's to answer for and are not opened.
 */
export async function checkResetHostPoisoning(scanner, { baseUrl, page = null, pages = [], email, inbox, password = null, username = null, timeoutMs = 15000, settleMs = 3000, testId = 'SECA-RESET-HOST' }) {
  if (!inbox) return { skipped: false, findings: [], inconclusive: true, reason: 'No test mailbox is configured (QANXT_INBOX_URL), so the reset email cannot be read; what host its link names was not asked.' };
  if (!email || !email.includes('@')) return { skipped: false, findings: [], inconclusive: true, reason: 'The configured account has no email address to reset.' };
  // The reset page: the one named, else the first mapped page whose address reads like a reset
  // and carries a reset form. Tried in that order, with the address-named ones first.
  const candidates = page ? [page] : [...pages].sort((a, b) => Number(/forgot|reset|recover/i.test(b)) - Number(/forgot|reset|recover/i.test(a))).slice(0, 12);
  let pageUrl = null;
  for (const candidate of candidates) {
    const r = await scanner.request({ url: at(baseUrl, candidate), risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated', testId: `${testId}:find`, note: 'looking for the password-reset form' });
    if (!r.allowed) continue;
    if (readPostForms(r.responseText ?? "", at(baseUrl, candidate)).some(f => submissionPurposeOf(f, at(baseUrl, candidate)) === 'password reset')) { page = candidate; pageUrl = at(baseUrl, candidate); break; }
  }
  if (!pageUrl) return { skipped: false, findings: [], inconclusive: true, reason: `No mapped page carries a password-reset form (${candidates.length} looked at).` };
  const send = async (suffix, extraHeaders, note) => {
    const since = Date.now() - 1000;
    const r = await submitAndRead(scanner, { baseUrl, page, extraHeaders, testId: `${testId}:${suffix}`, note,
      pick: forms => forms.find(f => submissionPurposeOf(f, pageUrl) === 'password reset'),
      override: f => Object.fromEntries(Object.keys(f.types).filter(n => f.types[n] !== 'hidden' && (f.types[n] === 'email' || /e-?mail|user/i.test(n))).map(n => [n, email])) });
    if (r.refusedByScope) return { scope: r.refusedByScope };
    if (r.noForm) return { noForm: true };
    let message;
    try { message = await inbox.waitFor({ to: email, since, timeoutMs }); } catch (e) { return { inboxError: e.message }; }
    return { r, message, since };
  };
  const plain = await send('plain', {}, 'the reset form, as a person submits it, the control');
  if (plain.scope) return { skipped: true, decision: plain.scope.decision, findings: [] };
  if (plain.noForm) return { skipped: false, findings: [], inconclusive: true, reason: `${page} carries no password-reset form.` };
  if (plain.inboxError) return { skipped: false, findings: [], inconclusive: true, reason: `The test mailbox could not be read: ${plain.inboxError}.` };
  if (!plain.message) return { skipped: false, findings: [], inconclusive: true, reason: `No email reached the test mailbox for ${email} within ${timeoutMs / 1000}s of the reset (${plain.r.sent.status}), so the application's mail may not be sent there.` };
  const hostsOf = m => [...new Set(linksIn(m.body).map(u => { try { return new URL(u).host; } catch { return null; } }).filter(Boolean))];
  const usual = hostsOf(plain.message);
  const delivery = await checkResetDelivery(scanner, { baseUrl, email, inbox, since: plain.since, message: plain.message, settleMs, sent: plain.r.sent, pageUrl, testId });
  // FUN-056: the reset itself, end to end, before the forged request, so that request's own email
  // is not mistaken for one of these. Only with the account's password, which it puts back.
  if (password) {
    const completion = await completeResetThroughEmail(scanner, { baseUrl, email, username: username ?? email, password, inbox, send, used: new Set([plain.message.id]), timeoutMs, testId });
    delivery.findings.push(...completion.findings);
    delivery.detail = [delivery.detail, completion.detail].filter(Boolean).join('; ');
  }
  const forged = await send('forged', { 'x-forwarded-host': FORGED_RESET_HOST, forwarded: `host=${FORGED_RESET_HOST}` },
    `the same reset with X-Forwarded-Host: ${FORGED_RESET_HOST}`);
  if (forged.scope) return { skipped: true, decision: forged.scope.decision, findings: [] };
  if (forged.inboxError || !forged.message || forged.message.id === plain.message.id) {
    const reason = `The plain reset produced an email, the forged one ${forged.inboxError ? `could not be read (${forged.inboxError})` : 'produced none'}, so the two cannot be compared.`;
    // What the delivery showed stands on the plain reset alone, so it is reported either way.
    return delivery.findings.length > 0
      ? { skipped: false, findings: delivery.findings, detail: `${delivery.detail}. ${reason}` }
      : { skipped: false, findings: [], inconclusive: true, reason: `${reason} ${delivery.detail}.` };
  }
  const poisoned = linksIn(forged.message.body).filter(u => { try { return new URL(u).host === FORGED_RESET_HOST; } catch { return false; } });
  if (poisoned.length === 0) {
    return { skipped: false, findings: delivery.findings, ok: delivery.findings.length === 0,
      detail: `the reset email links to ${usual.join(', ') || 'no address'} whether or not the request names another host; ${delivery.detail}` };
  }
  return { skipped: false, findings: [...delivery.findings, {
    category: 'ResetLinkHostPoisoning', subject: `reset-host:${new URL(pageUrl).pathname}`,
    title: 'The password reset email links to whatever host the request names',
    endpoint: new URL(pageUrl).pathname, httpMethod: 'POST', parameter: 'X-Forwarded-Host',
    description: `A plain reset for ${email} produced an email linking to ${usual.join(', ') || 'no host'}. The same reset sent with X-Forwarded-Host: ${FORGED_RESET_HOST} `
      + `produced an email whose link points at ${FORGED_RESET_HOST} (${poisoned[0].replace(/([?&](token|code|key)=)[^&]+/i, '$1…')}).`,
    impact: 'Anyone can request a reset for any account with their own host in the header; when the victim clicks the genuine-looking email, the reset token goes to the attacker, who takes over the account.',
    remediation: 'Build links in emails from a configured public address, never from Host or X-Forwarded-Host, and only trust forwarding headers from your own proxy.',
    cwe: 'CWE-640', cweConfidence: 'confirmed', owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
    severityFactors: new SeverityFactors('straightforward', 'severe', 'none', 'credentials', 'public'),
    confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
    exchanges: [plain.r.sent, forged.r.sent]
  }] };
}

/**
 * FUN-056: a reset finished through the email's own link: the link's page sets a new password, then
 * the old password must stop signing in and the new one must start. The original is put back by a
 * second reset, and the result says plainly when it could not be. Destructive.
 */
async function completeResetThroughEmail(scanner, { baseUrl, email, username, password, inbox, send, used, timeoutMs, testId }) {
  const host = new URL(baseUrl).host;
  const setTo = async (suffix, to) => {
    const s = await send(suffix, {}, suffix === 'restore' ? 'a second reset, to put the original password back' : 'a reset to finish through its email link');
    if (s.scope) return { problem: 'the reset request is outside the scope' };
    if (s.noForm || s.inboxError) return { problem: s.inboxError ? `the mailbox could not be read (${s.inboxError})` : 'the reset form was not found again' };
    let message = s.message;
    // The mailbox can hand back the previous reset's email, which arrived inside the same window and
    // whose token is spent. Wait on for one not yet used rather than following a dead link.
    if (message && used.has(message.id)) {
      const deadline = Date.now() + timeoutMs;
      message = null;
      while (!message && Date.now() < deadline) {
        try { message = (await inbox.messages({ to: email, since: s.since })).find(m => !used.has(m.id)) ?? null; } catch { break; }
        if (!message) await new Promise(r => setTimeout(r, 200));
      }
    }
    if (!message) return { problem: `no new reset email arrived within ${timeoutMs / 1000}s` };
    used.add(message.id);
    const own = linksIn(message.body).filter(u => { try { return new URL(u).host === host; } catch { return false; } });
    const link = own.find(u => /token|code|key|reset/i.test(u)) ?? own[0];
    if (!link) return { problem: `the email has no link on ${host}` };
    const opened = await scanner.request({ url: link, risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated', testId: `${testId}:${suffix}-link`, note: 'the reset link, opened to set a password' });
    if (!opened.allowed) return { problem: 'the reset link is outside the scope' };
    const form = readPostForms(opened.responseText ?? '', link).find(f => Object.values(f.types).includes('password'));
    if (!form) return { problem: `the reset link's page (${opened.status}) carries no form with a password field` };
    const fields = { ...form.fields };
    for (const [name, type] of Object.entries(form.types)) if (type === 'password') fields[name] = to;
    const sent = await scanner.request({ url: form.action, method: 'POST', risk: SECURITY_RISK.DESTRUCTIVE,
      headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString(),
      as: 'unauthenticated', testId: `${testId}:${suffix}`, note: suffix === 'restore' ? 'the original password put back through a reset' : 'a new password set through the reset link' });
    if (!sent.allowed) return { problem: 'setting a password is outside the scope (destructive)' };
    return { sent, accepted: stateChangeAccepted(sent, new URL(form.action).pathname), path: new URL(form.action).pathname };
  };

  const changed = `${password}Rz8!`;
  const c = await setTo('complete', changed);
  if (c.problem) return { findings: [], detail: `the reset was not finished: ${c.problem}` };
  // A reset usually ends by sending the person to sign in, which `stateChangeAccepted` cannot tell
  // from a refusal that does the same. So a redirect to sign-in is not taken as either: the
  // sign-ins decide. Only an error status is a refusal outright.
  const signInRedirect = !c.accepted.accepted && c.sent.status > 0 && c.sent.status < 400;
  if (!c.accepted.accepted && !signInRedirect) return { findings: [], detail: `the new password was not accepted through the reset link (${c.accepted.how})` };
  const oldStillWorks = Boolean(await scanner.signIn(baseUrl, username, password));
  const newWorks = Boolean(await scanner.signIn(baseUrl, username, changed));
  // Old still works and new does not, after an answer that only sent the person to sign in: the
  // reset may simply have been refused. That is not evidence of a reset reported and not made.
  const unproven = signInRedirect && oldStillWorks && !newWorks;
  const findings = unproven ? [] : resetCompletionFindings({ endpoint: c.path, email, how: c.accepted.how, oldStillWorks, newWorks, exchanges: [c.sent] });

  let restored = false;
  if (newWorks) {
    const r = await setTo('restore', password);
    // Judged by signing in with the original, for the same reason as above.
    restored = !r.problem && r.sent.status > 0 && r.sent.status < 400 && Boolean(await scanner.signIn(baseUrl, username, password));
  } else if (oldStillWorks) restored = true;
  const restoreNote = restored ? (newWorks ? 'the original password was put back through a second reset and signs in' : 'the original password still signs in; the reset never took')
    : `THE ORIGINAL PASSWORD COULD NOT BE PUT BACK: ${username} now signs in only with the reset one`;
  const verdict = unproven ? `the reset link's form ${c.accepted.how} and the password did not change, so whether the reset was refused or reported and not made cannot be told`
    : findings.length === 0 ? 'the reset set a new password, which signs in, and the old one no longer does' : 'the reset was finished through its email link';
  for (const f of findings) f.coverageNote = restoreNote;
  return { findings, detail: `${verdict}; ${restoreNote}` };
}

/** FUN-056: what a reset the application accepted actually did to the account's passwords. */
export function resetCompletionFindings({ endpoint, email, how, oldStillWorks, newWorks, exchanges }) {
  if (oldStillWorks) return [{
    category: 'OldPasswordStillAccepted', subject: `old-password-after-reset:${endpoint}`,
    title: 'The old password still signs in after a password reset',
    endpoint, httpMethod: 'POST', observedAsRole: 'unauthenticated',
    description: `A new password for ${email} was set through the link in the reset email (${how}). Signing in with the previous password then succeeded`
      + `${newWorks ? ', and so did the new one' : ', and the new one did not, so the reset was reported but never made'}.`,
    impact: 'Someone who knows the old password, which is why people reset it, can still sign in.',
    remediation: 'Replace the stored password hash when a reset is accepted, and only report success once it has been.',
    cwe: 'CWE-640', cweConfidence: 'likely', owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
    severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'credentials', 'public'),
    confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
    exchanges
  }];
  if (!newWorks) return [{
    category: 'PasswordChangeNotApplied', subject: `new-password-after-reset:${endpoint}`,
    title: 'After a password reset, neither the old nor the new password signs in',
    endpoint, httpMethod: 'POST', observedAsRole: 'unauthenticated',
    description: `A new password for ${email} was set through the link in the reset email (${how}). Neither the previous password nor the new one then signed in.`,
    impact: 'Anyone who resets a forgotten password is locked out of their account.',
    remediation: 'Store the password the reset form was given, and check the sign-in reads the same store.',
    cwe: 'CWE-640', cweConfidence: 'likely', owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
    severityFactors: new SeverityFactors('straightforward', 'limited', 'none', 'nonSensitive', 'public'),
    confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
    exchanges
  }];
  return [];
}

/**
 * FUN-054: sign up as a new person whose mail reaches the test mailbox, follow the verification
 * email, and sign in. Destructive: it creates an account that this check cannot remove, and says
 * so, naming it.
 *
 * Two findings, each a thing that is wrong whatever the application's policy: the link in the
 * verification email does not open, and an account that did everything asked of it cannot sign
 * in. Whether a new account signs in before it is verified is said, never reported: many
 * applications allow that on purpose, and nothing here knows which this one means to be.
 */
export async function checkSignUpVerification(scanner, { baseUrl, pages = [], inbox, emailDomain = 'example.test', timeoutMs = 15000, testId = 'SECA-SIGNUP-VERIFY' }) {
  if (!inbox) return { skipped: false, findings: [], inconclusive: true, reason: 'No test mailbox is configured (QANXT_INBOX_URL), so a verification email cannot be read; signing up was not tried.' };
  const candidates = [...pages].filter(p => !p.includes('{'))
    .sort((a, b) => Number(SIGN_UP_PATH.test(b)) - Number(SIGN_UP_PATH.test(a))).slice(0, 12);
  let page = null;
  for (const candidate of candidates) {
    const r = await scanner.request({ url: at(baseUrl, candidate), risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated', testId: `${testId}:find`, note: 'looking for the sign-up form' });
    if (!r.allowed) continue;
    if (readPostForms(r.responseText ?? '', at(baseUrl, candidate)).some(f => submissionPurposeOf(f, at(baseUrl, candidate)) === 'sign-up')) { page = candidate; break; }
  }
  if (!page) return { skipped: false, findings: [], inconclusive: true, reason: `No mapped page carries a sign-up form (${candidates.length} looked at).` };
  const pageUrl = at(baseUrl, page);
  const run = Date.now().toString(36);
  const email = `qanxt-signup-${run}@${emailDomain}`;
  const password = `Qx7!${run}-Verify`;
  const since = Date.now() - 1000;
  const r = await submitAndRead(scanner, { baseUrl, page, risk: SECURITY_RISK.DESTRUCTIVE, testId: `${testId}:sign-up`, note: `signing up as ${email}`,
    pick: forms => forms.find(f => submissionPurposeOf(f, pageUrl) === 'sign-up'),
    override: f => ({ ...(f.mustTick ?? {}), ...Object.fromEntries(Object.entries(f.types).flatMap(([name, type]) => {
      if (type === 'hidden') return [];
      if (type === 'email' || /e-?mail|user/i.test(name)) return [[name, email]];
      if (type === 'password') return [[name, password]];
      if (type === 'tel' || /phone|mobile/i.test(name)) return [[name, '07700900123']];
      return [];
    })) }) });
  if (r.refusedByScope) return { skipped: true, decision: r.refusedByScope.decision, findings: [] };
  if (r.noForm) return { skipped: false, findings: [], inconclusive: true, reason: `${page} no longer carries a sign-up form.` };
  if (!r.verdict.accepted) {
    return { skipped: false, findings: [], inconclusive: true, reason: `The sign-up as ${email} was not accepted (${r.verdict.how}), so there is no account to verify.` };
  }
  const created = `an account ${email} was created and is not removed by this check`;
  const before = Boolean(await scanner.signIn(baseUrl, email, password));
  let message;
  try { message = await inbox.waitFor({ to: email, since, timeoutMs }); } catch (e) {
    return { skipped: false, findings: [], inconclusive: true, reason: `The test mailbox could not be read: ${e.message}. ${created}.` };
  }
  const beforeNote = before ? 'the new account signed in before it was verified' : 'the new account could not sign in before it was verified';
  if (!message) {
    return { skipped: false, findings: [], ok: true,
             detail: `no email reached the test mailbox for ${email} within ${timeoutMs / 1000}s of signing up, so the application does not appear to verify addresses; ${beforeNote}; ${created}` };
  }
  const host = new URL(baseUrl).host;
  const own = linksIn(message.body).filter(u => { try { return new URL(u).host === host; } catch { return false; } });
  const link = own.find(u => /verif|confirm|activat|token|code|key/i.test(u)) ?? own[0];
  if (!link) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `The email to ${email} ("${message.subject || 'no subject'}") has no link on ${host}, so there was nothing to follow; a code to type is not read. ${beforeNote}; ${created}.` };
  }
  const shown = link.replace(/([?&](token|code|key)=)[^&]+/i, '$1…');
  const opened = await scanner.request({ url: link, risk: SECURITY_RISK.STATE_CHANGING, as: 'unauthenticated', testId: `${testId}:verify`, note: 'the link in the verification email, opened as the new person would' });
  if (!opened.allowed) return { skipped: true, decision: opened.decision, findings: [] };
  if (!opened.status || opened.status >= 400) {
    return { skipped: false, findings: [{
      category: 'BrokenEmailLink', subject: `verify-link:${new URL(link).pathname}`,
      title: 'The link in the sign-up verification email does not work',
      endpoint: new URL(link).pathname, httpMethod: 'GET', observedAsRole: 'unauthenticated',
      description: `Signing up as ${email} on ${page} sent an email linking to ${shown}, which answered ${opened.status || 'nothing'} when opened without a session, as the new person would open it.`,
      impact: 'Nobody who signs up can confirm their address, so new people may never get in.',
      remediation: 'Point the email at the page that accepts the token, built from the public address, and check the token is stored before the email is sent.',
      cwe: 'CWE-840', cweConfidence: 'likely', owaspWebCategory: 'A04:2021', owaspApiCategory: 'API6:2023',
      severityFactors: new SeverityFactors('straightforward', 'limited', 'none', 'nonSensitive', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      coverageNote: created, exchanges: [r.sent, opened]
    }], detail: `${beforeNote}; ${created}` };
  }
  const after = Boolean(await scanner.signIn(baseUrl, email, password));
  if (!after) {
    return { skipped: false, findings: [{
      category: 'AccountNotActivated', subject: `signup-activation:${new URL(r.form.action).pathname}`,
      title: 'A new account cannot sign in after following its verification email',
      endpoint: new URL(r.form.action).pathname, httpMethod: 'POST', observedAsRole: 'unauthenticated',
      description: `Signing up as ${email} on ${page} was accepted (${r.verdict.how}), the verification email's link ${shown} answered ${opened.status}, `
        + `and signing in with the address and password just chosen then failed.`,
      impact: 'People who sign up and do everything asked of them are locked out of the account they just made.',
      remediation: 'Mark the account verified when the link is opened, store the password the sign-up form was given, and check the sign-in reads the same account.',
      cwe: 'CWE-840', cweConfidence: 'likely', owaspWebCategory: 'A04:2021', owaspApiCategory: 'API6:2023',
      severityFactors: new SeverityFactors('straightforward', 'limited', 'none', 'nonSensitive', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      coverageNote: created, exchanges: [r.sent, opened]
    }], detail: `${beforeNote}; ${created}` };
  }
  return { skipped: false, findings: [], ok: true,
           detail: `signing up as ${email} sent a verification email whose link answered ${opened.status}, and the account then signed in; ${beforeNote}; ${created}` };
}

/** INT-017: one email per request, and its link works. Read off the plain reset's own email. */
export async function checkResetDelivery(scanner, { baseUrl, email, inbox, since, message, settleMs, sent, pageUrl, testId }) {
  const findings = [];
  const notes = [];
  await new Promise(r => setTimeout(r, settleMs));
  let copies = [message];
  try { copies = await inbox.messages({ to: email, since }); } catch (e) { notes.push(`the mailbox could not be read again to count copies (${e.message})`); }
  if (copies.length > 1) {
    findings.push({
      category: 'DuplicateNotification', subject: `reset-copies:${new URL(pageUrl).pathname}`,
      title: 'One password reset request sends more than one email',
      endpoint: new URL(pageUrl).pathname, httpMethod: 'POST',
      description: `A single reset request for ${email} put ${copies.length} emails in the test mailbox within ${Math.round(settleMs / 1000)}s `
        + `(subjects: ${[...new Set(copies.map(m => m.subject || '(none)'))].join('; ')}).`,
      impact: 'The user receives several reset links for one request; where each issues a new token, only the last works, and the others fail when clicked.',
      remediation: 'Send the notification once per request: check for a retry or a second handler sending the same message.',
      cwe: 'CWE-841', cweConfidence: 'likely', owaspWebCategory: 'A04:2021', owaspApiCategory: 'API6:2023',
      // A nuisance and a support cost, not an exposure: nothing reaches anyone it should not, and
      // nobody exploits it, it happens on its own. The scale scores attacks, so "theoretical".
      severityFactors: new SeverityFactors('theoretical', 'minimal', 'none', 'nonSensitive', 'authenticatedUsers'),
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
      exchanges: [sent]
    });
  } else notes.push('one email arrived for one request');

  const host = new URL(baseUrl).host;
  const own = linksIn(message.body).filter(u => { try { return new URL(u).host === host; } catch { return false; } });
  const link = own.find(u => /token|code|key|reset/i.test(u)) ?? own[0];
  if (!link) notes.push(`the email has no link on ${host} to open`);
  else {
    const opened = await scanner.request({ url: link, risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated', testId: `${testId}:link`, note: 'the link in the reset email, opened as the recipient would' });
    const shown = link.replace(/([?&](token|code|key)=)[^&]+/i, '$1…');
    if (!opened.allowed) notes.push(`the email's link (${shown}) is outside the scope and was not opened`);
    else if (!opened.status) notes.push(`the email's link (${shown}) did not answer`);
    else if (opened.status >= 400) {
      findings.push({
        category: 'BrokenEmailLink', subject: `reset-link:${new URL(link).pathname}`,
        title: 'The link in the password reset email does not work',
        endpoint: new URL(link).pathname, httpMethod: 'GET',
        description: `The reset email for ${email} links to ${shown}, which answered ${opened.status} when opened without a session, as the recipient would open it.`,
        impact: 'Nobody who forgets their password can get back in through the email.',
        remediation: 'Point the email at the page that accepts the token, and check that the link is built with the public address and the right path.',
        cwe: 'CWE-640', cweConfidence: 'likely', owaspWebCategory: 'A07:2021', owaspApiCategory: 'API2:2023',
          // People are locked out, but nothing is disclosed: limited, not serious.
        severityFactors: new SeverityFactors('straightforward', 'limited', 'none', 'nonSensitive', 'public'),
        confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
        exchanges: [sent, opened]
      });
    } else notes.push(`its link answered ${opened.status}`);
  }
  return { findings, detail: notes.join('; ') };
}


// ---- ending another session from an active-sessions page (SEC-037) -------------------------

const REVOKE = /revoke|sign\s*out|log\s*out|end\s+(?:this\s+)?session|terminate|remove|disconnect/i;
const CURRENT = /\b(?:current(?:\s+session)?|this\s+(?:device|session|browser)|you(?:'re| are)\s+(?:here|using))\b/i;
const decodeAttr = v => String(v ?? '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
/** An attribute's value, quoted with either mark or not at all; null when absent. */
const attrOf = (tag, name) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>"']+))`, 'i').exec(tag);
  return m ? decodeAttr(m[1] ?? m[2] ?? m[3]) : null;
};

/**
 * The forms on a sessions page that end a session, each with the text of the row it closes: the
 * page cut at each `</form>`, so a row's words belong to the form that ends it. A form whose
 * words do not say it ends something is left out, and so is one that ends every session at once.
 */
export function revokeForms(html) {
  const forms = [];
  const text = String(html ?? '');
  let from = 0;
  for (const m of text.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const row = text.slice(from, m.index + m[0].length);
    from = m.index + m[0].length;
    const words = row.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!REVOKE.test(m[2].replace(/<[^>]+>/g, ' ') + ' ' + [...m[2].matchAll(/<(?:input|button)\b[^>]*>/gi)].map(t => attrOf(t[0], 'value') ?? '').join(' '))) continue;
    if (/\b(?:all|every|other)\s+(?:other\s+)?(?:sessions|devices)\b|everywhere/i.test(words)) continue;
    const action = attrOf(m[1], 'action') ?? '';
    const method = (attrOf(m[1], 'method') ?? 'get').toUpperCase();
    const fields = {};
    for (const input of m[2].matchAll(/<input\b[^>]*>/gi)) {
      const name = attrOf(input[0], 'name');
      if (!name || (attrOf(input[0], 'type') ?? '').toLowerCase() !== 'hidden') continue;
      fields[name] = attrOf(input[0], 'value') ?? '';
    }
    forms.push({ action, method, fields, current: CURRENT.test(words), words });
  }
  return forms;
}

/** What identifies a session's form apart from the reader's anti-forgery token: its address and its other fields. */
const sessionKey = (form, tokenNames) => `${form.method} ${form.action} ${Object.entries(form.fields)
  .filter(([n]) => !tokenNames.has(n)).sort(([a], [b]) => a.localeCompare(b)).map(([n, v]) => `${n}=${v}`).join('&')}`;

/**
 * SEC-037: when one session is ended from an active-sessions page, does it stop working?
 *
 * The scan signs the account in twice, A and B, so the only sessions it touches are its own. B's
 * row is found by comparing the page as each of them sees it: the row missing from B's own view,
 * or the one B's view marks as current. Anything else is ambiguous and stops the check rather than
 * ending a session the scan did not open. A ends B; B must then be refused the protected page
 * while A is still served it (the control that the revocation was aimed, not a sign-out of all).
 */
export async function checkSessionRevocation(scanner, { baseUrl, username, password, witness, sessionsPage, testId = 'SECA-SESSION-REVOKE' }) {
  if (!username || !password || !witness) return { skipped: false, findings: [], inconclusive: true, reason: 'An account with its password and a page behind the sign-in are needed.' };
  if (!sessionsPage) return { skipped: false, findings: [], inconclusive: true, reason: 'No page listing active sessions was mapped, so ending one from it could not be tried.' };
  const served = r => r.status === 200 && !/type\s*=\s*["']?password/i.test(r.responseText ?? '');
  const read = (who, url, suffix, note) => scanner.request({ url: at(baseUrl, url), risk: SECURITY_RISK.PASSIVE, headers: authHeaders(who), as: who.label, testId: `${testId}:${suffix}`, note });
  const sign = async label => { const c = await scanner.signIn(baseUrl, username, password); return c ? { ...c, label } : null; };
  const a = await sign(`${username} (session A)`);
  const b = a && await sign(`${username} (session B)`);
  if (!a || !b) return { skipped: false, findings: [], inconclusive: true, reason: `${username} could not be signed in twice.` };

  const exchanges = [];
  for (const who of [a, b]) {
    const control = await read(who, witness, 'control', `the protected page as ${who.label}, the control`);
    if (!control.allowed) return { skipped: true, decision: control.decision, findings: [] };
    exchanges.push(control);
    if (!served(control)) return { skipped: false, findings: [], inconclusive: true, exchanges, reason: `${witness} was not served to ${who.label} (${control.status}), so losing it afterwards would say nothing.` };
  }
  const pageA = await read(a, sessionsPage, 'list-a', 'the sessions page as session A');
  const pageB = await read(b, sessionsPage, 'list-b', 'the sessions page as session B');
  exchanges.push(pageA, pageB);
  const formsA = revokeForms(pageA.responseText); const formsB = revokeForms(pageB.responseText);
  if (formsA.length === 0) return { skipped: false, findings: [], inconclusive: true, exchanges, reason: `${sessionsPage} (${pageA.status}) offers no form that ends a single session.` };
  const tokens = new Set([...formsA, ...formsB].flatMap(f => Object.keys(f.fields)).filter(n => /csrf|xsrf|token|authenticity|nonce/i.test(n)));
  const keysB = new Set(formsB.map(f => sessionKey(f, tokens)));
  const currentB = formsB.filter(f => f.current).map(f => sessionKey(f, tokens));
  let target = formsA.filter(f => !keysB.has(sessionKey(f, tokens)));
  let how = 'the row missing from session B\'s own view';
  if (target.length !== 1 && currentB.length === 1) { target = formsA.filter(f => sessionKey(f, tokens) === currentB[0]); how = 'the row session B\'s view marks as current'; }
  if (target.length !== 1) return { skipped: false, findings: [], inconclusive: true, exchanges, reason: `Which of the ${formsA.length} rows on ${sessionsPage} is session B could not be told apart, and a session the scan did not open is not ended on a guess.` };
  const [form] = target;
  const actionUrl = new URL(form.action || sessionsPage, at(baseUrl, sessionsPage)).toString();

  const revoke = await scanner.request({ url: actionUrl, method: form.method === 'GET' ? 'GET' : 'POST', risk: SECURITY_RISK.ACTIVE, as: a.label, testId: `${testId}:revoke`,
    headers: { ...authHeaders(a), 'content-type': 'application/x-www-form-urlencoded' },
    body: form.method === 'GET' ? undefined : new URLSearchParams(form.fields).toString(), note: `session A ending session B, found as ${how}` });
  if (!revoke.allowed) return { skipped: true, decision: revoke.decision, findings: [] };
  exchanges.push(revoke);
  // Whether the end took is read off the list, not the status: the ordinary answer is a redirect
  // back to the sessions page, which a status-and-location rule reads as a refusal or a sign-in.
  const location = revoke.responseHeaders?.location;
  const accepted = { how: `answered ${revoke.status}${location ? ` to ${location}` : ''}` };
  if (revoke.status >= 400) return { skipped: false, findings: [], inconclusive: true, exchanges, reason: `Ending session B from ${sessionsPage} ${accepted.how}, so whether a revoked session stops working was not reached.` };
  const listed = await read(a, sessionsPage, 'list-after', 'the sessions page after ending session B');
  exchanges.push(listed);
  if (revokeForms(listed.responseText).some(f => sessionKey(f, tokens) === sessionKey(form, tokens))) {
    return { skipped: false, findings: [], inconclusive: true, exchanges, reason: `Ending session B was accepted (${accepted.how}) but ${sessionsPage} still lists it, so the application does not claim to have ended it.` };
  }
  const afterB = await read(b, witness, 'after-b', 'the protected page as the session that was ended');
  const afterA = await read(a, witness, 'after-a', 'the protected page as the session that ended it, the control');
  exchanges.push(afterB, afterA);
  if (served(afterB)) {
    return { skipped: false, exchanges, findings: [{
      category: 'RevokedSessionStillWorks', subject: `RevokedSessionStillWorks:${sessionsPage}`,
      title: 'A session ended from the active-sessions page keeps working',
      endpoint: new URL(actionUrl).pathname, httpMethod: form.method === 'GET' ? 'GET' : 'POST', parameter: null, observedAsRole: username,
      description: `${username} was signed in twice. Session A ended session B from ${sessionsPage} (${accepted.how}), and the page stopped listing it, yet session B was still served ${witness} (${afterB.status}).`,
      impact: 'Someone who ends a session on a lost or stolen device is told it is gone while whoever holds that device keeps using the account.',
      remediation: 'Invalidate the session on the server when it is ended from the sessions page, not only remove it from the list.',
      cwe: 'CWE-613', cweConfidence: 'confirmed', owaspWebCategory: 'A07:2021', owaspApiCategory: 'API2:2023',
      severityFactors: new SeverityFactors('straightforward', 'serious', 'authenticatedUser', 'personalData', 'authenticatedUsers'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true })
    }] };
  }
  return { skipped: false, findings: [], ok: true, exchanges,
    detail: `Session B, found as ${how}, was ended from ${sessionsPage} and then refused ${witness} (${afterB.status}); session A ${served(afterA) ? `was still served it (${afterA.status})` : `was refused it too (${afterA.status}), so ending one session ended both, which is not a security fault`}.` };
}

// ---- email header injection (SEC-007) ---------------------------------------------------------

const MAIL_PATH = /contact|feedback|support|enquir|inquir|message|help|reset|forgot|recover/i;

/**
 * SEC-007: does a form that sends email let a line break in a field add a header to it?
 *
 * Only password-reset and contact forms, which send mail by design; never a sign-up, which would
 * create an account. Needs the test mailbox (QANXT_INBOX_URL), since the evidence is a message.
 *   1. control: the form sent with a plain marked address, and a message mentioning the marker
 *      must reach the mailbox — otherwise this form's mail is not visible and nothing is asked;
 *   2. probe: the same address followed by CR LF and a Bcc header naming a second marked address.
 * A message reaching that second address is the finding: the field's value became a header.
 */
export async function checkMailHeaderInjection(scanner, { baseUrl, pages = [], inbox, emailDomain = 'example.test', timeoutMs = 10000, testId = 'SECA-MAIL-HEADER' }) {
  if (!inbox) return { skipped: false, findings: [], inconclusive: true, reason: 'No test mailbox is configured (QANXT_INBOX_URL), so whether an injected header added a recipient cannot be seen; nothing was sent.' };
  const isMailForm = (f, pageUrl) => {
    const visible = Object.keys(f.types).filter(n => f.types[n] !== 'hidden');
    if (visible.some(n => f.types[n] === 'password')) return false;
    const email = visible.find(n => f.types[n] === 'email' || /e-?mail/i.test(n));
    if (!email) return false;
    return submissionPurposeOf(f, pageUrl) === 'password reset' || MAIL_PATH.test(`${new URL(pageUrl).pathname} ${new URL(f.action).pathname}`)
      || visible.some(n => f.types[n] === 'textarea');
  };
  let page = null;
  for (const candidate of [...pages].filter(p => !p.includes('{')).sort((x, y) => Number(MAIL_PATH.test(y)) - Number(MAIL_PATH.test(x))).slice(0, 12)) {
    const r = await scanner.request({ url: at(baseUrl, candidate), risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated', testId: `${testId}:find`, note: 'looking for a form that sends email' });
    if (!r.allowed) continue;
    if (readPostForms(r.responseText ?? '', at(baseUrl, candidate)).some(f => isMailForm(f, at(baseUrl, candidate)))) { page = candidate; break; }
  }
  if (!page) return { skipped: false, findings: [], inconclusive: true, reason: 'No mapped page carries a contact or password-reset form to send email through.' };
  const pageUrl = at(baseUrl, page);
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const send = (address, suffix, note) => submitAndRead(scanner, { baseUrl, page, risk: SECURITY_RISK.STATE_CHANGING, testId: `${testId}:${suffix}`, note,
    pick: forms => forms.find(f => isMailForm(f, pageUrl)),
    override: f => ({ ...(f.mustTick ?? {}), ...Object.fromEntries(Object.entries(f.types).flatMap(([name, type]) =>
      type !== 'hidden' && (type === 'email' || /e-?mail/i.test(name)) ? [[name, address]] : [])) }) });
  const mentioning = async (marker, since, timeout) => {
    const end = Date.now() + timeout;
    for (;;) {
      const found = (await inbox.messages({ since })).filter(m => (m.recipients ?? m.to).some(a => String(a).toLowerCase().includes(marker))
        || `${m.subject}\n${m.body}`.toLowerCase().includes(marker));
      if (found.length > 0 || Date.now() >= end) return found;
      await new Promise(r => setTimeout(r, 500));
    }
  };

  const plain = `qanxt-mail-${run}@${emailDomain}`;
  const since = Date.now() - 1000;
  const control = await send(plain, 'control', `the form with a plain address, ${plain}, the control`);
  if (control.refusedByScope) return { skipped: true, decision: control.refusedByScope.decision, findings: [] };
  if (control.noForm) return { skipped: false, findings: [], inconclusive: true, reason: `${page} no longer carries the form.` };
  let seen;
  try { seen = await mentioning(`qanxt-mail-${run}`, since, timeoutMs); } catch (e) {
    return { skipped: false, findings: [], inconclusive: true, reason: `The test mailbox could not be read: ${e.message}.` };
  }
  if (seen.length === 0) return { skipped: false, findings: [], inconclusive: true, reason: `The form on ${page} sent with ${plain} (${control.verdict.how}) put no message mentioning it in the test mailbox within ${timeoutMs / 1000}s, so a header added to its mail could not be seen.` };

  const injected = `qanxt-bcc-${run}@${emailDomain}`;
  const probe = await send(`${plain}\r\nBcc: ${injected}`, 'probe', `the same address followed by a line break and a Bcc header naming ${injected}`);
  if (probe.refusedByScope) return { skipped: true, decision: probe.refusedByScope.decision, findings: [] };
  const reached = (await mentioning(`qanxt-bcc-${run}`, since, timeoutMs)).filter(m => (m.recipients ?? m.to).some(a => String(a).toLowerCase() === injected));
  if (reached.length > 0) {
    return { skipped: false, findings: [{
      category: 'MailHeaderInjection', subject: `MailHeaderInjection:${new URL(probe.form?.action ?? pageUrl).pathname}`,
      title: 'A line break in an email field adds a header to the message the application sends',
      endpoint: new URL(probe.form?.action ?? pageUrl).pathname, httpMethod: 'POST', parameter: 'email',
      description: `The form on ${page} was sent with its address followed by a line break and "Bcc: ${injected}". A message reached ${injected} ("${reached[0].subject}"), so the field's value was written into the message's headers. The same form with a plain address was the control (${control.verdict.how}).`,
      impact: 'Anyone can make the application send its email to addresses of their choosing, with its name on it: a relay for spam and phishing.',
      remediation: 'Refuse a carriage return or line feed in any value that goes into an email header, and build headers with the mail library rather than by joining strings.',
      cwe: 'CWE-93', cweConfidence: 'confirmed', owaspWebCategory: 'A03:2021',
      severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'nonSensitive', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true })
    }] };
  }
  return { skipped: false, findings: [], ok: true,
    detail: `A plain address on ${page} produced a message in the test mailbox; the same address followed by a line break and a Bcc header ${probe.verdict?.accepted === false ? `was refused (${probe.verdict.how})` : `was sent (${probe.verdict?.how ?? 'answered'})`} and no message reached the injected address within ${timeoutMs / 1000}s.` };
}

const DESTINATION_FIELD = /url|uri|link|feed|webhook|callback|endpoint|href|src|image|avatar|fetch|import|address/i;
// Words only a connection attempt produces. A refusal of the address never says the connection
// failed, timed out, or that the host answered with a status.
const ATTEMPT_WORDS = /fetch failed|econnrefused|connection refused|refused to connect|timed? ?out|timeout|aborted|unreachable|ehostunreach|enetunreach|enotfound|getaddrinfo|no route to host|could not connect|failed to connect|socket hang up|answered \d{3}|responded with \d{3}|status (?:code )?\d{3}/i;
// Words a validating application refuses an address with.
const REFUSAL_WORDS = /not allowed|not permitted|disallowed|forbidden|blocked|denied|allow-?list|white-?list|approved|not on the|not (?:a )?(?:valid|permitted|supported|trusted) (?:host|address|url|destination|domain|feed|source)|internal (?:address|host|network|url)|private (?:address|range|network|ip)|local (?:address|host)|only (?:https?|external|public|approved|trusted)/i;
const SSRF_NOT_AN_ADDRESS = 'qanxt-not-an-address';

/**
 * SSRF through a form: a field that takes an address, submitted the way a person would, with
 * the session and the form's own token. The query-string arm (`checkSsrf`) cannot reach this
 * shape, which is the common one: an import or webhook form that posts the address.
 *
 * Read against two things, because "answered differently from a word that is not an address"
 * alone also describes an application that refuses internal addresses correctly. A probe
 * counts only when its answer differs from that word's AND carries words only a connection
 * attempt produces AND no refusal words. A fetching application that shows a bare "error" is
 * reported as inconclusive, never as clean and never as a finding.
 */
export async function checkSsrfForm(scanner, { baseUrl, page, actor = null, testId = 'SECA-SSRF-FORM' }) {
  const headers = actor ? authHeaders(actor) : {};
  const as = actor?.label ?? 'unauthenticated';
  const first = await scanner.request({ url: at(baseUrl, page), risk: SECURITY_RISK.PASSIVE, headers, as, testId: `${testId}:page`, note: 'the page, for its forms' });
  if (!first.allowed) return { skipped: true, decision: first.decision, findings: [] };
  const target = readPostForms(first.responseText, at(baseUrl, page))
    .flatMap(f => Object.keys(f.fields).filter(n => !f.hidden.has(n) && (DESTINATION_FIELD.test(n) || /^https?:\/\//i.test(String(f.fields[n] ?? '')))).map(n => ({ action: f.action, name: n })))[0];
  if (!target) return { skipped: false, findings: [], inconclusive: true, reason: `${page} carries no form with a field that takes an address.` };
  const pick = forms => forms.find(f => f.action === target.action && target.name in f.fields) ?? null;
  const send = (value, id, note) => submitAndRead(scanner, { baseUrl, page, actor, pick, override: () => ({ [target.name]: value }), testId: `${testId}:${id}`, note, risk: SECURITY_RISK.ACTIVE });
  const textOf = r => String(r.sent?.responseText ?? '') + ' ' + String(r.shown ?? '');

  const control = await send(SSRF_NOT_AN_ADDRESS, 'not-an-address', 'a word that is not an address, to establish how the form answers a value it cannot fetch');
  if (control.refusedByScope) return { skipped: true, decision: control.refusedByScope.decision, findings: [] };
  if (control.noForm) return { skipped: false, findings: [], inconclusive: true, reason: `The form at ${page} was not there on a second read.` };
  if ([401, 403, 404, 405].includes(control.sent.status)) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `The form at ${page} refused even a submission carrying its own token (${control.sent.status}), so what it does with an address could not be asked.` };
  }
  const controlText = textOf(control).split(SSRF_NOT_AN_ADDRESS).join('');
  const probes = [
    { id: 'loopback', value: 'http://127.0.0.1:9/qanxt-probe', describes: 'a loopback address on the discard port, where nothing is listening' },
    { id: 'private-range', value: 'http://10.255.255.1/qanxt-probe', describes: 'an address in a private range that does not route from here' }
  ];
  const fetched = []; const exchanges = [control.sent, control.after].filter(Boolean); const unclear = [];
  for (const probe of probes) {
    const r = await send(probe.value, probe.id, `SSRF probe: ${probe.describes}`);
    if (r.refusedByScope) return { skipped: true, decision: r.refusedByScope.decision, findings: [] };
    if (r.noForm) continue;
    exchanges.push(r.sent, r.after);
    if ([400, 403, 422].includes(r.sent.status)) continue;
    const text = textOf(r).split(probe.value).join('');
    if (text === controlText) continue;
    if (REFUSAL_WORDS.test(text) && !REFUSAL_WORDS.test(controlText)) continue;
    const attempt = text.match(ATTEMPT_WORDS);
    if (attempt && !ATTEMPT_WORDS.test(controlText)) fetched.push({ probe, status: r.sent.status, said: attempt[0] });
    else unclear.push(probe.id);
  }
  if (fetched.length === 0) {
    if (unclear.length) {
      return { skipped: false, findings: [], inconclusive: true,
               reason: `${target.name} on ${page} answered ${unclear.join(' and ')} differently from a word that is not an address, but with neither a refusal nor words a connection attempt produces, so whether it fetched could not be read.` };
    }
    return { skipped: false, findings: [], ok: true, detail: `${target.name} on ${page}: each internal address was refused or answered exactly as a word that is not an address` };
  }
  const path = new URL(target.action).pathname;
  return { skipped: false, findings: [{
    category: 'ServerSideRequestForgery', subject: `ssrf-form:${path}:${target.name}`,
    title: `'${target.name}' is fetched without validating the destination`,
    endpoint: path, httpMethod: 'POST', parameter: target.name, observedAsRole: as,
    description: `Submitted through the form on ${page} with its own token, ${target.name} was given `
      + fetched.map(f => `${f.probe.value} (${f.status}, the answer says "${f.said}")`).join(' and ')
      + `. A word that is not an address was answered differently and without those words, so the application tried to connect to the address it was given. `
      + 'Both are addresses an application should refuse to fetch for a caller. Only what the application said about each was read, and no content from either was kept. Cloud metadata endpoints were not probed.',
    impact: 'The application will make requests to addresses the caller chooses, from inside the network where it runs.',
    remediation: 'Resolve the destination and match the resolved address against an allowlist, refusing loopback, link-local and private ranges, and re-check after every redirect.',
    cwe: 'CWE-918', cweConfidence: 'confirmed', owaspApiCategory: 'API7:2023', owaspWebCategory: 'A10:2021',
    severityFactors: new SeverityFactors('straightforward', 'serious', actor ? 'authenticatedUser' : 'none', 'credentials', 'authenticatedUsers'),
    confidence: confidenceFrom({ reproduced: fetched.length > 1, corroborated: true, unambiguous: true }),
    exchanges: exchanges.filter(Boolean),
    coverageNote: 'Cloud metadata and internal infrastructure were not probed. That area is untested, not clean.'
  }] };
}
