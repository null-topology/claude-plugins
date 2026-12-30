/** The bundles as `npm run build` makes them: what is in them, and what the worker does when run. */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync } from 'node:zlib';
import type { Metafile } from 'esbuild';
import { openStore } from '../../src/store/store.ts';
import { bundleClient, hollowModel, logged, scratch, settingsFor, sha256, type Client } from './helpers.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const dist = scratch({ after });
let metafile: Metafile;
let clientFile: string;
before(async () => {
  const { bundle } = (await import(new URL('../../scripts/build.mjs', import.meta.url).href)) as {
    bundle: (outdir: string) => Promise<Metafile>;
  };
  metafile = await bundle(dist);
  clientFile = await bundleClient(dist);
});

/** Every package with a file in a bundle, those inside a package that was bundled before included. */
function packages(): Set<string> {
  const found = new Set<string>();
  const add = (path: string): void => {
    const name = /.*node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(path)?.[1];
    if (name) found.add(name);
  };
  for (const { inputs } of Object.values(metafile.outputs)) {
    for (const input of Object.keys(inputs)) {
      add(input);
      const map = join(ROOT, `${input}.map`);
      if (!input.includes('node_modules/') || !existsSync(map)) continue;
      for (const source of (JSON.parse(readFileSync(map, 'utf8')) as { sources: string[] }).sources) {
        add(source);
        // onnxruntime-web is built in one tree with onnxruntime-common.
        if (/(^|\/)common\/lib\//.test(source)) found.add('onnxruntime-common');
      }
    }
  }
  return found;
}

describe('bundles', () => {
  test('hold only packages that THIRD-PARTY.md names, with their licence', () => {
    const notices = readFileSync(join(ROOT, 'THIRD-PARTY.md'), 'utf8');
    const names = packages();
    assert.ok(names.has('onnxruntime-web') && names.has('onnxruntime-common') && names.has('@huggingface/tokenizers'));
    for (const name of names) {
      const directory = join(ROOT, 'node_modules', name);
      const { version } = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { version: string };
      assert.ok(notices.includes(`\n## ${name} ${version}\n`), `THIRD-PARTY.md lacks ${name} ${version}`);
      const licence = ['LICENSE', 'LICENSE.md', 'LICENSE.txt'].map((file) => join(directory, file)).find(existsSync);
      if (licence) assert.ok(notices.includes(readFileSync(licence, 'utf8').trim()), `THIRD-PARTY.md lacks the licence text of ${name}`);
    }
  });

  test('hold the messages of zod in English only', () => {
    const inputs = Object.values(metafile.outputs).flatMap((output) => Object.keys(output.inputs));
    const languages = new Set(inputs.map((path) => /zod\/v4\/locales\/([^/]+)\.js$/.exec(path)?.[1]));
    assert.deepEqual([...languages].filter((name) => name && name !== 'index'), ['en']);
  });

  test('come with the notices of the libraries inside the WebAssembly file, for the same version', () => {
    const notices = readFileSync(join(ROOT, 'THIRD-PARTY.md'), 'utf8');
    assert.ok(notices.includes('`THIRD-PARTY-onnxruntime.txt`'));
    // Taken from the sources of this version; a new version needs its own file.
    const { version } = JSON.parse(readFileSync(join(ROOT, 'node_modules/onnxruntime-web/package.json'), 'utf8')) as { version: string };
    assert.deepEqual([version, sha256(readFileSync(join(ROOT, 'THIRD-PARTY-onnxruntime.txt')))], [
      '1.31.1',
      '143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3',
    ]);
  });

  test('import no module that reaches a network', () => {
    const imported = Object.values(metafile.outputs).flatMap(({ imports }) => imports.map(({ path }) => path.replace(/^node:/, '')));
    assert.ok(imported.includes('fs'));
    assert.deepEqual(imported.filter((path) => /^(https?|http2|net|tls|dgram|dns)(\/|$)/.test(path)), []);
  });

  test('come with the WebAssembly file of the runtime, compressed', () => {
    const packed = brotliDecompressSync(readFileSync(join(dist, 'ort.wasm.br')));
    assert.ok(packed.equals(readFileSync(join(ROOT, 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm'))));
  });
});

/** Runs a program with the client as `embed`, without a network; the texts come from stdin. */
function run(settings: object, program: string, log: string): { stdout: string; stderr: string; attempts: string } {
  const { stdout, stderr } = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `const { embed } = await import(${JSON.stringify(clientFile)}); const settings = ${JSON.stringify(settings)}; ${program}`],
    {
      encoding: 'utf8',
      env: { ...process.env, NODE_OPTIONS: `--import ${new URL('./no-network.mjs', import.meta.url).href}`, NETWORK_LOG: log },
    },
  );
  return { stdout, stderr, attempts: existsSync(log) ? readFileSync(log, 'utf8') : '' };
}

describe('the bundled worker', () => {
  test('gives up at once, silently, on files that are not the pinned ones', async (t) => {
    const home = scratch(t);
    const settings = settingsFor(home);
    const model = hollowModel(settings);
    const store = openStore(settings);
    if (store.state === 'open') store.db.close();
    const { embed } = (await import(clientFile)) as Client;
    assert.equal(await embed(settings, ['one'], 30_000), undefined);
    assert.match(logged(settings).join('\n'), /^\S+ \d+ a file in model\/ is not the pinned one.*$/);

    // Its stdin stays open, so that it ends by itself or not at all.
    const worker = spawn(process.execPath, [join(dist, 'worker.js'), model]);
    t.after(() => worker.kill('SIGKILL'));
    let out = '';
    worker.stdout.on('data', (chunk) => (out += chunk));
    worker.stdin.on('error', () => {});
    worker.stdin.write('["one"]\n');
    const timer = setTimeout(() => worker.kill('SIGKILL'), 30_000);
    const code = await new Promise((resolve) => worker.on('close', resolve));
    clearTimeout(timer);
    assert.equal(code, 3);
    assert.equal(out, '');

    const { stdout, stderr, attempts } = run(settings, "await embed(settings, ['one'], 30000);", join(home, 'network'));
    assert.deepEqual({ stdout, stderr, attempts }, { stdout: '', stderr: '', attempts: '' });
  });

  test('is watched by a guard that notices an attempt', (t) => {
    const home = scratch(t);
    const { attempts } = run(
      {},
      "const net = await import('node:net'); for (const attempt of [() => fetch('http://127.0.0.1:9'), () => net.connect(9)]) try { await attempt(); } catch {}",
      join(home, 'network'),
    );
    assert.equal(attempts, 'fetch\nconnect\n');
  });
});
