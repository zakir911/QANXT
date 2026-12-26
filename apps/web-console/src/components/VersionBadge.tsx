import { AlertTriangle } from 'lucide-react';

/** What the server says it is running, from /api/v1/meta. */
export interface ServerBuild { version?: string; commit?: string }

/** The version this screen was built from, set at build time by vite.config.ts. */
export const CONSOLE_BUILD: { version: string; commit: string } =
  typeof __APP_BUILD__ !== 'undefined' ? __APP_BUILD__ : { version: 'unknown', commit: 'unknown' };

const known = (commit?: string) => Boolean(commit && commit !== 'unknown');

/**
 * The product version, shown beside the signed-in user.
 *
 * It is the server's version, because that is the code doing the testing. Both halves are
 * stamped from the repository at build time, so each commit moves the number. When the screen
 * and the server were built from different commits that is said rather than hidden: a console
 * left open across a deploy, or one half redeployed without the other, is exactly when a
 * reader would otherwise trust a number that describes neither. A development server reloads
 * its own code as it changes, so it is not compared.
 */
export function VersionBadge({ server, compare = !import.meta.env.DEV }: { server?: ServerBuild; compare?: boolean }) {
  const version = server?.version || CONSOLE_BUILD.version;
  const commit = known(server?.commit) ? server!.commit! : CONSOLE_BUILD.commit;
  const outOfSync = compare && known(server?.commit) && known(CONSOLE_BUILD.commit) && server!.commit !== CONSOLE_BUILD.commit;
  const title = outOfSync
    ? `Out of sync: this screen was built from commit ${CONSOLE_BUILD.commit} (v${CONSOLE_BUILD.version}) and the server is running commit ${server!.commit} (v${version}). Reload the page; if this stays, redeploy whichever is older.`
    : `Version ${version}${known(commit) ? ` · commit ${commit}` : ''}`;
  return (
    <span data-testid="app-version" title={title}
          className={`inline-flex shrink-0 items-center gap-1 font-mono text-[11px] ${outOfSync ? 'text-warn' : 'text-ink-subtle'}`}>
      {outOfSync && <AlertTriangle size={12} strokeWidth={1.75} aria-hidden />}
      v{version}
      {outOfSync && <span className="sr-only"> — out of sync with this screen</span>}
    </span>
  );
}
