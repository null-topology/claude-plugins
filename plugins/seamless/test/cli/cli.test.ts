import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { environment, installPlugin, run, type Result } from '../hook/plugin.ts';
import { put, temporary } from '../store/support.ts';

const plugin = await installPlugin();

/** Two projects below `root`, the second with a handoff directory in a subdirectory too. */
function place() {
  const root = temporary();
  for (const dir of ['one/.seamless/handoffs', 'two/.seamless/handoffs', 'two/sub/.seamless/handoffs']) {
    put(join(root, dir, 'a.md'), '---\nneed:\n  - A sentence.\n---\n');
  }
  mkdirSync(join(root, 'home'));
  const cli = (args: string[], env: Record<string, string> = {}): Promise<Result> =>
    run([process.execPath, join(plugin, 'dist/cli.js'), ...args], { env: environment(join(root, 'home'), env), cwd: root });
  return { root, cli };
}

async function says(result: Promise<Result>, code: number, text: RegExp): Promise<void> {
  const { code: actual, out, err } = await result;
  assert.equal(actual, code, out + err);
  assert.match(code === 0 ? out : err, text);
}

test('wrong usage ends with 2', async () => {
  const { root, cli } = place();
  for (const args of [[], ['nonsense'], ['import'], ['forget'], ['forget', 'a', 'b'], ['rebuild', 'x'], ['status', 'x']]) {
    await says(cli(args), 2, /^Usage: /);
  }
  await says(cli(['--help']), 0, /^Usage: /);
  assert.ok(!existsSync(join(root, 'home/.local')));
});

test('import, status and forget', async () => {
  const { root, cli } = place();
  await says(cli(['status']), 0, /Nothing is stored yet/);
  assert.ok(!existsSync(join(root, 'home/.local')));
  await says(cli(['import', 'one']), 0, /^1 new or changed handoff stored from 1 directory\.$/m);
  await says(cli(['import', root]), 0, /^2 new or changed handoffs stored from 3 directories\.$/m);
  await says(cli(['import', join(root, 'one'), join(root, 'nowhere')]), 1, /No such directory: .*nowhere/);
  renameSync(join(root, 'one'), join(root, 'gone'));
  const { out } = await cli(['status']);
  assert.match(out, /, 3 handoffs$/m);
  assert.match(out, /^Sentences: 1, 1 of them without a vector$/m);
  assert.match(out, /one\/\.seamless\/handoffs: 1, missing now$/m);
  await says(cli(['forget', 'two/']), 0, /^2 handoffs from 2 directories forgotten/m);
  await says(cli(['forget', join(root, 'one')], { SEAMLESS_MEMORY: 'off' }), 0, /^1 handoff from 1 directory forgotten/m);
  await says(cli(['status']), 0, /, 0 handoffs$/m);
});

test('import takes a handoff directory itself, by name, by setting or by its index', async () => {
  const { root, cli } = place();
  await says(cli(['import', 'two/.seamless/handoffs']), 0, /^1 new .* 1 directory\.$/m);
  put(join(root, 'archive/a.md'), 'x');
  await says(cli(['import', 'archive']), 0, /No handoff directory in .*archive/);
  await says(cli(['import', 'archive'], { SEAMLESS_HANDOFF_DIR: join(root, 'archive') }), 0, /^1 new /m);
  put(join(root, 'indexed/a.md'), 'x');
  put(join(root, 'indexed/index.tsv'), 'date\tmodified\tstatus\ttask\tticket\n');
  await says(cli(['import', 'indexed']), 0, /^1 new /m);
});

test('switched off, only forget and status work', async () => {
  const { cli } = place();
  const off = { SEAMLESS_MEMORY: 'off' };
  for (const args of [['import', 'one'], ['rebuild'], ['model']]) await says(cli(args, off), 1, /SEAMLESS_MEMORY=off switches it off/);
  await says(cli(['status'], off), 0, /SEAMLESS_MEMORY=off/);
});
