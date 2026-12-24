/**
 * DEP-006: what differs between two environments of one application, read from the outside.
 *
 * A setting that is right on the test environment and wrong in production is the defect this
 * exists for: a security header added to one server's configuration and not the other's, a
 * session cookie that is Secure in production and not on staging (or the reverse), a framework
 * that announces itself on one host only, or two environments said to run one release that
 * report different versions. None of that is visible from inside either environment alone.
 *
 * It sends one GET per environment, to the address given, through the same scope guard as every
 * other check, and compares what came back. It judges nothing as right or wrong: a difference is
 * reported as a difference, with both values, because which side is correct is the owner's call
 * (a debug header on staging may be deliberate). An environment that did not answer is reported
 * as that and compared with nothing, so a silent host never reads as "no differences".
 */
import { SecurityScanner, setCookieStringsFrom } from './engine.mjs';
import { SECURITY_PROFILE, labScope } from './scope-guard.mjs';

/** The response headers that are configuration rather than content. */
export const COMPARED_HEADERS = Object.freeze([
  'strict-transport-security', 'content-security-policy', 'x-frame-options', 'x-content-type-options',
  'referrer-policy', 'permissions-policy', 'cross-origin-opener-policy', 'cross-origin-resource-policy',
  'access-control-allow-origin', 'access-control-allow-credentials', 'cache-control',
  'server', 'x-powered-by', 'x-aspnet-version', 'x-aspnetmvc-version'
]);

/** A cookie's name and the attributes that are configuration: never its value. */
export function cookieSettings(setCookie) {
  const [pair, ...attributes] = String(setCookie).split(';').map(s => s.trim());
  const name = pair.split('=')[0].trim();
  const flags = new Map(attributes.map(a => {
    const [k, ...v] = a.split('=');
    return [k.trim().toLowerCase(), v.join('=').trim()];
  }));
  return {
    name,
    secure: flags.has('secure'),
    httpOnly: flags.has('httponly'),
    sameSite: flags.get('samesite')?.toLowerCase() || '(not set)',
    domain: flags.get('domain')?.toLowerCase() || '(host only)'
  };
}

/** Version strings a page states about itself: a generator tag, or a version in a footer or asset path. */
export function versionsIn(html) {
  const text = String(html ?? '');
  const found = new Set();
  for (const m of text.matchAll(/<meta[^>]+name=["']generator["'][^>]+content=["']([^"']+)["']/gi)) found.add(`generator ${m[1].trim()}`);
  for (const m of text.matchAll(/\b(?:version|release|build|v)[\s:]*(\d+\.\d+(?:\.\d+){0,2}(?:[-+][\w.]+)?)\b/gi)) found.add(`version ${m[1]}`);
  return [...found].sort();
}

/** The comparable settings of one response. */
export function settingsOf(response) {
  const headers = Object.fromEntries(Object.entries(response.responseHeaders ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
  const settings = {};
  for (const name of COMPARED_HEADERS) settings[`header ${name}`] = headers[name] ?? '(absent)';
  for (const cookie of setCookieStringsFrom(response).map(cookieSettings)) {
    for (const attribute of ['secure', 'httpOnly', 'sameSite', 'domain'])
      settings[`cookie ${cookie.name} ${attribute}`] = String(cookie[attribute]);
  }
  settings['stated versions'] = versionsIn(response.responseText).join(', ') || '(none)';
  return settings;
}

/**
 * Differences between every pair of environments' settings, against the first as the reference.
 * A setting present on one side only (a cookie one environment sets and the other does not) is a
 * difference too, shown as "(not set)".
 */
export function differences(named) {
  const [reference, ...others] = named;
  if (!reference) return [];
  const out = [];
  for (const other of others) {
    const keys = [...new Set([...Object.keys(reference.settings), ...Object.keys(other.settings)])].sort();
    for (const key of keys) {
      const a = reference.settings[key] ?? '(not set)';
      const b = other.settings[key] ?? '(not set)';
      if (a !== b) out.push({ setting: key, [reference.name]: a, [other.name]: b, between: [reference.name, other.name] });
    }
  }
  return out;
}

/**
 * @param {{ environments: {name: string, url: string}[], scanner?: SecurityScanner }} options
 * @returns {Promise<{ environments: {name: string, url: string, status: number, error?: string}[],
 *   differences: object[], compared: number }>}
 */
export async function compareEnvironments({ environments, scanner }) {
  if (!Array.isArray(environments) || environments.length < 2) throw new Error('Name at least two environments to compare.');
  const hosts = [...new Set(environments.map(e => new URL(e.url).hostname))];
  const guard = scanner ?? new SecurityScanner({
    profile: SECURITY_PROFILE.PASSIVE,
    scope: labScope({
      allowedDomains: hosts, allowedApiDomains: hosts, allowActiveTesting: false,
      authorizationNote: 'Comparing environments: one GET to each address named.'
    })
  });
  const read = [];
  const status = [];
  for (const environment of environments) {
    const response = await guard.request({ url: environment.url, testId: 'DEP-ENV-DIFF' });
    if (!response.allowed) { status.push({ ...environment, status: 0, error: response.decision?.reason ?? 'refused by the scope' }); continue; }
    if (!response.status) { status.push({ ...environment, status: 0, error: `did not answer (${response.transportError ?? 'no response'})` }); continue; }
    status.push({ ...environment, status: response.status });
    read.push({ name: environment.name, settings: { ...settingsOf(response), 'status of the address': String(response.status) } });
  }
  return { environments: status, differences: differences(read), compared: read.length };
}
