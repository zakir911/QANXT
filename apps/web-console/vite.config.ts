import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The version this console was built from, by the same rule the API stamps into itself:
 * VERSION at the repository root (major.minor), then the number of commits, so every commit
 * moves it, with the short commit id beside it. A container build has no .git, so it passes
 * SOURCE_COMMIT_COUNT and SOURCE_COMMIT; with neither it says "unknown" rather than guessing.
 * The sidebar shows the server's version and warns when the two commits differ.
 */
function sourceBuild() {
  const here = fileURLToPath(new URL('.', import.meta.url));
  const git = (...args: string[]) => {
    try { return execFileSync('git', args, { cwd: here, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); }
    catch { return ''; }
  };
  const versionFile = fileURLToPath(new URL('../../VERSION', import.meta.url));
  const base = existsSync(versionFile) ? readFileSync(versionFile, 'utf8').trim() : '0.0';
  const count = process.env.SOURCE_COMMIT_COUNT || git('rev-list', '--count', 'HEAD');
  const commit = process.env.SOURCE_COMMIT || git('rev-parse', '--short=7', 'HEAD');
  return {
    version: /^\d+$/.test(count) ? `${base}.${count}` : `${base}.0-unknown`,
    commit: /^[0-9a-f]{7,40}$/.test(commit) ? commit : 'unknown'
  };
}

export default defineConfig({
  plugins: [react()],
  define: { __APP_BUILD__: JSON.stringify(sourceBuild()) },
  server: {
    port: 5173,
    host: true
  },
  build: {
    outDir: 'dist',
    // Built for debugging, never advertised: no sourceMappingURL comment in the scripts, and
    // the shipped nginx refuses *.map (TSC-041).
    sourcemap: 'hidden'
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test-setup.ts'],
    include: ['src/**/*.test.{ts,tsx}']
  }
});
