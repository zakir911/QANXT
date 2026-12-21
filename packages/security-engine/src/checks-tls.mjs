/**
 * The transport an HTTPS application is served over (WSTG-CRYP-01).
 *
 * Four questions, each answered by the handshake itself rather than by a header: does the server
 * still agree to TLS 1.0 or 1.1, is its certificate in date, does it name the host it is served
 * for, and does a chain this machine trusts vouch for it. Nothing is sent once the handshake is
 * done, and every connection is authorised by the same scope guard as an HTTP request and counted
 * in the same totals.
 *
 * An application served over plain HTTP is not asked: there is no handshake to read, and that it
 * has none is `passive.cleartext`'s and `passive.headers`' question.
 */
import tls from 'node:tls';
import { SECURITY_RISK } from './scope-guard.mjs';
import { SeverityFactors, confidenceFrom } from './severity.mjs';

export const LEGACY_PROTOCOLS = ['TLSv1', 'TLSv1.1'];
const HANDSHAKE_TIMEOUT_MS = 8000;

/** Whether an error means this machine could not offer the protocol, rather than the server refusing it. */
const CLIENT_CANNOT_OFFER = /NO_PROTOCOLS_AVAILABLE|UNSUPPORTED_PROTOCOL|NO_CIPHERS_AVAILABLE|NO_SUITABLE/i;

/** One handshake. Resolves with what was negotiated, or with the error that ended it. */
export function handshake({ host, port, servername, minVersion, maxVersion }) {
  return new Promise(resolve => {
    let settled = false;
    const done = value => { if (!settled) { settled = true; resolve(value); } };
    let socket;
    try {
      socket = tls.connect({
        host, port, servername,
        ...(minVersion ? { minVersion, maxVersion, ciphers: 'DEFAULT:@SECLEVEL=0' } : {}),
        rejectUnauthorized: false
      }, () => {
        done({
          ok: true,
          protocol: socket.getProtocol(),
          authorized: socket.authorized,
          authorizationError: socket.authorizationError ? String(socket.authorizationError) : null,
          certificate: socket.getPeerCertificate()
        });
        socket.end();
      });
    } catch (error) {
      return done({ ok: false, code: error.code ?? 'ERR', message: String(error.message ?? error), local: true });
    }
    socket.setTimeout(HANDSHAKE_TIMEOUT_MS, () => { done({ ok: false, code: 'ETIMEDOUT', message: 'timed out' }); socket.destroy(); });
    socket.on('error', error => done({ ok: false, code: error.code ?? 'ERR', message: String(error.message ?? error) }));
  });
}

/**
 * What is wrong with a certificate, from its fields alone.
 *
 * @param {object} certificate as `getPeerCertificate()` returns it
 * @param {string} host the name the application is served at
 * @param {number} now milliseconds
 * @param {string|null} authorizationError what this machine's trust store said
 */
export function judgeCertificate(certificate, host, now, authorizationError) {
  const problems = [];
  const notAfter = Date.parse(certificate?.valid_to ?? '');
  const notBefore = Date.parse(certificate?.valid_from ?? '');
  if (Number.isFinite(notAfter) && notAfter < now) problems.push({ kind: 'expired', when: certificate.valid_to });
  if (Number.isFinite(notBefore) && notBefore > now) problems.push({ kind: 'not-yet-valid', when: certificate.valid_from });
  if (certificate && Object.keys(certificate).length > 0 && tls.checkServerIdentity(host, certificate) !== undefined) {
    problems.push({ kind: 'name-mismatch' });
  }
  // Expiry and the name are reported on their own; the trust store's verdict is only reported when
  // it is about the chain, so one expired certificate is not two findings.
  if (authorizationError && !/CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|ERR_TLS_CERT_ALTNAME_INVALID|HOSTNAME_MISMATCH/i.test(authorizationError)) {
    problems.push({ kind: 'untrusted', reason: authorizationError });
  }
  return problems;
}

const CERTIFICATE_FINDINGS = {
  expired: p => ({
    title: 'The certificate has expired', cwe: 'CWE-298',
    description: `The certificate presented expired on ${p.when}. Browsers stop at a warning, and users taught to click through it cannot tell this application from an impostor.`,
    factors: new SeverityFactors('difficult', 'serious', 'none', 'credentials', 'public')
  }),
  'not-yet-valid': p => ({
    title: 'The certificate is not yet valid', cwe: 'CWE-298',
    description: `The certificate presented is valid only from ${p.when}.`,
    factors: new SeverityFactors('difficult', 'serious', 'none', 'credentials', 'public')
  }),
  'name-mismatch': () => ({
    title: 'The certificate does not name this host', cwe: 'CWE-297',
    description: 'The certificate presented names neither this host nor a wildcard that covers it.',
    factors: new SeverityFactors('difficult', 'serious', 'none', 'credentials', 'public')
  }),
  untrusted: p => ({
    title: 'The certificate is not vouched for by a trusted authority', cwe: 'CWE-295',
    description: `This machine's certificate store did not accept the chain (${p.reason}). If your organisation `
      + 'issues its own certificates, add its authority with NODE_EXTRA_CA_CERTS on the worker and this will clear; '
      + 'a self-signed certificate on a site users reach is a finding either way.',
    factors: new SeverityFactors('difficult', 'serious', 'none', 'credentials', 'public')
  })
};

export async function checkTls(scanner, baseUrl, { testId = 'SECP-TLS', connect = handshake, now = () => Date.now() } = {}) {
  let address;
  try { address = new URL(baseUrl); } catch {
    return { skipped: false, findings: [], inconclusive: true, reason: `${baseUrl} is not an address.` };
  }
  if (address.protocol !== 'https:') {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${address.origin} is served over plain HTTP, so there is no handshake to read. `
               + 'Whether a password crosses it in clear is asked by the cleartext check.' };
  }
  const host = address.hostname.replace(/^\[|\]$/g, '');
  const port = Number(address.port || 443);
  const servername = tls.isIP?.(host) || /^[\d.:]+$/.test(host) ? undefined : host;

  const authorised = await scanner.authorize({ url: address.origin + '/', method: 'GET', risk: SECURITY_RISK.PASSIVE, testId });
  if (!authorised.allowed) return { skipped: true, decision: authorised.decision, findings: [] };

  const observations = [];
  const record = (label, result) => {
    const entry = { url: `${address.origin}/`, method: 'TLS', status: result.ok ? 200 : 0, testId: `${testId}:${label}`,
      note: `TLS handshake (${label})`, protocol: result.protocol ?? null, error: result.ok ? null : result.code };
    scanner.record?.(entry);
    observations.push(entry);
    return entry;
  };

  const ordinary = await connect({ host, port, servername });
  const ordinaryExchange = record('default', ordinary);
  if (!ordinary.ok) {
    return { skipped: false, findings: [], inconclusive: true, observations,
             reason: `No TLS handshake could be completed with ${address.host} (${ordinary.code}), so nothing about its transport can be said.` };
  }

  const findings = [];
  for (const problem of judgeCertificate(ordinary.certificate, host, now(), ordinary.authorizationError)) {
    const shape = CERTIFICATE_FINDINGS[problem.kind](problem);
    findings.push({
      category: 'WeakTransport', subject: `tls:${problem.kind}:${address.host}`,
      title: shape.title, endpoint: '/', httpMethod: 'GET', parameter: address.host,
      description: shape.description,
      impact: 'A user cannot tell this server from one intercepting the connection, so what they send can be read and changed.',
      remediation: 'Serve a certificate from a trusted authority that names this host and is in date, and renew it automatically.',
      cwe: shape.cwe, cweConfidence: 'confirmed', owaspWebCategory: 'A02:2021', owaspApiCategory: 'API8:2023',
      severityFactors: shape.factors,
      // One handshake: Low, as every single reading is.
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: false }),
      exchanges: [ordinaryExchange]
    });
  }

  const notOffered = [];
  for (const version of LEGACY_PROTOCOLS) {
    const legacy = await connect({ host, port, servername, minVersion: version, maxVersion: version });
    const exchange = record(version, legacy);
    if (!legacy.ok) {
      if (legacy.local || CLIENT_CANNOT_OFFER.test(`${legacy.code} ${legacy.message}`)) notOffered.push(version);
      continue;
    }
    if (legacy.protocol !== version) continue;
    findings.push({
      category: 'WeakTransport', subject: `tls:legacy:${version}:${address.host}`,
      title: `The server still agrees to ${version.replace('TLSv', 'TLS ')}`, endpoint: '/', httpMethod: 'GET', parameter: version,
      description: `A handshake offering only ${version.replace('TLSv', 'TLS ')} was completed. Both TLS 1.0 and 1.1 were `
        + 'withdrawn in 2021 (RFC 8996); a server that still accepts them lets an attacker on the path force a connection '
        + 'down to them.',
      impact: 'A downgraded connection is protected by ciphers and constructions with known practical attacks.',
      remediation: 'Accept TLS 1.2 and 1.3 only.',
      cwe: 'CWE-327', cweConfidence: 'confirmed', owaspWebCategory: 'A02:2021', owaspApiCategory: 'API8:2023',
      severityFactors: new SeverityFactors('difficult', 'limited', 'none', 'credentials', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
      exchanges: [exchange]
    });
  }

  if (findings.length > 0) return { skipped: false, findings, observations };
  if (notOffered.length > 0) {
    return { skipped: false, findings: [], inconclusive: true, observations,
             reason: `The certificate is in date, names ${host} and is trusted, but this machine cannot offer `
               + `${notOffered.join(' or ')}, so whether the server still accepts it was not asked.` };
  }
  return { skipped: false, findings: [], ok: true, observations,
           detail: `${ordinary.protocol}; the certificate is in date, names ${host} and is trusted; TLS 1.0 and 1.1 are refused` };
}
