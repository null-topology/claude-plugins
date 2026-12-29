import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readSettings, type Environment } from '../../src/settings.ts';
import { explain } from '../../src/store/explain.ts';

test('a command to run names the data directory when it is not the usual one', () => {
  const commandFor = (env: Environment): string => {
    const [said, damaged] = (['rebuilding', 'damaged'] as const).map((state) =>
      explain(state, readSettings({ HOME: '/h/u', ...env }, '/h/u/p'), '/plugin/dist/cli.js').split(' run ').at(-1)!);
    assert.equal(said, damaged);
    return said!;
  };
  assert.equal(commandFor({}), 'node "/plugin/dist/cli.js" rebuild');
  assert.equal(commandFor({ SEAMLESS_DATA_DIR: '~/.local/share/seamless/' }), 'node "/plugin/dist/cli.js" rebuild');
  assert.equal(commandFor({ SEAMLESS_DATA_DIR: '~/my data' }), 'SEAMLESS_DATA_DIR="/h/u/my data" node "/plugin/dist/cli.js" rebuild');

  // As a shell reads it.
  const odd = '/data/$HOME `x` "y" \\z';
  const program = `node() { printf %s "$SEAMLESS_DATA_DIR"; }; ${commandFor({ SEAMLESS_DATA_DIR: odd })}`;
  assert.equal(execFileSync('sh', ['-c', program], { encoding: 'utf8' }), odd);
});
