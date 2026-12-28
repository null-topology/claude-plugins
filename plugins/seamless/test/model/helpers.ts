/** A home of its own for each test, and the client as it runs when installed: bundled, next to a worker. */

import { build, type Plugin } from 'esbuild';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSettings, type Settings } from '../../src/settings.ts';

export type Client = typeof import('../../src/model/client.ts');

export function scratch(t: { after(work: () => void): void }): string {
  const directory = mkdtempSync(join(tmpdir(), 'seamless-model-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

export function settingsFor(home: string, more: Record<string, string> = {}): Settings {
  return readSettings({ HOME: home, SEAMLESS_DATA_DIR: join(home, 'data'), ...more }, home);
}

/** Files of the pinned sizes without content, enough for `modelReady`. */
export function hollowModel(settings: Settings, bytes = 34_014_426): string {
  const directory = join(settings.dataDir!, 'model');
  mkdirSync(directory, { recursive: true });
  for (const [name, size] of [['model_quantized.onnx', bytes], ['tokenizer.json', 711_661]] as const) {
    const file = openSync(join(directory, name), 'w');
    ftruncateSync(file, size);
    closeSync(file);
  }
  return directory;
}

/** `write` answers undefined when the lock was not to be had, also where the store at hand throws. */
const lockContract: Plugin = {
  name: 'lock-contract',
  setup({ onResolve, onLoad }) {
    onResolve({ filter: /\/store\/store\.ts$/ }, ({ path, resolveDir, namespace }) =>
      namespace === 'contract' ? undefined : { path: join(resolveDir, path), namespace: 'contract' },
    );
    onLoad({ filter: /.*/, namespace: 'contract' }, ({ path }) => ({
      loader: 'ts',
      resolveDir: dirname(path),
      contents: `
        import * as store from ${JSON.stringify(path)};
        export const openStore = store.openStore;
        export const write: typeof store.write = (db, work) => {
          try {
            return store.write(db, work);
          } catch (error) {
            if ((error as { errcode?: number }).errcode === 5) return undefined;
            throw error;
          }
        };`,
    }));
  },
};

/** Bundles the client into `directory` as client.js. */
export async function bundleClient(directory: string): Promise<string> {
  const outfile = join(directory, 'client.js');
  await build({
    entryPoints: [fileURLToPath(new URL('../../src/model/client.ts', import.meta.url))],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    logLevel: 'warning',
    plugins: [lockContract],
  });
  writeFileSync(join(directory, 'package.json'), '{"type":"module"}');
  return outfile;
}

/** The bundled client next to the fake worker. */
export async function clientWithFakeWorker(directory: string): Promise<{ client: Client; file: string }> {
  const file = await bundleClient(directory);
  copyFileSync(new URL('./fake-worker.mjs', import.meta.url), join(directory, 'worker.js'));
  return { client: (await import(file)) as Client, file };
}

/** What the fake worker noted in the model directory. */
export function workerLog(modelDirectory: string): { pids: number[]; args: string[][]; texts: string[] } {
  const file = join(modelDirectory, 'worker.log');
  const entries = existsSync(file)
    ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { pid?: number; args?: string[]; text?: string })
    : [];
  return {
    pids: entries.flatMap(({ pid }) => pid ?? []),
    args: entries.flatMap(({ args }) => (args ? [args] : [])),
    texts: entries.flatMap(({ text }) => text ?? []),
  };
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export const sha256 = (content: string | Uint8Array): string => createHash('sha256').update(content).digest('hex');
