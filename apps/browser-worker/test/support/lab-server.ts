import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';

/**
 * Starts a fixture server for a browser-driven suite, and refuses to continue without it.
 *
 * What this replaces, in three test files: a port picked at random out of a 40-to-90 wide
 * range, and a wait loop that gave up after five seconds by falling out of a `for` with a
 * bare `break` and no error. When the server was slow or the port was taken, the suite ran
 * anyway against nothing, and 36 tests reported "No element matched testId=..." — a
 * locator failure in the product, which is not what had happened.
 *
 * That is how it reached `verify-product`: the golden suite refused to run because the
 * product's own tests had failed, when what had actually failed was a fixture nobody
 * noticed had not started. A measurement that is confidently wrong costs more than one
 * that is obviously broken.
 *
 * So: ask the operating system for a port rather than guessing one, wait long enough for a
 * machine under load, and throw with the port and the elapsed time when it never answers.
 */

/** A port nothing is listening on, from the OS rather than from a random range. */
export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (address === null || typeof address === 'string') {
        probe.close(() => reject(new Error('the probe socket reported no port')));
        return;
      }
      const { port } = address;
      probe.close(() => resolve(port));
    });
  });
}

export interface Lab {
  process: ChildProcess;
  baseUrl: string;
  port: number;
}

/**
 * Spawns `entry` with the given environment and waits for `readyPath` to answer.
 *
 * @param env  Receives the chosen port; the caller names the variables its server reads.
 */
export async function startLab(entry: string, env: (port: number) => NodeJS.ProcessEnv, options: {
  readyPath?: string;
  /** Generous on purpose: this runs alongside every other suite in the monorepo. */
  timeoutMs?: number;
} = {}): Promise<Lab> {
  const { readyPath = '/health', timeoutMs = 30_000 } = options;
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, ...env(port) },
    stdio: 'ignore'
  });

  let exited: string | null = null;
  child.once('exit', (code, signal) => { exited = `exit code ${code}, signal ${signal}`; });

  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (exited !== null) {
      throw new Error(`The fixture server ${entry} stopped before it answered (${exited}).`);
    }
    if (await fetch(`${baseUrl}${readyPath}`).then(r => r.ok).catch(() => false)) {
      return { process: child, baseUrl, port };
    }
    await new Promise(r => setTimeout(r, 100));
  }

  child.kill();
  throw new Error(
    `The fixture server ${entry} never answered ${readyPath} on port ${port} within `
    + `${timeoutMs}ms. The suite is stopping here rather than running every test against `
    + `a server that is not there and reporting the result as product failures.`
  );
}
