/** The server as it is installed, bundled next to a worker, and a client that talks to it over stdio. */

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { build } from 'esbuild';
import { environment } from '../hook/plugin.ts';
import { sha256 } from '../model/helpers.ts';
import { put, temporary } from '../store/support.ts';
import type { Home } from './support.ts';

const SOURCE = fileURLToPath(new URL('../..', import.meta.url));

/** The source of src/model/files.ts with the hashes of files that hold only zeros, as `hollowModel` makes them. */
const pinHollowModel = (source: string): string =>
  source.replace(/bytes: ([\d_]+),\s+sha256: '\w+'/g, (_, bytes: string) =>
    `bytes: ${bytes}, sha256: '${sha256(Buffer.alloc(Number(bytes.replaceAll('_', ''))))}'`);

/**
 * Builds server.js and cli.js, with the fake worker of the model's tests, and returns their
 * directory. They take a hollow model for the right one.
 */
export async function buildServer(): Promise<string> {
  const dist = join(temporary(), 'dist');
  await build({
    absWorkingDir: SOURCE,
    outdir: dist,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    logLevel: 'warning',
    entryPoints: [
      { in: 'src/mcp/main.ts', out: 'server' },
      { in: 'src/cli/main.ts', out: 'cli' },
    ],
    plugins: [
      {
        name: 'hollow model',
        setup: (setup) => setup.onLoad({ filter: /\/model\/files\.ts$/ }, ({ path }) => ({
          contents: pinHollowModel(readFileSync(path, 'utf8')),
          loader: 'ts',
        })),
      },
    ],
  });
  writeFileSync(join(dist, 'package.json'), '{"type":"module"}');
  copyFileSync(new URL('../model/fake-worker.mjs', import.meta.url), join(dist, 'worker.js'));
  return dist;
}

export interface Session {
  readonly client: Client;
  readonly pid: number;
  /** The text of an answer, an error's too. */
  ask(name: string, args?: Record<string, unknown>): Promise<string>;
  close(): Promise<void>;
}

const NO_NETWORK = new URL('../model/no-network.mjs', import.meta.url).href;

/** The environment of a server of `home` that cannot reach a network; `preload` is a script to load first. */
export function serverEnvironment(home: Home, more: Record<string, string> = {}, preload = ''): Record<string, string> {
  const script = preload === '' ? '' : ` --import=${put(join(home.path, 'preload.mjs'), preload)}`;
  return environment(home.path, {
    CLAUDE_PROJECT_DIR: home.start,
    SEAMLESS_DATA_DIR: join(home.path, 'data'),
    NETWORK_LOG: join(home.path, 'network'),
    NODE_OPTIONS: `--import=${NO_NETWORK}${script}`,
    ...more,
  });
}

/** Closed at the end, since a server that a failed test leaves keeps the test file from ending. */
const servers: Client[] = [];
afterEach(async () => {
  for (const client of servers.splice(0)) await client.close();
});

/** Starts `dist/server.js` and greets it. */
export async function connect(dist: string, home: Home, env: Record<string, string>): Promise<Session> {
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(dist, 'server.js')], env, cwd: home.path, stderr: 'pipe' });
  let noise = '';
  transport.stderr!.on('data', (chunk) => (noise += chunk));
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(transport);
  servers.push(client);
  return {
    client,
    pid: transport.pid!,
    async ask(name, args = {}) {
      const { content } = await client.callTool({ name, arguments: args });
      return (content as { text: string }[])[0]!.text;
    },
    async close() {
      await client.close();
      if (noise !== '') throw new Error(`the server wrote to stderr: ${noise}`);
    },
  };
}

/** Waits until `condition` holds. */
export async function until(condition: () => boolean, what: string, ms = 10_000): Promise<void> {
  for (const end = Date.now() + ms; !condition(); ) {
    if (Date.now() > end) throw new Error(`not in ${ms} ms: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** The processes whose command line holds `text`. */
export const processesWith = (text: string): string[] =>
  spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).stdout.split('\n').filter((line) => line.includes(text));

export const networkAttempts = (home: Home): string => {
  const file = join(home.path, 'network');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
};
