/**
 * Abandoned DNS records (WSTG-CONF-10, partly).
 *
 * A host on the application's own domain whose DNS still points, through a CNAME, at a hosting
 * service where nothing is published any more can be claimed by anyone who registers that name
 * on the service, and then serves their content under the organisation's domain: a script tag
 * on the application that loads from it runs theirs.
 *
 * Which hosts: the application's own and every host on its registrable domain that its start
 * page loads from or links to. The organisation's other DNS records are not visible from here,
 * which is why the WSTG item stays partly manual.
 *
 * A finding needs two facts: the CNAME points at a service on the list below, and either the
 * name it points at no longer exists, or the service answers with its own words for "nothing
 * is published here" twice. A CNAME to a service that serves a live site is the ordinary case
 * and is not reported.
 */
import dns from 'node:dns';
import { SECURITY_RISK } from './scope-guard.mjs';
import { SeverityFactors, confidenceFrom } from './severity.mjs';

/** Hosting services whose unclaimed names can be registered by anyone, and what each says when nothing is there. */
export const SERVICES = [
  { name: 'GitHub Pages', suffix: /\.github\.io$/i, unclaimed: /There isn't a GitHub Pages site here/i },
  { name: 'Heroku', suffix: /\.(herokuapp|herokudns)\.com$/i, unclaimed: /No such app|There's nothing here, yet/i },
  { name: 'Amazon S3', suffix: /\.s3[.-]([a-z0-9-]+\.)?amazonaws\.com$|\.s3-website[.-][a-z0-9-]+\.amazonaws\.com$/i, unclaimed: /NoSuchBucket|The specified bucket does not exist/i },
  { name: 'Azure', suffix: /\.(azurewebsites\.net|cloudapp\.net|cloudapp\.azure\.com|trafficmanager\.net|blob\.core\.windows\.net|azureedge\.net)$/i, unclaimed: /The specified resource does not exist|404 Web Site not found/i },
  { name: 'Shopify', suffix: /\.myshopify\.com$/i, unclaimed: /Sorry, this shop is currently unavailable/i },
  { name: 'Read the Docs', suffix: /\.readthedocs\.io$/i, unclaimed: /unknown to Read the Docs/i },
  { name: 'Surge', suffix: /\.surge\.sh$/i, unclaimed: /project not found/i },
  { name: 'Bitbucket', suffix: /\.bitbucket\.io$/i, unclaimed: /Repository not found/i },
  { name: 'Ghost', suffix: /\.ghost\.io$/i, unclaimed: /The thing you were looking for is no longer here/i },
  { name: 'Pantheon', suffix: /\.pantheonsite\.io$/i, unclaimed: /The gods are wise, but do not know of the site which you seek/i },
  { name: 'Zendesk', suffix: /\.zendesk\.com$/i, unclaimed: /Help Center Closed/i },
  { name: 'Fastly', suffix: /\.fastly\.net$/i, unclaimed: /Fastly error: unknown domain/i },
];

const GONE = new Set(['ENOTFOUND', 'NXDOMAIN']);
const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0)$/i;

/** The registrable domain of a host, without a suffix list: the last two labels, or three under a two-letter country code with a short second level (co.uk, com.au). */
export function registrableDomain(host) {
  const labels = host.toLowerCase().split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const top = labels[labels.length - 1]; const second = labels[labels.length - 2];
  return labels.slice(top.length === 2 && second.length <= 3 ? -3 : -2).join('.');
}

/** The hosts a page's markup loads from or links to that share the application's registrable domain. */
export function relatedHosts(html, applicationHost, max = 15) {
  const domain = registrableDomain(applicationHost);
  const hosts = new Set([applicationHost.toLowerCase()]);
  for (const m of String(html ?? '').matchAll(/\b(?:src|href|action|data-src)\s*=\s*["']?(?:https?:)?\/\/([a-z0-9.-]+)/gi)) {
    const host = m[1].toLowerCase().replace(/\.$/, '');
    if (host === domain || host.endsWith(`.${domain}`)) hosts.add(host);
    if (hosts.size >= max) break;
  }
  return [...hosts];
}

const lookup = (fn) => async (name) => {
  try { return { ok: true, value: await fn(name) }; } catch (error) { return { ok: false, code: error.code ?? 'ERR' }; }
};

export async function checkDanglingDns(scanner, baseUrl, {
  testId = 'SECP-DNS', resolveCname = lookup(dns.promises.resolveCname), resolveAddress = lookup(dns.promises.lookup),
  request = (options) => scanner.request(options)
} = {}) {
  const text = (r) => r.responseText || (typeof r.responseBody === 'string' ? r.responseBody : '');
  let address;
  try { address = new URL(baseUrl); } catch {
    return { skipped: false, findings: [], inconclusive: true, reason: `${baseUrl} is not an address.` };
  }
  const host = address.hostname;
  if (LOOPBACK.test(host) || /^[\d.]+$/.test(host) || host.includes(':'))
    return { skipped: false, findings: [], inconclusive: true, reason: `${host} is an IP or loopback address, which has no public DNS record to abandon.` };

  const start = await request({ url: `${address.origin}/`, method: 'GET', risk: SECURITY_RISK.PASSIVE, testId, note: 'Start page, for the hosts it uses' });
  if (start.allowed === false) return { skipped: true, decision: start.decision, findings: [] };
  const hosts = relatedHosts(text(start), host);

  const findings = []; const checked = []; let unanswered = 0; const notFetched = [];
  for (const candidate of hosts) {
    const cname = await resolveCname(candidate);
    if (!cname.ok) { if (!GONE.has(cname.code) && cname.code !== 'ENODATA') unanswered++; else checked.push(candidate); continue; }
    checked.push(candidate);
    for (const target of [].concat(cname.value ?? [])) {
      const service = SERVICES.find(s => s.suffix.test(target));
      if (!service) continue;
      const resolved = await resolveAddress(target);
      let why = null; const exchanges = [];
      if (!resolved.ok && GONE.has(resolved.code)) {
        why = `${candidate} is a CNAME for ${target}, and ${target} no longer exists (${resolved.code})`;
      } else {
        // The service's own page for a name nobody holds, read twice so one bad response is not a finding.
        const read = async () => request({ url: `https://${candidate}/`, method: 'GET', risk: SECURITY_RISK.PASSIVE, testId, note: `What ${service.name} serves at ${candidate}` });
        const first = await read();
        if (first.allowed === false) { notFetched.push(candidate); continue; }
        exchanges.push(first);
        if (service.unclaimed.test(text(first))) {
          const second = await read(); exchanges.push(second);
          if (service.unclaimed.test(text(second)))
            why = `${candidate} is a CNAME for ${target}, and ${service.name} answers there, twice, that nothing is published under that name`;
        }
      }
      if (!why) continue;
      findings.push({
        category: 'SubdomainTakeover', subject: `dns:takeover:${candidate}`,
        title: `${candidate} points at an unclaimed ${service.name} name`, endpoint: '/', httpMethod: 'GET', parameter: candidate,
        description: `${why}. Anyone who registers that name on ${service.name} serves their own content at ${candidate}, under the organisation's domain.`,
        impact: `Content served at ${candidate} is trusted as the organisation's: a script the application loads from it runs as theirs, and a cookie set for the parent domain is sent to it.`,
        remediation: `Delete the DNS record for ${candidate}, or claim the name on ${service.name} again before anyone else does.`,
        cwe: 'CWE-350', cweConfidence: 'likely', owaspWebCategory: 'A05:2021', owaspApiCategory: 'API8:2023',
        severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'credentials', 'public'),
        confidence: confidenceFrom({ reproduced: exchanges.length === 2, corroborated: false, unambiguous: true }),
        exchanges
      });
    }
  }
  if (findings.length > 0) return { skipped: false, findings };
  if (checked.length === 0)
    return { skipped: false, findings: [], inconclusive: true, reason: `DNS could not be asked about ${hosts.join(', ')} from this machine, so whether a record is abandoned is not known.` };
  const others = checked.filter(h => h !== host.toLowerCase());
  return { skipped: false, findings: [], ok: true,
    detail: `${checked.length} host(s) checked (${checked.join(', ')}): none points through DNS to an unclaimed hosting name`
      + (others.length === 0 ? `. The start page uses no other host on ${registrableDomain(host)}; the organisation's other DNS records are not visible from here` : '')
      + (unanswered ? `; ${unanswered} could not be asked` : '')
      + (notFetched.length ? `; ${notFetched.join(', ')} not fetched, being outside the scan's scope` : '') };
}
