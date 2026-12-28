// Bundles each executable in src/ into a self-contained ESM file in dist/.
// dist/ is committed so the installed plugin needs no `npm install`; the output
// must be deterministic (`npm run check:dist` fails on any drift).
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

await build({
  absWorkingDir: ROOT,
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  charset: 'utf8',
  logLevel: 'warning',
  entryPoints: [
    { in: 'src/hook/main.ts', out: 'hook' },
    { in: 'src/mcp/main.ts', out: 'server' },
    { in: 'src/model/main.ts', out: 'worker' },
    { in: 'src/cli/main.ts', out: 'cli' },
  ],
});
