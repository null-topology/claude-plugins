/** The plugin as it is installed, bundled into a temporary directory, and its parts as processes. */

import { spawn } from 'node:child_process';
import { cpSync, lstatSync, readdirSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { temporary } from '../store/support.ts';

const SOURCE = fileURLToPath(new URL('../..', import.meta.url));

/**
 * Builds the hook and the command line. `client` replaces src/model/client.ts, the way to the
 * worker, by another module.
 */
export async function installPlugin(client?: string): Promise<string> {
  const root = join(temporary(), 'plugin');
  for (const part of ['scripts', 'hooks', 'package.json']) cpSync(join(SOURCE, part), join(root, part), { recursive: true });
  await build({
    absWorkingDir: SOURCE,
    outdir: join(root, 'dist'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    logLevel: 'warning',
    entryPoints: [
      { in: 'src/hook/main.ts', out: 'hook' },
      { in: 'src/cli/main.ts', out: 'cli' },
    ],
    plugins: client === undefined ? [] : [
      {
        name: 'client',
        setup: (setup) => setup.onLoad({ filter: /\/model\/client\.ts$/ }, () => ({ contents: client, loader: 'ts' })),
      },
    ],
  });
  return root;
}

export const SYSTEM_PATH = '/usr/bin:/bin';

/** A directory with links to all system commands but `node`, which some systems have in /usr/bin. */
export function commandsWithoutNode(): string {
  const dir = temporary();
  for (const system of SYSTEM_PATH.split(':')) {
    for (const name of readdirSync(system)) {
      const link = join(dir, name);
      if (name !== 'node' && !lstatSync(link, { throwIfNoEntry: false })) symlinkSync(join(system, name), link);
    }
  }
  return dir;
}

/** All a process gets: nothing of the environment the tests run in. */
export const environment = (home: string, more: Record<string, string> = {}): Record<string, string> => ({
  HOME: home,
  PATH: `${dirname(process.execPath)}:${SYSTEM_PATH}`,
  ...more,
});

export interface Result {
  readonly code: number | null;
  readonly signal: string | null;
  readonly out: string;
  readonly err: string;
  readonly ms: number;
}

/** Runs a command to its end; `killAfter` milliseconds kill it and all it started. */
export function run(
  command: readonly string[],
  options: { env: Record<string, string>; cwd: string; input?: unknown; killAfter?: number },
): Promise<Result> {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const child = spawn(command[0]!, command.slice(1), { env: options.env, cwd: options.cwd, detached: true });
    const texts = { out: '', err: '' };
    child.stdout.on('data', (chunk) => (texts.out += chunk));
    child.stderr.on('data', (chunk) => (texts.err += chunk));
    child.stdin.on('error', () => {});
    child.stdin.end(options.input === undefined ? '' : JSON.stringify(options.input));
    const timer = options.killAfter === undefined ? undefined : setTimeout(() => process.kill(-child.pid!, 'SIGKILL'), options.killAfter);
    child.on('error', reject);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, ...texts, ms: performance.now() - start });
    });
  });
}
