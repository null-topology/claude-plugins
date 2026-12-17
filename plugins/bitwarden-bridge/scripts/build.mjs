// Bundles each executable in src/ into a self-contained ESM file in dist/.
// dist/ is committed so the installed plugin needs no `npm install`; the output
// must be deterministic (`npm run check:dist` fails on any drift).
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const COMMON = {
  absWorkingDir: ROOT,
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  charset: 'utf8',
  logLevel: 'warning',
};

// The MCP server, the hooks, the CLI and the broker. The broker runs the external bw CLI
// and bundles none of it.
await build({
  ...COMMON,
  entryPoints: [
    { in: 'src/mcp/main.ts', out: 'server' },
    { in: 'src/hooks/main.ts', out: 'hook' },
    { in: 'src/cli/main.ts', out: 'cli' },
    { in: 'src/broker/main.ts', out: 'broker' },
  ],
});
