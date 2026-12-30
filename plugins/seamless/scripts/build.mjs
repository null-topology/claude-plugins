// Bundles each executable in src/ into a self-contained ESM file in dist/ and puts the
// compressed WebAssembly file of the model's runtime next to them.
// dist/ is committed so the installed plugin needs no `npm install`; the output
// must be deterministic (`npm run check:dist` fails on any drift).
import { build } from 'esbuild';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// zod exports its messages in all languages as one object, so esbuild would keep every one of them.
// Nothing here switches the language: only the English messages go in.
const zodInEnglish = {
  name: 'zod-in-english',
  setup({ onLoad }) {
    onLoad({ filter: /[\\/]zod[\\/]v4[\\/]locales[\\/]index\.js$/ }, () => ({
      contents: "export { default as en } from './en.js';\n",
    }));
  },
};

/** Builds into `outdir` and returns esbuild's metafile: what went into which bundle. */
export async function bundle(outdir) {
  const { metafile } = await build({
    absWorkingDir: ROOT,
    outdir,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    // Letters outside ASCII become \u escapes, so dist/ reads the same in any encoding.
    charset: 'ascii',
    plugins: [zodInEnglish],
    logLevel: 'warning',
    metafile: true,
    entryPoints: [
      { in: 'src/hook/main.ts', out: 'hook' },
      { in: 'src/mcp/main.ts', out: 'server' },
      { in: 'src/model/main.ts', out: 'worker' },
      { in: 'src/cli/main.ts', out: 'cli' },
    ],
  });
  packWasm(outdir);
  return metafile;
}

// Brotli has no header that names the system, as gzip has. Another version of the library could
// still compress differently, so a file that already holds the same bytes stays as it is.
function packWasm(outdir) {
  const wasm = readFileSync(join(ROOT, 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm'));
  const target = join(outdir, 'ort.wasm.br');
  if (existsSync(target) && holds(target, wasm)) return;
  const params = {
    [constants.BROTLI_PARAM_QUALITY]: 9,
    [constants.BROTLI_PARAM_LGWIN]: 24,
    [constants.BROTLI_PARAM_SIZE_HINT]: wasm.length,
  };
  writeFileSync(target, brotliCompressSync(wasm, { params }));
}

function holds(file, content) {
  try {
    return brotliDecompressSync(readFileSync(file)).equals(content);
  } catch {
    return false;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await bundle(join(ROOT, 'dist'));
}
